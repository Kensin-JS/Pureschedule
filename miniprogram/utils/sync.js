// miniprogram/utils/sync.js —— 小程序端同步模块（v3：服务端 CAS 登录 + 云端抓取四类数据）
//
// 两条链路：
//   主链路 syncViaCloud(username, password)：调云函数 getSchedule（服务端 CAS 登录 → 抓取
//     成绩/考试/选课记录 → build 出四类数据）→ 形状守卫 → wx.setStorageSync('localData', ...)。
//     登录页 onLoginTap 直接走这条；小程序端不需要自己登录教务。
//   本地直抓链路 syncFromJw()：cas.login + jwdata 小程序直连。wx.request 带
//     servicewechat.com Referer 会被教务网关 404/403 拦截，真机不稳，保留作调试/兜底。
//
// 页面数据读取优先级（四页统一）：
//   1. wx.getStorageSync('localData')  —— 上次同步的本地缓存（syncViaCloud 写入）
//   2. data/snapshot.js 内置快照       —— 兜底
// 云函数 getSchedule 只在用户点「登录并同步」时调用（syncViaCloud），页面加载不再调云函数。
//
// 隐私红线：密码只在内存/输入框，绝不持久化、绝不打印 console；cookie 罐（utils/cookie.js）持久化；
//   localData 只含 build.js 白名单输出，无 sjhm/zjhm/xh/xm 等隐私字段。

var cas = require('./cas.js')
var build = require('./build.js')
var library = require('./library.js')

var LOCAL_KEY = 'localData'
var SESSION_TICKET_KEY = 'jwSessionTicket'
var SESSION_META_KEY = 'jwSessionMeta'
var ROOM_META_KEY = 'roomMetaCache'
var CLASSROOM_PREF_KEY = 'classroomLastFilter'
var CREDIT_PROGRESS_KEY = 'creditProgressCache'
var RESERVE_EVENTS_KEY = 'kbLibraryReserveEventsV1'
var SESSION_SLIDING_TTL_MS = 7 * 24 * 60 * 60 * 1000
var SESSION_MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000
var ROOM_META_TTL_MS = 7 * 24 * 60 * 60 * 1000

// 数据版本号：每次 saveLocalData 自增。页面 onLoad 记下当时版本，onShow 时比对，
// 版本变了说明别处（登录页云同步 / 其它页同步）刚写过新缓存 → 重新读缓存渲染。
// （页面只在 onLoad 读数据，navigateBack 不重跑 onLoad，没有版本号会一直显示旧缓存）
var dataVersion = 0
var requestEpoch = 0
var accountResetVersion = 0
var cachedLocal = null
var activeSync = null
var ticketBatches = Object.create(null)
var inflightRoomMeta = null
var personalKeys = ['dailyTempEvents', 'dailyRecurringEvents', 'importantCountdowns', 'courseNotes',
  'customCourses', 'courseOverrides', 'gxkCreditTargets', 'academicProfileOverride', 'partnerSchedule', 'compareAutoEnable',
  CREDIT_PROGRESS_KEY, ROOM_META_KEY, CLASSROOM_PREF_KEY]
function invalidateLocalData() { cachedLocal = null }
function resolveBatchWaiters(batch, outcome) {
  if (!batch || !Array.isArray(batch.waiters) || batch.waiters.length === 0) return
  var waiters = batch.waiters.splice(0)
  for (var i = 0; i < waiters.length; i++) {
    try { waiters[i](outcome) } catch (e) { /* 忽略 */ }
  }
}
function flushAllTicketBatches(outcome) {
  var keys = Object.keys(ticketBatches)
  for (var i = 0; i < keys.length; i++) {
    var b = ticketBatches[keys[i]]
    delete ticketBatches[keys[i]]
    resolveBatchWaiters(b, outcome)
  }
}
function advanceAccount() {
  requestEpoch += 1
  activeSync = null
  inflightRoomMeta = null
  flushAllTicketBatches('stale')
  invalidateLocalData()
}

// 仅对内容完全相同的本学期列表去重，读取旧版结构时也保持原有接口。
function diskPayload(payload) {
  var disk = cloneData(payload)
  var schedule = disk.schedule
  if (!schedule || !Array.isArray(schedule.terms)) return disk
  var sem = schedule.semester || {}
  schedule.terms.forEach(function (term) {
    if (!term || term.key !== sem.yearText + '-' + sem.term) return
    if (Array.isArray(term.courses) && JSON.stringify(term.courses) === JSON.stringify(schedule.courses)) {
      delete term.courses
      term.sameCourses = true
    }
  })
  return disk
}
function restoreCourses(d) {
  var s = d.schedule
  if (Array.isArray(s.terms)) s.terms.forEach(function (term) {
    if (term && term.sameCourses === true) {
      term.courses = s.courses
      delete term.sameCourses
    }
  })
  return d
}
function cloneData(value) { return value == null ? value : JSON.parse(JSON.stringify(value)) }
function staleResult() { return { ok: false, stale: true, msg: "账号或缓存已变化，请重试" } }

/** 当前本地缓存版本号（进程内单调递增） */
function getDataVersion() {
  return dataVersion
}

/** 课表结构校验：courses 必须是非空数组（空壳缓存会导致课表全空、student/semester/sectionTimes 缺失） */
function isValidSchedule(s) {
  return !!(s && typeof s === 'object'
    && Array.isArray(s.courses) && s.courses.length > 0)
}

/** 成绩结构校验：至少是对象，且 semesters / courses 之一是数组（暂无成绩数据时允许为空对象） */
function isValidGrades(g) {
  if (!g || typeof g !== 'object' || Array.isArray(g)) return false
  return Array.isArray(g.semesters) || Array.isArray(g.courses)
}

/**
 * 读本地缓存 → {schedule,grades,gxk,exams,syncedAt,config} 或 null。
 * 结构校验（本次空壳缓存事故的根因）：
 *  - schedule 必须严格有效，否则清掉整份缓存（自愈，避免脏缓存常驻）；
 *  - grades 允许缺失（null）：同步时某类抓取失败会存 null，不因此清掉有效课表，
 *    页面会继续走代理/快照兜底；若是不含 semesters/courses 的脏对象，归一为 null。
 */
function loadLocalData() {
  try {
    if (typeof wx === 'undefined' || !wx.getStorageSync) return null
    if (cachedLocal) return cloneData(cachedLocal)
    var d = wx.getStorageSync(LOCAL_KEY)
    if (!d || typeof d !== 'object') return null
    if (!isValidSchedule(d.schedule)) {
      // 自愈：清掉脏缓存，避免「空壳」常驻
      try { wx.removeStorageSync(LOCAL_KEY); dataVersion += 1 } catch (e2) { /* 忽略 */ }
      return null
    }
    if (d.grades !== null && !isValidGrades(d.grades)) d.grades = null
    cachedLocal = restoreCourses(d)
    return cloneData(cachedLocal)
  } catch (e) { /* storage 异常按无缓存处理 */ }
  return null
}

// 旧缓存仍可在学期选择器查看。新学期未同步前构建独立视图，不覆盖原始本地数据。
function displaySchedule(raw) {
  if (!raw || !raw.semester) return raw
  var previous = raw.semester
  var current = build.SEMESTER
  if (!previous.yearText || !previous.term || Number(previous.term) === 3) return raw
  if (previous.yearText === current.yearText && +previous.term === current.term) return raw
  var key = current.yearText + '-' + current.term
  var previousKey = previous.yearText + '-' + previous.term
  var terms = (raw.terms || []).slice()
  if (!terms.some(function (t) { return t.key === previousKey })) {
    terms.push(Object.assign({}, previous, { key: previousKey, courses: raw.courses, unscheduled: raw.unscheduled || [] }))
  }
  var match = terms.filter(function (t) { return t.key === key })[0] || {}
  var term = Object.assign({}, current, {
    key: key, startDate: match.startDate || current.startDate, totalWeeks: match.totalWeeks || current.totalWeeks,
    courses: match.courses || [], unscheduled: match.unscheduled || [],
  })
  return Object.assign({}, raw, { pendingTerm: true, semester: term, courses: term.courses,
    terms: [term].concat(terms.filter(function (t) { return t.key !== key })) })
}

/** 读学期配置：优先 localData.config（N2154 真实值），兜底 build.SEMESTER 内置值 */
function loadTermConfig(local) {
  if (!arguments.length) local = loadLocalData()
  var cfg = (local && local.config) || {}
  var view = displaySchedule(local && local.schedule)
  if (view && view.pendingTerm) return { semesterStartDate: view.semester.startDate, semesterTotalWeeks: view.semester.totalWeeks }
  return {
    semesterStartDate: cfg.semesterStartDate || build.SEMESTER.startDate,
    semesterTotalWeeks: cfg.semesterTotalWeeks || build.SEMESTER.totalWeeks,
  }
}

/**
 * 保存同步结果到本地缓存。
 * termInfo（可选）：jwdata.fetchTermInfo() 的返回 {semesterStartDate, semesterTotalWeeks}；
 * null/undefined 时 config 存 null 值字段（页面用 build.SEMESTER fallback）。
 * degraded（可选）：{grades, exams} 降级标记。该类端点抓取失败时对应值为 true，
 * 缓存里该类已落 null；标记随缓存落盘，供页面区分「抓取失败」与「本来就没有数据」，
 * 避免误打「已同步」徽标。
 */
function saveLocalData(built, termInfo, degraded) {
  var payload = {
    schedule: built.schedule,
    grades: built.grades,
    gxk: built.gxk,
    exams: built.exams,
    syncedAt: new Date().toISOString(),
    config: {
      semesterStartDate: (termInfo && termInfo.semesterStartDate) || null,
      semesterTotalWeeks: (termInfo && termInfo.semesterTotalWeeks) || null,
      historySyncedAt: (termInfo && termInfo.historySyncedAt) || null,
      syncScope: (termInfo && termInfo.syncScope) || null,
      gradesAt: (termInfo && termInfo.gradesAt) || null,
      examsAt: (termInfo && termInfo.examsAt) || null,
    },
    degraded: {
      grades: !!(degraded && degraded.grades),
      exams: !!(degraded && degraded.exams),
    },
  }
  wx.setStorageSync(LOCAL_KEY, diskPayload(payload))
  cachedLocal = cloneData(payload)
  dataVersion += 1
  return payload
}

/** 读取上次全量历史同步时间戳（ISO 字符串，未同步返回空串） */
function getHistorySyncedAt() {
  var local = loadLocalData()
  var cfg = (local && local.config) || {}
  return cfg.historySyncedAt || ''
}

