'use strict'
/**
 * 测试：chaoxing 云函数学习通账号密码登录、短信二次验证与票据
 * 全部使用离线 Mock 请求，不访问真实学习通服务，不含真实凭据。
 */
const path = require('path')
const crypto = require('crypto')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')
const createWxStub = require('./lib/wxstub.js').createWxStub

process.env.KB_MFA_KEY = crypto.randomBytes(32).toString('base64')
const chaoxingDir = path.join(paths.PROJECT_ROOT, 'cloudfunctions', 'chaoxing')
const chaoxing = require(path.join(chaoxingDir, 'index.js'))
const security = require(path.join(chaoxingDir, 'security.js'))
const internal = chaoxing._internal
const passport = internal.passport
const library = require(path.join(paths.PROJECT_ROOT, 'miniprogram', 'utils', 'library.js'))

const OPENID = 'openid-test'
const PW = 'TestPass!2026'
const PHONE = '138' + '0000' + '0000'
const SMS_CODE = '123456'
const SSO_URL = 'https://sso.chaoxing.com/apis/login/userLogin4Uname.do?ft=true'
const AES_KEY = 'z4ok6lu^oWp4_AES'
const WEB_KEY_IV = 'u2oh6Vu^HWe4_AES'
const WEB_LANDING = 'https://i.chaoxing.com/base'

function decryptLoginInfo(base64) {
  const decipher = crypto.createDecipheriv('aes-128-ecb', Buffer.from(AES_KEY, 'utf8'), null)
  decipher.setAutoPadding(true)
  const text = Buffer.concat([decipher.update(Buffer.from(String(base64 || ''), 'base64')), decipher.final()]).toString('utf8')
  return JSON.parse(text)
}

function decryptWeb(base64) {
  const decipher = crypto.createDecipheriv('aes-128-cbc', Buffer.from(WEB_KEY_IV, 'utf8'), Buffer.from(WEB_KEY_IV, 'utf8'))
  decipher.setAutoPadding(true)
  return Buffer.concat([decipher.update(Buffer.from(String(base64 || ''), 'base64')), decipher.final()]).toString('utf8')
}

function md5Hex(value) {
  return crypto.createHash('md5').update(String(value), 'utf8').digest('hex')
}

function createState() {
  return {
    calls: [],
    seedCalls: [],
    webLoginForms: [],
    loginForms: [],
    smsForms: [],
    ssoCalls: [],
    webLandingCalls: [],
    landingCalls: [],
    onWebLogin: null,
    onLogin: null,
    onSms: null,
  }
}

function okWebLogin() {
  return {
    status: 200,
    headers: {
      'set-cookie': [
        'vc3=vc3-web; Path=/; Domain=.chaoxing.com',
        '_uid=555; Path=/; Domain=.chaoxing.com',
        'fid=1; Path=/; Domain=.chaoxing.com',
      ],
    },
    data: JSON.stringify({ status: true, url: encodeURIComponent(WEB_LANDING) }),
  }
}

function failWebLogin(message) {
  return { status: 200, headers: {}, data: JSON.stringify({ status: false, msg2: message }) }
}

function webRiskHtml() {
  return { status: 200, headers: {}, data: '<html><body>很抱歉，您所浏览的页面暂时不能访问！</body></html>' }
}

function secondaryWebLogin() {
  return {
    status: 200, headers: {},
    data: JSON.stringify({ status: true, containTwoFactorLogin: true, twoFactorLoginUrl: '/v11/tocheckmessage?uid=1&enc=x&time=1&enc2=y' }),
  }
}

function okLogin() {
  return { status: 200, headers: { 'set-cookie': 'route=login; Path=/' }, data: JSON.stringify({ status: true, url: SSO_URL }) }
}

function failLogin(message, data) {
  return { status: 200, headers: {}, data: JSON.stringify(Object.assign({ status: false, mes: message }, data || {})) }
}

