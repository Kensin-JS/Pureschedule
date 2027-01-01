'use strict'
/**
 * 学习通（超星）登录协议封装。
 *
 * 两条通道：
 *   - 网页通道：POST https://passport2.chaoxing.com/fanyalogin
 *     账号、密码用 AES-128-CBC（key=IV=u2oh6Vu^HWe4_AES，PKCS7，Base64）。
 *     登录成功后响应直接下发网页会话 Cookie（vc3/_uid/fid 等），无需 CAS、无需 SSO，
 *     更接近浏览器访问研习室的行为。
 *   - App 通道：POST https://passport2-api.chaoxing.com/v11/loginregister
 *     logininfo = Base64(AES-128-ECB/PKCS7(JSON({uname, code})))，登录成功后走 SSO。
 *     用于密码登录触发“新设备/双因子”时的短信验证码直登（loginType=2）。
 *
 * 短信发码：POST https://passport2-api.chaoxing.com/api/sendcaptcha
 *   enc = md5(phone + 固定盐 + millis)，实测无需图形验证码。
 *
 * 本模块只负责 HTTP 协议，不保存密码、验证码或 Cookie；Cookie 由调用方传入的 jar 收集。
 */

const crypto = require('crypto')

const PASSPORT_WEB = 'https://passport2.chaoxing.com'
const PASSPORT_API = 'https://passport2-api.chaoxing.com'
const SSO_HOST = 'https://sso.chaoxing.com'
const WEB_AES_KEY_IV = 'u2oh6Vu^HWe4_AES'
const APP_AES_KEY = 'z4ok6lu^oWp4_AES'
const CAPTCHA_SALT = 'jsDyctOCnay7uotq'
const WEB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
const MOBILE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36'
const MAX_FOLLOW = 6

function cleanText(value, max) {
  const text = String(value == null ? '' : value).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  return text.length > max ? text.slice(0, max) : text
}

function md5Hex(value) {
  return crypto.createHash('md5').update(String(value), 'utf8').digest('hex')
}

/** 网页通道 AES-128-CBC（key=IV），学习通网页登录页 login.js 的 encryptByAES */
function encryptWeb(plain) {
  const cipher = crypto.createCipheriv('aes-128-cbc', Buffer.from(WEB_AES_KEY_IV, 'utf8'), Buffer.from(WEB_AES_KEY_IV, 'utf8'))
  cipher.setAutoPadding(true)
  return Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]).toString('base64')
}

/** App 通道 AES-128-ECB，logininfo 表单字段 */
function encryptLoginInfo(account, code) {
  const payload = JSON.stringify({ uname: String(account == null ? '' : account), code: String(code == null ? '' : code) })
  const cipher = crypto.createCipheriv('aes-128-ecb', Buffer.from(APP_AES_KEY, 'utf8'), null)
  cipher.setAutoPadding(true)
  return Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]).toString('base64')
}

function formEncode(fields) {
  return Object.keys(fields || {}).map(function (key) {
    return encodeURIComponent(key) + '=' + encodeURIComponent(fields[key] == null ? '' : String(fields[key]))
  }).join('&')
}

function parseJson(data) {
  if (data && typeof data === 'object' && !Buffer.isBuffer(data)) return data
  const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data == null ? '' : data)
  if (!text) return null
  try { return JSON.parse(text) } catch (e) { return null }
}

/** 提取中国大陆手机号；支持空格/短横线和 +86 前缀；不是手机号返回空串 */
function phoneOf(account) {
  const raw = String(account == null ? '' : account).replace(/[\s-]/g, '')
  if (/^1[3-9]\d{9}$/.test(raw)) return raw
  if (/^861[3-9]\d{9}$/.test(raw)) return raw.slice(2)
  if (/^\+861[3-9]\d{9}$/.test(raw)) return raw.slice(3)
  return ''
}

function absorbCookies(jar, res, url) {
  if (!jar || !res || !res.headers) return
  const setCookie = res.headers['set-cookie']
  if (setCookie) jar.update(setCookie, url)
}

