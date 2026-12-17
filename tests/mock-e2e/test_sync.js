'use strict'
/**
 * 测试 2：小程序侧 miniprogram/utils/sync.js —— 本地缓存读写 / 脏缓存自愈 / 数据版本号
 * 测试 3（端到端）：云函数 getSchedule(桩 axios) --wx.cloud.callFunction--> syncViaCloud --saveLocalData--> loadLocalData
 */
const path = require('path')
const fs = require('fs')
const Module = require('module')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')
const createWxStub = require('./lib/wxstub.js').createWxStub

const SYNC_FILE = paths.SYNC_FILE
const CF_DIR = paths.CF_DIR
const MOCKDATA = paths.MOCKDATA

process.env.KB_MFA_KEY = process.env.KB_MFA_KEY || require('crypto').randomBytes(32).toString('base64')
const FAKE_USER = '202600000000'
const FAKE_PWD = 'MockPass!2026'
const FORBIDDEN_KEYS = ['sjhm', 'zjhm', 'xh', 'xm']

function readMock(n) { return JSON.parse(fs.readFileSync(path.join(MOCKDATA, n), 'utf8')) }
const rawSchedule = readMock('electives.json')
const rawGrades = readMock('grades.json')
const rawExams = readMock('exams.json')

// ── wx stub：cloud.callFunction 真实转调云函数 getSchedule ──
const cf = require(path.join(CF_DIR, 'index.js'))
let cloudImpl = function (o) {
  return cf.main({ action: o.data.action, username: o.data.username, password: o.data.password })
    .then(function (r) { return { result: r } })
}
const wxStub = createWxStub({ callFunction: function (o) { return cloudImpl(o) } })
wxStub.showActionSheet = function (opt) { opt.success({ tapIndex: 0 }) }
global.wx = wxStub

// sync.js 未导出 isValidSchedule；在**内存中**追加导出（不改项目文件）以便直接断言
const src = fs.readFileSync(SYNC_FILE, 'utf8') + '\nmodule.exports.isValidSchedule = isValidSchedule;\n'
const mod = new Module(SYNC_FILE, null)
mod.filename = SYNC_FILE
mod.paths = Module._nodeModulePaths(path.dirname(SYNC_FILE))
mod._compile(src, SYNC_FILE)
const sync = mod.exports

const mpBuild = require(paths.MP_BUILD)
const built = mpBuild.buildAll(rawSchedule, rawGrades, rawExams)

