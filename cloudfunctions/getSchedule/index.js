/**
 * cloudfunctions/getSchedule/index.js —— 服务端 CAS 登录教务 + 抓取四类数据
 *
 * 为什么要放云函数：教务 CAS 登录页对来源有校验——服务端 GET（不带 Referer）返回 200 正常表单，
 * 而小程序 wx.request 会带上 servicewechat.com 的 Referer，被网关 404 拦截；数据端点同样要求
 * Referer 为 https://wfw.gdou.edu.cn/，否则 403。所以登录与抓取都必须在服务端完成。
 *
 * 链路（实证见 HANDOVER.md / utils/cas.js / utils/jwdata.js）：
 *   1) GET  https://wfw.gdou.edu.cn/authserver/login?type=userNameLogin
 *          解析 pwdEncryptSalt（只有 id 没有 name，16 位随机）、execution（e1s1）、lt（空）
 *   2) 密码加密：AES-CBC-PKCS7，明文 = 64 位随机前缀 + 密码，key = pwdEncryptSalt，
 *          iv = 16 位随机串，输出 base64；随机串字符集与前端 aes.js 完全一致
 *   3) POST https://wfw.gdou.edu.cn/authserver/login
 *          手动跟 302 链（maxRedirects:0 逐跳），每跳收集 set-cookie 入罐
 *   4) 判定登录成功：落地页不再是登录表单 + cookie 罐里有 WFWSESSID
 *   5) 带 cookie + Referer https://wfw.gdou.edu.cn/ POST 三个数据端点（成绩/考试/选课记录）
 *   6) 原始 JSON → build.js（与 miniprogram/utils/build.js 同源副本）构建
 *          schedule / grades / gxk / exams，形状与前端消费完全一致
 *
 * 入参：{ action: 'sync', username, password }
 * 出参：成功 { code: 0, msg: 'success', data: { schedule, grades, gxk, exams,
 *            degraded: { grades: boolean, exams: boolean } } }
 *       degraded.grades / degraded.exams = true 表示该端点抓取失败、对应字段已降级为 null
 *       （不是空结构——空结构是 truthy，前端会误当「有数据」）。
 *       课表源（选课记录）失败仍按整体失败处理（code:-1），不进 degraded。
 *       失败 { code: -1, msg: '具体错误' }
 *
 * 隐私红线：密码只在本次调用内存里出现，绝不写日志、绝不回显、绝不写返回值；
 *          原始 JSON 含 xh/xm 等字段，只在内存里传给 build.js，构建输出走白名单，不入库不落盘。
 */
'use strict'

const crypto = require('crypto')
const http = require('http')
const https = require('https')
const axios = require('axios')
const build = require('./build.js')

// ────────────────────────────── Keep-Alive 连接复用 ──────────────────────────────
// Node 16 默认 https.globalAgent 的 keepAlive=false，每次请求都重新做 TCP+TLS 握手。
// 仅在单次 exports.main 调用生命周期内复用连接，调用结束释放空闲 socket，
// 既消除同次调用内十几跳的握手开销，也避免云函数冻结解冻后的陈旧 socket 触发 ECONNRESET。
let _activeMainCount = 0
let _httpAgent = null
let _httpsAgent = null

function getKeepAliveAgents() {
  if (_activeMainCount <= 0) return null
  if (!_httpAgent) {
    _httpAgent = new http.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 8, maxFreeSockets: 4 })
  }
  if (!_httpsAgent) {
    _httpsAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 8, maxFreeSockets: 4 })
  }
  return { httpAgent: _httpAgent, httpsAgent: _httpsAgent }
}

function withKeepAlive(cfg) {
  require('./http_policy').configure(cfg, TIMEOUT)
  const agents = getKeepAliveAgents()
  if (agents) {
    cfg.httpAgent = agents.httpAgent
    cfg.httpsAgent = agents.httpsAgent
  }
  return cfg
}

function releaseKeepAliveAgents() {
  if (_activeMainCount > 0) return
  if (_httpAgent) {
    try { _httpAgent.destroy() } catch (e) { /* ignore */ }
    _httpAgent = null
  }
  if (_httpsAgent) {
    try { _httpsAgent.destroy() } catch (e) { /* ignore */ }
    _httpsAgent = null
  }
}

// 云端默认用内置解析器，避免 Node 16 加载不兼容的可选依赖。
// 仅在明确启用时尝试 cheerio，离线套件会对照验证两条解析路径。
let cheerio = null
try {
  if (process.env.KB_USE_CHEERIO === '1') cheerio = require('cheerio')
} catch (e) {
  console.warn('[getSchedule] cheerio 不可用，降级为正则解析')
}

// 云函数运行时若还是老 Node（<10），全局 URL 不存在，退回 require('url').URL
const URL_CTOR = (typeof URL !== 'undefined') ? URL : require('url').URL

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
const HTML_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
const JSON_ACCEPT = 'application/json, text/javascript, */*; q=0.01'

const WFW = 'https://wfw.gdou.edu.cn'
const CAS_BASE = WFW + '/authserver'
const CAS_LOGIN_PAGE = CAS_BASE + '/login?type=userNameLogin'
const CAS_LOGIN_POST = CAS_BASE + '/login'
// 数据端点必须带这个 Referer（实测：带外站/servicewechat Referer 返回 403）
const WFW_REFERER = WFW + '/'
const JW_BASE = WFW + '/https://jw.gdou.edu.cn'
// 教务 jw 首页（经 wfw 代理）。CAS 流程从不访问它，但网关会在这一次 GET 下发数据端点必需的
// 路由 cookie（urlss / urlss_jw / route / JSESSIONID）。缺这一跳，数据端点会返回 901。
const JW_HOME = JW_BASE + '/'
const JW_DL_FORWARD = JW_BASE + '/xtgl/dl_loginForward.html?language='
const CAS_SERVICE_JW = CAS_LOGIN_POST + '?service=' + encodeURIComponent(JW_HOME)

const ENDPOINTS = {
  // 成绩（约 70 条 / 4 学期）
  grades: JW_BASE + '/cjcx/cjcx_cxXsgrcj.html?doType=query&gnmkdm=N305005',
  // 考试（约 29 条）
  exams: JW_BASE + '/kwgl/kscx_cxXsksxxIndex.html?doType=query&gnmkdm=N358105',
  // 选课记录（课表源，约 106 条全学期，按学期过滤在 build.js 里做）
  electives: JW_BASE + '/xkcx/xkmdcx_cxXkmdcxIndex.html?doType=query&gnmkdm=N255010',
  // 学期起止（N2154）：取真实学期起始日 / 总周数，失败则回落内置 SEMESTER 常量
  termInfo: JW_BASE + '/kbcx/xskbcxZccx_cxZcByXnxq.html?gnmkdm=N2154',
  // 成绩明细（平时/期末/占比 HTML 表格）
  gradeDetail: JW_BASE + '/cjcx/cjcx_cxCjxqGjh.html?gnmkdm=N305005',
  // 空闲教室元数据页（N2155，对齐浏览器实抓地址）
  roomIndex: JW_BASE + '/cdjy/cdjy_cxCdjyIndex.html?gnmkdm=N2155&layout=default',
  // 空闲教室查询端点（N2155）
  emptyRooms: JW_BASE + '/cdjy/cdjy_cxKxcdlb.html?doType=query&gnmkdm=N2155',
  // 学业学分及退课情况查询页（N255076）
  creditProgress: JW_BASE + '/xkcx/xkmdcx_cxXkxfhtqkIndex.html?gnmkdm=N255076&layout=default&hasHeader=true',
  creditProgressQuery: JW_BASE + '/xkcx/xkmdcx_cxXkxfhtqkIndex.html?doType=query&gnmkdm=N255076',
  // 学业情况查询主页与教学执行计划学分树（N105515，兜底方案要求学分）
  academicIndex: JW_BASE + '/xsxy/xsxyqk_cxXsxyqkIndex.html?gnmkdm=N105515&layout=default',
  academicIndexQuery: JW_BASE + '/xsxy/xsxyqk_cxXsxyqkIndex.html?doType=query&gnmkdm=N105515',
  academicPlanJson: JW_BASE + '/xsxy/xsxyqk_cxJxzxjhxfyq.html?gnmkdm=N105515',
}

// 成绩/考试的公共请求体（xnm/xqm 留空 = 拉全量，当前学期过滤交给 build.js）
const QUERY_BODY = 'xnm=&xqm=&queryModel.showCount=1000&queryModel.currentPage=1'
// 选课记录需要额外 kzlx=ck（查详情）
const ELECTIVES_BODY = 'xnm=&xqm=&kzlx=ck' + '&queryModel.showCount=1000&queryModel.currentPage=1'

// 教务 xqm 数字编码（实测）：3=第1学期 / 12=第2学期 / 16=第3学期
const XQM_CODE = { 1: '3', 2: '12', 3: '16' }

/** N2154 请求体：从 build.CURRENT_TERM 推导 xnm=四位起始年&xqm=3|12|16
 *  （xnmc '2026-2027' → xnm 2026；xqmc '1'→3 / '2'→12 / '3'→16） */
// 复用云实例时也要按当次学期生成查询条件。
function currentTermBody() {
  return 'xnm=' + build.SEMESTER.year + '&xqm=' + XQM_CODE[build.SEMESTER.term]
}
function currentQueryBody(electives) {
  return currentTermBody() + (electives ? '&kzlx=ck' : '') + '&queryModel.showCount=1000&queryModel.currentPage=1'
}

const TIMEOUT = 10000 // 单请求 10s（登录链路之外的落地 GET、数据端点等常规一跳）
const MFA_TIMEOUT = 20000 // 发码 / 提交 / 可信设备登记：实测发码接口偶发超过 10s，给到 20s
const LOGIN_TIMEOUT = 20000 // 登录链路两跳（GET 登录页 / POST 登录）：腾讯云出口到教务 CAS 偶发 >10s（实测 11.2s），给到 20s
const JW_HOME_FIRST_TIMEOUT = 18000 // 教务首页首试 18s（覆盖腾讯云出口到正方首页偶发 >12s 慢响应，一跳拿下）
const JW_HOME_TIMEOUT = 10000 // 教务首页重试单次超时 10s（避免连吃 3×12s 逼近总预算）
const JW_HOME_MAX_RETRIES = 2 // 教务首页最多重试 2 次（首试 + 2 次重试）
const MFA_FORM_MAX_RETRIES = 2 // 认证表单 POST（发码/提交）遇 5xx/网关繁忙/瞬断最多重试 2 次（首试 + 2 次重试）
const JW_RETRY_DELAY_MS = Math.max(0, parseInt(process.env.KB_JW_RETRY_DELAY_MS || '1500', 10) || 0)
const MAX_REDIRECTS = 15
// 总时长护栏：平台会硬杀（config.json timeout=60），所以自己先在 50s 处抛可读错误，
// 让用户看到「同步超时，请稍后重试」而不是 -504002。
// 50s 推导（登录链路两跳已放宽到 LOGIN_TIMEOUT 20s，覆盖腾讯云出口到教务 CAS 偶发 >10s，实测 11.2s）：
//   prelogin 串行最坏 = GET 登录页(LOGIN_TIMEOUT 20s) + POST 登录(LOGIN_TIMEOUT 20s) + POST 发码(MFA_TIMEOUT 20s) = 60s；
//   mfaLogin 串行最坏 = 提交(MFA_TIMEOUT 20s) + 可信设备登记(MFA_TIMEOUT 20s) + 落地 GET(TIMEOUT 10s)
//                    + 三端点（选课 10s；成绩/考试并行各 10s，取 10s） = 50s。
// 两者都可能逼近平台 60s 硬杀，故取 50s，距 60s 留 10s 给冷启动与响应回传；
// 并已在 sendMfaCode / submitMfaCode 调用前各加一次 budget.check()，预算不足时在发码/提交前就抛可读错误，
// 避免发了一半才被平台硬杀。登录链路的 GET/POST 无法与依赖它的后续步骤并行（POST 要等 GET 的 salt，
// 发码要等 POST 后的 reAuth 页），只能靠预算校验兜底。
const TOTAL_TIMEOUT = 50000

/** 总时长护栏：从调用开始计时，超过 TOTAL_TIMEOUT 即抛可读错误（消息里绝不带密码）；附脱敏分段耗时打点 */
function createBudget(totalMs) {
  const startedAt = Date.now()
  const timings = []
  return {
    startedAt: startedAt,
    elapsed: function () { return Date.now() - startedAt },
    remaining: function () { return Math.max(0, totalMs - (Date.now() - startedAt)) },
    check: function () {
      if (Date.now() - startedAt > totalMs) {
        throw new Error('同步超时，请稍后重试')
      }
    },
    record: function (step, ms) {
      if (!step) return
      timings.push(String(step) + '=' + Math.max(0, Math.round(ms)) + 'ms')
    },
    timingText: function () {
      return timings.join(' ')
    },
  }
}

/** 记录单步耗时（仅记录步骤名与毫秒数，绝不带敏感信息） */
async function timedStep(budget, name, fn) {
  const t0 = Date.now()
  try {
    return await fn()
  } finally {
    if (budget && typeof budget.record === 'function') {
      budget.record(name, Date.now() - t0)
    }
  }
}

function logTiming(action, budget) {
  if (!budget || typeof budget.timingText !== 'function') return
  const parts = budget.timingText()
  console.log('[getSchedule][timing] action=' + action + ' total=' + budget.elapsed() + 'ms' + (parts ? ' ' + parts : ''))
}

// 与 miniprogram/utils/aes.js 的 AES_CHARS 完全一致（去掉了 0/o/1/i/l 等易混字符）
const AES_CHARS = 'ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678'

// ────────────────────────────── AES 密码加密 ──────────────────────────────

/** 生成指定长度的随机串（字符集同前端 aes.js；用 crypto.randomBytes 而非 Math.random） */
function randomString(length) {
  const len = length || 16
  const bytes = crypto.randomBytes(len)
  let out = ''
  for (let i = 0; i < len; i++) out += AES_CHARS[bytes[i] % AES_CHARS.length]
  return out
}

/**
 * AES-CBC-PKCS7 加密 → base64。
 * 与 CryptoJS（miniprogram/utils/aes.js 的 getAesString）逐字节等价：
 *   key = Utf8(keyStr) 的字节数决定算法（16→AES-128 / 24→AES-192 / 32→AES-256），iv 必须 16 字节。
 */
function aesEncrypt(plainText, keyStr, ivStr) {
  const key = Buffer.from(String(keyStr), 'utf8')
  const iv = Buffer.from(String(ivStr), 'utf8')
  if (!key.length) throw new Error('密码加密盐为空，无法加密密码')
  if (iv.length !== 16) throw new Error('AES IV 长度异常(' + iv.length + ')，无法加密密码')
  let alg
  if (key.length === 16) alg = 'aes-128-cbc'
  else if (key.length === 24) alg = 'aes-192-cbc'
  else if (key.length === 32) alg = 'aes-256-cbc'
  else throw new Error('密码加密盐长度异常(' + key.length + ')，无法加密密码')
  const cipher = crypto.createCipheriv(alg, key, iv)
  cipher.setAutoPadding(true) // PKCS7
  return Buffer.concat([cipher.update(Buffer.from(String(plainText), 'utf8')), cipher.final()])
    .toString('base64')
}

/** 等价于前端 aes.encryptPassword：64 位随机前缀 + 密码，key=salt，iv=16 位随机 */
function encryptPassword(password, salt) {
  if (!salt) throw new Error('登录页缺少密码加密盐 pwdEncryptSalt，无法加密密码')
  return aesEncrypt(randomString(64) + String(password), salt, randomString(16))
}

// ────────────────────────────── 登录页解析 ──────────────────────────────

/**
 * 解析 CAS 登录页隐藏域。注意 pwdEncryptSalt 只有 id 没有 name（每次随机 16 位），
 * 所以先按 id 取，取不到再走正则兜底（属性顺序两种写法都兼容）。
 */
