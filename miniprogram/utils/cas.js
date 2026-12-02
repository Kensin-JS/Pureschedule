// utils/cas.js —— CAS 统一认证登录流程（wfw.gdou.edu.cn 域内收敛）
//
// 流程（探测子代理 2026-11-30 实测结论）：
//   1. openLoginSession: GET /authserver/login?type=userNameLogin
//      → 200 表单页，提取隐藏域 pwdEncryptSalt（每次随机 16 位）/ execution（e1s1）/ lt（空）
//   2. checkNeedCaptcha: GET /authserver/checkNeedCaptcha.htl?username={学号} → {"isNeed":false} 免验证码
//      true 时 GET /authserver/getCaptcha.htl?{timestamp} → image/jpeg（转 base64 给页面 <image>）
//   3. login: POST /authserver/login
//      字段 username / password(AES) / captcha(可选) / _eventId=submit / cllt=userNameLogin
//           / dllt=generalLogin / lt / execution / pwdEncryptSalt
//      成功 → 302 ticket 链（wx/本封装手动跟随）→ 最终 200；cookie 罐拿到 WFWSESSID(Path=/)
//   4. 验证登录态：GET 教务数据端点不再 403/CAS 页即成功（用 /authserver/login 自身 200+无
//      "cas登录错误" 提示判定提交结果；另用 checkNeedCaptcha 错误次数为 0 辅助）
//
// 密码只在内存传递，绝不落 storage、绝不打 console。

var request = require('./request.js')
var cookie = require('./cookie.js')
var aes = require('./aes.js')

var CAS_BASE = 'https://wfw.gdou.edu.cn/authserver'
var LOGIN_URL = CAS_BASE + '/login?type=userNameLogin'
var CHECK_CAPTCHA_URL = CAS_BASE + '/checkNeedCaptcha.htl?username='
var GET_CAPTCHA_URL = CAS_BASE + '/getCaptcha.htl?ts='