/** 是否在最近 days 天内做过全量历史同步（默认 30 天） */
function hasRecentHistorySync(days) {
  var iso = getHistorySyncedAt()
  if (!iso) return false
  var ts = new Date(iso).getTime()
  if (isNaN(ts)) return false
  var d = (typeof days === 'number' && days > 0) ? days : 30
  return (Date.now() - ts) <= d * 86400000
}

function mergeTermOrder(yearLabel, term) {
  var y = parseInt(yearLabel, 10) || 0
  var t = parseInt(term, 10) || 0
  return y * 10 + t
}

function examTermKey(x) {
  if (!x) return ''
  var y = x.yearText ? String(x.yearText).trim() : ''
  var t = x.term ? String(x.term).trim() : ''
  return (y && t) ? (y + '-' + t) : ''
}

function buildExamTermsList(examsArr) {
  var seen = Object.create(null)
  var out = []
  var list = Array.isArray(examsArr) ? examsArr : []
  for (var i = 0; i < list.length; i++) {
    var k = examTermKey(list[i])
    if (k && !seen[k]) {
      seen[k] = true
      out.push(k)
    }
  }
  out.sort(function (a, b) {
    return a < b ? 1 : (a > b ? -1 : 0)
  })
  return out
}

// 以学期和课程号为主。仅当至少一端缺号、两侧名称都唯一时允许按名称补齐。
function detailLookup(source, target) {
  var codes = Object.create(null), names = Object.create(null), counts = Object.create(null)
  function add(map, key, value) {
    map[key] = map[key] === undefined ? value : null
  }
  ;(source || []).forEach(function (c) {
    if (!c) return
    if (c.courseCode) add(codes, gradeCourseKey(c), c)
    if (c.courseName) add(names, gradeCourseNameKey(c), c)
  })
  ;(target || []).forEach(function (c) {
    var k = gradeCourseNameKey(c)
    counts[k] = (counts[k] || 0) + 1
  })
  return function (c) {
    if (!c) return null
    var exact = codes[gradeCourseKey(c)]
    if (c.courseCode && exact) return exact
    var k = gradeCourseNameKey(c)
    var candidate = names[k]
    return counts[k] === 1 && candidate && !(c.courseCode && candidate.courseCode) ? candidate : null
  }
}

function forTerm(courses, yearText, term) {
  return (courses || []).filter(function (c) {
    return c && (!c.yearText || String(c.yearText) === String(yearText)) &&
      (!c.term || String(c.term) === String(term))
  }).map(function (c) { return Object.assign({}, c, { yearText: yearText, term: term }) })
}

function matchDetailCourse(c, source, target) {
  return detailLookup(forTerm(source, c.yearText, c.term), target || [c])(c)
}

function gradeCourseKey(c) {
  if (!c) return ''
  return [
    String(c.yearText || '').trim(),
    String(c.term || '').trim(),
    String(c.courseCode || '').trim(),
    String(c.courseName || '').trim(),
  ].join('|')
}

function gradeCourseNameKey(c) {
  if (!c) return ''
  return [
    String(c.yearText || '').trim(),
    String(c.term || '').trim(),
    String(c.courseName || '').trim(),
  ].join('|')
}

function cloneDetails(arr) {
  var out = []
  for (var i = 0; i < arr.length; i++) {
    var d = arr[i]
    if (!d || typeof d !== 'object') continue
    out.push({
      name: d.name || '',
      ratio: d.ratio || '',
      score: d.score || '',
    })
  }
  return out
}

/**
 * 合并本地已有缓存与云端新抓取结果：
 *  - scope === 'current' 时保留历史学期课表 terms、历史学期考试 exams、以及旧缓存已有但新结果缺失的成绩分项 details；
 *  - scope === 'current' 时保留既有 historySyncedAt；scope === 'full' 时记录最新 historySyncedAt。
 */
function mergeLocalData(existingLocal, newData, scope) {
  var isFull = scope === 'full'
  var existing = (existingLocal && typeof existingLocal === 'object') ? existingLocal : null
  var existingCfg = (existing && existing.config) || {}
  var nextSchedule = newData.schedule || null
  var nextGrades = newData.grades || null
  var nextGxk = newData.gxk || null
  var nextExams = newData.exams || null
  var failed = newData.degraded || {}

  if (!isFull && existing) {
    // 1. 合并 schedule.terms
    if (nextSchedule && existing.schedule && Array.isArray(existing.schedule.terms) && existing.schedule.terms.length > 0) {
      var newTerms = Array.isArray(nextSchedule.terms) ? nextSchedule.terms.slice() : []
      var seenTerms = Object.create(null)
      for (var ti = 0; ti < newTerms.length; ti++) {
        if (newTerms[ti] && newTerms[ti].key) seenTerms[newTerms[ti].key] = true
      }
      for (var oi = 0; oi < existing.schedule.terms.length; oi++) {
        var oldTerm = existing.schedule.terms[oi]
        if (oldTerm && oldTerm.key && !seenTerms[oldTerm.key]) {
          seenTerms[oldTerm.key] = true
          newTerms.push(oldTerm)
        }
      }
      newTerms.sort(function (a, b) {
        return mergeTermOrder(b && b.yearText, b && b.term) - mergeTermOrder(a && a.yearText, a && a.term)
      })
      nextSchedule = Object.assign({}, nextSchedule, { terms: newTerms })
    }

    // 2. 合并 exams.exams 并重建 exams.terms
    if (nextExams && Array.isArray(nextExams.exams)) {
      var replacedMap = Object.create(null)
      var curSem = (nextSchedule && nextSchedule.semester) || build.CURRENT_TERM || {}
      var curSemYear = curSem.yearText || curSem.xnmc || ''
      var curSemTerm = curSem.term != null ? String(curSem.term) : (curSem.xqmc || '')
      if (curSemYear && curSemTerm) {
        replacedMap[curSemYear + '-' + curSemTerm] = true
      }
      for (var ei = 0; ei < nextExams.exams.length; ei++) {
        var ek = examTermKey(nextExams.exams[ei])
        if (ek) replacedMap[ek] = true
      }
      var mergedExamsList = []
      if (existing.exams && Array.isArray(existing.exams.exams)) {
        for (var oei = 0; oei < existing.exams.exams.length; oei++) {
          var oldEx = existing.exams.exams[oei]
          var ok = examTermKey(oldEx)
          if (!ok || !replacedMap[ok]) {
            mergedExamsList.push(oldEx)
          }
        }
      }
      for (var nei = 0; nei < nextExams.exams.length; nei++) {
        mergedExamsList.push(nextExams.exams[nei])
      }
      nextExams = Object.assign({}, nextExams, {
        exams: mergedExamsList,
        terms: buildExamTermsList(mergedExamsList),
      })
    }
  } else if (nextExams && Array.isArray(nextExams.exams)) {
    nextExams = Object.assign({}, nextExams, {
      terms: buildExamTermsList(nextExams.exams),
    })
  }

  // 3. 保留已有成绩分项明细（新课程无 details 时从旧缓存补回）
  if (nextGrades && Array.isArray(nextGrades.courses) && existing && existing.grades && Array.isArray(existing.grades.courses)) {
    var lookup = detailLookup(existing.grades.courses, nextGrades.courses)
    var mergedCourses = []
    for (var ngi = 0; ngi < nextGrades.courses.length; ngi++) {
      var nc = nextGrades.courses[ngi]
      if (nc && (!Array.isArray(nc.details) || nc.details.length === 0)) {
        var previous = lookup(nc)
        var hit = previous && previous.details
        if (hit && hit.length > 0) {
          nc = Object.assign({}, nc, { details: cloneDetails(hit) })
        }
      }
      mergedCourses.push(nc)
    }
    nextGrades = Object.assign({}, nextGrades, { courses: mergedCourses })
  }

  // 学生画像（campus/major/grade/direction）随课表缓存在 schedule.profile 中。
  // 同账号合并时若新结果未携带 profile（旧版云函数/历史缓存），沿用旧缓存；
  // 新结果自带 profile 时（含矛盾字段置空）以新结果为准，不补齐、不猜测。
  // 换号时 existing 为 null，旧账号画像不会带入新账号。
  if (nextSchedule && existing && existing.schedule && typeof existing.schedule === 'object'
    && (!nextSchedule.profile || typeof nextSchedule.profile !== 'object')
    && existing.schedule.profile && typeof existing.schedule.profile === 'object') {
    nextSchedule = Object.assign({}, nextSchedule, { profile: cloneData(existing.schedule.profile) })
  }

  return {
    schedule: nextSchedule,
    grades: failed.grades && existing ? existing.grades : nextGrades,
    gxk: failed.grades && existing ? existing.gxk : nextGxk,
    exams: failed.exams && existing ? existing.exams : nextExams,
    historySyncedAt: isFull && !failed.grades && !failed.exams ? new Date().toISOString() : (existingCfg.historySyncedAt || null),
    syncScope: isFull ? 'full' : 'current',
  }
}

/** 将按学期拉取的课程分项明细回填至本地缓存中对应课程 */
function patchCourseDetails(yearText, term, fetchedCourses) {
  var local = loadLocalData()
  if (!local || !local.grades || !Array.isArray(local.grades.courses)) return null
  var list = Array.isArray(fetchedCourses) ? fetchedCourses : []
  var lookup = detailLookup(forTerm(list, yearText, term), local.grades.courses)
  var targetYear = String(yearText || '').trim()
  var targetTerm = String(term || '').trim()
  var nextCourses = []
  for (var ci = 0; ci < local.grades.courses.length; ci++) {
    var cur = local.grades.courses[ci]
    if (cur && String(cur.yearText || '').trim() === targetYear && String(cur.term || '').trim() === targetTerm) {
      var match = lookup(cur)
      var found = match && match.details
      if (found && found.length > 0) {
        cur = Object.assign({}, cur, { details: cloneDetails(found) })
      }
    }
    nextCourses.push(cur)
  }
  var nextGrades = Object.assign({}, local.grades, { courses: nextCourses })
  return saveLocalData({
    schedule: local.schedule,
    grades: nextGrades,
    gxk: local.gxk,
    exams: local.exams,
  }, local.config || {}, local.degraded || {})
}

/** 清空本地缓存（登出或设置页清缓存时用；递增 dataVersion 与 accountResetVersion 让页面自动重置） */
function clearLocalData() {
  advanceAccount()
  accountResetVersion += 1
  var cleared = true
  ;[LOCAL_KEY, SESSION_TICKET_KEY, SESSION_META_KEY, ROOM_META_KEY, CLASSROOM_PREF_KEY, CREDIT_PROGRESS_KEY, RESERVE_EVENTS_KEY].forEach(function (key) {
    try { wx.removeStorageSync(key) } catch (e) { cleared = false }
  })
  dataVersion += 1
  return cleared
}

