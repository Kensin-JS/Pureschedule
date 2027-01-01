// 设置与公选页面共用。自动规则只参与本次计算，不写入用户自设目标。
var sync = require('./sync.js')
var store = require('./local_store.js')
var plans = require('./plan_rules.js')

function positive(n) { return isFinite(n) && +n > 0 ? +n : 0 }
function fmt(n) {
  if (n == null || n === '' || !isFinite(n)) return ''
  return (+n).toFixed(2).replace(/(\.\d)0$/, '$1')
}
function percent(value, target) {
  if (!target || value == null) return 0
  return value >= target ? 100 : Math.min(99, Math.round(100 * value / target))
}

function passed(course) {
  var score = String(course.score == null ? '' : course.score).trim()
  if (/^\d+(\.\d+)?$/.test(score)) return +score >= 60
  if (score) return /^(优秀|优|良好|良|中等|中|及格|合格|通过|免修)$/.test(score)
  return positive(course.gp) > 0
}

// 无课程号时不凭同名合并，以免不同课程相互覆盖。
function credited(rows) {
  var seen = Object.create(null)
  return (rows || []).filter(function (c) {
    if (!c || !passed(c) || !positive(c.credit)) return false
    var key = String(c.courseCode || '').trim()
    if (key && seen[key]) return false
    if (key) seen[key] = true
    return true
  })
}

function sum(rows) {
  return Math.round(rows.reduce(function (n, c) { return n + positive(c.credit) }, 0) * 100) / 100
}

// 教务同时返回旧分类名和括号中的新分类，按完整模块匹配。
function category(name) {
  var label = String(name || '未分类').replace(/\s/g, '').replace(/（/g, '(').replace(/）/g, ')')
  if (/^(文学\(人文\)艺术|人文艺术|艺术)(类|类课程)?$/.test(label)) return '艺术类'
  var alias = /\(([^()]+类)\)$/.exec(label)
  return alias ? alias[1] : label
}

function requirements(rule, manual, rows) {
  var items = (rule && rule.modules || []).slice()
  Object.keys(manual || {}).forEach(function (label) {
    if (!positive(manual[label])) return
    items = items.filter(function (item) { return item.count || category(item.label) !== category(label) })
    items.push({ label: label, credit: +manual[label], manual: true })
  })
  return items.map(function (item) {
    var list = rows.filter(function (c) {
      var group = category(c.group)
      if (item.label === '其他模块合计') return group !== '未分类' && group !== '艺术类'
      return group === category(item.label)
    })
    var earned = item.count ? list.length : sum(list)
    var target = item.count || item.credit
    var display = item.count ? String : fmt
    return {
      label: item.label, unit: item.count ? '门' : '学分', manual: !!item.manual,
      earned: display(earned), target: display(target), remaining: display(Math.max(0, target - earned)),
      done: earned >= target, advisory: !!item.advisory, pct: percent(earned, target),
    }
  })
}

