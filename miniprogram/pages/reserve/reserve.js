// pages/reserve/reserve.js —— 图书馆预约（2–4楼研习室 + 5–7楼研讨室，严格 ES5）
var build = require('../../utils/build.js')
var sync = require('../../utils/sync.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')
var localStore = require('../../utils/local_store.js')
var scheduleUtil = require('../../utils/schedule_util.js')
var reserve = require('../../utils/reserve.js')
var library = require('../../utils/library.js')
var reserveEvents = require('../../utils/reserve_events.js')

var TICK_MS = 10 * 1000
var GROUP_DEFS = [
  { key: 'study', label: '2–4楼研习室' },
  { key: 'seminar', label: '5–7楼研讨室' },
]
var DEFAULT_LOADING_DESC = '正在合并官方时段、本地课表与个人安排'

function groupDefOf(key) {
  var found = null
  GROUP_DEFS.forEach(function (g) { if (g.key === key) found = g })
  return found
}

function groupOrderOf(key) {
  var order = 0
  GROUP_DEFS.forEach(function (g, idx) { if (g.key === key) order = idx })
  return order
}

function floorOf(name) {
  var match = /(\d+)\s*楼/.exec(String(name || ''))
  return match ? Number(match[1]) : 999
}

/** 把两组的房间按楼栋、楼层合并成一个可直接选择的列表（页面不再分组切换）。 */
function mergedRoomsOf(overviews) {
  var out = []
  GROUP_DEFS.forEach(function (g) {
    var cached = overviews[g.key]
    if (!cached || !cached.data || !validDatesOf(cached.data).length) return
    reserve.decorateRooms(cached.data.rooms, 0).forEach(function (room) {
      out.push({
        key: g.key + '-' + room.id,
        id: room.id,
        name: room.name,
        openText: room.openText,
        group: g.key,
        groupLabel: g.label,
        selected: false,
      })
    })
  })
  out.sort(function (a, b) {
    var ga = groupOrderOf(a.group)
    var gb = groupOrderOf(b.group)
    if (ga !== gb) return ga - gb
    var fa = floorOf(a.name)
    var fb = floorOf(b.name)
    if (fa !== fb) return fa - fb
    return a.id - b.id
  })
  return out
}

function validDatesOf(data) {
  var dates = data && Array.isArray(data.dates) ? data.dates : []
  return dates.filter(function (d) {
    return d && typeof d.date === 'string' && scheduleUtil.parseLocalDate(d.date)
  })
}

function datesOfGroup(overviews, groupKey) {
  var cached = overviews[groupKey]
  return cached && cached.data ? validDatesOf(cached.data) : []
}

function cleanText(value, max) {
  if (value == null) return ''
  var text = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/^\s+|\s+$/g, '')
  return text.length > max ? text.slice(0, max) : text
}

function ruleTextOf(rules) {
  var r = rules || {}
  var parts = []
  if (Number(r.durationLimitOpen) === 1 && Number(r.durationLimitMin) > 0) {
    parts.push('单次最长 ' + Math.round(Number(r.durationLimitMin)) + ' 分钟')
  }
  if (Number(r.numLimit) > 0) parts.push('同时最多 ' + Math.round(Number(r.numLimit)) + ' 个预约')
  return parts.join(' · ')
}

function dateRangeTextOf(dates) {
  if (!Array.isArray(dates) || !dates.length) return ''
  var first = dates[0].date
  var last = dates[dates.length - 1].date
  if (dates.length === 1) return '可预约日期：' + first
  return '可预约日期：' + first.slice(5) + ' 至 ' + last.slice(5) + '（共 ' + dates.length + ' 天）'
}

function historyTone(row) {
  if (!row || row.cancelled) return 'off'
  var status = Number(row.status)
  if (status === 2) return 'ok'
  if (status === 0 || status === 1) return 'info'
  if (status === 8) return 'warn'
  if (status === 9) return 'pending'
  return 'off'
}

function decorateHistoryRow(row, index) {
  if (!row || typeof row !== 'object') return null
  var start = typeof row.startTime === 'string' ? row.startTime : ''
  var end = typeof row.endTime === 'string' ? row.endTime : ''
  var timeText = start ? (end ? start + '-' + end : start) : ''
  return {
    key: String(row.id || '') + '-' + index,
    id: cleanText(row.id, 40),
    group: cleanText(row.group, 12),
    groupLabel: cleanText(row.groupLabel, 20),
    name: cleanText(row.name, 40) || '研习室',
    date: cleanText(row.date, 10),
    dateText: typeof row.date === 'string' && row.date.length >= 10 ? row.date.slice(5) : cleanText(row.date, 10),
    startTime: start,
    endTime: end,
    timeText: timeText,
    status: Number(row.status),
    signInModel: Number(row.signInModel) || 0,
    canQr: !row.cancelled && (Number(row.status) === 0 || Number(row.status) === 1) && !!row.id,
    canCancel: !row.cancelled && Number(row.status) === 0 && !!row.id,
    statusLabel: cleanText(row.statusLabel, 20) || '未知状态',
    cancelled: !!row.cancelled,
    tone: historyTone(row),
  }
}

function decorateBookingForm(form, previous) {
  if (!form || !Array.isArray(form.fields) || !form.fields.length) return null
  var previousValues = {}
  if (previous && Array.isArray(previous.fields)) {
    previous.fields.forEach(function (f) {
      if (f && f.key != null) previousValues[String(f.key)] = typeof f.value === 'string' ? f.value : ''
    })
  }
  var fields = []
  form.fields.forEach(function (f) {
    if (!f || f.key == null) return
    var key = String(f.key)
    var options = Array.isArray(f.options) ? f.options.map(function (o) {
      return { value: cleanText(o && o.value, 60), label: cleanText(o && o.label, 60) || cleanText(o && o.value, 60) }
    }).filter(function (o) { return !!o.value }) : []
    var value = Object.prototype.hasOwnProperty.call(previousValues, key)
      ? previousValues[key]
      : (typeof f.defaultValue === 'string' ? cleanText(f.defaultValue, 80) : '')
    if (f.control === 'select' && options.length && !options.some(function (o) { return o.value === value })) value = ''
    fields.push({
      key: key,
      label: cleanText(f.label, 40) || '必填项',
      control: f.control === 'select' ? 'select' : (f.control === 'textarea' ? 'textarea' : 'text'),
      required: !!f.required,
      maxLength: Number(f.maxLength) > 0 ? Math.min(300, Math.round(Number(f.maxLength))) : 200,
      options: options,
      value: value,
    })
  })
  if (!fields.length) return null
  return { title: cleanText(form.title, 40) || '预约表单', fields: fields }
}

function bookingFormValuesOf(form) {
  var values = {}
  if (form && Array.isArray(form.fields)) {
    form.fields.forEach(function (f) {
      if (f && f.key != null) values[String(f.key)] = typeof f.value === 'string' ? f.value : ''
    })
  }
  return values
}

function authKeyNow() {
  var ticket = library.getTicket()
  if (ticket) return 't:' + ticket
  var cookie = library.normalizeCookie(library.getCookie())
  return cookie ? ('c:' + cookie) : ''
}

