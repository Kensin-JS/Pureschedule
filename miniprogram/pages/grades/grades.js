// pages/grades/grades.js —— 成绩查询（学年学期 picker + 前端过滤 + 小计 + 详情弹层）
const app = getApp()
const snapshot = require('../../data/snapshot.js')
const build = require('../../utils/build.js')
const sync = require('../../utils/sync.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')

/* ── 纯函数区（module.exports 导出，供 Node 冒烟测试复用） ── */

/** "62"/62 → 62；"缺考"/"良好"/""/null → NaN */
function toNum(v) {
  if (v === null || v === undefined) return NaN
  const s = String(v).trim()
  return /^-?\d+(\.\d+)?$/.test(s) ? parseFloat(s) : NaN
}

/** 分数着色：<60 红 #e8684a，>=90 绿 #269a64，其余（含非数字）返回 '' 走默认色 */
function scoreColor(score) {
  const n = toNum(score)
  if (isNaN(n)) return ''
  if (n < 60) return '#e8684a'
  if (n >= 90) return '#269a64'
  return ''
}

/** 前端过滤：yearText === year（year 空=不过滤学年）且 String(term) === term（term 空=全部学期） */
function filterCourses(courses, year, term) {
  return (courses || []).filter(function (c) {
    if (year && c.yearText !== year) return false
    if (term && String(c.term) !== String(term)) return false
    return true
  })
}

/** 保留 2 位小数（返回字符串，用于展示） */
function fmt2(n) {
  return (Math.round(n * 100) / 100).toFixed(2)
}

/** 广海 5.0 制百分制换算绩点：<60 -> 0，60..100 -> (score-50)/10 */
function scoreToGpa(score) {
  var n = toNum(score)
  if (isNaN(n)) return 0
  if (n < 60) return 0
  if (n > 100) n = 100
  return Math.round(((n - 50) / 10) * 100) / 100
}

/** 增强过滤与排序：支持关键词、性质标签（all/required/elective/failed）与排序 */
function filterCoursesAdvanced(courses, opts) {
  var o = opts || {}
  var kw = String(o.keyword || '').replace(/^\s+|\s+$/g, '').toLowerCase()
  var searchAll = !!(kw && o.searchAllTerms)
  var tag = o.filterTag || 'all'
  var sortBy = o.sortBy || 'default'
  var list = (courses || []).filter(function (c) {
    if (!c) return false
    if (!searchAll) {
      if (o.year && c.yearText !== o.year) return false
      if (o.term && String(c.term) !== String(o.term)) return false
    }
    if (kw) {
      var hay = [c.courseName || '', c.teacher || '', c.courseCode || ''].join(' ').toLowerCase()
      if (hay.indexOf(kw) < 0) return false
    }
    if (tag === 'required') {
      if (String(c.nature || '').indexOf('必修') < 0) return false
    } else if (tag === 'elective') {
      var nat = String(c.nature || '')
      var tp = String(c.type || '')
      if (nat.indexOf('选修') < 0 && tp.indexOf('选修') < 0) return false
    } else if (tag === 'failed') {
      var sn = toNum(c.score)
      var gn = toNum(c.gp)
      var rawS = String(c.score || '')
      var isFail = (!isNaN(sn) && sn < 60)
        || (!isNaN(gn) && gn <= 0 && rawS !== '')
        || /不及格|缺考|作弊|取消/.test(rawS)
      if (!isFail) return false
    }
    return true
  })
  if (sortBy === 'scoreDesc') {
    list = list.slice().sort(function (a, b) {
      var sa = toNum(a.score); var sb = toNum(b.score)
      if (isNaN(sa) && isNaN(sb)) return 0
      if (isNaN(sa)) return 1
      if (isNaN(sb)) return -1
      return sb - sa
    })
  } else if (sortBy === 'scoreAsc') {
    list = list.slice().sort(function (a, b) {
      var sa = toNum(a.score); var sb = toNum(b.score)
      if (isNaN(sa) && isNaN(sb)) return 0
      if (isNaN(sa)) return 1
      if (isNaN(sb)) return -1
      return sa - sb
    })
  } else if (sortBy === 'creditDesc') {
    list = list.slice().sort(function (a, b) {
      return (toNum(b.credit) || 0) - (toNum(a.credit) || 0)
    })
  }
  return list
}

