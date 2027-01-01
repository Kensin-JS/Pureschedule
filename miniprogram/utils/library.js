// utils/library.js —— 研习室（超星/学习通）登录凭证的本机保存与格式化（严格 ES5）
// 关联方式二选一：学习通账号登录后得到的不透明会话票据，或用户手动导入的 Cookie。
// 两者都只保存在当前设备微信本地存储；不上传云端长期保存。
var COOKIE_KEY = 'kbReserveCookieV1'
var TICKET_KEY = 'kbReserveTicketV1'
var ACCOUNT_KEY = 'kbReserveAccountV1'
var MAX_LENGTH = 8192

function wxOk() {
  return typeof wx !== 'undefined' && wx && typeof wx.getStorageSync === 'function' && typeof wx.setStorageSync === 'function'
}

/** 规范化粘贴内容：支持以 "Cookie:" 开头的请求头，拒绝换行与超长内容 */
function normalizeCookie(raw) {
  if (typeof raw !== 'string') return ''
  var cookie = raw.replace(/^\s+|\s+$/g, '')
  if (/^cookie\s*:/i.test(cookie)) cookie = cookie.replace(/^cookie\s*:/i, '').replace(/^\s+|\s+$/g, '')
  if (!cookie || cookie.length > MAX_LENGTH) return ''
  if (/[\r\n]/.test(cookie) || cookie.indexOf('=') < 0) return ''
  return cookie
}

function loadRecord() {
  if (!wxOk()) return null
  try {
    var rec = wx.getStorageSync(COOKIE_KEY)
    if (!rec || typeof rec !== 'object') return null
    var cookie = normalizeCookie(rec.cookie)
    if (!cookie) return null
    return { cookie: cookie, savedAt: Number(rec.savedAt) || 0 }
  } catch (e) {
    return null
  }
}

function getCookie() {
  var rec = loadRecord()
  return rec ? rec.cookie : ''
}

function hasCookie() {
  return !!getCookie()
}

function savedAt() {
  var rec = loadRecord()
  return rec ? rec.savedAt : 0
}

function saveCookie(raw) {
  var cookie = normalizeCookie(raw)
  if (!cookie || !wxOk()) return false
  try {
    wx.setStorageSync(COOKIE_KEY, { cookie: cookie, savedAt: Date.now() })
    return true
  } catch (e) {
    return false
  }
}

function clearCookie() {
  if (!wxOk() || typeof wx.removeStorageSync !== 'function') return false
  try {
    wx.removeStorageSync(COOKIE_KEY)
    return true
  } catch (e) {
    return false
  }
}

function loadTicket() {
  if (!wxOk()) return null
  try {
    var rec = wx.getStorageSync(TICKET_KEY)
    if (!rec || typeof rec !== 'object') return null
    var ticket = typeof rec.ticket === 'string' ? rec.ticket.trim() : ''
    if (!ticket) return null
    return { ticket: ticket, savedAt: Number(rec.savedAt) || 0 }
  } catch (e) {
    return null
  }
}

function getTicket() {
  var rec = loadTicket()
  return rec ? rec.ticket : ''
}

function hasTicket() {
  return !!getTicket()
}

function ticketSavedAt() {
  var rec = loadTicket()
  return rec ? rec.savedAt : 0
}

function saveTicket(ticket) {
  var value = typeof ticket === 'string' ? ticket.trim() : ''
  if (!value || !wxOk()) return false
  try {
    wx.setStorageSync(TICKET_KEY, { ticket: value, savedAt: Date.now() })
    return true
  } catch (e) {
    return false
  }
}

function clearTicket() {
  if (!wxOk() || typeof wx.removeStorageSync !== 'function') return false
  try {
    wx.removeStorageSync(TICKET_KEY)
    return true
  } catch (e) {
    return false
  }
}

/**
 * 记住学习通账号密码（用户主动开启，仅保存在当前设备微信本地存储）。
 * 仅用于票据失效或下次打开时的自动重新登录；不写入日志、不上传云端。
 * 如不需要可在登录页随时清除或关闭开关。
 */
function loadAccount() {
  if (!wxOk()) return null
  try {
    var rec = wx.getStorageSync(ACCOUNT_KEY)
    if (!rec || typeof rec !== 'object') return null
    var username = typeof rec.username === 'string' ? rec.username.trim() : ''
    var password = typeof rec.password === 'string' ? rec.password : ''
    if (!username || !password) return null
    return { username: username, password: password, savedAt: Number(rec.savedAt) || 0 }
  } catch (e) {
    return null
  }
}

function getAccount() {
  var rec = loadAccount()
  return rec ? { username: rec.username, password: rec.password } : null
}

function hasAccount() {
  return !!loadAccount()
}

function saveAccount(username, password) {
  var user = typeof username === 'string' ? username.trim() : ''
  var pass = typeof password === 'string' ? password : ''
  if (!user || !pass || user.length > 80 || pass.length > 200 || !wxOk()) return false
  try {
    wx.setStorageSync(ACCOUNT_KEY, { username: user, password: pass, savedAt: Date.now() })
    return true
  } catch (e) {
    return false
  }
}

function clearAccount() {
  if (!wxOk() || typeof wx.removeStorageSync !== 'function') return false
  try {
    wx.removeStorageSync(ACCOUNT_KEY)
    return true
  } catch (e) {
    return false
  }
}

function accountKey() {
  var rec = loadAccount()
  return rec ? (rec.username + '\n' + rec.password) : ''
}

function accountSavedAt() {
  var rec = loadAccount()
  return rec ? rec.savedAt : 0
}

/** 清除所有研习室关联凭证（账号票据与手动 Cookie） */
function clearAllAuth() {
  clearCookie()
  clearTicket()
}

function hasAnyAuth() {
  return hasTicket() || hasCookie()
}

function savedAtAny() {
  return Math.max(savedAt(), ticketSavedAt())
}

function formatSavedAt(value) {
  var ms = Number(value)
  if (!isFinite(ms) || ms <= 0) return ''
  var d = new Date(ms)
  function p(n) { return n < 10 ? '0' + n : String(n) }
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

module.exports = {
  COOKIE_KEY: COOKIE_KEY,
  TICKET_KEY: TICKET_KEY,
  ACCOUNT_KEY: ACCOUNT_KEY,
  normalizeCookie: normalizeCookie,
  getCookie: getCookie,
  hasCookie: hasCookie,
  savedAt: savedAt,
  saveCookie: saveCookie,
  clearCookie: clearCookie,
  getTicket: getTicket,
  hasTicket: hasTicket,
  ticketSavedAt: ticketSavedAt,
  saveTicket: saveTicket,
  clearTicket: clearTicket,
  clearAllAuth: clearAllAuth,
  hasAnyAuth: hasAnyAuth,
  savedAtAny: savedAtAny,
  getAccount: getAccount,
  hasAccount: hasAccount,
  saveAccount: saveAccount,
  clearAccount: clearAccount,
  accountKey: accountKey,
  accountSavedAt: accountSavedAt,
  formatSavedAt: formatSavedAt,
}
