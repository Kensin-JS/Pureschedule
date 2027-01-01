'use strict'
/**
 * 学习通登录 + 图书馆研习室/研讨室查询与预约云函数
 *
 * 动作：
 *   chaoxingLogin     用学习通账号（手机号/超星号）+ 学习通密码走学习通网页登录；
 *                     若学习通要求手机二次验证，则自动发送短信验证码并返回加密的 MFA 票据
 *   chaoxingMfaLogin  提交短信验证码，完成学习通登录并签发会话票据
 *   chaoxingMfaResend 重发短信验证码
 *   reserveOverview   研习室/研讨室列表与可预约日期窗口
 *   reserveBoard      指定房间在日期范围内的官方时段状态
 *   reserveHistory    当前用户的个人预约记录
 *   reservePrepare    确认预约前的时段、名额与表单要求预检
 *   reserveSubmit     确认后在服务端复查并提交预约（含官方预约表单）
 *   reserveQr         获取本人预约记录的官方预约码图片与签到配置
 *
 * 安全边界：
 *   - 账号密码只在本次登录内存里出现，不落盘；日志和返回值都不包含账号密码，也不回显。
 *   - 学习通会话以 AES-256-GCM 票据返回，绑定调用者 OPENID；账号密码登录路径的客户端只存本机票据。
 *     手动导入的 Cookie 另存于本机 kbReserveCookieV1，可随时清除；短信二次验证的票据同样绑定 OPENID，只含手机号与会话 Cookie。
 *   - reservePrepare 只读预检；reserveSubmit 确认后重新校验并提交一次，不取消或签到。
 *   - 预约表单值只在本次请求内存中转发给官方表单服务，不落盘、不记录表单内容、不回显。
 *   - 学习通密码登录被要求新设备短信验证时，改用学习通短信验证码登录（loginType=2）
 *     完成登录，跳过需要滑块/图形验证码的网页二次验证页。
 */

const security = require('./security')
const { createJar } = require('./cookies')
const passport = require('./passport')
const reserve = require('./reserve')

const RESERVE_HOME = 'https://office.chaoxing.com/'
const RESERVE_LANDING = 'https://office.chaoxing.com/front/web/apps/reservepc/index?reserveId='
  + reserve._internal.RESERVE_ID + '&fidEnc=' + reserve._internal.FID_ENC + '&sortIdStr=&tabs=1'
const OFFICE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
const TICKET_TTL = 7 * 24 * 3600 * 1000
const TICKET_MAX_ABS = 30 * 24 * 3600 * 1000
const MFA_TICKET_TTL = 10 * 60 * 1000
const MFA_KIND = 'chaoxingMfa'
const LOGIN_TIMEOUT = 15000
const MAX_LANDING_HOPS = 6

function defaultRequest(options) {
  const axios = require('axios')
  return axios.request({
    method: options.method,
    url: options.url,
    params: options.params,
    data: options.data,
    headers: options.headers,
    timeout: options.timeout || LOGIN_TIMEOUT,
    maxRedirects: 0,
    maxContentLength: 2 * 1024 * 1024,
    responseType: 'text',
    validateStatus: function () { return true },
    transformResponse: [function (d) { return d }],
  }).then(function (res) {
    const headers = res.headers && typeof res.headers.toJSON === 'function' ? res.headers.toJSON() : (res.headers || {})
    return { status: res.status, headers: headers, data: res.data }
  })
}

function pickRequest(deps) {
  // 生产入口调用 handle(event) 时不传 deps；只有离线测试会注入 deps.request。
  return deps && typeof deps.request === 'function' ? deps.request : defaultRequest
}

/** 错误摘要（仅用于云端日志）：去掉 URL 与换行，避免把服务票据等带进日志 */
function safeErrSummary(err) {
  const msg = String((err && err.message) || '')
    .replace(/https?:\/\/[^\s'"]+/g, '<url>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160)
  const name = (err && err.name) ? String(err.name) : 'Error'
  return name + (msg ? ': ' + msg : '')
}

function cookieValue(cookie, name) {
  const parts = String(cookie || '').split(';')
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i].trim()
    const eq = seg.indexOf('=')
    if (eq > 0 && seg.slice(0, eq).trim() === name) return seg.slice(eq + 1).trim()
  }
  return ''
}

