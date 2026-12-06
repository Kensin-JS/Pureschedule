// pages/about/about.js —— 关于页（严格 ES5）
var cl = require('../../utils/changelog.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')
var ad = require('../../utils/ad.js')
var FEEDBACK_EMAIL = 'invaidjiang@gmail.com'

function resolveVersionText() {
  var base = cl.VERSION_TAG
  try {
    if (typeof wx !== 'undefined' && typeof wx.getAccountInfoSync === 'function') {
      var info = wx.getAccountInfoSync()
      var mp = info && info.miniProgram
      if (mp && mp.envVersion === 'develop') {
        return base + ' · 开发版'
      }
      if (mp && mp.envVersion === 'trial') {
        return base + ' · 体验版'
      }
    }
  } catch (e) {
    /* 容错回退 */
  }
  return base
}

function compareSemver(a, b) {
  var pa = String(a || '').split('.')
  var pb = String(b || '').split('.')
  var len = Math.max(pa.length, pb.length)
  var i
  for (i = 0; i < len; i++) {
    var na = parseInt(pa[i], 10) || 0
    var nb = parseInt(pb[i], 10) || 0
    if (na > nb) return 1
    if (na < nb) return -1
  }
  return 0
}

function checkRewardSupport() {
  try {
    if (typeof wx !== 'undefined' && typeof wx.canIUse === 'function' && wx.canIUse('reward')) {
      return true
    }
    var sdk = ''
    if (typeof wx !== 'undefined' && typeof wx.getAppBaseInfo === 'function') {
      var baseInfo = wx.getAppBaseInfo()
      if (baseInfo && baseInfo.SDKVersion) sdk = baseInfo.SDKVersion
    }
    if (!sdk && typeof wx !== 'undefined' && typeof wx.getSystemInfoSync === 'function') {
      var sysInfo = wx.getSystemInfoSync()
      if (sysInfo && sysInfo.SDKVersion) sdk = sysInfo.SDKVersion
    }
    if (sdk && compareSemver(sdk, '3.17.5') >= 0) {
      return true
    }
  } catch (e) {
    /* 容错回退 */
  }
  return false
}

Page({
  data: {
    versionText: cl.VERSION_TAG,
    feedbackEmail: FEEDBACK_EMAIL,
    canReward: false,
  },

  onLoad: function () {
    theme.applyPageTheme(this, 'about')
    this._rewardedAd = null
    this.setData({
      versionText: resolveVersionText(),
      canReward: checkRewardSupport(),
    })
  },

  onShow: function () {
    theme.applyPageTheme(this, 'about')
  },

  onUnload: function () {
    if (this._rewardedAd) {
      this._rewardedAd.destroy()
      this._rewardedAd = null
    }
  },

  onWatchSupportAd: function () {
    if (!this._rewardedAd) {
      this._rewardedAd = ad.createRewardedController({
        adUnitId: ad.SUPPORT_REWARDED_UNIT_ID,
      })
      this._rewardedAd.init()
    }
    this._rewardedAd.requestUnlock({
      modalTitle: '观看激励视频支持',
      modalContent: '观看一段简短激励视频即可免费支持开发者（用于分摊云开发与维护成本）。全程自愿，无开屏与强打扰弹窗。',
      confirmText: '观看支持',
      cancelText: '暂不',
      notEndedText: '未完整观看视频，心意未计入哦',
      fallbackToast: '暂无可用激励视频，感谢你的心意',
      onProceed: function (info) {
        if (info && info.source === 'rewarded') {
          wx.showToast({ title: '感谢你的支持！', icon: 'success' })
        }
      },
    })
  },

  onCopyEmail: function () {
    wx.setClipboardData({
      data: FEEDBACK_EMAIL,
      success: function () {
        wx.showToast({ title: '已复制邮箱', icon: 'success' })
      },
      fail: function () {
        wx.showToast({ title: '复制失败，请重试', icon: 'none' })
      },
    })
  },

  onShareAppMessage: function () {
    return share.getShareAppMessage()
  },

  onShareTimeline: function () {
    return share.getShareTimeline()
  },
})