/** 所有已收集 Cookie 合并成一个请求头（模拟浏览器父域共享） */
function allCookieHeader(jar) {
  if (!jar || typeof jar.toEntries !== 'function') return ''
  const entries = jar.toEntries().slice().sort(function (a, b) {
    const pa = String((a && a.path) || '/').length
    const pb = String((b && b.path) || '/').length
    return pb - pa
  })
  const seen = Object.create(null)
  const parts = []
  entries.forEach(function (entry) {
    if (!entry || !entry.name || seen[entry.name]) return
    seen[entry.name] = true
    parts.push(entry.name + '=' + (entry.value == null ? '' : entry.value))
  })
  return parts.join('; ')
}

function buildHeaders(jar, url, extra, cookieMode, ua) {
  const headers = {
    'User-Agent': ua || MOBILE_UA,
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'Accept': 'application/json, text/plain, */*',
  }
  if (extra) Object.assign(headers, extra)
  const cookie = cookieMode === 'all'
    ? allCookieHeader(jar)
    : (jar && typeof jar.header === 'function' ? jar.header(url) : '')
  if (cookie) headers.Cookie = cookie
  return headers
}

async function requestOnce(request, jar, options) {
  const res = await request({
    method: options.method,
    url: options.url,
    headers: buildHeaders(jar, options.url, options.headers, options.cookieMode, options.ua),
    data: options.data,
  })
  absorbCookies(jar, res, options.url)
  return res
}

/**
 * 网页密码登录。先 GET 登录页拿种子 Cookie，再 POST fanyalogin。
 * 成功返回 { ok:true, webUrl }；webUrl 是解码后的落地地址，由调用方访问研习室。
 * 返回结果不会包含密码、Cookie 值或服务端原始响应。
 */
async function webLoginPassword(request, jar, account, password, referUrl) {
  const seedUrl = PASSPORT_WEB + '/login?newversion=true&refer=' + encodeURIComponent(referUrl || '')
  let seed
  try {
    seed = await requestOnce(request, jar, { method: 'GET', url: seedUrl, cookieMode: 'host', ua: WEB_UA })
  } catch (e) {
    return { ok: false, kind: 'network', message: '学习通登录服务暂时不可用，请稍后重试' }
  }
  if (!seed || seed.status !== 200) {
    return { ok: false, kind: 'unexpected', message: '学习通登录页暂时不可用，请稍后重试' }
  }

  const refer = encodeURIComponent(referUrl || '')
  const body = formEncode({
    fid: '-1',
    uname: encryptWeb(account),
    password: encryptWeb(password),
    refer: refer,
    t: 'true',
    forbidotherlogin: '0',
    validate: '',
    doubleFactorLogin: '0',
    independentId: '0',
    independentNameId: '0',
  })
  let res
  try {
    res = await requestOnce(request, jar, {
      method: 'POST',
      url: PASSPORT_WEB + '/fanyalogin',
      cookieMode: 'host',
      ua: WEB_UA,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'Origin': PASSPORT_WEB,
        'Referer': seedUrl,
        'X-Requested-With': 'XMLHttpRequest',
      },
      data: body,
    })
  } catch (e) {
    return { ok: false, kind: 'network', message: '学习通登录服务暂时不可用，请稍后重试' }
  }
  if (!res || res.status !== 200) {
    return { ok: false, kind: 'unexpected', message: '学习通登录服务返回异常，请稍后重试' }
  }
  const data = parseJson(res.data)
  if (!data || typeof data !== 'object') {
    return { ok: false, kind: 'unexpected', message: '学习通登录服务返回异常，请稍后重试' }
  }
  const success = data.status === true || data.status === 'true'
  const serverMessage = cleanText(data.msg2 || data.msg || '', 160)
  if (!success) {
    if (data.weakpwd) {
      return { ok: false, kind: 'credentials', message: '学习通提示当前密码强度较弱，请在学习通修改密码后重试' }
    }
    return { ok: false, kind: 'credentials', message: serverMessage || '学习通账号或密码错误' }
  }
  if (data.containTwoFactorLogin === true || data.containTwoFactorLogin === 'true') {
    return { ok: false, kind: 'secondary', message: '学习通要求手机二次验证' }
  }
  const rawUrl = typeof data.url === 'string' ? data.url : ''
  if (!rawUrl) {
    return { ok: false, kind: 'unexpected', message: serverMessage || '学习通登录返回异常，请稍后重试' }
  }
  let webUrl
  try {
    webUrl = decodeURIComponent(rawUrl)
  } catch (e) {
    webUrl = rawUrl
  }
  return { ok: true, webUrl: webUrl }
}

