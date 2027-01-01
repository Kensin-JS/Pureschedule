// utils/build.js —— 教务原始 JSON → 小程序数据结构（移植自 server/build_schedule.js
// 与 server/build_grades_gxk_exams.js，逻辑逐字对齐；差异仅：
//   1) 无 fs，输出对象不写盘；2) 学期过滤/白名单脱敏在本模块内做，绝不收录
//      sjhm(手机号)/zjhm(证件号)/xh(学号)/xm(姓名) 等隐私字段。
//
// 输入：jwdata.js 抓到的三类原始 JSON（登录态下教务端点响应）
// 输出：{ schedule, grades, gxk, exams } —— 与 data/snapshot.js 同构

// 按北京时间估算常规学期。真实开学日、周数优先使用教务 N2154。
function semesterAt(now) {
  var d = new Date(now + 8 * 3600000)
  var month = d.getUTCMonth() + 1
  var year = d.getUTCFullYear() - (month < 8 ? 1 : 0)
  var term = month >= 2 && month < 8 ? 2 : 1
  var label = year + '-' + (year + 1)
  // 缺少校历时，取最接近 9 月 1 日 / 3 月 1 日的星期一。
  var monday = new Date(Date.UTC(term === 1 ? year : year + 1, term === 1 ? 8 : 2, 1))
  monday.setUTCDate(1 + 3 - (monday.getUTCDay() + 2) % 7)
  return {
    name: label + '学年第' + term + '学期',
    year: String(year), yearText: label, term: term,
    startDate: monday.toISOString().slice(0, 10), totalWeeks: 19,
  }
}

var SEMESTER = semesterAt(Date.now())
var CURRENT_TERM = {
  xnmc: SEMESTER.yearText,
  xqmc: String(SEMESTER.term),
}

// 小程序可能跨学期保留后台实例；云函数也可能复用同一个运行环境。
function refreshSemester(now) {
  var next = semesterAt(now === undefined ? Date.now() : now)
  if (SEMESTER.yearText === next.yearText && SEMESTER.term === next.term) return false
  Object.assign(SEMESTER, next)
  CURRENT_TERM.xnmc = next.yearText
  CURRENT_TERM.xqmc = String(next.term)
  return true
}

// 不内置任何学生信息：教务原始数据也没有可靠的学生字段时保持 null，
// 新用户不得看到其他人的姓名、学号、学院或班级。
var STUDENT = null

var SECTION_TIMES = {
  1: ['08:10', '08:55'], 2: ['09:00', '09:45'],
  3: ['10:15', '11:00'], 4: ['11:05', '11:50'],
  5: ['14:30', '15:15'], 6: ['15:20', '16:05'],
  7: ['16:30', '17:15'], 8: ['17:20', '18:05'],
  9: ['19:30', '20:15'], 10: ['20:25', '21:10'],
}

var DAY_MAP = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 }

// ── 通用工具 ──

function has(v) {
  return v !== undefined && v !== null && String(v).trim() !== ''
}

function val(obj, key, fallback) {
  var v = obj ? obj[key] : undefined
  return has(v) ? String(v).trim() : (fallback || '')
}

/** 兼容数组或 {items:[...]} 壳 */
function itemsOf(raw) {
  if (Array.isArray(raw)) return raw
  if (raw && Array.isArray(raw.items)) return raw.items
  return []
}

// ── 课表构建（= server/build_schedule.js main 循环）──

