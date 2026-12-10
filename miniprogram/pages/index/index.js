// pages/index/index.js —— WakeUp 风格周课表（日期表头+今天高亮+节次时间+彩色跨节课程卡+非本周灰显
// + 底部「实践课程/其它课程」教务尾注分栏 + 课程详情弹层 + 顶栏成绩/公选课/考试入口）
const app = getApp()
const snapshot = require('../../data/snapshot.js')
const sync = require('../../utils/sync.js')
const cas = require('../../utils/cas.js')
var build = require('../../utils/build.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')
var localStore = require('../../utils/local_store.js')
var scheduleUtil = require('../../utils/schedule_util.js')

const WEEKDAY_HEAD = ['一', '二', '三', '四', '五', '六', '日']
var MAX_SECTION = 10
const ROW_H = 100 // rpx，每节行高

// 课程卡高对比配色（按课程名哈希取色，同一门课恒定同色）
var PALETTE = [
  '#3B7DDD', '#1F9D7A', '#E06C4A', '#7E57C2', '#D9822B',
  '#2E8BC0', '#C85A82', '#4F8A4B', '#5C6BC0', '#00897B',
]

function pad2(n) { return n < 10 ? '0' + n : '' + n }

function fmtDate(d) {
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

function colorIndexOf(name, paletteLen) {
  // 课程名缺失时不能直接读 length/charCodeAt，否则抛 TypeError 导致整页加载崩溃；
  // 用空串兜底，保证配色函数对任意（含 undefined/null）课程名都安全。
  var s = String(name || '')
  var h = 0
  var len = paletteLen || PALETTE.length
  var i
  for (i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h % len
}

// 教务尾注风格：教师名前的课程类型标记（* 理论 / $ 实验 / & 实践）
function typeMark(type) {
  if (type === '实验') return '$'
  if (type === '理论') return '*'
  return '&'
}

/** 全角数字（０-９）→ 半角：JS 正则的 \d 只匹配 ASCII，且 parseInt('１６')=NaN，必须先归一化 */
function normalizeDigits(s) {
  return String(s == null ? '' : s).replace(/[０-９]/g, function (ch) {
    return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)
  })
}

/** weeksText 里的周数跨度："16-17周"=2，"7-9周"=3，"16周"=1（全角数字同样识别） */
function spanOfWeeks(weeksText) {
  const t = normalizeDigits(weeksText)
  const m = /([0-9０-９]+)\s*[-－~]\s*([0-9０-９]+)\s*周/.exec(t)
  if (m) {
    const a = parseInt(m[1], 10)
    const b = parseInt(m[2], 10)
    if (b >= a) return b - a + 1
  }
  return 1
}

/** weeksText 里的首个周次数字：取文本中出现的第一个数字，"16周"→16，"16-17周"→16，"第3周"→3（全角数字同样识别） */
function firstWeek(weeksText) {
  const t = normalizeDigits(weeksText)
  // 逗号分隔的多片段只取第一段（如 "2周,7-13周(单)" → 2）；第一段没有数字时退回全文首个数字
  const seg = t.split(/[,，]/)[0]
  const m = /[0-9]+/.exec(seg) || /[0-9]+/.exec(t)
  return m ? parseInt(m[0], 10) : 0
}

/**
 * 分组无固定课表环节（教务系统底部尾注样式，与用户样例一致）：
 * 单周环节（weeksText 无范围，如"16周""18周"）→「实践课程」栏，行格式：名称&教师(共1周)/第X周
 * 跨周环节（"16-17周""7-9周"等）→「其它课程」栏，行格式：名称[标记]教师(共N周)/周次范围/无
 * 样例：实践课程=食品专业认识实习&朱国萍(共1周)/第16周；食品工程原理课程设计&谭明堂(共1周)/第18周
 *       其它课程=劳动教育3$谭明堂(共3周)/7-9周/无；电工电子技术$林芳(共2周)/6-7周/无；社会调查…&刘鲸(共2周)/16-17周/无
 */
function splitUnscheduled(list) {
  const practice = []
  const others = []
  ;(list || []).forEach((u) => {
    const total = spanOfWeeks(u.weeksText)
    const mark = typeMark(u.type)
    const teacher = u.teacher || ''
    const weeks = u.weeksText || ''
    const isPractice = total === 1 && weeks.indexOf('-') < 0
    if (isPractice) {
      practice.push({
        name: u.name,
        teacher,
        totalWeeks: total,
        weekText: `第${firstWeek(u.weeksText)}周`,
        text: `${u.name}${mark}${teacher}(共${total}周)/第${firstWeek(u.weeksText)}周`,
      })
    } else {
      others.push({
        name: u.name,
        teacher,
        totalWeeks: total,
        weeksText: u.weeksText || '',
        text: `${u.name}${mark}${teacher}(共${total}周)/${u.weeksText || ''}/无`,
      })
    }
  })
  return { practice, others }
}

Page({
  data: {
    loading: true,
    error: '',
    loggedIn: false,
    sourceBadge: '', // 数据来源提示（离线快照时非空）
    today: '',     // YYYY-MM-DD，供表头今天高亮
    currentMonth: '', // 当前周周一所在月份（左上角角标）
    semester: '',
    termLabels: [],
    activeTermIndex: 0,
    student: null,
    termLabel: '第1学期', // 详情弹层周次行用
    activeWeek: 1,
    actualWeek: 1, // 按今天日期算出的真实当前周
    totalWeeks: 19,
    weekOptions: [],
    weekLabel: '第1周',
    rowH: ROW_H,
    gridH: MAX_SECTION * ROW_H,
    days: [],      // 表头 [{label,date,dateStr,isToday}]
    sections: [],  // 左侧节次列 [{no,t1,t2}]
    dayColumns: [[], [], [], [], [], [], []],
    freeColumns: [[], [], [], [], [], [], []],
    unschedPractice: [], // 实践课程（实习类）：{name,teacher,totalWeeks,weekText,text}
    unschedOthers: [],   // 其它课程（跨多周等）：{name,teacher,totalWeeks,weeksText,text}
    detail: null,  // 课程详情弹层内容
    detailShow: false,
    hasData: false,
    hasPartner: false,
    partnerNickname: '',
    compareMode: false,
    highlightFree: true,
    showV110Guide: false,
    weekAnim: 'light',
    gridAnimClass: '',
    hiddenCourseCount: 0,
    detailNoteEditing: false,
    detailNoteDraft: '',
    customModalShow: false,
    customModalMode: 'add',
    customFormId: '',
    customFormName: '',
    customFormDayIdx: 0,
    customFormSecStartIdx: 0,
    customFormSecEndIdx: 1,
    customFormWeeksText: '1-16周',
    customFormLocation: '',
    customFormTeacher: '',
    customFormNote: '',
    overrideModalShow: false,
    overrideSlotKey: '',
    overrideCourseName: '',
    overrideDayIdx: 0,
    overrideSecStartIdx: 0,
    overrideSecEndIdx: 1,
    overrideWeeksText: '',
    overrideLocation: '',
    weekdayOptions: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'],
    sectionOptions: ['第1节', '第2节', '第3节', '第4节', '第5节', '第6节', '第7节', '第8节', '第9节', '第10节'],
  },

  onLoad: function () {
    var t = theme.applyPageTheme(this, 'index')
    this._themePalette = (t && t.palette) ? t.palette : PALETTE
    this._renderedThemeId = (t && t.id === 'custom' && t.primary)
      ? ('custom:' + t.primary)
      : ((t && t.id) ? t.id : 'ocean-blue')
    var partner = localStore.getPartnerSchedule()
    var autoEnable = localStore.consumeCompareAutoEnable()
    var showGuide = !localStore.hasSeenV110Guide()
    this._partnerSchedule = partner
    this._lastPartnerSig = this._buildPartnerSig(partner)
    this.setData({
      loggedIn: cas.hasLogin(),
      hasPartner: !!partner,
      partnerNickname: partner ? (partner.nickname || 'Ta') : '',
      compareMode: !!(partner && autoEnable),
      showV110Guide: showGuide,
    })
    this.loadSchedule()
  },

  _buildPartnerSig: function (partner) {
    if (!partner) return ''
    var sem = partner.semester || {}
    var count = Array.isArray(partner.courses) ? partner.courses.length : 0
    return (partner.nickname || '') + '|' + (partner.importedAt || '') + '|' + count + '|' + (sem.startDate || '')
  },

  /**
   * 从登录页或比对页返回时自动重载：
   * 1. 先刷新主题、好友课表状态、比对自动开启标记与升级引导气泡；
   * 2. 再检查 dataVersion 决定是否重读 localData 或仅重绘网格。
   */
  onShow: function () {
    var t = theme.applyPageTheme(this, 'index')
    var nextPal = (t && t.palette) ? t.palette : PALETTE
    var nextId = (t && t.id === 'custom' && t.primary)
      ? ('custom:' + t.primary)
      : ((t && t.id) ? t.id : 'ocean-blue')
    var themeChanged = !!(this._renderedThemeId && this._renderedThemeId !== nextId)
    this._themePalette = nextPal
    this._renderedThemeId = nextId

    var partner = localStore.getPartnerSchedule()
    var hasPartner = !!partner
    var partnerNickname = partner ? (partner.nickname || 'Ta') : ''
    var nextSig = this._buildPartnerSig(partner)
    var partnerChanged = this._lastPartnerSig !== undefined && this._lastPartnerSig !== nextSig
    var autoEnable = localStore.consumeCompareAutoEnable()
    var nextCompareMode = hasPartner ? (autoEnable ? true : !!this.data.compareMode) : false
    var compareChanged = partnerChanged
      || (this.data.hasPartner !== hasPartner)
      || (this.data.compareMode !== nextCompareMode)
      || (this.data.partnerNickname !== partnerNickname)
    this._partnerSchedule = partner
    this._lastPartnerSig = nextSig

    var guideVisible = !this._v110GuideDismissed && !localStore.hasSeenV110Guide()
    var statePatch = {}
    if (this.data.hasPartner !== hasPartner) statePatch.hasPartner = hasPartner
    if (this.data.partnerNickname !== partnerNickname) statePatch.partnerNickname = partnerNickname
    if (this.data.compareMode !== nextCompareMode) statePatch.compareMode = nextCompareMode
    if (this.data.showV110Guide !== guideVisible) statePatch.showV110Guide = guideVisible
    if (this.data.weekAnim === 'off' && this.data.gridAnimClass) {
      statePatch.gridAnimClass = ''
    }
    if (Object.keys(statePatch).length > 0) {
      this.setData(statePatch)
    }

    if (this._dataVersion === undefined) {
      this._dataVersion = sync.getDataVersion()
      if (themeChanged || compareChanged) this.buildGrid()
      return
    }
    if (this._dataVersion !== sync.getDataVersion()) {
      this._dataVersion = sync.getDataVersion()
      this.loadSchedule()
    } else if (themeChanged || compareChanged || this.data.hasData || localStore.loadCustomCourses('').length > 0) {
      this.buildGrid()
    }
  },

  loadSchedule() {
    // 缓存优先：localData → 代理 /api/schedule（开发调试）→ 内置快照兜底
    this.setData({ loading: true, error: '', loggedIn: cas.hasLogin() })
    const that = this
    sync.loadDataFor(this, 'schedule', function (page, data, badge) {
      that.applyScheduleData(data, badge)
    }).catch(function () {
      that.applyScheduleData(null, '')
    })
  },

  /** 统一处理课表数据（来自缓存、云函数或空快照），badge 非空时页面顶部显示数据来源提示 */
  applyScheduleData(data, badge) {
    if (!data) {
      var emptyCfg = sync.loadTermConfig()
      var emptySem = build.SEMESTER || {}
      var emptyToday = fmtDate(new Date())
      var emptySections = []
      var en
      for (en = 1; en <= MAX_SECTION; en++) {
        var et = (build.SECTION_TIMES && build.SECTION_TIMES[en]) || null
        emptySections.push({ no: en, t1: (et && et[0]) || '', t2: (et && et[1]) || '' })
      }
      var emptyStart = emptyCfg.semesterStartDate || emptySem.startDate || ''
      var emptyWeeks = emptyCfg.semesterTotalWeeks || emptySem.totalWeeks || 19
      var emptyTerm = {
        key: (emptySem.yearText && emptySem.term) ? (emptySem.yearText + '-' + emptySem.term) : 'current',
        yearText: emptySem.yearText || '',
        term: emptySem.term || 1,
        name: emptySem.name || '',
        startDate: emptyStart,
        totalWeeks: emptyWeeks,
        courses: [],
        unscheduled: [],
      }
      this.raw = {}
      this._terms = [emptyTerm]
      this._activeCourses = []
      this._activeStartDate = emptyStart
      this.setData({
        hasData: false,
        loading: false,
        error: '',
        today: emptyToday,
        student: null,
        sections: emptySections,
        termLabels: [emptyTerm.name || ''],
        sourceBadge: '暂未同步数据',
      })
      this.applyActiveTerm(0)
      return
    }
    const d = data
    this.raw = d
    const termCfg = sync.loadTermConfig()
    const today = fmtDate(new Date())
    const sections = []
    for (var n = 1; n <= MAX_SECTION; n++) {
      var t = (d.sectionTimes && d.sectionTimes[n]) || null
      sections.push({ no: n, t1: (t && t[0]) || '', t2: (t && t[1]) || '' })
    }
    var curSem = d.semester || {}
    var curStart = curSem.startDate || termCfg.semesterStartDate || ''
    var curWeeks = curSem.totalWeeks || termCfg.semesterTotalWeeks || 19
    var curKey = (curSem.yearText && curSem.term) ? (curSem.yearText + '-' + curSem.term) : ''
    var terms = (Array.isArray(d.terms) && d.terms.length > 0) ? d.terms : [{
      key: curKey || 'current',
      yearText: curSem.yearText || '',
      term: curSem.term || 1,
      name: curSem.name || '',
      startDate: curStart,
      totalWeeks: curWeeks,
      courses: Array.isArray(d.courses) ? d.courses : [],
      unscheduled: Array.isArray(d.unscheduled) ? d.unscheduled : [],
    }]
    var defIdx = 0
    if (curKey) {
      for (var ti = 0; ti < terms.length; ti++) {
        if (terms[ti] && terms[ti].key === curKey) {
          defIdx = ti
          break
        }
      }
    }
    var termLabels = []
    for (var li = 0; li < terms.length; li++) {
      termLabels.push((terms[li] && terms[li].name) || '')
    }
    this._terms = terms
    this.setData({
      hasData: true,
      loading: false,
      error: '',
      today: today,
      student: d.student || null,
      sections: sections,
      termLabels: termLabels,
      sourceBadge: badge || '',
    })
    this.applyActiveTerm(defIdx)
  },

  applyActiveTerm(idx) {
    var terms = this._terms || []
    var term = terms[idx] || terms[0]
    if (!term) return
    var termCfg = sync.loadTermConfig()
    var totalWeeks = term.totalWeeks || termCfg.semesterTotalWeeks || 19
    var startDate = term.startDate || ''
    var weekOptions = []
    for (var i = 1; i <= totalWeeks; i++) weekOptions.push('第' + i + '周')
    var today = this.data.today || fmtDate(new Date())
    var actualWeek = startDate ? this.weekOfDate(today, startDate, totalWeeks) : 0
    var activeWeek = startDate ? actualWeek : 1
    var grouped = splitUnscheduled(term.unscheduled)
    this._activeStartDate = startDate
    this._activeCourses = Array.isArray(term.courses) ? term.courses : []
    var payload = {
      activeTermIndex: idx,
      semester: term.name || '',
      termLabel: '第' + (term.term || 1) + '学期',
      totalWeeks: totalWeeks,
      weekOptions: weekOptions,
      actualWeek: actualWeek,
      activeWeek: activeWeek,
      unschedPractice: grouped.practice,
      unschedOthers: grouped.others,
    }
    Object.keys(payload).forEach(function (k) {
      if (payload[k] === undefined) delete payload[k]
    })
    this.setData(payload)
    this.buildGrid(startDate, this._activeCourses)
  },

  onTermPick(e) {
    var idx = parseInt(e && e.detail && e.detail.value, 10)
    if (isNaN(idx) || idx < 0 || idx >= (this._terms || []).length) return
    this.applyActiveTerm(idx)
  },

  /** 今天属于第几周（以学期第一天为第1周周一） */
  weekOfDate: function (dateStr, startDate, totalWeeks) {
    if (!startDate) return 1
    var targetStr = (dateStr && typeof dateStr.getFullYear === 'function')
      ? scheduleUtil.formatLocalDate(dateStr)
      : String(dateStr || '')
    if (!targetStr) targetStr = scheduleUtil.formatLocalDate(new Date())
    var w = scheduleUtil.getRawWeekOfDate(targetStr, startDate)
    var total = totalWeeks || 19
    if (w < 1) return 1
    if (w > total) return total
    return w
  },

  buildGrid: function (startDateArg, coursesArg, animDir, weekOverride) {
    var data = this.raw || {}
    var week = weekOverride || this.data.activeWeek || 1
    // 历史学期无 startDate 时传空串，仍正常渲染周一~周日表头与课程卡（不提前 return）
    var start = (startDateArg !== undefined)
      ? startDateArg
      : ((this._activeStartDate !== undefined) ? this._activeStartDate : ((data.semester && data.semester.startDate) || sync.loadTermConfig().semesterStartDate || ''))
    var courseList = Array.isArray(coursesArg)
      ? coursesArg
      : (Array.isArray(this._activeCourses) ? this._activeCourses : (Array.isArray(data.courses) ? data.courses : []))
    var curTermKey = this._getCurrentTermKey()
    var customCourses = localStore.loadCustomCourses(curTermKey)
    var overrides = localStore.loadCourseOverrides()
    var notesMap = localStore.loadAllCourseNotes()
    var mergedUser = scheduleUtil.mergeCoursesWithUserEdits(courseList, customCourses, overrides, curTermKey)
    courseList = mergedUser.courses
    var hiddenCourseCount = mergedUser.hiddenCount || 0

    var partner = (this._partnerSchedule !== undefined) ? this._partnerSchedule : localStore.getPartnerSchedule()
    var isCompare = !!(this.data.compareMode && partner)
    var partnerSem = (partner && partner.semester) ? partner.semester : {}
    var partnerStart = partnerSem.startDate || ''
    var effectiveStart = start || (isCompare ? partnerStart : '')

    // 表头：周一~周日 + 日期（无 startDate 时仅显示星期，不高亮今天）
    var days = []
    var currentMonth = ''
    var d
    for (d = 1; d <= 7; d++) {
      if (effectiveStart && scheduleUtil.parseLocalDate(effectiveStart)) {
        var dateStr = scheduleUtil.addDays(effectiveStart, (week - 1) * 7 + (d - 1))
        var dt = scheduleUtil.parseLocalDate(dateStr)
        if (d === 1 && dt) currentMonth = String(dt.getMonth() + 1)
        var mm = dt ? pad2(dt.getMonth() + 1) : ''
        var dd = dt ? pad2(dt.getDate()) : ''
        days.push({
          label: WEEKDAY_HEAD[d - 1],
          date: (mm && dd) ? (mm + '/' + dd) : '',
          dateStr: dateStr,
          isToday: dateStr === this.data.today,
        })
      } else {
        days.push({
          label: WEEKDAY_HEAD[d - 1],
          date: '',
          dateStr: '',
          isToday: false,
        })
      }
    }

    // 课程卡（绝对定位，跨节次悬浮；携带详情弹层所需字段）
    var pal = (this._themePalette && this._themePalette.length) ? this._themePalette : PALETTE
    var meCols = [[], [], [], [], [], [], []]
    var seen = {}
    var i
    for (i = 0; i < courseList.length; i++) {
      var c = courseList[i]
      if (!c) continue
      var dayIdx = (c.day || 1) - 1
      if (dayIdx < 0 || dayIdx > 6) continue
      var hasWeeks = Array.isArray(c.weeks) && c.weeks.length > 0
      var active = hasWeeks ? c.weeks.indexOf(week) >= 0 : false
      if (isCompare && !active) continue
      var s = c.sectionStart || 1
      var e = c.sectionEnd || s
      if (s > MAX_SECTION) continue
      var visEnd = e > MAX_SECTION ? MAX_SECTION : e
      var key = c.name + '|' + dayIdx + '|' + s + '|' + e + '|' + c.weeksText + '|' + c.location
      if (seen[key]) continue
      seen[key] = true
      var noteObj = notesMap[String(c.name || '').replace(/^\s+|\s+$/g, '')]
      var noteText = (noteObj && noteObj.note) ? noteObj.note : (c.note || '')
      meCols[dayIdx].push({
        key: 'me|' + key + '|' + (c.customId || ''),
        owner: 'me',
        ownerLabel: '我',
        half: '',
        name: c.name,
        location: c.location || '',
        teacher: c.teacher || '',
        teacherTitle: c.teacherTitle || '',
        credit: c.credit,
        category: c.category || '',
        type: c.type || '',
        weeksText: c.weeksText || '',
        sectionStart: s,
        sectionEnd: e,
        visEnd: visEnd,
        dayIdx: dayIdx,
        dayLabel: WEEKDAY_HEAD[dayIdx],
        active: active,
        color: pal[colorIndexOf(c.name, pal.length)],
        top: (s - 1) * ROW_H,
        height: (visEnd - s + 1) * ROW_H - 4,
        hasNote: !!noteText,
        noteText: noteText,
        isCustom: !!c.isCustom,
        customId: c.customId || '',
        isOverridden: !!c.isOverridden,
        origSlotKey: c.origSlotKey || '',
      })
    }

    var cols = [[], [], [], [], [], [], []]
    var freeColumns = [[], [], [], [], [], [], []]

    if (isCompare) {
      var pTotalWeeks = partnerSem.totalWeeks || 19
      var pCourses = Array.isArray(partner.courses) ? partner.courses : []
      var partnerCols = [[], [], [], [], [], [], []]
      var seenPartner = {}
      var pWeekForDay = []
      for (d = 0; d < 7; d++) {
        var pw = week
        if (partnerStart && partnerStart !== start && days[d] && days[d].dateStr) {
          pw = scheduleUtil.getRawWeekOfDate(days[d].dateStr, partnerStart)
        }
        pWeekForDay.push((pw >= 1 && pw <= pTotalWeeks) ? pw : 0)
      }

      for (i = 0; i < pCourses.length; i++) {
        var pc = pCourses[i]
        if (!pc) continue
        var pDayIdx = (pc.day || 1) - 1
        if (pDayIdx < 0 || pDayIdx > 6) continue
        var targetPWeek = pWeekForDay[pDayIdx]
        if (targetPWeek < 1) continue
        if (!Array.isArray(pc.weeks) || pc.weeks.indexOf(targetPWeek) < 0) continue
        var ps = pc.sectionStart || 1
        var pe = pc.sectionEnd || ps
        if (ps > MAX_SECTION) continue
        var pVisEnd = pe > MAX_SECTION ? MAX_SECTION : pe
        var pKey = (pc.name || '') + '|' + pDayIdx + '|' + ps + '|' + pe + '|' + (pc.weeksText || '') + '|' + (pc.location || '')
        if (seenPartner[pKey]) continue
        seenPartner[pKey] = true
        partnerCols[pDayIdx].push({
          key: 'partner|' + pKey,
          owner: 'partner',
          ownerLabel: 'Ta',
          ownerName: partner.nickname || 'Ta',
          half: '',
          name: pc.name || '',
          location: pc.location || '',
          teacher: pc.teacher || '',
          teacherTitle: '',
          credit: pc.credit,
          category: pc.category || '',
          type: pc.type || '',
          weeksText: pc.weeksText || '',
          sectionStart: ps,
          sectionEnd: pe,
          visEnd: pVisEnd,
          dayIdx: pDayIdx,
          dayLabel: WEEKDAY_HEAD[pDayIdx],
          active: true,
          color: scheduleUtil.PARTNER_ACCENT || '#0D9488',
          top: (ps - 1) * ROW_H,
          height: (pVisEnd - ps + 1) * ROW_H - 4,
        })
      }

      var mi, pi
      for (d = 0; d < 7; d++) {
        var mList = meCols[d]
        var pList = partnerCols[d]
        for (mi = 0; mi < mList.length; mi++) {
          var mc = mList[mi]
          for (pi = 0; pi < pList.length; pi++) {
            var pItem = pList[pi]
            if (mc.sectionStart <= pItem.visEnd && pItem.sectionStart <= mc.visEnd) {
              mc.half = 'left'
              pItem.half = 'right'
            }
          }
        }
        cols[d] = mList.concat(pList)
        cols[d].sort(function (a, b) {
          if (a.top !== b.top) return a.top - b.top
          return a.owner === b.owner ? 0 : (a.owner === 'me' ? -1 : 1)
        })
      }

      if (this.data.highlightFree) {
        var terms = this._terms || []
        var activeTerm = terms[this.data.activeTermIndex || 0] || {}
        var myScheduleTerm = this.data.hasData ? {
          startDate: start,
          totalWeeks: activeTerm.totalWeeks || this.data.totalWeeks || 19,
          sectionTimes: (data && data.sectionTimes) || build.SECTION_TIMES,
          courses: courseList,
        } : null
        freeColumns = scheduleUtil.computeWeekSharedFreeSlots({
          weekDays: days,
          mySchedule: myScheduleTerm,
          partnerSchedule: partner,
          rowH: ROW_H,
          myWeek: (!myScheduleTerm || !start) ? week : undefined,
          partnerWeek: partnerStart ? undefined : week,
        })
      }
    } else {
      for (d = 0; d < 7; d++) {
        cols[d] = meCols[d]
        // 灰卡(非本周)在下层，本周卡在上层；同层按节次排
        cols[d].sort(function (a, b) {
          return a.active === b.active ? (a.top - b.top) : (a.active ? 1 : -1)
        })
      }
    }

    var patch = {
      days: days,
      dayColumns: cols,
      freeColumns: freeColumns,
      weekLabel: '第' + week + '周',
      currentMonth: currentMonth,
      hiddenCourseCount: hiddenCourseCount,
      gridAnimClass: animDir ? this._nextAnimClass(animDir) : '',
    }
    if (weekOverride !== undefined) {
      patch.activeWeek = week
    }
    this.setData(patch)
  },

  _nextAnimClass(dir) {
    var mode = this.data.weekAnim || 'light'
    if (!dir || mode === 'off') return ''
    var level = mode === 'vivid' ? 'vivid' : 'light'
    this._animTick = (this._animTick || 0) + 1
    var suffix = (this._animTick % 2 === 0) ? 'a' : 'b'
    if (dir === 'next') return 'anim-' + level + '-next-' + suffix
    if (dir === 'prev') return 'anim-' + level + '-prev-' + suffix
    if (dir === 'edge-next') return 'anim-' + level + '-edge-next-' + suffix
    if (dir === 'edge-prev') return 'anim-' + level + '-edge-prev-' + suffix
    return ''
  },

  switchWeek(targetWeek, withAnim) {
    var total = this.data.totalWeeks || 19
    var prev = this.data.activeWeek || 1
    var next = Math.max(1, Math.min(total, targetWeek))
    if (next === prev) return false
    var dir = withAnim ? (next > prev ? 'next' : 'prev') : ''
    this.buildGrid(undefined, undefined, dir, next)
    return true
  },

  onWeekPick(e) {
    var w = (parseInt(e.detail.value, 10) || 0) + 1
    this.switchWeek(w, true)
  },

  onWeekMinus() {
    this.switchWeek((this.data.activeWeek || 1) - 1, true)
  },

  onWeekPlus() {
    this.switchWeek((this.data.activeWeek || 1) + 1, true)
  },

  onBackToday() {
    if (this.data.actualWeek > 0) {
      this.switchWeek(this.data.actualWeek, true)
    }
  },

  // ── 课表网格左右滑动切周 ──
  onTimetableTouchStart(e) {
    var t = e && e.changedTouches && e.changedTouches[0]
    if (!t) return
    this._touchStartX = t.clientX
    this._touchStartY = t.clientY
  },

  onTimetableTouchCancel() {
    this._touchStartX = undefined
    this._touchStartY = undefined
  },

  onTimetableTouchEnd(e) {
    var t = e && e.changedTouches && e.changedTouches[0]
    if (!t || this._touchStartX === undefined) return
    var dx = t.clientX - this._touchStartX
    var dy = t.clientY - this._touchStartY
    this._touchStartX = undefined
    this._touchStartY = undefined
    if (Math.abs(dx) < 50 || Math.abs(dx) <= Math.abs(dy) * 1.5) return
    if (dx < 0) {
      if (this.data.activeWeek >= this.data.totalWeeks) {
        var edgeNextCls = this._nextAnimClass('edge-next')
        if (edgeNextCls) this.setData({ gridAnimClass: edgeNextCls })
        wx.showToast({ title: '已是最后一周', icon: 'none' })
        return
      }
      this.onWeekPlus()
    } else {
      if (this.data.activeWeek <= 1) {
        var edgePrevCls = this._nextAnimClass('edge-prev')
        if (edgePrevCls) this.setData({ gridAnimClass: edgePrevCls })
        wx.showToast({ title: '已是第1周', icon: 'none' })
        return
      }
      this.onWeekMinus()
    }
  },

  // ── 课程详情弹层 ──
  onCourseTap(e) {
    const card = e.currentTarget.dataset.card
    if (!card) return
    this.setData({
      detail: card,
      detailShow: true,
      detailNoteEditing: false,
      detailNoteDraft: card.noteText || '',
    })
  },

  onDetailClose() {
    this.setData({ detailShow: false, detailNoteEditing: false })
  },

  onStartDetailNoteEdit: function () {
    var d = this.data.detail
    this.setData({
      detailNoteEditing: true,
      detailNoteDraft: (d && d.noteText) ? d.noteText : '',
    })
  },

  onDetailNoteInput: function (e) {
    this.setData({ detailNoteDraft: (e && e.detail && e.detail.value) || '' })
  },

  onSaveDetailNote: function () {
    var d = this.data.detail
    if (!d || d.owner !== 'me') return
    var res = localStore.saveCourseNote(d.name, this.data.detailNoteDraft)
    if (!res || !res.ok) {
      wx.showToast({ title: (res && res.msg) || '保存失败', icon: 'none' })
      return
    }
    this.setData({
      detailNoteEditing: false,
      'detail.hasNote': !!res.note,
      'detail.noteText': res.note || '',
    })
    this.buildGrid()
    wx.showToast({ title: res.note ? '便签已保存' : '便签已清空', icon: 'success' })
  },

  // ── 自定义课程（手动添加 / 编辑 / 删除） ──
  onOpenAddCustomCourse: function () {
    this.setData({
      customModalShow: true,
      customModalMode: 'add',
      customFormId: '',
      customFormName: '',
      customFormDayIdx: 0,
      customFormSecStartIdx: 0,
      customFormSecEndIdx: 1,
      customFormWeeksText: '1-16周',
      customFormLocation: '',
      customFormTeacher: '',
      customFormNote: '',
    })
  },

  onOpenEditCustomCourse: function () {
    var d = this.data.detail
    if (!d || !d.isCustom || !d.customId) return
    this.setData({
      detailShow: false,
      customModalShow: true,
      customModalMode: 'edit',
      customFormId: d.customId,
      customFormName: d.name || '',
      customFormDayIdx: Math.max(0, Math.min(6, d.dayIdx || 0)),
      customFormSecStartIdx: Math.max(0, Math.min(9, (d.sectionStart || 1) - 1)),
      customFormSecEndIdx: Math.max(0, Math.min(9, (d.sectionEnd || 1) - 1)),
      customFormWeeksText: d.weeksText || '1-16周',
      customFormLocation: d.location || '',
      customFormTeacher: d.teacher || '',
      customFormNote: d.noteText || '',
    })
  },

  onCloseCustomModal: function () {
    this.setData({ customModalShow: false })
  },

  onCustomNameInput: function (e) { this.setData({ customFormName: (e && e.detail && e.detail.value) || '' }) },
  onCustomDayPick: function (e) { this.setData({ customFormDayIdx: parseInt(e && e.detail && e.detail.value, 10) || 0 }) },
  onCustomSecStartPick: function (e) {
    var s = parseInt(e && e.detail && e.detail.value, 10) || 0
    var en = this.data.customFormSecEndIdx < s ? s : this.data.customFormSecEndIdx
    this.setData({ customFormSecStartIdx: s, customFormSecEndIdx: en })
  },
  onCustomSecEndPick: function (e) { this.setData({ customFormSecEndIdx: parseInt(e && e.detail && e.detail.value, 10) || 0 }) },
  onCustomWeeksInput: function (e) { this.setData({ customFormWeeksText: (e && e.detail && e.detail.value) || '' }) },
  onCustomLocationInput: function (e) { this.setData({ customFormLocation: (e && e.detail && e.detail.value) || '' }) },
  onCustomTeacherInput: function (e) { this.setData({ customFormTeacher: (e && e.detail && e.detail.value) || '' }) },
  onCustomNoteInput: function (e) { this.setData({ customFormNote: (e && e.detail && e.detail.value) || '' }) },

  onSaveCustomCourse: function () {
    var res = localStore.saveCustomCourse({
      id: this.data.customFormId,
      termKey: this._getCurrentTermKey(),
      name: this.data.customFormName,
      day: (this.data.customFormDayIdx || 0) + 1,
      sectionStart: (this.data.customFormSecStartIdx || 0) + 1,
      sectionEnd: (this.data.customFormSecEndIdx || 0) + 1,
      weeksText: this.data.customFormWeeksText,
      location: this.data.customFormLocation,
      teacher: this.data.customFormTeacher,
      note: this.data.customFormNote,
    })
    if (!res || !res.ok) {
      wx.showToast({ title: (res && res.msg) || '请检查输入', icon: 'none' })
      return
    }
    if (this.data.customFormNote) {
      localStore.saveCourseNote(res.course.name, this.data.customFormNote)
    }
    var isEdit = !!this.data.customFormId
    this.setData({ customModalShow: false })
    this.buildGrid()
    wx.showToast({ title: isEdit ? '课程已更新' : '课程已添加', icon: 'success' })
  },

  onDeleteCustomCourse: function () {
    var d = this.data.detail
    if (!d || !d.isCustom || !d.customId) return
    var that = this
    wx.showModal({
      title: '删除自定义课程',
      content: '确认删除「' + d.name + '」吗？',
      confirmText: '删除',
      cancelText: '取消',
      confirmColor: '#e04f4f',
      success: function (res) {
        if (!res || !res.confirm) return
        localStore.deleteCustomCourse(d.customId)
        that.setData({ detailShow: false })
        that.buildGrid()
        wx.showToast({ title: '已删除', icon: 'success' })
      },
      fail: function () {
        wx.showToast({ title: '操作失败，请重试', icon: 'none' })
      },
    })
  },

  // ── 教务调课 / 隐藏覆写 ──
  onOpenOverrideModal: function () {
    var d = this.data.detail
    if (!d || d.owner !== 'me' || d.isCustom || !d.origSlotKey) return
    this.setData({
      detailShow: false,
      overrideModalShow: true,
      overrideSlotKey: d.origSlotKey,
      overrideCourseName: d.name || '',
      overrideDayIdx: Math.max(0, Math.min(6, d.dayIdx || 0)),
      overrideSecStartIdx: Math.max(0, Math.min(9, (d.sectionStart || 1) - 1)),
      overrideSecEndIdx: Math.max(0, Math.min(9, (d.sectionEnd || 1) - 1)),
      overrideWeeksText: d.weeksText || '',
      overrideLocation: d.location || '',
    })
  },

  onCloseOverrideModal: function () { this.setData({ overrideModalShow: false }) },
  onOverrideDayPick: function (e) { this.setData({ overrideDayIdx: parseInt(e && e.detail && e.detail.value, 10) || 0 }) },
  onOverrideSecStartPick: function (e) {
    var s = parseInt(e && e.detail && e.detail.value, 10) || 0
    var en = this.data.overrideSecEndIdx < s ? s : this.data.overrideSecEndIdx
    this.setData({ overrideSecStartIdx: s, overrideSecEndIdx: en })
  },
  onOverrideSecEndPick: function (e) { this.setData({ overrideSecEndIdx: parseInt(e && e.detail && e.detail.value, 10) || 0 }) },
  onOverrideWeeksInput: function (e) { this.setData({ overrideWeeksText: (e && e.detail && e.detail.value) || '' }) },
  onOverrideLocationInput: function (e) { this.setData({ overrideLocation: (e && e.detail && e.detail.value) || '' }) },

  onSaveOverride: function () {
    var res = localStore.saveCourseOverride(this.data.overrideSlotKey, {
      hidden: false,
      day: (this.data.overrideDayIdx || 0) + 1,
      sectionStart: (this.data.overrideSecStartIdx || 0) + 1,
      sectionEnd: (this.data.overrideSecEndIdx || 0) + 1,
      weeksText: this.data.overrideWeeksText,
      location: this.data.overrideLocation,
    })
    if (!res || !res.ok) {
      wx.showToast({ title: (res && res.msg) || '请检查输入', icon: 'none' })
      return
    }
    this.setData({ overrideModalShow: false })
    this.buildGrid()
    wx.showToast({ title: '调课已保存', icon: 'success' })
  },

  onHideCourseFromOverride: function () {
    var key = this.data.overrideSlotKey
    var name = this.data.overrideCourseName
    if (!key) return
    var that = this
    wx.showModal({
      title: '隐藏此课程',
      content: '隐藏「' + name + '」后将不在课表显示，可随时在页面底部恢复。',
      confirmText: '隐藏',
      cancelText: '取消',
      success: function (res) {
        if (!res || !res.confirm) return
        localStore.saveCourseOverride(key, { hidden: true })
        that.setData({ overrideModalShow: false })
        that.buildGrid()
        wx.showToast({ title: '已隐藏课程', icon: 'success' })
      },
      fail: function () {
        wx.showToast({ title: '操作失败，请重试', icon: 'none' })
      },
    })
  },

  onResetCourseOverride: function () {
    var d = this.data.detail
    var key = (d && d.origSlotKey) || this.data.overrideSlotKey
    if (!key) return
    localStore.removeCourseOverride(key)
    this.setData({ detailShow: false, overrideModalShow: false })
    this.buildGrid()
    wx.showToast({ title: '已恢复原课', icon: 'success' })
  },

  onRestoreHiddenCourses: function () {
    var that = this
    wx.showModal({
      title: '恢复隐藏课程',
      content: '确认恢复全部已隐藏的教务课程吗？',
      confirmText: '恢复',
      cancelText: '取消',
      success: function (res) {
        if (!res || !res.confirm) return
        var ovs = localStore.loadCourseOverrides()
        var ks = Object.keys(ovs)
        var i
        for (i = 0; i < ks.length; i++) {
          if (ovs[ks[i]] && ovs[ks[i]].hidden) {
            localStore.removeCourseOverride(ks[i])
          }
        }
        that.buildGrid()
        wx.showToast({ title: '已恢复全部', icon: 'success' })
      },
      fail: function () {
        wx.showToast({ title: '操作失败，请重试', icon: 'none' })
      },
    })
  },

  // 遮罩内白卡片拦截冒泡
  noop() {},

  // ── 顶栏独立入口（数据各自同步，不与课表合并）──
  onGoGrades() {
    wx.navigateTo({
      url: '/pages/grades/grades',
      fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
    })
  },

  onGoGxk() {
    wx.navigateTo({
      url: '/pages/gxk/gxk',
      fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
    })
  },

  onGoExams() {
    wx.navigateTo({
      url: '/pages/exams/exams',
      fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
    })
  },

  onGoClassroom: function () {
    wx.navigateTo({
      url: '/pages/classroom/classroom',
      fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
    })
  },

  onSemesterTap: function () {
    var that = this
    wx.showModal({
      title: '切换学期课表',
      content: '当前缓存仅含本学期课表。是否立即同步历年全部学期课表？',
      confirmText: '立即同步',
      cancelText: '暂不',
      success: function (res) {
        if (res && res.confirm) {
          sync.runSyncFlow(that, '历年课表', function () {
            that.loadSchedule()
          }, { scope: 'full' }).catch(function () {})
        }
      },
      fail: function () {
        wx.showToast({ title: '请点右上角同步后重试', icon: 'none' })
      },
    })
  },

  // ── 双人课表比对与升级引导 ──
  _getCurrentTermKey: function () {
    var terms = this._terms || []
    var idx = this.data.activeTermIndex || 0
    var term = terms[idx] || terms[0]
    if (term && term.key) return term.key
    if (term && term.yearText && term.term) return term.yearText + '-' + term.term
    return ''
  },

  onGoCompare: function () {
    var key = this._getCurrentTermKey()
    var url = key ? ('/pages/compare/compare?termKey=' + encodeURIComponent(key)) : '/pages/compare/compare'
    wx.navigateTo({
      url: url,
      fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
    })
  },

  onToggleCompare: function () {
    var that = this
    var partner = localStore.getPartnerSchedule()
    if (!partner) {
      wx.showModal({
        title: '双人课表比对',
        content: '暂未导入好友课表，前往比对页扫码或粘贴转递码即可离线查看共同空闲时段。',
        confirmText: '去导入',
        cancelText: '取消',
        success: function (res) {
          if (res && res.confirm) {
            that.onGoCompare()
          }
        },
        fail: function () {
          that.onGoCompare()
        },
      })
      return
    }
    this._partnerSchedule = partner
    this._lastPartnerSig = this._buildPartnerSig(partner)
    var nextMode = !this.data.compareMode
    this.setData({
      hasPartner: true,
      partnerNickname: partner.nickname || 'Ta',
      compareMode: nextMode,
    })
    this.buildGrid()
  },

  onToggleHighlightFree: function () {
    this.setData({ highlightFree: !this.data.highlightFree })
    this.buildGrid()
  },

  onExitCompare: function () {
    this.setData({ compareMode: false })
    this.buildGrid()
  },

  onDismissV110Guide: function () {
    this._v110GuideDismissed = true
    localStore.markV110GuideShown()
    if (this.data.showV110Guide) {
      this.setData({ showV110Guide: false })
    }
  },

  // ── 同步课表：小程序内登录教务直抓（未登录引导去登录页）──
  onSyncSchedule: function () {
    var that = this
    // runSyncFlow 在用户取消/失败时 reject，这里兜底吞掉避免未处理的 Promise 拒绝
    sync.runSyncFlow(this, '课表', function () { that.loadSchedule() }).catch(function () {})
  },

  // ── 设置页入口（tabBar 页面必须使用 switchTab）──
  onOpenSettings: function () {
    wx.switchTab({
      url: '/pages/settings/settings',
      fail: function () { wx.showToast({ title: '请点底部设置页签', icon: 'none' }) },
    })
  },

  // ── 未登录空态：拉起登录入口（用户反馈选「先逛逛/暂不」后无重登入口） ──
  onGoLogin() {
    wx.navigateTo({
      url: '/pages/login/login',
      fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
    })
  },

  // ── Cookie 导入同步：电脑浏览器复制 Cookie，云函数跳过 CAS 直接抓取 ──
  onCookieSync() {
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