/**
 * App 通道登录。mode: '1' 账号密码；'2' 短信验证码。
 * 返回：{ ok:true, ssoUrl } / { ok:false, kind:'secondary'|'captcha'|'credentials'|'network'|'unexpected', message }
 */
async function loginRegister(request, jar, account, code, mode) {
  const loginType = mode === '2' ? '2' : '1'
  const url = PASSPORT_API + '/v11/loginregister?cx_xxt_passport=json'
  let res
  try {
    res = await requestOnce(request, jar, {
      method: 'POST',
      url: url,
      cookieMode: 'host',
      ua: MOBILE_UA,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      data: formEncode({
        logininfo: encryptLoginInfo(account, code),
        cfid: '',
        countrycode: '+86',
        loginType: loginType,
        roleSelect: 'true',
        entype: loginType,
      }),
    })
  } catch (e) {
    return { ok: false, kind: 'network', message: '学习通登录服务暂时不可用，请稍后重试' }
  }
  if (!res || res.status !== 200) {
    return { ok: false, kind: 'unexpected', message: '学习通登录服务返回异常，请稍后重试' }
  }
  const body = parseJson(res.data)
  if (!body || typeof body !== 'object') {
    return { ok: false, kind: 'unexpected', message: '学习通登录服务返回异常，请稍后重试' }
  }
  const success = body.status === true || body.status === 'true'
  const ssoUrl = typeof body.url === 'string' ? body.url : ''
  const webUrl = typeof body.webUrl === 'string' ? body.webUrl : ''
  const serverMessage = cleanText(body.mes || body.msg || '', 160)
  if (!success) {
    if (webUrl) {
      return { ok: false, kind: 'captcha', message: serverMessage || '学习通要求完成安全验证（滑块或图形验证码），请稍后重试或改用 Cookie 导入' }
    }
    return { ok: false, kind: 'credentials', message: serverMessage || '学习通账号或密码错误' }
  }
  if (ssoUrl) return { ok: true, ssoUrl: ssoUrl }
  if (webUrl) {
    return { ok: false, kind: 'secondary', message: '学习通要求手机二次验证' }
  }
  return { ok: false, kind: 'unexpected', message: serverMessage || '学习通登录返回异常，请稍后重试' }
}

/** 跟随 GET 跳转并逐跳收集 Cookie（用于网页登录返回的落地地址） */
async function followGet(request, jar, url, options) {
  const opts = options || {}
  let current = url
  for (let hop = 0; hop < MAX_FOLLOW; hop++) {
    let res
    try {
      res = await requestOnce(request, jar, {
        method: 'GET',
        url: current,
        cookieMode: 'host',
        ua: opts.ua || WEB_UA,
        headers: opts.headers || {},
      })
    } catch (e) {
      return { ok: false, message: '学习通登录后访问落地页失败，请稍后重试' }
    }
    if (res.status >= 300 && res.status < 400 && res.headers && res.headers.location) {
      try {
        current = new URL(res.headers.location, current).toString()
      } catch (e) {
        return { ok: false, message: '学习通登录跳转异常，请稍后重试' }
      }
      continue
    }
    return { ok: true, status: res.status, data: res.data, url: current }
  }
  return { ok: false, message: '学习通登录跳转次数过多，请稍后重试' }
}

/**
 * App 通道登录成功后的 SSO：POST SSO url，手动跟 302 收 Cookie。
 * 每次请求都携带当前全部学习通 Cookie（模拟浏览器父域共享）。
 */
