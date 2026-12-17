'use strict'
/**
 * 测试：Cookie 导入同步链路（云函数 getSchedule action=syncCookie）
 *
 * 全部 HTTP 被本地 axios 桩拦截，绝不联网。覆盖：
 *   正常 Cookie → code 0 四类齐全 / 成绩端点失败 → degraded.grades=true /
 *   选课记录失败 → code:-1 / Cookie 空、含换行、超长 → code:-1 /
 *   缺失 WFWSESSID 仍尝试 / 返回值与日志不含 Cookie 原文。
 */
const path = require('path')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')

const CF_DIR = paths.CF_DIR
const cf = require(path.join(CF_DIR, 'index.js'))
const axiosStub = require('axios')

const VALID_COOKIE = 'JSESSIONID=MOCKJSESSION123; route=mockroute; WFWSESSID=MOCKWFWSESSION456; CASTGC=MOCKCASTGC'
const SECRET_COOKIE = 'WFWSESSID=COOKIE_SECRET_TOKEN_9f3a; JSESSIONID=secJs123'

// 真实 Cookie 形态（用户实测样本；值替换为同长度假值，避免真实凭据入测试）：
// 形态 A：含空值段 _path=""，共 7 段；形态 B：无空值段，共 6 段。
const REAL_COOKIE_WITH_EMPTY = '_path=""; org.springframework.web.servlet.i18n.CookieLocaleResolver.LOCALE=zh_CN; '
  + 'MULTIFACTOR_BROWSER_FINGERPRINT=' + 'X'.repeat(32) + '; '
  + 'WFWSESSID=' + 'Y'.repeat(32) + '; '
  + 'ADCCookie-47873-sg_210.38.137.108=' + 'Z'.repeat(12) + '; '
  + 'urlss="https://jw.gdou.edu.cn/"; '
  + 'urlss_jw="https://jw.gdou.edu.cn/"'
const REAL_COOKIE_NO_EMPTY = 'org.springframework.web.servlet.i18n.CookieLocaleResolver.LOCALE=zh_CN; '
  + 'MULTIFACTOR_BROWSER_FINGERPRINT=' + 'X'.repeat(32) + '; '
  + 'WFWSESSID=' + 'Y'.repeat(32) + '; '
  + 'ADCCookie-47873-sg_210.38.137.108=' + 'Z'.repeat(12) + '; '
  + 'urlss="https://jw.gdou.edu.cn/"; '
  + 'urlss_jw="https://jw.gdou.edu.cn/"'

// ── 捕获 console（用于验证 Cookie 原文不外泄）──
const captured = []
;['log', 'warn', 'error', 'info'].forEach(function (level) {
  const orig = console[level].bind(console)
  console[level] = function () {
    const line = level + ': ' + Array.prototype.map.call(arguments, function (a) {
      return typeof a === 'string' ? a : JSON.stringify(a)
    }).join(' ')
    captured.push(line)
    orig.apply(null, arguments)
  }
})

function resetEnv() {
  delete process.env.KB_MOCK_FORCE_LOGIN_FAIL
  delete process.env.KB_MOCK_FAULT
  delete process.env.KB_MOCK_TERM_BAD
}

function containsCookie(text, cookie) {
  const raw = String(text || '')
  const segs = String(cookie).split(';').map(function (s) { return s.trim() }).filter(Boolean)
  return segs.some(function (seg) { return raw.indexOf(seg) >= 0 })
}

