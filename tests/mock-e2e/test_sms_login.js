'use strict'
/**
 * 测试：验证码登录（smsInit / smsSend / smsLogin）+ 教务首页全超时精准报错
 * 全程离线 mock，不发起任何真实网络请求。
 */
const path = require('path')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')

process.env.KB_MOCK_CHEERIO = 'off'
process.env.KB_JW_RETRY_DELAY_MS = '5'

const axiosStub = require('axios')
const origRequest = axiosStub.request

const state = {
  jwTimeoutAll: false,
  probe901: false,
  loginPost502Remain: 0,
}

axiosStub.request = function (config) {
  const cfg = config || {}
  const url = String(cfg.url || '')
  const method = String(cfg.method || 'GET').toUpperCase()
  if (state.loginPost502Remain > 0 && method === 'POST' && /\/authserver\/login$/.test(url)) {
    state.loginPost502Remain -= 1
    axiosStub.__reqLog.push({ method: method, url: url, status: 502, referer: '', cookieHeader: '', body: '<502>' })
    return Promise.resolve({ status: 502, statusText: 'Bad Gateway', data: '<html><title>502 Bad Gateway</title></html>', headers: {}, config: {} })
  }
  if (state.jwTimeoutAll && method === 'GET' && /\/https:\/\/jw\.gdou\.edu\.cn\/?$/.test(url)) {
    return Promise.reject({ code: 'ECONNABORTED', message: 'timeout of 12000ms exceeded' })
  }
  if (state.probe901 && method === 'POST' && url.indexOf('/xkcx/xkmdcx_cxXkmdcxIndex.html') >= 0) {
    return Promise.resolve({ status: 901, statusText: '', data: '901', headers: {}, config: {} })
  }
  return origRequest(cfg)
}

const cf = require(path.join(paths.CF_DIR, 'index.js'))

const FAKE_MOBILE = '13800000000'
const FAKE_CAPTCHA = 'ABCD'
const FAKE_SMS_CODE = '654321'

function reset() {
  state.jwTimeoutAll = false
  state.probe901 = false
  state.loginPost502Remain = 0
  delete process.env.KB_MOCK_SMS_SEND
  delete process.env.KB_MOCK_SMS_LOGIN_FAIL
  delete process.env.KB_MOCK_LOGIN_TIP
}

