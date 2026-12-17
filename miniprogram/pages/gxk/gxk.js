// pages/gxk/gxk.js — 公选课页（按课程种类分类展示；数据来自代理或内置快照）
const app = getApp()
const snapshot = require('../../data/snapshot.js')
const sync = require('../../utils/sync.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')
var localStore = require('../../utils/local_store.js')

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

function round1(n) {
  return Math.round(n * 10) / 10
}

function sumPassedCreditsFromGrades(gradesData) {
  var courses = (gradesData && Array.isArray(gradesData.courses)) ? gradesData.courses : []
  var total = 0
  var i
  for (i = 0; i < courses.length; i++) {
    var c = courses[i]
    if (!c) continue
    var cr = parseFloat(c.credit)
    if (isNaN(cr) || cr <= 0) continue
    var sc = String(c.score || '').trim()
    var sn = parseFloat(sc)
    var gp = parseFloat(c.gp)
    var passed = (!isNaN(sn) && sn >= 60)
      || (!isNaN(gp) && gp > 0)
      || /^(?:优秀|良好|中等|及格|合格|通过)$/.test(sc)
    if (passed) total += cr
  }
  return round1(total)
}

/** 计算公选目标进度与学业总学分进度（N255076 在线数据 + 本地手动目标双层兜底） */
function buildGxkProgress(stats, groups, targets, creditProgress, gradesData) {
  var t = targets || { totalTarget: 0, gradTotalTarget: 0, modules: {} }
  var cp = creditProgress || null
  var earnedGxk = parseFloat(stats && stats.credit) || 0

  var gxkTarget = 0
  var gxkSource = ''
  if (t.totalTarget > 0) {
    gxkTarget = t.totalTarget
    gxkSource = '本地目标'
  } else if (cp && typeof cp.publicElectiveRequired === 'number' && cp.publicElectiveRequired > 0) {
    gxkTarget = cp.publicElectiveRequired
    gxkSource = '教务方案'
  }
  var gxkPct = gxkTarget > 0 ? Math.min(100, Math.round((earnedGxk / gxkTarget) * 100)) : 0
  var gxkRemaining = gxkTarget > 0 ? Math.max(0, round1(gxkTarget - earnedGxk)) : 0

  var modMap = (t && t.modules) || {}
  var groupProgress = (groups || []).map(function (g) {
    var modEarned = 0
    ;(g.courses || []).forEach(function (c) {
      var cr = parseFloat(c.credit)
      if (!isNaN(cr) && cr > 0) modEarned += cr
    })
    modEarned = round1(modEarned)
    var modTarget = modMap[g.label] || 0
    var modPct = modTarget > 0 ? Math.min(100, Math.round((modEarned / modTarget) * 100)) : 0
    return {
      key: g.key,
      label: g.label,
      courses: g.courses,
      earned: modEarned.toFixed(1),
      target: modTarget > 0 ? modTarget.toFixed(1) : '',
      pct: modPct,
      hasTarget: modTarget > 0,
      done: modTarget > 0 && modEarned >= modTarget,
    }
  })

  var gradRequired = 0
  var gradSource = ''
  if (cp && typeof cp.requiredTotal === 'number' && cp.requiredTotal > 0) {
    gradRequired = cp.requiredTotal
    gradSource = cp.source || 'N255076'
  } else if (t.gradTotalTarget > 0) {
    gradRequired = t.gradTotalTarget
    gradSource = '本地目标'
  }

  var gradEarned = null
  if (cp && typeof cp.earnedTotal === 'number' && cp.earnedTotal >= 0) {
    gradEarned = cp.earnedTotal
  } else if (gradesData && Array.isArray(gradesData.courses) && gradesData.courses.length > 0) {
    gradEarned = sumPassedCreditsFromGrades(gradesData)
  }

  var gradPct = (gradRequired > 0 && gradEarned !== null)
    ? Math.min(100, Math.round((gradEarned / gradRequired) * 100))
    : 0
  var gradRemaining = (gradRequired > 0 && gradEarned !== null)
    ? Math.max(0, round1(gradRequired - gradEarned))
    : 0

  return {
    earnedGxk: earnedGxk.toFixed(1),
    gxkTarget: gxkTarget > 0 ? gxkTarget.toFixed(1) : '',
    hasGxkTarget: gxkTarget > 0,
    gxkSource: gxkSource,
    gxkPct: gxkPct,
    gxkRemaining: gxkRemaining.toFixed(1),
    gxkDone: gxkTarget > 0 && earnedGxk >= gxkTarget,
    groups: groupProgress,
    gradRequired: gradRequired > 0 ? gradRequired.toFixed(1) : '',
    gradEarned: gradEarned !== null ? gradEarned.toFixed(1) : '—',
    gradSelected: (cp && typeof cp.selectedTotal === 'number') ? cp.selectedTotal.toFixed(1) : '',
    hasGradTarget: gradRequired > 0,
    gradSource: gradSource,
    gradPct: gradPct,
    gradRemaining: gradRemaining.toFixed(1),
    hasCreditProgress: !!(cp && typeof cp.source === 'string'),
    innovationRequired: (cp && typeof cp.innovationRequired === 'number') ? cp.innovationRequired.toFixed(1) : '',
    innovationEarned: (cp && typeof cp.innovationEarned === 'number') ? cp.innovationEarned.toFixed(1) : '',
  }
}

