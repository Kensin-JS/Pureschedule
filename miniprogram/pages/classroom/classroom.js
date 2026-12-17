// pages/classroom/classroom.js —— 空教室实时查询（N2155，严格 ES5）
var sync = require('../../utils/sync.js')
var build = require('../../utils/build.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')

var DAY_LABELS = ['一', '二', '三', '四', '五', '六', '日']
var SECTION_COUNT = 10

var HUGUANG_BUILDING_NAMES = [
  '博文楼', '第二实验综合楼', '动物科学基地', '动物医院', '工厂', '工程训练中心',
  '广学楼', '海博楼', '海创楼', '海科楼', '林果楼', '林学后山基地', '轮机实验楼',
  '明德楼', '水产科技楼', '体育场', '体育馆', '体育课场地（湖光）', '图海楼',
  '图书馆（东区）', '望海楼', '线上教学', '兴海楼', '兴教楼', '兴农楼',
  '学生活动中心', '艺海楼A', '艺海楼B', '艺海楼C', '智能制造创新实践基地',
  '钟海楼', '无楼号',
]

function buildFallbackBuildings() {
  var list = [{ value: '', label: '全部' }]
  var i
  for (i = 0; i < HUGUANG_BUILDING_NAMES.length; i++) {
    var name = HUGUANG_BUILDING_NAMES[i]
    list.push({ value: 'kw:' + name, label: name })
  }
  return list
}

var CATEGORY_NAMES = [
  '网络教室', '多功能计算机房', '实验剧场', '录像', '运动场', '实验室',
  '多媒体教室', '语音室', '计算机房', '普通教室', '其它', '画室',
  '绘图教室', '设计教室', '声乐教室', '键盘教室', '琴房', '舞蹈教室',
  '操场', '艺术类', '智慧教室',
]

function buildFallbackCategories() {
  var list = [{ value: '', label: '全部' }]
  var i
  for (i = 0; i < CATEGORY_NAMES.length; i++) {
    var name = CATEGORY_NAMES[i]
    list.push({
      value: name === '多媒体教室' ? '01' : ('catkw:' + name),
      label: name,
    })
  }
  return list
}

var FALLBACK_CATEGORIES = buildFallbackCategories()

var FALLBACK_META = {
  campuses: [{ value: '1', label: '湖光校区' }],
  buildings: buildFallbackBuildings(),
  categories: FALLBACK_CATEGORIES,
  defaultCampus: '1',
  defaultBuilding: '',
  defaultCategory: '',
  defaultYear: '',
  defaultTerm: '',
}

function parseLocalDate(str) {
  var parts = String(str || '').split('-')
  if (parts.length !== 3) return null
  var y = parseInt(parts[0], 10)
  var m = parseInt(parts[1], 10)
  var d = parseInt(parts[2], 10)
  if (!y || !m || !d) return null
  return new Date(y, m - 1, d)
}

function calcCurrentWeek(startDateStr, totalWeeks) {
  var start = parseLocalDate(startDateStr)
  if (!start) return 1
  var now = new Date()
  var today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  var diffDays = Math.floor((today.getTime() - start.getTime()) / 86400000)
  var wk = Math.floor(diffDays / 7) + 1
  if (wk < 1) return 1
  if (wk > totalWeeks) return totalWeeks
  return wk
}

function defaultSectionsForNow() {
  var h = new Date().getHours()
  if (h < 10) return [1, 2]
  if (h < 12) return [3, 4]
  if (h < 16) return [5, 6]
  if (h < 18) return [7, 8]
  return [9, 10]
}