async function run() {
  kit.out('=== 测试：验证码登录（smsInit / smsSend / smsLogin）与超时精准报错 ===')

  // ── 场景 1：smsInit 拉取图形验证码 + 加密票据 ──
  reset()
  const r1 = await cf.main({ action: 'smsInit' })
  kit.ok('SM1.1 smsInit 返回 code===0', r1.code === 0, '实际 code=' + r1.code + ' msg=' + JSON.stringify(r1.msg))
  kit.ok('SM1.2 返回 data:image/jpeg;base64 图形验证码',
    !!(r1.data && typeof r1.data.captchaImage === 'string' && r1.data.captchaImage.indexOf('data:image/jpeg;base64,') === 0),
    '实际=' + JSON.stringify(r1.data && r1.data.captchaImage))
  const ticket1 = r1.data && r1.data.smsTicket
  const dec1 = require('../../cloudfunctions/getSchedule/security').run('mock-test-user', () => cf._internal.decryptMfaTicket(ticket1))
  kit.ok('SM1.3 smsTicket 可解密且 kind===sms、含 execution 与 cookieEntries',
    !!(dec1 && dec1.kind === 'sms' && dec1.execution === 'e1s1' && Array.isArray(dec1.cookieEntries) && dec1.cookieEntries.length > 0),
    'dec=' + JSON.stringify(dec1 && { kind: dec1.kind, execution: dec1.execution, n: dec1.cookieEntries && dec1.cookieEntries.length }))

  // ── 场景 2：smsSend 成功 ──
  reset()
  const r2 = await cf.main({ action: 'smsSend', mobile: FAKE_MOBILE, captcha: FAKE_CAPTCHA, smsTicket: ticket1 })
  kit.ok('SM2.1 smsSend 成功 -> code===0', r2.code === 0, '实际 code=' + r2.code + ' msg=' + JSON.stringify(r2.msg))
  kit.ok('SM2.2 smsSend 返回新 smsTicket 与 retryAfterSec===120',
    !!(r2.data && r2.data.smsTicket && r2.data.retryAfterSec === 120),
    'data=' + JSON.stringify(r2.data && { hasTicket: !!r2.data.smsTicket, retryAfterSec: r2.data.retryAfterSec }))

  // ── 场景 3：smsSend 图形验证码错误 -> code -1 + 自动刷新新图 ──
  reset()
  process.env.KB_MOCK_SMS_SEND = 'captchaError'
  const r3 = await cf.main({ action: 'smsSend', mobile: FAKE_MOBILE, captcha: 'XXXX', smsTicket: ticket1 })
  kit.ok('SM3.1 图形验证码错误 -> code===-1 且 captchaError===true',
    r3.code === -1 && !!(r3.data && r3.data.captchaError === true),
    '实际=' + JSON.stringify({ code: r3.code, msg: r3.msg, captchaError: r3.data && r3.data.captchaError }))
  kit.ok('SM3.2 图形验证码错误自动返回新 captchaImage 与 smsTicket',
    !!(r3.data && r3.data.captchaImage && r3.data.captchaImage.indexOf('data:image/jpeg;base64,') === 0 && r3.data.smsTicket),
    '')

  // ── 场景 4：smsSend 限流 timeExpire -> code 1001 + retryAfterSec ──
  reset()
  process.env.KB_MOCK_SMS_SEND = 'timeExpire'
  const r4 = await cf.main({ action: 'smsSend', mobile: FAKE_MOBILE, captcha: FAKE_CAPTCHA, smsTicket: ticket1 })
  kit.ok('SM4.1 发码限流 -> code===1001 且 rateLimited===true',
    r4.code === 1001 && !!(r4.data && r4.data.rateLimited === true && r4.data.retryAfterSec === 75),
    '实际=' + JSON.stringify({ code: r4.code, data: r4.data && { rateLimited: r4.data.rateLimited, retryAfterSec: r4.data.retryAfterSec } }))

  // ── 场景 5：smsLogin 正常成功，拿到四类数据 + schedule.terms + 无隐私泄漏 ──
  reset()
  const logBefore5 = axiosStub.__reqLog.length
  const r5 = await cf.main({
    action: 'smsLogin',
    mobile: FAKE_MOBILE,
    captcha: FAKE_CAPTCHA,
    dynamicCode: FAKE_SMS_CODE,
    smsTicket: r2.data.smsTicket,
  })
  const slice5 = axiosStub.__reqLog.slice(logBefore5)
  const postLogin5 = slice5.filter(function (e) { return e.method === 'POST' && /\/authserver\/login$/.test(e.url) })
  kit.ok('SM5.1 smsLogin 成功 -> code===0', r5.code === 0, '实际 code=' + r5.code + ' msg=' + JSON.stringify(r5.msg))
  kit.ok('SM5.2 POST /authserver/login 带 cllt=dynamicLogin 与 dynamicCode',
    postLogin5.length === 1
      && String(postLogin5[0].body || '').indexOf('cllt=dynamicLogin') >= 0
      && String(postLogin5[0].body || '').indexOf('dynamicCode=' + FAKE_SMS_CODE) >= 0,
    'body=' + (postLogin5[0] && postLogin5[0].body))
  kit.ok('SM5.3 返回四类数据且 schedule.terms 含 3 个学期',
    !!(r5.data && r5.data.schedule && Array.isArray(r5.data.schedule.terms) && r5.data.schedule.terms.length === 3
      && r5.data.grades && r5.data.grades.courses.length > 0 && r5.data.exams && r5.data.exams.exams.length > 0),
    'terms=' + (r5.data && r5.data.schedule && r5.data.schedule.terms ? r5.data.schedule.terms.length : 0))
  const raw5 = JSON.stringify(r5.data || {})
  kit.ok('SM5.4 返回值不含真实隐私占位串与 smsCode',
    raw5.indexOf('13800000000') < 0 && raw5.indexOf('202600000000') < 0 && raw5.indexOf(FAKE_SMS_CODE) < 0,
    '')

  // ── 场景 6：smsLogin 验证码错误 -> code -1 + 自动刷新图形验证码 ──
  reset()
  process.env.KB_MOCK_SMS_LOGIN_FAIL = '1'
  process.env.KB_MOCK_LOGIN_TIP = '动态码错误或已过期'
  const r6 = await cf.main({
    action: 'smsLogin',
    mobile: FAKE_MOBILE,
    captcha: FAKE_CAPTCHA,
    dynamicCode: '000000',
    smsTicket: r2.data.smsTicket,
  })
  kit.ok('SM6.1 smsLogin 失败 -> code===-1 且返回新 captchaImage',
    r6.code === -1 && !!(r6.data && r6.data.captchaImage && r6.data.smsTicket),
    '实际=' + JSON.stringify({ code: r6.code, msg: r6.msg, hasImg: !!(r6.data && r6.data.captchaImage) }))

  // ── 场景 7：enterJwHome 全超时导致探针 901 -> 精准提示「教务系统当前响应超时」 ──
  reset()
  state.jwTimeoutAll = true
  state.probe901 = true
  const r7 = await cf.main({
    action: 'smsLogin',
    mobile: FAKE_MOBILE,
    captcha: FAKE_CAPTCHA,
    dynamicCode: FAKE_SMS_CODE,
    smsTicket: r2.data.smsTicket,
  })
  kit.ok('SM7.1 教务首页全超时 -> code===-1 且提示「教务系统当前响应超时」（不再误报 901）',
    r7.code === -1 && /教务系统当前响应超时/.test(r7.msg || '') && !/901/.test(r7.msg || ''),
    '实际 msg=' + JSON.stringify(r7.msg))
  kit.ok('SM7.2 diag 记录 jwLandingStatus===0、jwTimedOut===true、jwRetryCount===2',
    !!(r7.data && r7.data.diag && r7.data.diag.jwLandingStatus === 0 && r7.data.diag.jwTimedOut === true && r7.data.diag.jwRetryCount === 2),
    'diag=' + JSON.stringify(r7.data && r7.data.diag && {
      jwLandingStatus: r7.data.diag.jwLandingStatus,
      jwTimedOut: r7.data.diag.jwTimedOut,
      jwRetryCount: r7.data.diag.jwRetryCount,
    }))

  // ── 场景 8：教务强制确认拦截识别 + 诊断姓名脱敏 ──
  const blockedHtml = '<html><head><title>教学管理信息服务平台</title></head><body><div>测试同学：你有课程未通过，请点击查看详情并确认后方可进行后续操作</div></body></html>'
  const blkMsg = cf._internal.detectJwBlockMessage(blockedHtml)
  kit.ok('SM8.1 detectJwBlockMessage 识别「课程未通过」强制确认拦截并返回清晰引导',
    /课程未通过/.test(blkMsg) && /浏览器登录教务系统/.test(blkMsg),
    '实际=' + JSON.stringify(blkMsg))
  const diag8 = cf._internal.buildLandingDiag(blockedHtml, cf._internal.createJar(), [], 'https://wfw.gdou.edu.cn/https://jw.gdou.edu.cn/')
  kit.ok('SM8.2 buildLandingDiag 对「XX同学」脱敏为「***同学」，不含真实/测试姓名',
    diag8.visibleHead.indexOf('测试同学') < 0 && diag8.visibleHead.indexOf('***同学') >= 0,
    'visibleHead=' + JSON.stringify(diag8.visibleHead))

  // ── 场景 9：POST /authserver/login 首次 HTTP 502、重试后恢复 200 -> 自动重试成功 ──
  reset()
  state.loginPost502Remain = 1
  const logBefore9 = axiosStub.__reqLog.length
  const r9 = await cf.main({ action: 'sync', username: '202600000000', password: 'MockPass!2026' })
  const post9 = axiosStub.__reqLog.slice(logBefore9).filter(function (e) { return e.method === 'POST' && /\/authserver\/login$/.test(e.url) })
  kit.ok('SM9.1 CAS 登录 POST 首次 502 自动重试后 code===0', r9.code === 0, '实际 code=' + r9.code + ' msg=' + JSON.stringify(r9.msg))
  kit.ok('SM9.2 CAS 登录 POST 共发 2 次（首试 502 + 重试 302）',
    post9.length === 2 && post9[0].status === 502 && post9[1].status === 302,
    'statuses=' + JSON.stringify(post9.map(function (e) { return e.status })))

  // ── 场景 10：POST /authserver/login 连续两次 502 -> 直接报「统一认证网关短暂繁忙」，绝不进探针 901 ──
  reset()
  state.loginPost502Remain = 2
  const logBefore10 = axiosStub.__reqLog.length
  const r10 = await cf.main({ action: 'sync', username: '202600000000', password: 'MockPass!2026' })
  const probeCalls10 = axiosStub.__reqLog.slice(logBefore10).filter(function (e) { return e.url.indexOf('/xkcx/xkmdcx_cxXkmdcxIndex.html') >= 0 })
  kit.ok('SM10.1 连续 502 -> code===-1 且 msg 含「统一认证网关短暂繁忙」',
    r10.code === -1 && /统一认证网关短暂繁忙/.test(r10.msg || '') && !/901/.test(r10.msg || ''),
    '实际 msg=' + JSON.stringify(r10.msg))
  kit.ok('SM10.2 连续 502 直接中止，不触发探针请求', probeCalls10.length === 0, 'probeCalls=' + probeCalls10.length)

  reset()
  kit.finish('测试 验证码登录与超时优化')
}

run().catch(function (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})