/** 从 CAS 表单 HTML 提取隐藏域：name=id / execution / lt / pwdEncryptSalt */
function extractHiddenFields(html) {
  var fields = {}
  var re = /<input[^>]*type=["']?hidden["']?[^>]*>/gi
  var m
  while ((m = re.exec(String(html || ''))) !== null) {
    var tag = m[0]
    // name 和 id 都尝试取（pwdEncryptSalt 只有 id 没有 name）
    var nameM = /name=["']([^"']*)["']/i.exec(tag) || /id=["']([^"']*)["']/i.exec(tag)
    var valueM = /value=["']([^"']*)["']/i.exec(tag)
    if (nameM && nameM[1]) {
      fields[nameM[1]] = valueM ? valueM[1] : ''
    }
  }
  // 兜底：value 在 name 前面的写法
  if (!fields.execution || !fields.pwdEncryptSalt) {
    var re2 = /<input[^>]*value=["']([^"']*)["'][^>]*name=["'](id|execution|lt|pwdEncryptSalt)["'][^>]*>/gi
    while ((m = re2.exec(String(html || ''))) !== null) {
      if (!fields[m[2]]) fields[m[2]] = m[1]
    }
  }
  // 二次兜底：id 在前 value 在后（pwdEncryptSalt 的实测写法）
  if (!fields.pwdEncryptSalt) {
    var re3 = /id=["']pwdEncryptSalt["'][^>]*value=["']([^"']*)["']/i.exec(String(html || ''))
    if (re3) fields.pwdEncryptSalt = re3[1]
  }
  return fields
}

/** 打开登录会话：取 salt/execution/lt（顺带把下发 cookie 入罐） */
function openLoginSession() {
  return request.requestFollow({ url: LOGIN_URL, method: 'GET' }).then(function (res) {
    if (res.statusCode !== 200 || typeof res.data !== 'string') {
      throw new Error('登录页加载失败(HTTP ' + res.statusCode + ')')
    }
    var fields = extractHiddenFields(res.data)
    if (!fields.pwdEncryptSalt) {
      throw new Error('登录页解析失败：未取到 pwdEncryptSalt')
    }
    return {
      salt: fields.pwdEncryptSalt,
      execution: fields.execution || 'e1s1',
      lt: fields.lt || '',
    }
  })
}

/** 是否需要验证码 → {isNeed:bool} */
function checkNeedCaptcha(username) {
  return request.requestFollow({ url: CHECK_CAPTCHA_URL + encodeURIComponent(username), method: 'GET' })
    .then(function (res) {
      var need = false
      if (res.data && typeof res.data === 'object') need = !!res.data.isNeed
      else if (typeof res.data === 'string') need = /"isNeed"\s*:\s*true/i.test(res.data)
      return { isNeed: need, statusCode: res.statusCode }
    })
}

/** 拉验证码图 → base64 dataURL（页面 <image src> 直接用） */
function fetchCaptcha() {
  var url = GET_CAPTCHA_URL + Date.now()
  return request.requestFollow({
    url: url,
    method: 'GET',
    responseType: 'arraybuffer',
    dataType: 'text', // 别让框架把二进制当 JSON 处理
  }).then(function (res) {
    if (res.statusCode !== 200) throw new Error('验证码获取失败(HTTP ' + res.statusCode + ')')
    var buf = res.data
    var base64 = arrayBufferToBase64(buf)
    return 'data:image/jpeg;base64,' + base64
  })
}

/** arraybuffer → base64（wx 有原生 API，Node stub 也有） */
function arrayBufferToBase64(buf) {
  if (typeof wx !== 'undefined' && wx.arrayBufferToBase64) {
    return wx.arrayBufferToBase64(buf)
  }
  // Node 兜底（测试环境）
  if (typeof Buffer !== 'undefined') return Buffer.from(buf).toString('base64')
  throw new Error('无 base64 编码能力')
}

/**
 * 提交登录。
 * 成功判定：提交后跟随 302 链最终落地页不再是「输入密码的登录表单」，且 cookie 罐有 WFWSESSID。
 * 返回 {ok, message, landedUrl}
 */
function login(username, password, captcha) {
  if (!username || !password) {
    return Promise.reject(new Error('请输入账号和密码'))
  }
  return openLoginSession().then(function (fields) {
    var pwd = aes.encryptPassword(password, fields.salt)
    var form = [
      'username=' + encodeURIComponent(username),
      'password=' + encodeURIComponent(pwd),
      '_eventId=submit',
      'cllt=userNameLogin',
      'dllt=generalLogin',
      'lt=' + encodeURIComponent(fields.lt || ''),
      'execution=' + encodeURIComponent(fields.execution || ''),
      'pwdEncryptSalt=' + encodeURIComponent(fields.salt),
    ]
    if (captcha) form.push('captcha=' + encodeURIComponent(captcha))
    return request.requestFollow({
      url: CAS_BASE + '/login',
      method: 'POST',
      header: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-requested-with': 'XMLHttpRequest',
        'referer': CAS_BASE + '/login?service=placeholder', // 部分网关校验 referer
      },
      data: form.join('&'),
      dataType: 'text',
    }).then(function (res) {
      var body = typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
      var hasForm = /pwdEncryptSalt/.test(body) && /name=["']?password/.test(body)
      var errMsg = null
      var em = /id=["']?msg["']?[^>]*>([^<]+)/i.exec(body) || /class=["']?auth_error[^>]*>([^<]+)/i.exec(body)
      if (em) errMsg = em[1].trim()
      var ok = !hasForm && cookie.has('WFWSESSID') && !errMsg
      return {
        ok: ok,
        message: ok ? '登录成功' : (errMsg || (hasForm ? '账号或密码错误' : '登录失败，请重试')),
        landedUrl: res.statusCode,
        statusCode: res.statusCode,
      }
    })
  })
}

/** 是否已有可用登录态（cookie 罐 7 天内 + 有 WFWSESSID） */
function hasLogin() {
  return cookie.hasSession()
}

/** 退出：清 cookie 罐 */
function logout() {
  cookie.clear()
}

module.exports = {
  openLoginSession: openLoginSession,
  checkNeedCaptcha: checkNeedCaptcha,
  fetchCaptcha: fetchCaptcha,
  login: login,
  hasLogin: hasLogin,
  logout: logout,
  extractHiddenFields: extractHiddenFields,
}