function resolveTermParams(local) {
  var xnm = ''
  var xqm = ''
  var label = ''
  var sem = local && local.schedule && local.schedule.semester
  if (sem && sem.year) {
    var yParts = String(sem.year).split('-')
    if (yParts[0] && /^\d{4}$/.test(yParts[0])) xnm = yParts[0]
    var tNum = parseInt(sem.term, 10)
    if (tNum === 1) xqm = '3'
    else if (tNum === 2) xqm = '12'
    else if (tNum === 3) xqm = '16'
    if (sem.year && tNum) label = sem.year + ' 第' + tNum + '学期'
  }
  if (!xnm) {
    var curYear = String((build.CURRENT_TERM && build.CURRENT_TERM.xnmc) || build.SEMESTER.yearText).split('-')[0]
    xnm = curYear.slice(0, 4)
  }
  if (!xqm) {
    var curTerm = parseInt((build.CURRENT_TERM && build.CURRENT_TERM.xqmc) || '2', 10)
    xqm = curTerm === 1 ? '3' : (curTerm === 3 ? '16' : '12')
  }
  if (!label) {
    var ct = build.CURRENT_TERM || {}
    label = (ct.xnmc || (xnm + '-' + (parseInt(xnm, 10) + 1))) + ' 第' + (ct.xqmc || (xqm === '3' ? '1' : '2')) + '学期'
  }
  return { xnm: xnm, xqm: xqm, termLabel: label }
}

function buildWeekOptions(totalWeeks, selectedArr) {
  var list = []
  var i
  for (i = 1; i <= totalWeeks; i++) {
    list.push({ num: i, selected: selectedArr.indexOf(i) >= 0 })
  }
  return list
}

function buildDayOptions(selectedArr) {
  var list = []
  var i
  for (i = 1; i <= 7; i++) {
    list.push({ num: i, label: DAY_LABELS[i - 1], selected: selectedArr.indexOf(i) >= 0 })
  }
  return list
}

function buildSectionOptions(selectedArr) {
  var list = []
  var i
  for (i = 1; i <= SECTION_COUNT; i++) {
    list.push({ num: i, label: '' + i, selected: selectedArr.indexOf(i) >= 0 })
  }
  return list
}

function selectedNums(options) {
  var out = []
  var i
  for (i = 0; i < options.length; i++) {
    if (options[i].selected) out.push(options[i].num)
  }
  return out
}

function findIndexByValue(list, val) {
  var i
  for (i = 0; i < list.length; i++) {
    if (String(list[i].value) === String(val)) return i
  }
  return 0
}

function formatRangeCompact(nums, prefix, suffix) {
  if (!nums.length) return ''
  var sorted = nums.slice().sort(function (a, b) { return a - b })
  var parts = []
  var start = sorted[0]
  var prev = sorted[0]
  var i
  for (i = 1; i <= sorted.length; i++) {
    if (i < sorted.length && sorted[i] === prev + 1) {
      prev = sorted[i]
    } else {
      parts.push(start === prev ? ('' + start) : (start + '-' + prev))
      if (i < sorted.length) {
        start = sorted[i]
        prev = sorted[i]
      }
    }
  }
  return (prefix || '') + parts.join(',') + (suffix || '')
}

function formatDaysCompact(nums) {
  var sorted = nums.slice().sort(function (a, b) { return a - b })
  var labels = []
  var i
  for (i = 0; i < sorted.length; i++) {
    var idx = sorted[i] - 1
    if (DAY_LABELS[idx]) labels.push(DAY_LABELS[idx])
  }
  return '周' + labels.join('/')
}

