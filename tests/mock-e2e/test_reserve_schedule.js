'use strict'
/**
 * 测试：图书馆预约日程同步（本地缓存、今日时间轴、周课表卡片）
 * 纯函数与静态结构断言，离线运行，不访问真实服务。
 */
const fs = require('fs')
const path = require('path')
const kit = require('./lib/kit')
const paths = require('./lib/paths')
const { createWxStub } = require('./lib/wxstub')

const MINI_DIR = path.join(paths.PROJECT_ROOT, 'miniprogram')
const DATE = '2027-01-02'

function eventOf(extra) {
  return Object.assign({
    id: 'r1', app: 'study', groupLabel: '2–4楼研习室', itemId: 7164, name: '4楼研习室',
    date: DATE, startTime: '14:30', endTime: '15:30', status: 0, signInModel: 4,
  }, extra || {})
}

async function storeTests() {
  kit.out('=== 测试：预约事件本地缓存 ===')
  const wxStub = createWxStub()
  wxStub.cloud = { callFunction: function () { return Promise.reject(new Error('unused')) } }
  const prevWx = global.wx
  global.wx = wxStub
  delete require.cache[require.resolve(path.join(MINI_DIR, 'utils', 'reserve_events.js'))]
  const reserveEvents = require(path.join(MINI_DIR, 'utils', 'reserve_events.js'))
  const syncMod = require(path.join(MINI_DIR, 'utils', 'sync.js'))
  const libraryMod = require(path.join(MINI_DIR, 'utils', 'library.js'))
  try {
    reserveEvents.clear()
    kit.ok('S1 无效事件不入库', reserveEvents.upsert({ name: '缺日期' }).ok === false
      && reserveEvents.upsert(eventOf({ startTime: '25:00' })).ok === false
      && reserveEvents.loadEvents().length === 0)

    const first = reserveEvents.upsert(eventOf())
    const v1 = reserveEvents.version()
    kit.ok('S2 预约事件写入后可按日期读取', first.ok === true && first.changed === true
      && reserveEvents.loadEvents().length === 1 && reserveEvents.eventsForDate(DATE).length === 1
      && reserveEvents.eventsForDate('2027-01-03').length === 0
      && reserveEvents.loadEvents()[0].groupLabel === '2–4楼研习室'
      && reserveEvents.loadEvents()[0].startTime === '14:30')
    const same = reserveEvents.upsert(eventOf())
    kit.ok('S3 完全相同的事件重复写入不改变版本', same.ok === true && same.changed === false
      && reserveEvents.version() === v1)
    const updated = reserveEvents.upsert(eventOf({ status: 1, endTime: '16:00' }))
    const v2 = reserveEvents.version()
    kit.ok('S4 同一记录状态/时间变化时覆盖并更新版本', updated.changed === true
      && reserveEvents.loadEvents().length === 1 && reserveEvents.loadEvents()[0].status === 1
      && reserveEvents.loadEvents()[0].endTime === '16:00' && v2 !== v1)
    reserveEvents.upsert(eventOf({ id: 'r2', app: 'seminar', groupLabel: '5–7楼研讨室', name: '5楼研讨室', date: '2027-01-03', startTime: '09:30', endTime: '11:30' }))
    kit.ok('S5 多天多分组事件分别按日期取用', reserveEvents.loadEvents().length === 2
      && reserveEvents.eventsForDate('2027-01-03').length === 1
      && reserveEvents.eventsForDate('2027-01-03')[0].app === 'seminar'
      && reserveEvents.eventsForDate(DATE)[0].status === 1)
    const removed = reserveEvents.remove('r1', 'study')
    kit.ok('S6 取消后按分组移除对应事件', removed.changed === true
      && reserveEvents.loadEvents().length === 1 && reserveEvents.loadEvents()[0].id === 'r2'
      && reserveEvents.remove('not-exist', 'study').changed === false)
    const replaced = reserveEvents.replaceCurrent([
      eventOf({ id: 'r3', name: '2楼研习室' }),
      eventOf({ id: 'r4', app: 'seminar', name: '7楼研讨室', date: '2027-01-04' }),
    ])
    const v3 = reserveEvents.version()
    const replacedAgain = reserveEvents.replaceCurrent([
      eventOf({ id: 'r3', name: '2楼研习室' }),
      eventOf({ id: 'r4', app: 'seminar', name: '7楼研讨室', date: '2027-01-04' }),
    ])
    kit.ok('S7 云端当前预约整体替换缓存，重复同步不抖动版本', replaced.ok === true && replaced.changed === true
      && reserveEvents.loadEvents().length === 2 && replacedAgain.changed === false
      && reserveEvents.version() === v3)

    const noCloud = await reserveEvents.refreshFromCloud({ force: true })
    kit.ok('S8 未初始化云能力时后台同步静默跳过', noCloud.ok === false && noCloud.changed === false)

    let currentCalls = 0
    let rows = [eventOf({ id: 'r5', name: '3楼研习室', startTime: '10:00', endTime: '11:00' })]
    syncMod.queryReserveCurrent = function () {
      currentCalls++
      return Promise.resolve({ ok: true, data: { rows: rows } })
    }
    libraryMod.saveTicket('ticket-schedule-test')
    const synced = await reserveEvents.refreshFromCloud({ force: true })
    kit.ok('S9 后台同步使用云端当前预约覆盖本地', synced.ok === true && synced.changed === true
      && currentCalls === 1 && reserveEvents.loadEvents().length === 1
      && reserveEvents.loadEvents()[0].id === 'r5' && reserveEvents.loadEvents()[0].name === '3楼研习室')
    const throttled = await reserveEvents.refreshFromCloud()
    kit.ok('S10 默认新鲜期内不重复请求云端', throttled.ok === true && throttled.skipped === 'fresh'
      && throttled.changed === false && currentCalls === 1)
    rows = []
    const cleaned = await reserveEvents.refreshFromCloud({ force: true })
    kit.ok('S11 外部取消/结束后云端同步会清理本地日程', cleaned.changed === true
      && currentCalls === 2 && reserveEvents.loadEvents().length === 0)

    rows = [eventOf({ id: 'r6' })]
    syncMod.queryReserveCurrent = function () {
      currentCalls++
      return Promise.resolve({ ok: false, msg: '网络异常' })
    }
    const failed = await reserveEvents.refreshFromCloud({ force: true })
    kit.ok('S12 同步失败时保留旧缓存且不抛错', failed.ok === false && failed.changed === false
      && reserveEvents.loadEvents().length === 0 && currentCalls === 3)
    libraryMod.clearTicket()
    const skippedAuth = await reserveEvents.refreshFromCloud({ force: true })
    kit.ok('S13 无学习通凭证时不请求当前预约', skippedAuth.ok === false && skippedAuth.skipped === 'auth'
      && currentCalls === 3)
    reserveEvents.upsert(eventOf({ id: 'r7' }))
    syncMod.clearLocalData()
    kit.ok('S14 清缓存或切换账号后旧预约日程不再展示',
      reserveEvents.loadEvents().length === 0 && wxStub.getStorageSync(reserveEvents.STORE_KEY) === '')
  } finally {
    if (prevWx === undefined) delete global.wx
    else global.wx = prevWx
  }
}

