'use strict'
/**
 * 公选（通识教育选修）规则匹配。
 *
 * match(profile, officialTotal) -> rule | null
 *   profile: { campus, major, grade, direction }，全部为字符串；grade 为四位入学年。
 *   officialTotal: 教务返回的公选要求数字，未知时为 0。
 *
 * 返回：
 *   {
 *     version: '2021' | '2025',
 *     total: number,
 *     modules: [{ label, credit } | { label, count, advisory? }],
 *     note: string,
 *     source: string
 *   }
 * 无唯一可信规则时返回 null。
 *
 * 约定：
 *   - modules 中 credit 表示最低学分，count 表示最低门数；
 *   - advisory: true 保留原文的“原则上”限定，页面将这类提醒单独标注；
 *   - 原文同一处出现多个总学分候选时，只有教务目标能唯一命中才返回，否则 null；
 *   - 2021 版与 2025 版同时适用于某年级（如阳江校区部分专业）时，同样用教务目标消歧。
 */

var data = require('./plan_data.js')
var RULES = data && Array.isArray(data.rules) ? data.rules : []

// 方向关键词的等价说法。只用于识别用户画像里的方向/大类名称。
var SELECTOR_ALIASES = {
  '卓越': ['试点班'],
  '养殖产业班': ['产业班'],
  '智慧渔业': ['创新班'],
  '中外合作': ['中外'],
  '海洋药学': [],
  'ACCA': ['国际注会'],
  'CFA': [],
  '海上': [],
  '陆上': [],
}

function text(value) {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && isFinite(value)) return String(value)
  return ''
}

function compact(value) {
  return text(value)
    .replace(/\s+/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/＋/g, '+')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
}

function campusFromText(value) {
  var s = text(value)
  if (!s) return ''
  if (s.indexOf('阳江') >= 0) return 'yangjiang'
  return campusFromTokens([s])
}

function campusFromTokens(tokens) {
  var i
  for (i = 0; i < tokens.length; i++) {
    var t = tokens[i]
    if (t.indexOf('阳江') >= 0) return 'yangjiang'
    if (/湛江|湖光|海滨|霞山|麻章|主校区/.test(t)) return 'main'
  }
  return ''
}

function parseMajor(raw) {
  var s = compact(raw)
  var tokens = []
  var base = s.replace(/\(([^()]*)\)/g, function (_, inner) {
    tokens.push(inner)
    return ''
  })
  base = base.replace(/专业$/, '')
  return { base: base, tokens: tokens, raw: s }
}

function officialValue(value) {
  if (typeof value === 'number' && isFinite(value) && value > 0) return value
  if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    var n = parseFloat(value)
    if (isFinite(n) && n > 0) return n
  }
  return 0
}

function formatNumber(value) {
  return String(Math.round(value * 100) / 100)
}

function moduleSignature(modules) {
  var parts = []
  var i
  for (i = 0; i < modules.length; i++) {
    var m = modules[i]
    var bits = m.label + ':'
    if (m.credit !== undefined && m.credit !== null) bits += 'c' + m.credit
    else if (m.count !== undefined && m.count !== null) bits += 'n' + m.count
    if (m.advisory) bits += 'a'
    parts.push(bits)
  }
  return parts.join(',')
}

function ruleSignature(version, total, modules) {
  return version + '|' + total + '|' + moduleSignature(modules)
}

function hasSelectors(rule) {
  return (rule.directionSelectors && rule.directionSelectors.length > 0)
    || (rule.trackSelectors && rule.trackSelectors.length > 0)
}

function selectorHit(selector, desired) {
  var candidates = [selector].concat(SELECTOR_ALIASES[selector] || [])
  var i, idx, prev
  for (i = 0; i < candidates.length; i++) {
    var word = String(candidates[i]).toUpperCase()
    if (!word) continue
    idx = desired.indexOf(word)
    while (idx >= 0) {
      prev = idx > 0 ? desired.charAt(idx - 1) : ''
      if (prev !== '非' && prev !== '无' && prev !== '不') return true
      idx = desired.indexOf(word, idx + word.length)
    }
  }
  return false
}

function anySelectorHit(rule, desired) {
  var lists = [rule.directionSelectors || [], rule.trackSelectors || []]
  var i, j
  for (i = 0; i < lists.length; i++) {
    for (j = 0; j < lists[i].length; j++) {
      if (selectorHit(lists[i][j], desired)) return true
    }
  }
  return false
}

function majorMatches(rule, base) {
  if (compact(rule.major) === base) return true
  if (rule.majorAliases) {
    var i
    for (i = 0; i < rule.majorAliases.length; i++) {
      if (compact(rule.majorAliases[i]) === base) return true
    }
  }
  if (rule.majorBase && compact(rule.majorBase) === base) return true
  return false
}

function candidateTotals(rule) {
  var list = [rule.total]
  var i
  if (rule.altTotals) {
    for (i = 0; i < rule.altTotals.length; i++) {
      if (list.indexOf(rule.altTotals[i]) < 0) list.push(rule.altTotals[i])
    }
  }
  return list
}

