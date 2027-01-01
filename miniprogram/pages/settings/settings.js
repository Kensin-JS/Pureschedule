// pages/settings/settings.js —— 设置页（同步入口 / 缓存状态与清除 / 版本与更新日志 / 关于入口）
var sync = require('../../utils/sync.js')
var cas = require('../../utils/cas.js')
var cl = require('../../utils/changelog.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')
var ad = require('../../utils/ad.js')
var localStore = require('../../utils/local_store.js')

var academicApi = require('../../utils/academic.js')
var planRules = require('../../utils/plan_rules.js')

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

function buildAcademicView(model) {
  if (!model.hasData) return { hasData: false }
  var profile = model.profile || {}
  var rule = model.rule || null
  var p = model.progress
  var major = [profile.major, profile.direction].filter(Boolean).join(' · ')
  var gradKnown = p.hasGradProgress
  var gxkKnown = p.hasGxkTarget && p.gxkKnown
  var gradNote = !p.hasGradTarget ? '未获取到毕业学分要求，可在公选课详情中填写。' :
    !gradKnown ? '暂未获取已获学分。' : ''
  if (p.estimated) gradNote += '已获学分按本机已通过的课程估算。'
  return {
    hasData: true,
    hasProfile: !!(profile.grade || major || profile.campus),
    profileOverridden: !!model.profileOverridden,
    planVersion: profile.planVersion || (rule ? rule.version : ''),
    gradeText: /^\d{4}$/.test(profile.grade) ? profile.grade + '级' : profile.grade || '',
    gradeRaw: profile.grade || '',
    majorText: major,
    majorOnly: profile.major || '',
    directionText: profile.direction || '',
    campusText: profile.campus || '',
    planText: rule ? (rule.version + ' 版培养方案') : '',
    grad: {
      earned: p.gradEarned, required: p.gradRequired || '—', remaining: p.gradRemaining,
      showBar: gradKnown, pct: p.gradPct, pctText: gradKnown ? p.gradPct + '%' : '—',
      done: gradKnown && !p.estimated && p.gradPct === 100, estimated: p.estimated,
      source: p.gradSource, note: gradNote,
    },
    gxk: {
      earned: p.earnedGxk, target: p.gxkTarget || '—', remaining: gxkKnown ? p.gxkRemaining : '—',
      showBar: gxkKnown, pct: p.gxkPct, pctText: gxkKnown ? p.gxkPct + '%' : '—',
      done: p.gxkDone, source: p.gxkSource,
      note: !p.hasGxkTarget ? '可前往公选课详情设置学分目标。' : !p.gxkKnown ? '暂未获取公选成绩。' : '',
    },
    notice: p.notice,
  }
}

