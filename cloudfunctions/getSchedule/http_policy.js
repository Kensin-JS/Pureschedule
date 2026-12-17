'use strict'
const security = require('./security')
// Apply before every upstream request, including each manually followed redirect.
function configure(cfg, cap) {
  security.validateUrl(cfg.url)
  cfg.maxContentLength = 4 * 1024 * 1024
  cfg.maxBodyLength = 1024 * 1024
  cfg.maxRedirects = 0
  const state = security.state()
  if (state) {
    const left = state.deadline - Date.now() - 500
    if (left <= 0) throw new Error('请求预算已耗尽')
    cfg.timeout = Math.min(cfg.timeout || cap, left)
  }
  return cfg
}
module.exports = { configure }
