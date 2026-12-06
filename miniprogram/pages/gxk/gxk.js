// pages/gxk/gxk.js — 公选课页（按课程种类分类展示；数据来自代理或内置快照）
const app = getApp()
const snapshot = require('../../data/snapshot.js')
const sync = require('../../utils/sync.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')

/** 课程种类 key：group 字段（如"信息技术及应用类(大数据及信息技术类)"），空归为"未分类" */
function groupKey(c) {
  return (c && c.group) || '未分类'
}

/** 过滤 null/undefined 等非对象脏条目：既不崩溃，也不渲染幻影行 */
function validCourses(courses) {
  return (courses || []).filter(function (c) { return c && typeof c === 'object' })
}

/** 按种类分组并排序（按组内课程数降序，同数按名称）：[{key,label,courses:[...]}, ...] */
function buildGroups(courses) {
  const map = {}
  const keys = []
  validCourses(courses).forEach((c) => {
    const k = groupKey(c)
    if (!map[k]) {
      map[k] = []
      keys.push(k)
    }
    map[k].push(c)
  })
  keys.sort(function (a, b) {
    const d = map[b].length - map[a].length
    if (d !== 0) return d
    return a < b ? -1 : a > b ? 1 : 0
  })
  return keys.map(function (k) {
    return { key: k, label: k, courses: map[k] }
  })
}

/** 顶部统计：门数 / 总学分（1位小数） */
function buildStats(courses) {
  const list = validCourses(courses)
  let totalCredit = 0
  list.forEach(function (c) {
    const credit = parseFloat(c.credit)
    if (isNaN(credit) || credit <= 0) return
    totalCredit += credit
  })
  return {
    count: list.length,
    credit: totalCredit.toFixed(1),
  }
}

/** 单门课程展示行（保留全名，分数/学分兜底） */
function buildCourseRows(courses) {
  return validCourses(courses).map(function (c, i) {
    return {
      idx: 'c' + i,
      name: (c && c.courseName) || '未知课程',
      group: (c && c.group) || '',
      score: c && c.score != null && c.score !== '' ? String(c.score) : '—',
      credit: c && c.credit != null && c.credit !== '' ? String(c.credit) : '—',
    }
  })
}

Page({
  data: {
    loading: true,
    error: '',
    sourceBadge: '', // 数据来源提示（离线快照时非空）
    stats: { count: 0, credit: '0.0' },
    groups: [], // [{key,label,courses:[{name,group,score,credit}]}]
  },

  onLoad() {
    theme.applyPageTheme(this, 'gxk')
    this.loadGxk()
  },

  /** 从登录页云同步返回后自动重载（比对 sync.getDataVersion，见 sync.js 注释） */
  onShow() {
    theme.applyPageTheme(this, 'gxk')
    if (this._dataVersion === undefined) {
      this._dataVersion = sync.getDataVersion()
      return
    }
    if (this._dataVersion !== sync.getDataVersion()) {
      this._dataVersion = sync.getDataVersion()
      this.loadGxk()
    }
  },

  loadGxk() {
    // 缓存优先：localData → 代理 /api/gxk（开发调试）→ 内置快照兜底
    this.setData({ loading: true, error: '' })
    const that = this
    sync.loadDataFor(this, 'gxk', (page, data, badge) => {
      that.applyGxkData(data, badge)
    }).catch(() => {
      that.setData({ loading: false, error: '暂无可用数据' })
    })
  },

  /** 统一处理公选课数据（来自缓存、云函数或空快照），badge 非空时页面显示数据来源提示 */
  applyGxkData(data, badge) {
    if (!data) {
      this.setData({
        loading: false,
        error: '暂无数据，请登录后同步',
        sourceBadge: '',
        stats: { count: 0, credit: '0.0' },
        groups: [],
      })
      return
    }
    const d = data
    const courses = Array.isArray(d.courses) ? d.courses : []
    const groups = buildGroups(courses).map(function (g) {
      return { key: g.key || '', label: g.label || '', courses: buildCourseRows(g.courses) }
    })
    this.setData({
      loading: false,
      sourceBadge: badge || '',
      stats: buildStats(courses),
      groups,
    })
  },

  onRetry() {
    this.loadGxk()
  },

  /* 同步公选课：小程序内登录教务直抓（未登录引导去登录页） */
  onSyncGxk() {
    // runSyncFlow 在用户取消/失败时 reject，兜底吞掉避免未处理的 Promise 拒绝
    sync.runSyncFlow(this, '公选课', () => this.loadGxk()).catch(function () {})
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
module.exports = { groupKey, buildGroups, buildStats, buildCourseRows }
