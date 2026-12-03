// pages/settings/settings.js —— 设置页（同步入口 / 缓存状态与清除 / 版本与更新日志 / 关于入口）
var sync = require('../../utils/sync.js')
var cas = require('../../utils/cas.js')
var cl = require('../../utils/changelog.js')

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
    historySynced: false,
    historyStatusText: '当前仅本学期',
    versionTag: cl.VERSION_TAG,
    changelog: cl.CHANGELOG,
    showChangelog: false,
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
        historySynced: false,
        historyStatusText: '当前仅本学期',
      })
      return
    }
    var count = (local.schedule && Array.isArray(local.schedule.courses))
      ? local.schedule.courses.length : 0
    var timeStr = formatSyncedAt(local.syncedAt)
    var detail = timeStr ? (timeStr + ' · 课表 ' + count + ' 条') : ('课表 ' + count + ' 条')
    var histIso = sync.getHistorySyncedAt()
    var historySynced = false
    var historyStatusText = '当前仅本学期'
    if (histIso) {
      var hd = new Date(histIso)
      if (!isNaN(hd.getTime())) {
        historySynced = true
        historyStatusText = '上次全量: ' + pad2(hd.getMonth() + 1) + '-' + pad2(hd.getDate())
      }
    }
    this.setData({
      hasCache: true,
      syncStatusText: '已同步',
      syncDetailText: detail,
      historySynced: historySynced,
      historyStatusText: historyStatusText,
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

  onSyncAllHistory: function () {
    var that = this
    var doSync = function () {
      sync.runSyncFlow(that, '全部历史数据', function () {
        that.refreshStatus()
      }, { scope: 'full' }).catch(function () {})
    }
    if (sync.hasRecentHistorySync(7)) {
      wx.showModal({
        title: '确认全量同步',
        content: '7 天内已同步过全部历史数据，重新全量拉取耗时较长，是否继续？',
        confirmText: '继续同步',
        cancelText: '暂不',
        success: function (res) {
          if (res && res.confirm) doSync()
        },
        fail: function () {
          wx.showToast({ title: '操作失败，请重试', icon: 'none' })
        },
      })
      return
    }
    doSync()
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

  onOpenChangelog: function () {
    this.setData({ showChangelog: true })
  },

  onCloseChangelog: function () {
    this.setData({ showChangelog: false })
  },

  noop: function () {},

  onGoAbout: function () {
    wx.navigateTo({
      url: '/pages/about/about',
      fail: function () {
        wx.showToast({ title: '请返回首页重试', icon: 'none' })
      },
    })
  },
})
