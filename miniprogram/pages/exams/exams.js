// pages/exams/exams.js — 考试安排页（学期筛选 picker + 即将到来高亮/已过灰显）
const app = getApp()
const snapshot = require('../../data/snapshot.js')
const build = require('../../utils/build.js')
const sync = require('../../utils/sync.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')

/** 学期 key：yearText-term（学年文本 + '-' + 学期序号） */
function termKey(x) {
  return (x.yearText || '') + '-' + (x.term || '')
}

/** 今天 YYYY-MM-DD */
function todayStr(d) {
  const t = d || new Date()
  function p(n) { return n < 10 ? '0' + n : '' + n }
  return t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate())
}

/** 从 time 字段 "2026-12-01(19:10-21:10)" 拆出日期与时间段 */
function parseTime(time) {
  if (!time) return { date: '', clock: '' }
  const m = /^(\d{4}-\d{2}-\d{2})\(([^)]*)\)$/.exec(time)
  if (m) return { date: m[1], clock: m[2] }
  return { date: '', clock: String(time) }
}

/** 学期显示文本；picker 的逻辑值保持原始 key，不受标注影响 */
function termDisplayLabel(option) {
  // 当前学期 key 由 build.CURRENT_TERM 推导，换学期后无需再改这里
  const currentKey = build.CURRENT_TERM.xnmc + '-' + build.CURRENT_TERM.xqmc
  return option === currentKey ? option + '（当前学期）' : option
}

/** 筛选选项：["全部学期", "<学年>-<学期>", ...] 倒序去重 */
function buildTermOptions(exams) {
  const seen = {}
  const keys = []
  ;(exams || []).forEach(function (x) {
    const k = termKey(x)
    if (!seen[k]) {
      seen[k] = true
      keys.push(k)
    }
  })
  keys.sort(function (a, b) {
    return a < b ? 1 : a > b ? -1 : 0
  })
  return ['全部学期'].concat(keys)
}

/** picker 展示选项；筛选仍使用 termOptions 中的原始学期 key */
function buildTermDisplayOptions(options) {
  return (options || []).map(termDisplayLabel)
}

/**
 * 按当前筛选组装展示行。
 * option: "全部学期" 或学期 key；today: YYYY-MM-DD（可注入便于测试）。
 * 排序：未考科目（upcoming）优先置顶并按日期时间升序，已考科目（past）在后并按日期时间倒序。
 * 日期待定单列，不计入待考数量。
 */
function buildExamRows(exams, option, today, minutes) {
  const now = new Date()
  const minute = minutes == null ? now.getHours() * 60 + now.getMinutes() : minutes
  const t = today || todayStr()
  const list = (exams || []).filter(function (x) {
    if (!option || option === '全部学期') return true
    return termKey(x) === option
  })
  const dated = []
  list.forEach(function (x) {
    const pt = parseTime(x.time)
    const parts = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(x.date || pt.date)
    const date = parts ? parts[1] + '-' + ('0'+parts[2]).slice(-2) + '-' + ('0'+parts[3]).slice(-2) : ''
    const clock = /(\d{1,2})[:：](\d\d)\s*[-~～至—–]\s*(\d{1,2})[:：](\d\d)/.exec(pt.clock)
    const start = clock && Number(clock[1]) * 60 + Number(clock[2])
    const end = clock && Number(clock[3]) * 60 + Number(clock[4])
    const timed = clock && +clock[2] < 60 && +clock[4] < 60 && start < end && end <= 1440
    const past = !!date && (date < t || (date === t && !!timed && minute >= end))
    const ongoing = date === t && timed && !past && minute >= start
    dated.push({
      courseName: x.courseName || '未知课程',
      examName: x.examName || '',
      date: date,
      clock: pt.clock,
      location: x.location || '待定',
      teacher: x.teacher || '',
      campus: x.campus || '',
      upcoming: !!date && !past && !ongoing,
      status: !date ? '日期待定' : past ? '已结束' : ongoing ? '考试中' : timed ? '未考' : '时间待定',
      past: past,
      order: !date ? 2 : ongoing ? 0 : past ? 3 : 1,
      start: timed ? start : 1440,
    })
  })
  // 排序：未考科目优先置顶（按日期+时间段升序），已考科目在后（按日期+时间段倒序）；日期待定位于已结束前
  dated.sort(function (a, b) {
    if (a.order !== b.order) return a.order - b.order
    if (a.date === b.date) return a.past ? b.start - a.start : a.start - b.start
    return (a.date < b.date ? -1 : 1) * (a.past ? -1 : 1)
  })
  dated.forEach(function (r, i) { r.idx = 'r' + i })
  return dated
}