async function run() {
  kit.out('=== 测试 2/3：小程序侧 sync.js + 端到端 ===')
  kit.info('sync.js 路径: ' + SYNC_FILE)
  kit.info('isValidSchedule 是否已导出? ' + (typeof sync.isValidSchedule))

  // ── A. 空缓存 ──
  let threw = null
  let a = null
  try { a = sync.loadLocalData() } catch (e) { threw = e }
  kit.ok('A1 空缓存 loadLocalData() 不抛错', threw === null, '异常=' + (threw && threw.message))
  kit.ok('A2 空缓存 loadLocalData() 返回 null', a === null, '实际=' + JSON.stringify(a))

  // ── B. 脏缓存自愈 ──
  wxStub.setStorageSync('localData', {
    schedule: { courses: [], semester: {}, student: null }, grades: null, gxk: null, exams: null,
    syncedAt: '2026-12-01T00:00:00.000Z', config: {},
  })
  const b = sync.loadLocalData()
  kit.ok('B1 坏缓存(schedule.courses=[]) 返回 null', b === null, '实际=' + JSON.stringify(b))
  kit.ok('B2 坏缓存被从 storage 清除', wxStub.getStorageSync('localData') === '', '实际残留=' + JSON.stringify(wxStub.getStorageSync('localData')))
  kit.ok('B3 坏缓存清除后 isValidSchedule 判定为 false', sync.isValidSchedule({ courses: [] }) === false, '')

  // ── C. 好缓存写入/读回 + 版本号 ──
  const v0 = sync.getDataVersion()
  const payload = sync.saveLocalData(built, { semesterStartDate: '2026-08-31', semesterTotalWeeks: 19 })
  const v1 = sync.getDataVersion()
  kit.ok('C1 saveLocalData 后 dataVersion 递增 +1', v1 === v0 + 1, '实际 ' + v0 + ' -> ' + v1)
  const c = sync.loadLocalData()
  kit.ok('C2 好缓存读回非 null', c !== null, '实际=' + (c === null ? 'null' : 'ok'))
  kit.ok('C3 读回课表条数=4', c.schedule.courses.length === 4, '实际=' + c.schedule.courses.length)
  const diffC = kit.deepDiff(c.schedule, built.schedule, 'schedule', { ignoreGeneratedAt: true })
  kit.ok('C4 读回内容与写入一致(忽略 generatedAt)', diffC.length === 0, '差异=' + JSON.stringify(diffC.slice(0, 5)))
  kit.ok('C5 config.semesterStartDate 写入成功', c.config.semesterStartDate === '2026-08-31' && c.config.semesterTotalWeeks === 19, '实际=' + JSON.stringify(c.config))
  kit.ok('C6 缓存里四类齐全', ['schedule', 'grades', 'gxk', 'exams'].every(function (k) { return c[k] !== undefined && c[k] !== null }),
    '实际 keys=' + JSON.stringify(Object.keys(c)))
  kit.ok('C8 saveLocalData 落盘 payload 含 degraded 键（默认两标记 false）',
    !!payload.degraded && payload.degraded.grades === false && payload.degraded.exams === false,
    '实际=' + JSON.stringify(payload.degraded))
  kit.ok('C9 saveLocalData 落盘 payload 键 = 四类 + syncedAt + config + degraded',
    ['schedule', 'grades', 'gxk', 'exams', 'syncedAt', 'config', 'degraded'].every(function (k) { return Object.keys(payload).indexOf(k) >= 0 }),
    '实际 keys=' + JSON.stringify(Object.keys(payload)))
  kit.ok('C7 loadTermConfig 从缓存取学期信息',
    sync.loadTermConfig().semesterStartDate === '2026-08-31' && sync.loadTermConfig().semesterTotalWeeks === 19,
    '实际=' + JSON.stringify(sync.loadTermConfig()))

  // ── D. 脏 grades 不牵连好课表 ──
  wxStub.setStorageSync('localData', {
    schedule: built.schedule, grades: { foo: 1 }, gxk: null, exams: null,
    syncedAt: '2026-12-01T00:00:00.000Z', config: { semesterStartDate: null, semesterTotalWeeks: null },
  })
  sync.invalidateLocalData() // 模拟进程重启后从存储读取外部注入的脏数据
  const d = sync.loadLocalData()
  kit.ok('D1 脏 grades 对象被归一为 null', d !== null && d.grades === null, '实际=' + JSON.stringify(d && d.grades))
  kit.ok('D2 好课表不受牵连(仍4条)', d && d.schedule && d.schedule.courses.length === 4, '实际=' + (d && d.schedule ? d.schedule.courses.length : 'n/a'))
  kit.ok('D3 整份缓存未被清除', wxStub.getStorageSync('localData') !== '', '实际=' + JSON.stringify(wxStub.getStorageSync('localData')).slice(0, 80))
  kit.ok('D4 isValidSchedule(null/空/非对象) 均为 false',
    sync.isValidSchedule(null) === false && sync.isValidSchedule({}) === false && sync.isValidSchedule('x') === false &&
    sync.isValidSchedule({ courses: [{}] }) === true, '')

  // ── F. 端到端：云函数 -> 落缓存 -> 读回 ──
  const vBefore = sync.getDataVersion()
  const f = await sync.syncViaCloud(FAKE_USER, FAKE_PWD)
  kit.ok('F1 syncViaCloud 返回 ok:true', f && f.ok === true, '实际=' + JSON.stringify(f && f.ok) + ' msg=' + (f && f.msg))
  kit.ok('F2 云端课表 4 条落到本地', f && f.data && f.data.schedule.courses.length === 4,
    '实际=' + (f && f.data && f.data.schedule ? f.data.schedule.courses.length : 'n/a'))
  const stored = wxStub.getStorageSync('localData')
  kit.ok('F3 落缓存后 loadLocalData 能读回', !!sync.loadLocalData(), '实际=' + (sync.loadLocalData() ? 'ok' : 'null'))
  kit.ok('F4 落缓存课表条数=4', stored.schedule.courses.length === 4, '实际=' + stored.schedule.courses.length)
  kit.ok('F5 落缓存不含明文密码', JSON.stringify(stored).indexOf(FAKE_PWD) < 0, '')
  const keyMap = kit.collectKeys(stored)
  const leaked = FORBIDDEN_KEYS.filter(function (k) { return keyMap[k] })
  kit.ok('F6 落缓存不含 sjhm/zjhm/xh/xm 键', leaked.length === 0, '泄漏=' + JSON.stringify(leaked))
  kit.ok('F7 落缓存不含手机号/学号/姓名占位串',
    JSON.stringify(stored).indexOf('13800000000') < 0 && JSON.stringify(stored).indexOf('202600000000') < 0,
    '')
  kit.ok('F8 云函数调用参数正确(name=getSchedule, data 键齐全)',
    wxStub._calls.lastCallName === 'getSchedule' && wxStub._calls.lastCallDataKeys.sort().join(',') === 'action,password,username',
    '实际 name=' + wxStub._calls.lastCallName + ' dataKeys=' + JSON.stringify(wxStub._calls.lastCallDataKeys))
  kit.ok('F9 dataVersion 在云同步后再次 +1', sync.getDataVersion() === vBefore + 1, '实际 ' + vBefore + ' -> ' + sync.getDataVersion())
  kit.ok('F10 学期配置来自云端 schedule.semester（N2154 真实值）',
    stored.config.semesterStartDate === '2026-08-31' && stored.config.semesterTotalWeeks === 20,
    '实际=' + JSON.stringify(stored.config))

  // ── F11/F12：云端返回异常时的前端分支 ──
  const savedImpl = cloudImpl
  cloudImpl = function () { return Promise.resolve({ result: { code: -1, msg: '模拟云端失败' } }) }
  const f11 = await sync.syncViaCloud(FAKE_USER, FAKE_PWD)
  kit.ok('F11 云端 code=-1 -> ok:false 且透传 msg', f11.ok === false && f11.msg === '模拟云端失败', '实际=' + JSON.stringify(f11))

  cloudImpl = function () {
    return Promise.resolve({ result: { code: 0, msg: 'success', data: { schedule: { courses: [] }, grades: null, gxk: null, exams: null } } })
  }
  const f12 = await sync.syncViaCloud(FAKE_USER, FAKE_PWD)
  kit.ok('F12 云端课表为空 -> 形状守卫拦截', f12.ok === false && /课表数据不完整/.test(f12.msg), '实际=' + JSON.stringify(f12))
  cloudImpl = savedImpl

  // ── G. 清空 ──
  sync.clearLocalData()
  kit.ok('G1 clearLocalData 后缓存消失', wxStub.getStorageSync('localData') === '', '实际=' + JSON.stringify(wxStub.getStorageSync('localData')))
  kit.ok('G2 清空后 loadLocalData 返回 null', sync.loadLocalData() === null, '')

  // ── H. 页面读取路径 loadDataFor ──
  await sync.syncViaCloud(FAKE_USER, FAKE_PWD)
  let applied = null
  const r1 = await sync.loadDataFor({}, 'schedule', function (page, data, badge) { applied = { data: data, badge: badge } })
  kit.ok('H1 loadDataFor(schedule) 命中本地缓存', r1.source === 'local' && applied && applied.data.courses.length === 4,
    'source=' + r1.source + ' courses=' + (applied && applied.data ? applied.data.courses.length : 'n/a'))
  kit.ok('H2 loadDataFor 返回的数据键与云端一致', !!applied && Array.isArray(applied.data.courses), '')
  kit.info('badge 文案: ' + (applied ? applied.badge : 'n/a'))

  // ── H3. 空缓存 + 空快照 → 拿不到数据 → 空态（隐私：内置快照不得含任何个人数据）──
  sync.clearLocalData()
  let applied2 = null
  const r3 = await sync.loadDataFor({}, 'schedule', function (page, data, badge) { applied2 = { data: data, badge: badge } })
  // 快照本轮改为空占位（四分区皆 null）：空缓存时不得命中快照，只能走「暂无数据」空态
  kit.ok('H3 空缓存 + 空快照 -> 拿不到数据(source=none 且 data=null)',
    r3.source === 'none' && r3.data === null && applied2 && applied2.data === null,
    'source=' + r3.source + ' data=' + (applied2 ? JSON.stringify(applied2.data) : 'n/a'))
  kit.ok('H4 空缓存兜底文案提示「暂无数据/登录后同步」', !!applied2 && /暂无数据|登录后同步/.test(applied2.badge || ''),
    'badge=' + (applied2 ? applied2.badge : 'n/a'))
  kit.ok('H4b 空缓存兜底不误报「本地缓存」', !!applied2 && String(applied2.badge || '').indexOf('本地缓存') < 0,
    'badge=' + (applied2 ? applied2.badge : 'n/a'))

  // ── J. 硬编码学期常量的失效点（演示）──
  const badRaw = rawSchedule.items.map(function (it) { return Object.assign({}, it, { xnmc: '2026-2027学年' }) })
  const builtBad = mpBuild.buildSchedule(badRaw)
  // 本轮修复：学期过滤由「严格相等」改成「前缀锚定」isCurrentTerm()，
  // "2026-2027学年" 这类带后缀写法不再被滤掉 —— 原断言写的是旧 bug，本轮反转为回归护栏。
  kit.ok('J1 教务若返回 xnmc="2026-2027学年" -> 不被过滤(courses=4)（本轮前缀锚定修复的回归护栏）', builtBad.courses.length === 4,
    '实际 courses=' + builtBad.courses.length + ' unscheduled=' + builtBad.unscheduled.length)
  const numRaw = rawSchedule.items.map(function (it) {
    return (it.xnmc === '2026-2027' && String(it.xqmc) === '1') ? Object.assign({}, it, { xqmc: 1 }) : it
  })
  kit.ok('J2 教务若返回数字型 xqmc=1 -> 仍能命中(String 比较)', mpBuild.buildSchedule(numRaw).courses.length === 4,
    '实际 courses=' + mpBuild.buildSchedule(numRaw).courses.length)
  const oldRaw = rawSchedule.items.map(function (it) { return Object.assign({}, it, { xnmc: '2025-2026' }) })
  kit.ok('J3 教务若返回 xnmc="2025-2026" -> 仍被过滤(courses=0)（非本学期不得误选）',
    mpBuild.buildSchedule(oldRaw).courses.length === 0,
    '实际 courses=' + mpBuild.buildSchedule(oldRaw).courses.length)

  // ── K. 首次使用引导：栈内已有 login 时不重复导航（修复真机「莫名跳转」）──
  sync.clearLocalData()
  let kNav0 = wxStub._calls.nav.length

  // K1 正对照：空栈 + 未引导 → 会触发 navigateTo（证明栈检查不是一刀切禁用导航）
  global.getCurrentPages = function () { return [] }
  sync.guideFirstUse({}, function () {})
  kit.ok('K1 空栈时 guideFirstUse 仍引导一次(navigateTo 被调用)',
    wxStub._calls.nav.length === kNav0 + 1,
    'nav 次数增量=' + (wxStub._calls.nav.length - kNav0))

  // K2 反例：栈顶已是 login → 不调用 navigateTo
  let kNav1 = wxStub._calls.nav.length
  global.getCurrentPages = function () {
    return [{ route: 'pages/index/index' }, { route: 'pages/login/login' }]
  }
  sync.guideFirstUse({}, function () {})
  kit.ok('K2 栈顶已是 login 时 guideFirstUse 不调用 navigateTo',
    wxStub._calls.nav.length === kNav1,
    'nav 次数增量=' + (wxStub._calls.nav.length - kNav1))

  // K3 同一 page 实例只引导一次（__guided 一次性标志）
  let kNav2 = wxStub._calls.nav.length
  global.getCurrentPages = function () { return [] }
  const kPage3 = {}
  sync.guideFirstUse(kPage3, function () {})
  sync.guideFirstUse(kPage3, function () {})
  kit.ok('K3 同一 page 实例只引导一次(第二次不导航)',
    wxStub._calls.nav.length === kNav2 + 1,
    'nav 次数增量=' + (wxStub._calls.nav.length - kNav2))

  // K4 runSyncFlow confirm 分支：栈顶已是 login 时不调用 navigateTo
  global.getCurrentPages = function () {
    return [{ route: 'pages/index/index' }, { route: 'pages/login/login' }]
  }
  let kNav3 = wxStub._calls.nav.length
  const origShowModal = wxStub.showModal
  wxStub.showModal = function (o) {
    if (o && typeof o.success === 'function') o.success({ confirm: true, cancel: false })
  }
  await sync.runSyncFlow({}, '课表', function () {}).catch(function () {})
  wxStub.showModal = origShowModal
  kit.ok('K4 runSyncFlow confirm 且栈顶已是 login 时不调用 navigateTo',
    wxStub._calls.nav.length === kNav3,
    'nav 次数增量=' + (wxStub._calls.nav.length - kNav3))

  kit.finish('测试2/3 小程序侧 + 端到端')
}

run().catch(function (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})