function calculate(local, targets, cp, courses, profileOverride) {
  var rawProfile = (local && local.schedule && local.schedule.profile) || {}
  var hasOverride = !!(profileOverride && typeof profileOverride === 'object'
    && (profileOverride.planVersion || profileOverride.grade || profileOverride.major || profileOverride.direction || profileOverride.campus))
  var profile = hasOverride ? {
    planVersion: profileOverride.planVersion || '',
    campus: profileOverride.campus || '',
    major: profileOverride.major || '',
    grade: profileOverride.grade || '',
    direction: profileOverride.direction || '',
  } : rawProfile
  targets = targets || {}
  cp = cp || {}
  var official = positive(cp.publicElectiveRequired)
  var rule = plans.match(profile, official)
  var sourceRows = courses || (local && local.gxk && local.gxk.courses)
  var rows = credited(sourceRows)
  var earned = sum(rows)
  var target = positive(targets.totalTarget) || official || positive(rule && rule.total)
  var planGrad = positive(rule && rule.gradTotal)
  var required = positive(cp.requiredTotal) || positive(targets.gradTotalTarget) || planGrad
  var grades = local && local.grades && local.grades.courses
  var grad = typeof cp.earnedTotal === 'number' && cp.earnedTotal >= 0 ? cp.earnedTotal : null
  var estimated = grad === null && !!(grades && grades.length)
  if (estimated) grad = sum(credited(grades))
  var known = Array.isArray(sourceRows)
  var notices = []
  if (!rule && local) notices.push(profile.major ? '未能唯一匹配培养方案，请核对教务要求或手动设置目标。' : '同步课表后可尝试匹配培养方案。')
  var partial = local && local.config && local.config.syncScope === 'current' && !local.config.historySyncedAt
  if (!known || partial || (local && local.degraded && local.degraded.grades)) notices.push('成绩未完整同步，请同步历史数据后核对。')
  if (rule && rows.some(function (c) { return category(c.group) === '艺术类' && c.group !== '艺术类' })) {
    notices.push('人文艺术大类按教务分组估算，艺术类认定请以教务为准。')
  }
  var modules = requirements(rule, targets.modules, rows)
  var inconsistent = rule && rule.modules.reduce(function (n, m) { return n + positive(m.credit) }, 0) > rule.total
  if (inconsistent) {
    modules = requirements(null, targets.modules, rows)
    notices.push('方案列出的模块最低学分之和高于总要求，暂不自动判定各模块，请向学院核实。')
  }
  if (rule && rows.some(function (c) { return category(c.group) === '未分类' })) {
    notices.push('未分类的课程只计入已获总学分，请核对模块归属。')
  }
  var progress = {
    hasGxkTarget: target > 0, gxkKnown: known, passedCount: rows.length,
    earnedGxk: known ? fmt(earned) : '—', gxkTarget: fmt(target || null),
    gxkSource: targets.totalTarget ? '本地目标' : official ? '教务方案' : rule ? rule.version + ' 版培养方案' : '',
    gxkPct: percent(earned, target), gxkRemaining: known ? fmt(Math.max(0, target - earned)) : '—',
    gxkDone: !inconsistent && target > 0 && earned >= target && modules.every(function (m) { return m.done }),
    requirements: modules, notice: notices.join(''),
    gradRequired: fmt(required || null), gradEarned: fmt(grad) || '—', estimated: estimated,
    gradSelected: fmt(cp.selectedTotal), gradSource: cp.requiredTotal ? cp.source || '教务方案' : positive(targets.gradTotalTarget) ? '本地目标' : planGrad ? rule.version + ' 版培养方案' : '',
    hasGradTarget: required > 0, hasGradProgress: required > 0 && grad !== null,
    gradPct: percent(grad, required), gradRemaining: required && grad !== null ? fmt(Math.max(0, required - grad)) : '—',
    hasCreditProgress: !!cp.source, innovationRequired: fmt(cp.innovationRequired), innovationEarned: fmt(cp.innovationEarned),
  }
  return {
    profile: profile,
    rawProfile: rawProfile,
    profileOverridden: hasOverride,
    rule: rule,
    progress: progress,
    hasData: !!local,
  }
}

function current(courses) {
  var ov = (store && typeof store.loadProfileOverride === 'function') ? store.loadProfileOverride() : null
  return calculate(sync.loadLocalData(), store.loadGxkTargets(), sync.loadCreditProgress(), courses, ov)
}

// 请求由 sync 负责换号保护。短时间内重复开页或请求失败时避免反复访问教务。
var lastVersion = -1
var lastAttempt = 0
var pending = null
function refresh() {
  var local = sync.loadLocalData()
  if (!local || !sync.loadSessionTicket()) return Promise.resolve(false)
  var cp = sync.loadCreditProgress()
  var fetched = cp && Date.parse(cp.fetchedAt)
  var now = Date.now()
  if (fetched && fetched >= Date.parse(local.syncedAt) && now - fetched < 86400000) return Promise.resolve(false)
  var version = sync.getDataVersion()
  if (lastVersion === version && pending) return pending
  if (lastVersion === version && now - lastAttempt < 60000) return Promise.resolve(false)
  lastVersion = version
  lastAttempt = now
  var request = sync.fetchCreditProgressViaTicket().then(function (r) { return !!(r && r.ok) }, function () { return false })
  pending = request
  return request.then(function (ok) {
    if (pending === request) pending = null
    return ok
  })
}

module.exports = { current: current, refresh: refresh, calculate: calculate, credited: credited, category: category }