// 参考 gdou-shiguang-tools/week_parser.py 的归一化、分段单双周和停课规则。
// 教务导入允许裁剪；编辑器 strict 模式下任何越界都拒绝，避免静默丢课。
function parseWeeks(str, totalWeeks, info, strict) {
  var limit = Number(totalWeeks) || 0
  var selected = {}, excluded = {}, beyond = []
  var invalid = false
  var text = String(str || '').replace(/[０-９]/g, function (ch) {
    return String(ch.charCodeAt(0) - 65296)
  }).replace(/\s/g, '').replace(/[至－﹣—–~～]/g, '-').replace(/[、，；;]/g, ',')
    .replace(/週/g, '周').replace(/（/g, '(').replace(/）/g, ')')
  if (limit < 0 || limit > 53 || text.length > 512) return []
  text = text.replace(/\(?第?(\d+)(?:-(\d+))?周停课\)?/g, function (_, a, b) {
    var last = Number(b || a)
    if (+a < 1 || last < +a || last > 53 || (strict && limit && last > limit)) invalid = true
    else for (var k = +a; k <= last; k++) excluded[k] = true
    return ''
  })
  if (invalid) return []
  var parts = text.split(',')
  for (var i = 0; i < parts.length; i++) {
    var token = parts[i]
    if (!token) continue
    if (/^[单双]周?$/.test(token) && limit) token = '1-' + limit + token
    var m = token.match(/^第?(\d+)(?:周?-第?(\d+))?周?(?:\(?([单双])周?\)?)?$/)
    if (!m) return []
    var first = +m[1], end = +(m[2] || m[1])
    if (!first || end < first || end > 53 || (strict && limit && end > limit)) return []
    for (var j = first; j <= end; j++) {
      if (m[3] && j % 2 !== (m[3] === '单' ? 1 : 0)) continue
      selected[j] = true
    }
  }
  var weeks = [], stops = []
  for (var w = 1; w <= 53; w++) {
    if (excluded[w]) stops.push(w)
    else if (selected[w] && limit && w > limit) beyond.push(w)
    else if (selected[w]) weeks.push(w)
  }
  if (info) {
    info.excluded = stops
    info.outOfRange = beyond
  }
  return weeks
}

function parseSksj(sksj, totalWeeks) {
  var entries = []
  var re = /星期([一二三四五六日天])\s*第\s*(\d+)\s*(?:-\s*(\d+))?\s*节\s*\{([^}]*)\}/g
  var m
  while ((m = re.exec(String(sksj || ''))) !== null) {
    entries.push({
      day: DAY_MAP[m[1]],
      start: parseInt(m[2], 10),
      end: m[3] ? parseInt(m[3], 10) : parseInt(m[2], 10),
      weeks: parseWeeks(m[4], totalWeeks),
      weekStr: m[4],
    })
  }
  return entries
}

function cleanRoom(loc) {
  return String(loc || '').trim().replace(/\(多\)$/, '')
}

function teacherOf(jsxx) {
  var parts = String(jsxx || '').split('/')
  var name = (parts[1] || '').trim()
  var title = (parts[2] || '').trim()
  return { name: name, title: title === '无' ? '' : title }
}

/**
 * 当前学期判定（三份 build 副本同名同语义，便于一致性检查）。
 * 教务可能把学年写成 '2026-2027' / '2026-2027学年' / '2026-2027学年第一学期' 等变体，
 * 严格相等一旦遇到格式变化就会把全部记录滤掉（→ courses=0 → 同步报「未取到本学期课表数据」）。
 * 这里放宽为「前缀匹配」：xnmc 以 '2026-2027' 开头即命中；其它学年（如 '2025-2026'）
 * 不含该前缀，不会被误选。学期号 xqmc 仍严格相等。
 */
function isCurrentTerm(it) {
  if (!it) return false
  var xnmc = (it.xnmc === undefined || it.xnmc === null) ? '' : String(it.xnmc).trim()
  if (!xnmc) return false
  if (xnmc.indexOf(CURRENT_TERM.xnmc) !== 0) return false
  return String(it.xqmc) === CURRENT_TERM.xqmc
}

/**
 * 学期元信息：termInfo（N2154 真实值 {startDate,totalWeeks}）存在且合法时覆盖内置 SEMESTER，
 * 并标记 source='N2154'；否则用内置 SEMESTER 并标记 source='builtin'。
 * termInfo 为 null/undefined/字段缺失/越界时一律回落内置，绝不抛错。
 */
