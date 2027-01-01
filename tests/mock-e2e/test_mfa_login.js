'use strict'
/**
 * 测试 MFA：教务二次认证（reAuth）二段式登录
 * 覆盖：prelogin 落 reAuth 页 → 发码 → 1001；mfaLogin 提交成功 → 三端点 → code 0；
 *       票据篡改 → -1；票据不含密码；不支持的类型 → -1；真错误密码 → 账号或密码错误；
 *       resendMfa 正常 → 1001。
 *
 * 桩策略：require 共享的 mock axios 桩后，包一层 axios.request：
 *   - MFA 相关端点（登录 POST 落 reAuth 页 / 发码 / 提交）由本测试合成响应；
 *   - 其余请求（登录页 GET、三数据端点）转交原桩，绝不联网。
 */
const fs = require('fs')
const path = require('path')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')

// 真实教务 reAuth 页 fixture（脱敏）：内联只有 var reAuthParams，不含外部 reAuth.js 里的 .do 字符串
const REAUTH_FIXTURE = fs.readFileSync(path.join(__dirname, 'mockdata', 'reauth-page.html'), 'utf8')

process.env.KB_MOCK_CHEERIO = 'off'
process.env.KB_JW_RETRY_DELAY_MS = '10'

const CF_DIR = paths.CF_DIR
const axiosStub = require('axios')

const FAKE_USER = '202600000000'
const FAKE_PWD = 'MockPass!2026'

// ── 合成响应 ──
function mkRes(status, data, headers) {
  return { status: status, statusText: '', data: data, headers: headers || {}, config: {} }
}

function reAuthHtml(type) {
  return [
    '<!DOCTYPE html><html><head><title>统一身份认证</title></head><body>',
    '<div class="reauth">你本次登录为非可信浏览器登录，需完成多因子认证</div>',
    '<script>',
    'var reAuthParams = { "reAuthType":"' + type + '", "isMultifactor":"true", "isSleepAccount":"' + (state.isSleepAccount || '0') + '", "ipAnomaly":0, "service":null, "reAuthUserId":"' + FAKE_USER + '", "pwdEncryptSalt":"MOCKSALT12345678" };',
    'var contextPath = "/authserver";',
    '</script>',
    '<script src="/authserver/reAuthCheck/reAuthSubmit.do"></script>',
    '<script src="/authserver/dynamicCode/getDynamicCodeByReauth.do"></script>',
    '</body></html>',
  ].join('')
}

function loginErrorHtml() {
  return [
    '<!DOCTYPE html><html><body>',
    '<div id="formErrorTip"><span id="showErrorTip">' + (process.env.KB_MOCK_LOGIN_TIP || '账号或密码错误') + '</span></div>',
    '<form id="loginForm" action="/authserver/login" method="post">',
    '<input type="hidden" id="pwdEncryptSalt" value="MOCKSALT12345678">',
    '<input type="password" name="password">',
    '</form></body></html>',
  ].join('')
}

// ── 场景状态 ──
const state = {
  mode: 'normal',      // 'reauth4' | 'reauth8' | 'wrongpwd'
  submitOk: true,
  getCodeRes: 'success',
  getCodeReturnMessage: '验证码已发送到企业微信',
  getCodeCodeTime: 60,
  isSleepAccount: '0',
  loginPageTimeout: false,
  jwBusyOnce: false,
  casLandingPersonalInfoCookie: false,
  submit502Remain: 0,
  jwHomeOkHtml: false,
  jwHomeTimeoutAll: false,
  probeOverride: null,
}