// 使用未舍入的加权分子，给出精确到百分位、向上取整的最低要求。
function requiredGpa(courses, target, remaining) {
  if (target === '' || remaining === '') return '输入目标总 GPA 和剩余计绩点学分'
  var goal = toNum(target), left = toNum(remaining)
  if (!(goal >= 0 && goal <= 5 && left > 0) || !isFinite(left)) return '目标范围 0–5，剩余学分必须大于 0'
  var points = 0, credits = 0
  ;(courses || []).forEach(function (course) {
    var gp = toNum(course && course.gp), credit = toNum(course && course.credit)
    if (credit > 0 && isFinite(gp)) {
      points += gp * credit
      credits += credit
    }
  })
  var needed = (goal * (credits + left) - points) / left
  if (needed > 5 + 1e-9) return '目标超出可达范围，剩余全获 5.0 时总 GPA 约为 ' + fmt2((points + left * 5) / (credits + left))
  if (needed <= 1e-9) return '所需平均绩点为 0.00，仍需满足课程通过要求'
  return '剩余课程加权平均绩点至少 ' + fmt2(Math.ceil(needed * 100 - 1e-8) / 100)
}

/** GPA 模拟试算：在已有课程上叠加模拟课程（credit, gp） */
function computeSimulatedGpa(baseCourses, simItems) {
  var base = weightedGpa(baseCourses || [])
  var sumGp = 0
  var creditGp = 0
  ;(baseCourses || []).forEach(function (c) {
    var credit = toNum(c && c.credit)
    var g = toNum(c && c.gp)
    if (!isNaN(credit) && credit > 0 && !isNaN(g)) {
      sumGp += g * credit
      creditGp += credit
    }
  })
  var addedCredit = 0
  ;(simItems || []).forEach(function (it) {
    if (!it) return
    var c = toNum(it.credit)
    var g = toNum(it.gp)
    if (isNaN(c) || c <= 0 || isNaN(g)) return
    sumGp += g * c
    creditGp += c
    addedCredit += c
  })
  var origNum = creditGp > 0 && base.avgGp !== '—' ? parseFloat(base.avgGp) : NaN
  var simNum = creditGp > 0 ? (sumGp / creditGp) : NaN
  var delta = (!isNaN(origNum) && !isNaN(simNum)) ? (simNum - origNum) : 0
  var deltaRounded = Math.round(delta * 100) / 100
  var deltaText = deltaRounded > 0 ? ('+' + fmt2(deltaRounded)) : (deltaRounded < 0 ? fmt2(deltaRounded) : '0.00')
  return {
    origGpa: base.avgGp,
    simGpa: !isNaN(simNum) ? fmt2(simNum) : '—',
    delta: deltaRounded,
    deltaText: deltaText,
    addedCredit: fmt2(addedCredit),
    totalCredit: fmt2(creditGp),
  }
}

/** 将 byTerm 转换为 Canvas 2D 趋势图点集 */
function buildTrendPoints(byTerm) {
  var out = []
  ;(byTerm || []).forEach(function (t) {
    if (!t) return
    var g = parseFloat(t.gpa)
    if (isNaN(g)) return
    var m = /^(\d{4})-(\d{4})-(\d+)/.exec(String(t.key || ''))
    var shortLabel = m ? (m[1].slice(2) + '-' + m[3]) : String(t.key || '')
    out.push({
      key: t.key,
      label: t.label || t.key,
      shortLabel: shortLabel,
      gpa: g,
      gpaText: fmt2(g),
    })
  })
  return out
}

/** 小计：共N门 / 加权平均分(Σscore·credit/Σcredit，非数字成绩跳过) / 总学分(Σcredit) / 平均绩点(Σgp·credit/Σcredit，非数字绩点跳过) */
function computeSubtotal(list) {
  const rows = list || []
  let totalCredit = 0
  let sumScore = 0, creditScore = 0
  let sumGp = 0, creditGp = 0
  rows.forEach(function (c) {
    const credit = toNum(c.credit)
    if (isNaN(credit)) return
    totalCredit += credit
    const s = toNum(c.score)
    if (!isNaN(s)) { sumScore += s * credit; creditScore += credit }
    const g = toNum(c.gp)
    if (!isNaN(g)) { sumGp += g * credit; creditGp += credit }
  })
  return {
    count: rows.length,
    avgScore: creditScore > 0 ? fmt2(sumScore / creditScore) : '—',
    avgGp: creditGp > 0 ? fmt2(sumGp / creditGp) : '—',
    totalCredit: fmt2(totalCredit),
  }
}