function makeTransport(state) {
  return function (opts) {
    state.calls.push(opts)
    const url = opts.url || ''
    if (opts.method === 'GET' && url.indexOf('https://passport2.chaoxing.com/login?newversion=true') === 0) {
      state.seedCalls.push(opts)
      return Promise.resolve({
        status: 200,
        headers: { 'set-cookie': ['route=webseed; Path=/', 'JSESSIONID=seedweb; Path=/'] },
        data: '<html><title>用户登录</title></html>',
      })
    }
    if (opts.method === 'POST' && url.indexOf('https://passport2.chaoxing.com/fanyalogin') === 0) {
      const form = new URLSearchParams(opts.data || '')
      let uname = ''
      let pwd = ''
      try { uname = decryptWeb(form.get('uname') || '') } catch (e) {}
      try { pwd = decryptWeb(form.get('password') || '') } catch (e) {}
      state.webLoginForms.push({ form: form, uname: uname, password: pwd, opts: opts })
      if (typeof state.onWebLogin === 'function') return Promise.resolve(state.onWebLogin(form, opts))
      return Promise.resolve(okWebLogin())
    }
    if (opts.method === 'GET' && url.indexOf('https://i.chaoxing.com/') === 0) {
      state.webLandingCalls.push(opts)
      return Promise.resolve({
        status: 200,
        headers: { 'set-cookie': 'uf=1; Path=/; Domain=.chaoxing.com' },
        data: '<html><body>个人空间</body></html>',
      })
    }
    if (opts.method === 'POST' && url.indexOf('https://passport2-api.chaoxing.com/v11/loginregister') === 0) {
      const form = new URLSearchParams(opts.data || '')
      let info = null
      try { info = decryptLoginInfo(form.get('logininfo') || '') } catch (e) { info = null }
      state.loginForms.push({ form: form, info: info, opts: opts })
      if (typeof state.onLogin === 'function') return Promise.resolve(state.onLogin(form.get('loginType'), info, form, opts))
      if (form.get('loginType') === '2') {
        return Promise.resolve(info && info.code === SMS_CODE ? okLogin() : failLogin('验证码错误'))
      }
      return Promise.resolve(okLogin())
    }
    if (opts.method === 'POST' && url.indexOf('https://passport2-api.chaoxing.com/api/sendcaptcha') === 0) {
      const form = new URLSearchParams(opts.data || '')
      state.smsForms.push({ form: form, opts: opts })
      if (typeof state.onSms === 'function') return Promise.resolve(state.onSms(form, opts))
      return Promise.resolve({ status: 200, headers: {}, data: JSON.stringify({ status: true }) })
    }
    if (opts.method === 'GET' && url.indexOf('https://sso.chaoxing.com/') === 0) {
      return Promise.resolve({ status: 200, headers: { 'set-cookie': 'route=ssoseed; Path=/' }, data: '{}' })
    }
    if (opts.method === 'POST' && url.indexOf('https://sso.chaoxing.com/') === 0) {
      state.ssoCalls.push(opts)
      if (url.indexOf('/apis/login/userLogin.do') >= 0) {
        return Promise.resolve({
          status: 200,
          headers: { 'set-cookie': 'k8s=1; Path=/; Domain=.chaoxing.com' },
          data: JSON.stringify({ result: true }),
        })
      }
      if (url.indexOf('/apis/login/redirect') >= 0) {
        return Promise.resolve({
          status: 200,
          headers: { 'set-cookie': ['sso_puid=abc; Path=/; Domain=.chaoxing.com', 'fid=1; Path=/; Domain=.chaoxing.com'] },
          data: JSON.stringify({ result: true }),
        })
      }
      return Promise.resolve({
        status: 302,
        headers: {
          location: 'https://sso.chaoxing.com/apis/login/redirect',
          'set-cookie': ['_uid=555; Path=/; Domain=.chaoxing.com'],
        },
        data: '',
      })
    }
    if (opts.method === 'GET' && url.indexOf('https://office.chaoxing.com/front/web/apps/reservepc/index') === 0) {
      state.landingCalls.push(opts)
      const cookie = (opts.headers || {}).Cookie || ''
      if (!/_uid=555/.test(cookie)) {
        return Promise.resolve({ status: 302, headers: { location: 'https://passport2.chaoxing.com/wlogin?refer=x' }, data: '' })
      }
      return Promise.resolve({
        status: 200,
        headers: { 'set-cookie': 'oa_uid=555; Path=/; Domain=.chaoxing.com' },
        data: '<html><script>var reserveIdEnc = \'0123456789abcdef\';</script></html>',
      })
    }
    return Promise.resolve({ status: 404, headers: {}, data: '' })
  }
}