function timelineTests() {
  kit.out('=== 测试：今日时间轴合并预约 ===')
  const scheduleUtil = require(path.join(MINI_DIR, 'utils', 'schedule_util.js'))
  const base = {
    dateStr: DATE,
    todayStr: DATE,
    nowMinutes: -1,
    mySchedule: null,
    exams: [],
    tempEvents: [{ id: 't1', date: DATE, title: '讨论作业', time: '15:00', endTime: '16:00' }],
    reserveEvents: [
      eventOf(),
      eventOf({ id: 'other-day', date: '2027-01-03' }),
      eventOf({ id: 'no-end', startTime: '18:00', endTime: '' }),
    ],
  }
  const tl = scheduleUtil.buildDayTimeline(base)
  const reserves = tl.nodes.filter(function (n) { return n.kind === 'reserve' })
  const temp = tl.nodes.filter(function (n) { return n.kind === 'temp' })[0]
  const first = reserves[0]
  kit.ok('T1 当日预约生成时间轴节点并忽略其他日期',
    reserves.length === 2 && reserves[0].id === 'r1' && reserves[1].id === 'no-end'
      && first.owner === 'me' && first.ownerLabel === '预约'
      && first.title === '4楼研习室' && first.groupLabel === '2–4楼研习室'
      && first.startTime === '14:30' && first.endTime === '15:30'
      && first.startMin === 870 && first.endMin === 930
      && first.timeText === '14:30-15:30' && first.statusLabel === '待使用'
      && first.color === '#0F766E' && first.isPrivate === false)
  kit.ok('T2 无结束时间预约节点按开始时间展示',
    reserves[1].startMin === 1080 && reserves[1].endMin === 1080
      && reserves[1].timeText === '18:00' && reserves[1].endTime === '')
  kit.ok('T3 临时安排可检测到与预约时段重叠', temp && temp.hasOverlap === true && temp.overlapText === '时段重叠')
  const noReserve = scheduleUtil.buildDayTimeline(Object.assign({}, base, { reserveEvents: [] }))
  const tempNo = noReserve.nodes.filter(function (n) { return n.kind === 'temp' })[0]
  kit.ok('T4 没有预约时临时安排不误报重叠', tempNo && tempNo.hasOverlap === false
    && noReserve.nodes.every(function (n) { return n.kind !== 'reserve' }))
  const overlapping = scheduleUtil.buildDayTimeline(Object.assign({}, base, {
    tempEvents: [{ id: 't2', date: DATE, title: '同一时段', time: '14:30', endTime: '15:30' }],
  }))
  const sameStart = overlapping.nodes.filter(function (n) { return n.startMin === 870 })
  kit.ok('T5 同一开始时间时预约节点排在临时安排之前',
    sameStart.length === 2 && sameStart[0].kind === 'reserve' && sameStart[1].kind === 'temp')
}