/** GPA 汇总（全部课程）：学期 GPA（按 key=yearText-term 分组后逐组算加权绩点）+ 学年 GPA + 总 GPA */
function computeGpaSummary(courses) {
  const rows = courses || []
  // ── 总 GPA ──
  const overall = weightedGpa(rows)
  // ── 按学年分组 → 学年 GPA ──
  const yearMap = {}
  const yearOrder = []
  const termMap = {}
  const termOrder = []
  rows.forEach(function (c) {
    const y = c.yearText || '未知学年'
    const t = y + '-' + String(c.term)
    if (!yearMap[y]) { yearMap[y] = []; yearOrder.push(y) }
    yearMap[y].push(c)
    if (!termMap[t]) { termMap[t] = []; termOrder.push(t) }
    termMap[t].push(c)
  })
  // 学期 GPA 列表（按学期 key 升序，与成绩列表顺序一致）
  const byTerm = termOrder.sort().map(function (t) {
    const i = t.lastIndexOf('-')
    const y = t.slice(0, i)
    const term = t.slice(i + 1)
    const g = weightedGpa(termMap[t])
    return {
      key: t,
      label: `${y} 第${term}学期`,
      gpa: g.avgGp,
      credit: g.totalCredit,
      count: g.count,
    }
  })
  const byYear = yearOrder.sort().map(function (y) {
    const g = weightedGpa(yearMap[y])
    return {
      key: y,
      label: `${y} 学年`,
      gpa: g.avgGp,
      credit: g.totalCredit,
      count: g.count,
    }
  })
  return {
    totalGpa: overall.avgGp,
    totalCredit: overall.totalCredit,
    totalCount: overall.count,
    byTerm,
    byYear,
  }
}

/** 加权绩点核心：Σgp·credit/Σcredit，非数字绩点跳过；学分仍累计 */
function weightedGpa(list) {
  let totalCredit = 0
  let sumGp = 0, creditGp = 0
  let count = 0
  ;(list || []).forEach(function (c) {
    count++
    const credit = toNum(c.credit)
    if (isNaN(credit)) return
    totalCredit += credit
    const g = toNum(c.gp)
    if (!isNaN(g)) { sumGp += g * credit; creditGp += credit }
  })
  return {
    count,
    avgGp: creditGp > 0 ? fmt2(sumGp / creditGp) : '—',
    totalCredit: fmt2(totalCredit),
  }
}