async function inCtx(fn) {
  return await security.run(OPENID, fn)
}

async function runLogin(state, username, password) {
  return await inCtx(function () {
    return internal.handleLogin({ username: username, password: password }, { request: makeTransport(state) })
  })
}

async function runMfaLogin(state, ticket, code) {
  return await inCtx(function () {
    return internal.handleMfaLogin({ mfaTicket: ticket, mfaCode: code }, { request: makeTransport(state) })
  })
}

async function runMfaResend(state, ticket) {
  return await inCtx(function () {
    return internal.handleMfaResend({ mfaTicket: ticket }, { request: makeTransport(state) })
  })
}

function ticketPayload(ticket) {
  return security.decrypt(ticket, 7 * 24 * 3600 * 1000, 'chaoxing', 30 * 24 * 3600 * 1000)
}

async function run() {
  kit.out('=== 测试：学习通账号密码登录、短信二次验证与票据 ===')

  // ── 学习通网页账号密码登录 ──
  const s1 = createState()
  const login1 = await runLogin(s1, PHONE, PW)
  const webForm = s1.webLoginForms[0]
  kit.ok('L1 学习通网页账号密码登录成功并签发会话票据', login1.code === 0 && !!(login1.data && login1.data.sessionTicket)
    && s1.seedCalls.length === 1 && s1.webLoginForms.length === 1
    && webForm.form.get('fid') === '-1' && webForm.form.get('t') === 'true'
    && webForm.form.get('forbidotherlogin') === '0' && webForm.form.get('validate') === ''
    && webForm.form.get('doubleFactorLogin') === '0' && webForm.form.get('independentId') === '0'
    && webForm.form.get('independentNameId') === '0'
    && webForm.uname === PHONE && webForm.password === PW
    && String(webForm.opts.data).indexOf(PW) < 0 && JSON.stringify(login1).indexOf(PW) < 0)
  kit.ok('L2 网页登录使用桌面 UA、种子 Cookie 且只访问学习通域名', /Windows NT/.test((webForm.opts.headers || {})['User-Agent'] || '')
    && (webForm.opts.headers || {})['User-Agent'].indexOf('ChaoXingStudy') < 0
    && /route=webseed/.test((webForm.opts.headers || {}).Cookie || '')
    && /newversion=true/.test(s1.seedCalls[0].url) && /refer=/.test(s1.seedCalls[0].url)
    && s1.calls.length > 0 && s1.calls.every(function (c) {
      try { return /(^|\.)chaoxing\.com$/.test(new URL(c.url).hostname) } catch (e) { return false }
    }))
  let sessionPayload = null
  let otherSession = null
  await security.run(OPENID, function () { sessionPayload = ticketPayload(login1.data.sessionTicket) })
  await security.run('openid-other', function () { otherSession = ticketPayload(login1.data.sessionTicket) })
  kit.ok('L3 会话票据含研习室 Cookie 且绑定 OPENID', !!sessionPayload
    && /oa_uid=555/.test(sessionPayload.cookie || '') && /_uid=555/.test(sessionPayload.cookie || '')
    && otherSession === null && JSON.stringify(login1).indexOf('oa_uid=555') < 0)
  kit.ok('L4 网页回调地址与研习室落地页携带学习通网页会话', s1.webLandingCalls.length === 1
    && s1.landingCalls.length === 1
    && /uf=1/.test(s1.landingCalls[0].headers.Cookie || '')
    && /_uid=555/.test(s1.landingCalls[0].headers.Cookie || ''))

  const sWrong = createState()
  sWrong.onWebLogin = function () { return failWebLogin('用户名或密码错误') }
  const wrong = await runLogin(sWrong, PHONE, 'WrongPass!1')
  kit.ok('L5 学习通返回用户名或密码错误时给出可读提示', wrong.code === -1 && wrong.msg === '用户名或密码错误'
    && sWrong.smsForms.length === 0 && sWrong.loginForms.length === 0 && sWrong.ssoCalls.length === 0
    && sWrong.landingCalls.length === 0 && JSON.stringify(wrong).indexOf('WrongPass!1') < 0)

  const sRisk = createState()
  sRisk.onWebLogin = function () { return webRiskHtml() }
  const risk = await runLogin(sRisk, PHONE, PW)
  kit.ok('L6 学习通返回风控页或非 JSON 时转为可读提示', risk.code === -1 && /异常|稍后重试/.test(risk.msg || '')
    && sRisk.smsForms.length === 0 && sRisk.landingCalls.length === 0)

  const sEmpty = createState()
  const empty = await runLogin(sEmpty, '', '')
  kit.ok('L7 未填写账号密码时直接拒绝且不发请求', empty.code === -1 && /账号/.test(empty.msg || '')
    && sEmpty.calls.length === 0)

  const sNetwork = createState()
  sNetwork.onWebLogin = function () { throw new Error('network boom') }
  const network = await runLogin(sNetwork, PHONE, PW)
  kit.ok('L8 登录网络异常转为可读提示且不泄露异常', network.code === -1
    && /暂时不可用|稍后重试/.test(network.msg || '') && JSON.stringify(network).indexOf('network boom') < 0)

  // ── 密码通过但要求手机二次验证 → 学习通 App 短信直登兜底 ──
  const sMfa = createState()
  sMfa.onWebLogin = function () { return secondaryWebLogin() }
  const challenge = await runLogin(sMfa, PHONE, PW)
  const smsForm = sMfa.smsForms[0] && sMfa.smsForms[0].form
  kit.ok('M1 密码被接受但要求手机验证时发短信并返回 MFA 票据', challenge.code === 1001
    && challenge.data && challenge.data.mfa === true && !!challenge.data.mfaTicket
    && /尾号\s*0000/.test(challenge.msg || '') && sMfa.smsForms.length === 1
    && smsForm.get('to') === PHONE && smsForm.get('countrycode') === '86' && smsForm.get('type') === 'login'
    && smsForm.get('enc') === md5Hex(PHONE + passport.CAPTCHA_SALT + smsForm.get('time'))
    && sMfa.loginForms.length === 0 && sMfa.ssoCalls.length === 0 && sMfa.landingCalls.length === 0
    && JSON.stringify(challenge).indexOf(PW) < 0 && JSON.stringify(challenge).indexOf(PHONE) < 0)
  let mfaPayload = null
  let mfaOther = null
  await security.run(OPENID, function () { mfaPayload = internal.decryptMfaTicket(challenge.data.mfaTicket) })
  await security.run('openid-other', function () { mfaOther = internal.decryptMfaTicket(challenge.data.mfaTicket) })
  kit.ok('M2 MFA 票据只含手机号与会话 Cookie 且绑定 OPENID', !!mfaPayload
    && mfaPayload.phone === PHONE && Array.isArray(mfaPayload.cookieEntries)
    && mfaPayload.cookieEntries.some(function (e) { return e.name === 'route' })
    && mfaPayload.password === undefined && mfaPayload.code === undefined && mfaOther === null)

  const sNonPhone = createState()
  sNonPhone.onWebLogin = function () { return secondaryWebLogin() }
  const nonPhone = await runLogin(sNonPhone, 'student_001', PW)
  kit.ok('M3 非手机号账号要求手机验证时明确提示且不发短信', nonPhone.code === -1
    && /手机号/.test(nonPhone.msg || '') && sNonPhone.smsForms.length === 0)

  const sSmsFail = createState()
  sSmsFail.onWebLogin = function () { return secondaryWebLogin() }
  sSmsFail.onSms = function () { return { status: 200, headers: {}, data: JSON.stringify({ status: false, mes: '验证码发送过于频繁，请稍后再试' }) } }
  const smsFail = await runLogin(sSmsFail, PHONE, PW)
  kit.ok('M4 短信验证码发送失败时返回学习通提示', smsFail.code === -1 && /频繁/.test(smsFail.msg || '')
    && !smsFail.data && sSmsFail.smsForms.length === 1)

  const sWrongCode = createState()
  sWrongCode.onWebLogin = function () { return secondaryWebLogin() }
  sWrongCode.onLogin = function (mode, info) {
    if (mode === '2') return info && info.code === SMS_CODE ? okLogin() : failLogin('验证码错误')
    return failLogin('unexpected mode')
  }
  const challengeWrong = await runLogin(sWrongCode, PHONE, PW)
  const wrongCode = await runMfaLogin(sWrongCode, challengeWrong.data.mfaTicket, '000000')
  kit.ok('M5 短信验证码错误时返回提示且不签发会话', wrongCode.code === -1 && /验证码错误/.test(wrongCode.msg || '')
    && !wrongCode.data && sWrongCode.ssoCalls.length === 0 && sWrongCode.landingCalls.length === 0)

  const sSmsOk = createState()
  sSmsOk.onWebLogin = function () { return secondaryWebLogin() }
  const challengeOk = await runLogin(sSmsOk, PHONE, PW)
  const smsOk = await runMfaLogin(sSmsOk, challengeOk.data.mfaTicket, SMS_CODE)
  let smsSession = null
  if (smsOk.code === 0 && smsOk.data && smsOk.data.sessionTicket) {
    await security.run(OPENID, function () { smsSession = ticketPayload(smsOk.data.sessionTicket) })
  }
  kit.ok('M6 短信验证码通过后以 App loginType=2 登录并补足研习室会话', smsOk.code === 0 && !!smsSession
    && /oa_uid=555/.test(smsSession.cookie || '') && sSmsOk.loginForms.length === 1
    && sSmsOk.loginForms[0].form.get('loginType') === '2' && sSmsOk.loginForms[0].form.get('entype') === '2'
    && sSmsOk.loginForms[0].info.uname === PHONE && sSmsOk.loginForms[0].info.code === SMS_CODE
    && sSmsOk.ssoCalls.some(function (c) { return /userLogin4Uname/.test(c.url) })
    && sSmsOk.ssoCalls.some(function (c) { return /userLogin\.do/.test(c.url) })
    && sSmsOk.landingCalls.length === 1 && JSON.stringify(smsOk).indexOf(PW) < 0
    && JSON.stringify(smsOk).indexOf(SMS_CODE) < 0)

  const sResend = createState()
  sResend.onWebLogin = function () { return secondaryWebLogin() }
  const challengeResend = await runLogin(sResend, PHONE, PW)
  const resent = await runMfaResend(sResend, challengeResend.data.mfaTicket)
  kit.ok('M7 重发短信验证码并刷新 MFA 票据', resent.code === 1001 && /重发/.test(resent.msg || '')
    && sResend.smsForms.length === 2 && resent.data && resent.data.mfaTicket
    && resent.data.mfaTicket !== challengeResend.data.mfaTicket)
  const sResendFail = createState()
  sResendFail.onWebLogin = function () { return secondaryWebLogin() }
  sResendFail.onSms = function () {
    if (sResendFail.smsForms.length === 1) return { status: 200, headers: {}, data: JSON.stringify({ status: true }) }
    return { status: 200, headers: {}, data: JSON.stringify({ status: false, mes: '发送过于频繁' }) }
  }
  const challengeResendFail = await runLogin(sResendFail, PHONE, PW)
  const resendFail = await runMfaResend(sResendFail, challengeResendFail.data.mfaTicket)
  kit.ok('M8 重发被限流时返回提示且不泄露内部信息', resendFail.code === -1 && /频繁/.test(resendFail.msg || '')
    && !resendFail.data)
  const badTicket = await runMfaLogin(createState(), 'not-a-valid-ticket', SMS_CODE)
  const badResend = await runMfaResend(createState(), 'not-a-valid-ticket')
  kit.ok('M9 无效或过期的 MFA 票据被拒绝', badTicket.code === -1 && /过期|重新登录/.test(badTicket.msg || '')
    && badResend.code === -1 && /过期|重新登录/.test(badResend.msg || ''))

  // ── 底层辅助与工具 ──
  kit.ok('U1 phoneOf 识别常见手机号写法', passport.phoneOf(PHONE) === PHONE
    && passport.phoneOf('+86 ' + PHONE) === PHONE && passport.phoneOf('86-' + PHONE) === PHONE
    && passport.phoneOf('student_001') === '')
  const encrypted = passport.encryptLoginInfo(PHONE, PW)
  const decrypted = decryptLoginInfo(encrypted)
  const encryptedWeb = passport.encryptWeb(PW)
  kit.ok('U2 App/logininfo 与网页密码均使用学习通 AES 加密且不含明文字段', decrypted.uname === PHONE && decrypted.code === PW
    && encrypted.indexOf(PW) < 0 && decryptWeb(encryptedWeb) === PW && encryptedWeb.indexOf(PW) < 0)
  const injectedRequest = function () {}
  kit.ok('U3 未注入 deps 时回落到默认请求器', typeof internal.pickRequest() === 'function'
    && typeof internal.pickRequest({}) === 'function'
    && internal.pickRequest({ request: injectedRequest }) === injectedRequest)
  const summary = internal.safeErrSummary(new TypeError('boom https://passport2.chaoxing.com/login?ticket=ST-secret\nnext'))
  kit.ok('U4 错误摘要日志去掉 URL 与换行', /TypeError: boom/.test(summary) && summary.indexOf('ST-secret') < 0 && summary.indexOf('\n') < 0)
  kit.ok('U5 Cookie 合并同名时保留当前主机值', internal.mergeCookieHeaders('a=1; b=2', 'b=3; c=4') === 'a=1; b=2; c=4')

  // ── 客户端封装 ──
  const prevWx = global.wx
  let cloudCall = null
  let cloudResult = { code: 0, data: { sessionTicket: 'ticket-xyz' } }
  const wxStub = createWxStub({
    callFunction: function (o) {
      cloudCall = o
      return Promise.resolve({ result: cloudResult })
    },
  })
  wxStub.getAppBaseInfo = function () { return { theme: 'light' } }
  wxStub.getSystemInfoSync = function () { return { theme: 'light' } }
  wxStub.setNavigationBarColor = function () {}
  wxStub.setTabBarStyle = function () {}
  global.wx = wxStub
  const syncPath = path.join(paths.PROJECT_ROOT, 'miniprogram', 'utils', 'sync.js')
  const syncMod = require(syncPath)

  const clientLogin = await syncMod.chaoxingLoginViaCloud(PHONE, PW)
  kit.ok('C1 客户端通过学习通登录云函数拿到会话票据', clientLogin.ok === true
    && clientLogin.data.sessionTicket === 'ticket-xyz' && cloudCall && cloudCall.name === 'chaoxing'
    && cloudCall.data.action === 'chaoxingLogin' && cloudCall.data.username === PHONE && cloudCall.data.password === PW)
  cloudResult = { code: 1001, msg: '学习通要求手机验证', data: { mfa: true, mfaTicket: 'ticket-mfa-login', cooldownSec: 60 } }
  const clientNeedMfa = await syncMod.chaoxingLoginViaCloud(PHONE, PW)
  kit.ok('C2 客户端登录封装识别手机二次验证挑战', clientNeedMfa.ok === false && clientNeedMfa.needMfa === true
    && clientNeedMfa.data.mfaTicket === 'ticket-mfa-login' && /验证/.test(clientNeedMfa.msg || ''))
  cloudResult = { code: 0, data: { sessionTicket: 'ticket-mfa-client' } }
  const clientMfa = await syncMod.chaoxingMfaLoginViaCloud('ticket-mfa-login', SMS_CODE)
  kit.ok('C3 客户端短信验证码登录封装', clientMfa.ok === true && clientMfa.data.sessionTicket === 'ticket-mfa-client'
    && cloudCall.data.action === 'chaoxingMfaLogin' && cloudCall.data.mfaTicket === 'ticket-mfa-login' && cloudCall.data.mfaCode === SMS_CODE)
  cloudResult = { code: 1001, msg: '验证码已重发，请查收', data: { mfa: true, mfaTicket: 'ticket-mfa-2', cooldownSec: 60 } }
  const clientResend = await syncMod.chaoxingResendMfaViaCloud('ticket-mfa-login')
  kit.ok('C4 客户端重发短信验证码封装', clientResend.ok === true && clientResend.data.mfaTicket === 'ticket-mfa-2'
    && cloudCall.data.action === 'chaoxingMfaResend' && cloudCall.data.mfaTicket === 'ticket-mfa-login')

  // ── 登录页：账号密码登录、记住账号、手机验证码浮层 ──
  const prevPage = global.Page
  const prevGetApp = global.getApp
  let pageDef = null
  global.Page = function (def) { pageDef = def }
  const fakeApp = { globalData: {} }
  global.getApp = function () { return fakeApp }
  const pagePath = path.join(paths.PROJECT_ROOT, 'miniprogram', 'pages', 'reserve', 'liblogin.js')
  delete require.cache[require.resolve(pagePath)]
  require(pagePath)
  const loginPage = pageDef
  loginPage.data = JSON.parse(JSON.stringify(loginPage.data))
  loginPage.setData = function (patch) {
    Object.keys(patch).forEach(function (k) { this.data[k] = patch[k] }, this)
  }
  library.clearAllAuth()
  library.clearAccount()
  library.saveAccount(PHONE, PW)
  loginPage.onLoad()
  loginPage.setData({ username: '', password: '' })
  loginPage.fillSavedAccount()
  const prefilled = loginPage.data.username === PHONE && loginPage.data.password === PW && loginPage.data.remember === true
  loginPage.onRememberChange({ detail: { value: false } })
  kit.ok('P1 登录页回填已记住的学习通账号，关闭记住开关即清除', prefilled === true && library.hasAccount() === false)
  loginPage.onRememberChange({ detail: { value: true } })

  let pageLoginArgs = null
  syncMod.chaoxingLoginViaCloud = function (u, p) {
    pageLoginArgs = [u, p]
    return Promise.resolve({ ok: true, data: { sessionTicket: 'ticket-page' } })
  }
  library.clearAllAuth()
  library.clearAccount()
  library.saveCookie('manual=1')
  loginPage.setData({ username: PHONE, password: PW, remember: true, statusText: '', loading: false })
  loginPage.onLoginTap()
  await new Promise(function (resolve) { setTimeout(resolve, 30) })
  kit.ok('P2 手机号 + 学习通密码登录后保存票据、记住账号并清除手动 Cookie', !!pageLoginArgs
    && pageLoginArgs[0] === PHONE && pageLoginArgs[1] === PW && library.getTicket() === 'ticket-page'
    && library.hasCookie() === false && library.hasAccount() === true && library.getAccount().username === PHONE
    && library.getAccount().password === PW && loginPage.data.password === '' && loginPage.data.loading === false)

  syncMod.chaoxingLoginViaCloud = function () {
    return Promise.resolve({
      ok: false, needMfa: true, msg: '学习通要求手机验证，验证码已发送到手机尾号 0000',
      data: { mfa: true, mfaTicket: 'mfa-page-ticket', cooldownSec: 60 },
    })
  }
  let pageMfaArgs = null
  syncMod.chaoxingMfaLoginViaCloud = function (ticket, code) {
    pageMfaArgs = [ticket, code]
    return Promise.resolve({ ok: true, data: { sessionTicket: 'ticket-after-mfa' } })
  }
  library.clearAllAuth()
  library.clearAccount()
  loginPage.setData({ username: PHONE, password: PW, remember: true, statusText: '', loading: false, mfaVisible: false })
  loginPage.onLoginTap()
  await new Promise(function (resolve) { setTimeout(resolve, 30) })
  kit.ok('P3 学习通要求手机验证时显示验证码浮层且不提前保存密码', loginPage.data.mfaVisible === true
    && loginPage.data.mfaTicket === 'mfa-page-ticket' && /0000/.test(loginPage.data.mfaHint || '')
    && loginPage.data.loading === false && loginPage.data.mfaRetryAfter > 0
    && library.hasTicket() === false && library.hasAccount() === false)

  loginPage.stopMfaCountdown()
  loginPage.setData({ mfaRetryAfter: 0 })
  let pageMfaResendArgs = null
  syncMod.chaoxingResendMfaViaCloud = function (ticket) {
    pageMfaResendArgs = [ticket]
    return Promise.resolve({ ok: true, msg: '验证码已重发，请查收', data: { mfaTicket: 'mfa-page-ticket-2', cooldownSec: 60 } })
  }
  loginPage.onMfaResend()
  await new Promise(function (resolve) { setTimeout(resolve, 30) })
  kit.ok('P4 登录页重发验证码并刷新票据与倒计时', !!pageMfaResendArgs
    && pageMfaResendArgs[0] === 'mfa-page-ticket' && loginPage.data.mfaTicket === 'mfa-page-ticket-2'
    && loginPage.data.mfaRetryAfter > 0 && /重发/.test(loginPage.data.mfaHint || ''))
  loginPage.onMfaInput({ detail: { value: SMS_CODE } })
  loginPage.onMfaConfirm()
  await new Promise(function (resolve) { setTimeout(resolve, 30) })
  kit.ok('P5 提交短信验证码后保存票据、记住账号并关闭浮层', !!pageMfaArgs
    && pageMfaArgs[0] === 'mfa-page-ticket-2' && pageMfaArgs[1] === SMS_CODE
    && library.getTicket() === 'ticket-after-mfa' && library.hasAccount() === true
    && loginPage.data.mfaVisible === false && loginPage.data.password === ''
    && loginPage.data.mfaTicket === '' && loginPage.data.mfaRetryAfter === 0)

  loginPage.openMfa({ mfaTicket: 'mfa-cancel-ticket', hint: '请输入短信验证码', cooldownSec: 60 })
  loginPage.onMfaCancel()
  kit.ok('P6 取消手机验证后关闭浮层并保留重新登录入口', loginPage.data.mfaVisible === false
    && loginPage.data.mfaTicket === '' && /取消/.test(loginPage.data.statusText || '')
    && library.hasTicket() === true)

  fakeApp.globalData.reserveMfaPending = {
    mfaTicket: 'mfa-pending-ticket', hint: '验证码已发送到手机尾号 0000',
    rateLimited: false, cooldownSec: 60, createdAt: Date.now(),
  }
  loginPage.onLoad({ mfa: '1' })
  kit.ok('P7 登录页可接管研习室页自动登录转交的手机验证', loginPage.data.mfaVisible === true
    && loginPage.data.mfaTicket === 'mfa-pending-ticket' && /0000/.test(loginPage.data.mfaHint || '')
    && fakeApp.globalData.reserveMfaPending === null)
  loginPage.onMfaCancel()
  loginPage.onUnload()
  if (prevPage === undefined) delete global.Page
  else global.Page = prevPage
  if (prevGetApp === undefined) delete global.getApp
  else global.getApp = prevGetApp

  if (prevWx === undefined) delete global.wx
  else global.wx = prevWx

  kit.finish('学习通账号登录')
}

run().catch(function (e) {
  console.error(e)
  process.exitCode = 1
})