function weekCardTests() {
  kit.out('=== 测试：周课表预约卡片 ===')
  const reserveEvents = require(path.join(MINI_DIR, 'utils', 'reserve_events.js'))
  const build = require(path.join(MINI_DIR, 'utils', 'build.js'))
  const days = [
    { label: '一', dateStr: '2026-12-28', date: '12/28' },
    { label: '二', dateStr: '2026-12-29', date: '12/29' },
    { label: '三', dateStr: '2026-12-30', date: '12/30' },
    { label: '四', dateStr: '2026-12-31', date: '12/31' },
    { label: '五', dateStr: '2027-01-01', date: '01/01' },
    { label: '六', dateStr: '2027-01-02', date: '01/02' },
    { label: '日', dateStr: '2027-01-03', date: '01/03' },
  ]
  const cols = reserveEvents.buildWeekCards([
    eventOf(),
    eventOf({ id: 'sun', app: 'seminar', groupLabel: '5–7楼研讨室', name: '5楼研讨室', date: '2027-01-03', startTime: '08:30', endTime: '09:30' }),
    eventOf({ id: 'outside', date: '2027-01-05' }),
    eventOf({ id: 'short', date: '2027-01-01', startTime: '12:00', endTime: '12:10' }),
  ], days, build.SECTION_TIMES, 100, 10)
  const sat = cols[5] && cols[5][0]
  const sun = cols[6] && cols[6][0]
  const fri = cols[4] && cols[4][0]
  kit.ok('W1 预约按日期落入周课表对应列', cols.length === 7 && cols[5].length === 1
    && cols[6].length === 1 && cols[4].length === 1
    && cols[0].length === 0 && sat.date === DATE && sat.dayIdx === 5 && sun.dayIdx === 6)
  kit.ok('W2 预约时间转换为网格纵坐标与高度',
    sat.kind === 'reserve' && sat.startTime === '14:30' && sat.endTime === '15:30'
      && sat.top === 400 && sat.height === 122
      && sun.top === 44 && sun.height === 122)
  kit.ok('W3 周课表预约卡字段兼容课程模板且标记为预约',
    sat.owner === 'me' && sat.ownerLabel === '预约' && sat.name === '4楼研习室'
      && sat.title === '4楼研习室' && sat.groupLabel === '2–4楼研习室'
      && sat.timeText === '14:30-15:30' && sat.color === '#0F766E'
      && sat.active === true && sat.timing && sat.timing.cardTime === ''
      && sat.key.indexOf('reserve|') === 0)
  kit.ok('W4 过短的预约卡片保留最小可点高度', fri && fri.height === 64 && fri.top === 400)
  const noStart = reserveEvents.buildWeekCards([eventOf()], [
    { label: '一', dateStr: '' }, { label: '二', dateStr: '' }, { label: '三', dateStr: '' },
    { label: '四', dateStr: '' }, { label: '五', dateStr: '' }, { label: '六', dateStr: '' }, { label: '日', dateStr: '' },
  ], build.SECTION_TIMES, 100, 10)
  kit.ok('W5 无日期表头时不显示预约卡片', noStart.every(function (list) { return list.length === 0 }))
  kit.ok('W6 周坐标函数不修改传入事件', (function () {
    const input = [eventOf()]
    reserveEvents.buildWeekCards(input, days, build.SECTION_TIMES, 100, 10)
    return input.length === 1 && input[0].top === undefined && input[0].kind === undefined
  })())
}

