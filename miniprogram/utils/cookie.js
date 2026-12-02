// utils/cookie.js —— 简易 cookie 罐（wx.request 不自动管理 cookie，需自建）
//
// 关键 cookie（wfw.gdou.edu.cn 实测）：
//   route / JSESSIONID —— Path=/authserver（CAS 会话）
//   WFWSESSID          —— Path=/，Max-Age=604800（登录后 7 天有效）
// 持久化到 wx.setStorageSync('gdouCasCookie')，7 天内免重登。

var STORAGE_KEY = 'gdouCasCookie'
var MAX_AGE_MS = 7 * 24 * 3600 * 1000 // WFWSESSID 7 天

var jar = {}      // name -> value（原样保存，不做解码）
var savedAt = 0   // 最近一次服务器下发 cookie 的时间戳

function wxOk() {
  return typeof wx !== 'undefined' && wx && typeof wx.getStorageSync === 'function'
}

function load() {
  if (!wxOk()) return
  try {
    var saved = wx.getStorageSync(STORAGE_KEY)
    if (saved && saved.cookies && typeof saved.cookies === 'object') {
      jar = saved.cookies
      savedAt = saved.savedAt || 0
    }
  } catch (e) {
    jar = {}
    savedAt = 0
  }
}

function save() {
  if (!wxOk()) return
  try {
    wx.setStorageSync(STORAGE_KEY, { cookies: jar, savedAt: savedAt })
  } catch (e) {
    // 存储失败不致命（下次重新登录即可）
  }
}

/** 从响应头里找出 set-cookie（键名大小写不定；值可能是数组或逗号合并的单串） */
function pickSetCookie(header) {
  var out = []
  if (!header) return out
  Object.keys(header).forEach(function (k) {
    if (String(k).toLowerCase() === 'set-cookie') {
      var v = header[k]
      if (Array.isArray(v)) {
        out = out.concat(v)
      } else if (v) {
        out.push(v)
      }
    }
  })
  return out
}

/**
 * 把逗号合并的单条 Set-Cookie 拆开：
 * "a=1; Path=/x , b=2; Path=/; HttpOnly" → ["a=1; Path=/x", "b=2; Path=/; HttpOnly"]
 * 用「逗号后面紧跟 token=」做分隔判定，避开 Expires 日期里的逗号。
 */
function splitMerged(line) {
  return String(line).split(/,(?=\s*[A-Za-z0-9_$-]+\s*=)/)
}

/** 解析单条 Set-Cookie → {name, value}；无 name=value 形态的忽略 */
function parseOne(str) {
  var s = String(str || '').trim()
  if (!s) return null
  var eq = s.indexOf('=')
  if (eq <= 0) return null
  var name = s.slice(0, eq).trim()
  var rest = s.slice(eq + 1)
  var value = rest.split(';')[0].trim()
  if (!name) return null
  return { name: name, value: value }
}

/** 把一次响应的 Set-Cookie 合并进罐子（新值覆盖旧值）并持久化 */
function updateFromHeader(header) {
  var lines = []
  pickSetCookie(header).forEach(function (raw) {
    if (Array.isArray(raw)) {
      lines = lines.concat(raw)
    } else {
      lines = lines.concat(splitMerged(raw))
    }
  })
  var changed = false
  lines.forEach(function (line) {
    var c = parseOne(line)
    if (c && jar[c.name] !== c.value) {
      jar[c.name] = c.value
      changed = true
    }
  })
  if (lines.length) {
    savedAt = Date.now()
    changed = true
  }
  if (changed) save()
  return changed
}

/** 导出为请求头 Cookie 值："a=1; b=2"；空罐返回 '' */
function exportHeader() {
  var parts = []
  Object.keys(jar).forEach(function (name) {
    parts.push(name + '=' + jar[name])
  })
  return parts.join('; ')
}

function has(name) {
  return Object.prototype.hasOwnProperty.call(jar, name) && String(jar[name]) !== ''
}

/** 登录态是否可用：有 WFWSESSID 且 7 天内 */
function hasSession() {
  if (!has('WFWSESSID')) return false
  if (!savedAt || Date.now() - savedAt > MAX_AGE_MS) return false
  return true
}

/** 清空（退出登录 / 失效重登前调用） */
function clear() {
  jar = {}
  savedAt = 0
  if (wxOk()) {
    try { wx.removeStorageSync(STORAGE_KEY) } catch (e) { /* 忽略 */ }
  }
}

/** 测试/调试用：只读快照 */
function snapshot() {
  return { cookies: Object.assign({}, jar), savedAt: savedAt }
}

load()

module.exports = {
  updateFromHeader: updateFromHeader,
  exportHeader: exportHeader,
  has: has,
  hasSession: hasSession,
  clear: clear,
  snapshot: snapshot,
}
