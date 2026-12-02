// utils/request.js —— wx.request 的 Promise 封装 + 兜底式 302 处理
//
// 重要事实（探测确认）：
// 1. wx.request 默认自动跟随 302；中间 hop 的 Set-Cookie 拿不到，但 wfw 网关
//    在最终响应上一次性下发全部 cookie（route/JSESSIONID/WFWSESSID 合并单行），
//    所以常规链路直接用最终响应喂 cookie 罐即可。
// 2. wx.request 没有正式的 redirect 参数——传未知参数在开发者工具实测异常
//    （疑似 404），绝不传。
// 3. 兜底：万一某跳没被自动跟随（statusCode 3xx + Location 头可见），
//    requestFollow 自己逐跳跟踪，每跳 Set-Cookie 都入罐。

var cookie = require('./cookie.js')

/** 单跳请求：resolve {statusCode, header, data(文本或对象)} */
function rawOnce(options) {
  return new Promise(function (resolve, reject) {
    wx.request({
      url: options.url,
      method: options.method || 'GET',
      data: options.data,
      header: options.header || {},
      responseType: options.responseType || 'text',
      dataType: options.dataType || 'json', // json 时自动 JSON.parse（失败保留原文）
      // wx.request 默认超时 60s，失败时用户白等一分钟；15s 足够教务接口响应
      timeout: 15000,
      success: resolve,
      fail: function (err) {
        reject(new Error('网络请求失败: ' + ((err && err.errMsg) || 'unknown')))
      },
    })
  })
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms) })
}

/**
 * 请求 + 兜底 302 跟踪（最多 10 跳）。
 * 返回最终响应 {statusCode, header, data, hops}，全程 cookie 已入罐。
 * 正常情况 wx 自动跟随 302，这里直接拿到最终 200；
 * 只有未被跟随的 3xx + Location 才会进入手动逐跳。
 */
function requestFollow(options) {
  var url = options.url
  var hops = 0
  var current = options

  function step() {
    var headers = current.header || {}
    var ck = cookie.exportHeader()
    if (ck) headers['Cookie'] = ck
    return rawOnce({
      url: url,
      method: current.method || 'GET',
      data: current.data,
      header: headers,
      responseType: current.responseType || 'text',
      dataType: current.dataType,
    }).then(function (res) {
      cookie.updateFromHeader(res.header)
      hops++
      if (hops > 10) {
        throw new Error('重定向次数过多(>10)，登录链异常')
      }
      var loc = res.header && (res.header.Location || res.header.location)
      if (res.statusCode >= 300 && res.statusCode < 400 && loc) {
        // 未被自动跟随的 3xx：手动跳
        url = resolveUrl(url, loc)
        current = { method: 'GET', header: {} } // 302 后按 GET 继续（body 不复用）
        return sleep(50).then(step)
      }
      return { statusCode: res.statusCode, header: res.header, data: res.data, hops: hops }
    })
  }
  return step()
}

/** 相对 Location → 绝对 URL（同源拼接；wfw 域内相对路径一律按 wfw 根算） */
function resolveUrl(base, loc) {
  var l = String(loc || '').trim()
  if (/^https?:\/\//i.test(l)) return l
  var m = /^(https?:\/\/[^\/]+)/i.exec(base)
  var origin = m ? m[1] : ''
  if (l.charAt(0) === '/') return origin + l
  // 相对当前路径
  var basePath = base.split('?')[0]
  var idx = basePath.lastIndexOf('/')
  return basePath.slice(0, idx + 1) + l
}

module.exports = {
  rawOnce: rawOnce,
  requestFollow: requestFollow,
  resolveUrl: resolveUrl,
}