function loadSessionTicket() {
  try {
    if (typeof wx === 'undefined' || !wx.getStorageSync) return ''
    var t = wx.getStorageSync(SESSION_TICKET_KEY)
    return typeof t === 'string' ? t : ''
  } catch (e) { return '' }
}

function loadSessionMeta() {
  try {
    if (typeof wx === 'undefined' || !wx.getStorageSync) return null
    var m = wx.getStorageSync(SESSION_META_KEY)
    if (!m || typeof m !== 'object') return null
    var savedAt = Number(m.savedAt || 0)
    var originIssuedAt = Number(m.originIssuedAt || savedAt || 0)
    if (!savedAt || isNaN(savedAt)) return null
    return { savedAt: savedAt, originIssuedAt: originIssuedAt || savedAt }
  } catch (e) { return null }
}

function saveSessionTicket(ticket, renewing, resetOrigin) {
  if (!ticket || typeof ticket !== 'string') return false
  try {
    if (typeof wx === 'undefined' || !wx.setStorageSync) return false
    var now = Date.now()
    var prevMeta = (renewing && !resetOrigin) ? loadSessionMeta() : null
    var origin = (prevMeta && prevMeta.originIssuedAt > 0 && prevMeta.originIssuedAt <= now)
      ? prevMeta.originIssuedAt
      : now
    wx.setStorageSync(SESSION_TICKET_KEY, ticket)
    try {
      wx.setStorageSync(SESSION_META_KEY, { savedAt: now, originIssuedAt: origin })
    } catch (metaErr) { /* 元信息写入失败不影响主凭据 */ }
    if (!renewing) advanceAccount()
    return true
  } catch (e) {
    if (resetOrigin) {
      try { wx.removeStorageSync(SESSION_TICKET_KEY) } catch (rmErr) { /* 忽略 */ }
      try { wx.removeStorageSync(SESSION_META_KEY) } catch (rmMetaErr) { /* 忽略 */ }
    }
    return false
  }
}

function clearSessionTicket(expected, opts) {
  if (expected && expected !== loadSessionTicket()) return false
  try {
    if (typeof wx !== 'undefined' && wx.removeStorageSync) {
      wx.removeStorageSync(SESSION_TICKET_KEY)
      try { wx.removeStorageSync(SESSION_META_KEY) } catch (metaErr) { /* 忽略 */ }
      if (!(opts && opts.keepEpoch)) advanceAccount()
      return true
    }
  } catch (e) { /* 忽略 */ }
  return false
}

function getSessionTicketStatus(nowMs) {
  var now = (typeof nowMs === 'number' && !isNaN(nowMs)) ? nowMs : Date.now()
  var ticket = loadSessionTicket()
  if (!ticket) {
    return {
      loggedIn: false,
      state: 'none',
      expired: false,
      remainMs: 0,
      daysLeft: 0,
      savedAt: 0,
      originIssuedAt: 0,
      text: '未登录',
      subText: '空教室查询和免密同步需先登录教务',
    }
  }
  var meta = loadSessionMeta()
  if (!meta || !meta.savedAt) {
    return {
      loggedIn: true,
      state: 'valid',
      expired: false,
      remainMs: null,
      daysLeft: null,
      savedAt: 0,
      originIssuedAt: 0,
      text: '已登录',
      subText: '支持空教室查询与免密快速同步',
    }
  }
  var slidingRemain = meta.savedAt + SESSION_SLIDING_TTL_MS - now
  var origin = meta.originIssuedAt || meta.savedAt
  var maxRemain = origin + SESSION_MAX_TTL_MS - now
  var remainMs = Math.min(slidingRemain, maxRemain)
  if (remainMs <= 0) {
    return {
      loggedIn: false,
      state: 'expired',
      expired: true,
      remainMs: 0,
      daysLeft: 0,
      savedAt: meta.savedAt,
      originIssuedAt: origin,
      text: '可能已过期',
      subText: '下次使用将自动校验或提示重新登录',
    }
  }
  var daysLeft = Math.max(1, Math.ceil(remainMs / 86400000))
  return {
    loggedIn: true,
    state: 'valid',
    expired: false,
    remainMs: remainMs,
    daysLeft: daysLeft,
    savedAt: meta.savedAt,
    originIssuedAt: origin,
    text: '有效（约剩 ' + daysLeft + ' 天）',
    subText: '7 天滑动续期，最长保留 30 天',
  }
}

function hasUsefulRoomMeta(meta) {
  if (!meta || typeof meta !== 'object') return false
  var bLen = Array.isArray(meta.buildings) ? meta.buildings.length : 0
  var cLen = Array.isArray(meta.categories) ? meta.categories.length : 0
  var xLen = Array.isArray(meta.campuses) ? meta.campuses.length : 0
  if (bLen > 1) return true
  if (cLen > 2) return true
  return xLen > 1 && cLen > 1
}

function loadRoomMeta() {
  try {
    if (typeof wx === 'undefined' || !wx.getStorageSync) return null
    var m = wx.getStorageSync(ROOM_META_KEY)
    if (!hasUsefulRoomMeta(m)) return null
    return cloneData(m)
  } catch (e) { return null }
}

function saveRoomMeta(meta) {
  if (!hasUsefulRoomMeta(meta)) return false
  try {
    if (typeof wx !== 'undefined' && wx.setStorageSync) {
      var copy = cloneData(meta)
      copy.cachedAt = Date.now()
      wx.setStorageSync(ROOM_META_KEY, copy)
      return true
    }
  } catch (e) { /* 忽略 */ }
  return false
}

function isRoomMetaStale(meta, maxAgeMs) {
  var target = meta || loadRoomMeta()
  if (!target || typeof target !== 'object') return true
  var ts = Number(target.cachedAt || 0)
  if (!ts || isNaN(ts)) return true
  var limit = (typeof maxAgeMs === 'number' && maxAgeMs > 0) ? maxAgeMs : ROOM_META_TTL_MS
  return (Date.now() - ts) > limit
}

function loadClassroomPref() {
  try {
    if (typeof wx === 'undefined' || !wx.getStorageSync) return null
    var pref = wx.getStorageSync(CLASSROOM_PREF_KEY)
    if (!pref || typeof pref !== 'object') return null
    return {
      campusValue: pref.campusValue != null ? String(pref.campusValue) : '',
      buildingValue: pref.buildingValue != null ? String(pref.buildingValue) : '',
      buildingLabel: pref.buildingLabel != null ? String(pref.buildingLabel) : '',
    }
  } catch (e) { return null }
}

function saveClassroomPref(pref) {
  if (!pref || typeof pref !== 'object') return false
  try {
    if (typeof wx !== 'undefined' && wx.setStorageSync) {
      wx.setStorageSync(CLASSROOM_PREF_KEY, {
        campusValue: pref.campusValue != null ? String(pref.campusValue) : '',
        buildingValue: pref.buildingValue != null ? String(pref.buildingValue) : '',
        buildingLabel: pref.buildingLabel != null ? String(pref.buildingLabel) : '',
      })
      return true
    }
  } catch (e) { /* 忽略 */ }
  return false
}

/**
 * 当前页面栈（无 getCurrentPages 环境 / 调用异常时返回空数组）。
 * getCurrentPages 是小程序全局函数，不是 wx 方法，测试环境需要显式注入。
 */
function currentPageStack() {
  if (typeof getCurrentPages !== 'function') return []
  try {
    var stack = getCurrentPages()
    return Array.isArray(stack) ? stack : []
  } catch (e) {
    return []
  }
}

/**
 * 页面栈里是否已存在登录页（栈顶或栈内任意一层）。
 * 用于防止「延后导航 + 用户已自己进入登录页」造成 login 叠加/重复跳转。
 */
function hasLoginPageInStack() {
  return currentPageStack().some(function (p) {
    var route = (p && p.route) || ''
    return route === 'pages/login/login' || route.indexOf('/pages/login/login') >= 0
  })
}

/**
 * 四页同步按钮统一流程（v3 云函数链路）：
 *   刷新数据必须由云函数 getSchedule 代登录抓取（密码不落地，云函数每次调用自建 cookie），
 *   所以无论本地 cookie 罐 cas.hasLogin() 是否有历史值，一律引导去登录页重新输入账号密码；
 *   有可用缓存时额外给一个「看缓存」出口（不打扰只想看旧数据的用户）。
 * 返回 Promise；用户取消/失败 reject。
 * modal 按钮文字均 ≤4 个中文字符（项目红线）。
 */
function runSyncFlow(page, kindLabel, reloadFn, opt) {
  var scope = (opt && opt.scope === 'full') ? 'full' : 'current'
  var forceLogin = !!(opt && opt.forceLogin)

  function openLoginModal() {
    return new Promise(function (resolve, reject) {
      var hasCache = !!loadLocalData()
      wx.showModal({
        title: '登录教务',
        content: '刷新' + (kindLabel || '数据')
          + '需要重新登录教务（云端代登录并抓取，密码不会被保存）。'
          + (hasCache ? '也可以先查看上次同步的缓存。' : ''),
        confirmText: '去登录',
        cancelText: hasCache ? '看缓存' : '暂不',
        success: function (res) {
          if (res.confirm) {
            // 栈里已有 login（用户已自行进入登录页）时不再跳转，避免与 guideFirstUse 叠加成双跳。
            if (hasLoginPageInStack()) {
              console.log('[sync] 页面栈已含 login，跳过同步引导的登录跳转')
            } else {
              wx.navigateTo({
                url: '/pages/login/login?scope=' + scope,
                // 页面栈满 10 层时 navigateTo 会静默失败，用户点了「去登录」毫无反应 → 给明确提示
                fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
              })
            }
          } else if (hasCache && reloadFn) {
            // 用户选择先看缓存：直接把已有数据重新渲染一遍
            reloadFn.call(page)
          }
          reject({ cancelled: true })
        },
        fail: function () { reject({ cancelled: true }) },
      })
    })
  }

  var ticket = !forceLogin ? loadSessionTicket() : ''
  if (!ticket) {
    return openLoginModal()
  }

  if (typeof wx !== 'undefined' && wx.showLoading) {
    wx.showLoading({ title: '正在快速同步…', mask: true })
  }
  return module.exports.syncViaTicket(scope).then(function (r) {
    if (typeof wx !== 'undefined' && wx.hideLoading) wx.hideLoading()
    if (r && r.ok) {
      if (typeof wx !== 'undefined' && wx.showToast) {
        var partial = r.degraded && (r.degraded.grades || r.degraded.exams)
        var title = r.ticketSaved === false
          ? '凭据未保存，请查空间'
          : (partial ? '部分数据未更新' : '同步成功')
        wx.showToast({ title: title, icon: (partial || r.ticketSaved === false) ? 'none' : 'success' })
      }
      if (typeof reloadFn === 'function') reloadFn.call(page)
      return r
    }
    if (r && (r.needLogin || r.code === 1002)) {
      return openLoginModal()
    }
    if (typeof wx !== 'undefined' && wx.showToast) {
      wx.showToast({ title: (r && r.msg) || '同步失败', icon: 'none' })
    }
    return Promise.reject(r || { ok: false, msg: '同步失败' })
  })
}

