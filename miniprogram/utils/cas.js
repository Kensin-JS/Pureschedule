// utils/cas.js —— 本地 CAS 会话状态辅助（登录已迁至云函数 getSchedule，仅保留会话查询与清理）

var cookie = require('./cookie.js')

/** 是否已有可用登录态（cookie 罐 7 天内 + 有 WFWSESSID） */
function hasLogin() {
  return cookie.hasSession()
}

/** 退出：清 cookie 罐 */
function logout() {
  cookie.clear()
}

module.exports = {
  hasLogin: hasLogin,
  logout: logout,
}
