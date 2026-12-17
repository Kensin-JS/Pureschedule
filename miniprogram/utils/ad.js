var clientConfig = require('../config.local.js')
// utils/ad.js —— 全站广告位配置与激励视频控制器（严格 ES5）
//
// 注意事项（微信官方文档约束）：
// 1. wx.createRewardedVideoAd 在小程序端是页面内单例，禁止跨页面复用。
//    请使用 createRewardedController() 在页面 onLoad 初始化、onUnload 销毁。
// 2. 同一激励视频实例只能绑定一次 onLoad / onError / onClose 监听，避免重复回调。
// 3. Banner 广告无填充（1004）或加载失败时不要用 wx:if 移除 <ad> 节点，只收起外层装饰容器。

var BANNER_UNIT_ID = clientConfig.BANNER_UNIT_ID // 「设置」页底部 Banner 广告位 ID
var WALLPAPER_REWARDED_UNIT_ID = clientConfig.WALLPAPER_REWARDED_UNIT_ID
var SUPPORT_REWARDED_UNIT_ID = clientConfig.SUPPORT_REWARDED_UNIT_ID // 「关于 → 支持开发者」自愿激励视频广告位 ID（可按需替换为独立广告位）

var CREDIT_KEY_PREFIX = 'ad_reward_credit_'
var CREDIT_TTL_MS = 24 * 60 * 60 * 1000

function isValidUnitId(id) {
  return typeof id === 'string' && id.indexOf('adunit-') === 0 && id.length > 7
}

function creditStorageKey(featureKey) {
  return CREDIT_KEY_PREFIX + String(featureKey || 'default')
}

function hasPendingCredit(featureKey) {
  if (typeof wx === 'undefined' || typeof wx.getStorageSync !== 'function') return false
  try {
    var rec = wx.getStorageSync(creditStorageKey(featureKey))
    if (!rec || typeof rec.grantedAt !== 'number') return false
    if (Date.now() - rec.grantedAt > CREDIT_TTL_MS) {
      consumePendingCredit(featureKey)
      return false
    }
    return true
  } catch (e) {
    return false
  }
}

function grantPendingCredit(featureKey) {
  if (typeof wx === 'undefined' || typeof wx.setStorageSync !== 'function') return
  try {
    wx.setStorageSync(creditStorageKey(featureKey), {
      grantedAt: Date.now(),
    })
  } catch (e) { /* 忽略存储异常 */ }
}

function consumePendingCredit(featureKey) {
  if (typeof wx === 'undefined' || typeof wx.removeStorageSync !== 'function') return
  try {
    wx.removeStorageSync(creditStorageKey(featureKey))
  } catch (e) { /* 忽略存储异常 */ }
}

/**
 * 创建页面级激励视频广告控制器（在页面 onLoad 调用 init()，onUnload 调用 destroy()）
 */