Page({
  data: {
    loading: true,
    error: '',
    sourceBadge: '',          // 数据来源提示（离线快照时非空）
    yearOptions: [],          // 原始学年值，供 selYear 和成绩过滤使用（保持接口顺序）
    yearDisplayOptions: [],   // picker 显示文本；当前学期所在学年标注「当前学期」
    termOptions: ['全部'],    // ['全部', '第1学期', '第2学期']
    yearIndex: 0,
    termIndex: 0,
    selYear: '',
    yearLabel: '全部学年',
    selTerm: '',              // '' = 全部学期
    termLabel: '全部',
    rows: [],                 // 过滤后的展示行（含 scoreColor/isNumScore/rowKey）
    subtotal: null,           // {count, avgScore, avgGp, totalCredit}
    gpaSummary: null,         // {totalGpa, totalCredit, totalCount, byTerm[], byYear[]}
    yearGpa: '—',             // 底部栏：当前选中学年 GPA
    needHistoryBanner: false, // 是否提示补全历年成绩明细
    fetchingDetails: false,   // 按学期拉取明细请求中
    showDetail: false,
    detail: null,             // {courseName, fields:[{label,value,color?}]}
    keyword: '',
    searchAllTerms: false,
    filterTag: 'all',
    sortBy: 'default',
    filterTags: [
      { id: 'all', label: '全部' },
      { id: 'required', label: '必修' },
      { id: 'elective', label: '选修' },
      { id: 'failed', label: '不及格' },
    ],
    showTrend: false,
    hasTrendData: false,
    trendPoints: [],
    showSimModal: false,
    simItems: [],
    simResult: { origGpa: '—', simGpa: '—', delta: 0, deltaText: '0.00', addedCredit: '0.00', totalCredit: '0.00' },
    goalMode: false,
    goalGpa: '',
    goalCredit: '',
    goalResult: '',
    simFormName: '',
    simFormCredit: '2',
    simFormScore: '85',
    simFormGp: '3.50',
  },

  onLoad() {
    var t = theme.applyPageTheme(this, 'grades')
    this._themePrimary = (t && t.primary) ? t.primary : '#1A64B8'
    this.loadGrades()
  },

  /** 从登录页云同步返回后自动重载（比对 sync.getDataVersion，见 sync.js 注释） */
  onShow() {
    var t = theme.applyPageTheme(this, 'grades')
    this._themePrimary = (t && t.primary) ? t.primary : '#1A64B8'
    if (this.data.showTrend) {
      this.drawTrendChart()
    }
    if (this._dataVersion === undefined) {
      this._dataVersion = sync.getDataVersion()
      return
    }
    if (this._dataVersion !== sync.getDataVersion()) {
      this._dataVersion = sync.getDataVersion()
      this.loadGrades()
    }
  },

  loadGrades() {
    // 缓存优先：localData → 代理 /api/grades（开发调试）→ 内置快照兜底
    this.setData({ loading: true, error: '' })
    const that = this
    sync.loadDataFor(this, 'grades', (page, data, badge) => {
      that.applyGradesData(data, badge)
    }).catch(() => {
      that.setData({ loading: false, error: '暂无可用数据' })
    })
  },

  /** 统一处理成绩数据（来自缓存、云函数或空快照），badge 非空时页面显示数据来源提示 */
  applyGradesData(data, badge) {
    if (!data) {
      this.rawCourses = []
      this.termValues = ['']
      this.setData({
        loading: false,
        error: '暂无数据，请登录后同步',
        sourceBadge: '',
        needHistoryBanner: false,
        rows: [],
        subtotal: null,
        gpaSummary: null,
        yearOptions: [],
        yearDisplayOptions: [],
        termOptions: ['全部'],
        yearIndex: 0,
        termIndex: 0,
        termLabel: '全部',
        selYear: '',
        selTerm: '',
      })
      return
    }
    const d = data
    this.rawCourses = Array.isArray(d.courses) ? d.courses : []
    // GPA 汇总基于全部课程（不受 picker 过滤影响），只在数据加载时算一次
    const gpaSummary = computeGpaSummary(this.rawCourses)
    // 学年选项保持接口顺序；学期选项 = [全部, 第1学期, 第2学期...]（去重升序）
    const yearOptions = ['']
    const termSet = []
    ;(Array.isArray(d.semesters) ? d.semesters : []).forEach(function (s) {
      if (!s) return
      const y = s.year || ''
      if (y && yearOptions.indexOf(y) < 0) yearOptions.push(y)
      if (s.term !== null && s.term !== undefined && s.term !== '') {
        const t = String(s.term)
        if (termSet.indexOf(t) < 0) termSet.push(t)
      }
    })
    termSet.sort(function (a, b) { return Number(a) - Number(b) })
    const yearDisplayOptions = yearOptions.map(function (year) {
      if (!year) return '全部学年'
      return year === build.CURRENT_TERM.xnmc ? (year + '（当前学期）') : year
    })
    const termOptions = ['全部'].concat(termSet.map(function (t) { return '第' + t + '学期' }))
    this.termValues = [''].concat(termSet) // picker 索引 → 学期值（0 = 全部）
    // 默认选中全部学年 + 全部学期，一次列出全部成绩
    const yearIndex = 0
    const termIndex = 0
    var trendPoints = buildTrendPoints(gpaSummary.byTerm)
    this.setData({
      loading: false,
      sourceBadge: badge || '',
      needHistoryBanner: !sync.hasRecentHistorySync(30),
      gpaSummary,
      hasTrendData: trendPoints.length >= 2,
      trendPoints: trendPoints,
      yearOptions,
      yearDisplayOptions,
      termOptions,
      yearIndex,
      termIndex,
      selYear: '',
      yearLabel: '全部学年',
      selTerm: '',
      termLabel: '全部',
    })
    this.applyFilter()
    this.refreshSimResult()
    if (this.data.showTrend && trendPoints.length >= 2) {
      this.drawTrendChart()
    }
  },

  /** picker / 搜索 / 筛选变化 → 纯前端过滤，不重新发请求；同时刷新底部栏学年 GPA */
  applyFilter() {
    const list = filterCoursesAdvanced(this.rawCourses || [], {
      year: this.data.selYear,
      term: this.data.selTerm,
      keyword: this.data.keyword,
      searchAllTerms: this.data.searchAllTerms,
      filterTag: this.data.filterTag,
      sortBy: this.data.sortBy,
    })
    // 底部栏「学年平均绩点」：选中学年的加权 GPA；全部学年时显示当前筛选列表的平均绩点
    const sub = computeSubtotal(list)
    const yearList = this.data.selYear
      ? (this.rawCourses || []).filter((c) => c && c.yearText === this.data.selYear)
      : []
    const yGpa = this.data.selYear ? weightedGpa(yearList) : { avgGp: sub.avgGp }
    this._visibleCourses = list
    this.setData({
      rows: list.map(function (c, i) {
        var row = {}
        ;["courseName", "yearText", "term", "credit", "nature", "score", "gp"].forEach(function (key) { row[key] = c[key] })
        row.rowKey = `${c && c.courseCode ? c.courseCode : 'c'}_${i}`
        row.scoreColor = scoreColor(c && c.score)
        row.isNumScore = !isNaN(toNum(c && c.score))
        return row
      }),
      subtotal: sub,
      yearGpa: yGpa.avgGp || '—',
    })
  },

  onYearPick(e) {
    const idx = parseInt(e.detail.value, 10) || 0
    const nextYear = this.data.yearOptions[idx] || ''
    const patch = {
      yearIndex: idx,
      selYear: nextYear,
      yearLabel: nextYear || '全部学年',
    }
    if (!nextYear) {
      patch.termIndex = 0
      patch.selTerm = ''
      patch.termLabel = '全部'
    }
    this.setData(patch)
    this.applyFilter()
  },

  onTermPick(e) {
    const idx = parseInt(e.detail.value, 10) || 0
    this.setData({
      termIndex: idx,
      selTerm: (this.termValues || [''])[idx] || '',
      termLabel: this.data.termOptions[idx] || '全部',
    })
    this.applyFilter()
  },

  onKeywordInput: function (e) {
    this.setData({ keyword: (e && e.detail && e.detail.value) || '' })
    clearTimeout(this._searchTimer)
    var that = this
    this._searchTimer = setTimeout(function () { that.applyFilter() }, 150)
  },

  onUnload: function () { clearTimeout(this._searchTimer); this._detailVersion = (this._detailVersion || 0) + 1 },

  onClearKeyword: function () {
    clearTimeout(this._searchTimer)
    this.setData({ keyword: '' })
    this.applyFilter()
  },

  onToggleSearchAllTerms: function () {
    this.setData({ searchAllTerms: !this.data.searchAllTerms })
    this.applyFilter()
  },

  onSelectFilterTag: function (e) {
    var tag = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.tag
    if (!tag) return
    this.setData({ filterTag: tag })
    this.applyFilter()
  },

  onCycleSort: function () {
    var order = ['default', 'scoreDesc', 'scoreAsc', 'creditDesc']
    var cur = this.data.sortBy || 'default'
    var next = order[(order.indexOf(cur) + 1) % order.length]
    this.setData({ sortBy: next })
    this.applyFilter()
  },

  // ── 学期 GPA 趋势图（Canvas 2D） ──
  onToggleTrend: function () {
    if (!this.data.hasTrendData) {
      wx.showToast({ title: '至少需要 2 个学期成绩才可生成趋势图', icon: 'none' })
      return
    }
    var next = !this.data.showTrend
    this.setData({ showTrend: next })
    if (next) {
      var that = this
      setTimeout(function () { that.drawTrendChart() }, 60)
    }
  },

  drawTrendChart: function () {
    var points = this.data.trendPoints || []
    if (points.length < 2 || typeof wx === 'undefined' || typeof wx.createSelectorQuery !== 'function') return
    var that = this
    var isDark = !!this.data.isDark
    var primary = this._themePrimary || '#1A64B8'
    wx.createSelectorQuery().in(this).select('#gpaTrendCanvas').fields({ node: true, size: true }).exec(function (res) {
      var item = res && res[0]
      if (!item || !item.node) return
      var canvas = item.node
      var ctx = canvas.getContext('2d')
      var dpr = 2
      try {
        if (typeof wx.getWindowInfo === 'function') dpr = wx.getWindowInfo().pixelRatio || 2
        else if (typeof wx.getSystemInfoSync === 'function') dpr = wx.getSystemInfoSync().pixelRatio || 2
      } catch (e) { /* 忽略 */ }
      var w = item.width || 320
      var h = item.height || 160
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      ctx.scale(dpr, dpr)
      ctx.clearRect(0, 0, w, h)

      var padL = 34
      var padR = 20
      var padT = 22
      var padB = 28
      var plotW = Math.max(40, w - padL - padR)
      var plotH = Math.max(40, h - padT - padB)

      var minG = 5.0
      var maxG = 0.0
      var i
      for (i = 0; i < points.length; i++) {
        if (points[i].gpa < minG) minG = points[i].gpa
        if (points[i].gpa > maxG) maxG = points[i].gpa
      }
      minG = Math.max(0, Math.floor((minG - 0.4) * 2) / 2)
      maxG = Math.min(5.0, Math.ceil((maxG + 0.3) * 2) / 2)
      if (maxG - minG < 0.5) maxG = Math.min(5.0, minG + 1.0)

      ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.18)' : 'rgba(148,163,184,0.28)'
      ctx.fillStyle = isDark ? '#94A3B8' : '#64748B'
      ctx.font = '10px sans-serif'
      ctx.lineWidth = 1
      for (i = 0; i <= 2; i++) {
        var frac = i / 2
        var gy = padT + plotH * (1 - frac)
        var gVal = (minG + (maxG - minG) * frac).toFixed(1)
        ctx.beginPath()
        ctx.moveTo(padL, gy)
        ctx.lineTo(w - padR, gy)
        ctx.stroke()
        ctx.textAlign = 'right'
        ctx.fillText(gVal, padL - 6, gy + 3)
      }

      var coords = []
      for (i = 0; i < points.length; i++) {
        var px = points.length === 1 ? (padL + plotW / 2) : (padL + (plotW * i) / (points.length - 1))
        var py = padT + plotH * (1 - (points[i].gpa - minG) / (maxG - minG))
        coords.push({ x: px, y: py, pt: points[i] })
      }

      // 填充区域
      ctx.beginPath()
      ctx.moveTo(coords[0].x, padT + plotH)
      for (i = 0; i < coords.length; i++) ctx.lineTo(coords[i].x, coords[i].y)
      ctx.lineTo(coords[coords.length - 1].x, padT + plotH)
      ctx.closePath()
      ctx.fillStyle = isDark ? 'rgba(96,165,250,0.16)' : 'rgba(26,100,184,0.12)'
      ctx.fill()

      // 折线
      ctx.beginPath()
      for (i = 0; i < coords.length; i++) {
        if (i === 0) ctx.moveTo(coords[i].x, coords[i].y)
        else ctx.lineTo(coords[i].x, coords[i].y)
      }
      ctx.strokeStyle = primary
      ctx.lineWidth = 2.2
      ctx.stroke()

      // 节点圆点 + 数值 + 学期标签
      for (i = 0; i < coords.length; i++) {
        var c = coords[i]
        ctx.beginPath()
        ctx.arc(c.x, c.y, 4, 0, Math.PI * 2)
        ctx.fillStyle = primary
        ctx.fill()
        ctx.beginPath()
        ctx.arc(c.x, c.y, 2, 0, Math.PI * 2)
        ctx.fillStyle = isDark ? '#171E29' : '#FFFFFF'
        ctx.fill()

        ctx.fillStyle = isDark ? '#E2E8F0' : '#1E293B'
        ctx.textAlign = 'center'
        ctx.font = 'bold 10px sans-serif'
        ctx.fillText(c.pt.gpaText, c.x, c.y - 8)

        ctx.fillStyle = isDark ? '#94A3B8' : '#64748B'
        ctx.font = '10px sans-serif'
        ctx.fillText(c.pt.shortLabel, c.x, h - 8)
      }
    })
  },

  // ── GPA 模拟器 ──
  refreshSimResult: function () {
    var res = computeSimulatedGpa(this.rawCourses || [], this.data.simItems || [])
    this.setData({ simResult: res })
  },

  onGoalMode: function (e) {
    this.setData({ goalMode: e.currentTarget.dataset.mode === 'goal' })
    this.refreshGoal()
  },
  onGoalInput: function (e) {
    var key = e.currentTarget.dataset.field === 'credit' ? 'goalCredit' : 'goalGpa'
    var patch = {}
    patch[key] = e.detail.value
    this.setData(patch)
    this.refreshGoal()
  },
  refreshGoal: function () {
    this.setData({ goalResult: requiredGpa(this.rawCourses, this.data.goalGpa, this.data.goalCredit) })
  },

  onOpenSimModal: function () {
    this.refreshGoal()
    this.refreshSimResult()
    this.setData({ showSimModal: true })
  },

  onCloseSimModal: function () {
    this.setData({ showSimModal: false })
  },

  onSimNameInput: function (e) { this.setData({ simFormName: (e && e.detail && e.detail.value) || '' }) },
  onSimCreditInput: function (e) { this.setData({ simFormCredit: (e && e.detail && e.detail.value) || '' }) },
  onSimScoreInput: function (e) {
    var val = (e && e.detail && e.detail.value) || ''
    var gp = scoreToGpa(val)
    this.setData({ simFormScore: val, simFormGp: fmt2(gp) })
  },
  onSimGpInput: function (e) { this.setData({ simFormGp: (e && e.detail && e.detail.value) || '' }) },

  onAddSimCourse: function () {
    var name = String(this.data.simFormName || '').replace(/^\s+|\s+$/g, '') || ('预估课程 ' + ((this.data.simItems || []).length + 1))
    var credit = toNum(this.data.simFormCredit)
    var gp = toNum(this.data.simFormGp)
    if (isNaN(credit) || credit <= 0 || credit > 30) {
      wx.showToast({ title: '请输入有效学分（0.5-30）', icon: 'none' })
      return
    }
    if (isNaN(gp) || gp < 0 || gp > 5) {
      wx.showToast({ title: '请输入有效绩点（0-5）', icon: 'none' })
      return
    }
    var list = (this.data.simItems || []).slice()
    list.push({
      id: 'sim_' + Date.now() + '_' + list.length,
      name: name,
      credit: credit,
      score: this.data.simFormScore || '',
      gp: gp,
    })
    this.setData({ simItems: list, simFormName: '' })
    this.refreshSimResult()
  },

  onRemoveSimCourse: function (e) {
    var id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (!id) return
    var list = (this.data.simItems || []).filter(function (x) { return x && x.id !== id })
    this.setData({ simItems: list })
    this.refreshSimResult()
  },

  onResetSim: function () {
    this.setData({ simItems: [] })
    this.refreshSimResult()
  },

  noop: function () {},

  /* 同步成绩：小程序内登录教务直抓（未登录引导去登录页） */
  onPullDownRefresh: function () {
    this.onSyncGrades().then(function () { wx.stopPullDownRefresh() })
  },

  onSyncGrades() {
    var that = this
    // runSyncFlow 在用户取消/失败时 reject，兜底吞掉避免未处理的 Promise 拒绝
    return sync.runSyncFlow(this, '成绩', function () { that.loadGrades() }).catch(function () {})
  },

  /* 补全全部历史成绩分项明细 */
  onSyncAllHistory: function () {
    var that = this
    sync.runSyncFlow(this, '全部成绩明细', function () {
      that.loadGrades()
    }, { scope: 'full' }).catch(function () {})
  },

  // 未登录空态：拉起登录入口
  onGoLogin() {
    wx.navigateTo({
      url: '/pages/login/login',
      fail: function () {
        wx.switchTab({
          url: '/pages/index/index',
          fail: function () { wx.reLaunch({ url: '/pages/index/index' }) },
        })
      },
    })
  },

  /** 可选展示字段：无值时统一显示「—」，避免将 0 误判为缺失 */
  detailValue(value) {
    if (value === null || value === undefined || value === '') return '—'
    return String(value)
  },

  /** 从教学班文本提取已包含的学院信息；无学院名称时不臆造 */
  collegeFromTeachingClass(teachingClass) {
    if (!teachingClass || typeof teachingClass !== 'string') return ''
    const normalized = teachingClass.replace(/^\([^)]*\)/, '').trim()
    const match = normalized.match(/([^-()]*(?:学院|学部|书院|系|部|中心))/)
    return match ? match[1].trim() : ''
  },

  /* 详情弹层：只展示 build 实际产出的字段；恒为「—」的字段（学时/考试性质/重修）已移除 */
  onShowDetail(e) {
    const idx = parseInt(e.currentTarget.dataset.idx, 10)
    var c = (this._visibleCourses || this.data.rows || [])[idx]
    if (!c) return
    this._detailCourse = c
    this._detailVersion = (this._detailVersion || 0) + 1
    this.setData({ fetchingDetails: false })
    const value = this.detailValue.bind(this)
    // 开课学院：教学班文本里带学院名时推导，没有就不臆造
    const college = value(c.college || this.collegeFromTeachingClass(c.teachingClass))
    const makeupScore = value(c.bfzcj)
    var detailItems = []
    if (Array.isArray(c.details)) {
      for (var di = 0; di < c.details.length; di++) {
        var d = c.details[di]
        if (!d || !d.name) continue
        detailItems.push({
          name: String(d.name),
          ratio: d.ratio != null && d.ratio !== '' ? String(d.ratio) : '—',
          score: d.score != null && d.score !== '' ? String(d.score) : '—',
          isTotal: String(d.name).indexOf('总评') >= 0,
        })
      }
    }
    this.setData({
      showDetail: true,
      detail: {
        courseName: c.courseName || '未知课程',
        detailItems: detailItems,
        fields: [
          { label: '课程名称', value: value(c.courseName) },
          { label: '课程性质', value: value(c.nature) },
          { label: '课程归属', value: value(c.type) },
          { label: '开课学院', value: college },
          { label: '学分', value: value(c.credit) },
          { label: '成绩', value: value(c.score), color: scoreColor(c.score) },
          { label: '绩点', value: value(c.gp) },
          { label: '考核方式', value: value(c.examMode) },
          { label: '百分制成绩', value: makeupScore },
          { label: '课程类别', value: value(c.category) },
          { label: '教师', value: value(c.teacher) },
          { label: '教学班', value: value(c.teachingClass) },
          { label: '学年学期', value: c.yearText && c.term ? `${c.yearText} 第${c.term}学期` : '—' },
        ],
      },
    })
  },

  /* 关闭弹层（关闭按钮 / 点击遮罩共用） */
  onHideDetail() {
    this._detailCourse = null
    this._detailVersion = (this._detailVersion || 0) + 1
    this.setData({ showDetail: false, detail: null, fetchingDetails: false })
  },

  /* 详情弹层内按学期获取分项明细 */
  onFetchTermDetails: function () {
    var that = this
    if (that.data.fetchingDetails) return
    var cur = that._detailCourse || {}
    var yearText = cur.yearText || that.data.selYear || ''
    var term = cur.term || that.data.selTerm || ''
    if (!yearText || !term) {
      wx.showToast({ title: '请先选择具体学年学期', icon: 'none' })
      return
    }
    var version = that._detailVersion
    that.setData({ fetchingDetails: true })
    sync.fetchTermGradeDetailsViaTicket(yearText, term).then(function (r) {
      if (version !== that._detailVersion) return
      that.setData({ fetchingDetails: false })
      if (r && r.ok) {
        var local = sync.loadLocalData()
        if (local && local.grades && Array.isArray(local.grades.courses)) {
          that.rawCourses = local.grades.courses
          that.applyFilter()
        }
        var courses = Array.isArray(r.courses) ? r.courses : []
        var matched = sync.matchDetailCourse(cur, courses, that.rawCourses)
        var nextItems = []
        if (matched && Array.isArray(matched.details)) {
          for (var di = 0; di < matched.details.length; di++) {
            var d = matched.details[di]
            if (!d || !d.name) continue
            nextItems.push({
              name: String(d.name),
              ratio: d.ratio != null && d.ratio !== '' ? String(d.ratio) : '—',
              score: d.score != null && d.score !== '' ? String(d.score) : '—',
              isTotal: String(d.name).indexOf('总评') >= 0,
            })
          }
        }
        if (that.data.detail) {
          that.setData({ 'detail.detailItems': nextItems })
        }
        wx.showToast({ title: nextItems.length ? '已获取明细' : '暂无明细数据', icon: nextItems.length ? 'success' : 'none' })
        return
      }
      if (r && (r.needLogin || r.code === 1002)) {
        wx.showModal({
          title: '登录态已过期',
          content: '当前会话已过期，需要重新登录后获取本学期成绩明细。',
          confirmText: '去登录',
          cancelText: '取消',
          success: function (res) {
            if (res && res.confirm) {
              wx.navigateTo({
                url: '/pages/login/login?scope=full',
                fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
              })
            }
          },
          fail: function () {
            wx.showToast({ title: '请点右上角同步后重试', icon: 'none' })
          },
        })
        return
      }
      wx.showToast({ title: (r && r.msg) || '获取明细失败', icon: 'none' })
    }).catch(function () {
      if (version !== that._detailVersion) return
      that.setData({ fetchingDetails: false })
      wx.showToast({ title: '获取明细失败，请重试', icon: 'none' })
    })
  },

  onShareAppMessage: function () {
    return share.getShareAppMessage()
  },

  onShareTimeline: function () {
    return share.getShareTimeline()
  },
})

/* 供 Node 冒烟测试直接调用纯函数（不影响小程序运行） */
module.exports = {
  toNum: toNum,
  scoreColor: scoreColor,
  filterCourses: filterCourses,
  filterCoursesAdvanced: filterCoursesAdvanced,
  fmt2: fmt2,
  scoreToGpa: scoreToGpa,
  computeSubtotal: computeSubtotal,
  computeGpaSummary: computeGpaSummary,
  weightedGpa: weightedGpa,
  computeSimulatedGpa: computeSimulatedGpa,
  requiredGpa: requiredGpa,
  buildTrendPoints: buildTrendPoints,
}