function semesterOf(termInfo) {
  var semester = {
    name: SEMESTER.name,
    year: SEMESTER.year,
    yearText: SEMESTER.yearText,
    term: SEMESTER.term,
    startDate: SEMESTER.startDate,
    totalWeeks: SEMESTER.totalWeeks,
  }
  if (termInfo && typeof termInfo === 'object') {
    var sd = termInfo.startDate
    var tw = termInfo.totalWeeks
    if (sd && /^\d{4}-\d{2}-\d{2}$/.test(String(sd))
      && tw && parseInt(tw, 10) >= 1 && parseInt(tw, 10) <= 30) {
      semester.startDate = String(sd)
      semester.totalWeeks = parseInt(tw, 10)
      semester.source = 'N2154'
      return semester
    }
  }
  semester.source = 'builtin'
  return semester
}

/** 提取一条选课记录的规范化学年与学期元信息（缺失时返回 null） */
function extractTermMeta(it) {
  if (!it || typeof it !== 'object') return null
  var rawYear = String(it.xnmc || '').trim()
  var ym = /^(\d{4}-\d{4})/.exec(rawYear)
  var yearText = ym ? ym[1] : ''
  if (!yearText && it.xnm && /^\d{4}$/.test(String(it.xnm).trim())) {
    var y0 = parseInt(String(it.xnm).trim(), 10)
    yearText = y0 + '-' + (y0 + 1)
  }
  var rawTerm = String(it.xqmc || '').trim()
  var tm = /^(\d+)/.exec(rawTerm)
  var termStr = tm ? tm[1] : ''
  if (!yearText || !termStr) return null
  return {
    key: yearText + '-' + termStr,
    yearText: yearText,
    termStr: termStr,
    term: parseInt(termStr, 10) || 0,
  }
}

/** 把一组选课记录转成白名单 courses / unscheduled 及最大周次 */
function buildScheduleItems(list, totalWeeks) {
  var courses = []
  var unscheduled = []
  var maxWeek = 0
  for (var i = 0; i < list.length; i++) {
    var it = list[i]
    var segs = parseSksj(it.sksj, totalWeeks)
    var locs = String(it.jxdd || '').split(';').map(function (s) { return s.trim() }).filter(Boolean)
    var t = teacherOf(it.jsxx)
    var base = {
      name: it.kcmc,
      courseCode: it.kch,
      classNo: it.jxbmc,
      type: it.xsmc || '理论',
      category: it.kclbmc || '',
      credit: parseFloat(it.xf) || 0,
      teacher: t.name,
      teacherTitle: t.title,
      classGroup: it.jxbzc || '',
      campus: it.xqhmc || '',
    }
    if (!segs.length) {
      unscheduled.push(Object.assign({}, base, { weeksText: it.qsjsz || '' }))
      continue
    }
    segs.forEach(function (seg, k) {
      if (Array.isArray(seg.weeks)) {
        for (var wi = 0; wi < seg.weeks.length; wi++) {
          if (seg.weeks[wi] > maxWeek) maxWeek = seg.weeks[wi]
        }
      }
      courses.push(Object.assign({}, base, {
        day: seg.day,
        sectionStart: seg.start,
        sectionEnd: seg.end,
        weeksText: seg.weekStr,
        weeks: seg.weeks,
        location: cleanRoom(locs[k] || locs[0] || ''),
      }))
    })
  }
  return { courses: courses, unscheduled: unscheduled, maxWeek: maxWeek }
}

// ── 学生画像（N255010 选课记录上的非身份字段，用于培养方案匹配）──

/** 文本字段白名单化：只接受字符串/有限数字，去首尾空白；其余一律 ''，输出恒为字符串 */
function profileText(v) {
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number' && isFinite(v)) return String(v)
  return ''
}

