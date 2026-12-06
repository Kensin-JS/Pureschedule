// pages/today/today.js —— 今日日程时间轴（课程 + 好友比对 + 考试 + 个人临时安排，严格 ES5）
var sync = require('../../utils/sync.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')
var scheduleUtil = require('../../utils/schedule_util.js')
var localStore = require('../../utils/local_store.js')

function getNowInfo() {
  var d = new Date()
  var todayStr = scheduleUtil.formatLocalDate(d)
  var nowMinutes = d.getHours() * 60 + d.getMinutes()
  return {
    todayStr: todayStr,
    nowMinutes: nowMinutes,
    nowText: scheduleUtil.minToTime(nowMinutes),
  }
}

function formatDateDisplay(dateStr) {
  var wd = scheduleUtil.getIsoWeekday(dateStr)
  var label = scheduleUtil.getWeekdayLabel(wd)
  return label ? (dateStr + ' ' + label) : dateStr
}

Page({
  data: {
    todayStr: '',
    selectedDate: '',
    dateDisplay: '',
    weekBadge: '',
    isToday: true,
    nowMinutes: 0,
    nowText: '',
    hasSchedule: false,
    semesterName: '',
    compareMode: false,
    hasPartner: false,
    partnerNickname: '',
    sharedFreeSummary: null,
    unscheduledItems: [],
    unscheduledCount: 0,
    unscheduledExpanded: false,
    nodes: [],
    unplacedExams: [],
    isEmptyDay: false,
    tempModalShow: false,
    tempModalMode: 'add',
    tempFormId: '',
    tempFormDate: '',
    tempFormTime: '09:00',
    tempFormEndTime: '',
    tempFormTitle: '',
    tempFormLocation: '',
    tempFormNote: '',
    tempFormDone: false,
    detailShow: false,
    detail: null,
  },

  onLoad: function (options) {
    var t = theme.applyPageTheme(this, 'today')
    this._themePalette = (t && t.palette) ? t.palette : scheduleUtil.DEFAULT_PALETTE
    var now = getNowInfo()
    var initDate = (options && options.date && scheduleUtil.parseLocalDate(options.date))
      ? options.date
      : now.todayStr
    this.setData({
      todayStr: now.todayStr,
      selectedDate: initDate,
      nowMinutes: now.nowMinutes,
      nowText: now.nowText,
    })
  },

  onShow: function () {
    var t = theme.applyPageTheme(this, 'today')
    this._themePalette = (t && t.palette) ? t.palette : scheduleUtil.DEFAULT_PALETTE
    var now = getNowInfo()
    var partner = localStore.getPartnerSchedule()
    var autoEnable = localStore.consumeCompareAutoEnable()
    var nextCompareMode = this.data.compareMode
    if (!partner) {
      nextCompareMode = false
    } else if (autoEnable) {
      nextCompareMode = true
    }
    var selectedDate = this.data.selectedDate || now.todayStr
    this.setData({
      todayStr: now.todayStr,
      selectedDate: selectedDate,
      nowMinutes: now.nowMinutes,
      nowText: now.nowText,
      hasPartner: !!partner,
      partnerNickname: (partner && partner.nickname) ? partner.nickname : '',
      compareMode: nextCompareMode,
    })
    this.refreshTimeline()
    this.startMinuteTimer()
  },

  onHide: function () {
    this.stopMinuteTimer()
  },

  onUnload: function () {
    this.stopMinuteTimer()
  },

  startMinuteTimer: function () {
    this.stopMinuteTimer()
    var that = this
    this._minuteTimer = setInterval(function () {
      var curNow = getNowInfo()
      var viewingToday = that.data.selectedDate === curNow.todayStr || that.data.selectedDate === that.data.todayStr
      if (!viewingToday) return
      var prevToday = that.data.todayStr
      var nextSelected = that.data.selectedDate
      if (prevToday && prevToday !== curNow.todayStr && nextSelected === prevToday) {
        nextSelected = curNow.todayStr
      }
      that.setData({
        todayStr: curNow.todayStr,
        selectedDate: nextSelected,
        nowMinutes: curNow.nowMinutes,
        nowText: curNow.nowText,
      })
      that.refreshTimeline()
    }, 60000)
  },

  stopMinuteTimer: function () {
    if (this._minuteTimer) {
      clearInterval(this._minuteTimer)
      this._minuteTimer = null
    }
  },

  refreshTimeline: function () {
    var now = getNowInfo()
    var dateStr = this.data.selectedDate || now.todayStr
    var localData = sync.loadLocalData()
    var termCfg = sync.loadTermConfig()
    var hasSchedule = !!(localData && localData.schedule && Array.isArray(localData.schedule.courses) && localData.schedule.courses.length > 0)
    var mySchedule = hasSchedule ? scheduleUtil.resolveScheduleTerm(localData.schedule, termCfg) : null
    var exams = (localData && localData.exams && Array.isArray(localData.exams.exams))
      ? localData.exams.exams
      : []
    var tempEvents = localStore.getTempEventsForDate(dateStr)
    var partner = localStore.getPartnerSchedule()
    var compareMode = !!(this.data.compareMode && partner)

    var tl = scheduleUtil.buildDayTimeline({
      dateStr: dateStr,
      todayStr: now.todayStr,
      nowMinutes: now.nowMinutes,
      mySchedule: mySchedule,
      exams: exams,
      tempEvents: tempEvents,
      compareMode: compareMode,
      partnerSchedule: partner,
      myPalette: this._themePalette || scheduleUtil.DEFAULT_PALETTE,
    })

    var refStart = (mySchedule && mySchedule.startDate)
      || (partner && partner.semester && partner.semester.startDate)
      || termCfg.semesterStartDate
      || ''
    var refTotal = (mySchedule && mySchedule.totalWeeks)
      || (partner && partner.semester && partner.semester.totalWeeks)
      || termCfg.semesterTotalWeeks
      || 19
    var refRawWeek = refStart ? scheduleUtil.getRawWeekOfDate(dateStr, refStart) : 0
    var weekBadge = ''
    if (refStart) {
      weekBadge = (refRawWeek >= 1 && refRawWeek <= refTotal)
        ? ('第' + refRawWeek + '周')
        : '非教学周'
    }

    var nodes = tl.nodes || []
    var unplacedExams = tl.unplacedExams || []
    var unsched = tl.unscheduledWeek || { items: [], count: 0 }
    var isEmptyDay = nodes.length === 0 && unplacedExams.length === 0

    this.setData({
      todayStr: now.todayStr,
      nowMinutes: now.nowMinutes,
      nowText: now.nowText,
      isToday: dateStr === now.todayStr,
      dateDisplay: formatDateDisplay(dateStr),
      weekBadge: weekBadge,
      hasSchedule: hasSchedule,
      semesterName: (mySchedule && mySchedule.semesterName) ? mySchedule.semesterName : '',
      hasPartner: !!partner,
      partnerNickname: (partner && partner.nickname) ? partner.nickname : '',
      compareMode: compareMode,
      sharedFreeSummary: tl.sharedFreeSummary || null,
      unscheduledItems: unsched.items || [],
      unscheduledCount: unsched.count || 0,
      nodes: nodes,
      unplacedExams: unplacedExams,
      isEmptyDay: isEmptyDay,
    })
  },

  setSelectedDate: function (dateStr) {
    if (!scheduleUtil.parseLocalDate(dateStr)) return
    this.setData({
      selectedDate: dateStr,
      unscheduledExpanded: false,
    })
    this.refreshTimeline()
  },

  onPrevDay: function () {
    var base = this.data.selectedDate || this.data.todayStr
    var prev = scheduleUtil.addDays(base, -1)
    if (prev) this.setSelectedDate(prev)
  },

  onNextDay: function () {
    var base = this.data.selectedDate || this.data.todayStr
    var next = scheduleUtil.addDays(base, 1)
    if (next) this.setSelectedDate(next)
  },

  onDatePick: function (e) {
    var picked = e && e.detail && e.detail.value
    if (picked) this.setSelectedDate(picked)
  },

  onBackToday: function () {
    var now = getNowInfo()
    this.setData({
      todayStr: now.todayStr,
      nowMinutes: now.nowMinutes,
      nowText: now.nowText,
      selectedDate: now.todayStr,
      unscheduledExpanded: false,
    })
    this.refreshTimeline()
  },

  onToggleCompare: function () {
    var partner = localStore.getPartnerSchedule()
    if (!partner) {
      wx.showModal({
        title: '双人课表比对',
        content: '尚未导入好友课表，是否前往生成或导入？',
        confirmText: '去导入',
        cancelText: '取消',
        success: function (res) {
          if (res && res.confirm) {
            wx.navigateTo({
              url: '/pages/compare/compare',
              fail: function () {
                wx.showToast({ title: '打开比对页失败', icon: 'none' })
              },
            })
          }
        },
        fail: function () {
          wx.showToast({ title: '操作失败，请重试', icon: 'none' })
        },
      })
      return
    }
    this.setData({
      compareMode: !this.data.compareMode,
    })
    this.refreshTimeline()
  },

  onGoCompare: function () {
    wx.navigateTo({
      url: '/pages/compare/compare',
      fail: function () {
        wx.showToast({ title: '打开比对页失败', icon: 'none' })
      },
    })
  },

  onToggleUnscheduled: function () {
    this.setData({
      unscheduledExpanded: !this.data.unscheduledExpanded,
    })
  },

  onGoLogin: function () {
    wx.navigateTo({
      url: '/pages/login/login',
      fail: function () {
        wx.showToast({ title: '打开登录页失败', icon: 'none' })
      },
    })
  },

  onGoCookieSync: function () {
    wx.navigateTo({
      url: '/pages/cookieimport/cookieimport',
      fail: function () {
        wx.showToast({ title: '打开同步页失败', icon: 'none' })
      },
    })
  },

  onOpenAddTemp: function () {
    var now = getNowInfo()
    var targetDate = this.data.selectedDate || now.todayStr
    var defaultTime = (targetDate === now.todayStr && now.nowText) ? now.nowText : '09:00'
    this.setData({
      tempModalShow: true,
      tempModalMode: 'add',
      tempFormId: '',
      tempFormDate: targetDate,
      tempFormTime: defaultTime,
      tempFormEndTime: '',
      tempFormTitle: '',
      tempFormLocation: '',
      tempFormNote: '',
      tempFormDone: false,
    })
  },

  onOpenEditTemp: function (e) {
    var id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (!id) return
    var nodes = this.data.nodes || []
    var target = null
    var i
    for (i = 0; i < nodes.length; i++) {
      if (nodes[i] && nodes[i].kind === 'temp' && nodes[i].id === id) {
        target = nodes[i]
        break
      }
    }
    if (!target) return
    this.setData({
      tempModalShow: true,
      tempModalMode: 'edit',
      tempFormId: target.id,
      tempFormDate: target.date || this.data.selectedDate,
      tempFormTime: target.time || '09:00',
      tempFormEndTime: target.endTime || '',
      tempFormTitle: target.title || '',
      tempFormLocation: target.location || '',
      tempFormNote: target.note || '',
      tempFormDone: !!target.done,
    })
  },

  onCloseTempModal: function () {
    this.setData({ tempModalShow: false })
  },

  onTempTimeChange: function (e) {
    var val = e && e.detail && e.detail.value
    if (val) {
      this.setData({ tempFormTime: val })
    }
  },

  onTempEndTimeChange: function (e) {
    var val = e && e.detail && e.detail.value
    if (val) {
      this.setData({ tempFormEndTime: val })
    }
  },

  onClearTempEndTime: function () {
    this.setData({ tempFormEndTime: '' })
  },

  onTempTitleInput: function (e) {
    this.setData({ tempFormTitle: (e && e.detail && e.detail.value) || '' })
  },

  onTempLocationInput: function (e) {
    this.setData({ tempFormLocation: (e && e.detail && e.detail.value) || '' })
  },

  onTempNoteInput: function (e) {
    this.setData({ tempFormNote: (e && e.detail && e.detail.value) || '' })
  },

  onSaveTempEvent: function () {
    var dateStr = this.data.tempFormDate || this.data.selectedDate || this.data.todayStr
    var res = localStore.saveTempEvent(dateStr, {
      id: this.data.tempFormId,
      date: dateStr,
      time: this.data.tempFormTime,
      endTime: this.data.tempFormEndTime,
      title: this.data.tempFormTitle,
      location: this.data.tempFormLocation,
      note: this.data.tempFormNote,
      done: this.data.tempFormDone,
    })
    if (!res || !res.ok) {
      wx.showToast({ title: (res && res.msg) || '请检查输入内容', icon: 'none' })
      return
    }
    var isEdit = !!this.data.tempFormId
    this.setData({ tempModalShow: false })
    this.refreshTimeline()
    wx.showToast({ title: isEdit ? '已更新' : '已添加', icon: 'success' })
  },

  onToggleTempDone: function (e) {
    var id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (!id) return
    var updated = localStore.toggleTempEventDone(this.data.selectedDate, id)
    if (updated) {
      this.refreshTimeline()
    }
  },

  onDeleteTemp: function (e) {
    var id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (!id) return
    var that = this
    wx.showModal({
      title: '删除临时安排',
      content: '确认删除这条临时安排吗？',
      confirmText: '删除',
      cancelText: '取消',
      confirmColor: '#e04f4f',
      success: function (res) {
        if (!res || !res.confirm) return
        localStore.deleteTempEvent(that.data.selectedDate, id)
        that.refreshTimeline()
        wx.showToast({ title: '已删除', icon: 'success' })
      },
      fail: function () {
        wx.showToast({ title: '操作失败，请重试', icon: 'none' })
      },
    })
  },

  onNodeTap: function (e) {
    var idx = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.idx
    if (idx === undefined || idx === null) return
    var node = (this.data.nodes || [])[idx]
    if (!node || (node.kind !== 'course' && node.kind !== 'exam')) return
    this.setData({
      detailShow: true,
      detail: node,
    })
  },

  onDetailClose: function () {
    this.setData({ detailShow: false })
  },

  noop: function () {},

  onShareAppMessage: function () {
    return share.getShareAppMessage()
  },

  onShareTimeline: function () {
    return share.getShareTimeline()
  },
})
