'use strict'
const URL_CTOR = URL

// ────────────────────────────── cookie 罐 ──────────────────────────────

// RFC 6265 cookie-token 字符集：必须含 '.'，否则 ADCCookie-47873-sg_210.38.137.108
// 这类带 IP 点号的名字在「逗号后紧跟 token=」的切分处会被漏掉，整条被吞进上一条的 value。
// 只认「逗号后紧跟合法 cookie-pair 起点（token + '='）」的逗号，避开 Expires=Wed, 21 Oct ... 里的逗号。
const SET_COOKIE_SPLIT_RE = /,(?=\s*[!#$%&'*+.^_`|~0-9A-Za-z-]+\s*=)/

/** 把一条（可能被运行时用逗号合并的）Set-Cookie 拆成若干 cookie-pair 片段 */
function splitSetCookieLine(line) {
  const s = String(line == null ? '' : line)
  if (!s) return []
  return s.split(SET_COOKIE_SPLIT_RE)
}

/** 规范化 Cookie Path（RFC 6265）：缺省 '/'，非根路径去末尾 '/' */
function normalizeCookiePath(p) {
  let s = String(p == null ? '' : p).trim()
  if (!s) return '/'
  if (s.charAt(0) !== '/') s = '/' + s
  if (s.length > 1 && s.charAt(s.length - 1) === '/') {
    s = s.replace(/\/+$/, '') || '/'
  }
  return s
}

/** RFC 6265 §5.1.4 路径匹配 */
function pathMatches(reqPath, cookiePath) {
  const cp = normalizeCookiePath(cookiePath)
  if (cp === '/') return true
  const rp = String(reqPath || '/')
  return rp === cp || rp.indexOf(cp + '/') === 0
}

/** 从 URL 提取 pathname（异常回退 '/'） */
function pathnameOf(reqUrl) {
  if (!reqUrl) return '/'
  try { return new URL_CTOR(reqUrl).pathname || '/' } catch (e) { return '/' }
}

/** RFC 6265 Path 隔离的 cookie 罐：按 (path, name) 存储，发请求时按目标 URL 路径匹配 */
function createJar() {
  const store = Object.create(null)
  function allEntries() {
    return Object.keys(store).map(function (k) { return store[k] }).filter(function(e) { return !e.expiresAt || e.expiresAt > Date.now() })
  }
  function matchedEntries(reqUrl) {
    const entries = allEntries().filter(function(e) { return !e.expiresAt || e.expiresAt > Date.now() })
    if (!reqUrl) return entries
    const reqPath = pathnameOf(reqUrl)
    const matched = entries.filter(function (e) { const u = new URL(reqUrl); return (!e.domain || u.hostname === e.domain || (!e.hostOnly && u.hostname.endsWith('.' + e.domain))) && (!e.secure || u.protocol === 'https:') && pathMatches(reqPath, e.path) })
    matched.sort(function (a, b) { return b.path.length - a.path.length })
    return matched
  }
  return {
    update: function (setCookie, sourceUrl) {
      const changed = []
      if (!setCookie) return changed
      const raw = Array.isArray(setCookie) ? setCookie : [setCookie]
      raw.forEach(function (v) {
        if (!v) return
        splitSetCookieLine(String(v)).forEach(function (line) {
          // 先按第一个 ';' 截出 name=value 段，剩余属性段解析 Path
          const s = String(line).replace(/^[\s,]+/, '').trim()
          const semi = s.indexOf(';')
          const pair = semi >= 0 ? s.slice(0, semi) : s
          const attrs = semi >= 0 ? s.slice(semi) : ''
          const eq = pair.indexOf('=')
          if (eq <= 0) return
          const name = pair.slice(0, eq).trim()
          if (!name) return
          // value 允许为空串（"urlss_jw=; Path=/")：存 ''，has() 仍因空值返回 false，但 names() 会列出
          const value = pair.slice(eq + 1).trim()
          const pm = /;\s*path\s*=\s*([^;]+)/i.exec(attrs)
          const cookiePath = normalizeCookiePath(pm ? pm[1] : '/')
          const dm = /;\s*domain\s*=\s*([^;]+)/i.exec(attrs)
          const origin = sourceUrl ? new URL(sourceUrl) : null
          const domain = dm ? dm[1].trim().replace(/^\./, '').toLowerCase() : (origin ? origin.hostname : '')
          if (dm && origin && origin.hostname !== domain && !origin.hostname.endsWith('.' + domain)) return
          const secure = /;\s*secure(?:;|$)/i.test(attrs)
          const key = domain + '\0' + cookiePath + '\0' + name
          if (/;\s*max-age\s*=\s*-?0(?:;|$)/i.test(attrs) || /;\s*max-age\s*=\s*-\d+/i.test(attrs)) { delete store[key]; return }
          const age = /;\s*max-age\s*=\s*(-?\d+)/i.exec(attrs)
          const exp = /;\s*expires\s*=\s*([^;]+)/i.exec(attrs)
          const expiresAt = age ? Date.now() + Number(age[1]) * 1000 : (exp ? Date.parse(exp[1]) : 0)
          if (expiresAt && expiresAt <= Date.now()) { delete store[key]; return }
          const prev = store[key]
          store[key] = { name: name, value: value, path: cookiePath, domain: domain, hostOnly: !dm, secure: secure, expiresAt: expiresAt }
          if (!prev || prev.value !== value) {
            if (changed.indexOf(name) < 0) changed.push(name)
          }
        })
      })
      return changed
    },
    header: function (reqUrl) {
      return matchedEntries(reqUrl).map(function (e) { return e.name + '=' + e.value }).join('; ')
    },
    has: function (name) {
      return allEntries().some(function (e) { return e.name === name && String(e.value) !== '' })
    },
    names: function () {
      const seen = []
      allEntries().forEach(function (e) {
        if (seen.indexOf(e.name) < 0) seen.push(e.name)
      })
      return seen
    },
    namesFor: function (reqUrl) {
      const seen = []
      matchedEntries(reqUrl).forEach(function (e) {
        if (seen.indexOf(e.name) < 0) seen.push(e.name)
      })
      return seen
    },
    metaFor: function (reqUrl) {
      return matchedEntries(reqUrl).map(function (e) {
        return { name: e.name, len: String(e.value == null ? '' : e.value).length, path: e.path }
      })
    },
    toObject: function () {
      const o = {}
      allEntries().forEach(function (e) { o[e.name] = e.value })
      return o
    },
    toEntries: function () {
      return allEntries().map(function (e) {
        return Object.assign({}, e)
      })
    },
  }
}

module.exports = { splitSetCookieLine, createJar }