const origRequest = axiosStub.request
axiosStub.request = function (config) {
  const cfg = config || {}
  const url = String(cfg.url || '')
  const method = String(cfg.method || 'GET').toUpperCase()

  if (url.indexOf('/authserver/login') >= 0 && method === 'GET' && state.loginPageTimeout) {
    return Promise.reject({ code: 'ECONNABORTED', message: 'timeout of 20000ms exceeded' })
  }
  if (url.indexOf('/authserver/login') >= 0 && method === 'GET' && state.casLandingPersonalInfoCookie && url.indexOf('type=userNameLogin') < 0) {
    axiosStub.__reqLog.push({
      method: method,
      url: url,
      status: 200,
      referer: (cfg.headers && (cfg.headers.Referer || cfg.headers.referer)) || '',
      cookieHeader: (cfg.headers && (cfg.headers.Cookie || cfg.headers.cookie)) || '',
      body: '',
    })
    return Promise.resolve(mkRes(200, '<html><head><title>个人中心</title></head><body></body></html>', {
      'content-type': 'text/html;charset=UTF-8',
      'set-cookie': [
        'JSESSIONID=PI_MOCK_JSESS; Path=/personalInfo; HttpOnly',
        'route=PI_MOCK_ROUTE; Path=/personalInfo',
      ],
    }))
  }
  if (url.indexOf('/authserver/login') >= 0 && method === 'POST') {
    if (state.mode === 'reauth4') {
      // 端到端直接用真实页面 fixture，确保走的是真实页面形态（不靠合成 HTML 里的 .do 字符串）；
      // isSleepAccount 场景只替换该字段为被测值，其余结构保持真实页面形态。
      let reauth4Html = REAUTH_FIXTURE
      if (state.isSleepAccount !== '0') {
        reauth4Html = reauth4Html.replace('"isSleepAccount": "0"', '"isSleepAccount": "' + state.isSleepAccount + '"')
      }
      return Promise.resolve(mkRes(200, reauth4Html, {
        'set-cookie': ['JSESSIONID=MOCKJSESSION123; Path=/authserver; HttpOnly'],
      }))
    }
    if (state.mode === 'reauth8') {
      return Promise.resolve(mkRes(200, reAuthHtml('8'), {
        'set-cookie': ['JSESSIONID=MOCKJSESSION123; Path=/; HttpOnly'],
      }))
    }
    if (state.mode === 'wrongpwd') {
      return Promise.resolve(mkRes(200, loginErrorHtml(), {}))
    }
  }
  if (url.indexOf('/dynamicCode/getDynamicCodeByReauth.do') >= 0) {
    const body = JSON.stringify({
      res: state.getCodeRes,
      returnMessage: state.getCodeReturnMessage,
      codeTime: state.getCodeCodeTime,
    })
    return Promise.resolve(mkRes(200, body, { 'content-type': 'application/json' }))
  }
  if (url.indexOf('/reAuthCheck/reAuthSubmit.do') >= 0) {
    const bodyStr = typeof cfg.data === 'string' ? cfg.data : String(cfg.data || '')
    const is502 = state.submit502Remain > 0
    if (is502) state.submit502Remain--
    axiosStub.__reqLog.push({
      method: method,
      url: url,
      status: is502 ? 502 : 200,
      referer: (cfg.headers && (cfg.headers.Referer || cfg.headers.referer)) || '',
      cookieHeader: (cfg.headers && (cfg.headers.Cookie || cfg.headers.cookie)) || '',
      body: bodyStr,
    })
    if (is502) {
      return Promise.resolve(mkRes(502, '<html><title>502 Bad Gateway</title></html>', { 'content-type': 'text/html' }))
    }
    if (!state.submitOk) {
      return Promise.resolve(mkRes(200, JSON.stringify({ data: { code: 'reAuth_failed', msg: '验证码错误' } }), { 'content-type': 'application/json' }))
    }
    return Promise.resolve(mkRes(200, JSON.stringify({ code: 'ok' }), {
      'content-type': 'application/json',
      'set-cookie': ['WFWSESSID=MOCKWFWSESS456; Path=/; HttpOnly'],
    }))
  }
  if (method === 'GET' && /\/https:\/\/jw\.gdou\.edu\.cn\/?$/.test(url) && state.jwHomeTimeoutAll) {
    axiosStub.__reqLog.push({
      method: method,
      url: url,
      status: 0,
      timeout: cfg.timeout,
      referer: (cfg.headers && (cfg.headers.Referer || cfg.headers.referer)) || '',
      cookieHeader: (cfg.headers && (cfg.headers.Cookie || cfg.headers.cookie)) || '',
      body: '',
    })
    return Promise.reject({ code: 'ECONNABORTED', message: 'timeout of ' + cfg.timeout + 'ms exceeded' })
  }
  if (method === 'GET' && /\/https:\/\/jw\.gdou\.edu\.cn\/?$/.test(url) && state.jwBusyOnce) {
    state.jwBusyOnce = false
    axiosStub.__reqLog.push({
      method: method,
      url: url,
      status: 200,
      referer: (cfg.headers && (cfg.headers.Referer || cfg.headers.referer)) || '',
      cookieHeader: (cfg.headers && (cfg.headers.Cookie || cfg.headers.cookie)) || '',
      body: '',
    })
    return Promise.resolve(mkRes(200, '<html><head><title>无法访问目标服务器</title></head><body>教务或统一认证系统短暂繁忙</body></html>', {
      'content-type': 'text/html;charset=UTF-8',
    }))
  }
  if (method === 'GET' && /\/https:\/\/jw\.gdou\.edu\.cn\/?$/.test(url) && state.jwHomeOkHtml) {
    axiosStub.__reqLog.push({
      method: method,
      url: url,
      status: 200,
      referer: (cfg.headers && (cfg.headers.Referer || cfg.headers.referer)) || '',
      cookieHeader: (cfg.headers && (cfg.headers.Cookie || cfg.headers.cookie)) || '',
      body: '',
    })
    return Promise.resolve(mkRes(200, '<html><head><title>教学管理信息服务平台</title></head><body><div>功能菜单 选课</div></body></html>', {
      'content-type': 'text/html;charset=UTF-8',
    }))
  }
  if (method === 'POST' && url.indexOf('/xkcx/xkmdcx_cxXkmdcxIndex.html') >= 0 && state.probeOverride) {
    const resObj = typeof state.probeOverride === 'function' ? state.probeOverride(cfg) : state.probeOverride
    axiosStub.__reqLog.push({
      method: method,
      url: url,
      status: resObj.status,
      referer: (cfg.headers && (cfg.headers.Referer || cfg.headers.referer)) || '',
      cookieHeader: (cfg.headers && (cfg.headers.Cookie || cfg.headers.cookie)) || '',
      body: typeof cfg.data === 'string' ? cfg.data : '',
    })
    return Promise.resolve(resObj)
  }
  return origRequest(cfg)
}

// 先 patch axios，再 require 云函数（云函数内部 require 到的是同一个 axios 模块对象）
const cf = require(path.join(CF_DIR, 'index.js'))

function reset() {
  state.mode = 'normal'
  state.submitOk = true
  state.getCodeRes = 'success'
  state.getCodeReturnMessage = '验证码已发送到企业微信'
  state.getCodeCodeTime = 60
  state.isSleepAccount = '0'
  state.loginPageTimeout = false
  state.jwBusyOnce = false
  state.casLandingPersonalInfoCookie = false
  state.submit502Remain = 0
  state.jwHomeOkHtml = false
  state.jwHomeTimeoutAll = false
  state.probeOverride = null
}