/** 合并两份 Cookie 头，同名 Cookie 以第一份（当前主机匹配到的）为准 */
function mergeCookieHeaders(primary, extra) {
  const seen = Object.create(null)
  const parts = []
  const add = function (header) {
    String(header || '').split(';').forEach(function (segment) {
      const seg = segment.trim()
      if (!seg) return
      const eq = seg.indexOf('=')
      if (eq <= 0) return
      const name = seg.slice(0, eq).trim()
      if (!name || seen[name]) return
      seen[name] = true
      parts.push(seg)
    })
  }
  add(primary)
  add(extra)
  return parts.join('; ')
}

function isChaoxingHost(url) {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === 'chaoxing.com' || host.endsWith('.chaoxing.com')
  } catch (e) {
    return false
  }
}

/** 从 Cookie 罐的 entries 恢复 Cookie 罐（保留 Path/Domain 隔离） */
function restoreJar(entries) {
  const jar = createJar()
  if (!Array.isArray(entries)) return jar
  entries.forEach(function (e) {
    if (!e || !e.name) return
    const attrs = [
      'Path=' + (e.path || '/'),
      (e.domain && !e.hostOnly) ? 'Domain=' + e.domain : '',
      e.secure ? 'Secure' : '',
      e.expiresAt ? 'Expires=' + new Date(e.expiresAt).toUTCString() : '',
    ].filter(Boolean).join('; ')
    const source = e.domain ? ('https://' + e.domain + (e.path || '/')) : undefined
    jar.update(e.name + '=' + (e.value == null ? '' : e.value) + '; ' + attrs, source)
  })
  return jar
}

/** 短信二次验证票据：只含手机号与当前学习通会话 Cookie，不含账号密码或验证码 */
function buildMfaTicket(phone, jar) {
  return security.encrypt({
    kind: MFA_KIND,
    phone: String(phone || ''),
    cookieEntries: jar.toEntries(),
    issuedAt: Date.now(),
  })
}

function decryptMfaTicket(ticket) {
  return security.decrypt(String(ticket || ''), MFA_TICKET_TTL, MFA_KIND, MFA_TICKET_TTL)
}

function issueSessionTicket(result) {
  const payload = { kind: 'chaoxing', cookie: result.cookie, uid: result.uid || '', issuedAt: Date.now() }
  let ticket
  try {
    ticket = security.encrypt(payload)
  } catch (e) {
    console.warn('[chaoxing] 票据签发失败:', e && e.message)
    return { code: -1, msg: '会话签发失败，请稍后重试' }
  }
  return { code: 0, msg: 'ok', data: { sessionTicket: ticket, expiresIn: TICKET_TTL } }
}

/**
 * 登录成功后访问研习室落地页，补齐 office.chaoxing.com 的 Cookie 并验证确实进入了研习室。
 * carryHeader 为学习通登录得到的全部 Cookie：SSO 身份 Cookie 可能通过父域或主机 Cookie
 * 共享，这里在标准 jar 匹配之外补上它们，避免跨主机丢会话。
 */
async function finishReserveLogin(request, jar, carryHeader) {
  let url = RESERVE_LANDING
  for (let hop = 0; hop < MAX_LANDING_HOPS; hop++) {
    const headers = {
      'User-Agent': OFFICE_UA,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
    }
    const cookie = mergeCookieHeaders(jar.header(url), carryHeader)
    if (cookie) headers.Cookie = cookie
    let res
    try {
      res = await request({ method: 'GET', url: url, headers: headers })
    } catch (e) {
      return { ok: false, message: '学习通登录成功但访问研习室失败，请稍后重试' }
    }
    if (res.headers && res.headers['set-cookie']) jar.update(res.headers['set-cookie'], url)
    if (res.status >= 300 && res.status < 400 && res.headers && res.headers.location) {
      let next
      try {
        next = new URL(res.headers.location, url).toString()
      } catch (e) {
        return { ok: false, message: '学习通登录成功但研习室跳转异常，请稍后重试' }
      }
      if (!isChaoxingHost(next)) {
        return { ok: false, message: '学习通登录成功但未能进入研习室，请改用 Cookie 导入' }
      }
      url = next
      continue
    }
    const html = typeof res.data === 'string' ? res.data : ''
    if (!reserve._internal.extractReserveIdEnc(html)) {
      return { ok: false, message: '学习通登录成功但研习室未登录，请稍后重试或改用 Cookie 导入' }
    }
    const sessionCookie = mergeCookieHeaders(jar.header(RESERVE_HOME), carryHeader)
    const uid = cookieValue(sessionCookie, 'oa_uid') || cookieValue(sessionCookie, '_uid') || cookieValue(sessionCookie, 'UID')
    if (!sessionCookie || !uid) {
      return { ok: false, message: '学习通登录成功但未获取到研习室会话，请改用 Cookie 导入' }
    }
    return { ok: true, cookie: sessionCookie, uid: uid }
  }
  return { ok: false, message: '学习通登录跳转次数过多，请稍后重试' }
}

