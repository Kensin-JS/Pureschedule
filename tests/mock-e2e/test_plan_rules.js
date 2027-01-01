'use strict'
/**
 * 公选（通识教育选修）规则库与匹配测试。
 *
 * 数据覆盖：2021 版 88 份 PDF 中的 101 个方案（含卓越/产业班/ACCA/海上陆上等），
 *          2025 版上下册 107 个方案（含阳江、卓越、CFA、ACCA、创新班、中外合作等）。
 * 匹配原则：原文冲突或 2021/2025 两版并存时，只有教务公选目标能唯一命中才返回；
 *          未知校园/方向不猜测，宁可返回 null。
 */
var kit = require('./lib/kit.js')
var plans = require('../../miniprogram/utils/plan_rules.js')
var data = require('../../miniprogram/utils/plan_data.js')

function mod(rule, label) {
  if (!rule) return null
  for (var i = 0; i < rule.modules.length; i++) {
    if (rule.modules[i].label === label) return rule.modules[i]
  }
  return null
}

function labels(rule) {
  return (rule && rule.modules || []).map(function (m) { return m.label }).join(',')
}

function hasText(value, needle) {
  return typeof value === 'string' && value.indexOf(needle) >= 0
}

function p(campus, major, grade, direction) {
  return { campus: campus, major: major, grade: grade, direction: direction || '' }
}

