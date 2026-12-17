// pages/settings/settings.js —— 设置页（同步入口 / 缓存状态与清除 / 版本与更新日志 / 关于入口）
var sync = require('../../utils/sync.js')
var cas = require('../../utils/cas.js')
var cl = require('../../utils/changelog.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')
var ad = require('../../utils/ad.js')
var localStore = require('../../utils/local_store.js')

var WEEK_ANIM_OPTIONS = [
  { id: 'off', label: '关闭', desc: '立即切换，不播放过渡动画' },
  { id: 'light', label: '轻柔', desc: '切换周次与日期时轻轻滑入' },
  { id: 'vivid', label: '灵动', desc: '切换方向更明显，弹窗轻快展开' },
]

function weekAnimDescOf(mode) {
  var i
  for (i = 0; i < WEEK_ANIM_OPTIONS.length; i++) {
    if (WEEK_ANIM_OPTIONS[i].id === mode) return WEEK_ANIM_OPTIONS[i].desc
  }
  return WEEK_ANIM_OPTIONS[1].desc
}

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
    appearanceSummary: '海大蔚蓝',
    hasCustomBgBadge: false,
    emptyDayEncouragement: true,
    weekAnim: 'light',
    weekAnimDesc: weekAnimDescOf('light'),
    weekAnimOptions: WEEK_ANIM_OPTIONS,
    versionTag: cl.VERSION_TAG,
    changelog: cl.CHANGELOG,
    showChangelog: false,
    bannerUnitId: ad.BANNER_UNIT_ID,
    hasBannerUnitId: ad.isValidUnitId(ad.BANNER_UNIT_ID),
    bannerAdReady: false,
    tempEventCount: 0,
    hasPartner: false,
    partnerNickname: '',
  },

  onLoad: function () {
    theme.applyPageTheme(this, 'settings')
    this.refreshStatus()
  },

  onShow: function () {
    theme.applyPageTheme(this, 'settings')
    this.refreshStatus()
  },

  refreshStatus: function () {
    var ap = theme.getAppearance()
    var curTheme = theme.getThemeById(ap.themeId, ap)
    var hasBg = ap.bgType !== 'none'
    var darkLabel = ap.darkMode === 'dark' ? ' · 深色' : (ap.darkMode === 'system' ? ' · 跟随系统' : '')
    var appearanceSummary = curTheme.name + darkLabel + (hasBg ? ' · 自定义背景' : '')
    var weekAnim = ap.weekAnim || 'light'
    var weekAnimDesc = weekAnimDescOf(weekAnim)
    var tempEventCount = (localStore && typeof localStore.countTempEvents === 'function')
      ? localStore.countTempEvents() : 0
    var partner = (localStore && typeof localStore.getPartnerSchedule === 'function')
      ? localStore.getPartnerSchedule() : null
    var hasPartner = !!partner
    var partnerNickname = (partner && partner.nickname) ? partner.nickname : ''
    var local = sync.loadLocalData()
    if (!local) {
      this.setData({
        hasCache: false,
        syncStatusText: '未同步',
        syncDetailText: '暂无本地缓存',
        historySynced: false,
        historyStatusText: '当前仅本学期',
        appearanceSummary: appearanceSummary,
        hasCustomBgBadge: hasBg,
        encouragementColor: curTheme.primary,
        emptyDayEncouragement: ap.emptyDayEncouragement !== false,
        weekAnim: weekAnim,
        weekAnimDesc: weekAnimDesc,
        tempEventCount: tempEventCount,
        hasPartner: hasPartner,
        partnerNickname: partnerNickname,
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
      syncStatusText: local.degraded && (local.degraded.grades || local.degraded.exams) ? '部分未更新' : '已同步',
      syncDetailText: detail,
      historySynced: historySynced,
      historyStatusText: historyStatusText,
      appearanceSummary: appearanceSummary,
      hasCustomBgBadge: hasBg,
      encouragementColor: curTheme.primary,
      emptyDayEncouragement: ap.emptyDayEncouragement !== false,
      weekAnim: weekAnim,
      weekAnimDesc: weekAnimDesc,
      tempEventCount: tempEventCount,
      hasPartner: hasPartner,
      partnerNickname: partnerNickname,
    })
  },

  onToggleEncouragement: function (e) {
    var next = theme.saveAppearance({ emptyDayEncouragement: !!e.detail.value })
    this.setData({ emptyDayEncouragement: (next || theme.getAppearance()).emptyDayEncouragement !== false })
  },

  onSelectWeekAnim: function (e) {
    var mode = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.mode
    if (!mode) return
    var next = theme.saveAppearance({ weekAnim: mode })
    if (!next) return
    this.setData({
      weekAnim: next.weekAnim,
      weekAnimDesc: weekAnimDescOf(next.weekAnim),
    })
  },

  onGoAppearance: function () {
    wx.navigateTo({
      url: '/pages/appearance/appearance',
      fail: function () {
        wx.showToast({ title: '请返回首页重试', icon: 'none' })
      },
    })
  },

  onGoWallpaper: function () {
    wx.navigateTo({
      url: '/pages/wallpaper/wallpaper',
      fail: function () {
        wx.showToast({ title: '请返回首页重试', icon: 'none' })
      },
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

  onGoCompare: function () {
    wx.navigateTo({
      url: '/pages/compare/compare',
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
      content: '清除课表、成绩、公选、考试、登录状态、空教室、方案进度和好友课表。保留个人临时日程、重复日程、倒计时、便签、加课、调课、隐藏记录、学分目标和外观。',
      confirmText: '清除',
      cancelText: '取消',
      confirmColor: '#e04f4f',
      success: function (res) {
        if (!res || !res.confirm) return
        var cleared = sync.clearLocalData()
        if (cas && typeof cas.logout === 'function') {
          try { cas.logout() } catch (e) { /* 忽略 */ }
        }
        if (localStore && typeof localStore.clearPartnerSchedule === 'function') {
          if (!localStore.clearPartnerSchedule()) cleared = false
        }
        that.refreshStatus()
        if (!cleared) return wx.showToast({ title: '部分缓存未能清除', icon: 'none' })
        wx.showToast({ title: '已清除缓存', icon: 'success' })
      },
      fail: function () {
        wx.showToast({ title: '操作失败，请重试', icon: 'none' })
      },
    })
  },

  onClearTempEvents: function () {
    var that = this
    wx.showModal({
      title: '清空临时日程',
      content: '清空单次和每周重复日程及打卡记录，保留倒计时。删除后不可恢复。',
      confirmText: '清空',
      cancelText: '取消',
      confirmColor: '#e04f4f',
      success: function (res) {
        if (!res || !res.confirm) return
        if (localStore && typeof localStore.clearAllTempEvents === 'function') {
          if (!localStore.clearAllTempEvents()) return wx.showToast({ title: '日程清理未完成', icon: 'none' })
        }
        that.refreshStatus()
        wx.showToast({ title: '已清空临时日程', icon: 'success' })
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

  onBannerAdLoad: function () {
    this.setData({ bannerAdReady: true })
  },

  onBannerAdError: function () {
    this.setData({ bannerAdReady: false })
  },

  onBannerAdClose: function () {
    this.setData({ bannerAdReady: false })
  },

  onShareAppMessage: function () {
    return share.getShareAppMessage()
  },

  onShareTimeline: function () {
    return share.getShareTimeline()
  },
})