/**
 * 首次使用引导（仅 index onLoad 调用）。
 *  - 已有有效缓存 → 不打扰；
 *  - 没有有效缓存（首次进入 / 清缓存后 / 已登录但无缓存）→ 直接进入登录页，
 *    登录页有「暂不登录，返回」出口，用户可自行选择。
 * page / reloadFn 保留参数仅为兼容现有调用，本函数已不再使用。
 * 不再弹 modal：modal 容易被忽略/划掉，导致进来后看到空课表且没有登录引导。
 */
function guideFirstUse(page, reloadFn) {
  if (loadLocalData()) return // 已有有效缓存，不用引导
  // 同一页面实例只引导一次：标志在导航前设置，避免本实例被重复触发时排第二次导航。
  if (page && page.__guided) return
  if (page) page.__guided = true

  // 导航前检查页面栈：用户可能已自己点了「去登录」/进入登录页，此时再 navigateTo
  // 会把 login 叠一层或把已返回首页的用户又推回 login（真机「莫名跳转」根因）。
  if (hasLoginPageInStack()) {
    console.log('[sync] 页面栈已含 login，跳过首次使用引导')
    return
  }

  // 延后一跳再导航：本函数在首页 onLoad 里调用，此时首个页面可能还没完成首次渲染，
  // 直接 navigateTo 在部分基础库上会失败（导航被丢弃，用户仍停在空首页）。nextTick 不可用时退回 setTimeout。
  var nav = function () {
    // 延后期间用户可能已点了别的入口进入 login：回调里再做一次栈检查。
    if (hasLoginPageInStack()) {
      console.log('[sync] 延后跳转时页面栈已含 login，跳过首次使用引导')
      return
    }
    // 兜底只能 warn：本页就是 index，若在 fail 里 reLaunch 回首页会造成死循环。
    wx.navigateTo({
      url: '/pages/login/login',
      fail: function (err) {
        console.warn('[sync] 跳转登录页失败', err)
      },
    })
  }
  if (typeof wx.nextTick === 'function') wx.nextTick(nav)
  else setTimeout(nav, 0)
}

/** localData[kind] 是否含可渲染内容（空对象 {} 视为无数据，继续走下一级兜底） */
function hasContent(v) {
  if (!v) return false
  if (Array.isArray(v)) return v.length > 0
  if (typeof v !== 'object') return false
  var keys = Object.keys(v)
  if (keys.length === 0) return false
  return keys.some(function (k) {
    var val = v[k]
    if (Array.isArray(val)) return true // 结构完整的空列表也交给页面渲染空态
    return val !== null && val !== undefined && val !== ''
  })
}

/**
 * 服务端 CAS 登录 + 抓取四类数据（云函数 getSchedule，主链路）。
 *
 * 为什么必须在云函数里登录：教务 CAS 登录页与数据端点会校验来源——小程序 wx.request
 * 自带 servicewechat.com Referer，登录页直接 404、数据端点 403。云函数从服务端发起，
 * 不带 Referer 拿登录页、数据端点带 https://wfw.gdou.edu.cn/ Referer，才通得过。
 *
 * 云函数契约：data = {action:'sync', username, password}
 *   → {code:0, msg:'success', data:{schedule, grades, gxk, exams, degraded:{grades, exams}}} 或 {code:-1, msg}
 *   degraded.grades/exams=true 表示该类端点抓取失败、已降级为空结构 → 保留同账号旧数据并透传标记。
 * 本函数负责：调云函数 → 课表形状校验（isValidSchedule）→ saveLocalData 落缓存（保留 syncedAt）。
 * 返回 Promise<{ok:true, data:payload} | {ok:false, msg:string}>，不 reject（页面只管分支）。
 * 隐私：username/password 只作为本次调用参数，不落 storage、不打 console。
 */
/**
 * 把云函数成功结果（code:0）落本地缓存，返回与 syncViaCloud 一致的
 * {ok:true, data:payload, degraded:{grades,exams}}。
 * 云函数无结果 / 非 0 / 课表不完整时返回 {ok:false, msg}。
 * 供 syncViaCloud 与 syncViaCloudMfa 共用，避免两份保存逻辑。
 */
function saveCloudResult(r, scope, replaceAccount, isManualLogin) {
  if (!r || typeof r !== 'object') {
    return { ok: false, msg: '云函数未返回结果，请确认已上传并部署 getSchedule' }
  }
  if (r.code !== 0) {
    if (r.data && r.data.diag) {
      console.warn('[sync] 登录诊断 diag:', JSON.stringify(r.data.diag))
    }
    return { ok: false, msg: r.msg || '同步失败，请重试' }
  }
  var data = r.data || {}
  if (!isValidSchedule(data.schedule)) {
    return { ok: false, msg: '云端返回的课表数据不完整，请稍后重试' }
  }
  var effectiveScope = scope === 'full' ? 'full' : 'current'
  var existing = replaceAccount ? null : loadLocalData()
  // 学期起止/周数优先取云端 schedule.semester（build.js 里的实测量），缺失时留 null 走页面 fallback
  var sem = data.schedule.semester || {}
  // ── 降级处理（云函数契约 data.degraded = {grades, exams}）────────────────
  // 降级时复用同一账号上次有效数据，没有旧数据才置空。
  var degraded = (data.degraded && typeof data.degraded === 'object') ? data.degraded : {}
  var degradedGrades = !!degraded.grades || !isValidGrades(data.grades)
  var degradedExams = !!degraded.exams || !data.exams || !Array.isArray(data.exams.exams)
  var grades = degradedGrades ? null : (isValidGrades(data.grades) ? data.grades : null)
  var exams = degradedExams ? null : (data.exams || null)
  var gxk = (degradedGrades || !grades) ? null : (data.gxk || null)
  var merged = mergeLocalData(existing, {
    schedule: data.schedule,
    grades: grades,
    gxk: gxk,
    exams: exams,
    degraded: { grades: degradedGrades, exams: degradedExams },
  }, effectiveScope)
  var cfg = existing && existing.config || {}
  var now = new Date().toISOString()
  var termInfo = {
    semesterStartDate: sem.startDate || null,
    semesterTotalWeeks: sem.totalWeeks || null,
    gradesAt: degradedGrades ? cfg.gradesAt || (existing && existing.syncedAt) : now,
    examsAt: degradedExams ? cfg.examsAt || (existing && existing.syncedAt) : now,
    historySyncedAt: merged.historySyncedAt,
    syncScope: merged.syncScope,
  }
  var payload
  var rollback = []
  try {
    if (replaceAccount) {
      personalKeys.concat([SESSION_TICKET_KEY, SESSION_META_KEY]).forEach(function (key) {
        var value = wx.getStorageSync(key)
        if (value !== '' && value != null) rollback.push({ key: key, value: value })
      })
      rollback.forEach(function (item) { wx.removeStorageSync(item.key) })
    }
    payload = saveLocalData(merged, termInfo, { grades: degradedGrades, exams: degradedExams })
  } catch (e) {
    var restored = true
    rollback.forEach(function (item) {
      try { wx.setStorageSync(item.key, item.value) } catch (restoreError) { restored = false }
    })
    return { ok: false, msg: restored ? '未能写入课表，请检查本地存储空间' : '切换失败，旧资料恢复不完整，请检查存储空间' }
  }
  if (replaceAccount) {
    advanceAccount()
    accountResetVersion += 1
    try { if (typeof wx !== 'undefined' && wx.removeStorageSync) wx.removeStorageSync(RESERVE_EVENTS_KEY) } catch (e) {}
  }
  var ticketSaved = true
  if (data.sessionTicket) {
    ticketSaved = saveSessionTicket(data.sessionTicket, true, !!(isManualLogin || replaceAccount))
  }
  // degraded 透传给调用方（登录页据此弹提示）：ok=true 也可能带降级标记或凭据保存失败提示
  return {
    ok: true,
    data: payload,
    degraded: { grades: degradedGrades, exams: degradedExams },
    ticketSaved: ticketSaved,
    ticketMsg: ticketSaved ? '' : '登录凭据未能写入本地存储（存储空间不足），空教室和免密同步可能需要重新登录',
  }
}

function hasPersonalData() {
  return personalKeys.some(function (key) {
    try { var value = wx.getStorageSync(key); return !!value && (typeof value !== 'object' || Object.keys(value).length > 0) } catch (e) { return false }
  })
}

// 新登录没有可靠的学生标识。已有数据时显式区分同一账号和更换账号。
function saveManualResult(result, scope) {
  if (!result || result.code !== 0 || !isValidSchedule(result.data && result.data.schedule)) return saveCloudResult(result, scope, false, true)
  function commitLogin() {
    var saved = saveCloudResult(result, scope, false, true)
    if (saved.ok) {
      advanceAccount()
      if (!result.data.sessionTicket) clearSessionTicket()
    }
    return saved
  }
  if (!loadLocalData() && !hasPersonalData()) return commitLogin()
  var epoch = requestEpoch
  return new Promise(function (resolve) {
    wx.showActionSheet({
      itemList: ['同一账号，保留历史数据', '更换账号，清除原账号本机资料（不可恢复）'],
      success: function (choice) {
        if (epoch !== requestEpoch) return resolve(staleResult())
        if (choice.tapIndex !== 1) return resolve(commitLogin())
        wx.showModal({
          title: '确认更换账号',
          content: '将清除本机原账号的教务缓存、学分目标、好友课表、个人日程、倒数日、自建课程、调课和课程便签，且不可恢复。取消会保留原资料。',
          confirmText: '确认清除', cancelText: '取消',
          success: function (answer) {
            if (!answer.confirm) return resolve({ ok: false, msg: '未保存，原有缓存已保留' })
            if (epoch !== requestEpoch) return resolve(staleResult())
            resolve(saveCloudResult(result, scope, true, true))
          },
          fail: function () { resolve({ ok: false, msg: '未保存，原有缓存已保留' }) }
        })
      },
      fail: function () { resolve({ ok: false, msg: '未保存，原有缓存已保留' }) },
    })
  })
}