/** 网页通道登录成功后访问回调地址，再进入研习室并签发会话票据 */
async function completeWebLogin(request, jar, webUrl) {
  const followed = await passport.followGet(request, jar, webUrl, { ua: passport.WEB_UA })
  if (!followed.ok) return { code: -1, msg: followed.message || '学习通登录后访问落地页失败，请稍后重试' }
  const finished = await finishReserveLogin(request, jar, passport.allCookieHeader(jar))
  if (!finished.ok) return { code: -1, msg: finished.message }
  return issueSessionTicket(finished)
}

/** App 短信登录成功后经 SSO 补齐 Cookie，再进入研习室并签发会话票据 */
async function completeAppSmsLogin(request, jar, ssoUrl) {
  const sso = await passport.followSso(request, jar, ssoUrl)
  if (!sso.ok) return { code: -1, msg: sso.message || '学习通登录会话同步失败，请稍后重试' }
  await passport.fetchWebCookies(request, jar)
  const finished = await finishReserveLogin(request, jar, passport.allCookieHeader(jar))
  if (!finished.ok) return { code: -1, msg: finished.message }
  return issueSessionTicket(finished)
}

/**
 * 密码登录被要求手机二次验证：用学习通短信验证码登录作为替代通路。
 * 直接调用学习通 sendcaptcha 发送登录验证码，返回绑定 OPENID 的 MFA 票据；
 * 不保存密码，也不依赖需要滑块/图形验证码的网页二次验证页。
 */
async function startSmsChallenge(request, jar, account) {
  const phone = passport.phoneOf(account)
  if (!phone) {
    return { code: -1, msg: '学习通要求手机二次验证，请改用绑定的手机号登录，或在手机学习通确认后手动导入 Cookie' }
  }
  const sent = await passport.sendSmsCode(request, jar, phone)
  if (!sent.ok) return { code: -1, msg: sent.message || '验证码发送失败，请稍后重试' }
  let ticket
  try {
    ticket = buildMfaTicket(phone, jar)
  } catch (e) {
    console.warn('[chaoxing] 手机验证票据签发失败')
    return { code: -1, msg: '验证码会话签发失败，请稍后重试' }
  }
  return {
    code: 1001,
    msg: '学习通要求手机验证，验证码已发送到手机尾号 ' + phone.slice(-4),
    data: { mfa: true, mfaTicket: ticket, cooldownSec: 60 },
  }
}

async function handleLogin(event, deps) {
  const username = String(event.username || '').trim()
  const password = String(event.password || '')
  if (!username || !password) return { code: -1, msg: '请输入学习通账号和密码' }
  const request = pickRequest(deps)
  const jar = createJar()
  const result = await passport.webLoginPassword(request, jar, username, password, RESERVE_LANDING)
  if (result.ok) return await completeWebLogin(request, jar, result.webUrl)
  if (result.kind === 'secondary') return await startSmsChallenge(request, jar, username)
  return { code: -1, msg: result.message || '学习通登录失败，请稍后重试' }
}

/** 提交学习通短信验证码，用 loginType=2 完成登录并签发票据 */
async function handleMfaLogin(event, deps) {
  const payload = decryptMfaTicket(event && event.mfaTicket)
  if (!payload || !payload.phone) {
    return { code: -1, msg: '验证码会话已过期，请重新登录' }
  }
  const code = String(event.mfaCode || '').trim()
  if (!code) return { code: -1, msg: '请输入短信验证码' }
  const request = pickRequest(deps)
  const jar = restoreJar(payload.cookieEntries)
  const result = await passport.loginRegister(request, jar, payload.phone, code, '2')
  if (result.ok) return await completeAppSmsLogin(request, jar, result.ssoUrl)
  if (result.kind === 'secondary') {
    return { code: -1, msg: '学习通短信登录仍需完成安全验证，请稍后重试或改用 Cookie 导入' }
  }
  return { code: -1, msg: result.message || '验证码校验失败，请重试' }
}