function parseLoginFields(html) {
  const src = String(html || '')
  const out = { salt: '', execution: '', lt: '' }
  if (cheerio) {
    try {
      const $ = cheerio.load(src)
      out.salt = String($('input#pwdEncryptSalt').attr('value')
        || $('input[name="pwdEncryptSalt"]').attr('value') || '').trim()
      out.execution = String($('input[name="execution"]').attr('value') || '').trim()
      out.lt = String($('input[name="lt"]').attr('value') || '').trim()
    } catch (e) { /* cheerio 解析失败时全部走下面的正则 */ }
  }
  if (!out.salt) {
    const m = /id=["']pwdEncryptSalt["'][^>]*value=["']([^"']*)["']/i.exec(src)
      || /value=["']([^"']*)["'][^>]*id=["']pwdEncryptSalt["']/i.exec(src)
    if (m) out.salt = m[1]
  }
  if (!out.execution) {
    const m = /name=["']execution["'][^>]*value=["']([^"']*)["']/i.exec(src)
      || /value=["']([^"']*)["'][^>]*name=["']execution["']/i.exec(src)
    if (m) out.execution = m[1]
  }
  if (!out.lt) {
    const m = /name=["']lt["'][^>]*value=["']([^"']*)["']/i.exec(src)
      || /value=["']([^"']*)["'][^>]*name=["']lt["']/i.exec(src)
    if (m) out.lt = m[1]
  }
  return out
}

/**
 * 从失败页里抠出 CAS 的错误提示。
 * 真报错容器是 <div id="formErrorTip"><span id="showErrorTip">…；页面上常驻的
 * 「验证码登录」链接（#phoneLoginSpan > #dynamicLogin_a）不是报错，绝不能用整页文本或宽泛选择器，
 * 否则任何登录失败都会被误报成「验证码登录」。
 */
function extractLoginError(html) {
  const src = String(html || '')
  if (!src) return ''
  let text = ''
  if (cheerio) {
    try {
      const $ = cheerio.load(src)
      const tips = ['#showErrorTip', '#showWarnTip', '#formErrorTip', '#msg', '.auth_error']
      for (let i = 0; i < tips.length; i++) {
        const t = String($(tips[i]).first().text() || '').replace(/\s+/g, ' ').trim()
        if (t) { text = t; break }
      }
    } catch (e) { /* 走正则 */ }
  }
  text = String(text || '').replace(/\s+/g, ' ').trim()
  if (text) return text
  const m = /(用户名或者密码有误|用户名或密码错误|账号或密码错误|密码错误|密码已过期|密码错误次数过多|账号已被锁定|账号不存在)/.exec(src)
  return m ? m[1] : ''
}

/** 判定是不是「还在登录表单页」（有 salt 且有 password 输入框） */
function looksLikeLoginForm(html) {
  const src = String(html || '')
  return /pwdEncryptSalt/.test(src) && /name=["']?password/i.test(src)
}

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

// ────────────────────────────── HTTP 基础 ──────────────────────────────

function resolveUrl(base, location) {
  const loc = String(location || '')
  if (/^https?:\/\//i.test(loc)) return loc
  try {
    return new URL_CTOR(loc, base).toString()
  } catch (e) {
    return base
  }
}

function hostOf(url) {
  try { return new URL_CTOR(url).host } catch (e) { return url }
}

/**
 * 逐跳跟重定向：每跳收集 set-cookie 入罐，3xx 之后换 GET 并丢掉表单头。
 * 返回最终一跳 { status, headers, data, url }。
 */
/** 诊断 URL 脱敏：剔除 ticket/ST/TGT 参数并截断至 160 字符 */
function sanitizeDiagUrl(u) {
  if (!u) return ''
  return String(u).split(/[?#]/)[0].slice(0, 160)
}

/** 从 Set-Cookie 提取脱敏元信息（仅 name、值长度、Path，绝不记录值） */
function parseSetCookieMeta(sc) {
  if (!sc) return []
  const out = []
  const lines = Array.isArray(sc) ? sc : [sc]
  lines.forEach(function (v) {
    splitSetCookieLine(v).forEach(function (entry) {
      const parts = String(entry).split(';')
      const pair = (parts[0] || '').trim()
      const eq = pair.indexOf('=')
      if (eq <= 0) return
      const name = pair.slice(0, eq).trim()
      if (!name) return
      const val = pair.slice(eq + 1).trim()
      let cookiePath = ''
      for (let i = 1; i < parts.length; i++) {
        const attr = parts[i].trim()
        if (/^path\s*=/i.test(attr)) {
          cookiePath = attr.slice(attr.indexOf('=') + 1).trim()
          break
        }
      }
      out.push({ name: name, len: val.length, path: cookiePath })
    })
  })
  return out
}

async function followRedirects(startUrl, options) {
  const jar = options.jar
  let url = startUrl
  let method = options.method || 'GET'
  let data = options.data
  let headers = Object.assign({}, options.headers || {})
  // 每一跳收到的 set-cookie 概要（仅 name 与 value 长度，绝不带值），供登录失败诊断
  const cookieTrail = []
  // 每一跳的完整脱敏轨迹（无论是否有 set-cookie）
  const hopTrail = []

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const reqHeaders = Object.assign({}, headers)
    const cookie = jar.header(url)
    if (cookie) reqHeaders.Cookie = cookie
    let res
    try {
      res = await axios.request(withKeepAlive({
        url: url,
        method: method,
        data: data,
        headers: reqHeaders,
        timeout: (options.timeoutMs == null) ? TIMEOUT : options.timeoutMs,
        maxRedirects: 0, // 手动跟：需要逐跳收 set-cookie
        validateStatus: function () { return true }, // 3xx/4xx 自己判，不让 axios 抛
        responseType: 'text',
        transformResponse: [function (d) { return d }], // 保留原始文本，登录/失效页要按 HTML 判定
      }))
    } catch (e) {
      const isTimeout = !!(e && (e.code === 'ECONNABORTED' || /timeout/i.test(String((e && e.message) || ''))))
      throw new Error('请求 ' + hostOf(url) + ' 失败：'
        + (isTimeout ? '教务响应超时（网络较慢），请稍后重试' : (((e && e.message) || '网络异常'))))
    }
    if (options.budget) options.budget.check()
    const setCookies = res.headers && res.headers['set-cookie']
    const appliedNames = jar.update(setCookies, url)
    hopTrail.push({
      hop: hop,
      status: res.status,
      url: sanitizeDiagUrl(url),
      location: sanitizeDiagUrl((res.headers && res.headers.location) || ''),
      setCookies: setCookies ? parseSetCookieMeta(setCookies) : [],
    })
    if (setCookies) {
      const snap = jar.toObject()
      cookieTrail.push({
        hop: hop,
        status: res.status,
        location: sanitizeDiagUrl((res.headers && res.headers.location) || ''),
        setCookies: appliedNames.map(function (name) {
          return { name: name, len: String(snap[name] == null ? '' : snap[name]).length }
        }),
      })
    }
    if (res.status >= 300 && res.status < 400 && res.headers && res.headers.location) {
      url = resolveUrl(url, res.headers.location)
      method = 'GET'
      data = undefined
      headers = {
        'User-Agent': UA,
        'Accept': HTML_ACCEPT,
        'Accept-Language': 'zh-CN,zh;q=0.9',
      }
      continue
    }
    return { status: res.status, headers: res.headers || {}, data: res.data, url: url, cookieTrail: cookieTrail, hopTrail: hopTrail }
  }
  throw new Error('登录重定向次数过多（>' + MAX_REDIRECTS + '），已中止')
}

/** GET 一个 HTML 页面（自带 jar）。可选 timeoutMs 透传给 followRedirects，默认 TIMEOUT */
function getPage(url, jar, extraHeaders, budget, timeoutMs) {
  const headers = Object.assign({
    'User-Agent': UA,
    'Accept': HTML_ACCEPT,
    'Accept-Language': 'zh-CN,zh;q=0.9',
  }, extraHeaders || {})
  return followRedirects(url, { jar: jar, method: 'GET', headers: headers, budget: budget, timeoutMs: timeoutMs })
}

/** 判定是否命中 WebVPN 网关短暂繁忙/无法访问目标服务器页 */
function isGatewayBusyPage(res) {
  return !res || res.status >= 500 || /无法访问目标服务器|短暂繁忙|系统繁忙/.test(String(res.data || ''))
}

/** 构造网关 5xx/繁忙日志诊断串（仅脱敏 URL、跳数轨迹与状态码，绝不记录请求体/Cookie 值/身份信息） */
function formatGatewayDiag(res, extra) {
  const rawUrl = (extra && extra.url) || (res && res.url) || ''
  const out = {
    status: res ? res.status : 0,
    url: sanitizeDiagUrl(rawUrl),
  }
  if (extra && extra.attempt != null) out.attempt = extra.attempt
  if (extra && extra.action) out.action = extra.action
  if (res && res.status < 500 && isGatewayBusyPage(res)) out.busyPage = true
  if (res && Array.isArray(res.hopTrail) && res.hopTrail.length > 0) {
    out.hops = res.hopTrail.map(function (h) {
      return { hop: h.hop, status: h.status, url: h.url, location: h.location }
    })
  }
  return JSON.stringify(out)
}

/**
 * 进入教务首页（经 wfw 代理，带 Referer: WFW_REFERER）以领取 urlss/urlss_jw 等路由 cookie；
 * 单次超时 JW_HOME_TIMEOUT(12s)，若失败或命中网关短暂繁忙页且预算充足（<36s），最多重试 JW_HOME_MAX_RETRIES(2) 次。
 */
async function enterJwHome(jar, budget) {
  let res = null
  let firstHops = null
  let retried = false
  let retryCount = 0
  let timedOut = false
  for (let attempt = 0; attempt <= JW_HOME_MAX_RETRIES; attempt++) {
    if (attempt > 0) {
      if (budget && budget.remaining() < 12000) break
      retried = true
      retryCount = attempt
      if (JW_RETRY_DELAY_MS > 0) {
        await new Promise(function (r) { setTimeout(r, JW_RETRY_DELAY_MS) })
      }
      if (budget) budget.check()
    }
    const baseTimeout = attempt === 0 ? JW_HOME_FIRST_TIMEOUT : JW_HOME_TIMEOUT
    const reqTimeout = budget
      ? Math.min(baseTimeout, Math.max(3000, budget.remaining() - 4000))
      : baseTimeout
    try {
      res = await getPage(JW_HOME, jar, { Referer: WFW_REFERER }, budget, reqTimeout)
    } catch (e) {
      res = null
      const msg = String((e && e.message) || '')
      if (/超时|timeout|ECONNABORTED/i.test(msg)) timedOut = true
      console.warn('[getSchedule] 教务首页落地 GET 失败(第' + (attempt + 1) + '次)：' + msg)
    }
    if (attempt === 0) firstHops = res ? res.hopTrail : []
    if (res && !isGatewayBusyPage(res)) {
      timedOut = false
      break
    }
  }
  return { landing: res, retried: retried, retryCount: retryCount, firstHops: firstHops, timedOut: timedOut }
}

/**
 * 数据端点 POST（form-urlencoded）。失败语义：
 *   403 → 登录态/Referer 被拒；落到 CAS 登录页 → 登录态失效。
 */
async function postJwJson(url, body, jar, budget) {
  let res
  try {
    res = await axios.request(withKeepAlive({
      url: url,
      method: 'POST',
      data: body,
      timeout: TIMEOUT,
      maxRedirects: 0,
      validateStatus: function () { return true },
      responseType: 'text',
      transformResponse: [function (d) { return d }],
      headers: {
        'User-Agent': UA,
        // 实测：content-type 带 charset，且必须有 x-requested-with
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        'Accept': JSON_ACCEPT,
        'Accept-Language': 'zh-CN,zh;q=0.9',
        // 关键：必须是 wfw 首页，外站/微信 Referer 一律 403
        'Referer': WFW_REFERER,
        'Cookie': jar.header(url),
      },
    }))
  } catch (e) {
    throw new Error('教务接口请求失败：' + ((e && e.message) || '网络异常'))
  }
  if (budget) budget.check()

  if (jar) jar.update(res.headers && res.headers['set-cookie'], url)
  if (res.status === 403) throw new Error('教务接口拒绝访问(403)，登录态可能已失效，请重新登录')
  if (res.status >= 300 && res.status < 400) {
    throw new Error('教务接口被重定向(HTTP ' + res.status + ')，登录态可能已失效，请重新登录')
  }
  if (res.status !== 200) throw new Error('教务接口返回 HTTP ' + res.status)
  const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data || {})
  if (looksLikeLoginForm(text)) throw new Error('登录态已失效，请重新登录')
  const payload = parseJsonBody(text)
  if (!payload) throw new Error('教务接口返回内容不是 JSON（可能被网关拦截）')
  return payload
}

/**
 * 解析正方教务成绩明细 HTML（cjcx_cxCjxqGjh.html）。
 * 典型三列表格：成绩分项 | 成绩分项比例 | 成绩（如 【平时】| 50% | 85）。
 * 仅提取白名单字符串字段 { name, ratio, score }，绝不携带隐私。
 */
function parseGradeDetailHtml(html) {
  const src = String(html || '')
  if (!src) return []
  const out = []
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi
  let trM
  while ((trM = trRe.exec(src)) !== null) {
    const rowHtml = trM[1]
    if (/<th\b/i.test(rowHtml)) continue
    const cells = []
    const tdRe = /<td\b[^>]*>([\s\S]*?)<\/td>/gi
    let tdM
    while ((tdM = tdRe.exec(rowHtml)) !== null) {
      const text = tdM[1]
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/\s+/g, ' ')
        .trim()
      cells.push(text)
    }
    if (cells.length < 2) continue
    const rawName = cells[0].replace(/^【+|】+$/g, '').trim()
    if (!rawName || rawName === '成绩分项') continue
    let ratio = ''
    let score = ''
    if (cells.length >= 3) {
      ratio = cells[1]
      score = cells[2]
    } else {
      score = cells[1]
    }
    if (!score && !ratio) continue
    out.push({ name: rawName, ratio: ratio, score: score })
  }
  return out
}

const TERM_XQM_MAP = { '1': '3', '2': '12', '3': '16' }

/**
 * 并发抓取每门课的成绩分项明细（平时/期末/占比），仅在内存挂到 it.cjfx 传给 buildAll。
 * 容错原则：绝不导致整体或成绩降级失败；超 36s 预算即停止发新请求，留足余量。
 * optFilter: 可选 { currentOnly: true }，仅抓取当前学期课程明细以提速。
 * 隐私原则：xh_id 仅在内存拼 POST 表单，绝不打日志、绝不落盘、绝不返回前端。
 */
async function fetchGradeDetails(rawGrades, jar, budget, optFilter) {
  if (!Array.isArray(rawGrades) || rawGrades.length === 0) return
  const curYear = String((build.CURRENT_TERM && build.CURRENT_TERM.xnmc) || '').trim()
  const curTerm = String((build.CURRENT_TERM && build.CURRENT_TERM.xqmc) || '').trim()
  const tasks = rawGrades.filter(function (it) {
    if (!it || !it.jxb_id) return false
    if (optFilter && optFilter.currentOnly) {
      const yr = String(it.xnmmc != null ? it.xnmmc : (it.xnmc != null ? it.xnmc : '')).trim()
      const tm = String(it.xqmmc != null ? it.xqmmc : (it.xqmc != null ? it.xqmc : '')).trim()
      if (!curYear || yr.indexOf(curYear) !== 0) return false
      if (tm !== curTerm && tm.indexOf('第' + curTerm + '学期') < 0) return false
    }
    return true
  })
  if (tasks.length === 0) return
  tasks.sort(function (a, b) {
    const ya = parseInt(a.xnm || String(a.xnmmc || '').slice(0, 4), 10) || 0
    const yb = parseInt(b.xnm || String(b.xnmmc || '').slice(0, 4), 10) || 0
    if (yb !== ya) return yb - ya
    const ta = parseInt(a.xqmmc || '0', 10) || 0
    const tb = parseInt(b.xqmmc || '0', 10) || 0
    return tb - ta
  })
  let cursor = 0
  let expired = false
  const concurrency = Math.min(6, tasks.length)
  async function worker() {
    while (!expired && cursor < tasks.length) {
      if (budget && budget.elapsed() > 36000) break
      const it = tasks[cursor++]
      const url = JW_BASE + '/cjcx/cjcx_cxCjxqGjh.html?time=' + Date.now() + '&gnmkdm=N305005'
      const xnm = String(it.xnm || String(it.xnmmc || '').split('-')[0].slice(0, 4) || '')
      const xqm = String(it.xqm || TERM_XQM_MAP[String(it.xqmmc || '').trim()] || '')
      const body = [
        'xh_id=' + encodeURIComponent(String(it.xh_id || '')),
        'jxb_id=' + encodeURIComponent(String(it.jxb_id || '')),
        'xnm=' + encodeURIComponent(xnm),
        'xqm=' + encodeURIComponent(xqm),
        'kcmc=' + encodeURIComponent(String(it.kcmc || '')),
      ].join('&')
      try {
        const res = await axios.request(withKeepAlive({
          url: url,
          method: 'POST',
          data: body,
          timeout: 6000,
          maxRedirects: 0,
          validateStatus: function () { return true },
          responseType: 'text',
          transformResponse: [function (d) { return d }],
          headers: {
            'User-Agent': UA,
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest',
            'Accept': HTML_ACCEPT,
            'Accept-Language': 'zh-CN,zh;q=0.9',
            'Referer': WFW_REFERER,
            'Cookie': jar.header(url),
          },
        }))
        if (res && jar) jar.update(res.headers && res.headers['set-cookie'], url)
        if (res && (res.status === 403 || res.status === 901 || (res.status >= 300 && res.status < 400) || looksLikeLoginForm(String(res.data || '')))) { expired = true; break }
        if (res && res.status === 200) {
          const items = parseGradeDetailHtml(res.data)
          if (items.length > 0) it.cjfx = items
        }
      } catch (e) {
        /* 单门明细失败静默跳过，绝不影响整体成绩 */
      }
    }
  }
  const workers = []
  for (let i = 0; i < concurrency; i++) workers.push(worker())
  await Promise.all(workers)
}

/** 宽容 JSON 解析：去 BOM、剥前后杂字符（个别网关会包一层） */
function parseJsonBody(text) {
  const s = String(text || '').replace(/^\uFEFF/, '').trim()
  if (!s) return null
  try { return JSON.parse(s) } catch (e) { /* 继续兜底 */ }
  if (/<(?:!doctype|html|script|body|head)\b/i.test(s)) return null
  const i = s.indexOf('{')
  const j = s.lastIndexOf('}')
  if (i >= 0 && j > i) { try { return JSON.parse(s.slice(i, j + 1)) } catch (e) { /* 继续 */ } }
  const a = s.indexOf('[')
  const b = s.lastIndexOf(']')
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)) } catch (e) { /* 放弃 */ } }
  return null
}

/** 兼容裸数组 / {items:[...]} 两种响应壳 */
function itemsOf(payload) {
  if (Array.isArray(payload)) return payload
  if (payload && Array.isArray(payload.items)) return payload.items
  return []
}

/** 各种日期写法（2026/8/31、2026-8-31、2026.8.31、2026年8月31日、"1(2026-08-31至…)"）
 *  → 严格 YYYY-MM-DD；无法识别返回 null（与 miniprogram/utils/jwdata.js 的 normalizeStartDate 一致）。 */
function normalizeStartDate(value) {
  const m = String(value || '').match(/(\d{4})[-\/.年](\d{1,2})[-\/.月](\d{1,2})/)
  if (!m) return null
  // 月/日越界校验：否则 "2026-13-45" 能通过后面的格式校验，下游 new Date() 得到 Invalid Date
  const month = parseInt(m[2], 10)
  const day = parseInt(m[3], 10)
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const p = function (n) { return (n.length < 2 ? '0' : '') + n }
  return m[1] + '-' + p(m[2]) + '-' + p(m[3])
}

/**
 * N2154 学期信息端点 → { startDate:'YYYY-MM-DD', totalWeeks:N }（真实值）。
 * 解析逻辑与 miniprogram/utils/jwdata.js 的 fetchTermInfo() 一致：取 zs/zsmc 为第 1 周的那周，
 * 日期字段依次尝试 zrq/zcrq/rq/ksrq，归一化为严格 YYYY-MM-DD。
 * 任何失败 / 解析不出 / 超出合理范围（startDate 年份 2000-2100，totalWeeks 1-30）都返回 null，
 * 绝不抛错、绝不阻断主同步流程（由 build.js 回落内置 SEMESTER 常量）。
 */
async function fetchTermInfo(jar, budget) {
  try {
    const payload = await postJwJson(ENDPOINTS.termInfo, currentTermBody(), jar, budget)
    const weeks = itemsOf(payload)
    if (!weeks.length) return null
    let first = null
    for (let i = 0; i < weeks.length; i++) {
      const w = weeks[i]
      if (w && (String(w.zs) === '1' || String(w.zsmc) === '1')) { first = w; break }
    }
    // 未匹配到 zs/zsmc=="1" 时退到首条（与 jwdata.js 一致）
    if (!first) first = weeks[0]
    const fields = ['zrq', 'zcrq', 'rq', 'ksrq']
    let startDate = null
    for (let j = 0; j < fields.length; j++) {
      const raw = (first && typeof first === 'object') ? first[fields[j]] : first
      startDate = normalizeStartDate(raw)
      if (startDate) break
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate || '')) return null
    const year = parseInt(startDate.slice(0, 4), 10)
    if (year < 2000 || year > 2100) return null
    const totalWeeks = parseInt(String(weeks.length), 10)
    if (totalWeeks < 1 || totalWeeks > 30) return null
    return { startDate: startDate, totalWeeks: totalWeeks }
  } catch (e) {
    console.warn('[getSchedule] N2154 学期信息获取失败，回落内置常量：' + ((e && e.message) || ''))
    return null
  }
}

// ────────────────────────────── 二次认证（MFA） ──────────────────────────────

// reAuthType → 教务发码接口的 authCodeTypeName 映射（实证：教务 reAuth.js）
const AUTH_CODE_TYPE_MAP = {
  3: 'reAuthDynamicCodeType',
  4: 'reAuthWChatDynamicCodeType',
  5: 'reAuthCpdailyDynamicCodeType',
  11: 'reAuthEmailDynamicCodeType',
  12: 'reAuthDingTalkDynamicCodeType',
  13: 'reAuthWeLinkDynamicCodeType',
  15: 'reAuthWeChatServiceDynamicCodeType',
}

// reAuthType → 人类可读名称（仅用于错误提示）
const REAUTH_TYPE_NAMES = {
  2: '密码再认证',
  3: '短信动态码',
  4: '企业微信动态码',
  5: '今日校园',
  6: '人脸认证',
  8: '微信扫码',
  9: 'QQ 扫码',
  10: '安全令牌 OTP',
  11: '邮箱动态码',
  12: '钉钉动态码',
  13: 'WeLink 扫码',
  14: '钉钉企微 WeLink 扫码',
  15: '微信服务号动态码',
  18: '人脸认证',
  20: '人脸认证',
}

// MFA 票据有效期（10 分钟）
const MFA_TICKET_TTL = 10 * 60 * 1000
const SESSION_TICKET_TTL = 7 * 24 * 60 * 60 * 1000 // 教务会话票据有效期 7 天（对齐 WFWSESSID；短会话过期时优先静默续期）

// ────────────────────────────── 二次认证（MFA）辅助 ──────────────────────────────

/**
 * 从 HTML 里截取从 startMarker 之后第一个 '{' 起、配平的一对花括号内容。
 * 用于宽松解析 var reAuthParams = { ... }。
 */
function extractBalancedObject(src, startMarker) {
  const i = src.indexOf(startMarker)
  if (i < 0) return ''
  const brace = src.indexOf('{', i)
  if (brace < 0) return ''
  let depth = 0
  let inStr = false
  let quote = ''
  for (let k = brace; k < src.length; k++) {
    const ch = src[k]
    if (inStr) {
      if (ch === quote && src[k - 1] !== '\\') inStr = false
      continue
    }
    if (ch === '"' || ch === "'") { inStr = true; quote = ch; continue }
    if (ch === '{') depth++
    else if (ch === '}') { depth--; if (depth === 0) return src.slice(brace, k + 1) }
  }
  return src.slice(brace)
}

/**
 * 识别并解析教务的二次认证（reAuth）页。
 * 判定条件：页面里出现 reAuthParams，且（能从 reAuthParams 对象解析出非空 reAuthType，
 * 或页面含「多因子认证／二次认证／非可信浏览器」任一文案，或含 id=reAuthSubmitBtn）。
 * 不再要求 reAuthSubmit.do / getDynamicCodeByReauth.do——真实页面内联 HTML 不含这两个字符串，
 * 它们在外部 reAuth.js 里。
 * 解析策略：先尝试把 var reAuthParams = {...} 当 JSON 宽松解析；失败则逐键正则兜底。
 * 返回 { reAuthType, isMultifactor, isSleepAccount, service, reAuthUserId, pwdEncryptSalt }，
 * 不是 reAuth 页时返回 null。
 */
function parseReAuthPage(html) {
  const src = String(html || '')
  if (!/reAuthParams/.test(src)) return null
  // 真实页面内联脚本里可能夹带 JS 块注释/表达式，JSON.parse 会因此失败；
  // 先剥掉块注释，供正则兜底在干净文本上逐键匹配（不破坏字符串里的 //）。
  const clean = src.replace(/\/\*[\s\S]*?\*\//g, '')
  const raw = extractBalancedObject(src, 'reAuthParams')
  let probeType = ''
  if (raw) {
    try {
      const probe = JSON.parse(raw)
      if (probe && typeof probe === 'object' && probe.reAuthType != null) probeType = String(probe.reAuthType)
    } catch (e) {
      const m = /["']?reAuthType["']?\s*[:=]\s*["']([^"']*)["']/.exec(clean)
      if (m) probeType = m[1]
    }
  }
  if (!probeType &&
    !/多因子认证|二次认证|非可信浏览器/.test(src) &&
    !/id=["']?reAuthSubmitBtn["']?/.test(src)) return null

  const page = {
    reAuthType: '',
    isMultifactor: '',
    isSleepAccount: '',
    service: null,
    reAuthUserId: '',
    pwdEncryptSalt: '',
  }
  let obj = null
  if (raw) {
    try { obj = JSON.parse(raw) } catch (e) { obj = null }
  }
  if (obj && typeof obj === 'object') {
    page.reAuthType = String(obj.reAuthType != null ? obj.reAuthType : '')
    page.isMultifactor = String(obj.isMultifactor != null ? obj.isMultifactor : '')
    page.isSleepAccount = String(obj.isSleepAccount != null ? obj.isSleepAccount : '')
    page.service = obj.service != null ? obj.service : null
    page.reAuthUserId = String(obj.reAuthUserId != null ? obj.reAuthUserId : '')
    page.pwdEncryptSalt = String(obj.pwdEncryptSalt != null ? obj.pwdEncryptSalt : '')
  }
  // 逐键正则兜底
  if (!page.reAuthType) {
    const m = /["']?reAuthType["']?\s*[:=]\s*["']([^"']*)["']/.exec(clean)
    if (m) page.reAuthType = m[1]
  }
  if (!page.isMultifactor) {
    const m = /["']?isMultifactor["']?\s*[:=]\s*["']([^"']*)["']/.exec(clean)
    if (m) page.isMultifactor = m[1]
  }
  if (!page.isSleepAccount) {
    const m = /["']?isSleepAccount["']?\s*[:=]\s*["']([^"']*)["']/.exec(clean)
    if (m) page.isSleepAccount = m[1]
  }
  if (page.service == null) {
    const m = /["']?service["']?\s*[:=]\s*(null|"[^"]*"|'[^']*')/.exec(clean)
    if (m) {
      page.service = (m[1] === 'null') ? null : m[1].replace(/^["']|["']$/g, '')
    }
  }
  if (!page.reAuthUserId) {
    const m = /["']?reAuthUserId["']?\s*[:=]\s*["']([^"']*)["']/.exec(clean)
    if (m) page.reAuthUserId = m[1]
  }
  if (!page.pwdEncryptSalt) {
    const m = /["']?pwdEncryptSalt["']?\s*[:=]\s*["']([^"']*)["']/.exec(clean)
    if (m) page.pwdEncryptSalt = m[1]
  }
  return page
}

/**
 * form-urlencoded POST（带 jar cookie、X-Requested-With、Accept json）。
 * validateStatus 全收，不因 4xx/5xx 抛错，交由调用方按 status 判定。
 * 遇到 HTTP 5xx / 网关繁忙页 / 瞬时网络异常时按 opts.maxRetries（默认 MFA_FORM_MAX_RETRIES）自动重试，
 * 避免如 502 Bad Gateway 瞬断直接失败；重试仍失败且为 5xx/繁忙页时不污染 jar。
 * 可选 timeoutMs 覆盖单请求超时（默认 TIMEOUT，发码/提交用 MFA_TIMEOUT）。
 * 返回 { status, headers, data(text) }。
 */
async function postForm(url, form, jar, budget, referer, timeoutMs, opts) {
  const maxRetries = (opts && opts.maxRetries != null) ? opts.maxRetries : MFA_FORM_MAX_RETRIES
  let lastRes = null
  let lastErr = null
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      if (budget && budget.elapsed() >= 30000) break
      if (JW_RETRY_DELAY_MS > 0) {
        await new Promise(function (r) { setTimeout(r, JW_RETRY_DELAY_MS) })
      }
      if (budget) budget.check()
    }
    let res
    try {
      res = await axios.request(withKeepAlive({
        url: url,
        method: 'POST',
        data: form,
        timeout: (timeoutMs == null) ? TIMEOUT : timeoutMs,
        maxRedirects: 0,
        validateStatus: function () { return true },
        responseType: 'text',
        transformResponse: [function (d) { return d }],
        headers: {
          'User-Agent': UA,
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
          'Accept': JSON_ACCEPT,
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'Referer': referer || CAS_LOGIN_PAGE,
          'Cookie': jar ? jar.header(url) : '',
        },
      }))
    } catch (e) {
      lastErr = e
      lastRes = null
      const errMsg = (e && e.message) || '网络异常'
      const isBudgetTimeout = /同步超时/.test(String(errMsg))
      if (!isBudgetTimeout && attempt < maxRetries && (!budget || budget.elapsed() < 30000)) {
        console.warn('[getSchedule] 认证表单请求网络异常（attempt=' + attempt + '）：' + errMsg)
        continue
      }
      throw new Error('教务认证接口请求失败：' + errMsg)
    }
    if (budget) budget.check()
    lastRes = res
    lastErr = null
    if (res.status >= 500 || isGatewayBusyPage(res)) {
      console.warn('[getSchedule] 认证表单请求命中网关异常 ' + formatGatewayDiag(res, { attempt: attempt, url: url }))
      if (attempt < maxRetries && (!budget || budget.elapsed() < 30000)) {
        continue
      }
      return {
        status: res.status,
        headers: res.headers || {},
        data: typeof res.data === 'string' ? res.data : JSON.stringify(res.data || ''),
      }
    }
    if (jar) jar.update(res.headers && res.headers['set-cookie'], url)
    return {
      status: res.status,
      headers: res.headers || {},
      data: typeof res.data === 'string' ? res.data : JSON.stringify(res.data || ''),
    }
  }
  if (lastRes) {
    return {
      status: lastRes.status,
      headers: lastRes.headers || {},
      data: typeof lastRes.data === 'string' ? lastRes.data : JSON.stringify(lastRes.data || ''),
    }
  }
  throw new Error('教务认证接口请求失败：' + ((lastErr && lastErr.message) || '网络异常'))
}

// 发码限流判定：教务对同一账号 120s 内重复发码返回 res=code_time_fail，
// 或（视网关版本）只给「重复发送/秒后再试/频繁」文案。两者都按限流处理。
const MFA_RATE_LIMIT_RE = /重复发送|秒后再试|频繁/

/** 限流重试等待秒数：优先从 returnMessage 的「请(\d+)秒」解析，其次 payload.codeTime，最后默认 120 */
function parseRetryAfterSec(payload) {
  const msg = String((payload && (payload.returnMessage || payload.msg)) || '')
  const m = /请(\d+)秒/.exec(msg)
  if (m) return parseInt(m[1], 10)
  const ct = Number(payload && payload.codeTime)
  if (ct > 0) return ct
  return 120
}

/** 是否为教务发码限流响应（res=code_time_fail 或文案命中限流特征） */
function isMfaRateLimited(payload) {
  if (!payload || typeof payload !== 'object') return false
  const r = String(payload.res || '')
  const msg = String(payload.returnMessage || payload.msg || '')
  return r === 'code_time_fail' || MFA_RATE_LIMIT_RE.test(msg)
}

/**
 * 请求教务发码接口。reAuthType → authCodeTypeName 映射见 AUTH_CODE_TYPE_MAP。
 * 成功：{ ok:true, hint }；失败：{ ok:false, msg }；
 * 限流：{ ok:false, rateLimited:true, retryAfterSec, msg }（调用方据此仍下发 MFA 票据）。
 */
async function sendMfaCode(jar, page, budget) {
  const type = String(page.reAuthType || '')
  const typeName = AUTH_CODE_TYPE_MAP[type]
  if (!typeName) {
    const label = REAUTH_TYPE_NAMES[type] || ('类型 ' + type)
    return {
      ok: false,
      msg: '教务要求「' + label + '」认证，小程序暂不支持；请在电脑浏览器登录教务一次并选择「信任此设备」，或在 个人中心/偏好设置 关闭二次认证',
    }
  }
  const form = 'userName=' + encodeURIComponent(page.reAuthUserId || '')
    + '&authCodeTypeName=' + encodeURIComponent(typeName)
  let res
  try {
    res = await postForm(CAS_BASE + '/dynamicCode/getDynamicCodeByReauth.do', form, jar, budget, CAS_LOGIN_PAGE, MFA_TIMEOUT)
  } catch (e) {
    return { ok: false, msg: (e && e.message) || '验证码发送失败，请重试' }
  }
  if (res.status !== 200) {
    return { ok: false, msg: '验证码发送失败（HTTP ' + res.status + '）' }
  }
  const payload = parseJsonBody(res.data)
  if (!payload || typeof payload !== 'object') {
    return { ok: false, msg: '验证码发送失败，教务未返回有效响应' }
  }
  const r = String(payload.res || '')
  if (['success', 'wechat_success', 'cpdaily_success', 'other_success'].indexOf(r) >= 0) {
    let hint = String(payload.returnMessage || '').trim()
    if (!hint) {
      if (type === '3' && payload.mobile) {
        const tail = String(payload.mobile).replace(/\D/g, '').slice(-4)
        hint = tail ? ('验证码已发送到手机尾号 ' + tail) : '验证码已发送到手机'
      } else if (type === '4') {
        hint = '验证码已发送到企业微信'
      } else {
        hint = '验证码已发送，请查收'
      }
    }
    return { ok: true, hint: hint }
  }
  if (isMfaRateLimited(payload)) {
    return {
      ok: false,
      rateLimited: true,
      retryAfterSec: parseRetryAfterSec(payload),
      msg: String(payload.returnMessage || payload.msg || '验证码发送过于频繁，请稍后重试'),
    }
  }
  return { ok: false, msg: String(payload.returnMessage || payload.msg || '验证码发送失败，请重试') }
}

/**
 * 提交教务二次认证验证码。
 * 成功后先 GET 教务 jw 首页（JW_HOME）让网关下发路由 cookie，再用选课记录端点做会话探针：
 *   探针 200 → { ok:true, jar, schedulePayload }（payload 透传给 fetchAndBuild 复用）
 *   探针 5xx → { ok:true, jar }（交由抓取阶段呈现真实错误）
 *   其它（901/302/403 等）→ { ok:false, jar, msg, diag }（会话未建立，不再硬走数据端点）
 * 提交阶段失败 → { ok:false, msg }。
 */
async function submitMfaCode(jar, page, code, trustDevice, budget, opts) {
  const form = [
    'service=' + encodeURIComponent(page.service == null ? '' : page.service),
    'reAuthType=' + encodeURIComponent(page.reAuthType || ''),
    'isMultifactor=' + encodeURIComponent(page.isMultifactor || ''),
    'password=',
    'dynamicCode=' + encodeURIComponent(code || ''),
    'uuid=',
    'answer1=',
    'otpCode=',
  ].join('&')
  let res
  try {
    res = await postForm(CAS_BASE + '/reAuthCheck/reAuthSubmit.do', form, jar, budget, CAS_LOGIN_PAGE, MFA_TIMEOUT)
  } catch (e) {
    return { ok: false, msg: (e && e.message) || '二次认证提交失败，请重试' }
  }
  if (res.status !== 200 || isGatewayBusyPage(res)) {
    if (isGatewayBusyPage(res)) {
      return { ok: false, msg: '二次认证提交失败（HTTP ' + res.status + '），统一认证网关短暂繁忙，请稍后重试' }
    }
    return { ok: false, msg: '二次认证提交失败（HTTP ' + res.status + '）' }
  }
  const payload = parseJsonBody(res.data)
  if (!payload || typeof payload !== 'object') {
    return { ok: false, msg: '二次认证提交失败，教务未返回有效响应' }
  }
  const data = (payload.data && typeof payload.data === 'object') ? payload.data : payload
  const c = String(data.code || '')
  if (c === 'reAuth_failed' || c === 'reAuth_unauthorized') {
    return { ok: false, msg: String(data.msg || '验证码错误') }
  }
  // 真实流程：isSleepAccount=0 时页面会先弹「是否信任此登录设备」，由单独的 doNotice(isTrust) 完成；
  // 失败只 warn，不判失败（以后续数据端点能否返回为准）。
  // 可信设备登记单独预算保护：若已超 35s，跳过它，保证 fetchAndBuild 至少还有 15s 预算。
  if (page.isSleepAccount === '0') {
    if (budget && budget.elapsed() > 35000) {
      console.warn('预算不足，跳过可信设备登记')
    } else {
      await noticeTrustDevice(jar, page, trustDevice, budget)
    }
  }
  // 成功：对齐浏览器 reAuth.js 流程，先补一跳 CAS 落地（拿 WIS_PER_ENC / REFERERCE_TOKEN），
  // 再进入教务 jw 首页（经 wfw 代理，JW_HOME），让网关下发 urlss/urlss_jw 等路由 cookie。
  // 落地 GET 失败不直接判失败，交给探针与后续判定。
  let casLanding = null
  try {
    casLanding = await timedStep(budget, 'casLanding', function () {
      return getPage(CAS_LOGIN_POST, jar, undefined, budget, LOGIN_TIMEOUT)
    })
  } catch (e) {
    console.warn('[getSchedule] 二次认证后 CAS 落地 GET 失败：' + ((e && e.message) || ''))
  }
  const verified = await timedStep(budget, 'verifyJw', function () {
    return verifyJwSession(jar, budget, opts, true, {
      casLandingStatus: casLanding ? casLanding.status : 0,
      casLandingUrl: sanitizeDiagUrl(casLanding ? casLanding.url : ''),
      casLandingTrail: casLanding ? casLanding.cookieTrail : [],
      casLandingHops: casLanding ? casLanding.hopTrail : [],
    })
  })
  if (verified.ok) {
    return { ok: true, jar: jar, schedulePayload: verified.schedulePayload }
  }
  return {
    ok: false,
    jar: jar,
    msg: verified.msg,
    diag: verified.diag,
  }
}

/**
 * 可信设备登记（教务 reAuth.js 的 doNotice(isTrust)）。
 * reAuthSubmit 成功后、isSleepAccount==='0' 时单独 POST 一次：reAuthType 固定 '19'，
 * skipTmpReAuth 由 trustDevice 决定。失败只 console.warn，不判整体失败。
 */
async function noticeTrustDevice(jar, page, trustDevice, budget) {
  const form = [
    'service=' + encodeURIComponent(page.service == null ? '' : page.service),
    'reAuthType=' + encodeURIComponent('19'),
    'isMultifactor=' + encodeURIComponent('true'),
    'password=',
    'dynamicCode=',
    'uuid=',
    'answer1=',
    'answer2=',
    'otpCode=',
    'skipTmpReAuth=' + (trustDevice ? 'true' : 'false'),
  ].join('&')
  try {
    const res = await postForm(CAS_BASE + '/reAuthCheck/reAuthSubmit.do', form, jar, budget, CAS_LOGIN_PAGE, MFA_TIMEOUT, { maxRetries: 0 })
    if (res.status !== 200) {
      console.warn('[getSchedule] 可信设备登记失败（HTTP ' + res.status + '）')
    }
  } catch (e) {
    console.warn('[getSchedule] 可信设备登记失败：' + ((e && e.message) || ''))
  }
}

const security = require('./security')
function encryptMfaTicket(payload) { return security.encrypt(payload) }
function decryptMfaTicket(ticket, maxAgeMs, kind) { return security.decrypt(ticket, maxAgeMs || MFA_TICKET_TTL, kind) }

/** 构造加密教务会话票据（仅含 Path 隔离的 cookieEntries 与 issuedAt，绝不含学号/姓名/密码） */
function buildSessionTicket(jar) {
  if (!jar || typeof jar.toEntries !== 'function') return ''
  return encryptMfaTicket({
    kind: 'jwSession',
    cookieEntries: jar.toEntries(),
    issuedAt: Date.now(),
  })
}

/** 把 cookie 罐快照成普通对象（供票据携带）。罐是闭包对象，必须走 toObject 取内部变量 */
function cookieSnapshot(jar) {
  return jar && typeof jar.toObject === 'function' ? jar.toObject() : {}
}

/** 用票据里的 cookieEntries（优先，保留 Path）或 cookies 恢复一个 cookie 罐 */
function restoreJar(cookies, cookieEntries) {
  const jar = createJar()
  if (Array.isArray(cookieEntries) && cookieEntries.length > 0) {
    cookieEntries.forEach(function (e) {
      if (!e || !e.name) return
      jar.update(e.name + '=' + (e.value == null ? '' : e.value) + '; Path=' + (e.path || '/') + (e.domain && !e.hostOnly ? '; Domain=' + e.domain : '') + (e.secure ? '; Secure' : '') + (e.expiresAt ? '; Expires=' + new Date(e.expiresAt).toUTCString() : ''), e.domain ? 'https://' + e.domain + (e.path || '/') : undefined)
    })
    return jar
  }
  if (cookies && typeof cookies === 'object') {
    Object.keys(cookies).forEach(function (k) { jar.update(k + '=' + cookies[k]) })
  }
  return jar
}

// ────────────────────────────── 登录会话探针 ──────────────────────────────

/**
 * 从落地页 HTML 提取不含个人信息的诊断特征。
 * 只保留结构特征与脱敏后的可见文本，绝不带 cookie 值/学号/姓名/密码。
 * landingUrl：落地页 URL（截断 120 字符；query 里的 ticket/ST/TGT 值先脱敏再落诊断）。
 */
function extractHtmlTitle(html) {
  const tm = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || ''))
  return tm ? tm[1].replace(/\s+/g, ' ').trim() : ''
}

function sanitizeVisibleText(html, maxLen) {
  const src = String(html || '')
  let text = src
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (maxLen > 0) text = text.slice(0, maxLen)
  // 「你好，xx」/「xx同学」/「欢迎xx」脱敏，避免把用户姓名带进诊断
  return text
    .replace(/你好[，,：:\s]*[^，,。！？；:\s]*/g, '你好，***')
    .replace(/[^\s，,。！？；:：]{1,8}同学/g, '***同学')
    .replace(/欢迎[您你]?[，,：:\s]*[^\s，,。！？；:：]{1,8}/g, '欢迎***')
}

function maskDiagSnippet(text) {
  return String(text || '')
    .replace(/("(?:xh|xm|xh_id|sjhm|zjhm|userName|username|idNo)"\s*:\s*")[^"]*"/gi, '$1***"')
    .replace(/\b(?:\d{10,12}|\d{17}[0-9Xx])\b/g, '***')
    .replace(/(?:ticket|ST|TGT)(?:=|%3D)[^&\s'"]+/gi, 'ticket=***')
}

function extractLandingScriptHint(html) {
  const src = String(html || '')
  const hits = []
  const re = /(?:dl_loginForward|index_initMenu|zfiotlogin|login_slogin|window\.location|location\.href|location\.replace)[^;\r\n]{0,120}/gi
  let m
  while ((m = re.exec(src)) !== null && hits.length < 4) {
    hits.push(maskDiagSnippet(m[0].replace(/\s+/g, ' ').trim()))
  }
  return hits.join(' | ').slice(0, 220)
}

function buildLandingDiag(body, jar, setCookieNames, landingUrl) {
  const src = String(body || '')
  const title = extractHtmlTitle(src)
  const visibleHead = sanitizeVisibleText(src, 200)
  return {
    len: src.length,
    title: title,
    hasReAuthParams: /reAuthParams/.test(src),
    hasLoginForm: looksLikeLoginForm(src),
    hasPasswordInput: /name=["']?password/i.test(src),
    visibleHead: visibleHead,
    cookies: jar ? jar.names() : [],
    jarNames: jar ? jar.names() : [],
    // 落地页 URL 脱敏：去掉 query 中的票据值，截断 120 字符
    landingUrl: landingUrl
      ? sanitizeDiagUrl(landingUrl).slice(0, 120)
      : '',
    setCookieOnPost: setCookieNames || [],
  }
}

/** 合并 probeSession 与 enterJwHome 的诊断字段（不带账号/密码/cookie 值） */
function buildProbeFailDiag(probe, jwStep, jar, extra) {
  const landing = jwStep ? jwStep.landing : null
  const sentNames = (probe && Array.isArray(probe.sentCookieNames))
    ? probe.sentCookieNames
    : (jar ? jar.namesFor(ENDPOINTS.electives) : [])
  const diag = Object.assign({}, probe && probe.diag ? probe.diag : {}, extra || {}, {
    jwLandingStatus: landing ? landing.status : 0,
    jwLandingTrail: landing ? landing.cookieTrail : [],
    jwLandingHops: landing ? landing.hopTrail : [],
    jwRetried: !!(jwStep && jwStep.retried),
    jwRetryCount: (jwStep && jwStep.retryCount) || 0,
    jwTimedOut: !!(jwStep && jwStep.timedOut),
    jwSentCookieNames: sentNames,
  })
  if (jwStep && jwStep.retried) {
    diag.jwFirstHops = jwStep.firstHops || []
  }
  return diag
}

/**
 * 检测教务首页 HTML 是否包含强制确认拦截（课程未通过通知、教学评价未完成、强制改密等）。
 * 命中时返回清晰中文引导，未命中返回空串。
 */
function detectJwBlockMessage(html) {
  const plain = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!plain) return ''
  if (/有课程未通过|请点击查看详情并确认|确认后方可进行后续操作/.test(plain)) {
    return '教务系统提示有待确认事项（如「课程未通过」通知），请先在浏览器登录教务系统点击「已阅读/确认」后再回来同步'
  }
  if (/教学评价|评教未完成|请先完成评价|学生评价/.test(plain) && /未完成|请先|必须|确认/.test(plain)) {
    return '教务系统要求先完成教学评价，请先在浏览器登录教务系统完成评教后再回来同步'
  }
  if (/密码强度|修改密码|重置密码|弱密码/.test(plain) && /必须|请先|方可/.test(plain)) {
    return '教务系统要求先修改密码，请先在浏览器登录教务系统处理后再回来同步'
  }
  return ''
}

/** 按优先级生成探针失败时的用户提示文案 */
function resolveProbeFailMessage(landing, probeOrStatus, isMfa) {
  const probe = (probeOrStatus && typeof probeOrStatus === 'object')
    ? probeOrStatus
    : { status: probeOrStatus, location: '', text: '' }
  const probeStatus = Number(probe.status || 0)
  const probeText = String(probe.text || '')
  const probeLocation = String(probe.location || '')
  const blockedMsg = detectJwBlockMessage(landing && landing.data) || detectJwBlockMessage(probeText)
  if (blockedMsg) return { msg: blockedMsg, blocked: true }
  if (!landing) {
    return {
      msg: isMfa
        ? '二次认证已通过，但教务系统当前响应超时，请稍后重试'
        : '登录已通过，但教务系统当前响应超时，请稍后重试',
      blocked: false,
    }
  }
  if (probeStatus === 0) {
    return {
      msg: isMfa
        ? '二次认证已通过，但教务数据接口响应超时，请稍后重试'
        : '登录已通过，但教务数据接口响应超时，请稍后重试',
      blocked: false,
    }
  }
  if (landing.data && looksLikeLoginForm(landing.data)) {
    return {
      msg: '登录未生效（教务网关返回了登录页），请稍后重试',
      blocked: false,
    }
  }
  if (probeText && looksLikeLoginForm(probeText)) {
    return {
      msg: isMfa
        ? '二次认证已通过，但教务数据接口未建立有效会话（返回登录页），请稍后重试'
        : '登录后教务数据接口未建立有效会话（返回登录页），请稍后重试',
      blocked: false,
    }
  }
  if (probeStatus === 200 && landing.status === 200 && /教学管理信息服务平台/.test(String(landing.data || ''))) {
    return {
      msg: '已登录教务，但教务系统拦截了数据访问（返回非 JSON 页面，可能有待确认通知或未完成评教），请先在浏览器登录教务系统查看后再试',
      blocked: true,
    }
  }
  const locHint = probeLocation ? (' -> ' + probeLocation.slice(0, 60)) : ''
  return {
    msg: isMfa
      ? '二次认证已通过但未能建立会话（探针 HTTP ' + probeStatus + locHint + '）'
      : '登录后未能建立会话（探针 HTTP ' + probeStatus + locHint + '）',
    blocked: false,
  }
}

/**
 * 登录会话探针：落地页既非 reAuth 页、也非登录表单时，仅凭页面形态可能误判为
 * 「登录成功」（实际落在网关/中间页）。用同一 jar 直接 POST 一次选课记录端点，
 * 以「能否拿到 JSON」作为会话是否真的建立的最终判据。
 * 探针只做一次、复用 TIMEOUT（10s），自身失败不抛错，只用于判定。
 * 返回：
 *   真成功          { ok:true, payload, status }
 *   服务端异常(5xx) { ok:true, fallback:true, status } —— 不足以判定会话无效，交由抓取阶段呈现真实错误
 *   会话未建立      { ok:false, status, location, text, sentCookieNames, diag }
 */
async function probeSession(jar, budget, landingBody, landingUrl, opts) {
  if (budget) budget.check()
  let status = 0
  let payload = null
  let setCookieNames = []
  let probeText = ''
  let probeLocation = ''
  let probeContentType = ''
  let probeError = ''
  const sentCookieNames = jar ? jar.namesFor(ENDPOINTS.electives) : []
  const sentCookieMeta = (jar && typeof jar.metaFor === 'function') ? jar.metaFor(ENDPOINTS.electives) : []
  const probeBody = (opts && opts.scope === 'current') ? currentQueryBody(true) : ELECTIVES_BODY
  try {
    const res = await axios.request(withKeepAlive({
      url: ENDPOINTS.electives,
      method: 'POST',
      data: probeBody,
      timeout: TIMEOUT,
      maxRedirects: 0,
      validateStatus: function () { return true },
      responseType: 'text',
      transformResponse: [function (d) { return d }],
      headers: {
        'User-Agent': UA,
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        'Accept': JSON_ACCEPT,
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'Referer': WFW_REFERER,
        'Cookie': jar ? jar.header(ENDPOINTS.electives) : '',
      },
    }))
    status = res.status
    probeLocation = sanitizeDiagUrl((res.headers && res.headers.location) || '')
    probeContentType = String((res.headers && res.headers['content-type']) || '').slice(0, 80)
    const sc = res.headers && res.headers['set-cookie']
    if (sc) {
      if (jar && typeof jar.update === 'function') jar.update(sc, ENDPOINTS.electives)
      const lines = Array.isArray(sc) ? sc : [sc]
      lines.forEach(function (v) {
        splitSetCookieLine(v).forEach(function (line) {
          const s = String(line).trim()
          const eq = s.indexOf('=')
          if (eq > 0) {
            const name = s.slice(0, eq).trim()
            if (name && setCookieNames.indexOf(name) < 0) setCookieNames.push(name)
          }
        })
      })
    }
    probeText = typeof res.data === 'string' ? res.data : JSON.stringify(res.data || '')
    if (status === 200 && !looksLikeLoginForm(probeText)) {
      payload = parseJsonBody(probeText)
    }
  } catch (e) {
    status = 0 // 探针请求自身失败（超时/网络）：只用于判定，不抛错
    probeError = String((e && (e.code || e.message)) || 'request_error').slice(0, 80)
  }
  if (budget) budget.check()
  if (status === 200 && payload) return { ok: true, payload: payload, status: status }
  // 仅真正的 HTTP 5xx 判为「探针无法定论」：901/302/403 等虽数值可能大于 500，
  // 但都属于会话未建立，必须判失败。
  if (status >= 500 && status <= 599) return { ok: true, fallback: true, status: status }
  const probeDiag = Object.assign(
    buildLandingDiag(landingBody, jar, setCookieNames, landingUrl),
    {
      probeStatus: status,
      probeLocation: probeLocation,
      probeContentType: probeContentType,
      probeLen: probeText.length,
      probeTitle: extractHtmlTitle(probeText),
      probeHead: maskDiagSnippet(sanitizeVisibleText(probeText, 200)),
      probeIsLoginForm: looksLikeLoginForm(probeText),
      probeHasReAuth: /reAuthParams/.test(probeText),
      probeSentCookieNames: sentCookieNames,
      probeSentCookieMeta: sentCookieMeta,
    }
  )
  if (probeError) probeDiag.probeError = probeError
  return {
    ok: false,
    status: status,
    location: probeLocation,
    text: probeText,
    sentCookieNames: sentCookieNames,
    sentCookieMeta: sentCookieMeta,
    diag: probeDiag,
  }
}

/**
 * 探针返回 HTTP 901 时尝试补齐教务后端会话：
 *   1) 访问正方登录转发页 dl_loginForward.html（与浏览器进教务后的必经跳转一致）再重探；
 *   2) 若仍 901，再走一次 CAS ?service=JW_HOME（拿 ST 票据并跟重定向回教务）+ dl_loginForward.html 后重探。
 * 每步均在预算保护与 try/catch 内执行，成功直接放行，仍失败则把 recoveryTrace 带入诊断。
 */
async function tryRecover901(jar, budget, opts, landing) {
  const trace = []
  async function runStep(name, url, referer, timeoutMs) {
    let status = 0
    let finalUrl = ''
    let hops = []
    let err = ''
    try {
      const res = await getPage(url, jar, referer ? { Referer: referer } : undefined, budget, timeoutMs)
      status = res ? res.status : 0
      finalUrl = sanitizeDiagUrl(res ? res.url : '')
      hops = res && Array.isArray(res.hopTrail) ? res.hopTrail : []
    } catch (e) {
      err = String((e && e.message) || 'error').slice(0, 80)
    }
    const item = { step: name, status: status, url: finalUrl, hops: hops }
    if (err) item.err = err
    trace.push(item)
  }

  if (!budget || budget.remaining() > 12000) {
    await runStep('dl_loginForward', JW_DL_FORWARD, JW_HOME, TIMEOUT)
    const p1 = await probeSession(jar, budget, landing.data, landing.url || '', opts)
    if (p1.ok) return { recovered: true, probe: p1, trace: trace }
    if (!budget || budget.remaining() > 14000) {
      await runStep('cas_service_jw', CAS_SERVICE_JW, CAS_LOGIN_PAGE, LOGIN_TIMEOUT)
      if (!budget || budget.remaining() > 10000) {
        await runStep('dl_loginForward_after_cas', JW_DL_FORWARD, JW_HOME, TIMEOUT)
      }
      const p2 = await probeSession(jar, budget, landing.data, landing.url || '', opts)
      if (p2.ok) return { recovered: true, probe: p2, trace: trace }
      return { recovered: false, probe: p2, trace: trace }
    }
    return { recovered: false, probe: p1, trace: trace }
  }
  return { recovered: false, probe: null, trace: trace }
}

/**
 * 统一完成「进入教务首页 + 会话探针」校验，供 submitMfaCode / casLogin / handleSmsAction 共用。
 * 若 enterJwHome 全部尝试未拿到落地响应（landing === null），直接返回超时/未响应诊断，不再追加无意义的探针请求。
 */
async function verifyJwSession(jar, budget, opts, isMfa, diagExtra) {
  const jwStep = await enterJwHome(jar, budget)
  const landing = jwStep.landing
  if (!landing) {
    const diag = buildProbeFailDiag({
      diag: Object.assign(buildLandingDiag(null, jar, [], ''), {
        probeStatus: 0,
        probeSkipped: true,
      }),
      sentCookieNames: jar ? jar.namesFor(ENDPOINTS.electives) : [],
    }, jwStep, jar, diagExtra)
    console.warn('[getSchedule] 教务首页未响应 diag:', JSON.stringify(diag))
    const failInfo = resolveProbeFailMessage(null, 0, isMfa)
    return { ok: false, msg: failInfo.msg, diag: diag }
  }
  let probe = await probeSession(jar, budget, landing.data, landing.url || '', opts)
  let recoveryTrace = null
  if (!probe.ok && probe.status === 901) {
    const rec = await tryRecover901(jar, budget, opts, landing)
    recoveryTrace = rec.trace
    if (rec.recovered && rec.probe) {
      probe = rec.probe
    } else if (rec.probe) {
      probe = rec.probe
    }
  }
  if (probe.ok && !probe.fallback) {
    return { ok: true, schedulePayload: probe.payload }
  }
  if (probe.ok && probe.fallback) {
    // 探针 5xx：不足以判定会话无效，放行，由 fetchAndBuild 呈现真实错误
    return { ok: true, schedulePayload: null }
  }
  const extra = Object.assign({}, diagExtra || {})
  const hint = extractLandingScriptHint(landing.data)
  if (hint) extra.jwLandingHint = hint
  if (recoveryTrace && recoveryTrace.length > 0) extra.recoveryTrace = recoveryTrace
  const diag = buildProbeFailDiag(probe, jwStep, jar, extra)
  console.warn('[getSchedule] 探针失败 diag:', JSON.stringify(diag))
  const failInfo = resolveProbeFailMessage(landing, probe, isMfa)
  if (failInfo.blocked) diag.jwBlocked = true
  return { ok: false, msg: failInfo.msg, diag: diag }
}

// ────────────────────────────── CAS 登录 ──────────────────────────────

/**
 * 完整登录：GET 登录页 → 加密密码 → POST → 手动跟 302。
 * 返回 { ok, message, jar, needCaptcha }
 */
async function casLogin(username, password, budget, mfaCtx, _retryAttempt, opts) {
  const jar = createJar()

  // 优先走 JW_HOME 入口：实测匿名 GET https://wfw.gdou.edu.cn/https://jw.gdou.edu.cn/ 会直接返回
  // 200 CAS 登录表单页并下发绑定教务会话的 WFWSESSID + urlss + urlss_jw + /authserver 的 route/JSESSIONID。
  // 若该页未取到 pwdEncryptSalt（例如 mock 桩或网关已跳转），回落到原 CAS_LOGIN_PAGE。
  let page = null
  let fields = null
  try {
    const jwEntry = await getPage(JW_HOME, jar, undefined, budget, LOGIN_TIMEOUT)
    if (jwEntry && jwEntry.status === 200 && typeof jwEntry.data === 'string') {
      const parsed = parseLoginFields(jwEntry.data)
      if (parsed && parsed.salt) {
        page = jwEntry
        fields = parsed
      }
    }
  } catch (e) {
    console.warn('[getSchedule] JW_HOME 入口 GET 失败，回落 CAS 登录页：' + ((e && e.message) || ''))
  }
  if (!page) {
    // 登录页 GET 不能带 Referer（带外站/servicewechat Referer 会被网关 404）
    page = await getPage(CAS_LOGIN_PAGE, jar, undefined, budget, LOGIN_TIMEOUT)
    if (page.status !== 200) {
      throw new Error('教务登录页无法访问(HTTP ' + page.status + ')，请稍后重试')
    }
    const html = typeof page.data === 'string' ? page.data : ''
    fields = parseLoginFields(html)
  }
  if (!fields || !fields.salt) {
    throw new Error('登录页解析失败：未取到密码加密盐(pwdEncryptSalt)，登录页结构可能已变更')
  }
  const encrypted = encryptPassword(password, fields.salt)

  // 表单字段与前端 cas.js 完全一致
  const form = [
    'username=' + encodeURIComponent(username),
    'password=' + encodeURIComponent(encrypted),
    '_eventId=submit',
    'cllt=userNameLogin',
    'dllt=generalLogin',
    'lt=' + encodeURIComponent(fields.lt || ''),
    'execution=' + encodeURIComponent(fields.execution || ''),
    'pwdEncryptSalt=' + encodeURIComponent(fields.salt),
  ].join('&')

  const landed = await followRedirects(CAS_LOGIN_POST, {
    jar: jar,
    method: 'POST',
    data: form,
    budget: budget,
    timeoutMs: LOGIN_TIMEOUT,
    headers: {
      'User-Agent': UA,
      'Accept': HTML_ACCEPT,
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      'Referer': (page && page.url) || CAS_LOGIN_PAGE,
    },
  })

  // POST 结束瞬间的 cookie 快照（仅 name 与长度，绝不带值）：诊断「某跳收到了 set-cookie，
  // 但最终罐里却没有」这类丢 cookie 问题。
  const snapAfterPost = jar.toObject()
  const jarAfterPost = jar.names().map(function (n) {
    return { name: n, len: String(snapAfterPost[n] == null ? '' : snapAfterPost[n]).length }
  })
  // 网关 5xx / 繁忙页（如短暂 HTTP 502）：绝不能误判成「登录成功」继续跑 enterJwHome -> 探针 901；
  // 预算充足时等 JW_RETRY_DELAY_MS 自动用新 jar 重试 1 次，仍失败直接给清晰提示。
  if (landed.status >= 500 || isGatewayBusyPage(landed)) {
    console.warn('[getSchedule] CAS 登录 POST 命中网关异常 ' + formatGatewayDiag(landed, { attempt: _retryAttempt || 0 }))
    if (!_retryAttempt && (!budget || budget.elapsed() < 20000)) {
      if (JW_RETRY_DELAY_MS > 0) {
        await new Promise(function (r) { setTimeout(r, JW_RETRY_DELAY_MS) })
      }
      if (budget) budget.check()
      return await casLogin(username, password, budget, mfaCtx, 1, opts)
    }
    return {
      ok: false,
      message: '统一认证网关短暂繁忙（HTTP ' + landed.status + '），请稍后重试',
      jar: jar,
      needCaptcha: false,
    }
  }
  const body = typeof landed.data === 'string' ? landed.data : ''
  const errMsg = extractLoginError(body)

  // 教务二次认证（reAuth）页：账号密码正确但需多因子认证。
  // 必须先判 reAuth 页，避免被误判成「仍停在登录表单」而报误导性的「账号或密码错误」。
  const reAuthPage = parseReAuthPage(body)
  if (reAuthPage) {
    if (!mfaCtx || !mfaCtx.code) {
      return {
        ok: false,
        needMfa: true,
        mfaPage: reAuthPage,
        jar: jar,
        message: '教务要求完成二次认证',
      }
    }
    const sub = await submitMfaCode(jar, reAuthPage, mfaCtx.code, mfaCtx.trustDevice, budget, opts)
    if (!sub.ok) {
      // 透传 submitMfaCode 的诊断（含落地 URL/罐内 cookie 名，不含个人信息）
      return { ok: false, needMfa: false, jar: sub.jar || jar, message: sub.msg, needCaptcha: false, diag: sub.diag }
    }
    return { ok: true, message: '登录成功', jar: sub.jar || jar, needCaptcha: false, schedulePayload: sub.schedulePayload }
  }

  const stillForm = looksLikeLoginForm(body)
  const hasSession = jar.has('WFWSESSID')

  // 失败判定优先：还停在登录表单页 / 页面里有 CAS 错误提示
  if (stillForm || errMsg) {
    return {
      ok: false,
      message: errMsg || '账号或密码错误，请检查后重试',
      jar: jar,
      needCaptcha: /验证码/.test(errMsg),
    }
  }
  // 成功判定：落地页已不是登录表单。WFWSESSID 是期望结果（用于后续数据请求），
  // 个别网关改名时以「数据端点能否返回 JSON」为最终判据，这里不因缺它直接判失败。
  if (!hasSession) {
    console.warn('[getSchedule] 登录后未见 WFWSESSID，已取得的 cookie：' + jar.names().join(','))
  }
  // 落地页既非 reAuth 页、也非登录表单时，不能仅凭页面形态判成功——云函数出口看到的
  // 落地页可能是网关/中间页，判「成功」后抓数据端点会拿到 901。补一跳教务 jw 首页
  // （JW_HOME，经 wfw 代理），让网关下发 urlss/urlss_jw 路由 cookie；再用同一 jar 打一次
  // 选课记录端点做探针，拿到 JSON 才算真会话。探针只做一次，复用 TIMEOUT，失败只用于判定。
  const verified = await verifyJwSession(jar, budget, opts, false, {
    cookieTrail: landed.cookieTrail,
    postHops: landed ? landed.hopTrail : [],
    jarAfterPost: jarAfterPost,
  })
  if (verified.ok) {
    return { ok: true, message: '登录成功', jar: jar, needCaptcha: false, schedulePayload: verified.schedulePayload }
  }
  return {
    ok: false,
    message: verified.msg,
    jar: jar,
    needCaptcha: false,
    diag: verified.diag,
  }
}

// ────────────────────────────── 主入口 ──────────────────────────────

/** 密码绝不能出现在错误信息里：兜底把 password 原文替换掉 */
function safeMessage(err, password) {
  let msg = (err && err.message) ? String(err.message) : String(err || '未知错误')
  if (password) msg = msg.split(String(password)).join('***')
  msg = msg.replace(/\s+/g, ' ').trim()
  return msg || '同步失败，请稍后重试'
}

/**
 * 教务短会话（JSESSIONID / urlss_jw）失效但网关 WFWSESSID / CAS 会话仍存活时，
 * 零密码、零 MFA 静默补齐教务路由会话：
 *   1) enterJwHome + dl_loginForward.html；
 *   2) 若未直接命中登录页且业务请求仍判过期，再走 CAS ?service=JW_HOME + dl_loginForward.html。
 */
async function silentRenewJwSession(jar, budget) {
  if (budget && budget.remaining() < 12000) return { ok: false, reason: 'budget' }
  try {
    const jwStep = await enterJwHome(jar, budget)
    const landing = jwStep && jwStep.landing
    if (landing) {
      const body = typeof landing.data === 'string' ? landing.data : ''
      if (looksLikeLoginForm(body) || parseReAuthPage(body) || /authserver\/login/i.test(String(landing.url || ''))) {
        return { ok: false, reason: 'login_page' }
      }
    }
  } catch (e) { return { ok: false, reason: 'network' } }
  if (budget && budget.remaining() > 10000) {
    try {
      const dl = await getPage(JW_DL_FORWARD, jar, { Referer: JW_HOME }, budget, TIMEOUT)
      const dlBody = (dl && typeof dl.data === 'string') ? dl.data : ''
      if (looksLikeLoginForm(dlBody) || parseReAuthPage(dlBody) || /authserver\/login/i.test(String((dl && dl.url) || ''))) {
        return { ok: false, reason: 'login_page' }
      }
    } catch (e) { return { ok: false, reason: 'network' } }
  }
  return { ok: true }
}

async function renewJwViaCas(jar, budget) {
  if (budget && budget.remaining() < 14000) return { ok: false, reason: 'budget' }
  try {
    const casRes = await getPage(CAS_SERVICE_JW, jar, { Referer: CAS_LOGIN_PAGE }, budget, LOGIN_TIMEOUT)
    const casBody = (casRes && typeof casRes.data === 'string') ? casRes.data : ''
    if (!casRes || casRes.status >= 500 || looksLikeLoginForm(casBody) || parseReAuthPage(casBody) || /authserver\/login/i.test(String(casRes.url || ''))) {
      return { ok: false, reason: 'login_page' }
    }
    if (budget && budget.remaining() > 10000) {
      await getPage(JW_DL_FORWARD, jar, { Referer: JW_HOME }, budget, TIMEOUT)
    }
    return { ok: true }
  } catch (e) {
    return { ok: false, reason: 'error' }
  }
}

/**
 * 统一包装「票据请求 + 会话过期时静默续期重试」：
 *   - 抛非会话过期异常时原样透传；
 *   - 返回结果满足 isExpiredFn 或抛会话过期异常时，依次尝试 silentRenewJwSession 与 renewJwViaCas（若确认已落回登录页则立即止损）。
 */
async function withSilentRenewal(jar, budget, fn, isExpiredFn) {
  async function attempt() {
    try {
      const value = await fn()
      const expired = typeof isExpiredFn === 'function' ? !!isExpiredFn(value) : false
      return { value: value, err: null, expired: expired }
    } catch (err) {
      if (isSessionExpiredError(err)) {
        return { value: undefined, err: err, expired: true }
      }
      throw err
    }
  }

  let r = await attempt()
  if (!r.expired) return r.value

  const s1 = await timedStep(budget, 'renewJw', function () {
    return silentRenewJwSession(jar, budget)
  })
  if (s1.ok) {
    r = await attempt()
    if (!r.expired) return r.value
  }
  if (s1.reason !== 'login_page' && s1.reason !== 'budget') {
    const s2 = await timedStep(budget, 'renewCas', function () {
      return renewJwViaCas(jar, budget)
    })
    if (s2.ok) {
      r = await attempt()
      if (!r.expired) return r.value
    }
  }
  if (r.err) throw r.err
  return r.value
}

/**
 * 抓取四端点（成绩/考试/选课记录 + N2154 学期信息）并构建四类数据
 * （exports.main 与 mfaLogin 共用，不复制两份）。
 * opts.skipGradeDetails=true 时跳过同步抓成绩分项明细，由前端按需补拉；
 * opts.parallelAll=true 时将选课记录与成绩/考试/N2154 四路同时并发。
 * 课表源失败算整体失败；成绩/考试失败降级为 null 并标记 degraded；
 * N2154 失败回落内置 SEMESTER 常量，不影响整体成功。
 * 返回成功体，或课表为空的 { code:-1, msg }。
 */
async function fetchAndBuild(jar, budget, password, schedulePayload, opts) {
  const isCurrent = !!(opts && opts.scope === 'current')
  const skipGradeDetails = !!(opts && opts.skipGradeDetails)
  const parallelAll = !!(opts && opts.parallelAll && !schedulePayload)
  const electivesBody = isCurrent ? currentQueryBody(true) : ELECTIVES_BODY
  const examsBody = isCurrent ? currentQueryBody(false) : QUERY_BODY

  let rawSchedule = []
  let rawGrades = null
  let rawExams = null
  let termInfo = null
  let gradesErr = null
  let examsErr = null
  // Grade details start as soon as the grade list arrives, while exams and term metadata continue.
  async function fetchGrades() {
    const payload = await postJwJson(ENDPOINTS.grades, QUERY_BODY, jar, budget)
    const items = itemsOf(payload)
    if (!skipGradeDetails && items.length) {
      await timedStep(budget, 'gradeDetails', function () {
        return fetchGradeDetails(items, jar, budget, isCurrent ? { currentOnly: true } : null)
      })
    }
    return { items: items, err: null }
  }

  if (parallelAll) {
    const all = await timedStep(budget, 'fetchAll', function () {
      return Promise.all([
        postJwJson(ENDPOINTS.electives, electivesBody, jar, budget)
          .then(function (p) { return { items: itemsOf(p), err: null } })
          .catch(function (e) { return { items: null, err: e } }),
        fetchGrades()
          .catch(function (e) { return { items: null, err: e } }),
        postJwJson(ENDPOINTS.exams, examsBody, jar, budget)
          .then(function (p) { return { items: itemsOf(p), err: null } })
          .catch(function (e) { return { items: null, err: e } }),
        fetchTermInfo(jar, budget)
          .then(function (t) { return { termInfo: t, err: null } })
          .catch(function () { return { termInfo: null, err: null } }),
      ])
    })
    budget.check()
    if (all[0].err) {
      throw all[0].err
    }
    rawSchedule = all[0].items || []
    rawGrades = all[1].items
    gradesErr = all[1].err
    rawExams = all[2].items
    examsErr = all[2].err
    termInfo = all[3].termInfo
  } else {
    // 选课记录（课表源）：失败 = 整体失败
    // schedulePayload 是登录探针已取到的选课记录，复用可避免重复打一次端点
    const scheduleRes = schedulePayload
      ? { items: itemsOf(schedulePayload), err: null }
      : await timedStep(budget, 'fetchElectives', function () {
        return postJwJson(ENDPOINTS.electives, electivesBody, jar, budget)
          .then(function (p) { return { items: itemsOf(p), err: null } })
          .catch(function (e) { return { items: null, err: e } })
      })
    budget.check()
    if (scheduleRes.err) {
      throw new Error('选课记录（课表源）抓取失败：' + scheduleRes.err.message)
    }
    rawSchedule = scheduleRes.items || []

    const pair = await timedStep(budget, 'fetchParallel', function () {
      return Promise.all([
        fetchGrades()
          .catch(function (e) { return { items: null, err: e } }),
        postJwJson(ENDPOINTS.exams, examsBody, jar, budget)
          .then(function (p) { return { items: itemsOf(p), err: null } })
          .catch(function (e) { return { items: null, err: e } }),
        // N2154 学期信息：与成绩/考试并行发起（不增加总时长）；失败返回 null，由 build.js 回落内置常量
        fetchTermInfo(jar, budget)
          .then(function (t) { return { termInfo: t, err: null } })
          .catch(function () { return { termInfo: null, err: null } }),
      ])
    })
    budget.check()
    rawGrades = pair[0].items
    gradesErr = pair[0].err
    rawExams = pair[1].items
    examsErr = pair[1].err
    termInfo = pair[2].termInfo
  }
  if (gradesErr) console.warn('[getSchedule] 成绩抓取失败（降级为空）:', gradesErr.message)
  if (examsErr) console.warn('[getSchedule] 考试抓取失败（降级为空）:', examsErr.message)

  const degraded = { grades: !!gradesErr, exams: !!examsErr }

  // 真实学期起始日/总周数（N2154）覆盖内置 SEMESTER 常量；termInfo=null 时 build 内部回落内置
  const built = build.buildAll(rawSchedule, rawGrades, rawExams, termInfo)

  // 课表为空基本等于「学期常量没更新 / 教务改了学年写法 / 登录态其实无效」
  if (!built.schedule || !Array.isArray(built.schedule.courses) || built.schedule.courses.length === 0) {
    const xnmcSeen = []
    for (let i = 0; i < rawSchedule.length && xnmcSeen.length < 5; i++) {
      const v = rawSchedule[i] && rawSchedule[i].xnmc
      if (v === undefined || v === null) continue
      const s = String(v).trim()
      if (!s || xnmcSeen.indexOf(s) !== -1) continue
      xnmcSeen.push(s)
    }
    const hit = (typeof build.isCurrentTerm === 'function')
      ? rawSchedule.filter(function (it) { return build.isCurrentTerm(it) }).length
      : 0
    return {
      code: -1,
      msg: '未取到本学期课表数据（选课记录 ' + rawSchedule.length + ' 条，命中本学期 ' + hit + ' 条）；'
        + '教务返回的学年字段取值：' + (xnmcSeen.length ? xnmcSeen.join(' / ') : '（无）')
        + '；请确认本学期是否已排课，稍后重试',
    }
  }

  console.log('[getSchedule] 同步完成：课表 ' + built.schedule.courses.length
    + ' 段 / 无固定时段 ' + built.schedule.unscheduled.length
    + ' / 学期 ' + (built.schedule.semester ? built.schedule.semester.source : '?')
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
      sessionTicket: buildSessionTicket(jar),
    },
  }
}

/**
 * 二次认证（MFA）三段式 action 处理：prelogin / mfaLogin / resendMfa。
 * 票据内容：{reAuthType,isMultifactor,isSleepAccount,service,reAuthUserId,cookies,issuedAt}，
 * 绝不包含密码。
 */
async function handleMfaAction(action, ev, username, password) {
  const budget = createBudget(TOTAL_TIMEOUT)
  try {
    const scope = ev.scope === 'current' ? 'current' : 'full'
    const skipGradeDetails = !!ev.skipGradeDetails

    if (action === 'prelogin') {
      if (!username || !password) {
        return { code: -1, msg: '缺少账号密码：请在「登录教务」页输入学号与密码后同步' }
      }
      const login = await timedStep(budget, 'casLogin', function () {
        return casLogin(username, password, budget, null, 0, { scope: scope })
      })
      budget.check()
      if (login.ok) {
        return await fetchAndBuild(login.jar, budget, password, login.schedulePayload, { scope: scope, skipGradeDetails: skipGradeDetails })
      }
      if (login.diag) {
        return { code: -1, msg: login.message, data: { diag: login.diag } }
      }
      if (login.needMfa && login.mfaPage) {
        budget.check() // 发码前再兜一次：预算不足时在「还没发码」时就抛可读错误，而不是发一半被平台硬杀
        const sent = await timedStep(budget, 'sendMfa', function () {
          return sendMfaCode(login.jar, login.mfaPage, budget)
        })
        // 限流时同样下发票据：前端浮层保持打开，让用户等倒计时后点「重发」，而不是整条失败
        const ticket = encryptMfaTicket({
          reAuthType: login.mfaPage.reAuthType,
          isMultifactor: login.mfaPage.isMultifactor,
          isSleepAccount: login.mfaPage.isSleepAccount,
          service: login.mfaPage.service,
          reAuthUserId: login.mfaPage.reAuthUserId,
          cookies: cookieSnapshot(login.jar),
          cookieEntries: login.jar.toEntries(),
          issuedAt: Date.now(),
        })
        if (!sent.ok && !sent.rateLimited) {
          return { code: -1, msg: sent.msg }
        }
        const mfaData = {
          mfa: true,
          reAuthType: login.mfaPage.reAuthType,
          isSleepAccount: login.mfaPage.isSleepAccount,
          mfaTicket: ticket,
          rateLimited: sent.rateLimited === true,
        }
        if (sent.rateLimited) {
          mfaData.retryAfterSec = sent.retryAfterSec
        }
        return {
          code: 1001,
          msg: sent.rateLimited
            ? '验证码发送过于频繁，请等待 ' + sent.retryAfterSec + ' 秒后点「重发」'
            : sent.hint,
          data: mfaData,
        }
      }
      return { code: -1, msg: login.message || '登录失败，请重试' }
    }

    if (action === 'mfaLogin') {
      const ticket = decryptMfaTicket(ev.mfaTicket, MFA_TICKET_TTL, 'mfa')
      if (!ticket) {
        return { code: -1, msg: '验证码会话已过期，请重新登录' }
      }
      const jar = restoreJar(ticket.cookies, ticket.cookieEntries)
      budget.check() // 提交前再兜一次：预算不足时在「还没提交」时就抛可读错误，而不是发一半被平台硬杀
      const sub = await timedStep(budget, 'submitMfa', function () {
        return submitMfaCode(jar, {
          reAuthType: ticket.reAuthType,
          isMultifactor: ticket.isMultifactor,
          isSleepAccount: ticket.isSleepAccount,
          service: ticket.service,
          reAuthUserId: ticket.reAuthUserId,
        }, String(ev.mfaCode || ''), ev.trustDevice === true, budget, { scope: scope })
      })
      if (!sub.ok) {
        // 二次认证已通过但会话未建立：透传 msg 与诊断（含落地 URL/罐内 cookie 名，不含个人信息）
        return { code: -1, msg: sub.msg, data: { diag: sub.diag } }
      }
      return await fetchAndBuild(sub.jar || jar, budget, password, sub.schedulePayload, { scope: scope, skipGradeDetails: skipGradeDetails })
    }

    if (action === 'resendMfa') {
      const ticket = decryptMfaTicket(ev.mfaTicket, MFA_TICKET_TTL, 'mfa')
      if (!ticket) {
        return { code: -1, msg: '验证码会话已过期，请重新登录' }
      }
      const jar = restoreJar(ticket.cookies, ticket.cookieEntries)
      const sent = await sendMfaCode(jar, {
        reAuthType: ticket.reAuthType,
        isMultifactor: ticket.isMultifactor,
        isSleepAccount: ticket.isSleepAccount,
        service: ticket.service,
        reAuthUserId: ticket.reAuthUserId,
      }, budget)
      if (!sent.ok && !sent.rateLimited) {
        return { code: -1, msg: sent.msg }
      }
      const resendData = { mfa: true }
      if (sent.rateLimited) {
        resendData.rateLimited = true
        resendData.retryAfterSec = sent.retryAfterSec
      }
      return {
        code: 1001,
        msg: sent.rateLimited
          ? '验证码发送过于频繁，请等待 ' + sent.retryAfterSec + ' 秒后点「重发」'
          : sent.hint,
        data: resendData,
      }
    }

    return { code: -1, msg: '不支持的操作：' + action }
  } catch (err) {
    const msg = safeMessage(err, password)
    console.error('[getSchedule] 二次认证流程失败:', msg)
    return { code: -1, msg: msg }
  } finally {
    logTiming(action, budget)
  }
}

/** 拉取 CAS 图形验证码（arraybuffer → data:image/jpeg;base64,...），供用户人工看图输入 */
async function fetchCaptchaImage(jar, budget, referer) {
  const url = CAS_BASE + '/getCaptcha.htl?' + Date.now()
  let res
  try {
    res = await axios.request(withKeepAlive({
      url: url,
      method: 'GET',
      timeout: LOGIN_TIMEOUT,
      maxRedirects: 0,
      validateStatus: function () { return true },
      responseType: 'arraybuffer',
      headers: {
        'User-Agent': UA,
        'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'Referer': referer || CAS_LOGIN_PAGE,
        'Cookie': jar ? jar.header(url) : '',
      },
    }))
  } catch (e) {
    throw new Error('获取图形验证码失败：' + ((e && e.message) || '网络异常'))
  }
  if (budget) budget.check()
  if (jar && res.headers && res.headers['set-cookie']) {
    jar.update(res.headers['set-cookie'], url)
  }
  if (!res || res.status !== 200 || !res.data) {
    throw new Error('获取图形验证码失败（HTTP ' + (res ? res.status : 0) + '）')
  }
  const buf = Buffer.isBuffer(res.data) ? res.data : Buffer.from(res.data)
  return 'data:image/jpeg;base64,' + buf.toString('base64')
}

/** 构造验证码登录票据（仅含表单隐藏域与脱敏 cookie 快照，绝不含手机号或验证码） */
function buildSmsTicket(jar, lt, execution, landingUrl) {
  return encryptMfaTicket({
    kind: 'sms',
    lt: lt || '',
    execution: execution || 'e1s1',
    landingUrl: landingUrl || CAS_LOGIN_PAGE,
    cookies: cookieSnapshot(jar),
    cookieEntries: jar.toEntries(),
    issuedAt: Date.now(),
  })
}

/**
 * 验证码登录三段式 action 处理：smsInit / smsSend / smsLogin。
 * 图形验证码由用户在小程序端自行辨认并输入，云函数只做透明会话中转。
 */
async function handleSmsAction(action, ev) {
  try {
    const budget = createBudget(TOTAL_TIMEOUT)

    if (action === 'smsInit') {
      const jar = createJar()
      let page = null
      let fields = null
      try {
        const jwEntry = await getPage(JW_HOME, jar, undefined, budget, LOGIN_TIMEOUT)
        if (jwEntry && jwEntry.status === 200 && typeof jwEntry.data === 'string') {
          const parsed = parseLoginFields(jwEntry.data)
          if (parsed && parsed.execution) {
            page = jwEntry
            fields = parsed
          }
        }
      } catch (e) {
        console.warn('[getSchedule] smsInit JW_HOME 失败，回落 CAS 登录页：' + ((e && e.message) || ''))
      }
      if (!page) {
        page = await getPage(CAS_LOGIN_PAGE, jar, undefined, budget, LOGIN_TIMEOUT)
        if (page.status !== 200) {
          return { code: -1, msg: '教务登录页无法访问(HTTP ' + page.status + ')，请稍后重试' }
        }
        fields = parseLoginFields(typeof page.data === 'string' ? page.data : '')
      }
      const landingUrl = (page && page.url) || CAS_LOGIN_PAGE
      const captchaImage = await fetchCaptchaImage(jar, budget, landingUrl)
      const smsTicket = buildSmsTicket(jar, fields && fields.lt, fields && fields.execution, landingUrl)
      return {
        code: 0,
        msg: 'ok',
        data: {
          captchaImage: captchaImage,
          smsTicket: smsTicket,
        },
      }
    }

    if (action === 'smsSend') {
      const mobile = String(ev.mobile || '').trim()
      const captcha = String(ev.captcha || '').trim()
      if (!mobile) return { code: -1, msg: '请输入手机号或学号' }
      if (!captcha) return { code: -1, msg: '请输入图形验证码' }
      const ticket = decryptMfaTicket(ev.smsTicket, MFA_TICKET_TTL, 'sms')
      if (!ticket || ticket.kind !== 'sms') {
        return { code: -1, msg: '验证码会话已过期，请刷新图形验证码重试' }
      }
      const jar = restoreJar(ticket.cookies, ticket.cookieEntries)
      const form = 'mobile=' + encodeURIComponent(mobile) + '&captcha=' + encodeURIComponent(captcha)
      const res = await postForm(CAS_BASE + '/dynamicCode/getDynamicCode.htl', form, jar, budget, ticket.landingUrl || CAS_LOGIN_PAGE, MFA_TIMEOUT)
      if (res.status !== 200) {
        return { code: -1, msg: '短信验证码发送失败（HTTP ' + res.status + '）' }
      }
      const payload = parseJsonBody(res.data)
      if (!payload || typeof payload !== 'object') {
        return { code: -1, msg: '短信验证码发送失败，教务未返回有效响应' }
      }
      const c = String(payload.code || '')
      const msg = String(payload.message || payload.msg || '').trim()
      const waitSec = Number(payload.time) > 0 ? Number(payload.time) : 0
      if (c === 'success') {
        const nextTicket = buildSmsTicket(jar, ticket.lt, ticket.execution, ticket.landingUrl)
        return {
          code: 0,
          msg: msg || '短信验证码已发送',
          data: {
            smsTicket: nextTicket,
            retryAfterSec: waitSec || 120,
          },
        }
      }
      if (c === 'timeExpire') {
        const nextTicket = buildSmsTicket(jar, ticket.lt, ticket.execution, ticket.landingUrl)
        return {
          code: 1001,
          msg: msg || '发送过于频繁，请稍后再试',
          data: {
            rateLimited: true,
            retryAfterSec: waitSec || 60,
            smsTicket: nextTicket,
          },
        }
      }
      // captchaError 或其他错误：自动刷新一张新图形验证码方便用户重输
      let freshImg = ''
      try {
        freshImg = await fetchCaptchaImage(jar, budget, ticket.landingUrl || CAS_LOGIN_PAGE)
      } catch (e) { /* 刷新失败不影响错误提示 */ }
      const nextTicket = buildSmsTicket(jar, ticket.lt, ticket.execution, ticket.landingUrl)
      return {
        code: -1,
        msg: msg || (c === 'captchaError' ? '图形验证码错误，请重新输入' : '短信验证码发送失败，请重试'),
        data: {
          captchaError: c === 'captchaError',
          captchaImage: freshImg,
          smsTicket: nextTicket,
        },
      }
    }

    if (action === 'smsLogin') {
      const mobile = String(ev.mobile || '').trim()
      const captcha = String(ev.captcha || '').trim()
      const dynamicCode = String(ev.dynamicCode || '').trim()
      if (!mobile) return { code: -1, msg: '请输入手机号或学号' }
      if (!captcha) return { code: -1, msg: '请输入图形验证码' }
      if (!dynamicCode) return { code: -1, msg: '请输入短信验证码' }
      const ticket = decryptMfaTicket(ev.smsTicket, MFA_TICKET_TTL, 'sms')
      if (!ticket || ticket.kind !== 'sms') {
        return { code: -1, msg: '验证码会话已过期，请刷新图形验证码重试' }
      }
      const jar = restoreJar(ticket.cookies, ticket.cookieEntries)
      const form = [
        'username=' + encodeURIComponent(mobile),
        'captcha=' + encodeURIComponent(captcha),
        'dynamicCode=' + encodeURIComponent(dynamicCode),
        '_eventId=submit',
        'cllt=dynamicLogin',
        'dllt=generalLogin',
        'lt=' + encodeURIComponent(ticket.lt || ''),
        'execution=' + encodeURIComponent(ticket.execution || 'e1s1'),
      ].join('&')
      const landed = await followRedirects(CAS_LOGIN_POST, {
        jar: jar,
        method: 'POST',
        data: form,
        budget: budget,
        timeoutMs: LOGIN_TIMEOUT,
        headers: {
          'User-Agent': UA,
          'Accept': HTML_ACCEPT,
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'Referer': ticket.landingUrl || CAS_LOGIN_PAGE,
        },
      })
      if (landed.status >= 500 || isGatewayBusyPage(landed)) {
        console.warn('[getSchedule] smsLogin POST 命中网关异常 ' + formatGatewayDiag(landed, { action: 'smsLogin' }))
        return {
          code: -1,
          msg: '统一认证网关短暂繁忙（HTTP ' + landed.status + '），请稍后重试',
        }
      }
      const body = typeof landed.data === 'string' ? landed.data : ''
      const errMsg = extractLoginError(body)

      // 极少数场景仍落入二次认证页：复用 MFA 发码与票据机制
      const reAuthPage = parseReAuthPage(body)
      if (reAuthPage) {
        budget.check()
        const sent = await sendMfaCode(jar, reAuthPage, budget)
        const mfaTicket = encryptMfaTicket({
          reAuthType: reAuthPage.reAuthType,
          isMultifactor: reAuthPage.isMultifactor,
          isSleepAccount: reAuthPage.isSleepAccount,
          service: reAuthPage.service,
          reAuthUserId: reAuthPage.reAuthUserId,
          cookies: cookieSnapshot(jar),
          cookieEntries: jar.toEntries(),
          issuedAt: Date.now(),
        })
        if (!sent.ok && !sent.rateLimited) {
          return { code: -1, msg: sent.msg }
        }
        const mfaData = {
          mfa: true,
          reAuthType: reAuthPage.reAuthType,
          isSleepAccount: reAuthPage.isSleepAccount,
          mfaTicket: mfaTicket,
          rateLimited: sent.rateLimited === true,
        }
        if (sent.rateLimited) mfaData.retryAfterSec = sent.retryAfterSec
        return {
          code: 1001,
          msg: sent.rateLimited
            ? '验证码发送过于频繁，请等待 ' + sent.retryAfterSec + ' 秒后点「重发」'
            : sent.hint,
          data: mfaData,
        }
      }

      if (looksLikeLoginForm(body) || errMsg) {
        const nextFields = parseLoginFields(body)
        let freshImg = ''
        try {
          freshImg = await fetchCaptchaImage(jar, budget, ticket.landingUrl || CAS_LOGIN_PAGE)
        } catch (e) { /* 刷新失败不影响错误提示 */ }
        const nextTicket = buildSmsTicket(
          jar,
          (nextFields && nextFields.lt) || ticket.lt,
          (nextFields && nextFields.execution) || ticket.execution,
          ticket.landingUrl
        )
        return {
          code: -1,
          msg: errMsg || '验证码错误或已过期，请重试',
          data: {
            captchaImage: freshImg,
            smsTicket: nextTicket,
          },
        }
      }

      const scope = ev.scope === 'current' ? 'current' : 'full'
      const verified = await verifyJwSession(jar, budget, { scope: scope }, false, {
        postHops: landed ? landed.hopTrail : [],
      })
      if (verified.ok) {
        return await fetchAndBuild(jar, budget, '', verified.schedulePayload || null, { scope: scope, skipGradeDetails: !!ev.skipGradeDetails })
      }
      return {
        code: -1,
        msg: verified.msg,
        data: { diag: verified.diag },
      }
    }

    return { code: -1, msg: '不支持的验证码操作：' + action }
  } catch (err) {
    const msg = safeMessage(err, '')
    console.error('[getSchedule] 验证码登录失败:', msg)
    return { code: -1, msg: msg }
  }
}

// ────────────────────────────── 空闲教室查询（N2155） ──────────────────────────────

/** 周次/节次位掩码计算：去重并校验 1..30 整数，sum(Math.pow(2, n - 1))，空数组返回 '' */
function calcBitmask(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return ''
  const seen = Object.create(null)
  let sum = 0
  for (let i = 0; i < arr.length; i++) {
    const n = parseInt(arr[i], 10)
    if (isNaN(n) || n < 1 || n > 30) continue
    if (seen[n]) continue
    seen[n] = true
    sum += Math.pow(2, n - 1)
  }
  return sum > 0 ? String(sum) : ''
}

function decodeHtmlText(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

/** 从 HTML 中解析指定 id/name 的 <select> 下拉选项（兼容属性含 >、空白与常见 cx 别名） */
function parseSelectOptions(html, key) {
  const src = String(html || '')
  const out = { options: [], defaultValue: '' }
  if (!src || !key) return out
  const k = String(key)
  const candidates = [k, k + '_cx', 'cx_' + k]
  if (k === 'lh') candidates.push('jxlh', 'lh_id')
  else if (k === 'cdlb_id') candidates.push('cdlb')
  else if (k === 'xqh_id') candidates.push('xqh')

  const selRe = /<select\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/select>/gi
  const allSelects = []
  let sm
  while ((sm = selRe.exec(src)) !== null) {
    allSelects.push({ attrs: sm[1] || '', inner: sm[2] || '' })
  }

  let matchedInner = null
  for (let c = 0; c < candidates.length && matchedInner === null; c++) {
    const esc = candidates[c].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const attrRe = new RegExp('(?:^|\\s)(?:id|name)\\s*=\\s*["\']?' + esc + '["\']?(?=[\\s>]|$)', 'i')
    for (let i = 0; i < allSelects.length; i++) {
      if (attrRe.test(allSelects[i].attrs)) {
        matchedInner = allSelects[i].inner
        break
      }
    }
  }
  if (matchedInner === null) return out

  const optRe = /<option\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)(?=<\/option>|<option\b|$)/gi
  let om
  while ((om = optRe.exec(matchedInner)) !== null) {
    const attrs = om[1] || ''
    const label = decodeHtmlText(om[2])
    const vm = /value\s*=\s*["']([^"']*)["']/i.exec(attrs) || /value\s*=\s*([^\s>]+)/i.exec(attrs)
    const val = vm ? vm[1].trim() : ''
    if (!label && !val) continue
    out.options.push({ value: val, label: label || val })
    if (/\bselected\b/i.test(attrs) && !out.defaultValue) {
      out.defaultValue = val
    }
  }
  if (!out.defaultValue && out.options.length > 0) {
    out.defaultValue = out.options[0].value
  }
  return out
}

function extractSelectKeys(html) {
  const src = String(html || '')
  const keys = []
  const selRe = /<select\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi
  let sm
  while ((sm = selRe.exec(src)) !== null) {
    const attrs = sm[1] || ''
    const idm = /(?:^|\s)id\s*=\s*["']?([^\s"'>]+)["']?/i.exec(attrs)
    const nm = /(?:^|\s)name\s*=\s*["']?([^\s"'>]+)["']?/i.exec(attrs)
    const tag = (idm ? idm[1] : '') + (nm && (!idm || nm[1] !== idm[1]) ? ('/' + nm[1]) : '')
    if (tag) keys.push(tag)
  }
  return keys
}

function ensureAllOption(list) {
  const arr = Array.isArray(list) ? list.slice() : []
  const hasAll = arr.some(function (o) { return o && o.value === '' })
  if (!hasAll) {
    arr.unshift({ value: '', label: '全部' })
  }
  return arr
}

/** 解析空教室元数据页 HTML，提取校区/楼号/场地类别/学年/学期下拉项及合理兜底 */
function parseRoomMetaHtml(html) {
  const c = parseSelectOptions(html, 'xqh_id')
  const b = parseSelectOptions(html, 'lh')
  const cat = parseSelectOptions(html, 'cdlb_id')
  const y = parseSelectOptions(html, 'xnm')
  const t = parseSelectOptions(html, 'xqm')

  const campuses = c.options.length > 0 ? c.options : [{ value: '1', label: '湖光校区' }]
  const buildings = ensureAllOption(b.options)
  const rawCats = ensureAllOption(cat.options)
  const categories = rawCats.length > 1
    ? rawCats
    : [{ value: '', label: '全部' }, { value: '01', label: '多媒体教室' }]
  const defaultCampus = c.defaultValue || (campuses[0] ? campuses[0].value : '1')
  const defaultCategory = cat.defaultValue || ''
  return {
    campuses: campuses,
    buildings: buildings,
    categories: categories,
    years: y.options,
    terms: t.options,
    defaultCampus: defaultCampus,
    defaultBuilding: b.defaultValue || '',
    defaultCategory: defaultCategory,
    defaultYear: y.defaultValue || '',
    defaultTerm: t.defaultValue || '',
  }
}

/** 仅按白名单提取空教室字段，严禁收录管理员姓名/联系方式，并脱敏备注中可能出现的 11 位手机号 */
function buildRoomsPayload(payload) {
  const raw = (payload && typeof payload === 'object') ? payload : {}
  const items = itemsOf(raw)
  const rooms = []
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (!it || typeof it !== 'object') continue
    const rawNote = String(it.cdbz || it.cdjybz || it.bz || '').trim()
    const cleanNote = /^[01]{8,}$/.test(rawNote) ? '' : rawNote
    const safeNote = cleanNote.replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '***')
    rooms.push({
      id: String(it.cd_id || it.cdbh || i),
      code: String(it.cdbh || ''),
      name: String(it.cdmc || it.cdbh || ''),
      campus: String(it.xqmc || it.xqhmc || ''),
      category: String(it.cdlbmc || ''),
      seats: parseInt(it.zws, 10) || 0,
      examSeats: parseInt(it.kszws1 != null ? it.kszws1 : it.kszws, 10) || 0,
      building: String(it.jxlmc || it.lhmc || it.lh || ''),
      note: safeNote,
    })
  }
  const totalCount = parseInt(raw.totalCount != null ? raw.totalCount : raw.totalResult, 10)
  const totalPage = parseInt(raw.totalPage, 10)
  const currentPage = parseInt(raw.currentPage, 10) || 1
  return {
    totalCount: isNaN(totalCount) ? rooms.length : totalCount,
    totalPage: isNaN(totalPage) ? (rooms.length > 0 ? 1 : 0) : totalPage,
    currentPage: currentPage,
    rooms: rooms,
  }
}

function isSessionExpiredError(err) {
  const msg = String((err && err.message) || err || '')
  return /403|302|登录态已失效|重定向|HTTP 901/.test(msg)
}

/** 拉取空教室元数据页，检查会话是否失效 */
async function fetchRoomMetaPage(jar, budget) {
  const res = await getPage(ENDPOINTS.roomIndex, jar, { Referer: WFW_REFERER }, budget, TIMEOUT)
  if (!res || res.status === 403 || (res.status >= 300 && res.status < 400) || res.status === 901) {
    return { expired: true, meta: null }
  }
  const html = typeof res.data === 'string' ? res.data : ''
  if (looksLikeLoginForm(html) || /authserver\/login/i.test(String(res.url || ''))) {
    return { expired: true, meta: null }
  }
  if (res.status !== 200) {
    return { expired: false, meta: null }
  }
  const meta = parseRoomMetaHtml(html)
  if (meta.campuses.length <= 1 || meta.buildings.length <= 1 || meta.categories.length <= 1) {
    console.warn('[getSchedule] roomMeta 选项偏少:', JSON.stringify({
      status: res.status,
      len: html.length,
      selects: extractSelectKeys(html),
      counts: { c: meta.campuses.length, b: meta.buildings.length, cat: meta.categories.length },
    }))
  }
  return { expired: false, meta: meta }
}

/** 空教室查询 action 处理：roomMeta / queryRooms */
async function handleRoomAction(action, ev) {
  const ticket = decryptMfaTicket(ev.sessionTicket, SESSION_TICKET_TTL, 'jwSession')
  if (!ticket || ticket.kind !== 'jwSession' || !Array.isArray(ticket.cookieEntries)) {
    return { code: 1002, msg: '教务会话已过期，请先重新登录或同步 Cookie' }
  }
  const jar = restoreJar(null, ticket.cookieEntries)
  const budget = createBudget(TOTAL_TIMEOUT)

  try {
    if (action === 'roomMeta') {
      const mRes = await withSilentRenewal(
        jar,
        budget,
        function () { return fetchRoomMetaPage(jar, budget) },
        function (r) { return !!(r && r.expired) }
      )
      if (mRes.expired) {
        return { code: 1002, msg: '教务会话已过期，请先重新登录或同步 Cookie' }
      }
      return {
        code: 0,
        msg: 'success',
        data: {
          meta: mRes.meta || parseRoomMetaHtml(''),
          sessionTicket: buildSessionTicket(jar),
        },
      }
    }

    if (action === 'queryRooms') {
      let meta = null
      if (ev.needMeta) {
        try {
          const mRes = await withSilentRenewal(
            jar,
            budget,
            function () { return fetchRoomMetaPage(jar, budget) },
            function (r) { return !!(r && r.expired) }
          )
          if (mRes.expired) {
            return { code: 1002, msg: '教务会话已过期，请先重新登录或同步 Cookie' }
          }
          meta = mRes.meta || parseRoomMetaHtml('')
        } catch (e) {
          if (isSessionExpiredError(e)) {
            return { code: 1002, msg: '教务会话已过期，请先重新登录或同步 Cookie' }
          }
          meta = parseRoomMetaHtml('')
        }
      }

      const zcd = Array.isArray(ev.weeks) ? calcBitmask(ev.weeks) : String(ev.zcd || '').trim()
      const jcd = Array.isArray(ev.sections) ? calcBitmask(ev.sections) : String(ev.jcd || '').trim()
      const xqj = Array.isArray(ev.days)
        ? ev.days.map(function (d) { return parseInt(d, 10) }).filter(function (n) { return n >= 1 && n <= 7 }).join(',')
        : String(ev.xqj || '').trim()

      if (!zcd || !jcd || !xqj) {
        return { code: -1, msg: '请至少选择周次、星期和节次后再查询' }
      }

      const defaultYear = String(build.CURRENT_TERM.xnmc || '').split('-')[0].slice(0, 4)
      const defaultTerm = XQM_CODE[parseInt(build.CURRENT_TERM.xqmc, 10)] || '3'
      const xnm = String(ev.xnm || (meta && meta.defaultYear) || defaultYear)
      const xqm = String(ev.xqm || (meta && meta.defaultTerm) || defaultTerm)
      const xqhId = String(ev.xqh_id != null ? ev.xqh_id : ((meta && meta.defaultCampus) || '1'))
      const cdlbId = String(ev.cdlb_id != null ? ev.cdlb_id : '')
      const lh = String(ev.lh != null ? ev.lh : '')
      const qszws = String(ev.qszws != null ? ev.qszws : '')
      const jszws = String(ev.jszws != null ? ev.jszws : '')
      const cdmc = String(ev.cdmc != null ? ev.cdmc : '').trim()
      const showCount = Math.min(200, Math.max(10, parseInt(ev.pageSize || ev.showCount, 10) || 50))
      const currentPage = Math.max(1, parseInt(ev.page || ev.currentPage, 10) || 1)

      const form = [
        'xqh_id=' + encodeURIComponent(xqhId),
        'xnm=' + encodeURIComponent(xnm),
        'xqm=' + encodeURIComponent(xqm),
        'cdlb_id=' + encodeURIComponent(cdlbId),
        'cdejlb_id=',
        'qszws=' + encodeURIComponent(qszws),
        'jszws=' + encodeURIComponent(jszws),
        'cdmc=' + encodeURIComponent(cdmc),
        'lh=' + encodeURIComponent(lh),
        'jyfs=0',
        'cdjylx=',
        'zcd=' + encodeURIComponent(zcd),
        'xqj=' + encodeURIComponent(xqj),
        'jcd=' + encodeURIComponent(jcd),
        '_search=false',
        'nd=' + Date.now(),
        'queryModel.showCount=' + showCount,
        'queryModel.currentPage=' + currentPage,
        'queryModel.sortName=cdbh',
        'queryModel.sortOrder=asc',
        'time=0',
      ].join('&')

      let payload
      try {
        payload = await withSilentRenewal(jar, budget, function () {
          return postJwJson(ENDPOINTS.emptyRooms, form, jar, budget)
        })
      } catch (e) {
        if (isSessionExpiredError(e)) {
          return { code: 1002, msg: '教务会话已过期，请先重新登录或同步 Cookie' }
        }
        throw e
      }
      const built = buildRoomsPayload(payload)
      const data = {
        totalCount: built.totalCount,
        totalPage: built.totalPage,
        currentPage: built.currentPage,
        rooms: built.rooms,
        sessionTicket: buildSessionTicket(jar),
      }
      if (meta) data.meta = meta
      return { code: 0, msg: 'success', data: data }
    }

    return { code: -1, msg: '不支持的空教室操作：' + action }
  } catch (err) {
    const msg = safeMessage(err, '')
    console.error('[getSchedule] 空教室查询失败:', msg)
    return { code: -1, msg: msg }
  } finally {
    logTiming(action, budget)
  }
}

/** 解析教务 N255076（学生选课学分及退课情况查询）HTML 页面，仅提取数值白名单，绝不返回原始文本或 PII */
function parseCreditProgressHtml(html) {
  const raw = String(html || '')
  const plain = raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/[０-９]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0) })
    .replace(/\s+/g, ' ')
    .trim()

  function matchNum(patterns) {
    for (let i = 0; i < patterns.length; i++) {
      const m = patterns[i].exec(plain)
      if (m && m[1] !== undefined) {
        const n = parseFloat(m[1])
        if (!isNaN(n) && n >= 0) return Math.round(n * 100) / 100
      }
    }
    return null
  }

  const requiredTotal = matchNum([
    /培养方案[^0-9]{0,20}(?:最低)?要求学分[是为：:\s]*(\d+(?:\.\d+)?)\s*分?/,
    /(?:计划要求总学分|要求总学分|毕业最低学分|最低要求学分|要求学分)[是为：:\s]*(\d+(?:\.\d+)?)\s*分?/,
    /毕业要求总?学分[是为：:\s]*(\d+(?:\.\d+)?)/,
  ])
  const innovationRequired = matchNum([
    /创新创业实践学分[^0-9]{0,16}(?:要求|需修)[^0-9]{0,8}(\d+(?:\.\d+)?)/,
    /创新创业[^0-9]{0,20}(?:要求|需修)[为是：:\s]*(\d+(?:\.\d+)?)/,
  ])
  const innovationEarned = matchNum([
    /创新创业实践学分[^。；\n]{0,40}已获得[^0-9]{0,8}(\d+(?:\.\d+)?)/,
    /已获得[^0-9]{0,12}(\d+(?:\.\d+)?)\s*(?:分|学分)[^。；\n]{0,16}创新创业/,
  ])
  const earnedTotal = matchNum([
    /(?:毕业总学分|累计已获|已获得总?学分|已修总?学分|已获得学分)[^0-9]{0,12}(\d+(?:\.\d+)?)\s*(?:分|学分)?/,
    /已获得[：:\s]*(\d+(?:\.\d+)?)\s*(?:分|学分)/,
  ])
  const selectedTotal = matchNum([
    /共选修了?\s*(\d+(?:\.\d+)?)\s*学?分/,
    /累计选修[：:\s]*(\d+(?:\.\d+)?)\s*学?分/,
  ])
  const publicElectiveRequired = matchNum([
    /(?:通识选修课?|公共选修课?|公选课?)[^0-9]{0,18}(?:最低)?(?:要求|应修|需修)[^0-9]{0,8}(\d+(?:\.\d+)?)/,
  ])

  return {
    source: 'N255076',
    requiredTotal: requiredTotal,
    earnedTotal: earnedTotal,
    selectedTotal: selectedTotal,
    publicElectiveRequired: publicElectiveRequired,
    innovationRequired: innovationRequired,
    innovationEarned: innovationEarned,
    fetchedAt: new Date().toISOString(),
  }
}

/** 解析正方 N105515（学业情况查询）教学执行计划学分树 JSON，仅提取数值白名单 */
function parseAcademicPlanJson(payload) {
  const list = Array.isArray(payload) ? payload : itemsOf(payload)
  let requiredTotal = null
  let earnedTotal = null
  let publicElectiveRequired = null
  let innovationRequired = null
  let innovationEarned = null

  function toCredit(v) {
    if (v === null || v === undefined || v === '') return null
    const n = parseFloat(v)
    return (!isNaN(n) && n >= 0) ? Math.round(n * 100) / 100 : null
  }

  for (let i = 0; i < list.length; i++) {
    const it = list[i]
    if (!it || typeof it !== 'object') continue
    const name = String(it.xfyqjd_mc || it.kclbmc || it.kcxzmc || it.mc || it.jdmc || '').trim()
    const req = toCredit(it.yqzxf !== undefined ? it.yqzxf : (it.xfyq !== undefined ? it.xfyq : it.zxf))
    const earned = toCredit(it.hdzxf !== undefined ? it.hdzxf : (it.yhxf !== undefined ? it.yhxf : it.yxzxf))
    if (!name) continue
    if (/毕业|总学分|培养方案|主修/.test(name) && req !== null && req > 0) {
      if (requiredTotal === null || req > requiredTotal) {
        requiredTotal = req
        if (earned !== null) earnedTotal = earned
      }
    }
    if (/通识选修|公共选修|公选/.test(name) && req !== null && req > 0) {
      if (publicElectiveRequired === null) publicElectiveRequired = req
    }
    if (/创新创业/.test(name)) {
      if (req !== null && innovationRequired === null) innovationRequired = req
      if (earned !== null && innovationEarned === null) innovationEarned = earned
    }
  }

  return {
    source: 'N105515',
    requiredTotal: requiredTotal,
    earnedTotal: earnedTotal,
    selectedTotal: null,
    publicElectiveRequired: publicElectiveRequired,
    innovationRequired: innovationRequired,
    innovationEarned: innovationEarned,
    itemCount: list.length,
    fetchedAt: new Date().toISOString(),
  }
}

async function getJwPageWith901(url, jar, budget) {
  let resp = await getPage(url, jar, { Referer: WFW_REFERER }, budget)
  if (resp && resp.status === 901) {
    await enterJwHome(jar, budget)
    resp = await getPage(url, jar, { Referer: WFW_REFERER }, budget)
  }
  return resp
}

/** 复用 7 天会话票据静默同步（current / full）或按学期拉取成绩分项明细（gradeDetail）或 N255076/N105515（creditProgress） */
async function handleSyncWithTicket(ev) {
  const ticket = decryptMfaTicket(ev.sessionTicket, SESSION_TICKET_TTL, 'jwSession')
  if (!ticket || ticket.kind !== 'jwSession' || !Array.isArray(ticket.cookieEntries)) {
    return { code: 1002, msg: '登录态已过期，请重新登录', data: null }
  }
  const jar = restoreJar(null, ticket.cookieEntries)
  const budget = createBudget(TOTAL_TIMEOUT)

  try {
    if (ev.scope === 'creditProgress') {
      let resp
      try {
        resp = await withSilentRenewal(
          jar,
          budget,
          function () { return getPage(ENDPOINTS.creditProgress, jar, { Referer: WFW_REFERER }, budget) },
          function (r) {
            if (!r) return false
            if (r.status === 403 || r.status === 901 || (r.status >= 300 && r.status < 400)) return true
            const h = String(r.data || '')
            const t = extractHtmlTitle(h)
            return looksLikeLoginForm(h) || /统一身份认证|用户登录/.test(t)
          }
        )
      } catch (e) {
        if (isSessionExpiredError(e)) {
          return { code: 1002, msg: '教务会话已过期，请重新登录', data: null }
        }
        throw e
      }
      const html = String((resp && resp.data) || '')
      const htmlTitle = extractHtmlTitle(html)
      if (looksLikeLoginForm(html) || /统一身份认证|用户登录/.test(htmlTitle)) {
        return { code: 1002, msg: '教务会话已过期，请重新登录', data: null }
      }
      const parsed = parseCreditProgressHtml(html)
      const apiHints = []
      const apiRe = /[\w/]*_cx[\w]*\.html/gi
      let am
      while ((am = apiRe.exec(html)) !== null && apiHints.length < 6) {
        if (apiHints.indexOf(am[0]) < 0) apiHints.push(am[0])
      }
      const diag = {
        n255076Status: resp ? resp.status : 0,
        n255076Len: html.length,
        n255076Apis: apiHints,
        n255076QueryStatus: 0,
        n255076QueryErr: '',
        n105515Status: 0,
        n105515Len: 0,
        n105515JsonCount: 0,
        n105515JsonErr: '',
      }
      const hitSources = []
      function hasAnyVal(p) {
        return !!(p && (p.requiredTotal !== null || p.earnedTotal !== null || p.selectedTotal !== null || p.publicElectiveRequired !== null || p.innovationRequired !== null))
      }
      if (hasAnyVal(parsed)) hitSources.push('N255076')

      function mergeCp(dst, src) {
        if (!src) return
        const fields = ['requiredTotal', 'earnedTotal', 'selectedTotal', 'publicElectiveRequired', 'innovationRequired', 'innovationEarned']
        for (let fi = 0; fi < fields.length; fi++) {
          const fk = fields[fi]
          if (dst[fk] === null && src[fk] !== null && src[fk] !== undefined) dst[fk] = src[fk]
        }
      }

      // Step B: N255076 AJAX Query
      if (parsed.requiredTotal === null || parsed.publicElectiveRequired === null) {
        try {
          const qPayload = await postJwJson(ENDPOINTS.creditProgressQuery, 'xnm=&xqm=&queryModel.showCount=200&queryModel.currentPage=1', jar, budget)
          diag.n255076QueryStatus = 200
          const qPlan = parseAcademicPlanJson(qPayload)
          const qText = parseCreditProgressHtml(typeof qPayload === 'string' ? qPayload : JSON.stringify(qPayload || {}))
          if (hasAnyVal(qPlan)) {
            mergeCp(parsed, qPlan)
            if (hitSources.indexOf('N255076') < 0) hitSources.push('N255076')
          }
          if (hasAnyVal(qText)) {
            mergeCp(parsed, qText)
            if (hitSources.indexOf('N255076') < 0) hitSources.push('N255076')
          }
        } catch (eq) {
          diag.n255076QueryErr = safeMessage(eq, '').slice(0, 60)
        }
      }

      // Step C: N105515 先页后树（先 GET 学业情况主页拿文本与 xfyqjd_id，再 POST 学分树 JSON）
      if (parsed.requiredTotal === null || parsed.publicElectiveRequired === null) {
        let xfyqjdId = ''
        try {
          const idxResp = await getJwPageWith901(ENDPOINTS.academicIndex, jar, budget)
          diag.n105515Status = idxResp ? idxResp.status : 0
          const idxHtml = String((idxResp && idxResp.data) || '')
          diag.n105515Len = idxHtml.length
          if (!looksLikeLoginForm(idxHtml)) {
            const xm1 = /id=["']xfyqjd_id["'][^>]*value=["']([^"']+)["']/i.exec(idxHtml)
              || /xfyqjd_id\s*[:=]\s*["']([^"']+)["']/i.exec(idxHtml)
            if (xm1 && xm1[1]) xfyqjdId = xm1[1].trim()
            const idxParsed = parseCreditProgressHtml(idxHtml)
            if (hasAnyVal(idxParsed)) {
              mergeCp(parsed, idxParsed)
              if (hitSources.indexOf('N105515') < 0) hitSources.push('N105515')
            }
          }
        } catch (e2) { /* 兜底页面失败不阻断 */ }

        try {
          const treeBody = xfyqjdId ? ('xfyqjd_id=' + encodeURIComponent(xfyqjdId)) : 'xnm=&xqm='
          const planPayload = await postJwJson(ENDPOINTS.academicPlanJson, treeBody, jar, budget)
          const planParsed = parseAcademicPlanJson(planPayload)
          diag.n105515JsonCount = planParsed.itemCount || 0
          if (hasAnyVal(planParsed)) {
            mergeCp(parsed, planParsed)
            if (hitSources.indexOf('N105515') < 0) hitSources.push('N105515')
          }
        } catch (e1) {
          diag.n105515JsonErr = safeMessage(e1, '').slice(0, 60)
        }

        if (parsed.requiredTotal === null) {
          try {
            const idxQPayload = await postJwJson(ENDPOINTS.academicIndexQuery, 'xnm=&xqm=&queryModel.showCount=200&queryModel.currentPage=1', jar, budget)
            const idxQParsed = parseAcademicPlanJson(idxQPayload)
            if (hasAnyVal(idxQParsed)) {
              mergeCp(parsed, idxQParsed)
              if (hitSources.indexOf('N105515') < 0) hitSources.push('N105515')
            }
          } catch (e3) { /* 忽略 */ }
        }
      }

      parsed.source = hitSources.length > 0 ? hitSources.join('+') : 'N255076'
      diag.hasAny = hasAnyVal(parsed)
      console.log('[getSchedule] creditProgress:', JSON.stringify(diag))

      return {
        code: 0,
        msg: 'ok',
        data: {
          creditProgress: parsed,
          diag: diag,
          sessionTicket: buildSessionTicket(jar),
        },
      }
    }

    if (ev.scope === 'gradeDetail') {
      const yearStr = String(ev.yearText || '').trim()
      const xnm = yearStr.split('-')[0].slice(0, 4)
      const xqm = XQM_CODE[parseInt(ev.term, 10)] || ''
      if (!/^\d{4}$/.test(xnm) || !xqm) {
        return { code: -1, msg: '缺少有效的学年或学期参数', data: null }
      }
      const queryBody = 'xnm=' + encodeURIComponent(xnm)
        + '&xqm=' + encodeURIComponent(xqm)
        + '&queryModel.showCount=1000&queryModel.currentPage=1'
      let payload
      try {
        payload = await withSilentRenewal(jar, budget, function () {
          return postJwJson(ENDPOINTS.grades, queryBody, jar, budget)
        })
      } catch (e) {
        if (isSessionExpiredError(e)) {
          return { code: 1002, msg: '教务会话已过期，请重新登录', data: null }
        }
        throw e
      }
      const rawGrades = itemsOf(payload)
      if (rawGrades.length > 0) {
        await fetchGradeDetails(rawGrades, jar, budget)
      }
      const builtGrades = build.buildGrades(rawGrades)
      return {
        code: 0,
        msg: 'ok',
        data: {
          courses: (builtGrades && builtGrades.courses) || [],
          sessionTicket: buildSessionTicket(jar),
        },
      }
    }

    const scope = ev.scope === 'current' ? 'current' : 'full'
    const skipGradeDetails = !!ev.skipGradeDetails
    return await withSilentRenewal(jar, budget, function () {
      return fetchAndBuild(jar, budget, '', null, {
        scope: scope,
        skipGradeDetails: skipGradeDetails,
        parallelAll: true,
      })
    })
  } catch (err) {
    if (isSessionExpiredError(err)) {
      return { code: 1002, msg: '教务会话已过期，请重新登录', data: null }
    }
    const msg = safeMessage(err, '')
    console.error('[getSchedule] 票据同步失败:', msg)
    return { code: -1, msg: msg, data: null }
  } finally {
    logTiming('syncWithTicket:' + (ev.scope || 'full'), budget)
  }
}

async function main(event, context) {
  build.refreshSemester()
  _activeMainCount++
  try {
    const ev = event || {}
    // 入参以 {action:'sync'} 为准；兼容只传 {kind:'schedule'} 的旧调用（仍返回全量四类，前端自取所需键）
    const action = ev.action || 'sync'
    const username = String(ev.username || '').trim()
    const password = String(ev.password || '')

    // Cookie 导入同步：跳过 CAS 登录，直接用用户粘贴的 Cookie 抓取（见 cookie_sync.js）
    if (action === 'syncCookie') {
      return await require('./cookie_sync.js').handle(ev, {
        postJwJson: postJwJson, itemsOf: itemsOf, ENDPOINTS: ENDPOINTS, QUERY_BODY: QUERY_BODY,
        ELECTIVES_BODY: ELECTIVES_BODY, CUR_QUERY_BODY: currentQueryBody(false), CUR_ELECTIVES_BODY: currentQueryBody(true),
        build: build, createBudget: createBudget, timedStep: timedStep, logTiming: logTiming,
        TOTAL_TIMEOUT: TOTAL_TIMEOUT, createJar: createJar, fetchTermInfo: fetchTermInfo,
        fetchGradeDetails: fetchGradeDetails, buildSessionTicket: buildSessionTicket,
      })
    }

    // 会话票据静默同步（current / full / gradeDetail / creditProgress）
    if (action === 'syncWithTicket') {
      return await handleSyncWithTicket(ev)
    }

    // 空闲教室实时查询（N2155）：roomMeta / queryRooms
    if (action === 'roomMeta' || action === 'queryRooms') {
      return await handleRoomAction(action, ev)
    }

    // 验证码登录三段式：smsInit / smsSend / smsLogin
    if (action === 'smsInit' || action === 'smsSend' || action === 'smsLogin') {
      return await handleSmsAction(action, ev)
    }

    // 二次认证三段式：prelogin / mfaLogin / resendMfa
    if (action === 'prelogin' || action === 'mfaLogin' || action === 'resendMfa') {
      return await handleMfaAction(action, ev, username, password)
    }

    if (action !== 'sync') {
      return { code: -1, msg: '不支持的操作：' + action + '（当前仅支持 sync/syncWithTicket/prelogin/mfaLogin/resendMfa/smsInit/smsSend/smsLogin/roomMeta/queryRooms）' }
    }
    if (!username || !password) {
      // 兼容旧前端只传 {kind} 的调用：给出可操作提示，而不是含糊的「失败」
      return { code: -1, msg: '缺少账号密码：请在「登录教务」页输入学号与密码后同步' }
    }

    // 总时长护栏：平台 60s 硬杀之前，先自己抛可读错误（见 createBudget）
    const budget = createBudget(TOTAL_TIMEOUT)
    const scope = ev.scope === 'current' ? 'current' : 'full'
    const skipGradeDetails = !!ev.skipGradeDetails
    try {
      // 1~4. 服务端 CAS 登录
      const login = await timedStep(budget, 'casLogin', function () {
        return casLogin(username, password, budget, null, 0, { scope: scope })
      })
      budget.check()
      if (!login.ok) {
        // diag 只含落地页结构特征，绝不带账号/密码/cookie 值
        return login.diag
          ? { code: -1, msg: login.message, data: { diag: login.diag } }
          : { code: -1, msg: login.message }
      }

      // 5~6. 抓三端点 + 构建四类数据（与 mfaLogin 共用 fetchAndBuild，不复制两份）
      return await fetchAndBuild(login.jar, budget, password, login.schedulePayload, {
        scope: scope,
        skipGradeDetails: skipGradeDetails,
      })
    } catch (err) {
      const msg = safeMessage(err, password) // 兜底脱敏：即使异常文本意外夹带密码也不会外泄
      console.error('[getSchedule] 失败:', msg) // 只打错误信息，绝不打账号密码
      return { code: -1, msg: msg }
    } finally {
      logTiming('sync', budget)
    }
  } finally {
    _activeMainCount = Math.max(0, _activeMainCount - 1)
    releaseKeepAliveAgents()
  }
}

// 供本地纯函数测试 require（云函数运行时不会用到这些导出）
exports._internal = {
  aesEncrypt: aesEncrypt,
  encryptPassword: encryptPassword,
  randomString: randomString,
  parseLoginFields: parseLoginFields,
  extractLoginError: extractLoginError,
  looksLikeLoginForm: looksLikeLoginForm,
  parseJsonBody: parseJsonBody,
  parseGradeDetailHtml: parseGradeDetailHtml,
  fetchGradeDetails: fetchGradeDetails,
  itemsOf: itemsOf,
  normalizeStartDate: normalizeStartDate,
  fetchTermInfo: fetchTermInfo,
  TERM_BODY: currentTermBody(),
  CUR_QUERY_BODY: currentQueryBody(false),
  CUR_ELECTIVES_BODY: currentQueryBody(true),
  handleSyncWithTicket: handleSyncWithTicket,
  createJar: createJar,
  resolveUrl: resolveUrl,
  safeMessage: safeMessage,
  createBudget: createBudget,
  TOTAL_TIMEOUT: TOTAL_TIMEOUT,
  MFA_TIMEOUT: MFA_TIMEOUT,
  LOGIN_TIMEOUT: LOGIN_TIMEOUT,
  AES_CHARS: AES_CHARS,
  // MFA
  parseReAuthPage: parseReAuthPage,
  postForm: postForm,
  sendMfaCode: sendMfaCode,
  submitMfaCode: submitMfaCode,
  encryptMfaTicket: encryptMfaTicket,
  decryptMfaTicket: decryptMfaTicket,
  cookieSnapshot: cookieSnapshot,
  restoreJar: restoreJar,
  fetchAndBuild: fetchAndBuild,
  handleMfaAction: handleMfaAction,
  handleSmsAction: handleSmsAction,
  enterJwHome: enterJwHome,
  detectJwBlockMessage: detectJwBlockMessage,
  buildLandingDiag: buildLandingDiag,
  AUTH_CODE_TYPE_MAP: AUTH_CODE_TYPE_MAP,
  REAUTH_TYPE_NAMES: REAUTH_TYPE_NAMES,
  MFA_TICKET_TTL: MFA_TICKET_TTL,
  SESSION_TICKET_TTL: SESSION_TICKET_TTL,
  buildSessionTicket: buildSessionTicket,
  calcBitmask: calcBitmask,
  parseSelectOptions: parseSelectOptions,
  parseRoomMetaHtml: parseRoomMetaHtml,
  buildRoomsPayload: buildRoomsPayload,
  handleRoomAction: handleRoomAction,
  parseCreditProgressHtml: parseCreditProgressHtml,
  parseAcademicPlanJson: parseAcademicPlanJson,
  silentRenewJwSession: silentRenewJwSession,
  renewJwViaCas: renewJwViaCas,
  withSilentRenewal: withSilentRenewal,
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
    return await security.run(id, () => main(event, context))
  } catch (err) {
    // 不向客户端和日志透传 SDK 异常里的请求参数、密钥和身份。
    console.warn('[getSchedule] 安全配置或执行异常')
    return { code: -1, msg: '云函数安全配置或请求失败' }
  }
}