function syncViaCloud(username, password, scope) {
  if (!username || !password) {
    return Promise.resolve({ ok: false, msg: '请输入账号和密码' })
  }
  if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.callFunction) {
    return Promise.resolve({ ok: false, msg: '云开发能力未初始化，暂时无法同步' })
  }
  var explicitScope = (scope === 'current' || scope === 'full') ? scope : ''
  var reqData = { action: 'sync', username: username, password: password }
  if (explicitScope) reqData.scope = explicitScope
  if (explicitScope === 'current') reqData.skipGradeDetails = true
  var epoch = requestEpoch
  var call
  try {
    // Promise 风格：不传 success/fail 回调
    call = wx.cloud.callFunction({
      name: 'getSchedule',
      data: reqData,
    })
  } catch (e) {
    return Promise.resolve({ ok: false, msg: (e && e.message) || '云函数调用失败' })
  }
  return Promise.resolve(call).then(function (res) {
    if (epoch !== requestEpoch) return staleResult()
    return saveManualResult(res && res.result, explicitScope || 'current')
  }).catch(function (err) {
    var msg = (err && (err.errMsg || err.message)) || '云函数调用失败'
    // 常见部署问题给可操作提示
    if (/not\s*found|FunctionName|cloud function/i.test(msg)) {
      msg = '云函数 getSchedule 未部署，请在开发者工具中右键上传并部署'
    }
    return { ok: false, msg: msg }
  })
}

/**
 * MFA 二段式登录同步：先 prelogin，若教务要求二次认证则弹输入框要验证码，再 mfaLogin。
 * onNeedMfa(hint, info) 必须返回 Promise<string>（页面弹浮层，resolve 用户输入的验证码；取消 resolve 空串）。
 * info 为云函数 prelogin 返回的 data（含 mfaTicket / rateLimited / retryAfterSec）。
 * onResend 可选，页面「重发」按钮的回调（返回 Promise<{ok,msg}>），本函数不代调。
 * 返回形状与 syncViaCloud 一致：{ok:true,data,degraded} / {ok:false,msg}，不 reject。
 * 隐私：username/password 只作为本次调用参数，不落 storage、不打 console。
 */
function syncViaCloudMfa(username, password, onNeedMfa, onResend, scope) {
  if (!username || !password) {
    return Promise.resolve({ ok: false, msg: '请输入账号和密码' })
  }
  if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.callFunction) {
    return Promise.resolve({ ok: false, msg: '云开发能力未初始化，暂时无法同步' })
  }
  var syncScope = scope === 'full' ? 'full' : 'current'
  var epoch = requestEpoch
  var call
  try {
    call = wx.cloud.callFunction({
      name: 'getSchedule',
      data: { action: 'prelogin', username: username, password: password, scope: syncScope, skipGradeDetails: syncScope === 'current' },
    })
  } catch (e) {
    return Promise.resolve({ ok: false, msg: (e && e.message) || '云函数调用失败' })
  }
  return Promise.resolve(call).then(function (res) {
    if (epoch !== requestEpoch) return staleResult()
    var r = res && res.result
    if (!r || typeof r !== 'object') {
      return { ok: false, msg: '云函数未返回结果，请确认已上传并部署 getSchedule' }
    }
    if (r.code === 0) {
      // 教务未要求二次认证：直接落缓存
      return saveManualResult(r, syncScope)
    }
    if (r.code === 1001) {
      // 教务要求二次认证：弹输入框要验证码
      var data = r.data || {}
      if (typeof onNeedMfa !== 'function') {
        return { ok: false, msg: r.msg || '需要完成二次认证' }
      }
      return Promise.resolve().then(function () {
        return onNeedMfa(r.msg || '需要完成二次认证', data)
      }).then(function (mfaCode) {
        if (!mfaCode) {
          return { ok: false, msg: '已取消二次认证' }
        }
        if (epoch !== requestEpoch) return staleResult()
        return callMfaLogin(username, password, data.mfaTicket, mfaCode, syncScope)
      })
    }
    if (r.data && r.data.diag) {
      console.warn('[sync] 登录诊断 diag:', JSON.stringify(r.data.diag))
    }
    return { ok: false, msg: r.msg || '同步失败，请重试' }
  }).catch(function (err) {
    var msg = (err && (err.errMsg || err.message)) || '云函数调用失败'
    if (/not\s*found|FunctionName|cloud function/i.test(msg)) {
      msg = '云函数 getSchedule 未部署，请在开发者工具中右键上传并部署'
    }
    return { ok: false, msg: msg }
  })
}

/**
 * 用验证码 + 票据调云函数 mfaLogin，成功则落缓存（供 syncViaCloudMfa 内部使用）。
 */
function callMfaLogin(username, password, mfaTicket, mfaCode, scope) {
  if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.callFunction) {
    return Promise.resolve({ ok: false, msg: '云开发能力未初始化，暂时无法同步' })
  }
  var syncScope = scope === 'full' ? 'full' : 'current'
  var epoch = requestEpoch
  var call
  try {
    call = wx.cloud.callFunction({
      name: 'getSchedule',
      data: {
        action: 'mfaLogin',
        mfaCode: mfaCode,
        mfaTicket: mfaTicket,
        trustDevice: false,
        scope: syncScope,
        skipGradeDetails: syncScope === 'current',
      },
    })
  } catch (e) {
    return Promise.resolve({ ok: false, msg: (e && e.message) || '云函数调用失败' })
  }
  return Promise.resolve(call).then(function (res) {
    if (epoch !== requestEpoch) return staleResult()
    return saveManualResult(res && res.result, syncScope)
  }).catch(function (err) {
    var msg = (err && (err.errMsg || err.message)) || '云函数调用失败'
    if (/not\s*found|FunctionName|cloud function/i.test(msg)) {
      msg = '云函数 getSchedule 未部署，请在开发者工具中右键上传并部署'
    }
    return { ok: false, msg: msg }
  })
}

/**
 * 四页统一数据获取入口（本地缓存优先，页面加载不再调云函数）：
 *   1) localData 缓存 → 2) snapshot 兜底。
 * 云函数 getSchedule 只应由「登录并同步」触发（syncViaCloud）：旧实现这里用
 * data:{kind} 调云函数、不带账号密码，必然返回「缺少账号密码」，每次加载白调一次
 * 既浪费云配额又在 Console 刷告警，故已从本链路移除。
 * page: 页面实例；kind: 'schedule'|'grades'|'gxk'|'exams'；applyFn(page, data, badge)
 * （注意：applyFn 以 (page, data, badge) 三实参直接调用，页面侧回调签名 (page, data, badge)）
 * 返回 {source:'local'|'snapshot'|'none', data}；无任何可用数据时 applyFn(page, null, ...)。
 */
function loadDataFor(page, kind, applyFn) {
  // 1) 本地缓存（结构校验已在 loadLocalData 内完成；这里再防空对象直接进 applyFn）
  var local = loadLocalData()
  if (local && hasContent(local[kind])) {
    var section = kind === 'gxk' ? 'grades' : kind
    if (kind === 'schedule') {
      var schedule = displaySchedule(local.schedule)
      if (schedule.pendingTerm) {
        applyFn(page, schedule, '新学期待同步')
        return Promise.resolve({ source: 'local', data: schedule })
      }
    }
    var stamp = (local.config || {})[section + 'At'] || local.syncedAt
    var stale = (local.degraded || {})[section]
    applyFn(page, local[kind], (stale ? '未更新，沿用缓存' : '本地缓存') + '（' + fmtTime(stamp) + ' 同步）')
    return Promise.resolve({ source: 'local', data: local[kind] })
  }
  // 2) 内置快照兜底（云函数只在「登录并同步」时由 syncViaCloud 调用，这里不再调）
  return Promise.resolve(fallbackSnapshot(page, kind, applyFn))
}

function fallbackSnapshot(page, kind, applyFn) {
  var snapshot = require('../data/snapshot.js')
  // exams 的缓存结构是 {exams:[...]} 完整对象，与快照 snapshot.exams 一致
  var data = snapshot[kind]
  if (data) {
    applyFn(page, data, '内置快照（离线数据，可能不是最新）')
    return { source: 'snapshot', data: data }
  }
  // 无内置数据也必须结束页面加载态，并明确引导用户登录同步。
  applyFn(page, null, '暂无数据，请登录后同步')
  return { source: 'none', data: null }
}

function fmtTime(iso) {
  if (!iso) return '未知'
  try {
    var d = new Date(iso)
    var p = function (n) { return (n < 10 ? '0' : '') + n }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
  } catch (e) { return '未知' }
}

/**
 * 验证码登录：初始化会话并拉取图形验证码（data:image/jpeg;base64,...）与加密票据。
 */
function smsInitViaCloud() {
  if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.callFunction) {
    return Promise.resolve({ ok: false, msg: '云开发能力未初始化，暂时无法同步' })
  }
  var epoch = requestEpoch
  var call
  try {
    call = wx.cloud.callFunction({
      name: 'getSchedule',
      data: { action: 'smsInit' },
    })
  } catch (e) {
    return Promise.resolve({ ok: false, msg: (e && e.message) || '云函数调用失败' })
  }
  return Promise.resolve(call).then(function (res) {
    if (epoch !== requestEpoch) return staleResult()
    var r = res && res.result
    if (!r || typeof r !== 'object') {
      return { ok: false, msg: '云函数未返回结果，请确认已上传并部署 getSchedule' }
    }
    if (r.code === 0 && r.data && r.data.captchaImage && r.data.smsTicket) {
      return { ok: true, data: r.data }
    }
    return { ok: false, msg: r.msg || '获取图形验证码失败，请重试' }
  }).catch(function (err) {
    var msg = (err && (err.errMsg || err.message)) || '云函数调用失败'
    if (/not\s*found|FunctionName|cloud function/i.test(msg)) {
      msg = '云函数 getSchedule 未部署，请在开发者工具中右键上传并部署'
    }
    return { ok: false, msg: msg }
  })
}

/**
 * 验证码登录：发送短信动态码（绝不打印手机号与验证码）。
 */