/** 年级名称 → 四位入学年（如 '2024级' → '2024'）；无法确定时返回 ''，不从其他字段推断 */
function enrollmentYear(v) {
  var m = /(?:^|\D)((?:19|20)\d{2})(?!\d)/.exec(profileText(v))
  return m ? m[1] : ''
}

/**
 * 从 N255010 选课记录提取学生画像：{campus, major, grade, direction}，全部字符串。
 * 来源仅为 xqhmc / zymc / njmc / zyfxmc 四个非身份字段，不采集 xh/xm/sjhm/zjhm 等身份标识。
 * 同一字段在多条记录中取值不一致时视为矛盾，输出 ''（不猜测、不投票、不取第一条）。
 */
function buildProfile(items) {
  var keys = ['campus', 'major', 'grade', 'direction']
  var seen = { campus: [], major: [], grade: [], direction: [] }
  if (!Array.isArray(items)) items = []
  for (var i = 0; i < items.length; i++) {
    var it = items[i]
    if (!it || typeof it !== 'object') continue
    var values = {
      campus: profileText(it.xqhmc),
      major: profileText(it.zymc),
      grade: enrollmentYear(it.njmc),
      direction: profileText(it.zyfxmc),
    }
    for (var k = 0; k < keys.length; k++) {
      var key = keys[k]
      var value = values[key]
      if (value && seen[key].indexOf(value) < 0) seen[key].push(value)
    }
  }
  return {
    campus: seen.campus.length === 1 ? seen.campus[0] : '',
    major: seen.major.length === 1 ? seen.major[0] : '',
    grade: seen.grade.length === 1 ? seen.grade[0] : '',
    direction: seen.direction.length === 1 ? seen.direction[0] : '',
  }
}

/** 选课记录（N255010）→ schedule（只保留白名单字段，隐私字段进不来；附加全学期 terms 数组） */
function buildSchedule(rawItems, termInfo) {
  var allItems = itemsOf(rawItems)
  var items = allItems.filter(function (it) {
    return isCurrentTerm(it)
  })
  var sem = semesterOf(termInfo)
  var curBuilt = buildScheduleItems(items, sem.totalWeeks)
  var profile = buildProfile(allItems)

  // 按学年学期分组构建全量 terms（按学年倒序、学期倒序排列，100% 向后兼容顶层字段）
  var groupMap = {}
  for (var i = 0; i < allItems.length; i++) {
    var meta = extractTermMeta(allItems[i])
    if (!meta) continue
    if (!groupMap[meta.key]) {
      groupMap[meta.key] = { meta: meta, list: [] }
    }
    groupMap[meta.key].list.push(allItems[i])
  }
  var curKey = CURRENT_TERM.xnmc + '-' + CURRENT_TERM.xqmc
  var terms = Object.keys(groupMap).map(function (k) {
    var g = groupMap[k]
    var isCur = g.meta.key === curKey
    var built = isCur ? curBuilt : buildScheduleItems(g.list, 0)
    return {
      key: g.meta.key,
      yearText: g.meta.yearText,
      term: g.meta.term,
      name: g.meta.yearText + '学年第' + g.meta.termStr + '学期',
      startDate: isCur ? sem.startDate : '',
      totalWeeks: isCur ? sem.totalWeeks : (built.maxWeek >= 16 ? built.maxWeek : 19),
      courses: built.courses,
      unscheduled: built.unscheduled,
    }
  }).sort(function (a, b) {
    return termOrder(b.yearText, b.term) - termOrder(a.yearText, a.term)
  })

  return {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    source: '小程序内登录教务直抓（选课记录 N255010），仅存本人课表',
    semester: sem,
    student: STUDENT,
    profile: profile,
    sectionTimes: SECTION_TIMES,
    courses: curBuilt.courses,
    unscheduled: curBuilt.unscheduled,
    terms: terms,
  }
}

