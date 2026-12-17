var assert = require('assert')
var kit = require('./lib/kit.js')
var sync = require('../../miniprogram/utils/sync.js')
async function run() {
  var store = {}, resolve
  global.wx = {
    getStorageSync: function (key) { return store[key] },
    setStorageSync: function (key, value) { store[key] = value },
    removeStorageSync: function (key) { delete store[key] },
    cloud: { callFunction: function () { return new Promise(function (done) { resolve = done }) } }
  }
  sync.saveSessionTicket('old')
  var pending = sync.fetchCreditProgressViaTicket()
  sync.clearLocalData()
  sync.saveSessionTicket('new')
  resolve({ result: { code: 1002 } })
  var result = await pending
  assert.strictEqual(result.stale, true)
  assert.strictEqual(sync.loadSessionTicket(), 'new')
  sync.saveSessionTicket('old')
  pending = sync.fetchCreditProgressViaTicket()
  sync.clearLocalData()
  resolve({ result: { code: 0, data: { sessionTicket: 'resurrected', creditProgress: { source: 'N255076', earnedTotal: 5 } } } })
  assert.strictEqual((await pending).stale, true)
  assert.strictEqual(sync.loadSessionTicket(), '')
  assert.strictEqual(sync.loadCreditProgress(), null)
  kit.ok('旧请求不能写回或清除新账号会话', true)
  var source = { schedule: { courses: [{ name: 'A' }] }, grades: { courses: [] } }
  sync.saveLocalData(source)
  source.schedule.courses[0].name = 'mutated'
  var first = sync.loadLocalData()
  first.schedule.courses[0].name = 'changed'
  kit.ok('读写缓存均隔离引用', sync.loadLocalData().schedule.courses[0].name === 'A')
  var version = sync.getDataVersion()
  sync.clearLocalData()
  kit.ok('清缓存版本递增', sync.getDataVersion() === version + 1)
  sync.saveSessionTicket('mutex')
  pending = sync.syncViaTicket()
  var duplicate = await sync.syncViaTicket()
  kit.ok('并行同步互斥', duplicate.busy === true)
  sync.clearLocalData()
  resolve({ result: { code: 1002 } })
  await pending
  sync.saveLocalData({ schedule: { courses: [{ name: 'original' }] }, grades: { courses: [] } })
  store.courseNotes = { lesson: 'private' }
  global.wx.showActionSheet = function (opt) { opt.success({ tapIndex: 1 }) }
  global.wx.showModal = function (opt) { opt.success({ confirm: false }) }
  var cancelled = await sync.saveManualResult({ code: 0, data: { schedule: { courses: [{ name: 'new' }] } } })
  kit.ok('换号取消保留原账号资料', !cancelled.ok && store.courseNotes.lesson === 'private' && sync.loadLocalData().schedule.courses[0].name === 'original')
  global.wx.showModal = function (opt) { opt.success({ confirm: true }) }
  var changed = await sync.saveManualResult({ code: 0, data: { schedule: { courses: [{ name: 'new' }] } } })
  kit.ok('二次确认换号清除个人资料', changed.ok && !store.courseNotes && sync.loadLocalData().schedule.courses[0].name === 'new')
  sync.saveSessionTicket('prior')
  var prior = sync.syncViaTicket()
  sync.saveCloudResult({code:0,data:{sessionTicket:'current',schedule:{courses:[{name:'current'}]}}},'current',true)
  resolve({result:{code:0,data:{sessionTicket:'expired',schedule:{courses:[{name:'prior'}]}}}})
  kit.ok('旧成功响应不能覆盖已切换的课表和票据', (await prior).stale && sync.loadSessionTicket() === 'current' && sync.loadLocalData().schedule.courses[0].name === 'current')
  store.courseNotes={lesson:'keep'}
  var write=wx.setStorageSync
  wx.setStorageSync=function (key,v) { if (key===sync.LOCAL_KEY) throw new Error('full'); write(key,v) }
  var failed = await sync.saveManualResult({code:0,data:{schedule:{courses:[{name:'rejected'}]}}})
  wx.setStorageSync=write
  kit.ok('切换失败回滚个人资料和原票据', !failed.ok && store.courseNotes.lesson==='keep' && sync.loadSessionTicket()==='current')
  var courses=[{name:'math'}]
  sync.saveLocalData({schedule:{courses:courses,semester:{yearText:'2026-2027',term:1},terms:[{key:'2026-2027-1',courses:courses}]}})
  sync.invalidateLocalData()
  kit.ok('课表仅落盘一份，重启后能还原', !store.localData.schedule.terms[0].courses && sync.loadLocalData().schedule.terms[0].courses[0].name==='math')
  kit.finish('v1.4.0 数据完整性')
}
module.exports = run
if (require.main === module) run().catch(function (e) { console.error(e); process.exitCode = 1 })
