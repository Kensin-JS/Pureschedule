// pages/today/today.js —— 今日日程时间轴（课程 + 好友比对 + 考试 + 个人临时安排，严格 ES5）
var build = require('../../utils/build.js')
var sync = require('../../utils/sync.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')
var scheduleUtil = require('../../utils/schedule_util.js')
var localStore = require('../../utils/local_store.js')
var reserveEvents = require('../../utils/reserve_events.js')

var EMPTY_DAY_LINES = [
  '慢慢来，你已经走了很远。',
  '去吹吹风吧，给自己放个小假。',
  '休息也是在为下一次出发攒力气。',
  '空出来的时间，留给喜欢的事。',
  '小小的一步，也值得为自己开心。',
  '愿你有空抬头，看看傍晚的云。',
  '偶尔发一会儿呆，也很好。',
  '按自己的节奏走，慢一点也没关系。',
  '找首喜欢的歌，陪自己散散步。',
  '给自己一点耐心，很多事都在慢慢变好。',
  '好好吃一顿饭，也算照顾好了自己。',
  '这一天，怎么过都由你决定。',
  '去看看校园里最近开了什么花。',
  '你可以为已经做到的事，夸夸自己。',
  '给喜欢的事留点时间，哪怕只有十分钟。',
  '辛苦了，今天也记得对自己温柔一点。',
]