Page({
  data: {
    view: 'loading',
    viewMessage: '',
    loadingDesc: DEFAULT_LOADING_DESC,
    mode: 'slots',
    selectedGroup: 'study',
    overviewReady: false,
    loadingOverview: false,
    overviewError: '',
    dateTabs: [],
    selectedDate: '',
    rooms: [],
    selectedRoomId: 0,
    selectedRoomName: '',
    dateRangeText: '',
    ruleText: '',
    officialTimeText: '',
    dataStale: false,
    staleText: '',
    boardLoading: false,
    boardError: '',
    boardReady: false,
    boardUpdatedText: '',
    slots: [],
    recommendations: [],
    hasRecommendations: false,
    recommendEmptyText: '',
    busyItems: [],
    busyCount: 0,
    hasSchedule: false,
    unplacedExamCount: 0,
    unscheduledCount: 0,
    historyLoaded: false,
    historyLoading: false,
    historyError: '',
    historyRows: [],
    historySummary: '',
    historyHasMore: false,
    historyPage: 1,
    cancellingKey: '',
    booking: null,
    bookingState: '',
    bookingRemark: '',
    bookingMessage: '',
    bookingNotice: '',
    remarkRequired: false,
    bookingForm: null,
    success: null,
    successQr: { loading: false, imageUrl: '', filePath: '', dataUrl: '', error: '' },
  },

  onLoad: function (options) {
    this._bookingSeq = 0
    this._qrSeq = 0
    this._overviews = {}
    this._groupErrors = { study: '', seminar: '' }
    this._boards = {}
    this._board = null
    this._busy = []
    this._roomByGroup = {}
    this._dateByGroup = {}
    this._currentGroup = 'study'
    this._overviewData = null
    this._overviewReceivedAt = 0
    this._overviewSeq = 0
    this._boardSeq = 0
    this._historySeq = 0
    this._authKey = ''
    this._todayStr = ''
    this._ticker = null
    this._pageVisible = false
    this._autoLoginInFlight = false
    this._autoReloginAttempted = false
    this._autoFailKey = ''
    this._mfaHandoff = false
    this._authErrorMsg = ''
    this._pendingMode = options && options.tab === 'history' ? 'history' : ''
    this._cancelBusy = false
    this._cancelSeq = 0
    theme.applyPageTheme(this, 'reserve')
    this._todayStr = scheduleUtil.formatLocalDate(new Date())
    this.loadPage(true)
  },

  onShow: function () {
    theme.applyPageTheme(this, 'reserve')
    this._pageVisible = true
    this.startTicker()
    if (this.data.bookingState === 'submitting' && authKeyNow() === this._authKey) return
    // 自动登录遇到短信二次认证时转交登录页；返回本页时重新判断凭证（完成验证则直接加载）
    if (this._mfaHandoff) {
      this._mfaHandoff = false
      this.loadPage(true)
      return
    }
    var todayStr = scheduleUtil.formatLocalDate(new Date())
    if (authKeyNow() !== this._authKey || todayStr !== this._todayStr) {
      this._todayStr = todayStr
      this.loadPage(true)
      return
    }
    var current = this._overviews[this._currentGroup]
    if (current && this.data.view === 'ready') {
      if (reserve.isStale(current.receivedAt)) {
        this.loadPage(true)
        return
      }
      // 本地课表、考试或临时安排可能刚在其他页面修改
      this.refreshLocalBusy()
      if (this._board && reserve.isStale(this._board.receivedAt)) {
        this.loadBoard(this.data.selectedRoomId, false)
      }
    }
  },

  onHide: function () {
    this._pageVisible = false
    this.stopTicker()
  },

  onUnload: function () {
    this._bookingSeq++
    this._qrSeq++
    this._cancelSeq++
    this._pageVisible = false
    this.stopTicker()
    this._overviewSeq++
    this._boardSeq++
    this._historySeq++
  },

  startTicker: function () {
    var that = this
    if (this._ticker) return
    this._ticker = setInterval(function () { that.checkStale() }, TICK_MS)
  },

  stopTicker: function () {
    if (this._ticker) {
      clearInterval(this._ticker)
      this._ticker = null
    }
  },

  checkStale: function () {
    if (!this._pageVisible || this.data.view !== 'ready' || this.data.mode !== 'slots') return
    if (!this._board) return
    var stale = reserve.isStale(this._board.receivedAt)
    if (stale !== !!this.data.dataStale) this.applyBoardView()
  },

  /** 清空页面数据并切换到指定状态；不影响已保存的凭证。 */
  resetView: function (view, message) {
    this.clearBooking()
    this._qrSeq++
    this.setData({
      bookingNotice: '',
      success: null,
      successQr: { loading: false, imageUrl: '', filePath: '', dataUrl: '', error: '' },
      cancellingKey: '',
    })
    this._overviewSeq++
    this._boardSeq++
    this._historySeq++
    this._overviewData = null
    this._overviewReceivedAt = 0
    this._overviews = {}
    this._cancelSeq++
    this._cancelBusy = false
    this._groupErrors = { study: '', seminar: '' }
    this._boards = {}
    this._board = null
    this._busy = []
    this._roomByGroup = {}
    this._dateByGroup = {}
    this.setData({
      view: view,
      viewMessage: message || '',
      loadingDesc: DEFAULT_LOADING_DESC,
      mode: 'slots',
      selectedGroup: this._currentGroup,
      overviewReady: false,
      loadingOverview: false,
      overviewError: '',
      dateTabs: [],
      selectedDate: '',
      rooms: [],
      selectedRoomId: 0,
      selectedRoomName: '',
      dateRangeText: '',
      ruleText: '',
      officialTimeText: '',
      dataStale: false,
      staleText: '',
      boardLoading: false,
      boardError: '',
      boardReady: false,
      boardUpdatedText: '',
      slots: [],
      recommendations: [],
      hasRecommendations: false,
      recommendEmptyText: '',
      busyItems: [],
      busyCount: 0,
      hasSchedule: false,
      unplacedExamCount: 0,
      unscheduledCount: 0,
      historyLoaded: false,
      historyLoading: false,
      historyError: '',
      historyRows: [],
      historySummary: '',
      historyHasMore: false,
      historyPage: 1,
    })
  },

  /** 用本机记住的账号密码自动重新登录；票据过期时无需用户再次输入。 */
  tryAutoLogin: function () {
    if (this._autoLoginInFlight) return true
    if (this._autoReloginAttempted) return false
    var account = library.getAccount()
    if (!account) return false
    var key = library.accountKey()
    if (!key || key === this._autoFailKey) return false
    var that = this
    this._autoLoginInFlight = true
    this._autoReloginAttempted = true
    this.setData({
      view: 'loading',
      loadingDesc: '正在用记住的账号自动登录学习通…',
      viewMessage: '',
      loadingOverview: false,
    })
    sync.chaoxingLoginViaCloud(account.username, account.password).then(function (res) {
      that._autoLoginInFlight = false
      if (res && res.needMfa && res.data && res.data.mfaTicket) {
        // 账号启用了二次认证：把 MFA 挑战转交登录页，由用户在登录页输入短信验证码。
        // 验证码已由云函数发送；不把账号密码放进全局变量。
        that._autoFailKey = key
        that._authErrorMsg = '学习通登录需要短信二次验证，请到登录页完成验证'
        var app = null
        try { app = (typeof getApp === 'function') ? getApp() : null } catch (e) { app = null }
        if (app && !app.globalData) app.globalData = {}
        if (app) {
          app.globalData.reserveMfaPending = {
            mfaTicket: res.data.mfaTicket,
            hint: res.msg || '学习通要求短信二次认证，请输入收到的验证码',
            rateLimited: !!res.data.rateLimited,
            retryAfterSec: res.data.retryAfterSec,
            cooldownSec: res.data.cooldownSec,
            createdAt: Date.now(),
          }
        }
        that._mfaHandoff = true
        wx.navigateTo({
          url: '/pages/reserve/liblogin?mfa=1',
          fail: function () {
            that._mfaHandoff = false
            if (app && app.globalData) app.globalData.reserveMfaPending = null
            that._authErrorMsg = '学习通登录需要短信二次验证，请点击登录继续'
            that.resetView('auth', that._authErrorMsg)
          },
        })
        return
      }
      if (!res || !res.ok) {
        that._autoFailKey = key
        that._authErrorMsg = '已记住的账号自动登录失败：' + ((res && res.msg) || '请重新输入密码')
        that.resetView('auth', that._authErrorMsg)
        return
      }
      var ticket = res.data && res.data.sessionTicket
      if (!ticket || !library.saveTicket(ticket)) {
        that._autoFailKey = key
        that._authErrorMsg = '学习通自动登录成功，但会话保存失败，请检查微信存储空间'
        that.resetView('auth', that._authErrorMsg)
        return
      }
      library.clearCookie()
      that._authErrorMsg = ''
      that._autoFailKey = ''
      that.loadPage(true)
    }).catch(function () {
      that._autoLoginInFlight = false
      that._autoFailKey = key
      that._authErrorMsg = '已记住的账号自动登录失败，请稍后重试'
      that.resetView('auth', that._authErrorMsg)
    })
    return true
  },

  loadPage: function (force) {
    this.clearBooking()
    var authKey = authKeyNow()
    var authChanged = authKey !== this._authKey
    this._authKey = authKey
    if (!authKey) {
      if (this.tryAutoLogin()) return
      this.resetView(this._authErrorMsg ? 'auth' : 'no_auth', this._authErrorMsg || '')
      return
    }
    this._authErrorMsg = ''
    this._autoFailKey = ''
    if (authChanged) {
      this.setData({ bookingNotice: '' })
      this._overviews = {}
      this._groupErrors = { study: '', seminar: '' }
      this._boards = {}
      this._board = null
      this._busy = []
      this._roomByGroup = {}
      this._dateByGroup = {}
      this._overviewData = null
      this._overviewReceivedAt = 0
      this.setData({
        historyLoaded: false,
        historyRows: [],
        historyError: '',
        historySummary: '',
        historyHasMore: false,
        historyPage: 1,
        historyLoading: false,
        mode: 'slots',
        cancellingKey: '',
      })
    }
    var that = this
    var groupKey = this._currentGroup
    var currentCached = this._overviews[groupKey]
    var seq = ++this._overviewSeq
    this.setData({
      view: currentCached ? 'ready' : 'loading',
      loadingDesc: '正在读取 2–4楼研习室与 5–7楼研讨室…',
      loadingOverview: true,
      overviewError: '',
    })
    Promise.all([
      sync.queryReserveOverview('', 'study'),
      sync.queryReserveOverview('', 'seminar'),
    ]).then(function (results) {
      if (seq !== that._overviewSeq) return
      that.setData({ loadingOverview: false })
      var authMsg = ''
      ;['study', 'seminar'].forEach(function (key, idx) {
        var res = results[idx]
        if (res && res.needAuth) {
          if (!authMsg) authMsg = res.msg || '学习通登录状态已过期'
          return
        }
        if (res && res.ok && res.data) {
          var data = res.data
          if (validDatesOf(data).length && reserve.decorateRooms(data.rooms, 0).length) {
            that._overviews[key] = { data: data, receivedAt: Date.now() }
            that._groupErrors[key] = ''
          } else {
            that._groupErrors[key] = '房间信息不完整，请稍后重试'
          }
        } else {
          that._groupErrors[key] = (res && res.msg) || '暂时无法读取'
        }
      })
      if (authMsg) {
        that.handleAuthError(authMsg)
        return
      }
      var studyOk = !!that._overviews.study
      var seminarOk = !!that._overviews.seminar
      if (!studyOk && !seminarOk) {
        var msg = that._groupErrors.study || that._groupErrors.seminar || '暂时无法读取研习室，请稍后重试'
        if (currentCached) {
          that.setData({ overviewError: msg })
          that.applyMergedOverview()
        } else {
          that.resetView('error', msg)
        }
        return
      }
      that._autoReloginAttempted = false
      that.setData({ view: 'ready' })
      if (that._pendingMode === 'history') {
        that._pendingMode = ''
        that.setData({ mode: 'history', historyLoaded: false })
        that.loadHistory(1, true)
      }
      // 概况重新拉取后，房间时段也重新读取，避免沿用旧状态
      that._boards = {}
      that._board = null
      that.applyMergedOverview()
    }).catch(function () {
      if (seq !== that._overviewSeq) return
      that.setData({ loadingOverview: false })
      if (currentCached) {
        that.setData({ overviewError: '刷新失败，请稍后重试' })
        that.applyMergedOverview()
      } else {
        that.resetView('error', '暂时无法读取研习室，请稍后重试')
      }
    })
  },

  /** 把两组合并后的全部房间平铺到同一页面；选中房间所属组的日期与时段用于下方联动。 */
  applyMergedOverview: function (preferRoomId, preferDate) {
    var that = this
    var errorParts = []
    GROUP_DEFS.forEach(function (g) {
      var err = that._groupErrors[g.key]
      if (err) errorParts.push(g.label + '读取失败：' + err)
    })
    var errorText = errorParts.join('；')
    var allRooms = mergedRoomsOf(this._overviews)
    if (!allRooms.length) {
      this._overviewData = null
      this._overviewReceivedAt = 0
      this._boards = {}
      this._board = null
      this._boardSeq++
      this.setData({
        selectedGroup: this._currentGroup,
        overviewReady: false,
        overviewError: errorText || '暂时无法读取',
        loadingOverview: false,
        dateTabs: [],
        selectedDate: '',
        rooms: [],
        selectedRoomId: 0,
        selectedRoomName: '',
        dateRangeText: '',
        ruleText: '',
        officialTimeText: '',
        dataStale: false,
        staleText: '',
        boardLoading: false,
        boardError: '',
        boardReady: false,
        boardUpdatedText: '',
        slots: [],
        recommendations: [],
        hasRecommendations: false,
        recommendEmptyText: '',
        busyItems: [],
        busyCount: 0,
        hasSchedule: false,
        unplacedExamCount: 0,
        unscheduledCount: 0,
      })
      return
    }
    var wantId = Number(preferRoomId || this.data.selectedRoomId || 0)
    var priorGroup = this._currentGroup
    var chosen = null
    allRooms.forEach(function (r) {
      if (!chosen && r.id === wantId && r.group === priorGroup) chosen = r
    })
    if (!chosen) {
      allRooms.forEach(function (r) { if (!chosen && r.id === wantId) chosen = r })
    }
    if (!chosen) chosen = allRooms[0]
    var groupKey = chosen.group
    var dates = datesOfGroup(this._overviews, groupKey)
    var todayStr = scheduleUtil.formatLocalDate(new Date())
    this._todayStr = todayStr
    var dateWant = preferDate || this._dateByGroup[groupKey] || this.data.selectedDate || ''
    var selectedDate = ''
    dates.forEach(function (d) { if (d.date === dateWant) selectedDate = d.date })
    if (!selectedDate) selectedDate = dates[0].date
    var selectedRoomId = Number(chosen.id)
    var cached = this._overviews[groupKey]
    var data = cached.data
    var officialTime = reserve.formatChinaClock(data.serverNow)
    this._currentGroup = groupKey
    this._dateByGroup[groupKey] = selectedDate
    this._roomByGroup[groupKey] = selectedRoomId
    this._overviewData = data
    this._overviewReceivedAt = cached.receivedAt
    this._board = null
    allRooms.forEach(function (r) {
      r.selected = r.group === groupKey && Number(r.id) === selectedRoomId
    })
    this.setData({
      selectedGroup: groupKey,
      overviewReady: true,
      overviewError: errorText,
      loadingOverview: false,
      selectedDate: selectedDate,
      dateTabs: reserve.buildDateTabs(dates, selectedDate, todayStr),
      rooms: allRooms,
      selectedRoomId: selectedRoomId,
      selectedRoomName: chosen.name || '',
      dateRangeText: dateRangeTextOf(dates),
      ruleText: ruleTextOf(data.rules),
      officialTimeText: officialTime ? ('官方时间 ' + officialTime) : '',
      boardLoading: false,
      boardError: '',
    })
    this.refreshLocalBusy()
    this.loadBoard(selectedRoomId, false)
  },

  refreshLocalBusy: function () {
    var dateStr = this.data.selectedDate
    var busy = []
    var tl = null
    var term = null
    try {
      if (dateStr && scheduleUtil.parseLocalDate(dateStr)) {
        var todayStr = scheduleUtil.formatLocalDate(new Date())
        var local = sync.loadLocalData()
        var cfg = sync.loadTermConfig(local)
        term = scheduleUtil.resolveScheduleTerm(sync.displaySchedule(local && local.schedule), cfg)
        var key = term ? term.key : build.SEMESTER.yearText + '-' + build.SEMESTER.term
        var effective = localStore.effectiveCourses(term && term.courses, key, term ? term.totalWeeks : cfg.semesterTotalWeeks)
        if (!term && effective.courses.length) {
          term = {
            semesterName: '自定义课表',
            key: key,
            startDate: cfg.semesterStartDate,
            totalWeeks: cfg.semesterTotalWeeks,
            sectionTimes: build.SECTION_TIMES,
            unscheduled: [],
          }
        }
        if (term) term.courses = effective.courses
        var ref = (term && term.startDate) || cfg.semesterStartDate
        var week = ref ? scheduleUtil.getRawWeekOfDate(dateStr, ref) : 0
        tl = scheduleUtil.buildDayTimeline({
          dateStr: dateStr,
          todayStr: todayStr,
          nowMinutes: -1,
          mySchedule: term,
          exams: (local && local.exams && local.exams.exams) || [],
          tempEvents: localStore.getEffectiveTempEventsForDate(dateStr, week),
          compareMode: false,
        })
        busy = reserve.buildBusyItems(tl.nodes || [])
      }
    } catch (e) {
      busy = []
      tl = null
      term = null
    }
    this._busy = busy
    this.setData({
      busyItems: busy,
      busyCount: busy.length,
      hasSchedule: !!(term && term.courses && term.courses.length),
      unplacedExamCount: tl ? (tl.unplacedExams || []).length : 0,
      unscheduledCount: tl && tl.unscheduledWeek ? (tl.unscheduledWeek.count || 0) : 0,
    })
    this.applyBoardView()
  },

  loadBoard: function (roomId, force) {
    var overview = this._overviewData
    if (!overview || !Array.isArray(overview.dates) || !overview.dates.length) return
    roomId = Number(roomId)
    var groupKey = this._currentGroup
    var key = groupKey + ':' + roomId
    var that = this
    var boardSeq = ++this._boardSeq
    var startDate = overview.dates[0].date
    var endDate = overview.dates[overview.dates.length - 1].date
    var cached = this._boards[key]
    if (cached) {
      this._board = cached
      this.setData({ boardLoading: false, boardError: '' })
      this.applyBoardView()
      if (!force && !reserve.isStale(cached.receivedAt)) return
    } else {
      this._board = null
      this.setData({
        boardReady: false,
        boardLoading: true,
        boardError: '',
        slots: [],
        recommendations: [],
        hasRecommendations: false,
        recommendEmptyText: '',
        dataStale: false,
        staleText: '',
        boardUpdatedText: '',
      })
    }
    this.setData({ boardLoading: true, boardError: '' })
    sync.queryReserveBoard(roomId, startDate, endDate, groupKey).then(function (res) {
      if (boardSeq !== that._boardSeq) return
      if (!res || !res.ok) {
        if (res && res.needAuth) {
          that.setData({ boardLoading: false })
          that.handleAuthError(res.msg)
          return
        }
        var msg = (res && res.msg) || '读取房间时段失败，请稍后重试'
        if (that._board && that._board.roomId === roomId && that._board.group === groupKey) {
          that.setData({ boardLoading: false, boardError: msg })
          that.applyBoardView()
        } else {
          that.setData({
            boardLoading: false,
            boardError: msg,
            boardReady: false,
            slots: [],
            recommendations: [],
            hasRecommendations: false,
          })
        }
        return
      }
      var data = res.data
      if (!data || Number(data.itemId) !== roomId || !Array.isArray(data.dates)
        || (data.app && data.app !== groupKey)) {
        that.setData({ boardLoading: false, boardError: '房间时段数据格式异常，请稍后重试' })
        return
      }
      var board = { group: groupKey, roomId: roomId, data: data, receivedAt: Date.now() }
      that._boards[key] = board
      that._board = board
      that.setData({ boardLoading: false, boardError: '' })
      that.applyBoardView()
    }).catch(function () {
      if (boardSeq !== that._boardSeq) return
      if (that._board && that._board.roomId === roomId && that._board.group === groupKey) {
        that.setData({ boardLoading: false, boardError: '读取房间时段失败，请稍后重试' })
        that.applyBoardView()
      } else {
        that.setData({ boardLoading: false, boardError: '读取房间时段失败，请稍后重试', boardReady: false })
      }
    })
  },

  applyBoardView: function () {
    var board = this._board
    if (!board) {
      this.setData({
        boardReady: false,
        slots: [],
        recommendations: [],
        hasRecommendations: false,
        recommendEmptyText: '',
        dataStale: false,
        staleText: '',
        boardUpdatedText: '',
      })
      return
    }
    var stale = reserve.isStale(board.receivedAt)
    if (stale && this.data.booking && this.data.bookingState !== 'submitting') this.expireBooking()
    var dateStr = this.data.selectedDate
    var day = null
    var dates = board.data && Array.isArray(board.data.dates) ? board.data.dates : []
    dates.forEach(function (d) { if (d && d.date === dateStr) day = d })
    var rows = reserve.decorateSlots(day ? day.slots : [], this._busy || [], { stale: stale })
    var recs = reserve.recommendationsOf(rows)
    var emptyText = ''
    if (!stale && rows.length && !recs.length) {
      var hasAvailable = false
      rows.forEach(function (r) { if (r.status === 'available') hasAvailable = true })
      emptyText = hasAvailable ? '可预约时段都与课表或本地安排冲突' : '当前没有可预约且课表空闲的时段'
    }
    var updated = board.data && board.data.updatedAt ? reserve.formatChinaClock(board.data.updatedAt) : ''
    if (!updated) updated = reserve.formatChinaClock(board.receivedAt)
    this.setData({
      boardReady: true,
      slots: rows,
      recommendations: recs,
      hasRecommendations: recs.length > 0,
      recommendEmptyText: emptyText,
      dataStale: stale,
      staleText: stale ? ('数据已超过 ' + Math.round(reserve.STALE_MS / 60000) + ' 分钟，请点右上角刷新') : '',
      boardUpdatedText: updated ? ('更新于 ' + updated) : '',
    })
  },

  clearBooking: function () {
    this._bookingSeq++
    this._officialUrl = ''
    if (this.data.booking || this.data.bookingForm) {
      this.setData({
        booking: null,
        bookingState: '',
        bookingRemark: '',
        bookingMessage: '',
        remarkRequired: false,
        bookingForm: null,
      })
    }
  },

  onCloseBooking: function () {
    if (this.data.bookingState !== 'submitting') this.clearBooking()
  },

  expireBooking: function () {
    this.clearBooking()
    wx.showToast({ title: '时段已过期，请刷新后重选', icon: 'none' })
  },

  onBookSlot: function (e) {
    if (this.data.booking || this.data.mode !== 'slots' || this.data.view !== 'ready') return
    if (this.data.boardLoading || this.data.loadingOverview) return wx.showToast({ title: '正在刷新，请稍候', icon: 'none' })
    if (!this._board || reserve.isStale(this._board.receivedAt)) return this.expireBooking()
    var start = e.currentTarget.dataset.start
    var rows = this.data.slots
    var index = -1
    rows.forEach(function (r, i) { if (r.start === start) index = i })
    var first = rows[index]
    if (!first || first.status !== 'available' || first.mine) {
      return wx.showToast({ title: (first && (first.reasonText || first.statusLabel)) || '该时段不可约', icon: 'none' })
    }
    var rules = this._board.data.rules || this._overviewData.rules || {}
    var limit = Number(rules.durationLimitOpen) === 1 ? Number(rules.durationLimitMin) : 120
    var next = rows[index + 1]
    var choices = [{ end: first.end, minutes: first.endMin - first.startMin, conflict: first.conflictText }]
    if (next && next.start === first.end && next.status === 'available' && !next.mine && next.endMin - first.startMin <= Math.min(limit, 120)) {
      choices.push({ end: next.end, minutes: next.endMin - first.startMin, conflict: [first.conflictText, next.conflictText].filter(Boolean).join('、') })
    }
    this._officialUrl = ''
    this.setData({
      booking: {
        app: this._currentGroup, itemId: this.data.selectedRoomId, date: this.data.selectedDate,
        start: first.start, choices: choices, end: first.end, conflict: first.conflictText,
      },
      bookingRemark: '',
      bookingMessage: '',
      remarkRequired: false,
      bookingForm: null,
    })
    this.prepareBooking()
  },

  onBookingDuration: function (e) {
    var b = this.data.booking
    var end = e.currentTarget.dataset.end
    if (!b || b.end === end || this.data.bookingState === 'submitting') return
    var choice = b.choices.filter(function (c) { return c.end === end })[0]
    if (!choice) return
    b.end = end
    b.conflict = choice.conflict
    this.setData({ booking: b })
    this.prepareBooking()
  },

  bookingParams: function () {
    var b = this.data.booking
    return {
      app: b.app,
      itemId: b.itemId,
      date: b.date,
      start: b.start,
      end: b.end,
      formValues: bookingFormValuesOf(this.data.bookingForm),
    }
  },

  prepareBooking: function () {
    if (!this.data.booking || this.data.bookingState === 'submitting') return
    if (!this._board || reserve.isStale(this._board.receivedAt)) return this.expireBooking()
    var that = this
    var seq = ++this._bookingSeq
    this._officialUrl = ''
    this.setData({ bookingState: 'checking', bookingMessage: '' })
    sync.prepareReserveBooking(this.bookingParams()).then(function (res) {
      if (seq !== that._bookingSeq) return
      if (res && res.needAuth) {
        that.clearBooking()
        return that.handleAuthError(res.msg)
      }
      var data = res && res.ok && res.data
      if (!data || typeof data.requiresOfficial !== 'boolean') {
        that.setData({ bookingState: 'failed', bookingMessage: (res && res.msg) || '暂时无法核对时段，请重试' })
        return
      }
      that._officialUrl = data.officialUrl || ''
      that.setData({
        bookingState: data.requiresOfficial ? 'official' : 'ready',
        remarkRequired: !!data.remarkRequired,
        bookingMessage: data.reason || '',
        bookingForm: data.requiresOfficial ? null : decorateBookingForm(data.form, that.data.bookingForm),
      })
    }).catch(function () {
      if (seq === that._bookingSeq) that.setData({ bookingState: 'failed', bookingMessage: '核对时段失败，请检查网络后重试' })
    })
  },

  onBookingRemark: function (e) {
    if (this.data.bookingState === 'ready') this.setData({ bookingRemark: e.detail.value, bookingMessage: '' })
  },

  onBookingFormInput: function (e) {
    if (this.data.bookingState !== 'ready' || !this.data.bookingForm) return
    var index = Number(e.currentTarget.dataset.index)
    var form = this.data.bookingForm
    var fields = (form.fields || []).slice()
    if (!isFinite(index) || index < 0 || index >= fields.length) return
    var value = e.detail && typeof e.detail.value === 'string' ? e.detail.value : ''
    var nextField = Object.assign({}, fields[index], { value: value })
    fields[index] = nextField
    this.setData({
      bookingForm: { title: form.title, fields: fields },
      bookingMessage: '',
    })
  },

  onBookingFormOption: function (e) {
    if (this.data.bookingState !== 'ready' || !this.data.bookingForm) return
    var index = Number(e.currentTarget.dataset.index)
    var value = e.currentTarget.dataset.value || ''
    var form = this.data.bookingForm
    var fields = (form.fields || []).slice()
    if (!isFinite(index) || index < 0 || index >= fields.length) return
    if (!fields[index].options || !fields[index].options.some(function (o) { return o.value === value })) return
    var nextField = Object.assign({}, fields[index], { value: value })
    fields[index] = nextField
    this.setData({
      bookingForm: { title: form.title, fields: fields },
      bookingMessage: '',
    })
  },

  validateBookingForm: function () {
    var form = this.data.bookingForm
    if (!form) return ''
    var fields = form.fields || []
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i]
      var value = typeof f.value === 'string' ? f.value.trim() : ''
      if (f.required && !value) return (f.control === 'select' ? '请选择' : '请填写') + f.label
      if (f.maxLength && value.length > f.maxLength) return f.label + '最多 ' + f.maxLength + ' 个字'
    }
    return ''
  },

  onCopyRoomUrl: function () {
    if (this.data.bookingState !== 'official') return
    if (!/^https:\/\/office\.chaoxing\.com\//.test(this._officialUrl)) return wx.showToast({ title: '请在学习通内打开图书馆预约', icon: 'none' })
    wx.setClipboardData({ data: this._officialUrl, fail: function () { wx.showToast({ title: '复制失败，请在学习通内预约', icon: 'none' }) } })
  },

  onSubmitBooking: function () {
    if (this.data.bookingState !== 'ready') return
    if (!this._board || reserve.isStale(this._board.receivedAt)) return this.expireBooking()
    if (this._authKey !== authKeyNow()) return this.loadPage(true)
    var params = this.bookingParams()
    params.remark = this.data.bookingRemark.trim()
    if (this.data.remarkRequired && !params.remark) return this.setData({ bookingMessage: '请填写预约备注' })
    var formError = this.validateBookingForm()
    if (formError) return this.setData({ bookingMessage: formError })
    params.confirmed = true
    var seq = ++this._bookingSeq
    var that = this
    this.setData({ bookingState: 'submitting', bookingMessage: '' })
    sync.submitReserveBooking(params).then(function (res) {
      if (seq !== that._bookingSeq) return
      if (!res || res.uncertain || res.ok) {
        var ok = !!(res && res.ok && res.data && res.data.submitted && !res.uncertain)
        return that.finishBooking(ok, res && res.data)
      }
      if (res.needAuth) {
        that.clearBooking()
        return that.handleAuthError(res.msg)
      }
      that.setData({ bookingState: 'failed', bookingMessage: res.msg || '提交失败，请重新核对时段' })
    }, function () {
      if (seq === that._bookingSeq) that.finishBooking(false)
    })
  },

  finishBooking: function (submitted, data) {
    var b = this.data.booking
    var notice = this.data.selectedRoomName + ' · ' + b.date + ' ' + b.start + '–' + b.end
    notice += submitted ? ' 已提交，请核对预约状态。' : ' 提交结果待确认，请先核对记录，勿重复提交。'
    var signIn = data && data.signIn && typeof data.signIn === 'object' ? data.signIn : {}
    var success = submitted ? {
      app: b.app,
      itemId: b.itemId,
      reserveUserId: data && data.reserveUserId ? String(data.reserveUserId) : '',
      roomName: this.data.selectedRoomName,
      date: b.date,
      start: b.start,
      end: b.end,
      signInModel: Number(signIn.model) || 0,
      preMinutes: Number(signIn.preMinutes) || 0,
      afterMinutes: Number(signIn.afterMinutes) || 0,
      qrcodeOpen: Number(signIn.qrcodeOpen) || 0,
      payUrl: data && data.payUrl ? String(data.payUrl) : '',
      fromHistory: false,
      canCancel: !!(data && data.reserveUserId),
    } : null
    this.clearBooking()
    this._boardSeq++
    this._board = null
    this._boards = {}
    this._qrSeq++
    this.setData({
      mode: 'history',
      bookingNotice: notice,
      historyLoaded: false,
      historyRows: [],
      historySummary: '',
      historyHasMore: false,
      success: success,
      successQr: { loading: false, imageUrl: '', filePath: '', dataUrl: '', error: '' },
    })
    this.loadHistory(1, true)
    if (success) {
      reserveEvents.upsert({
        id: success.reserveUserId,
        app: success.app,
        groupLabel: groupDefOf(success.app) ? groupDefOf(success.app).label : '',
        itemId: success.itemId,
        name: success.roomName,
        date: success.date,
        startTime: success.start,
        endTime: success.end,
        status: 0,
        signInModel: success.signInModel,
      })
    }
    if (success) this.loadSuccessQr()
    if (wx.pageScrollTo) wx.pageScrollTo({ scrollTop: 0 })
  },

  cacheQrImage: function (dataUrl, reserveUserId) {
    var match = /^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/.exec(String(dataUrl || ''))
    if (!match) return { url: '', filePath: '' }
    var filePath = ''
    try {
      var fs = typeof wx !== 'undefined' && wx.getFileSystemManager ? wx.getFileSystemManager() : null
      if (fs && wx.env && wx.env.USER_DATA_PATH && typeof fs.writeFileSync === 'function') {
        filePath = wx.env.USER_DATA_PATH + '/reserve-qr-' + String(reserveUserId || 'record') + '.png'
        fs.writeFileSync(filePath, match[1], 'base64')
      }
    } catch (e) {
      filePath = ''
    }
    return { url: filePath || dataUrl, filePath: filePath }
  },

  loadSuccessQr: function () {
    var info = this.data.success
    if (!info) return
    if (!info.reserveUserId) {
      this.setData({
        successQr: { loading: false, imageUrl: '', filePath: '', dataUrl: '', error: '未获取到预约记录编号，请稍后在“我的预约”中查看预约码' },
      })
      return
    }
    var that = this
    var seq = ++this._qrSeq
    this.setData({ successQr: { loading: true, imageUrl: '', filePath: '', dataUrl: '', error: '' } })
    sync.reserveQr(info.app, info.reserveUserId).then(function (res) {
      if (seq !== that._qrSeq) return
      if (res && res.needAuth) {
        that.handleAuthError(res.msg)
        return
      }
      if (!res || !res.ok || !res.data || !res.data.imageUrl) {
        that.setData({
          successQr: { loading: false, imageUrl: '', filePath: '', dataUrl: '', error: (res && res.msg) || '暂时无法获取预约码，请稍后重试' },
        })
        return
      }
      var record = res.data
      var cached = that.cacheQrImage(record.imageUrl, info.reserveUserId)
      if (!cached.url) {
        that.setData({ successQr: { loading: false, imageUrl: '', filePath: '', dataUrl: '', error: '预约码图片格式异常，请稍后重试' } })
        return
      }
      var next = {
        app: info.app,
        itemId: Number(record.itemId) || info.itemId || 0,
        reserveUserId: info.reserveUserId,
        roomName: cleanText(record.name, 40) || info.roomName,
        date: record.date || info.date,
        start: record.startTime || info.start,
        end: record.endTime || info.end,
        signInModel: record.signInModel != null ? Number(record.signInModel) || 0 : info.signInModel,
        preMinutes: record.preMinutes != null ? Number(record.preMinutes) || 0 : info.preMinutes,
        afterMinutes: record.afterMinutes != null ? Number(record.afterMinutes) || 0 : info.afterMinutes,
        qrcodeOpen: record.qrcodeOpen != null ? Number(record.qrcodeOpen) || 0 : info.qrcodeOpen,
        payUrl: info.payUrl || '',
        fromHistory: !!info.fromHistory,
        canCancel: !!info.canCancel,
      }
      that.setData({
        success: next,
        successQr: {
          loading: false,
          imageUrl: cached.url,
          filePath: cached.filePath,
          dataUrl: cached.filePath ? '' : record.imageUrl,
          error: '',
        },
      })
    }, function () {
      if (seq === that._qrSeq) {
        that.setData({ successQr: { loading: false, imageUrl: '', filePath: '', dataUrl: '', error: '暂时无法获取预约码，请检查网络后重试' } })
      }
    })
  },

  onCloseSuccess: function () {
    this._qrSeq++
    this.setData({
      success: null,
      successQr: { loading: false, imageUrl: '', filePath: '', dataUrl: '', error: '' },
    })
  },

  onRetryQr: function () {
    if (this.data.successQr.loading) return
    this.loadSuccessQr()
  },

  onSaveQr: function () {
    var path = this.data.successQr && this.data.successQr.filePath
    if (!path || typeof wx === 'undefined' || !wx.saveImageToPhotosAlbum) {
      wx.showToast({ title: '请长按预约码图片保存', icon: 'none' })
      return
    }
    wx.saveImageToPhotosAlbum({
      filePath: path,
      success: function () { wx.showToast({ title: '已保存到相册', icon: 'none' }) },
      fail: function (err) {
        var msg = (err && err.errMsg) || ''
        wx.showToast({
          title: /auth|deny|authorize/i.test(msg) ? '请在设置中允许保存到相册' : '保存失败，可长按图片保存',
          icon: 'none',
        })
      },
    })
  },

  onOpenHistoryQr: function (e) {
    var index = Number(e.currentTarget.dataset.index)
    var row = (this.data.historyRows || [])[index]
    if (!row || !row.canQr || !row.id) return
    this._qrSeq++
    this.setData({
      success: {
        app: row.group || 'study',
        itemId: 0,
        reserveUserId: String(row.id),
        roomName: row.name,
        date: row.date,
        start: row.startTime,
        end: row.endTime,
        signInModel: row.signInModel || 0,
        preMinutes: 0,
        afterMinutes: 0,
        qrcodeOpen: 0,
        payUrl: '',
        fromHistory: true,
        canCancel: !!row.canCancel,
      },
      successQr: { loading: false, imageUrl: '', filePath: '', dataUrl: '', error: '' },
    })
    this.loadSuccessQr()
  },

  onCancelHistory: function (e) {
    if (this._cancelBusy) return
    var index = Number(e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.index : -1)
    var row = (this.data.historyRows || [])[index]
    if (!row || !row.canCancel || !row.id) return
    this.confirmCancel({
      key: row.key,
      id: row.id,
      group: row.group || 'study',
      name: row.name,
      date: row.date,
      startTime: row.startTime,
      endTime: row.endTime,
      fromSuccess: false,
    })
  },

  onCancelSuccess: function () {
    if (this._cancelBusy) return
    var success = this.data.success
    if (!success || !success.canCancel || !success.reserveUserId) return
    this.confirmCancel({
      key: 'success',
      id: String(success.reserveUserId),
      group: success.app || 'study',
      name: success.roomName,
      date: success.date,
      startTime: success.start,
      endTime: success.end,
      fromSuccess: true,
    })
  },

  confirmCancel: function (row) {
    if (!row || !row.id) return
    var that = this
    var when = (row.date || '') + ' ' + (row.startTime || '') + (row.endTime ? '–' + row.endTime : '')
    wx.showModal({
      title: '取消预约',
      content: '确定取消 ' + (row.name || '该预约') + ' ' + when + ' 的预约吗？取消后时段会释放，是否计入违约以图书馆规则为准。',
      confirmText: '取消预约',
      cancelText: '再想想',
      confirmColor: '#e04f4f',
      success: function (res) {
        if (res && res.confirm) that.doCancelReservation(row)
      },
      fail: function () {
        wx.showToast({ title: '无法打开确认框，请重试', icon: 'none' })
      },
    })
  },

  doCancelReservation: function (row) {
    if (!row || !row.id || this._cancelBusy) return
    var that = this
    var group = row.group || 'study'
    var key = row.key || ('history-' + group + '-' + row.id)
    var seq = ++this._cancelSeq
    this._cancelBusy = true
    this.setData({ cancellingKey: key })
    sync.cancelReserveBooking(group, row.id).then(function (res) {
      if (seq !== that._cancelSeq) return
      that._cancelBusy = false
      if (res && res.ok && res.data && res.data.cancelled === true && !res.uncertain) {
        reserveEvents.remove(row.id, group)
        var rows = (that.data.historyRows || []).map(function (item) {
          if (!item || item.id !== row.id || (item.group || 'study') !== group) return item
          return Object.assign({}, item, {
            status: 7,
            statusLabel: '已取消',
            cancelled: true,
            canQr: false,
            canCancel: false,
            tone: 'off',
          })
        })
        var patch = { cancellingKey: '', historyRows: rows }
        if (that.data.success && String(that.data.success.reserveUserId) === String(row.id)
          && (that.data.success.app || 'study') === group) {
          that._qrSeq++
          patch.success = null
          patch.successQr = { loading: false, imageUrl: '', filePath: '', dataUrl: '', error: '' }
        }
        that.setData(patch)
        wx.showToast({ title: '预约已取消', icon: 'success' })
        that.loadHistory(1, true)
        return
      }
      that.setData({ cancellingKey: '' })
      if (res && res.needAuth) {
        that.handleAuthError(res.msg)
        return
      }
      if (res && res.uncertain) {
        wx.showModal({
          title: '取消结果待确认',
          content: '网络或官方响应异常，请刷新「我的预约」确认是否已取消，避免重复操作。',
          showCancel: false,
          confirmText: '知道了',
          cancelText: '关闭',
          success: function () {},
          fail: function () {},
        })
        that.loadHistory(1, true)
        return
      }
      wx.showModal({
        title: '取消失败',
        content: (res && res.msg) || '暂时无法取消，请稍后重试或到学习通操作。',
        showCancel: false,
        confirmText: '知道了',
        cancelText: '关闭',
        success: function () {},
        fail: function () {},
      })
    }, function () {
      if (seq !== that._cancelSeq) return
      that._cancelBusy = false
      that.setData({ cancellingKey: '' })
      wx.showToast({ title: '网络异常，请刷新我的预约确认', icon: 'none' })
    })
  },

  onSelectDate: function (e) {
    if (this.data.bookingState === 'submitting') return
    this.clearBooking()
    var date = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.date : ''
    if (!date || date === this.data.selectedDate || !scheduleUtil.parseLocalDate(date)) return
    var dates = this._overviewData && Array.isArray(this._overviewData.dates) ? this._overviewData.dates : []
    this._dateByGroup[this._currentGroup] = date
    this.setData({
      selectedDate: date,
      dateTabs: reserve.buildDateTabs(dates, date, this._todayStr || scheduleUtil.formatLocalDate(new Date())),
    })
    this.refreshLocalBusy()
  },

  onSelectRoom: function (e) {
    if (this.data.bookingState === 'submitting') return
    this.clearBooking()
    var dataset = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset : {}
    var id = Number(dataset.id)
    var wantGroup = dataset.group || ''
    if (!isFinite(id) || id <= 0 || id === Number(this.data.selectedRoomId)) return
    var rooms = this.data.rooms || []
    var chosen = null
    rooms.forEach(function (r) {
      if (Number(r.id) !== id) return
      if (wantGroup && r.group !== wantGroup) return
      if (!chosen) chosen = r
    })
    if (!chosen) return
    var groupKey = chosen.group || this._currentGroup
    var cached = this._overviews[groupKey]
    if (!cached || !cached.data) return
    var dates = validDatesOf(cached.data)
    if (!dates.length) return
    var wantDate = this.data.selectedDate || ''
    var selectedDate = ''
    dates.forEach(function (d) { if (d.date === wantDate) selectedDate = d.date })
    if (!selectedDate) selectedDate = dates[0].date
    this._currentGroup = groupKey
    this._roomByGroup[groupKey] = id
    this._dateByGroup[groupKey] = selectedDate
    this._overviewData = cached.data
    this._overviewReceivedAt = cached.receivedAt
    rooms = rooms.map(function (r) {
      return {
        key: r.key,
        id: r.id,
        name: r.name,
        openText: r.openText,
        group: r.group,
        groupLabel: r.groupLabel,
        selected: r.group === groupKey && Number(r.id) === id,
      }
    })
    var officialTime = reserve.formatChinaClock(cached.data.serverNow)
    this._board = null
    this.setData({
      selectedGroup: groupKey,
      selectedRoomId: id,
      selectedRoomName: chosen.name || '',
      rooms: rooms,
      selectedDate: selectedDate,
      dateTabs: reserve.buildDateTabs(dates, selectedDate, this._todayStr || scheduleUtil.formatLocalDate(new Date())),
      dateRangeText: dateRangeTextOf(dates),
      ruleText: ruleTextOf(cached.data.rules),
      officialTimeText: officialTime ? ('官方时间 ' + officialTime) : '',
      boardReady: false,
      boardLoading: true,
      boardError: '',
      boardUpdatedText: '',
      slots: [],
      recommendations: [],
      hasRecommendations: false,
      recommendEmptyText: '',
      dataStale: false,
      staleText: '',
    })
    this.refreshLocalBusy()
    this.loadBoard(id, false)
  },

  onSwitchMode: function (e) {
    if (this.data.bookingState === 'submitting') return
    this.clearBooking()
    var mode = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.mode : ''
    if (mode !== 'slots' && mode !== 'history') return
    if (mode === this.data.mode) return
    this.setData({ mode: mode })
    if (mode === 'history') {
      if (!this.data.historyLoaded && !this.data.historyLoading) this.loadHistory(1, true)
    } else if (!this._board && !this.data.boardLoading) {
      this.loadBoard(this.data.selectedRoomId, false)
    } else {
      this.applyBoardView()
    }
  },

  loadHistory: function (page, replace) {
    if (!this._authKey) return
    var that = this
    var seq = ++this._historySeq
    var targetPage = Math.max(1, parseInt(page, 10) || 1)
    this.setData({ historyLoading: true, historyError: '' })
    sync.queryReserveHistory(targetPage).then(function (res) {
      if (seq !== that._historySeq) return
      if (!res || !res.ok) {
        if (res && res.needAuth) {
          that.setData({ historyLoading: false })
          that.handleAuthError(res.msg)
          return
        }
        that.setData({
          historyLoading: false,
          historyError: (res && res.msg) || '读取预约记录失败，请稍后重试',
        })
        return
      }
      var data = res.data || {}
      var incoming = Array.isArray(data.rows) ? data.rows : []
      var existing = replace ? [] : (that.data.historyRows || []).slice()
      var offset = existing.length
      incoming.forEach(function (row, index) {
        var decorated = decorateHistoryRow(row, offset + index)
        if (decorated) existing.push(decorated)
      })
      var currentPage = Number(data.cpage) || targetPage
      var totalPage = Number(data.totalPage) || 0
      var totalRow = Number(data.totalRow)
      if (!isFinite(totalRow) || totalRow < 0) totalRow = existing.length
      that.setData({
        historyLoading: false,
        historyLoaded: true,
        historyError: '',
        historyRows: existing,
        historyPage: currentPage,
        historySummary: '共 ' + totalRow + ' 条记录',
        historyHasMore: currentPage < totalPage,
      })
    }).catch(function () {
      if (seq !== that._historySeq) return
      that.setData({ historyLoading: false, historyError: '读取预约记录失败，请稍后重试' })
    })
  },

  onLoadMoreHistory: function () {
    if (this.data.historyLoading || !this.data.historyHasMore) return
    this.loadHistory((Number(this.data.historyPage) || 1) + 1, false)
  },

  onRetryHistory: function () {
    if (this.data.historyLoading) return
    this.loadHistory(1, true)
  },

  onRefresh: function () {
    if (this.data.bookingState === 'submitting') return
    if (this.data.loadingOverview || this.data.boardLoading || this.data.historyLoading) return
    if (this.data.view === 'auth') {
      this.onRetryAuth()
      return
    }
    if (this.data.view === 'no_auth' || this.data.view === 'error') {
      this.loadPage(true)
      return
    }
    if (this.data.view !== 'ready') return
    if (this.data.mode === 'history') {
      this.loadHistory(1, true)
      return
    }
    this.loadPage(true)
  },

  handleAuthError: function (msg) {
    if (this._autoLoginInFlight) return
    if (!library.hasTicket() && !library.hasCookie() && (this.data.view === 'auth' || this.data.view === 'loading')) return
    // 当前会话失效：清除它；若本机记住了账号密码，loadPage 会自动重新登录
    library.clearTicket()
    library.clearCookie()
    this._authKey = ''
    this._authErrorMsg = msg || '学习通登录状态已过期，请重新登录'
    this._autoFailKey = ''
    if (this._autoReloginAttempted || !library.getAccount()) {
      this.resetView('auth', this._authErrorMsg)
      return
    }
    this._overviewSeq++
    this._boardSeq++
    this._historySeq++
    this.loadPage(true)
  },

  onRetryAuth: function () {
    this._autoReloginAttempted = false
    this._autoFailKey = ''
    this._authErrorMsg = ''
    this.loadPage(true)
  },

  onGoImport: function () {
    wx.navigateTo({
      url: '/pages/reserve/liblogin',
      fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
    })
  },

  onGoCookieImport: function () {
    wx.navigateTo({
      url: '/pages/reserve/libcookie',
      fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
    })
  },

  onShareAppMessage: function () {
    return share.getShareAppMessage()
  },

  onShareTimeline: function () {
    return share.getShareTimeline()
  },
})