/**
 * 在一个版本内按方向挑选方案：
 *   1. 方向命中某个卓越/中外合作/海上等限定方案时，只用限定方案；
 *   2. 否则优先普通方案；
 *   3. 只有分方向方案（如轮机工程海上/陆上）且没有普通方案时，全部方向方案一起候选。
 * 特例：生物科学+海洋药学等“大类招生”方案用 majorBase 挂到基础专业下，
 * 只有方向/专业名中确实出现该关键词时才进入第 1 步。
 */
function selectWithinVersion(records, desired) {
  var matched = []
  var generic = []
  var tracks = []
  var i
  for (i = 0; i < records.length; i++) {
    var rule = records[i]
    if (hasSelectors(rule)) {
      if (anySelectorHit(rule, desired)) matched.push(rule)
      if (rule.trackSelectors && rule.trackSelectors.length > 0) tracks.push(rule)
    } else {
      generic.push(rule)
    }
  }
  if (matched.length > 0) return matched
  if (generic.length > 0) return generic
  return tracks
}

function cloneModules(modules) {
  var out = []
  var i
  for (i = 0; i < modules.length; i++) {
    var m = modules[i]
    var copy = { label: m.label }
    if (m.credit !== undefined) copy.credit = m.credit
    else if (m.count !== undefined) copy.count = m.count
    if (m.advisory) copy.advisory = true
    out.push(copy)
  }
  return out
}

function uniquePush(list, value) {
  if (value && list.indexOf(value) < 0) list.push(value)
}

function match(profile, officialTotal) {
  if (!profile || typeof profile !== 'object') return null

  var majorValue = text(profile.major)
  if (!majorValue) return null

  var explicitVersion = text(profile.planVersion)
  if (explicitVersion !== '2021' && explicitVersion !== '2025') explicitVersion = ''

  var gradeText = text(profile.grade).replace(/级$/, '')
  var hasValidGrade = /^\d{4}$/.test(gradeText)
  if (!hasValidGrade && !explicitVersion) return null
  var grade = hasValidGrade ? parseInt(gradeText, 10) : 0

  var major = parseMajor(majorValue)
  if (!major.base) return null

  var campusValue = campusFromText(profile.campus)
  var campusHint = campusFromTokens(major.tokens)
  if (campusValue && campusHint && campusValue !== campusHint) return null
  var campus = campusValue || campusHint

  var direction = compact(profile.direction)
  var desired = (direction + ' ' + major.tokens.join(' ') + ' ' + major.raw).toUpperCase()

  var official = officialValue(officialTotal)

  var byVersion = { '2021': [], '2025': [] }
  var byVersionLoose = { '2021': [], '2025': [] }
  var i, j
  for (i = 0; i < RULES.length; i++) {
    var rule = RULES[i]
    var versions = byVersion[rule.version]
    if (!versions) continue
    if (explicitVersion && rule.version !== explicitVersion) continue
    if (campus && rule.campus !== campus) continue
    if (!majorMatches(rule, major.base)) continue
    if (hasValidGrade && rule.grades.indexOf(grade) >= 0) {
      versions.push(rule)
    } else if (explicitVersion) {
      byVersionLoose[rule.version].push(rule)
    }
  }
  if (explicitVersion && byVersion[explicitVersion].length === 0) {
    byVersion[explicitVersion] = byVersionLoose[explicitVersion]
  }

  var selected = []
  selected = selected.concat(selectWithinVersion(byVersion['2021'], desired))
  selected = selected.concat(selectWithinVersion(byVersion['2025'], desired))
  if (selected.length === 0) return null

  var instances = []
  for (i = 0; i < selected.length; i++) {
    var totals = candidateTotals(selected[i])
    for (j = 0; j < totals.length; j++) {
      instances.push({ rule: selected[i], total: totals[j] })
    }
  }

  var allSignatures = {}
  var allSignatureList = []
  var versionSet = {}
  for (i = 0; i < instances.length; i++) {
    var inst = instances[i]
    var sig = ruleSignature(inst.rule.version, inst.total, inst.rule.modules)
    if (!allSignatures[sig]) {
      allSignatures[sig] = true
      allSignatureList.push(sig)
    }
    versionSet[inst.rule.version] = true
  }

  var filtered = instances
  if (official > 0) {
    filtered = []
    for (i = 0; i < instances.length; i++) {
      if (instances[i].total === official) filtered.push(instances[i])
    }
  }
  if (filtered.length === 0) return null

  var finalSignatures = {}
  var finalSignatureList = []
  for (i = 0; i < filtered.length; i++) {
    var f = filtered[i]
    var fsig = ruleSignature(f.rule.version, f.total, f.rule.modules)
    if (!finalSignatures[fsig]) {
      finalSignatures[fsig] = true
      finalSignatureList.push(fsig)
    }
  }
  if (finalSignatureList.length !== 1) return null

  // 官方目标未给：仍要求原文本身唯一，不能替用户猜。
  if (official === 0 && allSignatureList.length !== 1) return null

  var chosenSig = finalSignatureList[0]
  var chosenInstances = []
  for (i = 0; i < filtered.length; i++) {
    var fi = filtered[i]
    if (ruleSignature(fi.rule.version, fi.total, fi.rule.modules) === chosenSig) {
      chosenInstances.push(fi)
    }
  }
  if (chosenInstances.length === 0) return null

  var first = chosenInstances[0]
  var notes = []
  var sources = []
  var gradTotals = []
  for (i = 0; i < chosenInstances.length; i++) {
    var noteParts = String(chosenInstances[i].rule.note || '').split('；')
    for (var n = 0; n < noteParts.length; n++) uniquePush(notes, noteParts[n])
    uniquePush(sources, chosenInstances[i].rule.source)
    var gt = chosenInstances[i].rule.gradTotal
    if (typeof gt === 'number' && isFinite(gt) && gt > 0 && gradTotals.indexOf(gt) < 0) {
      gradTotals.push(gt)
    }
  }

  // 仅在“官方目标确实消除了歧义”时补充说明，避免把无冲突规则说成冲突。
  var neededOfficial = allSignatureList.length > 1
  if (neededOfficial && official > 0) {
    var versions = []
    Object.keys(versionSet).forEach(function (v) { versions.push(v) })
    versions.sort()
    var resolution = versions.length > 1
      ? '同一专业/年级同时存在' + versions.join('与') + '版方案，已按教务公选目标' + formatNumber(official) + '认定'
      : '原文存在多个候选学分，已按教务公选目标' + formatNumber(official) + '认定'
    uniquePush(notes, resolution)
  }

  var result = {
    version: first.rule.version,
    total: first.total,
    modules: cloneModules(first.rule.modules),
    note: notes.join('；'),
    source: sources.join('；'),
  }
  if (gradTotals.length === 1) result.gradTotal = gradTotals[0]
  return result
}