// 用所选日期选句，切换标签、刷新和分钟计时都不会换句。
function encouragementForDate(dateStr) {
  var parts = dateStr.split('-')
  var day = Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])) / 86400000
  var count = EMPTY_DAY_LINES.length
  return EMPTY_DAY_LINES[((day % count) + count) % count] || EMPTY_DAY_LINES[0]
}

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
    emptyDayEncouragement: true,
    emptyDayLine: '',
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
    tempRepeatMode: 'single',
    tempRepeatWeekday: 1,
    tempRepeatStartWeek: '',
    tempRepeatEndWeek: '',
    weekdayLabels: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'],
    countdowns: [],
    countdownModalShow: false,
    countdownModalMode: 'add',
    countdownFormId: '',
    countdownFormTitle: '',
    countdownFormDate: '',
    countdownPresets: ['四六级', '期末周', '考研', '放假'],
    detailShow: false,
    detail: null,
    detailNoteEditing: false,
    detailNoteDraft: '',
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
    if (selectedDate === this.data.todayStr) selectedDate = now.todayStr
    this.setData({
      todayStr: now.todayStr,
      selectedDate: selectedDate,
      emptyDayEncouragement: theme.getAppearance().emptyDayEncouragement !== false,
      nowMinutes: now.nowMinutes,
      nowText: now.nowText,
      hasPartner: !!partner,
      partnerNickname: (partner && partner.nickname) ? partner.nickname : '',
      compareMode: nextCompareMode,
    })
    var sig = [nextCompareMode, partner && partner.importedAt, partner && partner.nickname, this.data.themeId, this.data.themeStyle, this.data.isDark].join('|')
    this._reserveVersion = reserveEvents.version()
    this.refreshTimeline(this._viewSignature === sig && this._daySource && this._daySource.compareMode === nextCompareMode, { partner: partner })
    this._viewSignature = sig
    this.startMinuteTimer()
    this.refreshLibraryReservations()
  },

  /** 后台校准图书馆预约：外部取消/结束会更新本地缓存，变化后重绘时间轴。 */
  refreshLibraryReservations: function () {
    var that = this
    reserveEvents.refreshFromCloud().then(function (res) {
      if (!res || !res.ok || !res.changed) return
      that._reserveVersion = reserveEvents.version()
      that._daySource = null
      that.refreshTimeline(false, { partner: localStore.getPartnerSchedule() })
    }, function () {})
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
      if (!viewingToday && that.data.todayStr === curNow.todayStr) return
      var prevToday = that.data.todayStr
      var nextSelected = that.data.selectedDate
      if (prevToday && prevToday !== curNow.todayStr && nextSelected === prevToday) {
        nextSelected = curNow.todayStr
      }
      if (nextSelected !== that.data.selectedDate) that.setData({ selectedDate: nextSelected })
      that.refreshTimeline(true)
    }, 60000)
  },

  stopMinuteTimer: function () {
    if (this._minuteTimer) {
      clearInterval(this._minuteTimer)
      this._minuteTimer = null
    }
  },

  refreshTimeline: function (tick, source) {
    var now = getNowInfo()
    var dateStr = this.data.selectedDate || now.todayStr
    build.refreshSemester()
    if (this._reserveVersion === undefined) this._reserveVersion = reserveEvents.version()
    var version = sync.getDataVersion() + '/' + localStore.editVersion() + '/r' + this._reserveVersion
    var cached = this._daySource
    // 分钟刷新复用当天的课表、便签、倒计时和本地安排，跨日或编辑后重新读取。
    if (tick !== true || !cached || cached.version !== version || cached.date !== dateStr || cached.today !== now.todayStr) {
      var local = sync.loadLocalData()
      var cfg = sync.loadTermConfig(local)
      var term = scheduleUtil.resolveScheduleTerm(sync.displaySchedule(local && local.schedule), cfg)
      var key = term ? term.key : build.SEMESTER.yearText + '-' + build.SEMESTER.term
      var effective = localStore.effectiveCourses(term && term.courses, key, term ? term.totalWeeks : cfg.semesterTotalWeeks)
      if (!term && effective.courses.length) {
        term = { semesterName: '自定义课表', key: key, startDate: cfg.semesterStartDate,
          totalWeeks: cfg.semesterTotalWeeks, sectionTimes: build.SECTION_TIMES, unscheduled: [] }
      }
      if (term) term.courses = effective.courses
      var ref = (term && term.startDate) || cfg.semesterStartDate
      var week = ref ? scheduleUtil.getRawWeekOfDate(dateStr, ref) : 0
      cached = this._daySource = {
        version: version, date: dateStr, today: now.todayStr, cfg: cfg, term: term,
        exams: local && local.exams && local.exams.exams || [],
        events: localStore.getEffectiveTempEventsForDate(dateStr, week),
        reserves: reserveEvents.eventsForDate(dateStr),
        notes: localStore.loadAllCourseNotes(),
        countdowns: scheduleUtil.computeCountdownItems(localStore.loadCountdowns(), now.todayStr),
        partner: source ? source.partner : localStore.getPartnerSchedule(),
      }
    }
    if (tick === true && cached.baseNodes) {
      var current = cached.baseNodes.map(function (n) { return Object.assign({}, n) })
      scheduleUtil.markTime(current, dateStr, now.todayStr, now.nowMinutes)
      var patch = { nowMinutes: now.nowMinutes, nowText: now.nowText }
      var previous = this.data.nodes || []
      if (current.length !== previous.length) patch.nodes = current
      else current.forEach(function (node, i) {
        var prev = previous[i]
        if (node.kind !== prev.kind || node.startMin !== prev.startMin || node.timeStatus !== prev.timeStatus ||
            node.kind === 'now' || node.isOngoing || node.isNextUpcoming || prev.isNextUpcoming ||
            node.untilStartLabel !== prev.untilStartLabel) patch['nodes[' + i + ']'] = node
      })
      this.setData(patch)
      return
    }
    var termCfg = cached.cfg, mySchedule = cached.term, hasSchedule = !!(mySchedule && mySchedule.courses.length)
    var exams = cached.exams, tempEvents = cached.events, notesMap = cached.notes
    var countdowns = cached.countdowns, partner = cached.partner
    var compareMode = !!(this.data.compareMode && partner)

    var tl = scheduleUtil.buildDayTimeline({
      dateStr: dateStr,
      todayStr: now.todayStr,
      nowMinutes: -1,
      mySchedule: mySchedule,
      exams: exams,
      tempEvents: tempEvents,
      reserveEvents: cached.reserves || [],
      compareMode: compareMode,
      partnerSchedule: partner,
      myPalette: this._themePalette || scheduleUtil.DEFAULT_PALETTE,
    })

    var tlNodes = tl.nodes || []
    var seen = Object.create(null)
    var ni
    for (ni = 0; ni < tlNodes.length; ni++) {
      var nd = tlNodes[ni]
      var nodeId = [nd.kind, nd.owner || '', nd.id || '', nd.title || '', nd.startMin, nd.endMin, nd.location || ''].join('|')
      seen[nodeId] = (seen[nodeId] || 0) + 1
      nd.motionKey = nodeId + '|' + seen[nodeId]
      if (nd && nd.kind === 'course' && nd.owner === 'me') {
        var noteObj = notesMap[String(nd.title || '').replace(/^\s+|\s+$/g, '')]
        nd.hasNote = !!(noteObj && noteObj.note)
        nd.noteText = (noteObj && noteObj.note) ? noteObj.note : ''
      }
    }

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

    cached.compareMode = compareMode
    cached.baseNodes = nodes.map(function (n) { return Object.assign({}, n) })
    scheduleUtil.markTime(nodes, dateStr, now.todayStr, now.nowMinutes)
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
      countdowns: countdowns,
      nodes: nodes,
      unplacedExams: unplacedExams,
      isEmptyDay: isEmptyDay,
      emptyDayLine: isEmptyDay ? encouragementForDate(dateStr) : '',
    })
  },

  setSelectedDate: function (dateStr) {
    if (!scheduleUtil.parseLocalDate(dateStr)) return
    this._dayPhase = !this._dayPhase
    this.setData({
      dayTransition: this.data.weekAnim === 'off' ? '' : ('day-' + (dateStr < this.data.selectedDate ? 'prev' : 'next') + (this._dayPhase ? '-a' : '-b')),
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
    this.setSelectedDate(now.todayStr)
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
    var wd = scheduleUtil.getIsoWeekday(targetDate) || 1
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
      tempRepeatMode: 'single',
      tempRepeatWeekday: wd,
      tempRepeatStartWeek: '',
      tempRepeatEndWeek: '',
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
    var wd = target.weekday || scheduleUtil.getIsoWeekday(target.date || this.data.selectedDate) || 1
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
      tempRepeatMode: target.isRecurring ? 'weekly' : 'single',
      tempRepeatWeekday: wd,
      tempRepeatStartWeek: target.startWeek > 0 ? String(target.startWeek) : '',
      tempRepeatEndWeek: target.endWeek > 0 ? String(target.endWeek) : '',
    })
  },

  onSwitchRepeatMode: function (e) {
    var mode = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.mode
    if (mode !== 'single' && mode !== 'weekly') return
    this.setData({ tempRepeatMode: mode })
  },

  onRepeatWeekdayPick: function (e) {
    var idx = parseInt(e && e.detail && e.detail.value, 10)
    if (isNaN(idx) || idx < 0 || idx > 6) return
    this.setData({ tempRepeatWeekday: idx + 1 })
  },

  onRepeatStartWeekInput: function (e) {
    this.setData({ tempRepeatStartWeek: (e && e.detail && e.detail.value) || '' })
  },

  onRepeatEndWeekInput: function (e) {
    this.setData({ tempRepeatEndWeek: (e && e.detail && e.detail.value) || '' })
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
    var isEdit = !!this.data.tempFormId
    var wasRecurring = this.data.tempFormId && this.data.tempFormId.indexOf('re_') === 0
    var res
    if (this.data.tempRepeatMode === 'weekly') {
      res = localStore.saveRecurringEvent({
        id: wasRecurring ? this.data.tempFormId : '',
        weekday: this.data.tempRepeatWeekday,
        startWeek: this.data.tempRepeatStartWeek,
        endWeek: this.data.tempRepeatEndWeek,
        time: this.data.tempFormTime,
        endTime: this.data.tempFormEndTime,
        title: this.data.tempFormTitle,
        location: this.data.tempFormLocation,
        note: this.data.tempFormNote,
      })
      if (res && res.ok && isEdit && !wasRecurring) {
        if (!localStore.deleteTempEvent(dateStr, this.data.tempFormId)) res = { ok: false, msg: '已添加重复日程，原日程未能删除' }
      }
    } else {
      res = localStore.saveTempEvent(dateStr, {
        id: !wasRecurring ? this.data.tempFormId : '',
        date: dateStr,
        time: this.data.tempFormTime,
        endTime: this.data.tempFormEndTime,
        title: this.data.tempFormTitle,
        location: this.data.tempFormLocation,
        note: this.data.tempFormNote,
        done: this.data.tempFormDone,
      })
      if (res && res.ok && isEdit && wasRecurring) {
        if (!localStore.deleteRecurringEvent(this.data.tempFormId)) res = { ok: false, msg: '已添加日程，重复安排未能删除' }
      }
    }
    if (!res || !res.ok) {
      wx.showToast({ title: (res && res.msg) || '请检查输入内容', icon: 'none' })
      return
    }
    this.setData({ tempModalShow: false })
    this.refreshTimeline()
    wx.showToast({ title: isEdit ? '已更新' : '已添加', icon: 'success' })
  },

  onToggleTempDone: function (e) {
    var id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (!id) return
    var updated = id.indexOf('re_') === 0
      ? localStore.toggleRecurringDoneForDate(id, this.data.selectedDate)
      : localStore.toggleTempEventDone(this.data.selectedDate, id)
    if (updated) this.refreshTimeline()
    else wx.showToast({ title: '未能保存打卡', icon: 'none' })
  },

  onDeleteTemp: function (e) {
    var id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (!id) return
    var isRecurring = id.indexOf('re_') === 0
    var that = this
    wx.showModal({
      title: isRecurring ? '删除每周安排' : '删除临时安排',
      content: isRecurring ? '确认删除这条每周重复安排吗？' : '确认删除这条临时安排吗？',
      confirmText: '删除',
      cancelText: '取消',
      confirmColor: '#e04f4f',
      success: function (res) {
        if (!res || !res.confirm) return
        var removed = isRecurring ? localStore.deleteRecurringEvent(id) : localStore.deleteTempEvent(that.data.selectedDate, id)
        if (!removed) return wx.showToast({ title: '删除失败', icon: 'none' })
        that.refreshTimeline()
        wx.showToast({ title: '已删除', icon: 'success' })
      },
      fail: function () {
        wx.showToast({ title: '操作失败，请重试', icon: 'none' })
      },
    })
  },

  // ── 重要日程倒计时 ──
  onOpenAddCountdown: function () {
    var now = getNowInfo()
    var defDate = scheduleUtil.addDays(this.data.selectedDate || now.todayStr, 7) || now.todayStr
    this.setData({
      countdownModalShow: true,
      countdownModalMode: 'add',
      countdownFormId: '',
      countdownFormTitle: '',
      countdownFormDate: defDate,
    })
  },

  onTapCountdown: function (e) {
    var id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (!id) return
    var list = this.data.countdowns || []
    var hit = null
    var i
    for (i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === id) {
        hit = list[i]
        break
      }
    }
    if (!hit) return
    this.setData({
      countdownModalShow: true,
      countdownModalMode: 'edit',
      countdownFormId: hit.id,
      countdownFormTitle: hit.title,
      countdownFormDate: hit.targetDate,
    })
  },

  onCloseCountdownModal: function () {
    this.setData({ countdownModalShow: false })
  },

  onCountdownTitleInput: function (e) {
    this.setData({ countdownFormTitle: (e && e.detail && e.detail.value) || '' })
  },

  onCountdownPresetTap: function (e) {
    var name = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.name
    if (name) this.setData({ countdownFormTitle: name })
  },

  onCountdownDateChange: function (e) {
    var val = e && e.detail && e.detail.value
    if (val) this.setData({ countdownFormDate: val })
  },

  onSaveCountdown: function () {
    var res = localStore.saveCountdown({
      id: this.data.countdownFormId,
      title: this.data.countdownFormTitle,
      targetDate: this.data.countdownFormDate,
    })
    if (!res || !res.ok) {
      wx.showToast({ title: (res && res.msg) || '请检查输入', icon: 'none' })
      return
    }
    var isEdit = !!this.data.countdownFormId
    this.setData({ countdownModalShow: false })
    this.refreshTimeline()
    wx.showToast({ title: isEdit ? '已更新' : '已添加', icon: 'success' })
  },

  onDeleteCountdown: function () {
    var id = this.data.countdownFormId
    if (!id) return
    var that = this
    wx.showModal({
      title: '删除倒计时',
      content: '确认删除这条倒计时吗？',
      confirmText: '删除',
      cancelText: '取消',
      confirmColor: '#e04f4f',
      success: function (res) {
        if (!res || !res.confirm) return
        if (!localStore.deleteCountdown(id)) return wx.showToast({ title: '删除失败', icon: 'none' })
        that.setData({ countdownModalShow: false })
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
    if (node && node.kind === 'reserve') {
      wx.navigateTo({
        url: '/pages/reserve/reserve?tab=history',
        fail: function () { wx.showToast({ title: '打开我的预约失败', icon: 'none' }) },
      })
      return
    }
    if (!node || (node.kind !== 'course' && node.kind !== 'exam')) return
    this.setData({
      detailShow: true,
      detail: node,
      detailNoteEditing: false,
      detailNoteDraft: node.noteText || '',
    })
  },

  onStartDetailNoteEdit: function () {
    var cur = this.data.detail
    this.setData({
      detailNoteEditing: true,
      detailNoteDraft: (cur && cur.noteText) ? cur.noteText : '',
    })
  },

  onDetailNoteInput: function (e) {
    this.setData({ detailNoteDraft: (e && e.detail && e.detail.value) || '' })
  },

  onSaveDetailNote: function () {
    var cur = this.data.detail
    if (!cur || cur.kind !== 'course' || cur.owner !== 'me') return
    var res = localStore.saveCourseNote(cur.title, this.data.detailNoteDraft)
    if (!res || !res.ok) {
      wx.showToast({ title: (res && res.msg) || '保存失败', icon: 'none' })
      return
    }
    this.setData({
      detailNoteEditing: false,
      'detail.hasNote': !!res.note,
      'detail.noteText': res.note || '',
    })
    this.refreshTimeline()
    wx.showToast({ title: res.note ? '便签已保存' : '便签已清空', icon: 'success' })
  },

  onDetailClose: function () {
    this.setData({ detailShow: false, detailNoteEditing: false })
  },

  noop: function () {},

  onShareAppMessage: function () {
    return share.getShareAppMessage()
  },

  onShareTimeline: function () {
    return share.getShareTimeline()
  },
})