function run() {
  kit.out('=== 测试：公选规则库与匹配 ===')
  var rules = data.rules || []
  var r2021 = rules.filter(function (r) { return r.version === '2021' })
  var r2025 = rules.filter(function (r) { return r.version === '2025' })

  // ── 1. 数据覆盖与结构 ──
  kit.ok('1.1 规则库共 208 个方案（2021:101，2025:107）',
    rules.length === 208 && r2021.length === 101 && r2025.length === 107,
    rules.length + '/' + r2021.length + '/' + r2025.length)

  var pdfs = {}
  r2021.forEach(function (r) {
    var m = /PDF (\d\d-\d\d)/.exec(r.source || '')
    if (m) pdfs[m[1]] = true
  })
  kit.ok('1.2 2021 版 88 份 PDF 全部有规则出处', Object.keys(pdfs).length === 88, Object.keys(pdfs).length)

  var malformed = rules.filter(function (r) {
    if (!r.version || !r.campus || !r.major || !Array.isArray(r.grades) || !r.grades.length) return true
    if (typeof r.total !== 'number' || !(r.total > 0)) return true
    if (!Array.isArray(r.modules) || !r.modules.length) return true
    if (typeof r.source !== 'string' || !r.source) return true
    if (typeof r.note !== 'string') return true
    if ((r.source + r.note).indexOf('/tmp/') >= 0 || (r.source + r.note).indexOf('/home/') >= 0) return true
    return r.modules.some(function (m) {
      var hasCredit = m.credit !== undefined
      var hasCount = m.count !== undefined
      if (!m.label || hasCredit === hasCount) return true
      if (hasCredit && !(m.credit > 0)) return true
      if (hasCount && !(m.count > 0)) return true
      if (m.advisory !== undefined && m.advisory !== true) return true
      return false
    })
  })
  kit.ok('1.3 每条规则字段合法、模块恰有 credit/count 之一、无个人绝对路径', malformed.length === 0, malformed.length)

  // ── 2. 两版基准规则 ──
  var a = plans.match(p('湖光校区', '水产养殖学', '2023', ''), 0)
  kit.ok('2.1 2021 水产养殖学：12 学分，艺术/大数据/外语/科研四模块，均因“原则上”标建议',
    a && a.version === '2021' && a.total === 12 && labels(a) === '艺术类,大数据及信息技术类,外语拓展类,科研与创新教育类'
      && mod(a, '艺术类').credit === 2 && mod(a, '大数据及信息技术类').credit === 2
      && mod(a, '外语拓展类').credit === 1.5 && mod(a, '科研与创新教育类').count === 1
      && a.modules.every(function (m) { return m.advisory === true })
      && hasText(a.note, '原则上') && hasText(a.source, 'PDF 01-01'))
  var b = plans.match(p('湖光校区', '水产养殖学', '2025', ''), 0)
  kit.ok('2.2 2025 水产养殖学：12 学分，艺术 2 学分硬性、科技文明 1 门标建议',
    b && b.version === '2025' && b.total === 12 && labels(b) === '艺术类,科技文明与海洋科学类'
      && mod(b, '艺术类').credit === 2 && !mod(b, '艺术类').advisory
      && mod(b, '科技文明与海洋科学类').count === 1 && mod(b, '科技文明与海洋科学类').advisory === true
      && hasText(b.note, '原则上') && hasText(b.source, '上册'))
  kit.ok('2.3 返回对象字段严格为 version/total/gradTotal/modules/note/source',
    b && Object.keys(b).sort().join(',') === 'gradTotal,modules,note,source,total,version')

  // ── 3. 阳江材料：2025 级跨版本 4/12 必须按教务目标消歧 ──
  var m4 = plans.match(p('阳江校区', '材料科学与工程', '2025', ''), 4)
  var m12 = plans.match(p('阳江校区', '材料科学与工程', '2025', ''), 12)
  var m0 = plans.match(p('阳江校区', '材料科学与工程', '2025', ''), 0)
  var m6 = plans.match(p('阳江校区', '材料科学与工程', '2025', ''), 6)
  kit.ok('3.1 阳江材料 2025 级：教务 4 -> 2021 版 4 学分；教务 12 -> 2025 版 12 学分',
    m4 && m4.version === '2021' && m4.total === 4 && hasText(m4.source, '18-07')
      && m12 && m12.version === '2025' && m12.total === 12 && hasText(m12.source, 'p.506'))
  kit.ok('3.2 阳江材料 2025 级：无教务目标(0)或非候选值(6) -> null',
    m0 === null && m6 === null)
  kit.ok('3.3 阳江材料 2025 级消歧后注明两版并存与教务目标',
    m4 && hasText(m4.note, '2021与2025版') && hasText(m4.note, '教务公选目标4')
      && m12 && hasText(m12.note, '教务公选目标12'))
  kit.ok('3.4 阳江材料 2024 级仅 2021 版（4），2026 级仅 2025 版（12）',
    plans.match(p('阳江校区', '材料科学与工程', '2024', ''), 0).version === '2021'
      && plans.match(p('阳江校区', '材料科学与工程', '2024', ''), 0).total === 4
      && plans.match(p('阳江校区', '材料科学与工程', '2026', ''), 0).version === '2025'
      && plans.match(p('阳江校区', '材料科学与工程', '2026', ''), 0).total === 12)

  // ── 4. 原文内部总学分冲突 ──
  kit.ok('4.1 2025 工业工程：规则 4 / 结构 6，教务 6 选中 6、教务 4 选中 4、0 -> null',
    plans.match(p('湖光校区', '工业工程', '2025', ''), 6).total === 6
      && plans.match(p('湖光校区', '工业工程', '2025', ''), 4).total === 4
      && plans.match(p('湖光校区', '工业工程', '2025', ''), 0) === null
      && hasText(plans.match(p('湖光校区', '工业工程', '2025', ''), 6).note, '4/6'))
  kit.ok('4.2 2025 播音与主持艺术：规则 12 / 其他 10，教务 10 选中 10、0 -> null',
    plans.match(p('湖光校区', '播音与主持艺术', '2025', ''), 10).total === 10
      && plans.match(p('湖光校区', '播音与主持艺术', '2025', ''), 12).total === 12
      && plans.match(p('湖光校区', '播音与主持艺术', '2025', ''), 0) === null)
  kit.ok('4.3 2021 数据科学与大数据技术：行内 10 / 小计 12，教务 12 -> 12、0 -> null',
    plans.match(p('湖光校区', '数据科学与大数据技术', '2024', ''), 12).total === 12
      && plans.match(p('湖光校区', '数据科学与大数据技术', '2024', ''), 0) === null)
  kit.ok('4.4 2021 航海技术/船舶电子电气：结构表 4 / 规则表 12，教务 12 -> 12、教务 4 -> 4、0 -> null',
    plans.match(p('湖光校区', '航海技术', '2024', ''), 12).total === 12
      && plans.match(p('湖光校区', '航海技术', '2024', ''), 4).total === 4
      && plans.match(p('湖光校区', '航海技术', '2024', ''), 0) === null
      && plans.match(p('湖光校区', '船舶电子电气工程', '2024', ''), 12).total === 12
      && plans.match(p('湖光校区', '船舶电子电气工程', '2024', ''), 0) === null)
  kit.ok('4.5 2021 食品科学与工程卓越班：正文 12 / 结构表与附表 7，教务 12 -> 12、教务 7 -> 7、0 -> null',
    plans.match(p('湖光校区', '食品科学与工程', '2024', '卓越'), 12).total === 12
      && plans.match(p('湖光校区', '食品科学与工程', '2024', '卓越'), 7).total === 7
      && plans.match(p('湖光校区', '食品科学与工程', '2024', '卓越'), 0) === null
      && hasText(plans.match(p('湖光校区', '食品科学与工程', '2024', '卓越'), 12).note, '7/12'))

  // ── 5. 方向与特殊班 ──
  var en = plans.match(p('湖光校区', '英语', '2025', ''), 0)
  var enEx = plans.match(p('湖光校区', '英语', '2025', '卓越'), 10)
  var enTrans = plans.match(p('湖光校区', '英语', '2025', '翻译方向'), 12)
  kit.ok('5.1 2025 英语：普通 12 学分、卓越方向 10 学分、翻译方向走普通方案',
    en && en.total === 12 && enEx && enEx.total === 10 && hasText(enEx.source, '“卓越”')
      && enTrans && enTrans.total === 12 && !hasText(enTrans.source, '卓越'))
  var nav = plans.match(p('湖光校区', '航海技术', '2025', ''), 0)
  var navEx6 = plans.match(p('湖光校区', '航海技术', '2025', '卓越'), 6)
  var navEx0 = plans.match(p('湖光校区', '航海技术', '2025', '卓越'), 0)
  var navEx12 = plans.match(p('湖光校区', '航海技术', '2025', '卓越'), 12)
  kit.ok('5.2 2025 航海技术：普通 6；卓越方向 6/12 冲突，须教务目标消歧',
    nav && nav.total === 6 && navEx6 && navEx6.total === 6 && hasText(navEx6.source, '“卓越”')
      && navEx0 === null && navEx12 && navEx12.total === 12 && hasText(navEx12.note, '6/12'))
  var arr = plans.match(p('湖光校区', '水产养殖学', '2023', '养殖产业班'), 0)
  var arr2 = plans.match(p('湖光校区', '水产养殖学', '2023', '产业班'), 0)
  kit.ok('5.3 2021 养殖产业班方向别名可识别；普通方案不被特殊方向覆盖',
    arr && hasText(arr.source, '养殖产业班') && arr2 && hasText(arr2.source, '养殖产业班')
      && a && !hasText(a.source, '养殖产业班'))
  kit.ok('5.4 2022 级水产养殖学：普通方案不适用，无方向 -> null；卓越方向 -> 2021 版 12 学分',
    plans.match(p('湖光校区', '水产养殖学', '2022', ''), 0) === null
      && plans.match(p('湖光校区', '水产养殖学', '2022', '卓越'), 0).total === 12)
  kit.ok('5.5 2022 级软件工程：2021 版方案明确覆盖 2022–2024 级，8.5 学分',
    plans.match(p('湖光校区', '软件工程', '2022', ''), 0).total === 8.5
      && plans.match(p('湖光校区', '软件工程', '2024', ''), 0).version === '2021')

  // ── 6. 同名专业与校区 ──
  var accY = plans.match(p('阳江校区', '会计学', '2025', ''), 0)
  var accM = plans.match(p('湖光校区', '会计学', '2025', ''), 0)
  kit.ok('6.1 2025 会计学：阳江为艺术+大数据（均建议），湖光为艺术硬性+科技文明建议',
    accY && accM && labels(accY) === '艺术类,大数据及信息技术类'
      && accY.modules.every(function (m) { return m.advisory === true })
      && labels(accM) === '艺术类,科技文明与海洋科学类'
      && !mod(accM, '艺术类').advisory && mod(accM, '科技文明与海洋科学类').advisory === true)
  kit.ok('6.2 2025 会计学未知校区：两校区规则不同 -> null；2021 两校区同规则可合并出处',
    plans.match(p('', '会计学', '2025', ''), 0) === null
      && plans.match(p('', '会计学', '2024', ''), 0) !== null
      && hasText(plans.match(p('', '会计学', '2024', ''), 0).source, '08-01')
      && hasText(plans.match(p('', '会计学', '2024', ''), 0).source, '18-01'))
  kit.ok('6.3 校区/专业括号写法：阳江校区在专业名中可识别，与显式校区矛盾时 null',
    plans.match(p('', '会计学（阳江）', '2025', ''), 0).source === accY.source
      && plans.match(p('湖光校区', '会计学（阳江）', '2025', ''), 0) === null)
  var foodY = plans.match(p('阳江校区', '食品科学与工程', '2024', ''), 0)
  var foodM = plans.match(p('湖光校区', '食品科学与工程', '2024', ''), 0)
  kit.ok('6.4 2021 食品科学与工程：阳江 7 学分（艺术+外语+科研），湖光 7 学分含大数据',
    foodY && foodY.total === 7 && labels(foodY) === '艺术类,外语拓展类,科研与创新教育类'
      && foodM && foodM.total === 7 && labels(foodM) === '艺术类,大数据及信息技术类,外语拓展类,科研与创新教育类')

  // ── 7. 阳江信管：2021 自 2023 级起与 2025 版重叠；2025 版内部栏头 10/规则 12 ──
  var xy21 = plans.match(p('阳江校区', '信息管理与信息系统', '2024', ''), 0)
  var xy25 = plans.match(p('阳江校区', '信息管理与信息系统', '2025', ''), 12)
  kit.ok('7.1 阳江信管 2024 级 -> 2021 版 10 学分；2025 级教务 12 -> 2025 版 12 学分',
    xy21 && xy21.version === '2021' && xy21.total === 10
      && xy25 && xy25.version === '2025' && xy25.total === 12 && hasText(xy25.note, '10/12'))
  kit.ok('7.2 阳江信管 2025 级无教务目标 -> null；教务 10 同时命中两版与 2025 栏头，无法唯一 -> null',
    plans.match(p('阳江校区', '信息管理与信息系统', '2025', ''), 0) === null
      && plans.match(p('阳江校区', '信息管理与信息系统', '2025', ''), 10) === null)

  // ── 8. 轮机工程分方向与合并出处 ──
  var wh21 = plans.match(p('湖光校区', '轮机工程', '2023', '海上'), 0)
  var wl21 = plans.match(p('湖光校区', '轮机工程', '2023', '陆上'), 0)
  var wall21 = plans.match(p('湖光校区', '轮机工程', '2023', ''), 12)
  kit.ok('8.1 2021 轮机工程：海上方案内部 4/12 冲突，陆上为 12；无方向合并后须教务 12',
    wh21 === null && wl21 && wl21.total === 12
      && wall21 && wall21.total === 12
      && hasText(wall21.source, '海上') && hasText(wall21.source, '陆上')
      && hasText(wall21.note, '4/12'))
  var wh25 = plans.match(p('湖光校区', '轮机工程（海上）', '2025', ''), 0)
  var wall25 = plans.match(p('湖光校区', '轮机工程', '2025', ''), 0)
  kit.ok('8.2 2025 轮机工程：专业名带（海上）选海上；无方向合并陆上/海上，总 6 学分',
    wh25 && hasText(wh25.source, '海上') && !hasText(wh25.source, '陆上')
      && wall25 && wall25.total === 6 && hasText(wall25.source, '海上') && hasText(wall25.source, '陆上'))
  kit.ok('8.3 合并出处时说明文字按分号去重（适用年级只出现一次）',
    wall21 && (wall21.note.match(/适用于2023、2024级/g) || []).length === 1,
    wall21 && wall21.note)

  // ── 9. “原则上”限定词的细节 ──
  var artOnly = plans.match(p('湖光校区', '环境设计', '2024', ''), 0)
  kit.ok('9.1 2021 艺术类 17-02/18-13 原文无“原则上”，模块按硬性（不标 advisory）',
    plans.match(p('湖光校区', '播音与主持艺术', '2024', ''), 0).modules.every(function (m) { return !m.advisory })
      && plans.match(p('阳江校区', '食品营养与健康', '2024', ''), 0).modules.every(function (m) { return !m.advisory })
      && artOnly && artOnly.modules.every(function (m) { return m.advisory === true }))
  var yjMech = plans.match(p('阳江校区', '机械设计制造及其自动化', '2024', ''), 0)
  var yjMat = plans.match(p('阳江校区', '材料成型及控制工程', '2024', ''), 0)
  kit.ok('9.2 2021 阳江 18-05 无“原则上”（全部硬性）且注明 ≥4 与模块下限矛盾；18-06 艺术项为建议',
    yjMech && yjMech.total === 4 && yjMech.modules.every(function (m) { return !m.advisory })
      && hasText(yjMech.note, '≥4') && hasText(yjMech.note, '矛盾')
      && yjMat && yjMat.total === 4 && mod(yjMat, '艺术类').advisory === true
      && hasText(yjMat.note, '其他模块'))
  var ind = plans.match(p('湖光校区', '工业设计', '2025', ''), 0)
  var iot = plans.match(p('阳江校区', '物联网工程', '2025', ''), 0)
  var cs = plans.match(p('阳江校区', '计算机科学与技术', '2025', ''), 0)
  var indAdj = plans.match(p('湖光校区', '计算机科学与技术', '2025', ''), 0)
  kit.ok('9.3 2025 工业设计：自然科学类 2 学分也计入模块，建议项仅科技文明',
    ind && labels(ind) === '艺术类,科技文明与海洋科学类,自然科学类' && mod(ind, '自然科学类').credit === 2 && hasText(ind.note, '自然科学类')
      && mod(ind, '科技文明与海洋科学类').advisory === true && !mod(ind, '艺术类').advisory)
  kit.ok('9.4 2025 物联网不修大数据写 note；阳江计算机“专业学习与调研 2 学分”作为硬性模块',
    iot && hasText(iot.note, '不选修大数据') && !mod(iot, '大数据及信息技术类')
      && cs && mod(cs, '专业学习与调研') && mod(cs, '专业学习与调研').credit === 2
      && !mod(cs, '专业学习与调研').advisory && indAdj && !mod(indAdj, '专业学习与调研'))

  // ── 10. 专业别名、复合专业、中外合作 ──
  var mechAlias = plans.match(p('阳江校区', '机械设计制造及自动化', '2025', ''), 0)
  kit.ok('10.1 阳江 2025 “机械设计制造及自动化”别名命中标准专业名，总 4 学分',
    mechAlias && mechAlias.total === 4 && hasText(mechAlias.source, 'p.436')
      && hasText(mechAlias.source, '（阳江）'))
  var bioComb = plans.match(p('湖光校区', '生物科学+海洋药学', '2025', ''), 0)
  var bioDir = plans.match(p('湖光校区', '生物科学', '2025', '海洋药学'), 0)
  var bioPlain = plans.match(p('湖光校区', '生物科学', '2025', ''), 0)
  kit.ok('10.2 生物科学+海洋药学：复合专业名/方向两种写法命中同一方案；普通生物科学不误中',
    bioComb && hasText(bioComb.source, '生物科学+海洋药学')
      && bioDir && bioDir.source === bioComb.source
      && bioPlain && !hasText(bioPlain.source, '海洋药学'))
  var coop = plans.match(p('湖光校区', '船舶与海洋工程', '2025', '中外合作'), 0)
  var coopMajor = plans.match(p('湖光校区', '船舶与海洋工程（中外合作）', '2025', ''), 0)
  var ship = plans.match(p('湖光校区', '船舶与海洋工程', '2025', '船舶工程方向'), 0)
  kit.ok('10.3 2025 中外合作方向/专业名命中 6 学分合作方案，普通方向仍走普通方案',
    coop && hasText(coop.source, '中外合作') && coopMajor && coopMajor.source === coop.source
      && ship && !hasText(ship.source, '中外合作') && ship.total === 6)
  var acca = plans.match(p('湖光校区', '会计学（ACCA）', '2025', ''), 0)
  var acca21 = plans.match(p('阳江校区', '会计学（ACCA）', '2024', ''), 0)
  kit.ok('10.4 会计学（ACCA）：2025 主校区与 2021 阳江校区均命中 ACCA 方案',
    acca && hasText(acca.source, 'ACCA') && acca.version === '2025' && acca.total === 12
      && acca21 && hasText(acca21.source, 'ACCA') && acca21.version === '2021' && acca21.total === 12)
  var robot = plans.match(p('阳江校区', '机器人工程', '2025', ''), 0)
  kit.ok('10.5 2025 新增阳江机器人工程有规则（12 学分）',
    robot && robot.total === 12 && hasText(robot.source, '机器人工程') && hasText(robot.source, '（阳江）'))

  // ── 11. 艺术类与长尾规则 ──
  var art25 = plans.match(p('湖光校区', '美术学', '2025', ''), 0)
  var art21 = plans.match(p('湖光校区', '美术学', '2024', ''), 0)
  kit.ok('11.1 艺术类无艺术模块要求：2025 美术学 10 学分仅科技文明建议；2021 为大数据/外语/科研',
    art25 && art25.total === 10 && labels(art25) === '科技文明与海洋科学类'
      && art21 && art21.total === 10 && labels(art21) === '大数据及信息技术类,外语拓展类,科研与创新教育类')
  var sport = plans.match(p('湖光校区', '休闲体育', '2025', ''), 0)
  var eng = plans.match(p('湖光校区', '电子信息工程', '2025', ''), 0)
  var engOld = plans.match(p('湖光校区', '电子信息工程', '2024', ''), 0)
  kit.ok('11.2 2025 休闲体育 12；2025 电子信息工程 6（无“累计最低修读”句仍从表格取 6）；2021 为 6',
    sport && sport.total === 12 && eng && eng.total === 6 && engOld && engOld.total === 6)

  // ── 12. 未知与矛盾输入 ──
  kit.ok('12.1 缺专业/年级非法/专业不存在/年级超范围 -> null',
    plans.match(null, 0) === null
      && plans.match({ major: '', grade: '2025' }, 0) === null
      && plans.match({ major: '水产养殖学', grade: '25' }, 0) === null
      && plans.match({ major: '不存在专业', grade: '2025' }, 0) === null
      && plans.match({ major: '水产养殖学', grade: '2019' }, 0) === null
      && plans.match({ major: '水产养殖学', grade: '2030' }, 0) === null)
  kit.ok('12.2 教务目标与明确方案不一致 -> null（不能拿旧规则硬套）',
    plans.match(p('湖光校区', '水产养殖学', '2025', ''), 10) === null
      && plans.match(p('湖光校区', '水产养殖学', '2023', ''), 10) === null)
  kit.ok('12.3 2021 水产养殖学 2021 级未覆盖 -> null；2025 方案 2029 级未覆盖 -> null',
    plans.match(p('湖光校区', '水产养殖学', '2021', ''), 0) === null
      && plans.match(p('湖光校区', '水产养殖学', '2029', ''), 0) === null)
  kit.ok('12.4 年级可带“级”字、教务目标可传数字字符串（容错但不改变规则）',
    plans.match({ campus: '湖光校区', major: '水产养殖学', grade: '2025级', direction: '' }, '12').version === '2025')

  // ── 13. 返回值隔离 ──
  var first = plans.match(p('湖光校区', '水产养殖学', '2025', ''), 0)
  first.modules[0].label = '被修改'
  first.modules.push({ label: 'extra', credit: 1 })
  var second = plans.match(p('湖光校区', '水产养殖学', '2025', ''), 0)
  kit.ok('13.1 返回的 modules 为独立副本，调用方修改不影响后续匹配',
    second.modules.length === 2 && second.modules[0].label === '艺术类')

  // ── 14. 否定方向词（如“非卓越方向”）不得误命中“卓越”等限定方案 ──
  var nonEx21 = plans.match(p('湖光校区', '食品科学与工程', '2024', '非卓越方向'), 0)
  var nonEx25 = plans.match(p('湖光校区', '食品科学与工程', '2025', '非卓越方向'), 0)
  var ex21 = plans.match(p('湖光校区', '食品科学与工程', '2024', '卓越方向'), 12)
  kit.ok('14.1 “非卓越方向”回落普通方案，不误命中卓越方案导致冲突返回 null',
    nonEx21 && nonEx21.version === '2021' && nonEx21.total === 7 && !hasText(nonEx21.source, '卓越')
      && nonEx25 && nonEx25.version === '2025' && nonEx25.total === 12 && !hasText(nonEx25.source, '卓越')
      && ex21 && ex21.version === '2021' && ex21.total === 12 && hasText(ex21.source, '卓越'))
  kit.ok('14.2 匹配结果携带培养方案毕业总学分 gradTotal',
    nonEx21 && nonEx21.gradTotal === 171 && nonEx25 && nonEx25.gradTotal > 0
      && data.rules.every(function (r) { return typeof r.gradTotal === 'number' && r.gradTotal >= 100 && r.gradTotal <= 260 }))

  kit.finish('公选规则匹配')
}

run()
