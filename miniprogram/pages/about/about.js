// pages/about/about.js —— 关于页
var REPO_URL = 'https://github.com/mingweichen069-eng/gdou-shiguang-tools'
var FEEDBACK_EMAIL = 'invaidjiang@gmail.com'
var FEEDBACK_WECHAT = 'TalosJiangYi'

function resolveVersionText() {
  try {
    if (typeof wx !== 'undefined' && typeof wx.getAccountInfoSync === 'function') {
      var info = wx.getAccountInfoSync()
      var mp = info && info.miniProgram
      if (mp && mp.version) {
        return 'v' + mp.version
      }
      if (mp && mp.envVersion === 'develop') {
        return '开发版'
      }
      if (mp && mp.envVersion === 'trial') {
        return '体验版'
      }
    }
  } catch (e) {
    /* 容错回退 */
  }
  return 'v1.0'
}

Page({
  data: {
    versionText: 'v1.0',
    repoUrl: REPO_URL,
    feedbackEmail: FEEDBACK_EMAIL,
    feedbackWechat: FEEDBACK_WECHAT,
    donateQr: '/images/donate-qr.jpg',
    icpNo: '备案号待补充',
  },

  onLoad: function () {
    this.setData({
      versionText: resolveVersionText(),
    })
  },

  onCopyRepo: function () {
    wx.setClipboardData({
      data: REPO_URL,
      success: function () {
        wx.showToast({ title: '已复制链接', icon: 'success' })
      },
      fail: function () {
        wx.showToast({ title: '复制失败，请重试', icon: 'none' })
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

  onCopyWechat: function () {
    wx.setClipboardData({
      data: FEEDBACK_WECHAT,
      success: function () {
        wx.showToast({ title: '已复制微信号', icon: 'success' })
      },
      fail: function () {
        wx.showToast({ title: '复制失败，请重试', icon: 'none' })
      },
    })
  },

  onPreviewDonateQr: function () {
    var qr = this.data.donateQr
    if (!qr) return
    wx.previewImage({
      current: qr,
      urls: [qr],
    })
  },
})