// ── 成绩/公选课/考试构建（= server/build_grades_gxk_exams.js main）──

var G = {
  courseCode: 'kch_id', courseName: 'kcmc', nature: 'kcxzmc', category: 'kclbmc',
  type: 'kklxdm', group: 'kcgsmc', score: 'cj', makeup: 'bfzcj', gp: 'jd',
  credit: 'xf', teacher: 'jsxm', teachingClass: 'jxbmc', examMode: 'khfsmc',
  yearText: 'xnmmc', term: 'xqmmc',
}

var E = {
  courseName: 'kcmc', examName: 'ksmc', date: 'ksrq', time: 'kssj',
  location: 'cdmc', building: 'jxlmc', buildingNo: 'lh', teacher: 'jsxx',
  classGroup: 'jxbzc', campus: 'xqmc',
}

function termOrder(yearLabel, term) {
  var y = parseInt(yearLabel, 10) || 0
  var t = parseInt(term, 10) || 0
  return y * 10 + t
}

function splitCourseName(raw) {
  var s = String(raw || '')
  var i = s.indexOf('/')
  if (i < 0) return { code: '', name: s.trim() }
  return { code: s.slice(0, i).trim(), name: s.slice(i + 1).trim() }
}

function teacherName(raw) {
  var s = String(raw || '')
  var i = s.indexOf('/')
  if (i < 0) return s.trim()
  return s.slice(i + 1).trim()
}

function cleanRoomSuffix(loc) {
  return String(loc || '').replace(/\(多\)\s*$/, '').trim()
}

function buildGrades(rawGrades) {
  // 入参 null/undefined = 该端点抓取失败（降级）：返回 null，让调用方能区分
  // 「本来就没有数据」与「抓取失败」；前端据此落盘 null，而不是一个空结构
  // （空结构是 truthy，会被误当成有数据）。
  if (rawGrades === undefined || rawGrades === null) return null
  var gradeItems = itemsOf(rawGrades)
  var courses = []
  var semesterMap = {}
  for (var i = 0; i < gradeItems.length; i++) {
    var it = gradeItems[i]
    var courseName = val(it, G.courseName)
    if (!courseName) continue
    var yearLabel = val(it, G.yearText)
    var term = val(it, G.term)
    if (yearLabel && term) {
      var key = yearLabel + '|' + term
      if (!semesterMap[key]) {
        semesterMap[key] = { year: yearLabel, yearLabel: yearLabel, term: parseInt(term, 10) || 0 }
      }
    }
    var obj = {
      courseName: courseName,
      courseCode: val(it, G.courseCode) || val(it, 'kch'),
      category: val(it, G.category),
      nature: val(it, G.nature),
      type: val(it, G.type),
      group: val(it, G.group),
      score: val(it, G.score),
      // 键名用原始字段名 bfzcj：成绩详情弹层（grades.js onShowDetail）读的是 c.bfzcj，
      // 此前输出 makeupScore 无人读取，导致补考成绩恒显示「—」
      bfzcj: val(it, G.makeup),
      gp: val(it, G.gp),
      credit: val(it, G.credit),
      teacher: val(it, G.teacher),
      teachingClass: val(it, G.teachingClass),
      examMode: val(it, G.examMode),
      yearText: yearLabel,
      term: term,
      className: val(it, 'kcbj'),
    }
    if (Array.isArray(it.cjfx) && it.cjfx.length > 0) {
      var details = []
      for (var di = 0; di < it.cjfx.length; di++) {
        var d = it.cjfx[di]
        if (!d || typeof d !== 'object') continue
        var dn = String(d.name == null ? '' : d.name).trim()
        if (!dn) continue
        details.push({
          name: dn,
          ratio: String(d.ratio == null ? '' : d.ratio).trim(),
          score: String(d.score == null ? '' : d.score).trim(),
        })
      }
      if (details.length > 0) obj.details = details
    }
    courses.push(obj)
  }
  var semesters = Object.keys(semesterMap).map(function (k) { return semesterMap[k] })
    .sort(function (a, b) { return termOrder(a.yearLabel, a.term) - termOrder(b.yearLabel, b.term) })
  return { schemaVersion: 1, generatedAt: new Date().toISOString(), semesters: semesters, courses: courses }
}