Page({
  data: {
    needReauth: false,
    reauthMsg: '请先登录教务或同步 Cookie，即可实时查询空闲教室',
    termLabel: '',
    xnm: '',
    xqm: '',
    totalWeeks: 20,
    currentWeek: 1,
    todayDay: 1,
    weekOptions: [],
    dayOptions: [],
    sectionOptions: [],
    campuses: FALLBACK_META.campuses,
    campusIndex: 0,
    buildings: FALLBACK_META.buildings,
    buildingIndex: 0,
    categories: FALLBACK_META.categories,
    categoryIndex: 0,
    cdmc: '',
    qszws: '',
    hasLoadedMeta: false,
    filterExpanded: true,
    loading: false,
    loadingMore: false,
    queried: false,
    errorMsg: '',
    summaryText: '',
    rooms: [],
    totalCount: 0,
    currentPage: 1,
    totalPage: 0,
    hasMore: false,
  },

  onLoad: function () {
    theme.applyPageTheme(this, 'classroom')
    this._dataVer = sync.getDataVersion()
    this._initDefaults()
    var cachedMeta = sync.loadRoomMeta()
    if (cachedMeta) {
      this._applyMeta(cachedMeta, true)
    }
    var hasTicket = !!sync.loadSessionTicket()
    if (!hasTicket) {
      this.setData({
        needReauth: true,
        reauthMsg: '请先登录教务或同步 Cookie，即可实时查询空闲教室',
      })
      return
    }
    var metaIncomplete = !cachedMeta
      || !Array.isArray(cachedMeta.buildings) || cachedMeta.buildings.length <= 1
      || !Array.isArray(cachedMeta.categories) || cachedMeta.categories.length <= 1
    if (metaIncomplete) {
      this._loadMetaSilently()
    }
  },

  onShow: function () {
    theme.applyPageTheme(this, 'classroom')
    var curVer = sync.getDataVersion()
    var hasTicket = !!sync.loadSessionTicket()
    if (curVer !== this._dataVer || (this.data.needReauth && hasTicket)) {
      this._dataVer = curVer
      this._initDefaults()
      if (hasTicket) {
        this.setData({ needReauth: false, errorMsg: '' })
        if (!this.data.hasLoadedMeta) {
          this._loadMetaSilently()
        }
      } else {
        this.setData({
          needReauth: true,
          reauthMsg: '请先登录教务或同步 Cookie，即可实时查询空闲教室',
        })
      }
    }
  },

  _initDefaults: function () {
    var local = sync.loadLocalData()
    var termCfg = sync.loadTermConfig(local)
    var term = resolveTermParams({ schedule: sync.displaySchedule(local && local.schedule) })
    var totalWeeks = parseInt(termCfg.semesterTotalWeeks, 10) || 20
    var currentWeek = calcCurrentWeek(termCfg.semesterStartDate, totalWeeks)
    var todayDay = new Date().getDay() || 7
    var defSections = defaultSectionsForNow()
    this.setData({
      termLabel: term.termLabel,
      xnm: term.xnm,
      xqm: term.xqm,
      totalWeeks: totalWeeks,
      currentWeek: currentWeek,
      todayDay: todayDay,
      weekOptions: buildWeekOptions(totalWeeks, [currentWeek]),
      dayOptions: buildDayOptions([todayDay]),
      sectionOptions: buildSectionOptions(defSections),
    })
  },

  _applyMeta: function (meta, isInitial) {
    if (!meta || typeof meta !== 'object') return
    var campuses = (Array.isArray(meta.campuses) && meta.campuses.length > 0) ? meta.campuses : FALLBACK_META.campuses
    var buildings = (Array.isArray(meta.buildings) && meta.buildings.length > 1) ? meta.buildings : FALLBACK_META.buildings
    var categories = (Array.isArray(meta.categories) && meta.categories.length > 2) ? meta.categories : FALLBACK_CATEGORIES

    var defaultCampusVal = String(meta.defaultCampus || (campuses[0] ? campuses[0].value : '1'))
    this._defaultCampusVal = defaultCampusVal
    this._defaultBuildings = buildings.slice()

    var curCampusVal = (!isInitial && this.data.campuses[this.data.campusIndex]) ? this.data.campuses[this.data.campusIndex].value : defaultCampusVal
    var isDefaultCampus = String(curCampusVal) === defaultCampusVal
    var visibleBuildings = isDefaultCampus ? buildings : [{ value: '', label: '全部' }]
    var curBuildingVal = (!isInitial && isDefaultCampus && this.data.buildings[this.data.buildingIndex]) ? this.data.buildings[this.data.buildingIndex].value : (isDefaultCampus ? (meta.defaultBuilding || '') : '')
    var curCategoryVal = (!isInitial && this.data.categories[this.data.categoryIndex]) ? this.data.categories[this.data.categoryIndex].value : (meta.defaultCategory || '')

    this.setData({
      campuses: campuses,
      campusIndex: findIndexByValue(campuses, curCampusVal),
      buildings: visibleBuildings,
      buildingIndex: findIndexByValue(visibleBuildings, curBuildingVal),
      categories: categories,
      categoryIndex: findIndexByValue(categories, curCategoryVal),
      hasLoadedMeta: true,
    })
  },

  _loadMetaSilently: function () {
    var self = this
    sync.fetchRoomMetaViaCloud().then(function (res) {
      if (res && res.ok && res.data && res.data.meta) {
        self._applyMeta(res.data.meta, true)
      } else if (res && res.needReauth) {
        self.setData({
          needReauth: true,
          reauthMsg: res.msg || '教务会话已过期，请先重新登录或同步 Cookie',
        })
      }
    })
  },

  onToggleWeek: function (e) {
    var idx = parseInt(e.currentTarget.dataset.idx, 10)
    if (isNaN(idx)) return
    var list = this.data.weekOptions.slice()
    if (!list[idx]) return
    list[idx] = { num: list[idx].num, selected: !list[idx].selected }
    this.setData({ weekOptions: list })
  },

  onQuickThisWeek: function () {
    this.setData({
      weekOptions: buildWeekOptions(this.data.totalWeeks, [this.data.currentWeek]),
    })
  },

  onClearWeeks: function () {
    this.setData({
      weekOptions: buildWeekOptions(this.data.totalWeeks, []),
    })
  },

  onToggleDay: function (e) {
    var idx = parseInt(e.currentTarget.dataset.idx, 10)
    if (isNaN(idx)) return
    var list = this.data.dayOptions.slice()
    if (!list[idx]) return
    list[idx] = { num: list[idx].num, label: list[idx].label, selected: !list[idx].selected }
    this.setData({ dayOptions: list })
  },

  onQuickToday: function () {
    this.setData({
      dayOptions: buildDayOptions([this.data.todayDay]),
    })
  },

  onClearDays: function () {
    this.setData({
      dayOptions: buildDayOptions([]),
    })
  },

  onToggleSection: function (e) {
    var idx = parseInt(e.currentTarget.dataset.idx, 10)
    if (isNaN(idx)) return
    var list = this.data.sectionOptions.slice()
    if (!list[idx]) return
    list[idx] = { num: list[idx].num, label: list[idx].label, selected: !list[idx].selected }
    this.setData({ sectionOptions: list })
  },

  onQuickMorning: function () {
    this.setData({ sectionOptions: buildSectionOptions([1, 2, 3, 4]) })
  },

  onQuickAfternoon: function () {
    this.setData({ sectionOptions: buildSectionOptions([5, 6, 7, 8]) })
  },

  onQuickEvening: function () {
    this.setData({ sectionOptions: buildSectionOptions([9, 10]) })
  },

  onClearSections: function () {
    this.setData({ sectionOptions: buildSectionOptions([]) })
  },

  onCampusChange: function (e) {
    var idx = parseInt(e.detail.value, 10) || 0
    var picked = this.data.campuses[idx]
    var pickedVal = picked ? String(picked.value) : ''
    var defVal = this._defaultCampusVal != null ? String(this._defaultCampusVal) : '1'
    var isDefault = pickedVal === defVal
    var nextBuildings = (isDefault && this._defaultBuildings && this._defaultBuildings.length > 0)
      ? this._defaultBuildings.slice()
      : [{ value: '', label: '全部' }]
    this.setData({
      campusIndex: idx,
      buildings: nextBuildings,
      buildingIndex: 0,
    })
  },

  onBuildingChange: function (e) {
    var idx = parseInt(e.detail.value, 10) || 0
    this.setData({ buildingIndex: idx })
  },

  onCategoryChange: function (e) {
    var idx = parseInt(e.detail.value, 10) || 0
    this.setData({ categoryIndex: idx })
  },

  onCdmcInput: function (e) {
    this.setData({ cdmc: (e.detail && e.detail.value) || '' })
  },

  onQszwsInput: function (e) {
    var raw = String((e.detail && e.detail.value) || '').replace(/\D/g, '')
    this.setData({ qszws: raw })
  },

  onToggleFilter: function () {
    this.setData({ filterExpanded: !this.data.filterExpanded })
  },

  _buildQueryParams: function (page) {
    var weeks = selectedNums(this.data.weekOptions)
    var days = selectedNums(this.data.dayOptions)
    var sections = selectedNums(this.data.sectionOptions)
    var campus = this.data.campuses[this.data.campusIndex] || FALLBACK_META.campuses[0]
    var building = this.data.buildings[this.data.buildingIndex] || FALLBACK_META.buildings[0]
    var category = this.data.categories[this.data.categoryIndex] || FALLBACK_META.categories[0]
    var rawBuildingVal = building ? String(building.value || '') : ''
    var rawCategoryVal = category ? String(category.value || '') : ''
    var userCdmc = String(this.data.cdmc || '').trim()
    var lh = rawBuildingVal
    var cdlbId = rawCategoryVal
    var sendCdmc = userCdmc
    var kwBuilding = ''
    var clientFilterNoBuilding = false
    var clientFilterBuilding = ''
    var clientFilterCategory = ''
    var pageSize = 100
    if (rawBuildingVal.indexOf('kw:') === 0) {
      kwBuilding = rawBuildingVal.slice(3)
      lh = ''
      if (kwBuilding === '无楼号') {
        clientFilterNoBuilding = true
      } else if (!userCdmc) {
        sendCdmc = kwBuilding
      } else {
        clientFilterBuilding = kwBuilding
      }
    }
    if (rawCategoryVal.indexOf('catkw:') === 0) {
      clientFilterCategory = rawCategoryVal.slice(6)
      cdlbId = ''
      pageSize = 200
    }
    return {
      weeks: weeks,
      days: days,
      sections: sections,
      xqh_id: campus ? campus.value : '1',
      campusLabel: campus ? campus.label : '',
      lh: lh,
      kwBuilding: kwBuilding,
      buildingLabel: building ? building.label : '',
      clientFilterNoBuilding: clientFilterNoBuilding,
      clientFilterBuilding: clientFilterBuilding,
      clientFilterCategory: clientFilterCategory,
      cdlb_id: cdlbId,
      xnm: this.data.xnm,
      xqm: this.data.xqm,
      cdmc: sendCdmc,
      qszws: String(this.data.qszws || '').trim(),
      page: page || 1,
      pageSize: pageSize,
      needMeta: page === 1 && !this.data.hasLoadedMeta,
    }
  },

  _filterRoomsByClient: function (rooms, params) {
    var list = Array.isArray(rooms) ? rooms : []
    if (!params) return list
    if (params.clientFilterNoBuilding) {
      list = list.filter(function (r) { return !r || !r.building })
    } else if (params.clientFilterBuilding) {
      var target = params.clientFilterBuilding
      list = list.filter(function (r) {
        if (!r) return false
        return r.building === target || String(r.name || '').indexOf(target) >= 0
      })
    }
    if (params.clientFilterCategory) {
      var catTarget = params.clientFilterCategory
      list = list.filter(function (r) {
        if (!r) return false
        return r.category === catTarget || String(r.category || '').indexOf(catTarget) >= 0
      })
    }
    return list
  },

  onQueryTap: function () {
    if (this.data.loading) return
    var params = this._buildQueryParams(1)
    if (!params.weeks.length || !params.days.length || !params.sections.length) {
      wx.showToast({ title: '请至少选择周次、星期和节次', icon: 'none' })
      return
    }
    var summaryParts = [
      formatRangeCompact(params.weeks, '第', '周'),
      formatDaysCompact(params.days),
      formatRangeCompact(params.sections, '第', '节'),
    ]
    if (params.campusLabel) summaryParts.push(params.campusLabel)
    if ((params.lh || params.kwBuilding) && params.buildingLabel) summaryParts.push(params.buildingLabel)
    var summaryText = summaryParts.join(' · ')

    var self = this
    var request = this._queryId = (this._queryId || 0) + 1
    this._queryParams = null
    this.setData({ loading: true, loadingMore: false, queried: false, hasMore: false, rooms: [], errorMsg: '' })
    sync.queryEmptyRoomsViaCloud(params).then(function (res) {
      if (request !== self._queryId) return
      self.setData({ loading: false })
      if (!res || !res.ok) {
        if (res && res.needReauth) {
          self.setData({
            needReauth: true,
            reauthMsg: res.msg || '教务会话已过期，请先重新登录或同步 Cookie',
          })
          return
        }
        var err = (res && res.msg) || '查询空教室失败，请重试'
        self.setData({ errorMsg: err })
        wx.showToast({ title: err, icon: 'none' })
        return
      }
      var d = res.data || {}
      if (d.meta) self._applyMeta(d.meta, false)
      self._queryParams = params
      var rawRooms = Array.isArray(d.rooms) ? d.rooms : []
      var rooms = self._filterRoomsByClient(rawRooms, params)
      var curPage = d.currentPage || 1
      var totPage = d.totalPage || 0
      var useClientCount = !!(params.clientFilterNoBuilding || params.clientFilterBuilding || params.clientFilterCategory)
      self.setData({
        queried: true,
        filterExpanded: false,
        summaryText: summaryText,
        rooms: rooms,
        totalCount: useClientCount ? rooms.length : (d.totalCount != null ? d.totalCount : rooms.length),
        currentPage: curPage,
        totalPage: totPage,
        hasMore: curPage < totPage,
        errorMsg: '',
      })
    })
  },

  onLoadMoreTap: function () {
    if (this.data.loading || this.data.loadingMore || !this.data.hasMore) return
    var nextPage = this.data.currentPage + 1
    if (!this._queryParams) return
    var request = this._queryId
    var params = Object.assign({}, this._queryParams, { page: nextPage, needMeta: false })
    var self = this
    this.setData({ loadingMore: true })
    sync.queryEmptyRoomsViaCloud(params).then(function (res) {
      if (request !== self._queryId) return
      self.setData({ loadingMore: false })
      if (!res || !res.ok) {
        if (res && res.needReauth) {
          self.setData({
            needReauth: true,
            reauthMsg: res.msg || '教务会话已过期，请先重新登录或同步 Cookie',
          })
          return
        }
        wx.showToast({ title: (res && res.msg) || '加载更多失败', icon: 'none' })
        return
      }
      var d = res.data || {}
      var more = self._filterRoomsByClient(Array.isArray(d.rooms) ? d.rooms : [], params)
      var curPage = d.currentPage || nextPage
      var totPage = d.totalPage || self.data.totalPage
      var useClientCount = !!(params.clientFilterNoBuilding || params.clientFilterBuilding || params.clientFilterCategory)
      var patch = {
        currentPage: curPage,
        totalPage: totPage,
        hasMore: curPage < totPage,
      }
      more.forEach(function (room, index) { patch["rooms[" + (self.data.rooms.length + index) + "]"] = room })
      if (useClientCount) patch.totalCount = self.data.rooms.length + more.length
      self.setData(patch)
    })
  },

  onGoLogin: function () {
    wx.navigateTo({
      url: '/pages/login/login',
      fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
    })
  },

  onGoCookieImport: function () {
    wx.navigateTo({
      url: '/pages/cookieimport/cookieimport',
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