async function followSso(request, jar, ssoUrl) {
  let url
  try {
    url = new URL(String(ssoUrl)).toString()
  } catch (e) {
    return { ok: false, message: '学习通登录返回的会话地址异常，请稍后重试' }
  }
  for (let hop = 0; hop < MAX_FOLLOW; hop++) {
    let res
    try {
      res = await requestOnce(request, jar, {
        method: 'POST',
        url: url,
        cookieMode: 'all',
        ua: MOBILE_UA,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        data: '',
      })
    } catch (e) {
      return { ok: false, message: '学习通登录成功但同步会话失败，请稍后重试' }
    }
    if (res.status >= 300 && res.status < 400 && res.headers && res.headers.location) {
      try {
        url = new URL(res.headers.location, url).toString()
      } catch (e) {
        return { ok: false, message: '学习通登录跳转异常，请稍后重试' }
      }
      continue
    }
    return { ok: true }
  }
  return { ok: false, message: '学习通登录跳转次数过多，请稍后重试' }
}

/**
 * App 通道登录后尽量补齐网页/office 会话 Cookie。
 * 先 GET sso 根路径，再 POST userLogin.do；失败不判定登录失败，只作为增强，
 * 之后仍由研习室落地页校验会话是否可用。
 */
async function fetchWebCookies(request, jar) {
  try {
    await requestOnce(request, jar, { method: 'GET', url: SSO_HOST + '/', cookieMode: 'all', ua: MOBILE_UA })
  } catch (e) {
    /* 最佳努力 */
  }
  const puid = jar && jar.toObject ? (jar.toObject().sso_puid || jar.toObject()._tid || jar.toObject()._uid || '') : ''
  try {
    await requestOnce(request, jar, {
      method: 'POST',
      url: SSO_HOST + '/apis/login/userLogin.do?puid=' + encodeURIComponent(puid) + '&hddInfo=&len=0',
      cookieMode: 'all',
      ua: MOBILE_UA,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      data: '',
    })
  } catch (e) {
    /* 最佳努力 */
  }
  return true
}

/** 发送学习通短信验证码；成功返回 { ok:true }，失败带服务端提示 */
async function sendSmsCode(request, jar, phone) {
  const millis = String(Date.now())
  const enc = md5Hex(String(phone) + CAPTCHA_SALT + millis)
  const url = PASSPORT_API + '/api/sendcaptcha?cx_xxt_passport=json'
  let res
  try {
    res = await requestOnce(request, jar, {
      method: 'POST',
      url: url,
      cookieMode: 'host',
      ua: MOBILE_UA,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      data: formEncode({
        to: phone,
        countrycode: '86',
        type: 'login',
        time: millis,
        enc: enc,
      }),
    })
  } catch (e) {
    return { ok: false, message: '验证码发送失败，请稍后重试' }
  }
  if (!res || res.status !== 200) {
    return { ok: false, message: '验证码发送失败，请稍后重试' }
  }
  const body = parseJson(res.data)
  if (!body || typeof body !== 'object') {
    return { ok: false, message: '验证码发送失败，学习通返回异常' }
  }
  const success = body.status === true || body.status === 'true'
  if (success) return { ok: true }
  return { ok: false, message: cleanText(body.mes || body.msg || '', 160) || '验证码发送失败，请稍后重试' }
}

module.exports = {
  PASSPORT_WEB: PASSPORT_WEB,
  PASSPORT_API: PASSPORT_API,
  SSO_HOST: SSO_HOST,
  WEB_AES_KEY_IV: WEB_AES_KEY_IV,
  APP_AES_KEY: APP_AES_KEY,
  CAPTCHA_SALT: CAPTCHA_SALT,
  WEB_UA: WEB_UA,
  MOBILE_UA: MOBILE_UA,
  encryptWeb: encryptWeb,
  encryptLoginInfo: encryptLoginInfo,
  phoneOf: phoneOf,
  parseJson: parseJson,
  allCookieHeader: allCookieHeader,
  webLoginPassword: webLoginPassword,
  loginRegister: loginRegister,
  followGet: followGet,
  followSso: followSso,
  fetchWebCookies: fetchWebCookies,
  sendSmsCode: sendSmsCode,
}