Page({
  data: {
    loading: true,
    error: '',
    sourceBadge: '',   // 数据来源提示（离线快照时非空）
    termOptions: [],   // picker 逻辑值 ["全部学期","<学年>-<学期>",...]
    termDisplayOptions: [], // picker 显示文本；逻辑值不变，当前学期带标注
    termIndex: 1,      // 默认选最新学期（索引 0 是"全部学期"）
    termLabel: '',
    rows: [],
    upcomingCount: 0,
    totalCount: 0,
    pastCount: 0,
    showPastExams: false,
    needHistoryBanner: false,
  },

  onLoad() {
    theme.applyPageTheme(this, 'exams')
    this.loadExams()
  },

  /** 从登录页云同步返回后自动重载（比对 sync.getDataVersion，见 sync.js 注释） */
  onShow() {
    theme.applyPageTheme(this, 'exams')
    this.onHide()
    this._timer = setInterval(() => {
      const today = todayStr()
      if (this._lastDate !== today || this.data.rows.some(r => r.date === today && !r.past)) this.applyFilter()
    }, 60000)
    if (this._timer && this._timer.unref) this._timer.unref()
    if (this._dataVersion === undefined) {
      this._dataVersion = sync.getDataVersion()
      return
    }
    if (this._dataVersion !== sync.getDataVersion()) {
      this._dataVersion = sync.getDataVersion()
      this.loadExams()
    } else this.applyFilter()
  },

  onHide() { clearInterval(this._timer) },
  onUnload() { this.onHide() },

  loadExams() {
    // 缓存优先：localData.exams → 代理 /api/exams（开发调试）→ 内置快照兜底
    this.setData({ loading: true, error: '' })
    const that = this
    sync.loadDataFor(this, 'exams', (page, data, badge) => {
      // localData.exams 是 {exams:[...]} 完整对象；代理/snapshot 路径传的是数组或对象，统一解开。
      // 注意：null 表示「无任何数据」（快照兜底），必须原样下传，不能转成 []——
      // 否则 applyExamsData 的 null 分支永远不触发，错误态（error）无法显示（与 grades/gxk 保持一致）。
      const arr = !data ? null : (Array.isArray(data) ? data : (data.exams || []))
      that.applyExamsData(arr, badge)
    }).catch(() => {
      that.setData({ loading: false, error: '暂无可用数据' })
    })
  },

  /** 统一处理考试数据（来自缓存、云函数或空快照），badge 非空时页面显示数据来源提示 */
  applyExamsData(exams, badge) {
    if (!exams) {
      this.rawExams = []
      this.setData({
        loading: false,
        error: '暂无数据，请登录后同步',
        sourceBadge: '',
        termOptions: ['全部学期'],
        termDisplayOptions: ['全部学期'],
        termIndex: 0,
        termLabel: '全部学期',
        rows: [],
        upcomingCount: 0,
        totalCount: 0,
        pastCount: 0,
        needHistoryBanner: false,
      })
      return
    }
    this.rawExams = Array.isArray(exams) ? exams : []
    const options = buildTermOptions(this.rawExams)
    this.setData({
      loading: false,
      sourceBadge: badge || '',
      needHistoryBanner: !sync.hasRecentHistorySync(30),
      termOptions: options,
      termDisplayOptions: buildTermDisplayOptions(options),
      termIndex: options.length > 1 ? 1 : 0, // 默认最新学期
    })
    this.applyFilter()
  },

  applyFilter() {
    if (!this.rawExams) return
    const option = this.data.termOptions[this.data.termIndex] || '全部学期'
    this._lastDate = todayStr()
    const allRows = buildExamRows(this.rawExams, option, this._lastDate)
    let upcomingCount = 0
    let pastCount = 0
    allRows.forEach(function (r) {
      if (r.upcoming) upcomingCount++
      if (r.past) pastCount++
    })
    const showPast = !!this.data.showPastExams
    const rows = showPast ? allRows : allRows.filter(function (r) { return !r.past })
    this.setData({
      rows,
      upcomingCount,
      totalCount: allRows.length,
      pastCount,
      termLabel: option ? termDisplayLabel(option) : '',
    })
  },

  onTogglePastExams() {
    this.setData({ showPastExams: !this.data.showPastExams })
    this.applyFilter()
  },

  onTermPick(e) {
    const idx = parseInt(e.detail.value, 10) || 0
    this.setData({ termIndex: idx })
    this.applyFilter()
  },

  /* 同步考试：小程序内登录教务直抓（未登录引导去登录页） */
  onSyncExams() {
    var that = this
    // runSyncFlow 在用户取消/失败时 reject，兜底吞掉避免未处理的 Promise 拒绝
    sync.runSyncFlow(this, '考试', function () { that.loadExams() }).catch(function () {})
  },

  /* 补全历年全部考试记录 */
  onSyncAllExams: function () {
    var that = this
    sync.runSyncFlow(this, '历年考试', function () {
      that.loadExams()
    }, { scope: 'full' }).catch(function () {})
  },

  onRetry() {
    this.loadExams()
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

  onShareAppMessage: function () {
    return share.getShareAppMessage()
  },

  onShareTimeline: function () {
    return share.getShareTimeline()
  },
})

// 供冒烟测试（Node mock 环境）复用纯逻辑
module.exports = { termKey, todayStr, parseTime, buildTermOptions, buildTermDisplayOptions, buildExamRows }