var VERSION_OPTIONS = [
  { id: '2021', label: '2021 版方案', desc: '2022–2024 级' },
  { id: '2025', label: '2025 版方案', desc: '2025–2028 级' },
]

var GRADE_OPTIONS = ['2022', '2023', '2024', '2025', '2026', '2027', '2028']

var CAMPUS_OPTIONS = [
  { id: 'main', label: '湛江主校区', value: '湖光校区' },
  { id: 'yangjiang', label: '阳江校区', value: '阳江校区' },
]

function defaultVersionForGrade(grade) {
  var n = parseInt(text(grade).replace(/级$/, ''), 10)
  if (!isFinite(n)) return '2025'
  return n >= 2025 ? '2025' : '2021'
}

function campusIdOf(campus) {
  return campusFromText(campus) === 'yangjiang' ? 'yangjiang' : 'main'
}

function campusValueOf(campusId) {
  return campusId === 'yangjiang' ? '阳江校区' : '湖光校区'
}

function listMajors(version, campus) {
  var ver = version === '2021' ? '2021' : '2025'
  var cid = campus === 'yangjiang' || campusFromText(campus) === 'yangjiang' ? 'yangjiang' : 'main'
  var seen = Object.create(null)
  var list = []
  var i
  for (i = 0; i < RULES.length; i++) {
    var r = RULES[i]
    if (r.version !== ver || r.campus !== cid) continue
    if (!seen[r.major]) {
      seen[r.major] = true
      list.push(r.major)
    }
  }
  list.sort(function (a, b) { return a < b ? -1 : (a > b ? 1 : 0) })
  return list
}

function listDirections(version, campus, major) {
  var ver = version === '2021' ? '2021' : '2025'
  var cid = campus === 'yangjiang' || campusFromText(campus) === 'yangjiang' ? 'yangjiang' : 'main'
  var target = parseMajor(major).base
  if (!target) return []
  var hasGeneric = false
  var seen = Object.create(null)
  var specials = []
  var i, j
  for (i = 0; i < RULES.length; i++) {
    var r = RULES[i]
    if (r.version !== ver || r.campus !== cid) continue
    if (!majorMatches(r, target)) continue
    if (!hasSelectors(r)) {
      hasGeneric = true
      continue
    }
    var sels = (r.directionSelectors || []).concat(r.trackSelectors || [])
    for (j = 0; j < sels.length; j++) {
      var s = sels[j]
      if (s && !seen[s]) {
        seen[s] = true
        specials.push({ label: s, value: s })
      }
    }
  }
  var out = []
  if (hasGeneric) out.push({ label: '普通方向', value: '' })
  for (i = 0; i < specials.length; i++) out.push(specials[i])
  return out
}

module.exports = {
  match: match,
  VERSION_OPTIONS: VERSION_OPTIONS,
  GRADE_OPTIONS: GRADE_OPTIONS,
  CAMPUS_OPTIONS: CAMPUS_OPTIONS,
  defaultVersionForGrade: defaultVersionForGrade,
  campusIdOf: campusIdOf,
  campusValueOf: campusValueOf,
  listMajors: listMajors,
  listDirections: listDirections,
}
