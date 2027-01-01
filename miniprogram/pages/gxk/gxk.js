// pages/gxk/gxk.js — 公选课页（按课程种类分类展示；数据来自代理或内置快照）
const app = getApp()
const snapshot = require('../../data/snapshot.js')
const sync = require('../../utils/sync.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')
var localStore = require('../../utils/local_store.js')

var academic = require('../../utils/academic.js')
var planRules = require('../../utils/plan_rules.js')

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

/** 自动匹配的专业信息（校区 · 专业 · 年级 · 方向），空项省略 */
function buildProfileText(profile) {
  if (!profile || typeof profile !== 'object') return ''
  var parts = []
  ;['campus', 'major', 'grade', 'direction'].forEach(function (k) {
    var v = profile[k]
    if (v === undefined || v === null) return
    var s = String(v).trim()
    if (s) parts.push(k === 'grade' && /^\d{4}$/.test(s) ? s + '级' : s)
  })
  return parts.join(' · ')
}

/** 培养方案规则摘要；rule 为 null 时返回 null，由页面显示「未匹配培养方案版本」 */
function buildRuleInfo(rule) {
  if (!rule || typeof rule !== 'object') return null
  var version = rule.version == null ? '' : String(rule.version).trim()
  var total = parseFloat(rule.total)
  return {
    version: version,
    badge: version ? version + ' 版培养方案' : '已匹配培养方案',
    note: rule.note ? String(rule.note) : '',
    source: rule.source ? String(rule.source) : '',
    total: (!isNaN(total) && total > 0) ? total : 0,
    totalText: (!isNaN(total) && total > 0) ? String(round1(total)) : '',
  }
}

/** requirements 渲染行：补齐「已达标 / 还差 X / 原则上还差 X」文案，不修改模型原始数据 */
function buildRequirementRows(list) {
  if (!Array.isArray(list)) return []
  var rows = []
  list.forEach(function (r, i) {
    if (!r || typeof r !== 'object') return
    var unit = r.unit === '门' ? '门' : '学分'
    var done = !!r.done
    var advisory = !!r.advisory
    var earnedText = r.earned == null || r.earned === '' ? '0' : String(r.earned)
    var targetText = r.target == null || r.target === '' ? '0' : String(r.target)
    var remainingText = r.remaining == null || r.remaining === '' ? '0' : String(r.remaining)
    var pct = Number(r.pct)
    pct = isNaN(pct) ? 0 : Math.max(0, Math.min(100, Math.round(pct)))
    var statusText
    if (done) statusText = '已达标'
    else if (advisory) statusText = '原则上还差 ' + remainingText + ' ' + unit
    else statusText = '还差 ' + remainingText + ' ' + unit
    rows.push({
      idx: 'req' + i,
      label: r.label ? String(r.label) : '未命名模块',
      earnedText: earnedText,
      targetText: targetText,
      unit: unit,
      remainingText: remainingText,
      done: done,
      advisory: advisory,
      manual: !!r.manual,
      pct: pct,
      statusText: statusText,
    })
  })
  return rows
}

/** 模块缺修摘要：硬性待补齐与「原则上」项分开计数，建议项未修不视为全部达标 */
function summarizeRequirements(rows) {
  if (!rows || !rows.length) return ''
  var pending = 0
  var advice = 0
  rows.forEach(function (r) {
    if (r.done) return
    if (r.advisory) advice += 1
    else pending += 1
  })
  if (!pending && !advice) return '各模块均已达标'
  var seg = []
  if (pending) seg.push(pending + ' 个模块待补齐')
  if (advice) seg.push(advice + ' 个建议模块待补齐')
  return seg.join(' · ')
}

/**
 * 共享学业模型视图。rawCourses 为页面数据里的原始公选课程数组；
 * 无原始列表（data 缺失）时传 undefined 交给模型按本地数据判断，绝不虚构空数组。
 */