Page({
  data: {
    loading: true,
    error: '',
    sourceBadge: '', // 数据来源提示（离线快照时非空）
    stats: { count: 0, credit: '0.0' },
    groups: [], // [{key,label,courses:[{name,group,score,credit}]}]
    progress: null,
    fetchingProgress: false,
    showTargetModal: false,
    formGxkTarget: '',
    formGradTarget: '',
    formModuleTargets: [],
  },

  onLoad() {
    theme.applyPageTheme(this, 'gxk')
    this.loadGxk()
    if (!sync.loadCreditProgress() && sync.loadSessionTicket()) {
      this.silentFetchCreditProgress()
    }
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
    const stats = buildStats(courses)
    const rawGroups = buildGroups(courses).map(function (g) {
      return { key: g.key || '', label: g.label || '', courses: buildCourseRows(g.courses) }
    })
    const targets = localStore.loadGxkTargets()
    const cp = sync.loadCreditProgress()
    const localData = sync.loadLocalData()
    const gradesData = (localData && localData.grades) || null
    const prog = buildGxkProgress(stats, rawGroups, targets, cp, gradesData)
    var displayGroups = prog.groups
    delete prog.groups
    this.setData({
      loading: false,
      sourceBadge: badge || '',
      stats: stats,
      groups: displayGroups,
      progress: prog,
    })
  },

  refreshProgressOnly: function () {
    var targets = localStore.loadGxkTargets()
    var cp = sync.loadCreditProgress()
    var localData = sync.loadLocalData()
    var gradesData = (localData && localData.grades) || null
    var prog = buildGxkProgress(this.data.stats, this.data.groups, targets, cp, gradesData)
    var displayGroups = prog.groups
    delete prog.groups
    this.setData({
      groups: displayGroups,
      progress: prog,
    })
  },

  silentFetchCreditProgress: function () {
    var that = this
    sync.fetchCreditProgressViaTicket().then(function (r) {
      if (r && r.ok) that.refreshProgressOnly()
    }).catch(function () {})
  },

  onFetchCreditProgress: function () {
    var that = this
    if (that.data.fetchingProgress) return
    that.setData({ fetchingProgress: true })
    sync.fetchCreditProgressViaTicket().then(function (r) {
      that.setData({ fetchingProgress: false })
      if (r && r.ok) {
        that.refreshProgressOnly()
        wx.showToast({ title: '已更新培养方案学分', icon: 'success' })
        return
      }
      if (r && (r.needLogin || r.code === 1002)) {
        wx.showModal({
          title: '登录态已过期',
          content: '需要重新登录教务以拉取 N255076 培养方案学分。',
          confirmText: '去登录',
          cancelText: '取消',
          success: function (res) {
            if (res && res.confirm) {
              wx.navigateTo({
                url: '/pages/login/login',
                fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
              })
            }
          },
          fail: function () { wx.showToast({ title: '请先登录后重试', icon: 'none' }) },
        })
        return
      }
      if (r && r.diag) {
        console.warn('[gxk] creditProgress diag:', JSON.stringify(r.diag))
      }
      if (r && r.needDeploy) {
        wx.showModal({
          title: '需更新云函数',
          content: '云端 getSchedule 尚未更新部署，请在微信开发者工具右键 cloudfunctions/getSchedule 上传并部署。',
          showCancel: false,
          confirmText: '知道了',
          fail: function () { wx.showToast({ title: '请先上传部署云函数', icon: 'none' }) },
        })
        return
      }
      wx.showToast({ title: (r && r.msg) || '获取失败', icon: 'none' })
    }).catch(function () {
      that.setData({ fetchingProgress: false })
      wx.showToast({ title: '获取失败，请重试', icon: 'none' })
    })
  },

  onOpenTargetModal: function () {
    var targets = localStore.loadGxkTargets()
    var mods = (this.data.groups || []).map(function (g) {
      var val = (targets.modules && targets.modules[g.label]) ? String(targets.modules[g.label]) : ''
      return { label: g.label, value: val }
    })
    this.setData({
      showTargetModal: true,
      formGxkTarget: targets.totalTarget > 0 ? String(targets.totalTarget) : '',
      formGradTarget: targets.gradTotalTarget > 0 ? String(targets.gradTotalTarget) : '',
      formModuleTargets: mods,
    })
  },

  onCloseTargetModal: function () {
    this.setData({ showTargetModal: false })
  },

  onGxkTargetInput: function (e) { this.setData({ formGxkTarget: (e && e.detail && e.detail.value) || '' }) },
  onGradTargetInput: function (e) { this.setData({ formGradTarget: (e && e.detail && e.detail.value) || '' }) },
  onModuleTargetInput: function (e) {
    var idx = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.idx
    if (idx === undefined || idx === null) return
    var val = (e && e.detail && e.detail.value) || ''
    var key = 'formModuleTargets[' + idx + '].value'
    var patch = {}
    patch[key] = val
    this.setData(patch)
  },

  onSaveTargets: function () {
    var modules = {}
    ;(this.data.formModuleTargets || []).forEach(function (m) {
      var n = parseFloat(m.value)
      if (m.label && !isNaN(n) && n > 0) modules[m.label] = n
    })
    if (!localStore.saveGxkTargets({
      totalTarget: this.data.formGxkTarget,
      gradTotalTarget: this.data.formGradTarget,
      modules: modules,
    })) return wx.showToast({ title: '目标保存失败，请检查存储空间', icon: 'none' })
    this.setData({ showTargetModal: false })
    this.refreshProgressOnly()
    wx.showToast({ title: '目标已保存', icon: 'success' })
  },

  noop: function () {},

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
module.exports = {
  groupKey: groupKey,
  buildGroups: buildGroups,
  buildStats: buildStats,
  buildCourseRows: buildCourseRows,
  buildGxkProgress: buildGxkProgress,
  sumPassedCreditsFromGrades: sumPassedCreditsFromGrades,
}