function smsSendViaCloud(mobile, captcha, smsTicket) {
  if (!mobile) return Promise.resolve({ ok: false, msg: '请输入手机号或学号' })
  if (!captcha) return Promise.resolve({ ok: false, msg: '请输入图形验证码' })
  if (!smsTicket) return Promise.resolve({ ok: false, msg: '请先刷新图形验证码' })
  if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.callFunction) {
    return Promise.resolve({ ok: false, msg: '云开发能力未初始化，暂时无法同步' })
  }
  var epoch = requestEpoch
  var call
  try {
    call = wx.cloud.callFunction({
      name: 'getSchedule',
      data: { action: 'smsSend', mobile: mobile, captcha: captcha, smsTicket: smsTicket },
    })
  } catch (e) {
    return Promise.resolve({ ok: false, msg: (e && e.message) || '云函数调用失败' })
  }
  return Promise.resolve(call).then(function (res) {
    if (epoch !== requestEpoch) return staleResult()
    var r = res && res.result
    if (!r || typeof r !== 'object') {
      return { ok: false, msg: '云函数未返回结果，请确认已上传并部署 getSchedule' }
    }
    if (r.code === 0) {
      return { ok: true, msg: r.msg || '短信验证码已发送', data: r.data || {} }
    }
    if (r.code === 1001) {
      return { ok: false, rateLimited: true, msg: r.msg || '发送过于频繁，请稍后再试', data: r.data || {} }
    }
    return { ok: false, msg: r.msg || '短信验证码发送失败，请重试', data: r.data || {} }
  }).catch(function (err) {
    var msg = (err && (err.errMsg || err.message)) || '云函数调用失败'
    if (/not\s*found|FunctionName|cloud function/i.test(msg)) {
      msg = '云函数 getSchedule 未部署，请在开发者工具中右键上传并部署'
    }
    return { ok: false, msg: msg }
  })
}

/**
 * 验证码登录：提交手机号/学号 + 图形验证码 + 短信验证码并同步课表、成绩、考试。
 */
function smsLoginViaCloud(mobile, captcha, dynamicCode, smsTicket, onNeedMfa, scope) {
  if (!mobile) return Promise.resolve({ ok: false, msg: '请输入手机号或学号' })
  if (!captcha) return Promise.resolve({ ok: false, msg: '请输入图形验证码' })
  if (!dynamicCode) return Promise.resolve({ ok: false, msg: '请输入短信验证码' })
  if (!smsTicket) return Promise.resolve({ ok: false, msg: '验证码会话已过期，请刷新图形验证码' })
  if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.callFunction) {
    return Promise.resolve({ ok: false, msg: '云开发能力未初始化，暂时无法同步' })
  }
  var syncScope = scope === 'full' ? 'full' : 'current'
  var epoch = requestEpoch
  var call
  try {
    call = wx.cloud.callFunction({
      name: 'getSchedule',
      data: {
        action: 'smsLogin',
        mobile: mobile,
        captcha: captcha,
        dynamicCode: dynamicCode,
        smsTicket: smsTicket,
        scope: syncScope,
        skipGradeDetails: syncScope === 'current',
      },
    })
  } catch (e) {
    return Promise.resolve({ ok: false, msg: (e && e.message) || '云函数调用失败' })
  }
  return Promise.resolve(call).then(function (res) {
    if (epoch !== requestEpoch) return staleResult()
    var r = res && res.result
    if (!r || typeof r !== 'object') {
      return { ok: false, msg: '云函数未返回结果，请确认已上传并部署 getSchedule' }
    }
    if (r.code === 0) {
      return saveManualResult(r, syncScope)
    }
    if (r.code === 1001) {
      var data = r.data || {}
      if (typeof onNeedMfa !== 'function') {
        return { ok: false, msg: r.msg || '需要完成二次认证' }
      }
      return Promise.resolve().then(function () {
        return onNeedMfa(r.msg || '需要完成二次认证', data)
      }).then(function (mfaCode) {
        if (!mfaCode) {
          return { ok: false, msg: '已取消二次认证' }
        }
        if (epoch !== requestEpoch) return staleResult()
        return callMfaLogin(mobile, '', data.mfaTicket, mfaCode, syncScope)
      })
    }
    if (r.data && r.data.diag) {
      console.warn('[sync] 登录诊断 diag:', JSON.stringify(r.data.diag))
    }
    return { ok: false, msg: r.msg || '同步失败，请重试', data: r.data || {} }
  }).catch(function (err) {
    var msg = (err && (err.errMsg || err.message)) || '云函数调用失败'
    if (/not\s*found|FunctionName|cloud function/i.test(msg)) {
      msg = '云函数 getSchedule 未部署，请在开发者工具中右键上传并部署'
    }
    return { ok: false, msg: msg }
  })
}

function getTicketBatch(epoch) {
  if (!ticketBatches[epoch]) {
    ticketBatches[epoch] = {
      count: 0,
      hadSuccess: false,
      renewedTicket: '',
      pendingExpireTicket: '',
      waiters: [],
    }
  }
  return ticketBatches[epoch]
}

function finalizeTicketBatch(epoch, batch) {
  if (!batch) return
  if (batch.count <= 0) {
    var outcome = 'done'
    if (epoch !== requestEpoch) {
      outcome = 'stale'
    } else if (batch.renewedTicket) {
      outcome = 'renewed'
    } else if (batch.hadSuccess) {
      outcome = 'alive'
    } else if (batch.pendingExpireTicket) {
      if (batch.pendingExpireTicket === loadSessionTicket()) {
        clearSessionTicket(batch.pendingExpireTicket, { keepEpoch: true })
      }
      outcome = 'expired'
    }
    delete ticketBatches[epoch]
    resolveBatchWaiters(batch, outcome)
  }
}

/**
 * 统一协调携带 sessionTicket 的云函数并发请求与续期：
 *   - 同一会话批次内并发请求先返回 1002 时，先退出在途计数再等待同批兄弟落地（不死锁、不提前清票据）；
 *   - 兄弟请求续期出新票据后立即唤醒等待中的请求并最多自动重试一次；
 *   - 仅在整批全部结束且无成功/续期时才真正清理过期票据，并向等待中的请求返回真实 expiredResult；
 *   - 换号或清缓存（advanceAccount 递增 requestEpoch）立即唤醒所有等待请求返回 staleResult，禁止用新账号票据重试旧请求。
 */
function executeTicketCloudCall(buildReqData, onResult, opts, retried) {
  var ticket = loadSessionTicket()
  if (!ticket) {
    return Promise.resolve(opts.noTicketResult)
  }
  if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.callFunction) {
    return Promise.resolve({ ok: false, msg: opts.noCloudMsg || '云开发能力未初始化，暂时无法查询' })
  }
  var epoch = requestEpoch
  var requestTicket = ticket
  var batch = getTicketBatch(epoch)
  batch.count += 1
  var call
  try {
    call = wx.cloud.callFunction({
      name: 'getSchedule',
      data: buildReqData(requestTicket),
    })
  } catch (e) {
    batch.count = Math.max(0, batch.count - 1)
    finalizeTicketBatch(epoch, batch)
    return Promise.resolve({ ok: false, msg: (e && e.message) || '云函数调用失败' })
  }
  return Promise.resolve(call).then(function (res) {
    batch.count = Math.max(0, batch.count - 1)
    if (epoch !== requestEpoch) {
      finalizeTicketBatch(epoch, batch)
      return staleResult()
    }
    var r = res && res.result
    if (!r || typeof r !== 'object') {
      finalizeTicketBatch(epoch, batch)
      return { ok: false, msg: opts.emptyResultMsg || '云函数未返回结果，请确认已部署最新版 getSchedule' }
    }
    if (r.code === 1002) {
      var curTicket = loadSessionTicket()
      if (curTicket && curTicket !== requestTicket) {
        finalizeTicketBatch(epoch, batch)
        if (!retried) {
          return executeTicketCloudCall(buildReqData, onResult, opts, true)
        }
        return staleResult()
      }
      if (batch.count > 0) {
        batch.pendingExpireTicket = requestTicket
        return new Promise(function (resolve) {
          batch.waiters.push(function (outcome) {
            if (epoch !== requestEpoch || outcome === 'stale') {
              resolve(staleResult())
              return
            }
            var nextTicket = loadSessionTicket()
            if (!retried && nextTicket && (outcome === 'renewed' || outcome === 'alive' || nextTicket !== requestTicket)) {
              resolve(executeTicketCloudCall(buildReqData, onResult, opts, true))
              return
            }
            resolve(opts.expiredResult(r))
          })
        })
      }
      if (batch.hadSuccess && !retried && curTicket) {
        delete ticketBatches[epoch]
        resolveBatchWaiters(batch, 'alive')
        return executeTicketCloudCall(buildReqData, onResult, opts, true)
      }
      batch.pendingExpireTicket = ''
      clearSessionTicket(requestTicket, { keepEpoch: true })
      delete ticketBatches[epoch]
      resolveBatchWaiters(batch, 'expired')
      return opts.expiredResult(r)
    }
    if (r.code === 0) {
      batch.pendingExpireTicket = ''
      var ticketSaved = true
      var renewedNow = false
      var newTicket = r.data && r.data.sessionTicket
      if (!opts.delegateTicketSave) {
        batch.hadSuccess = true
        if (newTicket) {
          var latest = loadSessionTicket()
          if (!latest || latest === requestTicket || latest === batch.renewedTicket) {
            ticketSaved = saveSessionTicket(newTicket, true)
            if (ticketSaved) {
              batch.renewedTicket = newTicket
              renewedNow = true
            }
          }
        }
      }
      var out = onResult(r, { requestTicket: requestTicket, ticketSaved: ticketSaved, batch: batch })
      if (opts.delegateTicketSave && out && out.ok) {
        batch.hadSuccess = true
        if (newTicket && out.ticketSaved !== false) {
          batch.renewedTicket = newTicket
          renewedNow = true
        }
      }
      var batchDone = batch.count <= 0
      if (batchDone) delete ticketBatches[epoch]
      if (renewedNow) {
        resolveBatchWaiters(batch, 'renewed')
      } else if (batchDone) {
        resolveBatchWaiters(batch, batch.hadSuccess ? 'alive' : 'done')
      }
      return out
    }
    finalizeTicketBatch(epoch, batch)
    return onResult(r, { requestTicket: requestTicket, ticketSaved: true, batch: batch })
  }).catch(function (err) {
    batch.count = Math.max(0, batch.count - 1)
    finalizeTicketBatch(epoch, batch)
    var msg = (err && (err.errMsg || err.message)) || '云函数调用失败'
    if (opts.detectNotFound && /not\s*found|FunctionName|cloud function/i.test(msg)) {
      msg = '云函数 getSchedule 未部署，请在开发者工具中右键上传并部署'
    }
    return { ok: false, msg: msg }
  })
}

