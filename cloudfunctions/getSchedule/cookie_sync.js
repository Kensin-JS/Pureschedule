/**
 * cloudfunctions/getSchedule/cookie_sync.js —— Cookie 导入同步链路
 *
 * 用户在电脑浏览器登录教务后复制 Cookie，粘进小程序 → 云函数跳过 CAS 登录，
 * 直接用该 Cookie 抓三个数据端点 → build → 返回。
 *
 * 入参：{ action:'syncCookie', cookie: 'a=1; b=2' }（由 index.js 的 main 转发进来）
 * 出参：与 exports.main 完全同构：
 *   成功 { code:0, msg:'success', data:{ schedule, grades, gxk, exams,
 *            degraded:{ grades:boolean, exams:boolean } } }
 *   失败 { code:-1, msg:'中文原因' }
 *
 * 抓取失败语义与 exports.main 一致：
 *   - 选课记录（课表源）失败 = 整体失败（code:-1，不进 degraded）
 *   - 成绩 / 考试失败 = degraded（对应字段降级为 null，整体仍 code:0）
 *   - 课表为空 = code:-1（同 exports.main 的报错风格）
 *
 * 隐私红线：cookie 原文绝不进入任何返回值 / 日志；错误信息里整串与每个
 * name=value 片段一律替换成 ***。日志只打印 cookie 名称。
 *
 * 依赖：index.js 通过 handle 的第二个参数传入
 *   { postJwJson, itemsOf, ENDPOINTS, QUERY_BODY, ELECTIVES_BODY,
 *     build, createBudget, TOTAL_TIMEOUT, createJar, fetchTermInfo }。
 */
'use strict'

var MAX_COOKIE_BYTES = 8192

/** 把 cookie 原文的整串与每个 name=value 片段（含值）从文本里替换成 *** */
function maskCookie(msg, cookie) {
  var out = String(msg || '')
  if (!cookie) return out
  var segs = String(cookie).split(';')
  for (var i = 0; i < segs.length; i++) {
    var s = String(segs[i]).trim()
    var eq = s.indexOf('=')
    if (eq <= 0) continue
    var name = s.slice(0, eq)
    var value = s.slice(eq + 1)
    out = out.split(s).join('***')
    if (value) out = out.split(value).join('***')
  }
  out = out.split(String(cookie)).join('***')
  return out
}

/** 与 index.js 的 safeMessage 同构，额外把 cookie 原文/片段全部脱敏 */
function safeMessage(err, cookie) {
  var msg = (err && err.message) ? String(err.message) : String(err || '未知错误')
  msg = maskCookie(msg, cookie)
  msg = msg.replace(/\s+/g, ' ').trim()
  return msg || '同步失败，请稍后重试'
}

/**
 * Cookie 导入同步入口。
 * @param {object} ev 云函数事件
 * @param {object} h  index.js 传入的内部函数与常量
 */
