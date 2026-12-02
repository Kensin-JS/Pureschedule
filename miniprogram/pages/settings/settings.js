// pages/settings/settings.js —— 设置页（同步入口 / 缓存状态与清除 / 关于入口）
var sync = require('../../utils/sync.js')
var cas = require('../../utils/cas.js')

function pad2(n) {
  return n < 10 ? '0' + n : '' + n
}

function formatSyncedAt(iso) {
  if (!iso) return ''
  var d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
    + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
}

Page({
  data: {
    hasCache: false,
    syncStatusText: '未同步',
    syncDetailText: '暂无本地缓存',
  },

  onShow: function () {
    this.refreshStatus()
  },

  refreshStatus: function () {
    var local = sync.loadLocalData()
    if (!local) {
      this.setData({
        hasCache: false,
        syncStatusText: '未同步',
        syncDetailText: '暂无本地缓存',
      })
      return
    }
    var count = (local.schedule && Array.isArray(local.schedule.courses))
      ? local.schedule.courses.length : 0
    var timeStr = formatSyncedAt(local.syncedAt)
    var detail = timeStr ? (timeStr + ' · 课表 ' + count + ' 条') : ('课表 ' + count + ' 条')
    this.setData({
      hasCache: true,
      syncStatusText: '已同步',
      syncDetailText: detail,
    })
  },

  onGoLogin: function () {
    wx.navigateTo({
      url: '/pages/login/login',
      fail: function () {
        wx.showToast({ title: '请返回首页重试', icon: 'none' })
      },
    })
  },

  onGoCookieSync: function () {
    wx.navigateTo({
      url: '/pages/cookieimport/cookieimport',
      fail: function () {
        wx.showToast({ title: '请返回首页重试', icon: 'none' })
      },
    })
  },

  onClearCache: function () {
    var that = this
    wx.showModal({
      title: '清除缓存',
      content: '清除后需重新同步课表、成绩和考试数据',
      confirmText: '清除',
      cancelText: '取消',
      confirmColor: '#e04f4f',
      success: function (res) {
        if (!res || !res.confirm) return
        sync.clearLocalData()
        if (cas && typeof cas.logout === 'function') {
          try { cas.logout() } catch (e) { /* 忽略 */ }
        }
        that.refreshStatus()
        wx.showToast({ title: '已清除缓存', icon: 'success' })
      },
      fail: function () {
        wx.showToast({ title: '操作失败，请重试', icon: 'none' })
      },
    })
  },

  onGoAbout: function () {
    wx.navigateTo({
      url: '/pages/about/about',
      fail: function () {
        wx.showToast({ title: '请返回首页重试', icon: 'none' })
      },
    })
  },
})