/** 空闲教室：拉取校区/教学楼/场地类别等下拉元数据（同会话内去重复用在途请求） */
function fetchRoomMetaViaCloud() {
  if (inflightRoomMeta && inflightRoomMeta.epoch === requestEpoch) {
    return inflightRoomMeta.promise
  }
  var capturedEpoch = requestEpoch
  var promise = executeTicketCloudCall(
    function (ticket) { return { action: 'roomMeta', sessionTicket: ticket } },
    function (r, ctx) {
      if (r.code === 0 && r.data) {
        if (r.data.meta) saveRoomMeta(r.data.meta)
        return { ok: true, data: r.data, ticketSaved: ctx.ticketSaved }
      }
      return { ok: false, msg: r.msg || '加载筛选条件失败，请重试' }
    },
    {
      noTicketResult: { ok: false, needReauth: true, msg: '请先登录教务或导入 Cookie 后再查询空教室' },
      expiredResult: function (r) {
        return { ok: false, needReauth: true, msg: r.msg || '教务会话已过期，请先重新登录或同步 Cookie' }
      },
    }
  )
  var entry = { epoch: capturedEpoch, promise: promise }
  inflightRoomMeta = entry
  return promise.then(function (res) {
    if (inflightRoomMeta === entry) inflightRoomMeta = null
    return res
  }, function (err) {
    if (inflightRoomMeta === entry) inflightRoomMeta = null
    throw err
  })
}

/** 空闲教室：按周次/星期/节次/校区/楼号等条件实时查询 */
function queryEmptyRoomsViaCloud(params) {
  var p = params || {}
  return executeTicketCloudCall(
    function (ticket) {
      return {
        action: 'queryRooms',
        sessionTicket: ticket,
        needMeta: !!p.needMeta,
        xqh_id: p.xqh_id != null ? p.xqh_id : '1',
        xnm: p.xnm || '',
        xqm: p.xqm || '',
        cdlb_id: p.cdlb_id != null ? p.cdlb_id : '',
        lh: p.lh != null ? p.lh : '',
        qszws: p.qszws != null ? p.qszws : '',
        jszws: p.jszws != null ? p.jszws : '',
        cdmc: p.cdmc != null ? p.cdmc : '',
        weeks: p.weeks || [],
        days: p.days || [],
        sections: p.sections || [],
        page: p.page || 1,
        pageSize: p.pageSize || 50,
      }
    },
    function (r, ctx) {
      if (r.code === 0 && r.data) {
        if (r.data.meta) saveRoomMeta(r.data.meta)
        return { ok: true, data: r.data, ticketSaved: ctx.ticketSaved }
      }
      return { ok: false, msg: r.msg || '查询空教室失败，请重试' }
    },
    {
      noTicketResult: { ok: false, needReauth: true, msg: '请先登录教务或导入 Cookie 后再查询空教室' },
      expiredResult: function (r) {
        return { ok: false, needReauth: true, msg: r.msg || '教务会话已过期，请先重新登录或同步 Cookie' }
      },
    }
  )
}

/**
 * 研习室查询和预约（由 chaoxing 云函数代发）：
 * 优先使用学习通账号登录签发的本机会话票据；没有票据时回落到手动导入的 Cookie。
 * 显式传入 cookie 时（导入页验证）先用该 Cookie，不被旧票据覆盖。
 */
function reserveCloudCall(action, payload, explicitCookie) {
  var cancelling = action === 'reserveCancel'
  var writing = action === 'reserveSubmit' || cancelling
  var doneFlag = cancelling ? 'cancelled' : 'submitted'
  var unknown = cancelling
    ? { ok: false, uncertain: true, msg: '取消结果未确认，请刷新「我的预约」确认是否已取消' }
    : { ok: false, uncertain: true, msg: '预约结果未确认，请先查看我的预约，避免重复提交' }
  if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.callFunction) {
    return Promise.resolve({ ok: false, msg: '云开发能力未初始化，暂时无法查询研习室' })
  }
  var epoch = requestEpoch
  var auth = {}
  if (explicitCookie) {
    auth.cookie = explicitCookie
  } else if (library.getTicket()) {
    auth.sessionTicket = library.getTicket()
  } else if (library.getCookie()) {
    auth.cookie = library.getCookie()
  }
  var call
  try {
    call = wx.cloud.callFunction({
      name: 'chaoxing',
      data: Object.assign({ action: action }, auth, payload || {}),
    })
  } catch (e) {
    if (writing) return Promise.resolve(unknown)
    return Promise.resolve({ ok: false, msg: (e && e.message) || '云函数调用失败' })
  }
  return Promise.resolve(call).then(function (res) {
    if (epoch !== requestEpoch) return writing ? unknown : staleResult()
    var r = res && res.result
    if (writing && (!r || typeof r.code !== 'number' || r.code === 1003 ||
      (r.code === 0 && (!r.data || r.data[doneFlag] !== true)))) return unknown
    if (!r || typeof r !== 'object') {
      return { ok: false, msg: '云函数未返回结果，请确认已上传并部署 chaoxing' }
    }
    if (r.code === 0 && r.data && typeof r.data === 'object') {
      return { ok: true, data: r.data }
    }
    if (r.code === 1002) {
      return { ok: false, needAuth: true, msg: r.msg || '学习通登录状态已过期，请重新登录或导入 Cookie' }
    }
    return { ok: false, msg: r.msg || '查询研习室失败，请稍后重试' }
  }).catch(function (err) {
    if (writing) return unknown
    var msg = (err && (err.errMsg || err.message)) || '云函数调用失败'
    if (/not\s*found|FunctionName|cloud function/i.test(msg)) {
      msg = '云函数 chaoxing 未部署，请在开发者工具中右键上传并部署'
    }
    return { ok: false, msg: msg }
  })
}

function bookingFields(input) {
  return { app: input.app, itemId: input.itemId, date: input.date, start: input.start, end: input.end }
}

function prepareReserveBooking(input) {
  return reserveCloudCall('reservePrepare', bookingFields(input))
}

function submitReserveBooking(input) {
  if (!input || input.confirmed !== true) return Promise.resolve({ ok: false, msg: '请先确认预约信息' })
  var fields = bookingFields(input)
  fields.confirmed = true
  fields.remark = input.remark || ''
  fields.formValues = input.formValues && typeof input.formValues === 'object' ? input.formValues : {}
  return reserveCloudCall('reserveSubmit', fields)
}

/** 获取官方为某条预约记录生成的预约码图片（仅本人记录，云函数会先校验归属） */
function reserveQr(app, reserveUserId) {
  return reserveCloudCall('reserveQr', { app: app || 'study', reserveUserId: String(reserveUserId || '') })
}

function queryReserveOverview(explicitCookie, app) {
  return reserveCloudCall('reserveOverview', { app: app || 'study' }, explicitCookie || '')
}

function queryReserveBoard(itemId, startDate, endDate, app) {
  return reserveCloudCall('reserveBoard', {
    itemId: itemId,
    startDate: startDate,
    endDate: endDate,
    app: app || 'study',
  })
}

function queryReserveHistory(cpage) {
  return reserveCloudCall('reserveHistory', { cpage: cpage || 1, app: 'all' })
}

/** 取消本人某条待使用的预约（云函数先校验记录归属与状态） */
function cancelReserveBooking(app, reserveUserId) {
  return reserveCloudCall('reserveCancel', {
    app: app || 'study',
    reserveUserId: String(reserveUserId || ''),
  })
}

/** 读取两个预约分组中当前有效的本人预约，用于同步今日日程与周课表 */
function queryReserveCurrent() {
  return reserveCloudCall('reserveCurrent', { app: 'all' })
}

/** 用学习通账号密码登录（新云函数 chaoxing 直接调用学习通 passport2 登录并签发本机票据） */
function chaoxingLoginViaCloud(username, password) {
  if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.callFunction) {
    return Promise.resolve({ ok: false, msg: '云开发能力未初始化，暂时无法登录学习通' })
  }
  var epoch = requestEpoch
  var call
  try {
    call = wx.cloud.callFunction({
      name: 'chaoxing',
      data: { action: 'chaoxingLogin', username: username, password: password },
    })
  } catch (e) {
    return Promise.resolve({ ok: false, msg: (e && e.message) || '云函数调用失败' })
  }
  return Promise.resolve(call).then(function (res) {
    if (epoch !== requestEpoch) return staleResult()
    var r = res && res.result
    if (!r || typeof r !== 'object') {
      return { ok: false, msg: '云函数未返回结果，请确认已上传并部署 chaoxing' }
    }
    if (r.code === 0 && r.data && r.data.sessionTicket) {
      return { ok: true, data: r.data }
    }
    if (r.code === 1001 && r.data && r.data.mfa && r.data.mfaTicket) {
      return { ok: false, needMfa: true, msg: r.msg || '学习通要求短信验证，请输入收到的验证码', data: r.data }
    }
    return { ok: false, msg: r.msg || '学习通登录失败，请稍后重试', needReauth: r.code === 1003 }
  }).catch(function (err) {
    var msg = (err && (err.errMsg || err.message)) || '云函数调用失败'
    if (/not\s*found|FunctionName|cloud function/i.test(msg)) {
      msg = '云函数 chaoxing 未部署，请在开发者工具中右键上传并部署'
    }
    return { ok: false, msg: msg }
  })
}

/** 提交学习通登录的短信/动态二次验证码，成功后由云函数签发正式会话票据 */
function chaoxingMfaLoginViaCloud(mfaTicket, mfaCode) {
  if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.callFunction) {
    return Promise.resolve({ ok: false, msg: '云开发能力未初始化，暂时无法验证学习通验证码' })
  }
  var epoch = requestEpoch
  var call
  try {
    call = wx.cloud.callFunction({
      name: 'chaoxing',
      data: { action: 'chaoxingMfaLogin', mfaTicket: mfaTicket, mfaCode: mfaCode },
    })
  } catch (e) {
    return Promise.resolve({ ok: false, msg: (e && e.message) || '云函数调用失败' })
  }
  return Promise.resolve(call).then(function (res) {
    if (epoch !== requestEpoch) return staleResult()
    var r = res && res.result
    if (!r || typeof r !== 'object') {
      return { ok: false, msg: '云函数未返回结果，请稍后重试' }
    }
    if (r.code === 0 && r.data && r.data.sessionTicket) {
      return { ok: true, data: r.data }
    }
    return { ok: false, msg: r.msg || '验证码校验失败，请重试' }
  }).catch(function (err) {
    var msg = (err && (err.errMsg || err.message)) || '云函数调用失败'
    if (/not\s*found|FunctionName|cloud function/i.test(msg)) {
      msg = '云函数 chaoxing 未部署，请在开发者工具中右键上传并部署'
    }
    return { ok: false, msg: msg }
  })
}