exports.handle = async function (ev, h) {
  var e = ev || {}
  var raw = String(e.cookie || '')

  // ── 入参校验（全部返回中文原因，且绝不夹带 cookie 原文）──
  if (!raw.trim()) {
    return { code: -1, msg: 'Cookie 内容为空，请从电脑浏览器复制完整的 Cookie 后粘贴' }
  }
  if (/[\r\n]/.test(raw)) {
    return { code: -1, msg: 'Cookie 内容包含换行，请只复制一整行 Cookie' }
  }
  if (raw.length > MAX_COOKIE_BYTES) {
    return { code: -1, msg: 'Cookie 内容过长（超过 ' + (MAX_COOKIE_BYTES / 1024) + 'KB），请只复制必要项' }
  }

  try {
    // createJar 建罐：只放 name=value
    var jar = h.createJar()
    var segs = raw.split(';')
    segs.forEach(function (seg) {
      var s = String(seg).trim()
      if (s.indexOf('=') > 0) jar.update(s)
    })
    if (jar.names().length === 0) {
      return { code: -1, msg: '未解析到有效的 Cookie，请粘贴形如 a=1; b=2 的整行内容' }
    }
    // WFWSESSID 是期望项；缺失仍尝试（个别网关会用其它会话名，最终以数据端点返回为准）
    if (!jar.has('WFWSESSID')) {
      console.warn('[getSchedule] 导入的 Cookie 未包含 WFWSESSID，仍尝试抓取；已有 cookie：' + jar.names().join(','))
    }

    var budget = h.createBudget(h.TOTAL_TIMEOUT)
    var isCurrent = e.scope === 'current'
    var electivesBody = (isCurrent && h.CUR_ELECTIVES_BODY) ? h.CUR_ELECTIVES_BODY : h.ELECTIVES_BODY
    var examsBody = (isCurrent && h.CUR_QUERY_BODY) ? h.CUR_QUERY_BODY : h.QUERY_BODY

    // 选课记录（课表源）：失败 = 整体失败
    var scheduleRes = await h.postJwJson(h.ENDPOINTS.electives, electivesBody, jar, budget)
      .then(function (p) { return { items: h.itemsOf(p), err: null } })
      .catch(function (err) { return { items: null, err: err } })
    budget.check()
    if (scheduleRes.err) {
      throw new Error('选课记录（课表源）抓取失败：' + scheduleRes.err.message)
    }
    var rawSchedule = scheduleRes.items || []

    // 成绩 / 考试：失败 = degraded；N2154 学期信息失败返回 null，由 build 回落内置常量
    var pair = await Promise.all([
      h.postJwJson(h.ENDPOINTS.grades, h.QUERY_BODY, jar, budget)
        .then(function (p) { return { items: h.itemsOf(p), err: null } })
        .catch(function (err) { return { items: null, err: err } }),
      h.postJwJson(h.ENDPOINTS.exams, examsBody, jar, budget)
        .then(function (p) { return { items: h.itemsOf(p), err: null } })
        .catch(function (err) { return { items: null, err: err } }),
      h.fetchTermInfo(jar, budget)
        .then(function (t) { return { termInfo: t, err: null } })
        .catch(function (err) { return { termInfo: null, err: err } }),
    ])
    budget.check()
    var rawGrades = pair[0].items
    var rawExams = pair[1].items
    var termInfo = pair[2].termInfo
    if (pair[0].err) console.warn('[getSchedule] 成绩抓取失败（降级为空）:', pair[0].err.message)
    if (pair[1].err) console.warn('[getSchedule] 考试抓取失败（降级为空）:', pair[1].err.message)

    var degraded = { grades: !!pair[0].err, exams: !!pair[1].err }

    // 拉取每门课的平时/期末/占比分项明细（带预算守卫，单门异常静默跳过；current 模式仅拉本学期）
    if (Array.isArray(rawGrades) && rawGrades.length > 0 && typeof h.fetchGradeDetails === 'function') {
      await h.fetchGradeDetails(rawGrades, jar, budget, isCurrent ? { currentOnly: true } : null)
    }

    // 构建四类数据（逻辑与 miniprogram/utils/build.js 完全同源）；
    // termInfo 为 N2154 真实学期信息，null 时与改动前行为完全一致（回落内置 SEMESTER）
    var built = h.build.buildAll(rawSchedule, rawGrades, rawExams, termInfo)

    // 课表为空 = 整体失败，同 exports.main 的报错风格
    if (!built.schedule || !Array.isArray(built.schedule.courses) || built.schedule.courses.length === 0) {
      var xnmcSeen = []
      for (var i = 0; i < rawSchedule.length && xnmcSeen.length < 5; i++) {
        var v = rawSchedule[i] && rawSchedule[i].xnmc
        if (v === undefined || v === null) continue
        var s = String(v).trim()
        if (!s || xnmcSeen.indexOf(s) !== -1) continue
        xnmcSeen.push(s)
      }
      var hit = (typeof h.build.isCurrentTerm === 'function')
        ? rawSchedule.filter(function (it) { return h.build.isCurrentTerm(it) }).length
        : 0
      return {
        code: -1,
        msg: '未取到本学期课表数据（选课记录 ' + rawSchedule.length + ' 条，命中本学期 ' + hit + ' 条）；'
          + '教务返回的学年字段取值：' + (xnmcSeen.length ? xnmcSeen.join(' / ') : '（无）')
          + '；若教务改了学年写法或本学期已变更，请更新 build.js 里的 SEMESTER / CURRENT_TERM 常量',
      }
    }

    // 日志只打数量与 cookie 名称，绝不打 cookie 值
    console.log('[getSchedule] Cookie 同步完成：课表 ' + built.schedule.courses.length
      + ' 段 / 无固定时段 ' + built.schedule.unscheduled.length
      + ' / 成绩 ' + (built.grades ? built.grades.courses.length : 0)
      + ' / 公选 ' + (built.gxk ? built.gxk.courses.length : 0)
      + ' / 考试 ' + (built.exams ? built.exams.exams.length : 0)
      + ' / 降级 ' + (degraded.grades ? '成绩 ' : '') + (degraded.exams ? '考试' : '')
      + ' / cookie ' + jar.names().join(','))

    return {
      code: 0,
      msg: 'success',
      data: {
        schedule: built.schedule,
        grades: built.grades,
        gxk: built.gxk,
        exams: built.exams,
        degraded: degraded,
        sessionTicket: (typeof h.buildSessionTicket === 'function') ? h.buildSessionTicket(jar) : '',
      },
    }
  } catch (err) {
    var msg = safeMessage(err, raw) // 兜底脱敏：cookie 原文即使意外夹进异常文本也不会外泄
    console.error('[getSchedule] Cookie 同步失败:', msg)
    return { code: -1, msg: msg }
  }
}
