'use strict'
/**
 * 测试 8：本轮新契约专项（云函数降级契约 / 前端消费层 / 学期过滤回归护栏 / 隐私红线）
 *
 * 新契约（cloudfunctions/getSchedule）：
 *   成功 { code:0, msg:'success', data:{
 *        schedule:{...}, grades:{...}|null, gxk:{...}|null, exams:{...}|null,
 *        degraded:{ grades:boolean, exams:boolean } } }   // degraded 恒存在，位于 data 内
 *   失败 { code:-1, msg:'具体错误' }                     // 无 data、无 degraded
 *   课表源（选课记录）失败 → 整体 code:-1，不进 degraded
 *   前端 miniprogram/utils/sync.js：saveLocalData(built, termInfo, degraded)
 *        落盘 payload = 四类 + syncedAt + config + degraded
 *        degraded.grades → 成绩落盘 null；degraded.exams → 考试落盘 null
 */
const path = require('path')
const fs = require('fs')
const Module = require('module')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')
const createWxStub = require('./lib/wxstub.js').createWxStub

const FAKE_USER = '202600000000'
const FAKE_PWD = 'MockPass!2026'
const WRONG_PWD = 'WrongPwd!9999'
const FORBIDDEN_KEYS = ['sjhm', 'zjhm', 'xh', 'xm']
// mock 原始数据里真实存在的隐私取值（mockdata 三个文件都带 sjhm/zjhm/xh/xm）
const FORBIDDEN_VALUES = ['13800000000', '202600000000', '测试同学', '000000000000000000']

const cf = require(path.join(paths.CF_DIR, 'index.js'))
const mpBuild = require(paths.MP_BUILD)

// ── wx stub：cloud.callFunction 真实转调云函数 getSchedule ──
let cloudImpl = function (o) {
  return cf.main({ action: o.data.action, username: o.data.username, password: o.data.password })
    .then(function (r) { return { result: r } })
}
const wxStub = createWxStub({ callFunction: function (o) { return cloudImpl(o) } })
global.wx = wxStub

// sync.js 未导出 isValidSchedule；在**内存中**追加导出（不改项目文件）以便直接断言
const syncSrc = fs.readFileSync(paths.SYNC_FILE, 'utf8') + '\nmodule.exports.isValidSchedule = isValidSchedule;\n'
const mod = new Module(paths.SYNC_FILE, null)
mod.filename = paths.SYNC_FILE
mod.paths = Module._nodeModulePaths(path.dirname(paths.SYNC_FILE))
mod._compile(syncSrc, paths.SYNC_FILE)
const sync = mod.exports

function resetEnv() {
  delete process.env.KB_MOCK_FORCE_LOGIN_FAIL
  delete process.env.KB_MOCK_FAULT
  delete process.env.KB_MOCK_XNMC_FORMAT
  delete process.env.KB_MOCK_XNMC_OVERRIDE
}