/** 重发学习通登录的短信/动态验证码（沿用当前 MFA 票据） */
function chaoxingResendMfaViaCloud(mfaTicket) {
  if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.callFunction) {
    return Promise.resolve({ ok: false, msg: '云开发能力未初始化，暂时无法重发验证码' })
  }
  var epoch = requestEpoch
  var call
  try {
    call = wx.cloud.callFunction({
      name: 'chaoxing',
      data: { action: 'chaoxingMfaResend', mfaTicket: mfaTicket },
    })
  } catch (e) {
    return Promise.resolve({ ok: false, msg: (e && e.message) || '云函数调用失败' })
  }
  return Promise.resolve(call).then(function (res) {
    if (epoch !== requestEpoch) return staleResult()
    var r = res && res.result
    if (!r || typeof r !== 'object') {
      return { ok: false, msg: '云函数未返回结果，请稍后重试' }
    }
    if (r.code === 1001 || r.code === 0) {
      return { ok: true, msg: r.msg || '验证码已重发', data: r.data || {} }
    }
    return { ok: false, msg: r.msg || '验证码重发失败，请稍后重试' }
  }).catch(function (err) {
    var msg = (err && (err.errMsg || err.message)) || '云函数调用失败'
    if (/not\s*found|FunctionName|cloud function/i.test(msg)) {
      msg = '云函数 chaoxing 未部署，请在开发者工具中右键上传并部署'
    }
    return { ok: false, msg: msg }
  })
}

/** 复用会话票据静默同步（scope 默认 'current'） */
function syncViaTicket(scope) {
  var syncScope = scope === 'full' ? 'full' : 'current'
  return executeTicketCloudCall(
    function (ticket) {
      return {
        action: 'syncWithTicket',
        sessionTicket: ticket,
        scope: syncScope,
        skipGradeDetails: syncScope === 'current',
      }
    },
    function (r, ctx) {
      var latest = loadSessionTicket()
      if (r.data && latest && latest !== ctx.requestTicket && latest !== ctx.batch.renewedTicket) {
        r.data.sessionTicket = ''
      }
      return saveCloudResult(r, syncScope, false, false)
    },
    {
      delegateTicketSave: true,
      detectNotFound: true,
      noCloudMsg: '云开发能力未初始化，暂时无法同步',
      emptyResultMsg: '云函数未返回结果，请确认已上传并部署 getSchedule',
      noTicketResult: { ok: false, needLogin: true, code: 1002, msg: '登录态已过期，请重新登录' },
      expiredResult: function (r) {
        return { ok: false, needLogin: true, code: 1002, msg: r.msg || '教务会话已过期，请重新登录' }
      },
    }
  )
}

/** 复用会话票据按学期按需抓取成绩分项明细，并回填本地缓存 */
function fetchTermGradeDetailsViaTicket(yearText, term) {
  return executeTicketCloudCall(
    function (ticket) {
      return {
        action: 'syncWithTicket',
        sessionTicket: ticket,
        scope: 'gradeDetail',
        yearText: yearText,
        term: term,
      }
    },
    function (r, ctx) {
      if (r.code !== 0) {
        return { ok: false, msg: r.msg || '获取成绩明细失败，请重试' }
      }
      var data = r.data || {}
      var courses = Array.isArray(data.courses) ? data.courses : []
      patchCourseDetails(yearText, term, courses)
      return { ok: true, courses: courses, ticketSaved: ctx.ticketSaved }
    },
    {
      noTicketResult: { ok: false, needLogin: true, code: 1002, msg: '登录态已过期，请重新登录' },
      expiredResult: function (r) {
        return { ok: false, needLogin: true, code: 1002, msg: r.msg || '教务会话已过期，请重新登录' }
      },
    }
  )
}

function loadCreditProgress() {
  try {
    if (typeof wx === 'undefined' || !wx.getStorageSync) return null
    var d = wx.getStorageSync(CREDIT_PROGRESS_KEY)
    return (d && typeof d === 'object' && typeof d.source === 'string' && (d.source.indexOf('N255076') >= 0 || d.source.indexOf('N105515') >= 0)) ? cloneData(d) : null
  } catch (e) {
    return null
  }
}

function hasAnyCreditNumber(cp) {
  if (!cp || typeof cp !== 'object') return false
  return typeof cp.requiredTotal === 'number'
    || typeof cp.earnedTotal === 'number'
    || typeof cp.selectedTotal === 'number'
    || typeof cp.publicElectiveRequired === 'number'
    || typeof cp.innovationRequired === 'number'
}

function saveCreditProgress(cpData) {
  if (!cpData || typeof cpData !== 'object') return
  try {
    if (typeof wx !== 'undefined' && wx.setStorageSync) {
      wx.setStorageSync(CREDIT_PROGRESS_KEY, cloneData(cpData))
      return true
    }
  } catch (e) { return false }
  return false
}

/** 复用会话票据拉取 N255076/N105515 学业学分进度（独立隔离缓存，不影响 localData 契约） */
function fetchCreditProgressViaTicket() {
  return executeTicketCloudCall(
    function (ticket) {
      return {
        action: 'syncWithTicket',
        sessionTicket: ticket,
        scope: 'creditProgress',
      }
    },
    function (r, ctx) {
      if (r.code !== 0) {
        return { ok: false, msg: r.msg || '获取培养方案学分失败，请重试' }
      }
      var data = r.data || {}
      var cp = data.creditProgress || null
      if (!cp) {
        return {
          ok: false,
          needDeploy: true,
          msg: '云函数 getSchedule 尚未更新部署，请先在微信开发者工具上传并部署 cloudfunctions/getSchedule',
        }
      }
      if (!hasAnyCreditNumber(cp)) {
        return {
          ok: false,
          empty: true,
          msg: '教务页暂未返回培养方案学分，可先点「设置目标」手动填写',
          diag: data.diag || null,
        }
      }
      if (!saveCreditProgress(cp)) return { ok: false, msg: '方案学分未保存，请检查存储空间' }
      return { ok: true, creditProgress: cp, ticketSaved: ctx.ticketSaved }
    },
    {
      noTicketResult: { ok: false, needLogin: true, code: 1002, msg: '登录态已过期，请重新登录' },
      expiredResult: function (r) {
        return { ok: false, needLogin: true, code: 1002, msg: r.msg || '教务会话已过期，请重新登录' }
      },
    }
  )
}

module.exports = {
  loadLocalData: loadLocalData,
  displaySchedule: displaySchedule,
  loadTermConfig: loadTermConfig,
  saveLocalData: saveLocalData,
  clearLocalData: clearLocalData,
  getHistorySyncedAt: getHistorySyncedAt,
  hasRecentHistorySync: hasRecentHistorySync,
  mergeLocalData: mergeLocalData,
  patchCourseDetails: patchCourseDetails,
  saveCloudResult: saveCloudResult,
  saveManualResult: saveManualResult,
  matchDetailCourse: matchDetailCourse,
  loadSessionTicket: loadSessionTicket,
  loadSessionMeta: loadSessionMeta,
  saveSessionTicket: saveSessionTicket,
  clearSessionTicket: clearSessionTicket,
  getSessionTicketStatus: getSessionTicketStatus,
  hasUsefulRoomMeta: hasUsefulRoomMeta,
  loadRoomMeta: loadRoomMeta,
  saveRoomMeta: saveRoomMeta,
  isRoomMetaStale: isRoomMetaStale,
  loadClassroomPref: loadClassroomPref,
  saveClassroomPref: saveClassroomPref,
  loadCreditProgress: loadCreditProgress,
  saveCreditProgress: saveCreditProgress,
  fetchCreditProgressViaTicket: fetchCreditProgressViaTicket,
  CREDIT_PROGRESS_KEY: CREDIT_PROGRESS_KEY,
  runSyncFlow: runSyncFlow,
  guideFirstUse: guideFirstUse,
  loadDataFor: loadDataFor,
  syncViaCloud: syncViaCloud,
  syncViaCloudMfa: syncViaCloudMfa,
  syncViaTicket: syncViaTicket,
  fetchTermGradeDetailsViaTicket: fetchTermGradeDetailsViaTicket,
  smsInitViaCloud: smsInitViaCloud,
  smsSendViaCloud: smsSendViaCloud,
  smsLoginViaCloud: smsLoginViaCloud,
  fetchRoomMetaViaCloud: fetchRoomMetaViaCloud,
  queryEmptyRoomsViaCloud: queryEmptyRoomsViaCloud,
  queryReserveOverview: queryReserveOverview,
  queryReserveBoard: queryReserveBoard,
  queryReserveHistory: queryReserveHistory,
  cancelReserveBooking: cancelReserveBooking,
  queryReserveCurrent: queryReserveCurrent,
  prepareReserveBooking: prepareReserveBooking,
  submitReserveBooking: submitReserveBooking,
  reserveQr: reserveQr,
  chaoxingLoginViaCloud: chaoxingLoginViaCloud,
  chaoxingMfaLoginViaCloud: chaoxingMfaLoginViaCloud,
  chaoxingResendMfaViaCloud: chaoxingResendMfaViaCloud,
  invalidateLocalData: invalidateLocalData,
  getAccountEpoch: function () { return requestEpoch },
  getAccountResetVersion: function () { return accountResetVersion },
  getDataVersion: getDataVersion,
  isValidSchedule: isValidSchedule,
  LOCAL_KEY: LOCAL_KEY,
  SESSION_TICKET_KEY: SESSION_TICKET_KEY,
  SESSION_META_KEY: SESSION_META_KEY,
  ROOM_META_KEY: ROOM_META_KEY,
  CLASSROOM_PREF_KEY: CLASSROOM_PREF_KEY,
  ROOM_META_TTL_MS: ROOM_META_TTL_MS,
}

// 同步入口共享互斥；MFA 内部续请求仍属于同一操作。
;['syncViaCloud', 'syncViaCloudMfa', 'smsLoginViaCloud', 'syncViaTicket'].forEach(function (name) {
  var original = module.exports[name]
  module.exports[name] = function () {
    if (activeSync) return Promise.resolve({ ok: false, busy: true, msg: '正在同步，请稍候' })
    var token = {}
    activeSync = token
    function release() { if (activeSync === token) activeSync = null }
    var operation
    try { operation = original.apply(null, arguments) } catch (e) { release(); return Promise.resolve({ ok: false, msg: e.message || '同步失败' }) }
    return Promise.resolve(operation).then(function (result) { release(); return result }, function (error) { release(); throw error })
  }
})