Page({
  data: {
    hasCache: false,
    syncStatusText: '未同步',
    syncDetailText: '暂无本地缓存',
    sessionStatusText: '未登录',
    sessionStatusSub: '空教室查询和免密同步需先登录教务',
    sessionStatusOk: false,
    sessionStatusExpired: false,
    academic: { hasData: false },
    academicRefreshing: false,
    showProfileModal: false,
    profileEditing: false,
    profileForm: { planVersion: '2025', grade: '2025', campusId: 'main', campus: '湖光校区', major: '', direction: '' },
    planVersionOptions: planRules.VERSION_OPTIONS,
    gradeOptions: planRules.GRADE_OPTIONS,
    campusOptions: planRules.CAMPUS_OPTIONS,
    majorOptions: [],
    majorIndex: 0,
    directionOptions: [],
    profilePreviewText: '',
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
    this.refreshAcademic()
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
    var sessionInfo = (sync && typeof sync.getSessionTicketStatus === 'function')
      ? sync.getSessionTicketStatus()
      : { loggedIn: false, expired: false, text: '未登录', subText: '空教室查询和免密同步需先登录教务' }
    var local = sync.loadLocalData()
    if (!local) {
      this.setData({
        hasCache: false,
        syncStatusText: '未同步',
        syncDetailText: '暂无本地缓存',
        sessionStatusText: sessionInfo.text || '未登录',
        sessionStatusSub: sessionInfo.subText || '',
        sessionStatusOk: !!sessionInfo.loggedIn,
        sessionStatusExpired: !!sessionInfo.expired,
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
      sessionStatusText: sessionInfo.text || '未登录',
      sessionStatusSub: sessionInfo.subText || '',
      sessionStatusOk: !!sessionInfo.loggedIn,
      sessionStatusExpired: !!sessionInfo.expired,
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

  refreshAcademic: function () {
    var that = this
    var token = (this._academicToken || 0) + 1
    this._academicToken = token
    var view = buildAcademicView(academicApi.current())
    this.setData({ academic: view, academicRefreshing: view.hasData })
    if (!view.hasData) return
    academicApi.refresh().then(function (updated) {
      if (that._academicToken !== token) return
      var patch = { academicRefreshing: false }
      if (updated) patch.academic = buildAcademicView(academicApi.current())
      that.setData(patch)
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

  onGoGxk: function () {
    wx.navigateTo({
      url: '/pages/gxk/gxk',
      fail: function () {
        wx.showToast({ title: '请返回首页重试', icon: 'none' })
      },
    })
  },

  onTapSessionStatus: function () {
    if (!this.data.sessionStatusOk) {
      this.onGoLogin()
    }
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
        that.refreshAcademic()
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
        that.refreshAcademic()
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

  onOpenProfileModal: function () {
    var ac = this.data.academic || {}
    this.setData({
      showProfileModal: true,
      profileEditing: false,
    })
  },

  onCloseProfileModal: function () {
    this.setData({ showProfileModal: false, profileEditing: false })
  },

  buildProfilePickerState: function (seed) {
    var grade = String((seed && seed.grade) || '').replace(/级$/, '')
    if (planRules.GRADE_OPTIONS.indexOf(grade) < 0) grade = '2024'
    var planVersion = (seed && (seed.planVersion === '2021' || seed.planVersion === '2025'))
      ? seed.planVersion
      : planRules.defaultVersionForGrade(grade)
    var campusId = (seed && (seed.campusId === 'main' || seed.campusId === 'yangjiang'))
      ? seed.campusId
      : planRules.campusIdOf(seed && seed.campus)
    var campus = planRules.campusValueOf(campusId)
    var majors = planRules.listMajors(planVersion, campusId)
    var major = String((seed && seed.major) || '').trim()
    var majorIndex = majors.indexOf(major)
    if (majorIndex < 0) {
      majorIndex = 0
      major = majors.length ? majors[0] : ''
    }
    var dirs = planRules.listDirections(planVersion, campusId, major)
    var rawDir = String((seed && seed.direction) || '').trim()
    var direction = ''
    var i
    if (dirs.length > 0) {
      var hit = false
      for (i = 0; i < dirs.length; i++) {
        if (dirs[i].value === rawDir) { direction = dirs[i].value; hit = true; break }
      }
      if (!hit && rawDir && rawDir.indexOf('非') !== 0) {
        for (i = 0; i < dirs.length; i++) {
          if (dirs[i].value && rawDir.indexOf(dirs[i].value) >= 0) { direction = dirs[i].value; hit = true; break }
        }
      }
      if (!hit) direction = dirs[0].value
    }
    var form = {
      planVersion: planVersion,
      grade: grade,
      campusId: campusId,
      campus: campus,
      major: major,
      direction: direction,
    }
    var cp = sync.loadCreditProgress()
    var official = (cp && typeof cp.publicElectiveRequired === 'number') ? cp.publicElectiveRequired : 0
    var matched = planRules.match(form, official)
    var previewText = matched
      ? (matched.version + ' 版方案 · 毕业 ' + (matched.gradTotal || '—') + ' 学分 · 公选 ' + matched.total + ' 学分')
      : '该组合存在多套学分口径或暂无对应方案，保存后将结合教务要求判定'
    return {
      profileForm: form,
      majorOptions: majors,
      majorIndex: majorIndex,
      directionOptions: dirs,
      profilePreviewText: previewText,
    }
  },

  onStartEditProfile: function () {
    var ac = this.data.academic || {}
    var state = this.buildProfilePickerState({
      planVersion: ac.planVersion,
      grade: ac.gradeRaw,
      campus: ac.campusText,
      major: ac.majorOnly,
      direction: ac.directionText,
    })
    state.profileEditing = true
    this.setData(state)
  },

  onCancelEditProfile: function () {
    this.setData({ profileEditing: false })
  },

  onSelectGrade: function (e) {
    var grade = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.grade
    if (!grade) return
    var cur = this.data.profileForm || {}
    this.setData(this.buildProfilePickerState({
      planVersion: planRules.defaultVersionForGrade(grade),
      grade: grade,
      campusId: cur.campusId,
      major: cur.major,
      direction: cur.direction,
    }))
  },

  onSelectPlanVersion: function (e) {
    var ver = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.version
    if (!ver) return
    var cur = this.data.profileForm || {}
    this.setData(this.buildProfilePickerState({
      planVersion: ver,
      grade: cur.grade,
      campusId: cur.campusId,
      major: cur.major,
      direction: cur.direction,
    }))
  },

  onSelectCampus: function (e) {
    var cid = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.campus
    if (!cid) return
    var cur = this.data.profileForm || {}
    this.setData(this.buildProfilePickerState({
      planVersion: cur.planVersion,
      grade: cur.grade,
      campusId: cid,
      major: cur.major,
      direction: cur.direction,
    }))
  },

  onSelectMajor: function (e) {
    var idx = parseInt(e && e.detail && e.detail.value, 10)
    var majors = this.data.majorOptions || []
    if (isNaN(idx) || idx < 0 || idx >= majors.length) return
    var cur = this.data.profileForm || {}
    this.setData(this.buildProfilePickerState({
      planVersion: cur.planVersion,
      grade: cur.grade,
      campusId: cur.campusId,
      major: majors[idx],
      direction: '',
    }))
  },

  onSelectDirection: function (e) {
    var dir = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.dir
    if (dir === undefined || dir === null) return
    var cur = this.data.profileForm || {}
    this.setData(this.buildProfilePickerState({
      planVersion: cur.planVersion,
      grade: cur.grade,
      campusId: cur.campusId,
      major: cur.major,
      direction: String(dir),
    }))
  },

  onSaveProfileOverride: function () {
    var form = this.data.profileForm || {}
    if (!localStore.saveProfileOverride({
      planVersion: form.planVersion || '',
      grade: form.grade || '',
      major: form.major || '',
      direction: form.direction || '',
      campus: form.campus || '',
    })) {
      wx.showToast({ title: '保存失败，请检查存储空间', icon: 'none' })
      return
    }
    this.setData({
      profileEditing: false,
      academic: buildAcademicView(academicApi.current()),
    })
    wx.showToast({ title: '已更新培养方案', icon: 'success' })
  },

  onResetProfileOverride: function () {
    localStore.clearProfileOverride()
    var view = buildAcademicView(academicApi.current())
    this.setData({
      profileEditing: false,
      academic: view,
    })
    wx.showToast({ title: '已恢复自动识别', icon: 'success' })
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