async function run() {
  kit.out('=== 测试 MFA：教务二次认证二段式登录 ===')
  kit.info('axios 桩来源: ' + require.resolve('axios'))

  // ── 配置断言：总护栏与 MFA 单请求超时常量 ──
  kit.ok('C0.1 _internal.TOTAL_TIMEOUT===50000', cf._internal.TOTAL_TIMEOUT === 50000,
    '实际=' + cf._internal.TOTAL_TIMEOUT)
  kit.ok('C0.2 _internal.MFA_TIMEOUT===20000', cf._internal.MFA_TIMEOUT === 20000,
    '实际=' + cf._internal.MFA_TIMEOUT)
  kit.ok('C0.3 _internal.LOGIN_TIMEOUT===20000', cf._internal.LOGIN_TIMEOUT === 20000,
    '实际=' + cf._internal.LOGIN_TIMEOUT)

  // ── 场景 0：真实 reAuth 页 fixture 直连解析（不依赖外部 reAuth.js 的 .do 字符串） ──
  const reAuthFixture = fs.readFileSync(path.join(__dirname, 'mockdata', 'reauth-page.html'), 'utf8')
  const page0 = cf._internal.parseReAuthPage(reAuthFixture)
  kit.ok('M0.1 parseReAuthPage 对真实页面 fixture 返回非 null', !!page0, '实际=' + JSON.stringify(page0))
  kit.ok('M0.2 reAuthType===\'4\'', !!page0 && page0.reAuthType === '4', '实际=' + (page0 && page0.reAuthType))
  kit.ok('M0.3 isMultifactor===\'true\'', !!page0 && page0.isMultifactor === 'true', '实际=' + (page0 && page0.isMultifactor))
  kit.ok('M0.4 isSleepAccount===\'0\'', !!page0 && page0.isSleepAccount === '0', '实际=' + (page0 && page0.isSleepAccount))
  kit.ok('M0.5 service===null', !!page0 && page0.service === null, '实际=' + JSON.stringify(page0 && page0.service))
  kit.ok('M0.6 reAuthUserId 非空（脱敏占位学号）', !!page0 && typeof page0.reAuthUserId === 'string' && page0.reAuthUserId.length > 0,
    '长度=' + (page0 && page0.reAuthUserId ? page0.reAuthUserId.length : 'n/a'))
  kit.ok('M0.7 pwdEncryptSalt 长度 16', !!page0 && page0.pwdEncryptSalt.length === 16,
    '实际长度=' + (page0 && page0.pwdEncryptSalt ? page0.pwdEncryptSalt.length : 'n/a'))
  kit.ok('M0.8 extractLoginError 对真实 reAuth 页返回空串', cf._internal.extractLoginError(reAuthFixture) === '',
    '实际=' + JSON.stringify(cf._internal.extractLoginError(reAuthFixture)))

  // ── 场景 1：prelogin 落 reAuth 页（reAuthType 4）→ 发码 → 1001 ──
  reset()
  state.mode = 'reauth4'
  const r1 = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  kit.ok('M1.1 prelogin 落 reAuth 页 -> code===1001', r1.code === 1001, '实际 code=' + r1.code + ' msg=' + JSON.stringify(r1.msg))
  kit.ok('M1.2 msg 是发码 hint（企业微信）', /企业微信|验证码已发送/.test(r1.msg || ''), '实际 msg=' + JSON.stringify(r1.msg))
  kit.ok('M1.3 data.mfa===true', !!(r1.data && r1.data.mfa === true), '实际=' + JSON.stringify(r1.data && r1.data.mfa))
  kit.ok('M1.4 data.reAuthType===\'4\'', !!(r1.data && r1.data.reAuthType === '4'), '实际=' + JSON.stringify(r1.data && r1.data.reAuthType))
  kit.ok('M1.5 data.isSleepAccount===\'0\'', !!(r1.data && r1.data.isSleepAccount === '0'), '实际=' + JSON.stringify(r1.data && r1.data.isSleepAccount))
  kit.ok('M1.6 返回 mfaTicket（非空字符串）', !!(r1.data && typeof r1.data.mfaTicket === 'string' && r1.data.mfaTicket.length > 0), '实际=' + JSON.stringify(r1.data && r1.data.mfaTicket).slice(0, 40))
  kit.ok('M1.7 prelogin 返回值不含明文密码', JSON.stringify(r1).indexOf(FAKE_PWD) < 0, '')
  const ticket = r1.data && r1.data.mfaTicket
  const decTicket = require('../../cloudfunctions/getSchedule/security').run('mock-test-user', () => cf._internal.decryptMfaTicket(ticket))
  kit.ok('M1.8 mfaTicket 解密后 cookies 非空且含桩 set-cookie 的 JSESSIONID',
    !!(decTicket && decTicket.cookies && decTicket.cookies.JSESSIONID),
    'cookies=' + JSON.stringify(decTicket && decTicket.cookies))

  // ── 场景 2：mfaLogin 带正确票据 + 提交成功 → 三端点 → code 0 四类齐全 ──
  const r2 = await cf.main({
    action: 'mfaLogin', username: FAKE_USER, password: FAKE_PWD,
    mfaCode: '123456', mfaTicket: ticket, trustDevice: false,
  })
  kit.ok('M2.1 mfaLogin 提交成功 -> code===0', r2.code === 0, '实际 code=' + r2.code + ' msg=' + JSON.stringify(r2.msg))
  kit.ok('M2.2 data 含四类数据键 + degraded + sessionTicket',
    !!(r2.data && Object.keys(r2.data).sort().join(',') === 'degraded,exams,grades,gxk,schedule,sessionTicket'),
    '实际 keys=' + JSON.stringify(r2.data && Object.keys(r2.data).sort()))
  kit.ok('M2.3 课表非空(4条)', !!(r2.data && r2.data.schedule && r2.data.schedule.courses.length === 4),
    '实际=' + (r2.data && r2.data.schedule ? r2.data.schedule.courses.length : 'n/a'))
  kit.ok('M2.4 成绩/公选/考试齐全',
    !!(r2.data && r2.data.grades && r2.data.gxk && r2.data.exams),
    '实际=' + JSON.stringify({ g: !!r2.data.grades, x: !!r2.data.gxk, e: !!r2.data.exams }))
  kit.ok('M2.5 mfaLogin 返回值不含明文密码', JSON.stringify(r2).indexOf(FAKE_PWD) < 0, '')

  // ── 断言：主提交表单不含 skipTmpReAuth；isSleepAccount=0 时另有一次 reAuthType=19 登记 ──
  const submitLog = axiosStub.__reqLog.filter(function (e) { return /reAuthSubmit\.do/.test(e.url) })
  const mainSubmit = submitLog.filter(function (e) {
    const m = /reAuthType=([^&]*)/.exec(e.body)
    return m && m[1] !== '19'
  })
  kit.ok('M2.6 reAuthSubmit 主提交表单不含 skipTmpReAuth',
    mainSubmit.length > 0 && mainSubmit.every(function (e) { return e.body.indexOf('skipTmpReAuth') < 0 }),
    '主提交条数=' + mainSubmit.length)
  const doNotice = submitLog.filter(function (e) { return /reAuthType=19/.test(e.body) })
  kit.ok('M2.7 isSleepAccount=0 时记录到一次 reAuthType=19 可信设备登记', doNotice.length === 1, '条数=' + doNotice.length)
  kit.ok('M2.8 可信设备登记 skipTmpReAuth=false',
    doNotice.length === 1 && /skipTmpReAuth=false/.test(doNotice[0].body),
    'body=' + (doNotice[0] ? doNotice[0].body : ''))

  // ── 场景 3：票据篡改 -> code -1（翻转最后一个密文字节，确定性破坏 padding） ──
  const badRaw = Buffer.from(String(ticket), 'base64')
  badRaw[badRaw.length - 1] ^= 0x01
  const badTicket = badRaw.toString('base64')
  const r3 = await cf.main({
    action: 'mfaLogin', username: FAKE_USER, password: FAKE_PWD,
    mfaCode: '123456', mfaTicket: badTicket, trustDevice: false,
  })
  kit.ok('M3.1 篡改票据 -> code===-1', r3.code === -1, '实际 code=' + r3.code)
  kit.ok('M3.2 篡改票据 -> msg 提示会话过期', /过期|重新登录/.test(r3.msg || ''), '实际 msg=' + JSON.stringify(r3.msg))

  // ── 场景 4：票据 base64 解码后不含密码字节 ──
  const raw = Buffer.from(String(ticket), 'base64')
  kit.ok('M4.1 票据 base64 解码后不含密码明文字节',
    raw.indexOf(Buffer.from(FAKE_PWD, 'utf8')) < 0,
    '解码长度=' + raw.length)
  const dec = require('../../cloudfunctions/getSchedule/security').run('mock-test-user', () => cf._internal.decryptMfaTicket(ticket))
  kit.ok('M4.2 票据可解密且不含 password 键',
    !!dec && !('password' in dec) && !('pwd' in dec),
    '解密键=' + JSON.stringify(dec && Object.keys(dec)))

  // ── 场景 5：reAuthType 8（微信扫码）→ prelogin code -1，msg 含「小程序暂不支持」 ──
  reset()
  state.mode = 'reauth8'
  const r5 = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  kit.ok('M5.1 reAuthType 8 -> prelogin code===-1', r5.code === -1, '实际 code=' + r5.code)
  kit.ok('M5.2 msg 含「小程序暂不支持」', /小程序暂不支持/.test(r5.msg || ''), '实际 msg=' + JSON.stringify(r5.msg))

  // ── 场景 6：真错误密码（落地页是登录表单、无 reAuthParams）→ msg 含「账号或密码错误」 ──
  reset()
  state.mode = 'wrongpwd'
  process.env.KB_MOCK_LOGIN_TIP = '账号或密码错误'
  const r6 = await cf.main({ action: 'prelogin', username: FAKE_USER, password: 'WrongPwd!9999' })
  kit.ok('M6.1 真错误密码 -> code===-1', r6.code === -1, '实际 code=' + r6.code)
  kit.ok('M6.2 msg 含「账号或密码错误」', /账号或密码错误/.test(r6.msg || ''), '实际 msg=' + JSON.stringify(r6.msg))
  kit.ok('M6.3 错误密码返回值不含明文密码', JSON.stringify(r6).indexOf('WrongPwd!9999') < 0, '')
  delete process.env.KB_MOCK_LOGIN_TIP

  // ── 场景 7：resendMfa 正常 -> code 1001 ──
  reset()
  state.mode = 'reauth4'
  const r1b = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  const ticket7 = r1b.data && r1b.data.mfaTicket
  const r7 = await cf.main({ action: 'resendMfa', mfaTicket: ticket7 })
  kit.ok('M7.1 resendMfa 正常 -> code===1001', r7.code === 1001, '实际 code=' + r7.code + ' msg=' + JSON.stringify(r7.msg))
  kit.ok('M7.2 resendMfa data.mfa===true', !!(r7.data && r7.data.mfa === true), '实际=' + JSON.stringify(r7.data && r7.data.mfa))

  // ── 场景 8：resendMfa 用篡改票据 -> -1 ──
  const r8 = await cf.main({ action: 'resendMfa', mfaTicket: 'not-a-valid-ticket' })
  kit.ok('M8.1 resendMfa 无效票据 -> code===-1', r8.code === -1, '实际 code=' + r8.code)
  kit.ok('M8.2 resendMfa 无效票据 -> msg 提示会话过期', /过期|重新登录/.test(r8.msg || ''), '实际 msg=' + JSON.stringify(r8.msg))

  // ── 场景 9：isSleepAccount!=0 时不做可信设备登记 ──
  reset()
  state.mode = 'reauth4'
  state.isSleepAccount = '1'
  const r9p = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  kit.ok('M9.1 isSleepAccount=1 时 prelogin 仍 1001', r9p.code === 1001, '实际 code=' + r9p.code)
  const ticket9 = r9p.data && r9p.data.mfaTicket
  const logBefore9 = axiosStub.__reqLog.length
  const r9 = await cf.main({
    action: 'mfaLogin', username: FAKE_USER, password: FAKE_PWD,
    mfaCode: '123456', mfaTicket: ticket9, trustDevice: false,
  })
  kit.ok('M9.2 isSleepAccount=1 时 mfaLogin 成功', r9.code === 0, '实际 code=' + r9.code)
  const slice9 = axiosStub.__reqLog.slice(logBefore9).filter(function (e) { return /reAuthSubmit\.do/.test(e.url) })
  const dn9 = slice9.filter(function (e) { return /reAuthType=19/.test(e.body) })
  kit.ok('M9.3 isSleepAccount!=0 时没有 reAuthType=19 登记请求', dn9.length === 0, '条数=' + dn9.length)

  // ── 场景 10：登录页 GET 超时（ECONNABORTED）→ prelogin code -1，msg 含「教务响应超时」 ──
  reset()
  state.loginPageTimeout = true
  const r10 = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  kit.ok('M10.1 登录页 GET 超时 -> prelogin code===-1', r10.code === -1, '实际 code=' + r10.code)
  kit.ok('M10.2 msg 含「教务响应超时」', /教务响应超时/.test(r10.msg || ''), '实际 msg=' + JSON.stringify(r10.msg))

  // ── 场景 11：prelogin 发码限流 -> 1001 + 票据 + rateLimited ──
  reset()
  state.mode = 'reauth4'
  state.getCodeRes = 'code_time_fail'
  state.getCodeReturnMessage = '您已重复发送，请99秒后再试'
  state.getCodeCodeTime = 99
  const r11 = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  kit.ok('M11.1 prelogin 限流 -> code===1001', r11.code === 1001, '实际 code=' + r11.code + ' msg=' + JSON.stringify(r11.msg))
  kit.ok('M11.2 data.rateLimited===true', !!(r11.data && r11.data.rateLimited === true), '实际=' + JSON.stringify(r11.data && r11.data.rateLimited))
  kit.ok('M11.3 data.retryAfterSec===99（解析自 returnMessage）', !!(r11.data && r11.data.retryAfterSec === 99), '实际=' + JSON.stringify(r11.data && r11.data.retryAfterSec))
  kit.ok('M11.4 data.mfaTicket 非空', !!(r11.data && typeof r11.data.mfaTicket === 'string' && r11.data.mfaTicket.length > 0), '实际=' + JSON.stringify(r11.data && r11.data.mfaTicket).slice(0, 40))
  kit.ok('M11.5 msg 含「等待 99 秒」', /等待 99 秒/.test(r11.msg || ''), '实际 msg=' + JSON.stringify(r11.msg))
  const dec11 = require('../../cloudfunctions/getSchedule/security').run('mock-test-user', () => cf._internal.decryptMfaTicket(r11.data && r11.data.mfaTicket))
  kit.ok('M11.6 限流票据可解密且带 cookie 快照', !!(dec11 && dec11.cookies && dec11.cookies.JSESSIONID),
    'cookies=' + JSON.stringify(dec11 && dec11.cookies))

  // ── 场景 12：resendMfa 限流 -> 1001 + rateLimited（浮层保持打开） ──
  reset()
  state.mode = 'reauth4'
  state.getCodeRes = 'code_time_fail'
  state.getCodeReturnMessage = '您已重复发送，请99秒后再试'
  state.getCodeCodeTime = 99
  const r12p = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  const ticket12 = r12p.data && r12p.data.mfaTicket
  const r12 = await cf.main({ action: 'resendMfa', mfaTicket: ticket12 })
  kit.ok('M12.1 resendMfa 限流 -> code===1001', r12.code === 1001, '实际 code=' + r12.code + ' msg=' + JSON.stringify(r12.msg))
  kit.ok('M12.2 resendMfa 限流 data.rateLimited===true', !!(r12.data && r12.data.rateLimited === true), '实际=' + JSON.stringify(r12.data && r12.data.rateLimited))
  kit.ok('M12.3 resendMfa 限流 data.retryAfterSec===99', !!(r12.data && r12.data.retryAfterSec === 99), '实际=' + JSON.stringify(r12.data && r12.data.retryAfterSec))

  // ── 场景 13：限流但 returnMessage 无「请N秒」时回退 payload.codeTime ──
  reset()
  state.mode = 'reauth4'
  state.getCodeRes = 'code_time_fail'
  state.getCodeReturnMessage = '操作过于频繁，请稍后再试'
  state.getCodeCodeTime = 60
  const r13 = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  kit.ok('M13.1 无秒数文案 -> retryAfterSec===60（回退 codeTime）', !!(r13.data && r13.data.retryAfterSec === 60),
    '实际=' + JSON.stringify(r13.data && r13.data.retryAfterSec))

  // ── 场景 14：CAS 落地 + JW_HOME 顺序与 Referer ──
  reset()
  state.mode = 'reauth4'
  const r14p = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  const logBefore14 = axiosStub.__reqLog.length
  const r14 = await cf.main({ action: 'mfaLogin', username: FAKE_USER, password: FAKE_PWD, mfaCode: '123456', mfaTicket: r14p.data && r14p.data.mfaTicket })
  const slice14 = axiosStub.__reqLog.slice(logBefore14)
  let lastSubmitIdx = -1
  let casGetIdx = -1
  let jwHomeIdx = -1
  slice14.forEach(function (e, idx) {
    if (/reAuthSubmit\.do/.test(e.url)) lastSubmitIdx = idx
    if (e.method === 'GET' && /\/authserver\/login$/.test(e.url) && casGetIdx < 0) casGetIdx = idx
    if (e.method === 'GET' && /\/https:\/\/jw\.gdou\.edu\.cn\/?$/.test(e.url) && jwHomeIdx < 0) jwHomeIdx = idx
  })
  kit.ok('M14.1 mfaLogin 正常返回 code===0', r14.code === 0, '实际 code=' + r14.code + ' msg=' + JSON.stringify(r14.msg))
  kit.ok('M14.2 reAuthSubmit.do 之后先发 GET /authserver/login', lastSubmitIdx >= 0 && casGetIdx > lastSubmitIdx,
    'lastSubmitIdx=' + lastSubmitIdx + ' casGetIdx=' + casGetIdx)
  kit.ok('M14.3 GET /authserver/login 之后再发 GET JW_HOME', casGetIdx >= 0 && jwHomeIdx > casGetIdx,
    'casGetIdx=' + casGetIdx + ' jwHomeIdx=' + jwHomeIdx)
  kit.ok('M14.4 GET JW_HOME 携带 Referer: https://wfw.gdou.edu.cn/',
    jwHomeIdx >= 0 && slice14[jwHomeIdx].referer === 'https://wfw.gdou.edu.cn/',
    '实际 referer=' + JSON.stringify(jwHomeIdx >= 0 ? slice14[jwHomeIdx].referer : null))

  // ── 场景 15：JW_HOME 网关繁忙页自动重试 1 次后成功 ──
  reset()
  state.mode = 'reauth4'
  const r15p = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  state.jwBusyOnce = true
  const logBefore15 = axiosStub.__reqLog.length
  const r15 = await cf.main({ action: 'mfaLogin', username: FAKE_USER, password: FAKE_PWD, mfaCode: '123456', mfaTicket: r15p.data && r15p.data.mfaTicket })
  const jwCalls15 = axiosStub.__reqLog.slice(logBefore15).filter(function (e) {
    return e.method === 'GET' && /\/https:\/\/jw\.gdou\.edu\.cn\/?$/.test(e.url)
  })
  kit.ok('M15.1 JW_HOME 首次网关繁忙页自动重试后 code===0', r15.code === 0, '实际 code=' + r15.code + ' msg=' + JSON.stringify(r15.msg))
  kit.ok('M15.2 自动重试后返回课表非空', !!(r15.data && r15.data.schedule && Array.isArray(r15.data.schedule.courses) && r15.data.schedule.courses.length > 0),
    '条数=' + (r15.data && r15.data.schedule && r15.data.schedule.courses ? r15.data.schedule.courses.length : 0))
  kit.ok('M15.3 JW_HOME 共请求 2 次（含 1 次自动重试）', jwCalls15.length === 2, '实际次数=' + jwCalls15.length)

  // ── 场景 16：mfaTicket 保留 cookieEntries Path=/authserver，且 /personalInfo cookie 绝不串发到教务 ──
  reset()
  state.mode = 'reauth4'
  const r16p = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  const dec16 = require('../../cloudfunctions/getSchedule/security').run('mock-test-user', () => cf._internal.decryptMfaTicket(r16p.data && r16p.data.mfaTicket))
  const hasAuthEntry16 = !!(dec16 && Array.isArray(dec16.cookieEntries) && dec16.cookieEntries.some(function (e) {
    return e.name === 'JSESSIONID' && e.path === '/authserver'
  }))
  kit.ok('M16.1 mfaTicket 解密含 cookieEntries 且保留 Path=/authserver', hasAuthEntry16,
    'entries=' + JSON.stringify(dec16 && dec16.cookieEntries && dec16.cookieEntries.map(function (e) { return e.name + '@' + e.path })))
  state.casLandingPersonalInfoCookie = true
  const logBefore16 = axiosStub.__reqLog.length
  const r16 = await cf.main({ action: 'mfaLogin', username: FAKE_USER, password: FAKE_PWD, mfaCode: '123456', mfaTicket: r16p.data && r16p.data.mfaTicket })
  const slice16 = axiosStub.__reqLog.slice(logBefore16)
  const jwReqs16 = slice16.filter(function (e) { return e.url.indexOf('/https://jw.gdou.edu.cn/') >= 0 })
  const leakedPi = jwReqs16.some(function (e) {
    const ck = String(e.cookieHeader || '')
    return ck.indexOf('PI_MOCK_JSESS') >= 0 || ck.indexOf('PI_MOCK_ROUTE') >= 0
  })
  kit.ok('M16.2 CAS 落地返回 /personalInfo cookie 后 mfaLogin 仍 code===0', r16.code === 0, '实际 code=' + r16.code + ' msg=' + JSON.stringify(r16.msg))
  kit.ok('M16.3 发往 JW_HOME 和数据端点的 Cookie 头绝不含 /personalInfo 的 JSESSIONID/route',
    jwReqs16.length >= 4 && !leakedPi,
    'jwReqs=' + jwReqs16.length + ' leakedPi=' + leakedPi)

  // ── 场景 17：reAuthSubmit.do 连续 2 次 HTTP 502 后第 3 次成功 → 自动重试并登录成功 ──
  reset()
  state.mode = 'reauth4'
  const r17p = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  state.submit502Remain = 2
  const logBefore17 = axiosStub.__reqLog.length
  const r17 = await cf.main({
    action: 'mfaLogin', username: FAKE_USER, password: FAKE_PWD,
    mfaCode: '123456', mfaTicket: r17p.data && r17p.data.mfaTicket, trustDevice: false,
  })
  const dynamicSubmits17 = axiosStub.__reqLog.slice(logBefore17).filter(function (e) {
    return /reAuthSubmit\.do/.test(e.url) && e.body.indexOf('reAuthType=19') < 0
  })
  kit.ok('M17.1 reAuthSubmit 2次502后第3次200 -> mfaLogin code===0', r17.code === 0,
    '实际 code=' + r17.code + ' msg=' + JSON.stringify(r17.msg))
  kit.ok('M17.2 reAuthSubmit 共尝试 3 次（2 次 502 + 1 次 200）',
    dynamicSubmits17.length === 3 && dynamicSubmits17[0].status === 502 && dynamicSubmits17[1].status === 502 && dynamicSubmits17[2].status === 200,
    'statuses=' + JSON.stringify(dynamicSubmits17.map(function (e) { return e.status })))
  kit.ok('M17.3 重试成功后课表非空',
    !!(r17.data && r17.data.schedule && Array.isArray(r17.data.schedule.courses) && r17.data.schedule.courses.length > 0),
    '条数=' + (r17.data && r17.data.schedule && r17.data.schedule.courses ? r17.data.schedule.courses.length : 0))

  // ── 场景 18：reAuthSubmit.do 连续 5 次 HTTP 502 耗尽重试 → 返回网关短暂繁忙提示 ──
  reset()
  state.mode = 'reauth4'
  const r18p = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  state.submit502Remain = 5
  const logBefore18 = axiosStub.__reqLog.length
  const r18 = await cf.main({
    action: 'mfaLogin', username: FAKE_USER, password: FAKE_PWD,
    mfaCode: '123456', mfaTicket: r18p.data && r18p.data.mfaTicket, trustDevice: false,
  })
  const dynamicSubmits18 = axiosStub.__reqLog.slice(logBefore18).filter(function (e) {
    return /reAuthSubmit\.do/.test(e.url) && e.body.indexOf('reAuthType=19') < 0
  })
  kit.ok('M18.1 连续502耗尽重试 -> mfaLogin code===-1', r18.code === -1,
    '实际 code=' + r18.code + ' msg=' + JSON.stringify(r18.msg))
  kit.ok('M18.2 msg 含「二次认证提交失败（HTTP 502）」与「统一认证网关短暂繁忙」',
    /二次认证提交失败（HTTP 502）/.test(r18.msg || '') && /统一认证网关短暂繁忙/.test(r18.msg || ''),
    '实际 msg=' + JSON.stringify(r18.msg))
  kit.ok('M18.3 reAuthSubmit 共尝试 3 次即停止（1 次首试 + 2 次重试）',
    dynamicSubmits18.length === 3 && dynamicSubmits18.every(function (e) { return e.status === 502 }),
    'statuses=' + JSON.stringify(dynamicSubmits18.map(function (e) { return e.status })))

  // ── 场景 19：JW_HOME 200 但探针 302 重定向 -> 不误判 jwBlocked，且 diag 记录 probeStatus/probeLocation 与真实 sentCookies ──
  reset()
  state.mode = 'reauth4'
  const r19p = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  state.jwHomeOkHtml = true
  state.probeOverride = mkRes(302, '', {
    location: 'https://wfw.gdou.edu.cn/xtgl/dl_loginForward.html?ticket=ST-FAKE-123',
    'set-cookie': ['ADCCookie-47873-sg_210.38.137.108=FAKEADC12345; Path=/'],
  })
  const r19 = await cf.main({
    action: 'mfaLogin', username: FAKE_USER, password: FAKE_PWD,
    mfaCode: '123456', mfaTicket: r19p.data && r19p.data.mfaTicket, trustDevice: false,
  })
  const d19 = (r19.data && r19.data.diag) || {}
  kit.ok('M19.1 探针 302 -> code===-1 且不误判 jwBlocked',
    r19.code === -1 && !d19.jwBlocked && /探针 HTTP 302/.test(r19.msg || '') && !/评教/.test(r19.msg || ''),
    'msg=' + JSON.stringify(r19.msg) + ' jwBlocked=' + d19.jwBlocked)
  kit.ok('M19.2 diag 记录 probeStatus===302 与脱敏 probeLocation',
    d19.probeStatus === 302 && d19.probeLocation === 'https://wfw.gdou.edu.cn/xtgl/dl_loginForward.html',
    'probe=' + JSON.stringify({ probeStatus: d19.probeStatus, probeLocation: d19.probeLocation }))
  kit.ok('M19.3 jwSentCookieNames 为发送前快照，不含仅由 setCookieOnPost 收到的 ADCCookie',
    Array.isArray(d19.jwSentCookieNames) && d19.jwSentCookieNames.indexOf('ADCCookie-47873-sg_210.38.137.108') < 0,
    'sent=' + JSON.stringify(d19.jwSentCookieNames))

  // ── 场景 20：JW_HOME 200 且探针返回 200 非 JSON HTML -> jwBlocked=true，且 probeHead 脱敏学号与姓名 ──
  reset()
  state.mode = 'reauth4'
  const r20p = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  state.jwHomeOkHtml = true
  state.probeOverride = mkRes(200, '<html><head><title>提示</title></head><body><div>测试同学 202600000000 当前不可访问</div></body></html>', {
    'content-type': 'text/html;charset=UTF-8',
  })
  const r20 = await cf.main({
    action: 'mfaLogin', username: FAKE_USER, password: FAKE_PWD,
    mfaCode: '123456', mfaTicket: r20p.data && r20p.data.mfaTicket, trustDevice: false,
  })
  const d20 = (r20.data && r20.data.diag) || {}
  kit.ok('M20.1 探针 200 非 JSON HTML -> jwBlocked===true 且 diag.probeStatus===200',
    r20.code === -1 && d20.jwBlocked === true && d20.probeStatus === 200 && d20.probeTitle === '提示',
    'diag=' + JSON.stringify({ jwBlocked: d20.jwBlocked, probeStatus: d20.probeStatus, probeTitle: d20.probeTitle }))
  kit.ok('M20.2 diag.probeHead 脱敏「测试同学」与 12 位学号',
    typeof d20.probeHead === 'string' && d20.probeHead.indexOf('测试同学') < 0 && d20.probeHead.indexOf('***同学') >= 0 && d20.probeHead.indexOf('202600000000') < 0,
    'probeHead=' + JSON.stringify(d20.probeHead))

  // ── 场景 21：JW_HOME 全超时 -> 首试放宽至 18s、重试 10s，且跳过探针直接返回超时提示 ──
  reset()
  state.mode = 'reauth4'
  const r21p = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  state.jwHomeTimeoutAll = true
  const logBefore21 = axiosStub.__reqLog.length
  const r21 = await cf.main({
    action: 'mfaLogin', username: FAKE_USER, password: FAKE_PWD,
    mfaCode: '123456', mfaTicket: r21p.data && r21p.data.mfaTicket, trustDevice: false,
  })
  const slice21 = axiosStub.__reqLog.slice(logBefore21)
  const jwCalls21 = slice21.filter(function (e) { return e.method === 'GET' && /\/https:\/\/jw\.gdou\.edu\.cn\/?$/.test(e.url) })
  const probeCalls21 = slice21.filter(function (e) { return e.url.indexOf('/xkcx/xkmdcx_cxXkmdcxIndex.html') >= 0 })
  const d21 = (r21.data && r21.data.diag) || {}
  kit.ok('M21.1 JW_HOME 全超时 -> code===-1 且提示教务响应超时',
    r21.code === -1 && /二次认证已通过，但教务系统当前响应超时/.test(r21.msg || '') && !d21.jwBlocked,
    'msg=' + JSON.stringify(r21.msg))
  kit.ok('M21.2 JW_HOME 首试超时 18s、重试超时 10s（共 3 次）',
    jwCalls21.length === 3 && jwCalls21[0].timeout === 18000 && jwCalls21[1].timeout === 10000 && jwCalls21[2].timeout === 10000,
    'timeouts=' + JSON.stringify(jwCalls21.map(function (e) { return e.timeout })))
  kit.ok('M21.3 landing 为空时跳过探针（probeSkipped===true 且未发 xkmdcx POST）',
    d21.probeSkipped === true && probeCalls21.length === 0 && d21.jwTimedOut === true && d21.jwRetryCount === 2,
    'diag=' + JSON.stringify({ probeSkipped: d21.probeSkipped, probeCalls: probeCalls21.length, jwTimedOut: d21.jwTimedOut, jwRetryCount: d21.jwRetryCount }))

  // ── 场景 22：首次探针 901 -> 自动补走 dl_loginForward.html 后重探成功 -> code===0，且仍 901 时带 cookieLen/recoveryTrace ──
  reset()
  state.mode = 'reauth4'
  const r22p = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  state.jwHomeOkHtml = true
  let dlForwardVisited22 = false
  const prevProbeFn = state.probeOverride
  state.probeOverride = function (cfg) {
    if (!dlForwardVisited22) {
      return mkRes(901, '', { 'content-type': 'text/html; charset=utf-8' })
    }
    return origRequest(cfg)
  }
  const origReq22 = axiosStub.request
  axiosStub.request = function (cfg) {
    if (cfg && String(cfg.url || '').indexOf('/xtgl/dl_loginForward.html') >= 0) {
      dlForwardVisited22 = true
      return Promise.resolve(mkRes(200, '<html><title>教学管理信息服务平台</title></html>', {
        'content-type': 'text/html;charset=UTF-8',
        'set-cookie': ['urlss="https://jw.gdou.edu.cn/"; Path=/', 'urlss_jw="https://jw.gdou.edu.cn/"; Path=/'],
      }))
    }
    return origReq22(cfg)
  }
  const r22 = await cf.main({
    action: 'mfaLogin', username: FAKE_USER, password: FAKE_PWD,
    mfaCode: '123456', mfaTicket: r22p.data && r22p.data.mfaTicket, trustDevice: false,
  })
  axiosStub.request = origReq22
  state.probeOverride = prevProbeFn
  kit.ok('M22.1 首次探针 901 后经 dl_loginForward.html 自愈重探成功 -> code===0',
    r22.code === 0 && dlForwardVisited22,
    'code=' + r22.code + ' msg=' + JSON.stringify(r22.msg) + ' dlForward=' + dlForwardVisited22)

  // 22b：恢复也仍 901 时，diag 含 probeSentCookieMeta（只有 name/len/path，无值）与 recoveryTrace
  reset()
  state.mode = 'reauth4'
  const r22bp = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  state.jwHomeOkHtml = true
  state.probeOverride = mkRes(901, '', { 'content-type': 'text/html; charset=utf-8' })
  const r22b = await cf.main({
    action: 'mfaLogin', username: FAKE_USER, password: FAKE_PWD,
    mfaCode: '123456', mfaTicket: r22bp.data && r22bp.data.mfaTicket, trustDevice: false,
  })
  const d22b = (r22b.data && r22b.data.diag) || {}
  kit.ok('M22.2 恢复失败时 diag 含 probeSentCookieMeta 与 recoveryTrace',
    r22b.code === -1
      && Array.isArray(d22b.probeSentCookieMeta) && d22b.probeSentCookieMeta.every(function (m) { return typeof m.name === 'string' && typeof m.len === 'number' && !('value' in m) })
      && Array.isArray(d22b.recoveryTrace) && d22b.recoveryTrace.length >= 1,
    'diagKeys=' + JSON.stringify(Object.keys(d22b)))

  // 首页本身返回 200，但浏览器还要进入教务的固定 SSO 入口。
  const home = 'https://wfw.gdou.edu.cn/https://jw.gdou.edu.cn/'
  const sso = home + 'sso/jziotlogin'
  async function scriptCase(target, accepted) {
    reset()
    state.mode = 'reauth4'
    const pre = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
    let visits = 0
    let probes = 0
    let validRequest = false
    const request = axiosStub.request
    state.probeOverride = function (cfg) {
      probes++
      if (accepted && visits === 1) return origRequest(cfg)
      return mkRes(901, '', { 'content-type': 'text/html; charset=utf-8' })
    }
    axiosStub.request = function (cfg) {
      if (cfg.url === home) return Promise.resolve(mkRes(200,
        '<script>window.location.href = "' + target + '";</script>', { 'content-type': 'text/html' }))
      if (cfg.url === sso || cfg.url === target) {
        visits++
        validRequest = cfg.url === sso && cfg.method === 'GET' && cfg.headers.Referer === home && !cfg.data
        return Promise.resolve(mkRes(200, '<script>window.location.href="' + sso + '"</script>'))
      }
      return request(cfg)
    }
    try {
      const result = await cf.main({ action: 'mfaLogin', username: FAKE_USER, password: FAKE_PWD,
        mfaCode: '123456', mfaTicket: pre.data.mfaTicket, trustDevice: false })
      return { code: result.code, visits, probes, validRequest }
    } finally { axiosStub.request = request }
  }
  const success = await scriptCase(sso, true)
  kit.ok('M23.1 首页声明的固定入口仅访问一次，随后验证教务会话',
    success.code === 0 && success.visits === 1 && success.validRequest && success.probes === 1, JSON.stringify(success))
  const rejected = await scriptCase(sso, false)
  kit.ok('M23.2 SSO 返回 200 但教务仍拒绝时不得视为已登录', rejected.code !== 0 && rejected.visits === 1 && rejected.probes > 0)
  const unknown = await scriptCase(sso + '?other=1', false)
  kit.ok('M23.3 不跟随页面指定的其他目标或参数', unknown.visits === 0 && unknown.code !== 0)

  // 场景 24：JW_HOME 仅跳 dl_loginForward.html，901 恢复链路应补走固定 SSO 入口 jziotlogin 并在恢复失败时记录 hint
  reset()
  state.mode = 'reauth4'
  const r24p = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  let ssoVisited24 = false
  const prevReq24 = axiosStub.request
  state.probeOverride = function (cfg) {
    if (ssoVisited24) return origRequest(cfg)
    return mkRes(901, '', { 'content-type': 'text/html; charset=utf-8' })
  }
  axiosStub.request = function (cfg) {
    if (cfg.url === home) {
      return Promise.resolve(mkRes(200, '<script>window.location = "/xtgl/dl_loginForward.html?language=&_t=" + new Date().getTime()</script>', { 'content-type': 'text/html' }))
    }
    if (String(cfg.url || '').indexOf('/xtgl/dl_loginForward.html') >= 0) {
      return Promise.resolve(mkRes(200, '<script>window.location.href="' + sso + '"</script>', { 'content-type': 'text/html' }))
    }
    if (cfg.url === sso) {
      ssoVisited24 = true
      return Promise.resolve(mkRes(200, '<html><title>教学管理信息服务平台</title></html>', {
        'content-type': 'text/html;charset=UTF-8',
        'set-cookie': ['JSESSIONID=JW_SSO_OK; Path=/', 'route=JW_ROUTE_OK; Path=/'],
      }))
    }
    return prevReq24(cfg)
  }
  let r24
  try {
    r24 = await cf.main({
      action: 'mfaLogin', username: FAKE_USER, password: FAKE_PWD,
      mfaCode: '123456', mfaTicket: r24p.data && r24p.data.mfaTicket, trustDevice: false,
    })
  } finally {
    axiosStub.request = prevReq24
  }
  kit.ok('M24.1 JW_HOME 跳 dl_loginForward 后 901 恢复经 jw_sso_entry 建会话成功 -> code===0',
    r24.code === 0 && ssoVisited24, 'code=' + r24.code + ' ssoVisited=' + ssoVisited24)

  reset()
  state.mode = 'reauth4'
  const r24bp = await cf.main({ action: 'prelogin', username: FAKE_USER, password: FAKE_PWD })
  const prevReq24b = axiosStub.request
  state.probeOverride = mkRes(901, '', { 'content-type': 'text/html; charset=utf-8' })
  axiosStub.request = function (cfg) {
    if (cfg.url === home) {
      return Promise.resolve(mkRes(200, '<script>window.location = "/xtgl/dl_loginForward.html?language=&_t=" + new Date().getTime()</script>', { 'content-type': 'text/html' }))
    }
    if (String(cfg.url || '').indexOf('/xtgl/dl_loginForward.html') >= 0) {
      return Promise.resolve(mkRes(200, '<script>window.location.href="' + sso + '"</script>', { 'content-type': 'text/html' }))
    }
    if (cfg.url === sso) {
      return Promise.resolve(mkRes(200, '<script>window.location.href="/xtgl/login_slogin.html"</script>', { 'content-type': 'text/html' }))
    }
    return prevReq24b(cfg)
  }
  let r24b
  try {
    r24b = await cf.main({
      action: 'mfaLogin', username: FAKE_USER, password: FAKE_PWD,
      mfaCode: '123456', mfaTicket: r24bp.data && r24bp.data.mfaTicket, trustDevice: false,
    })
  } finally {
    axiosStub.request = prevReq24b
  }
  const trace24b = (r24b.data && r24b.data.diag && r24b.data.diag.recoveryTrace) || []
  const ssoStep24b = trace24b.find(function (t) { return t.step === 'jw_sso_entry' })
  const dlStep24b = trace24b.find(function (t) { return t.step === 'dl_loginForward' })
  kit.ok('M24.2 恢复仍 901 时 recoveryTrace 记录 jw_sso_entry 与脱敏脚本 hint',
    r24b.code === -1 && !!ssoStep24b && /login_slogin/.test(ssoStep24b.hint || '') && !!dlStep24b && /jziotlogin/.test(dlStep24b.hint || ''),
    JSON.stringify(trace24b))
  reset()
  kit.finish('测试 MFA 二次认证登录')
}

run().catch(function (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})