/** 重发学习通短信验证码（沿用同一学习通会话与手机号） */
async function handleMfaResend(event, deps) {
  const payload = decryptMfaTicket(event && event.mfaTicket)
  if (!payload || !payload.phone) {
    return { code: -1, msg: '验证码会话已过期，请重新登录' }
  }
  const request = pickRequest(deps)
  const jar = restoreJar(payload.cookieEntries)
  const sent = await passport.sendSmsCode(request, jar, payload.phone)
  if (!sent.ok) return { code: -1, msg: sent.message || '验证码重发失败，请稍后重试' }
  let ticket
  try {
    ticket = buildMfaTicket(payload.phone, jar)
  } catch (e) {
    console.warn('[chaoxing] 手机验证票据刷新失败')
    return { code: -1, msg: '验证码会话续期失败，请重新登录' }
  }
  return {
    code: 1001,
    msg: '验证码已重发，请查收',
    data: { mfa: true, mfaTicket: ticket, cooldownSec: 60 },
  }
}

function resolveCookie(event) {
  const ev = event || {}
  const ticket = String(ev.sessionTicket || '')
  if (ticket) {
    const payload = security.decrypt(ticket, TICKET_TTL, 'chaoxing', TICKET_MAX_ABS)
    if (payload && payload.cookie) return { cookie: payload.cookie }
    return { cookie: '' }
  }
  return { cookie: reserve._internal.normalizeCookie(ev.cookie) }
}

async function handleReserve(action, event, deps) {
  const resolved = resolveCookie(event)
  if (!resolved.cookie) {
    return { code: 1002, msg: '学习通登录状态已过期，请重新登录或导入 Cookie' }
  }
  const nextEvent = Object.assign({}, event, { cookie: resolved.cookie })
  return await reserve.handle(action, nextEvent, deps)
}

function unsupportedActionMessage(action) {
  return '不支持的操作：' + action
}

async function handle(event, deps) {
  const ev = event || {}
  const action = ev.action || ''
  if (action === 'chaoxingLogin') return await handleLogin(ev, deps)
  if (action === 'chaoxingMfaLogin') return await handleMfaLogin(ev, deps)
  if (action === 'chaoxingMfaResend') return await handleMfaResend(ev, deps)
  if (['reserveOverview', 'reserveBoard', 'reserveHistory', 'reservePrepare', 'reserveSubmit', 'reserveQr', 'reserveCancel', 'reserveCurrent'].includes(action)) {
    return await handleReserve(action, ev, deps)
  }
  return { code: -1, msg: unsupportedActionMessage(action) }
}

// 只使用运行环境注入的微信身份，忽略所有来自请求体的身份字段。
let cloud
exports.main = async function (event, context) {
  try {
    if (!cloud) {
      const sdk = require('wx-server-sdk')
      sdk.init({ env: sdk.DYNAMIC_CURRENT_ENV })
      cloud = sdk
    }
    const id = cloud.getWXContext().OPENID
    if (!id) return { code: -1, msg: '缺少可信调用身份' }
    return await security.run(id, () => handle(event))
  } catch (err) {
    console.warn('[chaoxing] 安全配置或执行异常（' + safeErrSummary(err) + '）')
    return { code: -1, msg: '云函数安全配置或请求失败' }
  }
}

// 供本地纯函数测试 require（云函数运行时不会用到这些导出）
exports._internal = {
  handle: handle,
  handleLogin: handleLogin,
  handleMfaLogin: handleMfaLogin,
  handleMfaResend: handleMfaResend,
  handleReserve: handleReserve,
  resolveCookie: resolveCookie,
  completeWebLogin: completeWebLogin,
  completeAppSmsLogin: completeAppSmsLogin,
  finishReserveLogin: finishReserveLogin,
  startSmsChallenge: startSmsChallenge,
  pickRequest: pickRequest,
  safeErrSummary: safeErrSummary,
  mergeCookieHeaders: mergeCookieHeaders,
  cookieValue: cookieValue,
  restoreJar: restoreJar,
  buildMfaTicket: buildMfaTicket,
  decryptMfaTicket: decryptMfaTicket,
  issueSessionTicket: issueSessionTicket,
  passport: passport,
  RESERVE_LANDING: RESERVE_LANDING,
  MFA_TICKET_TTL: MFA_TICKET_TTL,
}