function buildProgressView(rawCourses, baseStats) {
  var model = academic.current(rawCourses)
  var prog = model.progress
  var earned = prog.earnedGxk
  var creditText = (earned === undefined || earned === null || earned === '' || earned === '—') ? '—' : String(earned)
  var reqRows = buildRequirementRows(prog.requirements)
  return {
    hasModel: true,
    stats: {
      count: baseStats ? baseStats.count : 0,
      credit: creditText,
      passed: typeof prog.passedCount === 'number' ? prog.passedCount : 0,
    },
    progress: prog,
    requirements: reqRows,
    reqSummary: summarizeRequirements(reqRows),
    ruleInfo: buildRuleInfo(model.rule),
    profileText: buildProfileText(model.profile),
    notice: prog.notice ? String(prog.notice) : '',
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
    requirements: [], // 模块目标与缺修提醒（来自共享学业模型 requirements）
    reqSummary: '',
    ruleInfo: null, // 自动匹配的培养方案版本/说明/来源
    profileText: '', // 自动匹配的校区 · 专业 · 年级 · 方向
    notice: '', // 模型提示（未匹配、成绩未完整同步等）
    hasModel: false, // 是否由共享学业模型计算（旧模型兜底时为 false）
    fetchingProgress: false,
    showPlanModal: false,
    showTargetModal: false,
    profileOverridden: false,
    formGxkTarget: '',
    formGradTarget: '',
    profileForm: { planVersion: '2025', grade: '2024', campusId: 'main', campus: '湖光校区', major: '', direction: '' },
    planVersionOptions: planRules.VERSION_OPTIONS,
    gradeOptions: planRules.GRADE_OPTIONS,
    campusOptions: planRules.CAMPUS_OPTIONS,
    majorOptions: [],
    majorIndex: 0,
    directionOptions: [],
    profilePreviewText: '',
  },

  onLoad() {
    theme.applyPageTheme(this, 'gxk')
    this.loadGxk()
    this.autoRefreshProgress()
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
      this.autoRefreshProgress()
      return
    }
    if (this._rawCourses !== undefined) {
      this.refreshProgressOnly()
    }
  },

  loadGxk() {
    this._dataVersion = sync.getDataVersion()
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
      this._rawCourses = null
      this.setData({
        loading: false,
        error: '暂无数据，请登录后同步',
        sourceBadge: '',
        stats: { count: 0, credit: '0.0' },
        groups: [],
        progress: null,
        requirements: [],
        reqSummary: '',
        ruleInfo: null,
        profileText: '',
        notice: '',
        hasModel: false,
      })
      return
    }
    const d = data
    const hasCourseList = Array.isArray(d.courses)
    const courses = hasCourseList ? d.courses : []
    // 原始公选课程数组保存在实例字段（不进 setData）：刷新目标/拉取学分后仍用它重算
    this._rawCourses = hasCourseList ? courses.slice() : null
    const groups = buildGroups(courses).map(function (g) {
      return { key: g.key || '', label: g.label || '', courses: buildCourseRows(g.courses) }
    })
    const view = buildProgressView(this._rawCourses, { count: validCourses(courses).length })
    this.setData(Object.assign(view, {
      loading: false, error: '', sourceBadge: badge || '', groups: groups, hasModel: true,
    }))
  },

  autoRefreshProgress: function () {
    var that = this
    academic.refresh().then(function (updated) {
      if (updated && that._dataVersion === sync.getDataVersion()) that.refreshProgressOnly()
    })
  },

  refreshProgressOnly: function () {
    if (this._dataVersion !== undefined && this._dataVersion !== sync.getDataVersion()) {
      this._dataVersion = sync.getDataVersion()
      this.loadGxk()
      return
    }
    this.setData(buildProgressView(this._rawCourses, this.data.stats))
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

  buildPlanPickerState: function (seed) {
    var grade = String((seed && seed.grade) || '').replace(/级$/, '')
    if (planRules.GRADE_OPTIONS.indexOf(grade) < 0) grade = '2024'
    var planVersion = (seed && (seed.planVersion === '2021' || seed.planVersion === '2025'))
      ? seed.planVersion
      : planRules.defaultVersionForGrade(grade)
    var campusId = (seed && (seed.campusId === 'main' || seed.campusId === 'yangjiang'))
      ? seed.campusId
      : planRules.campusIdOf(seed && seed.campus)
    var campus = planRules.campusValueOf(campusId)
    var majors = planRules.listMajors(planVersion, campusId)
    var major = String((seed && seed.major) || '').trim()
    var majorIndex = majors.indexOf(major)
    if (majorIndex < 0) {
      majorIndex = 0
      major = majors.length ? majors[0] : ''
    }
    var dirs = planRules.listDirections(planVersion, campusId, major)
    var rawDir = String((seed && seed.direction) || '').trim()
    var direction = ''
    var i
    if (dirs.length > 0) {
      var hit = false
      for (i = 0; i < dirs.length; i++) {
        if (dirs[i].value === rawDir) { direction = dirs[i].value; hit = true; break }
      }
      if (!hit && rawDir && rawDir.indexOf('非') !== 0) {
        for (i = 0; i < dirs.length; i++) {
          if (dirs[i].value && rawDir.indexOf(dirs[i].value) >= 0) { direction = dirs[i].value; hit = true; break }
        }
      }
      if (!hit) direction = dirs[0].value
    }
    var form = {
      planVersion: planVersion,
      grade: grade,
      campusId: campusId,
      campus: campus,
      major: major,
      direction: direction,
    }
    var cp = sync.loadCreditProgress()
    var official = (cp && typeof cp.publicElectiveRequired === 'number') ? cp.publicElectiveRequired : 0
    var matched = planRules.match(form, official)
    var previewText = matched
      ? (matched.version + ' 版方案 · 毕业 ' + (matched.gradTotal || '—') + ' 学分 · 公选 ' + matched.total + ' 学分')
      : '该组合存在多套学分口径或暂无对应方案，保存后将结合教务要求判定'
    return {
      profileForm: form,
      majorOptions: majors,
      majorIndex: majorIndex,
      directionOptions: dirs,
      profilePreviewText: previewText,
    }
  },

  openPlanModal: function () {
    var model = academic.current(this._rawCourses)
    var profile = (model && model.profile) || {}
    var rule = (model && model.rule) || null
    var pickerState = this.buildPlanPickerState({
      planVersion: profile.planVersion || (rule ? rule.version : ''),
      grade: profile.grade,
      campus: profile.campus,
      major: profile.major,
      direction: profile.direction,
    })
    this.setData(Object.assign(pickerState, {
      showPlanModal: true,
      profileOverridden: !!(model && model.profileOverridden),
    }))
  },

  onOpenPlanModal: function () {
    this.openPlanModal()
  },

  onOpenTargetModal: function () {
    var targets = localStore.loadGxkTargets()
    this.setData({
      showTargetModal: true,
      formGxkTarget: targets.totalTarget > 0 ? String(targets.totalTarget) : '',
      formGradTarget: targets.gradTotalTarget > 0 ? String(targets.gradTotalTarget) : '',
    })
  },

  onCloseTargetModal: function () {
    this.setData({ showTargetModal: false })
  },

  onGxkTargetInput: function (e) {
    this.setData({ formGxkTarget: (e && e.detail && e.detail.value) || '' })
  },

  onGradTargetInput: function (e) {
    this.setData({ formGradTarget: (e && e.detail && e.detail.value) || '' })
  },

  onSaveTargets: function () {
    if (!localStore.saveGxkTargets({
      totalTarget: this.data.formGxkTarget,
      gradTotalTarget: this.data.formGradTarget,
    })) return wx.showToast({ title: '目标保存失败，请检查存储空间', icon: 'none' })
    this.setData({ showTargetModal: false })
    this.refreshProgressOnly()
    wx.showToast({ title: '目标已保存', icon: 'success' })
  },

  onSelectGrade: function (e) {
    var grade = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.grade
    if (!grade) return
    var cur = this.data.profileForm || {}
    this.setData(this.buildPlanPickerState({
      planVersion: planRules.defaultVersionForGrade(grade),
      grade: grade,
      campusId: cur.campusId,
      major: cur.major,
      direction: cur.direction,
    }))
  },

  onSelectPlanVersion: function (e) {
    var ver = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.version
    if (!ver) return
    var cur = this.data.profileForm || {}
    this.setData(this.buildPlanPickerState({
      planVersion: ver,
      grade: cur.grade,
      campusId: cur.campusId,
      major: cur.major,
      direction: cur.direction,
    }))
  },

  onSelectCampus: function (e) {
    var cid = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.campus
    if (!cid) return
    var cur = this.data.profileForm || {}
    this.setData(this.buildPlanPickerState({
      planVersion: cur.planVersion,
      grade: cur.grade,
      campusId: cid,
      major: cur.major,
      direction: cur.direction,
    }))
  },

  onSelectMajor: function (e) {
    var idx = parseInt(e && e.detail && e.detail.value, 10)
    var majors = this.data.majorOptions || []
    if (isNaN(idx) || idx < 0 || idx >= majors.length) return
    var cur = this.data.profileForm || {}
    this.setData(this.buildPlanPickerState({
      planVersion: cur.planVersion,
      grade: cur.grade,
      campusId: cur.campusId,
      major: majors[idx],
      direction: '',
    }))
  },

  onSelectDirection: function (e) {
    var dir = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.dir
    if (dir === undefined || dir === null) return
    var cur = this.data.profileForm || {}
    this.setData(this.buildPlanPickerState({
      planVersion: cur.planVersion,
      grade: cur.grade,
      campusId: cur.campusId,
      major: cur.major,
      direction: String(dir),
    }))
  },

  onResetPlanOverride: function () {
    localStore.clearProfileOverride()
    this.setData({ showPlanModal: false, profileOverridden: false })
    this.refreshProgressOnly()
    wx.showToast({ title: '已恢复自动识别', icon: 'success' })
  },

  onClosePlanModal: function () {
    this.setData({ showPlanModal: false })
  },

  onSavePlan: function () {
    var form = this.data.profileForm || {}
    if (!localStore.saveProfileOverride({
      planVersion: form.planVersion || '',
      grade: form.grade || '',
      major: form.major || '',
      direction: form.direction || '',
      campus: form.campus || '',
    })) return wx.showToast({ title: '保存失败，请检查存储空间', icon: 'none' })
    this.setData({ showPlanModal: false, profileOverridden: true })
    this.refreshProgressOnly()
    wx.showToast({ title: '已更新培养方案', icon: 'success' })
  },

  noop: function () {},

  onRetry() {
    this.loadGxk()
  },

  /* 同步公选课：小程序内登录教务直抓（未登录引导去登录页） */
  onSyncGxk() {
    // runSyncFlow 在用户取消/失败时 reject，兜底吞掉避免未处理的 Promise 拒绝
    sync.runSyncFlow(this, '公选课', () => {
      this.loadGxk()
      this.autoRefreshProgress()
    }).catch(function () {})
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
  buildCourseRows: buildCourseRows,
  buildProfileText: buildProfileText,
  buildRuleInfo: buildRuleInfo,
  buildRequirementRows: buildRequirementRows,
  summarizeRequirements: summarizeRequirements,
  buildProgressView: buildProgressView,
}