function buildGxk(gradesOut) {
  // 成绩为 null（降级）时公选课同样无法构建 → null
  if (gradesOut === undefined || gradesOut === null) return null
  var gxkCourses = (gradesOut.courses || [])
    .filter(function (c) { return c.type === '通识选修课' })
    .map(function (c) {
      return {
        courseName: c.courseName, courseCode: c.courseCode, group: c.group || '',
        score: c.score, gp: c.gp, credit: c.credit, yearText: c.yearText, term: c.term,
        teachingClass: c.teachingClass, teacher: c.teacher, examMode: c.examMode, nature: c.nature,
      }
    })
  return { schemaVersion: 1, generatedAt: new Date().toISOString(), courses: gxkCourses }
}

function buildExams(rawExams) {
  // 入参 null/undefined = 该端点抓取失败（降级）：返回 null（原因同上）
  if (rawExams === undefined || rawExams === null) return null
  var examItems = itemsOf(rawExams)
  var exams = []
  for (var i = 0; i < examItems.length; i++) {
    var it = examItems[i]
    var cn
    if (has(it.kch)) {
      cn = { code: val(it, 'kch'), name: val(it, E.courseName) }
    } else {
      cn = splitCourseName(val(it, E.courseName))
    }
    var date = val(it, E.date)
    var time = val(it, E.time)
    if (!date && time) {
      var m = time.match(/^(\d{4}-\d{2}-\d{2})\s*\(([^)]+)\)$/)
      if (m) { date = m[1]; time = m[2] }
    }
    exams.push({
      courseName: cn.name,
      courseCode: cn.code,
      examName: val(it, E.examName),
      yearText: val(it, 'xnmmc') || val(it, 'xnmc'),
      term: val(it, 'xqmmc'),
      date: date,
      time: time,
      location: cleanRoomSuffix(val(it, E.location)),
      building: val(it, E.building),
      buildingNo: val(it, E.buildingNo),
      // 教师：桌面端在 jsxx（"工号/姓名"），移动端 HTML 解析写在 jsxm，两者都兜底，
      // 否则移动端来源的考试数据教师恒为空。
      teacher: teacherName(val(it, E.teacher) || val(it, 'jsxm')),
      classGroup: val(it, E.classGroup),
      campus: val(it, 'cdxqmc') || val(it, E.campus),
    })
  }
  return { schemaVersion: 1, generatedAt: new Date().toISOString(), exams: exams }
}

/** 总入口：三类原始 JSON → {schedule, grades, gxk, exams}；termInfo 为可选第 4 参
 *  （N2154 真实学期信息，null 安全），仅作用于 schedule.semester。 */
function buildAll(rawSchedule, rawGrades, rawExams, termInfo) {
  var schedule = buildSchedule(rawSchedule, termInfo)
  var grades = buildGrades(rawGrades)
  var gxk = buildGxk(grades)
  var exams = buildExams(rawExams)
  return { schedule: schedule, grades: grades, gxk: gxk, exams: exams }
}

module.exports = {
  semesterAt: semesterAt,
  refreshSemester: refreshSemester,
  buildAll: buildAll,
  buildSchedule: buildSchedule,
  buildGrades: buildGrades,
  buildGxk: buildGxk,
  buildExams: buildExams,
  parseWeeks: parseWeeks,
  parseSksj: parseSksj,
  isCurrentTerm: isCurrentTerm,
  CURRENT_TERM: CURRENT_TERM,
  SEMESTER: SEMESTER,
  SECTION_TIMES: SECTION_TIMES,
}