async function run() {
  kit.out('=== 测试：Cookie 导入同步 ===')
  kit.info('axios 桩来源: ' + require.resolve('axios'))

  // ───────── 场景 1：正常 Cookie ─────────
  resetEnv()
  const res = await cf.main({ action: 'syncCookie', cookie: VALID_COOKIE })
  if (!res.data) res.data = {}
  kit.ok('S1.1 返回 code===0', res.code === 0, '实际 code=' + res.code + ' msg=' + JSON.stringify(res.msg))
  kit.ok('S1.2 返回 msg===\'success\'', res.msg === 'success', '实际 msg=' + JSON.stringify(res.msg))
  kit.ok('S1.3 data 含四类数据键 + degraded + sessionTicket',
    Object.keys(res.data || {}).sort().join(',') === 'degraded,exams,grades,gxk,schedule,sessionTicket',
    '实际=' + Object.keys(res.data || {}).sort().join(','))
  kit.ok('S1.4 data.schedule.courses 非空',
    !!(res.data.schedule && Array.isArray(res.data.schedule.courses) && res.data.schedule.courses.length > 0),
    '实际=' + (res.data.schedule && res.data.schedule.courses ? res.data.schedule.courses.length : 'n/a'))
  kit.ok('S1.5 成绩非空且降级标记为 false',
    !!res.data.grades && !!res.data.grades.courses && res.data.grades.courses.length > 0
      && !!res.data.degraded && res.data.degraded.grades === false,
    'grades=' + (res.data.grades && res.data.grades.courses ? res.data.grades.courses.length : 'n/a')
      + ' degraded=' + JSON.stringify(res.data.degraded))
  kit.ok('S1.6 广选修非空', !!res.data.gxk && !!res.data.gxk.courses && res.data.gxk.courses.length > 0, '实际=' + JSON.stringify(res.data.gxk))
  kit.ok('S1.7 考试非空', !!res.data.exams && !!res.data.exams.exams && res.data.exams.exams.length > 0, '实际=' + JSON.stringify(res.data.exams))
  kit.ok('S1.8 degraded.exams===false', !!res.data.degraded && res.data.degraded.exams === false, '实际=' + JSON.stringify(res.data.degraded))

  // 数据端点确实带上了导入的 Cookie（核心 4 端点与成绩明细端点分开统计）
  const dataCalls = axiosStub.__reqLog.filter(function (r) {
    return r.url.indexOf('/https://jw.gdou.edu.cn/') >= 0 && r.url.indexOf('/cjcx/cjcx_cxCjxqGjh.html') < 0
  })
  const detailCalls = axiosStub.__reqLog.filter(function (r) {
    return r.url.indexOf('/cjcx/cjcx_cxCjxqGjh.html') >= 0
  })
  kit.ok('S1.9 四个数据端点各被调用 1 次（含 N2154 学期端点）', dataCalls.length === 4, '实际=' + dataCalls.length)
  kit.ok('S1.10 数据端点都带 WFWSESSID 会话 cookie',
    dataCalls.length === 4 && dataCalls.every(function (r) { return r.hasSessionCookie === true }), '')
  const importCookies = dataCalls.map(function (r) { return r.cookieHeader })
  kit.ok('S1.11 导入的 Cookie 被透传到数据端点',
    dataCalls.length === 4 && importCookies.every(function (c) { return c && c.indexOf('JSESSIONID=MOCKJSESSION123') >= 0 }),
    '实际=' + JSON.stringify(importCookies))
  kit.ok('S1.11b Cookie 同步链路也拉取成绩分项明细并透传 Cookie',
    detailCalls.length >= 1
      && detailCalls.every(function (r) { return r.hasSessionCookie === true && r.referer === 'https://wfw.gdou.edu.cn/' })
      && (res.data.grades.courses || []).some(function (c) { return Array.isArray(c.details) && c.details.length >= 2 }),
    'detailCalls=' + detailCalls.length)
  kit.ok('S1.12 正常路径 schedule.semester.source === \'N2154\'（N2154 真实学期信息生效）',
    !!(res.data.schedule && res.data.schedule.semester && res.data.schedule.semester.source === 'N2154'),
    '实际=' + (res.data.schedule && res.data.schedule.semester ? res.data.schedule.semester.source : 'n/a'))

  const overlap = require('./lib/overlap').overlap
  kit.ok('Cookie 导入不等待考试列表就能开始成绩明细请求',
    await overlap(axiosStub, 'kscx_cxXsksxxIndex', 'cjcx_cxCjxqGjh', () =>
      cf.main({ action: 'syncCookie', cookie: VALID_COOKIE })))
  const beforeSkip = axiosStub.__reqLog.length
  const skip = await cf.main({ action: 'syncCookie', cookie: VALID_COOKIE, scope: 'current', skipGradeDetails: true })
  kit.ok('Cookie 导入支持当前学期快速同步并跳过明细',
    skip.code === 0 && !axiosStub.__reqLog.slice(beforeSkip).some(e => e.url.includes('cjcx_cxCjxqGjh')))

  // ───────── 场景 2：成绩端点失败 → degraded.grades=true ─────────
  resetEnv()
  process.env.KB_MOCK_FAULT = 'grades'
  const res2 = await cf.main({ action: 'syncCookie', cookie: SECRET_COOKIE })
  if (!res2.data) res2.data = {}
  kit.ok('S2.1 成绩失败 -> 整体仍 code===0', res2.code === 0, '实际 code=' + res2.code + ' msg=' + JSON.stringify(res2.msg))
  kit.ok('S2.2 成绩失败 -> degraded.grades===true 且 degraded.exams===false',
    !!res2.data.degraded && res2.data.degraded.grades === true && res2.data.degraded.exams === false,
    '实际=' + JSON.stringify(res2.data.degraded))
  kit.ok('S2.3 成绩失败 -> grades 降级为 null', res2.data.grades === null, '实际=' + JSON.stringify(res2.data.grades))
  kit.ok('S2.4 成绩失败 -> gxk 随之降级为 null', res2.data.gxk === null, '实际=' + JSON.stringify(res2.data.gxk))
  kit.ok('S2.5 成绩失败 -> 课表仍完整(4条)', !!res2.data.schedule && res2.data.schedule.courses.length === 4, '实际=' + (res2.data.schedule ? res2.data.schedule.courses.length : 'n/a'))
  resetEnv()

  // ───────── 场景 3：选课记录失败 → 整体 code:-1 ─────────
  resetEnv()
  process.env.KB_MOCK_FAULT = 'electives'
  const res3 = await cf.main({ action: 'syncCookie', cookie: SECRET_COOKIE })
  kit.ok('S3.1 选课记录失败 -> code===-1', res3.code === -1, '实际 code=' + res3.code)
  kit.ok('S3.2 选课记录失败 -> msg 说明是选课记录失败', res3.msg.indexOf('选课记录（课表源）抓取失败') >= 0, '实际 msg=' + JSON.stringify(res3.msg))
  kit.ok('S3.3 选课记录失败 -> 不返回 data', !res3.data, '实际=' + JSON.stringify(res3.data))
  resetEnv()

  // ───────── 场景 4：Cookie 校验 ─────────
  const res4 = await cf.main({ action: 'syncCookie', cookie: '' })
  kit.ok('S4.1 空 Cookie -> code===-1', res4.code === -1, '实际 code=' + res4.code)
  kit.ok('S4.2 空 Cookie -> msg 提示内容为空', res4.msg.indexOf('内容为空') >= 0, '实际 msg=' + JSON.stringify(res4.msg))

  const res5 = await cf.main({ action: 'syncCookie' })
  kit.ok('S4.3 缺 cookie 字段 -> code===-1 且提示为空', res5.code === -1 && res5.msg.indexOf('内容为空') >= 0, '实际=' + JSON.stringify(res5))

  const res6 = await cf.main({ action: 'syncCookie', cookie: 'WFWSESSID=abc\nJSESSIONID=def' })
  kit.ok('S4.4 含换行的 Cookie -> code===-1', res6.code === -1, '实际 code=' + res6.code)
  kit.ok('S4.5 含换行的 Cookie -> msg 提示含换行', res6.msg.indexOf('换行') >= 0, '实际 msg=' + JSON.stringify(res6.msg))

  const bigCookie = 'WFWSESSID=' + new Array(9000).join('A') + '; JSESSIONID=x'
  const res7 = await cf.main({ action: 'syncCookie', cookie: bigCookie })
  kit.ok('S4.6 超 8KB Cookie -> code===-1', res7.code === -1, '实际 code=' + res7.code)
  kit.ok('S4.7 超 8KB Cookie -> msg 提示过长', res7.msg.indexOf('过长') >= 0, '实际 msg=' + JSON.stringify(res7.msg))

  const res8 = await cf.main({ action: 'syncCookie', cookie: 'not-a-valid-cookie' })
  kit.ok('S4.8 无任何有效 name=value -> code===-1', res8.code === -1, '实际 code=' + res8.code)

  // ───────── 场景 5：缺失 WFWSESSID 仍尝试（数据端点会重定向 -> 整体失败）─────────
  resetEnv()
  const res9 = await cf.main({ action: 'syncCookie', cookie: 'JSESSIONID=ONLYJSESSION123; route=mockroute' })
  kit.ok('S5.1 缺 WFWSESSID 仍尝试抓取（未被本地直接拒）',
    res9.code === -1 && res9.msg.indexOf('WFWSESSID') < 0, '实际 code=' + res9.code + ' msg=' + JSON.stringify(res9.msg))
  kit.ok('S5.2 缺 WFWSESSID -> 报登录态失效类原因', /重定向|失效|拒绝/.test(res9.msg), '实际 msg=' + JSON.stringify(res9.msg))
  resetEnv()

  // ───────── 场景 6：隐私——返回值与日志不含 Cookie 原文 ─────────
  kit.ok('S6.1 正常同步返回值不含 Cookie 原文', !containsCookie(JSON.stringify(res), VALID_COOKIE), '命中=' + JSON.stringify(JSON.stringify(res).match(/WFWSESSID=[^;"\s]*/g)))
  kit.ok('S6.2 返回值里没有 Cookie 值片段 WFWSESSID=MOCKWFWSESSION456', JSON.stringify(res).indexOf('MOCKWFWSESSION456') < 0, '')
  kit.ok('S6.3 成绩失败返回值不含 Cookie 原文', !containsCookie(JSON.stringify(res2), SECRET_COOKIE), '')
  kit.ok('S6.4 选课记录失败 msg 不含 Cookie 原文', !containsCookie(res3.msg, SECRET_COOKIE), '实际 msg=' + JSON.stringify(res3.msg))
  kit.ok('S6.5 含换行失败 msg 不含 Cookie 原文', !containsCookie(res6.msg, 'WFWSESSID=abc\nJSESSIONID=def'), '')
  kit.ok('S6.6 超长失败 msg 不含 Cookie 原文', !containsCookie(res7.msg, bigCookie), '')
  kit.ok('S6.7 console 输出不含 Cookie 原文',
    !captured.some(function (l) { return containsCookie(l, VALID_COOKIE) || containsCookie(l, SECRET_COOKIE) || containsCookie(l, bigCookie) }),
    '命中=' + JSON.stringify(captured.filter(function (l) { return containsCookie(l, VALID_COOKIE) || containsCookie(l, SECRET_COOKIE) || containsCookie(l, bigCookie) }).slice(0, 3)))

  // ───────── 场景 7：N2154 学期端点失败（非 JSON）→ 回落内置常量，整体仍成功 ─────────
  resetEnv()
  process.env.KB_MOCK_TERM_BAD = '1'
  const res10 = await cf.main({ action: 'syncCookie', cookie: VALID_COOKIE })
  if (!res10.data) res10.data = {}
  kit.ok('S7.1 N2154 失败 -> 整体仍 code===0', res10.code === 0, '实际 code=' + res10.code + ' msg=' + JSON.stringify(res10.msg))
  kit.ok('S7.2 N2154 失败 -> schedule.semester.source === \'builtin\'',
    !!(res10.data.schedule && res10.data.schedule.semester && res10.data.schedule.semester.source === 'builtin'),
    '实际=' + (res10.data.schedule && res10.data.schedule.semester ? res10.data.schedule.semester.source : 'n/a'))
  resetEnv()

  // ───────── 场景 8：真实 Cookie 形态 A（含空值段 _path=""，7 段）─────────
  resetEnv()
  const baseIdx8 = axiosStub.__reqLog.length
  const realRes = await cf.main({ action: 'syncCookie', cookie: REAL_COOKIE_WITH_EMPTY })
  if (!realRes.data) realRes.data = {}
  const realCalls = axiosStub.__reqLog.slice(baseIdx8)
    .filter(function (r) { return r.url.indexOf('/https://jw.gdou.edu.cn/') >= 0 })
  kit.ok('S8.1 真实形态A（含空值段）返回 code===0', realRes.code === 0,
    '实际 code=' + realRes.code + ' msg=' + JSON.stringify(realRes.msg))
  kit.ok('S8.2 数据端点收到的 Cookie 头逐字等于输入（trim 后）',
    realCalls.length >= 4 && realCalls.every(function (r) { return r.cookieHeader === REAL_COOKIE_WITH_EMPTY.trim() }),
    '实际=' + JSON.stringify(realCalls.map(function (r) { return r.cookieHeader })))
  kit.ok('S8.3 七段全部进入 Cookie 罐（含空值 _path=""）',
    realCalls.length >= 4
      && realCalls[0].cookieHeader.split('; ').length === 7
      && realCalls[0].cookieHeader.indexOf('_path=""') >= 0
      && REAL_COOKIE_WITH_EMPTY.split(';').map(function (s) { return s.trim() }).filter(Boolean)
        .every(function (s) { return realCalls[0].cookieHeader.indexOf(s) >= 0 }),
    '实际=' + JSON.stringify(realCalls[0] && realCalls[0].cookieHeader))
  kit.ok('S8.4 WFWSESSID 会话标记被识别（数据端点可带登录态）',
    realCalls.length >= 4 && realCalls.every(function (r) { return r.hasSessionCookie === true }), '')

  // ───────── 场景 9：真实 Cookie 形态 B（无空值段，6 段）─────────
  resetEnv()
  const baseIdx9 = axiosStub.__reqLog.length
  const realRes2 = await cf.main({ action: 'syncCookie', cookie: REAL_COOKIE_NO_EMPTY })
  if (!realRes2.data) realRes2.data = {}
  const realCalls2 = axiosStub.__reqLog.slice(baseIdx9)
    .filter(function (r) { return r.url.indexOf('/https://jw.gdou.edu.cn/') >= 0 })
  kit.ok('S9.1 真实形态B（无空值段）返回 code===0', realRes2.code === 0,
    '实际 code=' + realRes2.code + ' msg=' + JSON.stringify(realRes2.msg))
  kit.ok('S9.2 数据端点收到的 Cookie 头逐字等于输入（trim 后）',
    realCalls2.length >= 4 && realCalls2.every(function (r) { return r.cookieHeader === REAL_COOKIE_NO_EMPTY.trim() }),
    '实际=' + JSON.stringify(realCalls2.map(function (r) { return r.cookieHeader })))
  kit.ok('S9.3 六段全部进入 Cookie 罐（带点号/横杠的 name 完整保留）',
    realCalls2.length >= 4
      && realCalls2[0].cookieHeader.split('; ').length === 6
      && realCalls2[0].cookieHeader.indexOf('org.springframework.web.servlet.i18n.CookieLocaleResolver.LOCALE=zh_CN') >= 0
      && realCalls2[0].cookieHeader.indexOf('ADCCookie-47873-sg_210.38.137.108=') >= 0,
    '实际=' + JSON.stringify(realCalls2[0] && realCalls2[0].cookieHeader))
  resetEnv()

  kit.out('')
  kit.out('--- 捕获到的 Cookie 链路 console 输出（检查无 Cookie 原文）---')
  captured.forEach(function (l) { kit.out('  ' + l.slice(0, 160)) })

  kit.finish('测试 Cookie 同步')
}

run().catch(function (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})
