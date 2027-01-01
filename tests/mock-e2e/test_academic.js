'use strict'
var kit = require('./lib/kit.js')
var parsers = require('../../cloudfunctions/getSchedule/parsers.js')
var academic = require('../../miniprogram/utils/academic.js')
var plans = require('../../miniprogram/utils/plan_rules.js')
var sync = require('../../miniprogram/utils/sync.js')

async function run() {
  var cp = parsers.parseCreditProgressHtml('毕业总学分160，创新创业实践学分要求4学分，已获得2学分，通识教育选修要求12学分')
  kit.ok('专项已获不能充当毕业总进度', cp.earnedTotal === null && cp.requiredTotal === 160 && cp.publicElectiveRequired === 12)
  cp = parsers.parseAcademicPlanJson([{ mc: '毕业设计', yqzxf: 8, hdzxf: 4 }, { mc: '通识教育选修课', yqzxf: 10 }])
  kit.ok('毕业设计学分不代表毕业要求', cp.requiredTotal === null && cp.publicElectiveRequired === 10)
  var rows = [
    { courseCode: 'A', credit: 2, score: 55, gp: 1 },
    { courseCode: 'B', credit: 1.5, score: '不合格' },
    { courseCode: 'B', credit: 1.5, score: '合格', group: '社会科学类(外语拓展类)' },
    { courseCode: 'B', credit: 1.5, score: 90 },
    { courseCode: 'C', credit: 2, score: 60, group: '科技文明与海洋科学类' },
  ]
  var local = { schedule: { profile: { major: '测试专业', grade: '2025', campus: '湖光校区' }, courses: [{ name: '测试课程' }] },
    grades: { courses: rows }, gxk: { courses: rows } }
  var original = plans.match
  plans.match = function () { return { version: '2025', total: 12, modules: [
    { label: '艺术类', credit: 2 }, { label: '科技文明与海洋科学类', count: 1, advisory: true },
    { label: '外语拓展类', credit: 1.5 }] } }
  var p = academic.calculate(local, { gradTotalTarget: 160 }).progress
  kit.ok('合格课程按课程号去重，数值不及格优先于绩点', p.earnedGxk === '3.5' && p.passedCount === 2 && p.estimated && p.gradEarned === '3.5')
  kit.ok('尚未修读的模块仍提示缺修', p.requirements[0].remaining === '2.0' && !p.requirements[0].done)
  kit.ok('按门数评估并支持旧分类名', p.requirements[1].earned === '1' && p.requirements[1].advisory && p.requirements[2].done)
  p = academic.calculate(local, { totalTarget: 8, modules: { '艺术类': 1 } }, { requiredTotal: 160, earnedTotal: 0, selectedTotal: 12 }).progress
  kit.ok('保留自设目标，教务零学分不回退为估算', p.gxkTarget === '8.0' && p.requirements.length === 3 && p.gradEarned === '0.0' && !p.estimated)
  plans.match = original
  var yj = { schedule: { profile: { campus: '阳江校区', major: '材料科学与工程', grade: '2025' } } }
  var art = [{ group: '人文艺术类', credit: 4, score: '优秀' }]
  p = academic.calculate(yj, {}, { publicElectiveRequired: 4 }, art).progress
  kit.ok('艺术学分不能抵扣其他模块要求', !p.gxkDone && p.requirements.some(function (m) { return m.label === '其他模块合计' && m.remaining === '2.0' }))
  yj.schedule.profile = { campus: '阳江校区', major: '机械设计制造及其自动化', grade: '2024' }
  p = academic.calculate(yj, {}, { publicElectiveRequired: 4 }, art).progress
  kit.ok('冲突模块不自动判定完成或缺修', !p.gxkDone && !p.requirements.length && p.notice.indexOf('请向学院核实') >= 0)
  var food = {
    schedule: { profile: { campus: '湖光校区', major: '食品科学与工程', grade: '2024', direction: '非卓越方向' } },
    grades: { courses: [{ courseCode: 'F1', credit: 102.5, score: '85' }] },
    gxk: { courses: [] },
  }
  p = academic.calculate(food, {}, {}).progress
  kit.ok('未取到教务毕业要求时自动回落培养方案毕业总学分',
    p.gradRequired === '171.0' && p.gradRemaining === '68.5' && p.gradPct === 60 && p.gradSource === '2021 版培养方案' && p.estimated && p.hasGradProgress)
  p = academic.calculate(food, { gradTotalTarget: 165 }, {}).progress
  kit.ok('手动毕业总学分目标优先于培养方案默认值', p.gradRequired === '165.0' && p.gradSource === '本地目标')
  p = academic.calculate(food, { gradTotalTarget: 165 }, { source: 'N255076', requiredTotal: 170, earnedTotal: 100 }).progress
  kit.ok('教务毕业总学分优先于手动目标与培养方案默认值', p.gradRequired === '170.0' && p.gradSource === 'N255076' && p.gradRemaining === '70.0' && !p.estimated)
  p = academic.calculate(null, {}, { requiredTotal: 160 }).progress
  kit.ok('未知学分和零学分区分展示', !p.hasGradProgress && p.gradEarned === '—' && !p.gxkKnown)
  p = academic.calculate(local, {}, { requiredTotal: 160, earnedTotal: 159.5 }).progress
  kit.ok('未达标不显示百分之百', p.gradPct === 99 && p.gradRemaining === '0.5')
  var cache = {}
  global.wx = { getStorageSync: function (k) { return cache[k] }, setStorageSync: function (k, v) { cache[k] = v }, removeStorageSync: function (k) { delete cache[k] } }
  sync.saveLocalData(local)
  sync.saveSessionTicket('mock')
  var calls = 0
  sync.fetchCreditProgressViaTicket = function () { calls++; return Promise.resolve({ ok: true }) }
  await academic.refresh()
  await academic.refresh()
  kit.ok('重复开页不会重复查询教务', calls === 1)
  sync.clearLocalData()
  kit.ok('清空缓存后不再展示旧专业及学分', !academic.current().hasData && !academic.current().profile.major)
  kit.finish('学业进度')
}
run().catch(function (e) { console.error(e); process.exitCode = 1 })
