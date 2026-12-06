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
  },

  onLoad() {
    theme.applyPageTheme(this, 'grades')
    this.loadGrades()
  },

  /** 从登录页云同步返回后自动重载（比对 sync.getDataVersion，见 sync.js 注释） */
  onShow() {
    theme.applyPageTheme(this, 'grades')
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
    const yearOptions = []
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
      return year === build.CURRENT_TERM.xnmc ? `${year}（当前学期）` : year
    })
    const termOptions = ['全部'].concat(termSet.map(function (t) { return `第${t}学期` }))
    this.termValues = [''].concat(termSet) // picker 索引 → 学期值（0 = 全部）
    // 默认选中最新学年学期（semesters 数组最后一项）
    const semesters = Array.isArray(d.semesters) ? d.semesters : []
    const last = semesters.length ? semesters[semesters.length - 1] : null
    const yearIndex = last && last.year ? Math.max(0, yearOptions.indexOf(last.year)) : 0
    const lastTerm = last && last.term !== null && last.term !== undefined ? String(last.term) : ''
    const rawTermIndex = lastTerm ? this.termValues.indexOf(lastTerm) : 0
    const termIndex = rawTermIndex < 0 ? 0 : rawTermIndex
    this.setData({
      loading: false,
      sourceBadge: badge || '',
      needHistoryBanner: !sync.hasRecentHistorySync(30),
      gpaSummary,
      yearOptions,
      yearDisplayOptions,
      termOptions,
      yearIndex,
      termIndex,
      selYear: (last && last.year) || '',
      selTerm: lastTerm,
      termLabel: termOptions[termIndex] || '全部',
    })
    this.applyFilter()
  },

  /** picker 变化 → 纯前端过滤，不重新发请求；同时刷新底部栏学年 GPA */
  applyFilter() {
    const list = filterCourses(this.rawCourses || [], this.data.selYear, this.data.selTerm)
    // 底部栏「学年平均绩点」：选中学年的加权 GPA（与学期筛选无关，学年固定）
    const yearList = this.data.selYear
      ? (this.rawCourses || []).filter((c) => c && c.yearText === this.data.selYear)
      : this.rawCourses || []
    const yGpa = weightedGpa(yearList)
    this.setData({
      rows: list.map(function (c, i) {
        const row = Object.assign({}, c)
        row.rowKey = `${c && c.courseCode ? c.courseCode : 'c'}_${i}`
        row.scoreColor = scoreColor(c && c.score)
        row.isNumScore = !isNaN(toNum(c && c.score))
        return row
      }),
      subtotal: computeSubtotal(list),
      yearGpa: yGpa.avgGp || '—',
    })
  },

  onYearPick(e) {
    const idx = parseInt(e.detail.value, 10) || 0
    this.setData({ yearIndex: idx, selYear: this.data.yearOptions[idx] || '' })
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

  /* 同步成绩：小程序内登录教务直抓（未登录引导去登录页） */
  onSyncGrades() {
    var that = this
    // runSyncFlow 在用户取消/失败时 reject，兜底吞掉避免未处理的 Promise 拒绝
    sync.runSyncFlow(this, '成绩', function () { that.loadGrades() }).catch(function () {})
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
    var c = (this.data.rows || [])[idx]
    if (!c) return
    this._detailCourse = c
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
          ratio: d.ratio ? String(d.ratio) : '—',
          score: d.score ? String(d.score) : '—',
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
    that.setData({ fetchingDetails: true })
    sync.fetchTermGradeDetailsViaTicket(yearText, term).then(function (r) {
      that.setData({ fetchingDetails: false })
      if (r && r.ok) {
        var local = sync.loadLocalData()
        if (local && local.grades && Array.isArray(local.grades.courses)) {
          that.rawCourses = local.grades.courses
          that.applyFilter()
        }
        var courses = Array.isArray(r.courses) ? r.courses : []
        var matched = null
        var i
        for (i = 0; i < courses.length; i++) {
          var fc = courses[i]
          if (!fc) continue
          if ((cur.courseCode && fc.courseCode === cur.courseCode) || fc.courseName === cur.courseName) {
            matched = fc
            break
          }
        }
        var nextItems = []
        if (matched && Array.isArray(matched.details)) {
          for (var di = 0; di < matched.details.length; di++) {
            var d = matched.details[di]
            if (!d || !d.name) continue
            nextItems.push({
              name: String(d.name),
              ratio: d.ratio ? String(d.ratio) : '—',
              score: d.score ? String(d.score) : '—',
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
module.exports = { toNum, scoreColor, filterCourses, fmt2, computeSubtotal, computeGpaSummary, weightedGpa }