function createRewardedController(options) {
  var opts = options || {}
  var adUnitId = opts.adUnitId || ''
  var videoAd = null
  var destroyed = false
  var busy = false
  var pendingSession = null
  var lastError = null

  var onLoadHandler = function () {
    lastError = null
  }

  var onErrorHandler = function (err) {
    lastError = err || { errMsg: 'ad error' }
  }

  var onCloseHandler = function (res) {
    var session = pendingSession
    pendingSession = null
    busy = false
    if (!session || destroyed) return
    if (res && res.isEnded) {
      if (session.featureKey) {
        grantPendingCredit(session.featureKey)
      }
      if (typeof session.onProceed === 'function') {
        session.onProceed({ source: 'rewarded' })
      }
      return
    }
    if (typeof wx !== 'undefined' && typeof wx.showToast === 'function') {
      wx.showToast({ title: session.notEndedText || '完整观看广告后即可继续', icon: 'none' })
    }
    if (typeof session.onNotEnded === 'function') {
      session.onNotEnded(res)
    }
  }

  function init() {
    destroyed = false
    if (!isValidUnitId(adUnitId)) return
    if (typeof wx === 'undefined' || typeof wx.createRewardedVideoAd !== 'function') return
    try {
      videoAd = wx.createRewardedVideoAd({ adUnitId: adUnitId })
      if (!videoAd) return
      if (typeof videoAd.onLoad === 'function') videoAd.onLoad(onLoadHandler)
      if (typeof videoAd.onError === 'function') videoAd.onError(onErrorHandler)
      if (typeof videoAd.onClose === 'function') videoAd.onClose(onCloseHandler)
    } catch (e) {
      videoAd = null
      lastError = e
    }
  }

  function destroy() {
    destroyed = true
    pendingSession = null
    busy = false
    if (!videoAd) return
    try {
      if (typeof videoAd.offLoad === 'function') videoAd.offLoad(onLoadHandler)
      if (typeof videoAd.offError === 'function') videoAd.offError(onErrorHandler)
      if (typeof videoAd.offClose === 'function') videoAd.offClose(onCloseHandler)
      if (typeof videoAd.destroy === 'function') videoAd.destroy()
    } catch (e) { /* 忽略清理异常 */ }
    videoAd = null
  }

  function allowFallback(session, reason, err) {
    pendingSession = null
    busy = false
    if (destroyed) return
    if (typeof wx !== 'undefined' && typeof wx.showToast === 'function') {
      wx.showToast({
        title: session.fallbackToast || '暂无可用广告，本次已临时放行',
        icon: 'none',
      })
    }
    if (typeof session.onProceed === 'function') {
      session.onProceed({
        source: 'fallback',
        reason: reason || 'no_ad',
        err: err || lastError || null,
      })
    }
  }

  function showVideoAd(session) {
    if (!videoAd) {
      allowFallback(session, 'unsupported', lastError)
      return
    }
    pendingSession = session
    try {
      var showPromise = videoAd.show()
      if (!showPromise || typeof showPromise.catch !== 'function') {
        return
      }
      showPromise.catch(function () {
        if (destroyed) return
        if (typeof videoAd.load !== 'function') {
          allowFallback(session, 'load_missing', lastError)
          return
        }
        videoAd.load()
          .then(function () {
            if (destroyed) return
            return videoAd.show()
          })
          .catch(function (err) {
            allowFallback(session, 'ad_unavailable', err)
          })
      })
    } catch (e) {
      allowFallback(session, 'show_exception', e)
    }
  }

  /**
   * 每次操作需看广告解锁，支持：
   * 1. 若有未消费的补偿凭证（如上次看完广告但保存权限被拒/取消），直接放行不重看；
   * 2. 弹出说明弹窗，用户确认后再拉起激励视频；
   * 3. 若无合适广告（如 1004）或基础库/拉取失败，临时放行不阻断使用。
   */
  function requestUnlock(cfg) {
    var session = cfg || {}
    if (destroyed || busy) return
    var featureKey = session.featureKey || ''

    if (featureKey && hasPendingCredit(featureKey)) {
      if (typeof session.onProceed === 'function') {
        session.onProceed({ source: 'credit' })
      }
      return
    }

    if (typeof wx === 'undefined' || typeof wx.showModal !== 'function') {
      showVideoAd(session)
      return
    }

    busy = true
    wx.showModal({
      title: session.modalTitle || '观看广告解锁',
      content: session.modalContent || '观看一段简短激励视频即可解锁本次操作，感谢支持小程序持续维护。',
      confirmText: session.confirmText || '看广告解锁',
      cancelText: session.cancelText || '暂不',
      success: function (res) {
        if (destroyed) {
          busy = false
          return
        }
        if (!res || !res.confirm) {
          busy = false
          if (typeof session.onCancel === 'function') session.onCancel()
          return
        }
        showVideoAd(session)
      },
      fail: function () {
        busy = false
        if (typeof session.onCancel === 'function') session.onCancel()
      },
    })
  }

  return {
    init: init,
    destroy: destroy,
    requestUnlock: requestUnlock,
  }
}

module.exports = {
  BANNER_UNIT_ID: BANNER_UNIT_ID,
  WALLPAPER_REWARDED_UNIT_ID: WALLPAPER_REWARDED_UNIT_ID,
  SUPPORT_REWARDED_UNIT_ID: SUPPORT_REWARDED_UNIT_ID,
  isValidUnitId: isValidUnitId,
  hasPendingCredit: hasPendingCredit,
  grantPendingCredit: grantPendingCredit,
  consumePendingCredit: consumePendingCredit,
  createRewardedController: createRewardedController,
}