async function run() {
  kit.out('=== 测试 8：本轮新契约专项 ===')

  // ───────── D. 云函数降级契约 ─────────
  resetEnv()
  const okRes = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  kit.ok('D1 成功返回恒含 degraded 键',
    !!(okRes.data && Object.prototype.hasOwnProperty.call(okRes.data, 'degraded')),
    'data keys=' + JSON.stringify(Object.keys(okRes.data || {})))
  kit.ok('D2 degraded 类型恰为 {grades:boolean, exams:boolean}',
    !!(okRes.data && okRes.data.degraded && typeof okRes.data.degraded === 'object' && !Array.isArray(okRes.data.degraded)
      && Object.keys(okRes.data.degraded).sort().join(',') === 'exams,grades'
      && typeof okRes.data.degraded.grades === 'boolean' && typeof okRes.data.degraded.exams === 'boolean'),
    '实际=' + JSON.stringify(okRes.data && okRes.data.degraded))
  kit.ok('D3 正常同步 degraded 两个标记均为 false',
    !!(okRes.data && okRes.data.degraded && okRes.data.degraded.grades === false && okRes.data.degraded.exams === false),
    '实际=' + JSON.stringify(okRes.data && okRes.data.degraded))
  kit.ok('D4 正常同步四类数据均非 null',
    !!(okRes.data && okRes.data.schedule && okRes.data.grades && okRes.data.gxk && okRes.data.exams),
    'grades=' + (okRes.data && okRes.data.grades ? 'ok' : 'null') + ' gxk=' + (okRes.data && okRes.data.gxk ? 'ok' : 'null') + ' exams=' + (okRes.data && okRes.data.exams ? 'ok' : 'null'))

  // 成绩端点失败
  process.env.KB_MOCK_FAULT = 'grades'
  const gRes = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  kit.ok('D5 成绩端点失败 -> data.grades === null', !!(gRes.data && gRes.data.grades === null), '实际=' + JSON.stringify(gRes.data && gRes.data.grades))
  kit.ok('D6 成绩端点失败 -> degraded.grades === true', !!(gRes.data && gRes.data.degraded && gRes.data.degraded.grades === true), '实际=' + JSON.stringify(gRes.data && gRes.data.degraded))
  kit.ok('D7 成绩端点失败 -> gxk 同步为 null', !!(gRes.data && gRes.data.gxk === null), '实际=' + JSON.stringify(gRes.data && gRes.data.gxk))
  kit.ok('D8 成绩端点失败 -> exams 仍有值且 degraded.exams === false',
    !!(gRes.data && gRes.data.exams && gRes.data.exams.exams && gRes.data.exams.exams.length > 0
      && gRes.data.degraded && gRes.data.degraded.exams === false),
    'exams=' + (gRes.data && gRes.data.exams ? gRes.data.exams.exams.length : 'n/a') + ' degraded=' + JSON.stringify(gRes.data && gRes.data.degraded))

  // 考试端点失败
  process.env.KB_MOCK_FAULT = 'exams'
  const eRes = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  kit.ok('D9 考试端点失败 -> data.exams === null', !!(eRes.data && eRes.data.exams === null), '实际=' + JSON.stringify(eRes.data && eRes.data.exams))
  kit.ok('D10 考试端点失败 -> degraded.exams === true', !!(eRes.data && eRes.data.degraded && eRes.data.degraded.exams === true), '实际=' + JSON.stringify(eRes.data && eRes.data.degraded))
  kit.ok('D11 考试端点失败 -> grades 仍有值且 degraded.grades === false',
    !!(eRes.data && eRes.data.grades && eRes.data.grades.courses && eRes.data.grades.courses.length > 0
      && eRes.data.degraded && eRes.data.degraded.grades === false),
    'grades=' + (eRes.data && eRes.data.grades ? eRes.data.grades.courses.length : 'n/a') + ' degraded=' + JSON.stringify(eRes.data && eRes.data.degraded))

  // 课表源失败
  process.env.KB_MOCK_FAULT = 'electives'
  const fRes = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  kit.ok('D12 课表源失败 -> code === -1', fRes.code === -1, '实际 code=' + fRes.code + ' msg=' + JSON.stringify(fRes.msg))
  kit.ok('D13 课表源失败 -> 返回体无 data 键', !Object.prototype.hasOwnProperty.call(fRes, 'data'), 'keys=' + JSON.stringify(Object.keys(fRes)))
  kit.ok('D14 课表源失败 -> 返回体无 degraded 键（整体失败不进降级契约）', !Object.prototype.hasOwnProperty.call(fRes, 'degraded'), 'keys=' + JSON.stringify(Object.keys(fRes)))
  kit.ok('D15 失败返回体只有 code/msg 两个键', Object.keys(fRes).sort().join(',') === 'code,msg', 'keys=' + JSON.stringify(Object.keys(fRes)))
  resetEnv()

  // ───────── E. 前端消费层（degraded -> 本地缓存）─────────
  sync.clearLocalData()
  const s1 = await sync.syncViaCloud(FAKE_USER, FAKE_PWD)
  const stored1 = wxStub.getStorageSync('localData')
  kit.ok('E1 syncViaCloud 正常同步 -> ok:true', !!(s1 && s1.ok === true), '实际=' + JSON.stringify(s1 && s1.ok) + ' msg=' + (s1 && s1.msg))
  kit.ok('E2 正常同步 -> 本地缓存四类齐全',
    !!stored1 && ['schedule', 'grades', 'gxk', 'exams'].every(function (k) { return stored1[k] !== null && stored1[k] !== undefined }),
    '实际 keys=' + JSON.stringify(Object.keys(stored1 || {})))
  kit.ok('E3 正常同步 -> 落盘 payload 含 degraded 键且两标记为 false',
    !!(stored1 && stored1.degraded && stored1.degraded.grades === false && stored1.degraded.exams === false),
    '实际=' + JSON.stringify(stored1 && stored1.degraded))
  kit.ok('E4 正常同步 -> syncViaCloud 返回值透传 degraded 标记',
    !!(s1 && s1.degraded && s1.degraded.grades === false && s1.degraded.exams === false),
    '实际=' + JSON.stringify(s1 && s1.degraded))

  // 成绩端点失败 -> 缓存 grades=null、exams 仍有值
  sync.clearLocalData()
  process.env.KB_MOCK_FAULT = 'grades'
  const s2 = await sync.syncViaCloud(FAKE_USER, FAKE_PWD)
  const stored2 = wxStub.getStorageSync('localData')
  kit.ok('E5 degraded.grades -> syncViaCloud 仍返回 ok:true（课表有效）', !!(s2 && s2.ok === true), '实际=' + JSON.stringify(s2 && s2.ok))
  kit.ok('E6 degraded.grades -> 本地缓存 grades === null', !!stored2 && stored2.grades === null, '实际=' + JSON.stringify(stored2 && stored2.grades))
  kit.ok('E7 degraded.grades -> 本地缓存 exams 仍有值',
    !!(stored2 && stored2.exams && Array.isArray(stored2.exams.exams) && stored2.exams.exams.length > 0),
    '实际=' + (stored2 && stored2.exams ? stored2.exams.exams.length : 'n/a'))
  kit.ok('E8 degraded.grades -> 本地缓存 gxk === null（由成绩推导）', !!stored2 && stored2.gxk === null, '实际=' + JSON.stringify(stored2 && stored2.gxk))
  kit.ok('E9 degraded.grades -> 本地缓存 degraded 标记落盘',
    !!(stored2 && stored2.degraded && stored2.degraded.grades === true && stored2.degraded.exams === false),
    '实际=' + JSON.stringify(stored2 && stored2.degraded))
  let appliedG = null
  const rG = await sync.loadDataFor({}, 'grades', function (page, data, badge) { appliedG = { data: data, badge: badge } })
  // 内置快照本轮改为空占位：缓存 grades=null 时不得从快照补数据，只能走「暂无数据」空态
  kit.ok('E10 degraded.grades + 空快照 -> loadDataFor(grades) 走空态(source=none, data=null)',
    rG.source === 'none' && rG.data === null && !!appliedG && appliedG.data === null,
    'source=' + rG.source + ' data=' + (appliedG ? JSON.stringify(appliedG.data) : 'n/a') + ' badge=' + (appliedG ? appliedG.badge : 'n/a'))

  // 考试端点失败 -> 缓存 exams=null、grades 仍有值
  sync.clearLocalData()
  process.env.KB_MOCK_FAULT = 'exams'
  const s3 = await sync.syncViaCloud(FAKE_USER, FAKE_PWD)
  const stored3 = wxStub.getStorageSync('localData')
  kit.ok('E11 degraded.exams -> 本地缓存 exams === null', !!stored3 && stored3.exams === null, '实际=' + JSON.stringify(stored3 && stored3.exams))
  kit.ok('E12 degraded.exams -> 本地缓存 grades 仍有值',
    !!(stored3 && stored3.grades && Array.isArray(stored3.grades.courses) && stored3.grades.courses.length > 0),
    '实际=' + (stored3 && stored3.grades ? stored3.grades.courses.length : 'n/a'))
  kit.ok('E13 degraded.exams -> 本地缓存 degraded.exams === true',
    !!(stored3 && stored3.degraded && stored3.degraded.exams === true && stored3.degraded.grades === false),
    '实际=' + JSON.stringify(stored3 && stored3.degraded))
  resetEnv()

  // ───────── T. 学期过滤回归护栏（isCurrentTerm 前缀锚定）─────────
  kit.ok('T1 isCurrentTerm("2026-2027学年") 命中当前学期',
    mpBuild.isCurrentTerm({ xnmc: '2026-2027学年', xqmc: '1' }) === true,
    '实际=' + mpBuild.isCurrentTerm({ xnmc: '2026-2027学年', xqmc: '1' }))
  kit.ok('T2 isCurrentTerm("2025-2026") 不命中当前学期',
    mpBuild.isCurrentTerm({ xnmc: '2025-2026', xqmc: '1' }) === false,
    '实际=' + mpBuild.isCurrentTerm({ xnmc: '2025-2026', xqmc: '1' }))
  kit.ok('T3 isCurrentTerm("2026-2027") 仍命中',
    mpBuild.isCurrentTerm({ xnmc: '2026-2027', xqmc: '1' }) === true,
    '实际=' + mpBuild.isCurrentTerm({ xnmc: '2026-2027', xqmc: '1' }))
  kit.ok('T4 学年命中但学期号不符仍不命中(xqmc=2)',
    mpBuild.isCurrentTerm({ xnmc: '2026-2027学年', xqmc: '2' }) === false,
    '实际=' + mpBuild.isCurrentTerm({ xnmc: '2026-2027学年', xqmc: '2' }))
  process.env.KB_MOCK_XNMC_FORMAT = '学年'
  const tRes = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  kit.ok('T5 云端：xnmc="2026-2027学年" -> 同步成功且课表 4 条',
    tRes.code === 0 && !!(tRes.data && tRes.data.schedule && tRes.data.schedule.courses.length === 4),
    'code=' + tRes.code + ' courses=' + (tRes.data && tRes.data.schedule ? tRes.data.schedule.courses.length : 'n/a'))
  delete process.env.KB_MOCK_XNMC_FORMAT
  process.env.KB_MOCK_XNMC_OVERRIDE = '2025-2026'
  const tRes2 = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  kit.ok('T6 云端：xnmc="2025-2026" -> 课表全被过滤 -> 整体失败 code=-1',
    tRes2.code === -1, 'code=' + tRes2.code + ' msg=' + JSON.stringify(tRes2.msg))
  delete process.env.KB_MOCK_XNMC_OVERRIDE

  // ───────── P. 隐私红线 ─────────
  const keyMap = kit.collectKeys(okRes.data)
  const leaked = FORBIDDEN_KEYS.filter(function (k) { return keyMap[k] })
  kit.ok('P1 云函数返回体不含 sjhm/zjhm/xh/xm 键', leaked.length === 0, '泄漏=' + JSON.stringify(leaked))
  const rawJson = JSON.stringify(okRes.data)
  const hitVals = FORBIDDEN_VALUES.filter(function (v) { return rawJson.indexOf(v) >= 0 })
  kit.ok('P2 云函数返回体不含手机号/学号/姓名/证件号取值', hitVals.length === 0, '命中=' + JSON.stringify(hitVals))
  kit.ok('P3 明文密码不出现在云函数返回值', JSON.stringify(okRes).indexOf(FAKE_PWD) < 0, '')
  process.env.KB_MOCK_FORCE_LOGIN_FAIL = '1'
  const pRes = await cf.main({ action: 'sync', username: FAKE_USER, password: WRONG_PWD })
  kit.ok('P4 错误消息不含明文密码', JSON.stringify(pRes).indexOf(WRONG_PWD) < 0, 'msg=' + JSON.stringify(pRes.msg))
  kit.ok('P5 失败返回体无 data / 无 degraded',
    !Object.prototype.hasOwnProperty.call(pRes, 'data') && !Object.prototype.hasOwnProperty.call(pRes, 'degraded'),
    'keys=' + JSON.stringify(Object.keys(pRes)))
  resetEnv()
  const storedKeys = kit.collectKeys(stored1)
  const leaked2 = FORBIDDEN_KEYS.filter(function (k) { return storedKeys[k] })
  kit.ok('P6 前端缓存不含 sjhm/zjhm/xh/xm 键', leaked2.length === 0, '泄漏=' + JSON.stringify(leaked2))
  const storedJson = JSON.stringify(stored1 || {})
  const hitVals2 = FORBIDDEN_VALUES.filter(function (v) { return storedJson.indexOf(v) >= 0 })
  kit.ok('P7 前端缓存不含手机号/学号/姓名/证件号取值', hitVals2.length === 0, '命中=' + JSON.stringify(hitVals2))
  kit.ok('P8 前端缓存不含明文密码', storedJson.indexOf(FAKE_PWD) < 0, '')

  kit.finish('测试8 新契约专项')
}

run().catch(function (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})