function integrationTests() {
  kit.out('=== 测试：页面接入点 ===')
  const todayJs = fs.readFileSync(path.join(MINI_DIR, 'pages', 'today', 'today.js'), 'utf8')
  const todayWxml = fs.readFileSync(path.join(MINI_DIR, 'pages', 'today', 'today.wxml'), 'utf8')
  const todayWxss = fs.readFileSync(path.join(MINI_DIR, 'pages', 'today', 'today.wxss'), 'utf8')
  const indexJs = fs.readFileSync(path.join(MINI_DIR, 'pages', 'index', 'index.js'), 'utf8')
  const indexWxml = fs.readFileSync(path.join(MINI_DIR, 'pages', 'index', 'index.wxml'), 'utf8')
  const indexWxss = fs.readFileSync(path.join(MINI_DIR, 'pages', 'index', 'index.wxss'), 'utf8')
  const reserveJs = fs.readFileSync(path.join(MINI_DIR, 'pages', 'reserve', 'reserve.js'), 'utf8')
  const reserveWxml = fs.readFileSync(path.join(MINI_DIR, 'pages', 'reserve', 'reserve.wxml'), 'utf8')
  const reserveWxss = fs.readFileSync(path.join(MINI_DIR, 'pages', 'reserve', 'reserve.wxss'), 'utf8')
  kit.ok('G1 今日页读取预约缓存、传入时间轴并后台校准',
    todayJs.indexOf('reserveEvents.eventsForDate(dateStr)') >= 0
      && todayJs.indexOf('reserveEvents: cached.reserves') >= 0
      && todayJs.indexOf('reserveEvents.refreshFromCloud()') >= 0
      && todayJs.indexOf("kind === 'reserve'") >= 0
      && todayJs.indexOf('/pages/reserve/reserve?tab=history') >= 0)
  kit.ok('G2 今日时间轴模板展示预约卡片且无编辑删除入口',
    (todayWxml.match(/kind === 'reserve'/g) || []).length === 1
      && todayWxml.indexOf('tl-card-reserve') >= 0 && todayWxml.indexOf('owner-reserve') >= 0
      && todayWxss.indexOf('.tl-card-reserve') >= 0 && todayWxss.indexOf('.owner-reserve') >= 0)
  const reserveBlock = todayWxml.slice(todayWxml.indexOf("item.kind === 'reserve'"), todayWxml.indexOf('个人临时安排卡片'))
  kit.ok('G3 预约卡片不渲染临时安排的编辑/删除操作',
    reserveBlock.indexOf('onDeleteTemp') < 0 && reserveBlock.indexOf('onOpenEditTemp') < 0
      && reserveBlock.indexOf('onToggleTempDone') < 0 && reserveBlock.indexOf('onNodeTap') >= 0)
  kit.ok('G4 周课表合并预约卡片并支持跳转我的预约',
    indexJs.indexOf('buildWeekCards(') >= 0 && indexJs.indexOf('reserveCols[d]') >= 0
      && indexJs.indexOf("card.kind === 'reserve'") >= 0
      && indexJs.indexOf('/pages/reserve/reserve?tab=history') >= 0)
  kit.ok('G5 周课表模板区分预约卡片并带专属样式',
    indexWxml.indexOf("c.kind !== 'reserve'") >= 0 && indexWxml.indexOf('reserve-card') >= 0
      && indexWxml.indexOf('reserve-pill') >= 0 && indexWxml.indexOf('reserve-time') >= 0
      && indexWxss.indexOf('.course-card.reserve-card') >= 0 && indexWxss.indexOf('.reserve-pill') >= 0)
  kit.ok('G6 我的预约提供取消入口与确认交互',
    reserveJs.indexOf('sync.cancelReserveBooking(') >= 0 && reserveJs.indexOf('onCancelHistory') >= 0
      && reserveJs.indexOf('onCancelSuccess') >= 0 && reserveJs.indexOf('reserveEvents.remove(') >= 0
      && reserveJs.indexOf('reserveEvents.upsert(') >= 0
      && reserveWxml.indexOf('catchtap="onCancelHistory"') >= 0
      && reserveWxml.indexOf('bindtap="onCancelSuccess"') >= 0
      && reserveWxml.indexOf('history-cancel-btn') >= 0 && reserveWxss.indexOf('.history-cancel-btn') >= 0)
  kit.ok('G7 预约页带 tab=history 进入直接打开我的预约',
    reserveJs.indexOf('options.tab ===') >= 0 && reserveJs.indexOf("that._pendingMode === 'history'") >= 0)
  const modalBlocks = reserveJs.split('wx.showModal({').slice(1).map(function (part) { return part.slice(0, 800) })
  kit.ok('G8 可取消状态下才显示取消按钮', reserveJs.indexOf("canCancel: !row.cancelled && Number(row.status) === 0 && !!row.id") >= 0
    && reserveWxml.indexOf('wx:if="{{item.canCancel}}"') >= 0
    && reserveWxml.indexOf('wx:if="{{success.canCancel && success.reserveUserId}}"') >= 0)
  kit.ok('G9 预约相关 wx.showModal 均有 fail 回调',
    modalBlocks.length >= 3 && modalBlocks.every(function (block) { return /fail:\s*function/.test(block) }))
}

async function run() {
  await storeTests()
  timelineTests()
  weekCardTests()
  integrationTests()
  kit.finish('预约取消与日程同步')
}

run().catch(function (e) {
  console.error(e)
  process.exitCode = 1
})
