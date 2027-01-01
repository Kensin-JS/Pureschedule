'use strict'
/**
 * 测试：图书馆研习室预约（查询白名单、课表匹配、时段选择和提交反馈）
 * 全部使用离线假数据，不访问真实超星接口，不包含任何真实 Cookie、学号或姓名。
 */
const path = require('path')
const fs = require('fs')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')
const createWxStub = require('./lib/wxstub.js').createWxStub

const reserveCloud = require(path.join(paths.PROJECT_ROOT, 'cloudfunctions', 'chaoxing', 'reserve.js'))
const internal = reserveCloud._internal
const miniDir = path.join(paths.PROJECT_ROOT, 'miniprogram')
const reserveUtil = require(path.join(miniDir, 'utils', 'reserve.js'))
const scheduleUtil = require(path.join(miniDir, 'utils', 'schedule_util.js'))
const library = require(path.join(miniDir, 'utils', 'library.js'))

const COOKIE = 'oa_uid=555; _uid=999; x=1'
const ENC = '0123456789abcdef'
const RULES = {
  advanceDays: 3,
  advanceTime: '22:00',
  openTimeType: 0,
  leastDays: 0,
  leastTime: '14:00',
  allowReserveNowTime: 0,
  allowReserveSameTime: 1,
  allowReserveItemSameTime: 0,
  durationLimitOpen: 1,
  durationLimitMin: 120,
  numLimit: 1,
  reserveNum: 1,
  minUserNum: 1,
  maxUserNum: 20,
  timeUnit: 0,
  multiReserve: 0,
  selectMode: 1,
  selectWay: 0,
  dialogTitle: '温馨提示',
  dialogContent: '<p>内部规则</p>',
}

function cnMs(dateStr, timeStr) {
  const dateParts = dateStr.split('-').map(Number)
  const timeParts = timeStr.split(':').map(Number)
  return Date.UTC(dateParts[0], dateParts[1] - 1, dateParts[2], timeParts[0], timeParts[1], 0, 0) - 8 * 3600 * 1000
}

const NOW = cnMs('2026-12-31', '16:15')

function jsonResponse(obj) {
  return { status: 200, headers: {}, data: JSON.stringify(obj) }
}
function okResponse(data) {
  return jsonResponse({ success: true, data: data })
}
function htmlResponse(html) {
  return { status: 200, headers: {}, data: html }
}

function makeTransport(routes, calls) {
  return function (options) {
    if (calls) {
      calls.push({
        method: options.method,
        url: options.url,
        params: options.params || null,
        data: options.data || '',
        headers: options.headers || {},
      })
    }
    const u = new URL(options.url)
    const key = options.method + ' ' + u.pathname
    const handler = routes[key]
    if (!handler) return Promise.resolve({ status: 404, headers: {}, data: '"not found"' })
    return Promise.resolve(typeof handler === 'function' ? handler(options) : handler)
  }
}

function depsOf(routes, calls) {
  return { request: makeTransport(routes, calls), now: function () { return NOW } }
}

const ROOMS = [
  {
    id: 7162, name: '2楼研习室', advanceDays: 14, reserveId: 4085, resvAppId: 4085,
    reserveIntervalList: [
      { week: 1, available: 1, startTime: '08:30', endTime: '21:30' },
      { week: 2, available: 1, startTime: '08:30', endTime: '21:30' },
    ],
    customFormConfig: '内部表单', uname: '读者甲', uid: 555,
  },
  {
    id: 7164, name: '4楼研习室', advanceDays: 14, reserveId: 4085, resvAppId: 4085,
    reserveIntervalList: [{ week: 1, available: 1, startTime: '08:30', endTime: '21:30' }],
    customFormConfig: '内部表单', uname: '读者甲', uid: 555,
  },
  {
    id: 7163, name: '3楼研习室', advanceDays: 14, reserveId: 4085, resvAppId: 4085,
    reserveIntervalList: [{ week: 1, available: 1, startTime: '08:30', endTime: '21:30' }],
    customFormConfig: '内部表单', uname: '读者甲', uid: 555,
  },
]

function baseRoutes(serverNow, overrides) {
  return Object.assign({
    'GET /front/web/apps/reservepc/index': htmlResponse('<html><script>var reserveIdEnc = \'' + ENC + '\';</script></html>'),
    'POST /data/apps/reserve/special/rule': okResponse({ serverNow: serverNow || NOW }),
    'POST /data/apps/reserve/info': okResponse({ loginStatus: true, reserveData: RULES }),
    'POST /data/apps/reserve/item/list/time': okResponse({ reserveItemList: ROOMS, reserveUserList: [{ uid: 999, uname: '读者甲' }] }),
  }, overrides || {})
}

function slotDef(id, startTime, endTime, available, userNum) {
  return {
    id: id, startTime: startTime, endTime: endTime, available: available === undefined ? 1 : available,
    userNum: userNum === undefined ? 1 : userNum, week: 4, index: 0, intervalBetweenId: 5157,
  }
}

function occupancyRow(intervalId, date, startTime, endTime, uid, status, reserveNum) {
  return {
    reserveIntervalId: intervalId,
    starttime: cnMs(date, startTime),
    endtime: cnMs(date, endTime),
    today: date,
    uid: uid,
    status: status,
    reserveNum: reserveNum === undefined ? 1 : reserveNum,
    remark: '读者私密备注',
    uname: '读者甲',
  }
}

function makeBoardRoutes() {
  const templates = {
    4: [
      slotDef(101, '08:30', '09:30', 1, 1),
      slotDef(102, '16:30', '17:30', 1, 1),
      slotDef(103, '17:30', '18:30', 1, 1),
      slotDef(104, '18:30', '19:30', 0, 1),
      slotDef(105, '19:30', '20:30', 1, 1),
      slotDef(106, '20:30', '21:30', 1, 2),
    ],
    5: [slotDef(110, '08:30', '09:30', 1, 1), slotDef(111, '09:30', '10:30', 1, 1)],
    6: [
      slotDef(201, '10:30', '11:30', 1, 1),
      slotDef(202, '11:30', '12:30', 1, 1),
      slotDef(203, '12:30', '13:30', 0, 1),
      slotDef(204, '13:30', '14:30', 1, 1),
    ],
  }
  const rows = [
    occupancyRow(102, '2026-12-31', '16:30', '17:30', 999, 0),
    occupancyRow(103, '2026-12-31', '17:30', '18:30', 555, 0),
    occupancyRow(106, '2026-12-31', '20:30', '21:30', 888, 0),
    occupancyRow(201, '2027-01-02', '10:30', '11:30', 777, 8),
    occupancyRow(204, '2027-01-02', '13:30', '14:30', 888, 0),
  ]
  return baseRoutes(NOW, {
    'GET /data/apps/reserve/item/detail': okResponse({
      loginStatus: true,
      reserveData: RULES,
      reserveItemData: {
        id: 7164,
        name: '4楼研习室',
        pauseDate: {
          dateJson: JSON.stringify([
            { startDate: '2027-01-01 00:00', endDate: '2027-01-02 00:00', reason: '' },
          ]),
        },
      },
      uname: '读者甲',
      sno: '内部学号',
    }),
    'GET /data/apps/reserve/item/setting': okResponse({
      commonIntervalMap: templates,
      hoildays: [],
      hoildayIntervalMap: {},
      reserveIntervalList: templates[4],
    }),
    'GET /data/apps/reserve/item/user/list': okResponse({
      expiredCountShow: false,
      expiredReserveList: [],
      reserveUserList: rows,
    }),
  })
}

async function serverTests() {
  kit.out('=== 测试：研习室云函数只读代理 ===')

  kit.ok('R1 normalizeCookie 去掉 Cookie: 前缀并拒绝换行/空值',
    internal.normalizeCookie(' Cookie: oa_uid=555; x=1 ') === 'oa_uid=555; x=1'
      && internal.normalizeCookie('a=1\r\nb=2') === ''
      && internal.normalizeCookie('no-equals') === ''
      && internal.normalizeCookie('') === '')
  kit.ok('R2 extractReserveIdEnc 从落地页内联脚本取值',
    internal.extractReserveIdEnc("reserveIdEnc: '0123456789abcdef'") === ENC
      && internal.extractReserveIdEnc('<html>用户登录</html>') === '')

  const plan3 = internal.computeDatePlan(NOW, RULES)
  const plan4 = internal.computeDatePlan(cnMs('2026-12-31', '22:30'), RULES)
  const planAt = internal.computeDatePlan(cnMs('2026-12-31', '22:00'), RULES)
  kit.ok('R3 日期窗口复刻页面 advanceDays/advanceTime 规则',
    plan3.dates.join(',') === '2026-12-31,2027-01-01,2027-01-02'
      && plan4.dates.length === 4 && plan4.dates[3] === '2027-01-03'
      && planAt.dates.length === 3)

  // ── 概览 ──
  const calls = []
  const overview = await reserveCloud.handle('reserveOverview', { cookie: COOKIE }, depsOf(baseRoutes(), calls))
  kit.ok('R4 概览返回 3 天日期与 3 个房间', overview.code === 0 && overview.data.dates.length === 3
    && overview.data.dates[2].date === '2027-01-02' && overview.data.rooms.length === 3
    && overview.data.rooms[0].id === 7162 && overview.data.rooms[0].name === '2楼研习室'
    && overview.data.rooms[0].openText === '08:30-21:30')
  kit.ok('R5 规则只返回白名单字段', overview.data.rules.durationLimitMin === 120
    && overview.data.rules.durationLimitOpen === 1 && overview.data.rules.advanceTime === '22:00'
    && !('dialogContent' in overview.data.rules) && !('dialogTitle' in overview.data.rules))
  const overviewJson = JSON.stringify(overview)
  kit.ok('R6 概览不泄露其他人/表单元数据', overviewJson.indexOf('读者甲') < 0
    && overviewJson.indexOf('customFormConfig') < 0 && overviewJson.indexOf('reserveUserList') < 0
    && overviewJson.indexOf('内部规则') < 0)
  kit.ok('R7 概览请求带 reserveIdEnc 且只访问 office.chaoxing.com',
    calls.length === 4
      && calls.every(function (c) { return c.url.indexOf('https://office.chaoxing.com/') === 0 })
      && calls.some(function (c) {
        if (c.method !== 'POST' || c.url.indexOf('/reserve/item/list/time') < 0) return false
        const form = new URLSearchParams(c.data)
        return form.get('reserveId') === '4085' && form.get('resvAppId') === '4085'
          && form.get('reserveIdEnc') === ENC && form.get('fidEnc') === internal.FID_ENC
      }))
  kit.ok('R8 概览带更新时间与服务端时间', overview.data.fetchedAt === NOW
    && overview.data.updatedAt === new Date(NOW).toISOString() && overview.data.serverNow === NOW)

  // ── 房间时段 ──
  const boardCalls = []
  const board = await reserveCloud.handle('reserveBoard', {
    cookie: COOKIE, itemId: 7164, startDate: '2026-12-31', endDate: '2027-01-02',
  }, depsOf(makeBoardRoutes(), boardCalls))
  kit.ok('R9 房间时段返回三天且房间匹配', board.code === 0 && board.data.dates.length === 3
    && board.data.itemId === 7164 && board.data.name === '4楼研习室' && board.data.dates[0].date === '2026-12-31')

  function slotMap(dateIndex) {
    const out = {}
    board.data.dates[dateIndex].slots.forEach(function (s) { out[s.start] = s })
    return out
  }
  const day1 = slotMap(0)
  const day2 = slotMap(1)
  const day3 = slotMap(2)
  kit.ok('R10 已过时段/模板关闭/已约满/我的预约/可预约状态正确',
    day1['08:30'].status === 'closed' && day1['08:30'].reason === '已过时段'
      && day1['16:30'].status === 'full'
      && day1['17:30'].status === 'mine' && day1['17:30'].mine === true
      && day1['18:30'].status === 'closed' && day1['18:30'].reason === ''
      && day1['19:30'].status === 'available'
      && day1['20:30'].status === 'available')
  kit.ok('R11 容量 2 时已占 1 人仍可预约', day1['20:30'].status === 'available')
  kit.ok('R12 暂停日期覆盖当天全部时段', day2['08:30'].status === 'closed' && day2['08:30'].reason === '暂停开放'
    && day2['09:30'].status === 'closed')
  kit.ok('R13 违约状态(8)与约满判断', day3['10:30'].status === 'closed' && day3['10:30'].reason === '该时段不可预约'
    && day3['11:30'].status === 'available' && day3['12:30'].status === 'closed' && day3['13:30'].status === 'full')
  kit.ok('R14 时段按开始时间排序且只含 5 个白名单字段', board.data.dates[0].slots.map(function (s) { return s.start }).join(',') === '08:30,16:30,17:30,18:30,19:30,20:30'
    && board.data.dates[0].slots.every(function (s) {
      return Object.keys(s).sort().join(',') === 'end,mine,reason,start,status'
    }))
  const boardJson = JSON.stringify(board)
  kit.ok('R15 房间时段不泄露他人信息', boardJson.indexOf('读者甲') < 0 && boardJson.indexOf('私密备注') < 0
    && boardJson.indexOf('uid') < 0 && boardJson.indexOf('uname') < 0 && boardJson.indexOf('内部学号') < 0
    && boardJson.indexOf('pauseDate') < 0)
  kit.ok('R16 占用查询使用所选日期范围且带 Cookie',
    boardCalls.some(function (c) {
      return c.method === 'GET' && c.url.indexOf('/reserve/item/user/list') >= 0
        && c.params && c.params.startTime === '2026-12-31' && c.params.endTime === '2027-01-02'
        && c.headers.Cookie === COOKIE
    }))
  kit.ok('R17 房间时段只请求只读 GET/POST 且不调用提交/取消',
    boardCalls.every(function (c) {
      return c.url.indexOf('https://office.chaoxing.com/') === 0
        && ['GET', 'POST'].indexOf(c.method) >= 0
        && !/submit|cancel|sign/i.test(c.url)
    }))
  const badRange = await reserveCloud.handle('reserveBoard', {
    cookie: COOKIE, itemId: 7164, startDate: '2026-12-01', endDate: '2026-12-20',
  }, depsOf(makeBoardRoutes(), []))
  kit.ok('R18 超过 14 天的范围被拒绝', badRange.code === -1 && badRange.msg === '查询日期范围无效')
  const badId = await reserveCloud.handle('reserveBoard', {
    cookie: COOKIE, itemId: 'abc', startDate: '2026-12-31', endDate: '2027-01-02',
  }, depsOf(makeBoardRoutes(), []))
  kit.ok('R19 非法房间参数被拒绝', badId.code === -1)

  // ── 纯函数：暂停时间与节假日 ──
  const pause = [{ startDate: '2026-12-31 12:30', endDate: '2026-12-31 13:30', reason: '读者面试' }]
  kit.ok('R20 暂停日期按时间边界跳过相邻时段',
    internal.matchPause('2026-12-31', 12 * 60 + 30, 13 * 60 + 30, pause) === '读者面试'
      && internal.matchPause('2026-12-31', 11 * 60 + 30, 12 * 60 + 30, pause) === null
      && internal.matchPause('2026-12-31', 13 * 60 + 30, 14 * 60 + 30, pause) === null)
  const holiday = { startTime: '2026-12-31 00:00:00', endTime: '2026-12-31 23:59:59', hoildayIntervalBetweenId: 9 }
  kit.ok('R21 节假日区间判定', !!internal.findHoliday(NOW, '2026-12-31', [holiday])
    && !internal.findHoliday(NOW, '2027-01-01', [holiday]))

  // ── 个人记录 ──
  const historyRows = [
    { id: 30001, name: '2楼研习室', today: '2025-04-15', starttime: cnMs('2025-04-15', '14:30'), endtime: cnMs('2025-04-15', '15:30'), status: 7, isCancel: 1, uid: 555, uuid: 'secret-uuid', formsData: [{ x: 1 }], remark: '读者私密备注', uname: '读者甲' },
    { id: 30002, name: '4楼研习室', today: '2025-01-07', starttime: cnMs('2025-01-07', '11:10'), endtime: cnMs('2025-01-07', '12:10'), status: 2, isCancel: 0, uid: 555 },
    { id: 30003, name: '4楼研习室', today: '2025-01-05', starttime: cnMs('2025-01-05', '14:30'), endtime: cnMs('2025-01-05', '15:30'), status: 8, isCancel: 0, uid: 555 },
    { id: 30004, name: '3楼研习室', today: '2025-01-04', starttime: cnMs('2025-01-04', '09:00'), endtime: cnMs('2025-01-04', '10:00'), status: 0, isCancel: 0, uid: 555 },
    { id: 30005, name: '3楼研习室', today: '2025-01-03', starttime: cnMs('2025-01-03', '09:00'), endtime: cnMs('2025-01-03', '10:00'), status: 9, isCancel: 0, uid: 555 },
    { id: 30006, name: '3楼研习室', today: '2025-01-02', starttime: cnMs('2025-01-02', '09:00'), endtime: cnMs('2025-01-02', '10:00'), status: 1, isCancel: 0, uid: 555 },
    { id: 30007, name: '3楼研习室', today: '2025-01-01', starttime: cnMs('2025-01-01', '09:00'), endtime: cnMs('2025-01-01', '10:00'), status: 5, isCancel: 0, uid: 555 },
  ]
  const historyCalls = []
  const history = await reserveCloud.handle('reserveHistory', { cookie: COOKIE, cpage: 2, app: 'study' }, depsOf({
    'POST /data/apps/reservepc/user/histroy': jsonResponse({ success: true, data: { totalRow: 7, totalPage: 2, rows: historyRows } }),
  }, historyCalls))
  kit.ok('R22 个人记录状态映射与分页字段', history.code === 0 && history.data.rows.length === 7
    && history.data.rows.map(function (r) { return r.statusLabel }).join(',') === '已取消,已履约,违约,待使用,待审批,使用中,其他状态'
    && history.data.totalRow === 7 && history.data.totalPage === 2 && history.data.cpage === 2)
  kit.ok('R23 个人记录时间格式与本机取消标记', history.data.rows[0].date === '2025-04-15'
    && history.data.rows[0].startTime === '14:30' && history.data.rows[0].endTime === '15:30'
    && history.data.rows[0].cancelled === true && history.data.rows[1].cancelled === false)
  const historyJson = JSON.stringify(history)
  kit.ok('R24 个人记录不透传 uid/uuid/表单/备注', historyJson.indexOf('secret-uuid') < 0
    && historyJson.indexOf('读者私密备注') < 0 && historyJson.indexOf('读者甲') < 0
    && historyJson.indexOf('formsData') < 0 && historyJson.indexOf('"uid"') < 0
    && history.data.rows.every(function (r) {
      return Object.keys(r).sort().join(',') === 'cancelled,date,endTime,group,groupLabel,id,name,signInModel,startTime,status,statusLabel'
    }))
  kit.ok('R25 个人记录请求为 cpage=2 的表单 POST', historyCalls.length === 1
    && historyCalls[0].method === 'POST' && historyCalls[0].url.indexOf('/reservepc/user/histroy') > 0
    && new URLSearchParams(historyCalls[0].data).get('cpage') === '2'
    && new URLSearchParams(historyCalls[0].data).get('fidEnc') === internal.FID_ENC)

  // ── 5-7楼研讨室（reserveId=2318）与两组合并 ──
  let badGroup = null
  try { internal.resolveApp('unknown') } catch (e) { badGroup = e }
  kit.ok('R31 支持研习室/研讨室两组并拒绝未知分组',
    internal.APP_KEYS.join(',') === 'study,seminar'
      && internal.RESERVE_APPS.seminar.reserveId === '2318'
      && internal.RESERVE_APPS.study.reserveId === '4085'
      && !!badGroup && badGroup.kind === 'input')

  const seminarRooms = [
    { id: 6342, name: '5楼研讨室', reserveIntervalList: [{ week: 1, available: 1, startTime: '08:30', endTime: '21:30' }] },
    { id: 6343, name: '6楼研讨室', reserveIntervalList: [{ week: 1, available: 1, startTime: '08:30', endTime: '21:30' }] },
    { id: 6344, name: '7楼研讨室', reserveIntervalList: [{ week: 1, available: 1, startTime: '08:30', endTime: '21:30' }] },
  ]
  const seminarCalls = []
  const seminarOverview = await reserveCloud.handle('reserveOverview', { cookie: COOKIE, app: 'seminar' }, depsOf(baseRoutes(NOW, {
    'POST /data/apps/reserve/special/rule': function (options) {
      if (new URLSearchParams(options.data).get('reserveId') !== '2318') return jsonResponse({ success: false, msg: 'wrong reserve' })
      return okResponse({ serverNow: NOW })
    },
    'POST /data/apps/reserve/info': function (options) {
      const form = new URLSearchParams(options.data)
      if (form.get('reserveId') !== '2318' || form.get('reserveIdEnc') !== ENC) return jsonResponse({ success: false, msg: 'wrong info' })
      return okResponse({ loginStatus: true, reserveData: RULES })
    },
    'POST /data/apps/reserve/item/list/time': function (options) {
      const form = new URLSearchParams(options.data)
      if (form.get('reserveId') !== '2318' || form.get('resvAppId') !== '2318') return jsonResponse({ success: false, msg: 'wrong list' })
      return okResponse({ reserveItemList: seminarRooms, reserveUserList: [] })
    },
  }), seminarCalls))
  kit.ok('R32 研讨室概览使用 2318 并返回 5-7 楼房间', seminarOverview.code === 0
    && seminarOverview.data.app === 'seminar' && seminarOverview.data.appLabel === '5–7楼研讨室'
    && seminarOverview.data.rooms.length === 3 && seminarOverview.data.rooms[0].id === 6342
    && seminarOverview.data.rooms[0].name === '5楼研讨室' && seminarOverview.data.rooms[2].name === '7楼研讨室')
  kit.ok('R33 研讨室请求的 reserveId/reserveIdEnc 与落地页分组一致',
    seminarCalls.length === 4 && seminarCalls[0].url.indexOf('reserveId=2318') >= 0
      && seminarCalls.every(function (c) { return c.url.indexOf('https://office.chaoxing.com/') === 0 }))

  const combinedHistoryCalls = []
  const combined = await reserveCloud.handle('reserveHistory', { cookie: COOKIE, cpage: 1, app: 'all' }, depsOf({
    'POST /data/apps/reservepc/user/histroy': function (options) {
      const form = new URLSearchParams(options.data)
      const rid = form.get('reserveId')
      combinedHistoryCalls.push({ reserveId: rid, cpage: form.get('cpage') })
      if (rid === '4085') {
        return jsonResponse({ success: true, data: { totalRow: 2, totalPage: 1, rows: [
          { id: 's1', name: '2楼研习室', today: '2026-12-31', starttime: cnMs('2026-12-31', '18:00'), endtime: cnMs('2026-12-31', '19:00'), status: 2, isCancel: 0, uid: 555 },
          { id: 's2', name: '2楼研习室', today: '2026-12-29', starttime: cnMs('2026-12-29', '09:00'), endtime: cnMs('2026-12-29', '10:00'), status: 7, isCancel: 1, uid: 555 },
        ] } })
      }
      if (rid === '2318') {
        return jsonResponse({ success: true, data: { totalRow: 1, totalPage: 2, rows: [
          { id: 'm1', name: '5楼研讨室', today: '2026-12-30', starttime: cnMs('2026-12-30', '10:00'), endtime: cnMs('2026-12-30', '11:00'), status: 2, isCancel: 0, uid: 555 },
        ] } })
      }
      return jsonResponse({ success: false, msg: 'bad reserve' })
    },
  }, []))
  kit.ok('R34 我的预约合并两组并统一分页统计', combined.code === 0 && combined.data.rows.length === 3
    && combined.data.totalRow === 3 && combined.data.totalPage === 2
    && combined.data.rows.map(function (r) { return r.groupLabel + '/' + r.name }).join(',') === '2–4楼研习室/2楼研习室,5–7楼研讨室/5楼研讨室,2–4楼研习室/2楼研习室'
    && combinedHistoryCalls.length === 2
    && combinedHistoryCalls.map(function (c) { return c.reserveId }).sort().join(',') === '2318,4085')

  // ── 异常路径 ──
  const noCookie = await reserveCloud.handle('reserveOverview', { cookie: 'not-a-cookie' }, depsOf(baseRoutes(), []))
  kit.ok('R26 缺少有效 Cookie 返回需导入', noCookie.code === 1002 && /导入/.test(noCookie.msg))
  const redirect = await reserveCloud.handle('reserveOverview', { cookie: COOKIE }, depsOf(baseRoutes(NOW, {
    'GET /front/web/apps/reservepc/index': { status: 302, headers: { location: 'https://passport2.chaoxing.com/login' }, data: '' },
  }), []))
  kit.ok('R27 落地页跳转登录返回 1002 且不泄露 Cookie',
    redirect.code === 1002 && /登录/.test(redirect.msg) && JSON.stringify(redirect).indexOf(COOKIE) < 0)
  const network = await reserveCloud.handle('reserveBoard', {
    cookie: COOKIE, itemId: 7164, startDate: '2026-12-31', endDate: '2027-01-02',
  }, { request: function () { return Promise.reject(new Error('boom-secret')) }, now: function () { return NOW } })
  kit.ok('R28 上游网络异常返回通用提示', network.code === -1 && network.msg === '研习室服务暂时不可用，请稍后重试'
    && JSON.stringify(network).indexOf('boom-secret') < 0)
  const loginJson = await reserveCloud.handle('reserveOverview', { cookie: COOKIE }, depsOf(baseRoutes(NOW, {
    'POST /data/apps/reserve/info': jsonResponse({ success: false, msg: '请先登录' }),
  }), []))
  kit.ok('R29 上游返回请先登录时映射为 1002', loginJson.code === 1002)
  const invalidApp = await reserveCloud.handle('reserveOverview', { cookie: COOKIE }, depsOf(baseRoutes(NOW, {
    'POST /data/apps/reserve/item/list/time': jsonResponse({ success: false, msg: '未查询到您所访问的应用，请咨询管理员配置是否正确' }),
  }), []))
  kit.ok('R30 应用凭证失效不误报为登录过期', invalidApp.code === -1 && /应用信息/.test(invalidApp.msg))
}

function utilTests() {
  kit.out('=== 测试：研习室本地匹配纯函数 ===')

  const busy = reserveUtil.buildBusyItems([
    { kind: 'course', owner: 'me', title: '课程A', location: 'A101', startMin: 600, endMin: 660, timeText: '10:00-11:00' },
    { kind: 'course', owner: 'partner', title: '好友课程', startMin: 600, endMin: 660 },
    { kind: 'temp', title: '已办事项', done: true, startMin: 700, endMin: 700, timeText: '11:40' },
    { kind: 'temp', title: '临时办事', done: false, startMin: 720, endMin: 720, timeText: '12:00' },
    { kind: 'exam', title: '考试B', location: 'B202', startMin: 840, endMin: 900, timeText: '14:00-15:00' },
    { kind: 'unknown', title: '忽略' },
  ])
  kit.ok('U1 本地占用排除好友课程/已完成安排/未知类型', busy.length === 3
    && busy[0].title === '课程A' && busy[1].title === '临时办事' && busy[2].title === '考试B'
    && busy[1].soft === true && busy[0].kindLabel === '课程' && busy[2].kindClass === 'exam')

  const conflicts = reserveUtil.findConflicts(540, 570, [
    { startMin: 540, endMin: 570, title: '高等数学' },
    { startMin: 570, endMin: 630, title: '相邻不重叠' },
    { startMin: 560, endMin: 560, title: '时间点' },
  ])
  kit.ok('U2 冲突判定包含相交区间与区间内时间点', conflicts.length === 2
    && conflicts[0].title === '高等数学' && conflicts[1].title === '时间点')

  const rawSlots = [
    { start: '08:30', end: '09:30', status: 'available', reason: '', mine: false },
    { start: '09:30', end: '10:30', status: 'full', reason: '', mine: false },
    { start: '10:30', end: '11:30', status: 'weird', reason: '', mine: false },
    { start: '11:30', end: '12:30', status: 'mine', reason: '', mine: true },
    { start: '12:30', end: '13:30', status: 'available', reason: '', mine: false },
    { start: '13:30', end: '14:30', status: 'closed', reason: '暂停开放', mine: false },
  ]
  const testBusy = [
    { startMin: 540, endMin: 570, title: '高数', kind: 'course' },
    { startMin: 780, endMin: 780, title: '取快递', kind: 'temp' },
  ]
  const rows = reserveUtil.decorateSlots(rawSlots, testBusy, { stale: false })
  kit.ok('U3 时段状态、标签与冲突计算', rows.length === 6
    && rows[0].status === 'available' && rows[0].recommended === false && /高数/.test(rows[0].conflictText)
    && rows[1].status === 'full' && rows[1].recommended === false
    && rows[2].status === 'unconfirmed' && rows[2].statusLabel === '待确认'
    && rows[3].status === 'mine' && rows[3].recommended === false
    && rows[4].status === 'available' && rows[4].recommended === false && /取快递/.test(rows[4].conflictText)
    && rows[5].status === 'closed' && rows[5].reasonText === '暂停开放')
  const freeRows = reserveUtil.decorateSlots([
    { start: '08:30', end: '09:30', status: 'available', mine: false },
    { start: '09:30', end: '10:30', status: 'full', mine: false },
    { start: '10:30', end: '11:30', status: 'available', mine: false },
  ], [{ startMin: 540, endMin: 570, title: '高数' }], {})
  kit.ok('U4 推荐 = 官方可预约 + 不与课表冲突', freeRows[0].recommended === false
    && freeRows[1].recommended === false && freeRows[2].recommended === true
    && reserveUtil.recommendationsOf(freeRows).map(function (r) { return r.timeText }).join(',') === '10:30-11:30')
  const staleRows = reserveUtil.decorateSlots(rawSlots, [], { stale: true })
  kit.ok('U5 过期数据全部降级为待确认且不推荐', staleRows.every(function (r) {
    return r.status === 'unconfirmed' && r.statusLabel === '待确认' && r.recommended === false && /过期/.test(r.reasonText)
  }))
  kit.ok('U6 数据新鲜度窗口', !reserveUtil.isStale(1000, 1000 + reserveUtil.STALE_MS)
    && reserveUtil.isStale(1000, 1000 + reserveUtil.STALE_MS + 1) && reserveUtil.isStale(0, 1000))
  const tabs = reserveUtil.buildDateTabs([
    { date: '2026-12-31', weekday: 4 },
    { date: '2027-01-01', weekday: 5 },
  ], '2027-01-01', '2026-12-31')
  kit.ok('U7 日期标签与今天/选中标记', tabs.length === 2 && tabs[0].monthDay === '12-31'
    && tabs[0].weekdayLabel === '周四' && tabs[0].isToday === true && tabs[0].selected === false
    && tabs[1].weekdayLabel === '周五' && tabs[1].selected === true)
  kit.ok('U8 中国时区时间格式化', reserveUtil.formatChinaClock(Date.UTC(2026, 11, 31, 8, 15)) === '16:15'
    && reserveUtil.formatChinaDateTime(Date.UTC(2026, 11, 31, 8, 15)) === '12-31 16:15')
}

function libraryTests() {
  kit.out('=== 测试：研习室登录凭证与记住账号本机存取 ===')
  const wxStub = createWxStub()
  const prevWx = global.wx
  global.wx = wxStub
  library.clearCookie()
  library.clearTicket()
  library.clearAccount()
  kit.ok('L1 Cookie 规范化与格式校验',
    library.normalizeCookie(' Cookie: oa_uid=555; x=1 ') === 'oa_uid=555; x=1'
      && library.normalizeCookie('oa_uid=555\r\nx=1') === ''
      && library.normalizeCookie('no-equals') === ''
      && library.normalizeCookie('') === '')
  const saved = library.saveCookie(' Cookie: oa_uid=555; x=1 ')
  kit.ok('L2 保存后可读取且不硬编码真实凭据', saved === true && library.hasCookie() === true
    && library.getCookie() === 'oa_uid=555; x=1' && library.savedAt() > 0)
  const cleared = library.clearCookie()
  kit.ok('L3 清除后不再保留', cleared === true && library.hasCookie() === false && library.getCookie() === '')
  library.saveCookie('oa_uid=555; x=1')
  const savedTicket = library.saveTicket('ticket-abcdef')
  kit.ok('L4 学习通账号票据可保存并优先于 Cookie', savedTicket === true && library.hasTicket() === true
    && library.getTicket() === 'ticket-abcdef' && library.hasAnyAuth() === true)
  library.clearAllAuth()
  kit.ok('L5 一键清除账号票据与手动 Cookie', library.hasTicket() === false && library.hasCookie() === false
    && library.hasAnyAuth() === false)
  const accountSaved = library.saveAccount(' student-001 ', 'TestPass!2026')
  const account = library.getAccount()
  kit.ok('L6 记住学习通账号密码并可按账号键判断', accountSaved === true && library.hasAccount() === true
    && account && account.username === 'student-001' && account.password === 'TestPass!2026'
    && library.accountKey() === 'student-001\nTestPass!2026' && library.accountSavedAt() > 0)
  library.clearAccount()
  kit.ok('L7 清除记住的账号密码', library.hasAccount() === false && library.getAccount() === null
    && library.accountKey() === '')
  if (prevWx === undefined) delete global.wx
  else global.wx = prevWx
}

async function tick() {
  await new Promise(function (resolve) { setTimeout(resolve, 30) })
}

async function pageTests() {
  kit.out('=== 测试：研习室页面数据流（两组合并房间列表与自动登录） ===')
  const wxStub = createWxStub()
  wxStub.getAppBaseInfo = function () { return { theme: 'light' } }
  wxStub.getSystemInfoSync = function () { return { theme: 'light' } }
  wxStub.setNavigationBarColor = function () {}
  wxStub.setTabBarStyle = function () {}
  const prevWx = global.wx
  const prevPage = global.Page
  const prevGetApp = global.getApp
  global.wx = wxStub
  const fakeApp = { globalData: {} }
  global.getApp = function () { return fakeApp }
  const navCalls = []
  wxStub.navigateTo = function (o) { navCalls.push(o) }

  const syncPath = path.join(miniDir, 'utils', 'sync.js')
  const buildPath = path.join(miniDir, 'utils', 'build.js')
  const pagePath = path.join(miniDir, 'pages', 'reserve', 'reserve.js')
  delete require.cache[require.resolve(pagePath)]
  const syncMod = require(syncPath)
  const buildMod = require(buildPath)
  const libraryMod = require(path.join(miniDir, 'utils', 'library.js'))
  const reserveMod = require(path.join(miniDir, 'utils', 'reserve.js'))
  const reserveEventsMod = require(path.join(miniDir, 'utils', 'reserve_events.js'))

  let definition = null
  global.Page = function (def) { definition = def }
  require(pagePath)
  const page = definition
  page.data = JSON.parse(JSON.stringify(page.data))
  page.setData = function (patch) {
    Object.keys(patch).forEach(function (k) { this.data[k] = patch[k] }, this)
  }

  const today = scheduleUtil.formatLocalDate(new Date())
  const tomorrow = scheduleUtil.addDays(today, 1)
  const schedule = buildMod.buildSchedule([{
    xqhmc: '湖光校区', zymc: '测试专业', njmc: '2024级', kcmc: '测试课程',
    sksj: '星期一第1-2节{1-16周}', jxdd: '理学楼A101',
    xnmc: buildMod.CURRENT_TERM.xnmc, xqmc: buildMod.CURRENT_TERM.xqmc,
  }])
  syncMod.saveLocalData({ schedule: schedule, grades: null, gxk: null, exams: null })
  libraryMod.clearAllAuth()
  libraryMod.clearAccount()
  libraryMod.saveCookie('oa_uid=555; x=1')

  let overviewCalls = []
  const boardCalls = []
  let historyQueries = 0
  let loginCalls = []
  let loginResult = { ok: false, msg: 'not configured' }
  let overviewFailure = ''
  const groups = {
    study: {
      app: 'study', appLabel: '2–4楼研习室',
      rooms: [
        { id: 7162, name: '2楼研习室', openText: '08:30-21:30' },
        { id: 7164, name: '4楼研习室', openText: '08:30-21:30' },
        { id: 7163, name: '3楼研习室', openText: '08:30-21:30' },
      ],
    },
    seminar: {
      app: 'seminar', appLabel: '5–7楼研讨室',
      rooms: [
        { id: 6342, name: '5楼研讨室', openText: '08:30-21:30' },
        { id: 6343, name: '6楼研讨室', openText: '08:30-21:30' },
        { id: 6344, name: '7楼研讨室', openText: '08:30-21:30' },
      ],
    },
  }
  function overviewFor(app) {
    return {
      app: app, appLabel: groups[app].appLabel,
      serverNow: Date.now(), fetchedAt: Date.now(), updatedAt: new Date().toISOString(),
      rules: RULES,
      dates: [
        { date: today, weekday: scheduleUtil.getIsoWeekday(today) },
        { date: tomorrow, weekday: scheduleUtil.getIsoWeekday(tomorrow) },
      ],
      rooms: JSON.parse(JSON.stringify(groups[app].rooms)),
    }
  }
  function boardData(app, itemId) {
    var room = null
    groups[app].rooms.forEach(function (r) { if (Number(r.id) === Number(itemId)) room = r })
    return {
      app: app, appLabel: groups[app].appLabel,
      serverNow: Date.now(), fetchedAt: Date.now(), updatedAt: new Date().toISOString(),
      itemId: Number(itemId), name: room ? room.name : ('房间' + itemId), rules: RULES,
      dates: [
        {
          date: today, weekday: scheduleUtil.getIsoWeekday(today),
          slots: [
            { start: '08:30', end: '09:30', status: 'available', reason: '', mine: false },
            { start: '10:00', end: '11:00', status: 'available', reason: '', mine: false },
            { start: '14:30', end: '15:30', status: 'full', reason: '', mine: false },
          ],
        },
        {
          date: tomorrow, weekday: scheduleUtil.getIsoWeekday(tomorrow),
          slots: [
            { start: '11:00', end: '12:00', status: 'available', reason: '', mine: false },
            { start: '12:00', end: '13:00', status: 'closed', reason: '暂停开放', mine: false },
          ],
        },
      ],
    }
  }
  syncMod.queryReserveOverview = function (explicitCookie, app) {
    overviewCalls.push({ app: app, cookie: explicitCookie })
    if (overviewFailure === 'needAuth') return Promise.resolve({ ok: false, needAuth: true, msg: '学习通连接已过期' })
    return Promise.resolve({ ok: true, data: overviewFor(app || 'study') })
  }
  syncMod.queryReserveBoard = function (itemId, startDate, endDate, app) {
    boardCalls.push({ itemId: Number(itemId), app: app, startDate: startDate, endDate: endDate })
    return Promise.resolve({ ok: true, data: boardData(app || 'study', itemId) })
  }
  syncMod.queryReserveHistory = function () {
    historyQueries++
    return Promise.resolve({
      ok: true,
      data: {
        cpage: 1, totalRow: 3, totalPage: 1,
        rows: [
          { id: 'h1', groupLabel: '2–4楼研习室', name: '2楼研习室', date: '2026-12-01', startTime: '14:30', endTime: '15:30', status: 7, statusLabel: '已取消', cancelled: true },
          { id: 'h2', groupLabel: '5–7楼研讨室', name: '5楼研讨室', date: '2026-12-05', startTime: '09:30', endTime: '11:30', status: 2, statusLabel: '已履约', cancelled: false },
          { id: 'h3', groupLabel: '2–4楼研习室', name: '4楼研习室', date: '2026-12-06', startTime: '11:00', endTime: '12:00', status: 8, statusLabel: '违约', cancelled: false },
        ],
      },
    })
  }
  syncMod.chaoxingLoginViaCloud = function (username, password) {
    loginCalls.push({ username: username, password: password })
    return Promise.resolve(loginResult)
  }
  function appsSorted() {
    return overviewCalls.map(function (c) { return c.app }).sort().join(',')
  }

  try {
    const reserveWxml = fs.readFileSync(path.join(miniDir, 'pages', 'reserve', 'reserve.wxml'), 'utf8')
    kit.ok('P0 房间列表合并到同一页面，不再有分组切换标签', reserveWxml.indexOf('group-tabs') < 0
      && reserveWxml.indexOf('onSelectGroup') < 0
      && reserveWxml.indexOf('bindtap="onSelectRoom"') >= 0)
    page.onLoad()
    await tick()
    kit.ok('P1 同时加载两组并在同一列表按楼层显示全部六个房间', page.data.view === 'ready' && page.data.overviewReady === true
      && appsSorted() === 'seminar,study' && page.data.groups === undefined
      && page.data.rooms.length === 6
      && page.data.rooms.map(function (r) { return r.name }).join(',') === '2楼研习室,3楼研习室,4楼研习室,5楼研讨室,6楼研讨室,7楼研讨室'
      && page.data.rooms.filter(function (r) { return r.group === 'study' }).length === 3
      && page.data.rooms.filter(function (r) { return r.group === 'seminar' }).length === 3
      && page.data.selectedGroup === 'study'
      && page.data.selectedRoomId === 7162 && page.data.selectedRoomName === '2楼研习室'
      && page.data.selectedDate === today && page.data.dateTabs.length === 2
      && page.data.dateTabs[0].isToday === true)
    kit.ok('P2 规则摘要与日期范围文本', /单次最长 120 分钟/.test(page.data.ruleText)
      && /同时最多 1 个预约/.test(page.data.ruleText) && /共 2 天/.test(page.data.dateRangeText)
      && /官方时间/.test(page.data.officialTimeText))
    kit.ok('P3 自动读取本地课表并与官方时段合并', page.data.busyItems.length === 1
      && page.data.busyItems[0].title === '测试课程' && page.data.hasSchedule === true)
    kit.ok('P4 房间时段与推荐：08:30 与课程冲突，10:00 可推荐',
      boardCalls.length === 1 && boardCalls[0].itemId === 7162 && boardCalls[0].app === 'study'
        && page.data.slots.length === 3
        && page.data.slots[0].status === 'available' && /测试课程/.test(page.data.slots[0].conflictText)
        && page.data.slots[0].recommended === false
        && page.data.slots[1].recommended === true
        && page.data.recommendations.length === 1 && page.data.recommendations[0].timeText === '10:00-11:00'
        && page.data.hasRecommendations === true)
    page.onSelectDate({ currentTarget: { dataset: { date: tomorrow } } })
    kit.ok('P5 切换日期复用已取回的时段，不重复请求', page.data.selectedDate === tomorrow
      && boardCalls.length === 1 && page.data.slots.length === 2
      && page.data.recommendations[0].timeText === '11:00-12:00'
      && page.data.dateTabs[1].selected === true)
    page.onSelectRoom({ currentTarget: { dataset: { id: '6342', group: 'seminar' } } })
    await tick()
    kit.ok('P6 同一列表直接选择 5 楼研讨室，不切分组且保留全部房间',
      page.data.selectedGroup === 'seminar' && page.data.selectedRoomId === 6342
        && page.data.selectedRoomName === '5楼研讨室' && page.data.selectedDate === tomorrow
        && overviewCalls.length === 2 && boardCalls.length === 2
        && boardCalls[1].app === 'seminar' && boardCalls[1].itemId === 6342
        && page.data.rooms.length === 6
        && page.data.rooms.filter(function (r) { return r.selected }).length === 1
        && page.data.slots.length === 2 && page.data.recommendations[0].timeText === '11:00-12:00')
    page.onSelectRoom({ currentTarget: { dataset: { id: '7162', group: 'study' } } })
    await tick()
    kit.ok('P7 同一列表选回 2 楼研习室复用已有概览与时段缓存',
      page.data.selectedGroup === 'study' && page.data.selectedRoomId === 7162
        && page.data.selectedDate === tomorrow && overviewCalls.length === 2 && boardCalls.length === 2
        && page.data.rooms.length === 6
        && page.data.slots.length === 2 && page.data.recommendations[0].timeText === '11:00-12:00')
    page.onSelectRoom({ currentTarget: { dataset: { id: '7164' } } })
    await tick()
    kit.ok('P8 切换房间读取 4 楼时段', boardCalls.length === 3 && boardCalls[2].app === 'study'
      && boardCalls[2].itemId === 7164 && page.data.selectedRoomId === 7164
      && page.data.selectedRoomName === '4楼研习室' && page.data.slots.length === 2
      && page.data.slots[0].timeText === '11:00-12:00')
    page.onSelectRoom({ currentTarget: { dataset: { id: '7162' } } })
    await tick()
    kit.ok('P9 切回已读取房间复用内存缓存', boardCalls.length === 3 && page.data.slots.length === 2)
    page._pageVisible = true
    page._board.receivedAt = Date.now() - reserveMod.STALE_MS - 1000
    page.checkStale()
    kit.ok('P10 超过新鲜期自动降级为待确认并隐藏推荐',
      page.data.dataStale === true && page.data.slots.every(function (s) {
        return s.statusLabel === '待确认' && s.recommended === false
      }) && page.data.recommendations.length === 0 && /刷新/.test(page.data.staleText))
    page._board.receivedAt = Date.now()
    page.checkStale()
    kit.ok('P11 刷新时间后恢复状态', page.data.dataStale === false && page.data.slots.length === 2
      && page.data.hasRecommendations === true)
    page.onSwitchMode({ currentTarget: { dataset: { mode: 'history' } } })
    await tick()
    kit.ok('P12 我的预约合并两组并显示分组标签',
      page.data.mode === 'history' && historyQueries === 1 && page.data.historyLoaded === true
        && page.data.historyRows.length === 3 && page.data.historySummary === '共 3 条记录'
        && page.data.historyRows[0].groupLabel === '2–4楼研习室'
        && page.data.historyRows[1].groupLabel === '5–7楼研讨室'
        && page.data.historyRows[0].tone === 'off' && page.data.historyRows[1].tone === 'ok'
        && page.data.historyRows[2].tone === 'warn')
    page.onSwitchMode({ currentTarget: { dataset: { mode: 'slots' } } })
    kit.ok('P13 切回空闲时段不重复加载', page.data.mode === 'slots' && historyQueries === 1)

    const tap = dataset => ({ currentTarget: { dataset } })
    const checked = []
    const submitted = []
    const officialUrl = 'https://office.chaoxing.com/front/web/apps/reservepc/item?itemId=7162'
    let copied = ''
    wxStub.showToast = function () {}
    wxStub.setClipboardData = o => { copied = o.data }
    const prepared = { ok: true, data: { requiresOfficial: false, remarkRequired: true } }
    let response = { ok: true, data: { requiresOfficial: true, officialUrl, reason: '需填写表单' } }
    syncMod.prepareReserveBooking = p => { checked.push(p); return Promise.resolve(response) }
    let result = { ok: true, data: { submitted: true } }
    syncMod.submitReserveBooking = p => { submitted.push(p); return Promise.resolve(result) }
    kit.ok('B1 推荐与官方时段均可打开预约面板', (reserveWxml.match(/bindtap="onBookSlot"/g) || []).length === 2)
    page.onBookSlot(tap({ start: '12:00' }))
    kit.ok('B2 不开放时段不核对或提交', !page.data.booking && !checked.length)
    page.onBookSlot(tap({ start: '11:00' }))
    await tick()
    page.onCopyRoomUrl()
    page.onSubmitBooking()
    kit.ok('B3 需官方表单时仅提供复制链接，不能直交或连选关闭时段', copied === officialUrl && submitted.length === 0
      && page.data.booking.choices.length === 1 && checked[0].date === tomorrow && checked[0].app === 'study')
    page.onCloseBooking()
    response = prepared
    page.data.slots[1].status = 'available'
    page.onBookSlot(tap({ start: '11:00' }))
    page.onBookingDuration(tap({ end: '13:00' }))
    await tick()
    page.onSubmitBooking()
    kit.ok('B4 连续两小时重核对，必填备注为空时不能提交', checked[2].end === '13:00' && /备注/.test(page.data.bookingMessage) && submitted.length === 0)
    page.onBookingRemark({ detail: { value: ' 课程研讨 ' } })
    page.onSubmitBooking()
    page.onSubmitBooking()
    page.onCloseBooking()
    page.onSelectDate(tap({ date: today }))
    kit.ok('B5 提交时锁定选择且防重复', page.data.bookingState === 'submitting' && page.data.selectedDate === tomorrow && submitted.length === 1
      && submitted[0].confirmed && submitted[0].remark === '课程研讨' && submitted[0].itemId === 7162 && submitted[0].end === '13:00')
    await tick()
    kit.ok('B6 成功后清空输入并重新查询我的预约', !page.data.booking && !page.data.bookingRemark && historyQueries === 2
      && page.data.mode === 'history' && /已提交/.test(page.data.bookingNotice))
    page.onSwitchMode(tap({ mode: 'slots' }))
    await tick()
    page.onBookSlot(tap({ start: '11:00' }))
    page.onSelectDate(tap({ date: today }))
    await tick()
    kit.ok('B7 切换日期后忽略上一次校验回调', !page.data.booking && !page.data.bookingState)
    page.onBookSlot(tap({ start: '08:30' }))
    await tick()
    kit.ok('B8 选择与本地安排冲突的官方时段时显示冲突', /测试课程/.test(page.data.booking.conflict))
    page._board.receivedAt -= reserveMod.STALE_MS + 1
    page.onSubmitBooking()
    kit.ok('B9 时段过期后关闭面板且不提交', !page.data.booking && submitted.length === 1)
    page._board.receivedAt = Date.now()
    page.onSelectDate(tap({ date: tomorrow }))
    page.onBookSlot(tap({ start: '11:00' }))
    await tick()
    result = { ok: false, uncertain: true }
    page.onBookingRemark({ detail: { value: '课程研讨' } })
    page.onSubmitBooking()
    await tick()
    kit.ok('B10 提交结果不明时查个人记录，不自动重试或显示成功', submitted.length === 2 && historyQueries === 3
      && page.data.mode === 'history' && /待确认/.test(page.data.bookingNotice) && !/已提交/.test(page.data.bookingNotice))
    page.onSwitchMode(tap({ mode: 'slots' }))
    await tick()

    // ── 表单填写与预约码 ──
    const qrRequests = []
    syncMod.reserveQr = (app, id) => {
      qrRequests.push({ app: app, id: id })
      return Promise.resolve({
        ok: true,
        data: {
          imageUrl: 'data:image/png;base64,AAAA',
          reserveUserId: id,
          itemId: 7162,
          name: '2楼研习室',
          date: tomorrow,
          startTime: '11:00',
          endTime: '12:00',
          signInModel: 4,
          preMinutes: 30,
          afterMinutes: 30,
          qrcodeOpen: 0,
        },
      })
    }
    let prepareResult = {
      ok: true,
      data: {
        requiresOfficial: false,
        remarkRequired: true,
        form: {
          title: '预约表单',
          fields: [
            { key: '1', label: '姓名', control: 'text', required: true, maxLength: 20, defaultValue: '张三' },
            { key: '2', label: '学号', control: 'text', required: true, maxLength: 20, defaultValue: '' },
          ],
        },
        signIn: { model: 4, preMinutes: 30, afterMinutes: 30, qrcodeOpen: 0 },
      },
    }
    syncMod.prepareReserveBooking = p => { checked.push(p); return Promise.resolve(prepareResult) }
    result = {
      ok: true,
      data: { submitted: true, reserveUserId: '30035260', signIn: { model: 4, preMinutes: 30, afterMinutes: 30, qrcodeOpen: 0 } },
    }
    page.loadPage(true)
    await tick()
    await tick()
    page.onBookSlot(tap({ start: '11:00' }))
    await tick()
    kit.ok('C0 预约表单与预约码界面已接入模板', reserveWxml.indexOf('bindinput="onBookingFormInput"') >= 0
      && reserveWxml.indexOf('onBookingFormOption') >= 0 && reserveWxml.indexOf('onOpenHistoryQr') >= 0
      && reserveWxml.indexOf('successQr.imageUrl') >= 0 && reserveWxml.indexOf('onSaveQr') >= 0)
    kit.ok('C1 预约预检返回表单时展示必填字段与本人预填值',
      page.data.bookingState === 'ready' && page.data.bookingForm
        && page.data.bookingForm.fields.length === 2
        && page.data.bookingForm.fields[0].value === '张三'
        && page.data.bookingForm.fields[1].value === ''
        && page.data.bookingForm.fields[0].required === true)
    const beforeFormSubmit = submitted.length
    page.onBookingRemark({ detail: { value: '小组学习' } })
    page.onSubmitBooking()
    kit.ok('C2 必填表单为空时阻止提交并提示字段名',
      submitted.length === beforeFormSubmit && /学号/.test(page.data.bookingMessage || ''))
    page.onBookingFormInput({ currentTarget: { dataset: { index: 1 } }, detail: { value: '20240001' } })
    page.onSubmitBooking()
    await tick()
    await tick()
    const submittedForm = submitted[submitted.length - 1]
    kit.ok('C3 提交携带表单值并展示预约成功与官方预约码',
      submitted.length === beforeFormSubmit + 1
        && submittedForm.formValues && submittedForm.formValues['1'] === '张三' && submittedForm.formValues['2'] === '20240001'
        && page.data.mode === 'history' && !page.data.booking
        && page.data.success && page.data.success.reserveUserId === '30035260'
        && qrRequests.length === 1 && qrRequests[0].id === '30035260' && qrRequests[0].app === 'study'
        && page.data.successQr.imageUrl === 'data:image/png;base64,AAAA' && page.data.successQr.loading === false)
    page.onCloseSuccess()
    kit.ok('C4 关闭预约码面板后清空成功状态', page.data.success === null && page.data.successQr.imageUrl === '')

    // 旧版表单的选择字段
    prepareResult = {
      ok: true,
      data: {
        requiresOfficial: false,
        remarkRequired: false,
        form: {
          title: '预约表单',
          fields: [{ key: '1', label: '用途', control: 'select', required: true, options: [{ value: '学术研讨', label: '学术研讨' }, { value: '其他', label: '其他' }] }],
        },
        signIn: { model: 4, preMinutes: 30, afterMinutes: 30, qrcodeOpen: 0 },
      },
    }
    result = {
      ok: true,
      data: { submitted: true, reserveUserId: '30035261', signIn: { model: 4, preMinutes: 30, afterMinutes: 30, qrcodeOpen: 0 } },
    }
    page.onSwitchMode(tap({ mode: 'slots' }))
    page.loadPage(true)
    await tick()
    await tick()
    page.onBookSlot(tap({ start: '11:00' }))
    await tick()
    const beforeSelectSubmit = submitted.length
    page.onSubmitBooking()
    kit.ok('C5 选择类必填表单项为空时不提交', submitted.length === beforeSelectSubmit && /用途/.test(page.data.bookingMessage || ''))
    page.onBookingFormOption({ currentTarget: { dataset: { index: 0, value: '学术研讨' } } })
    page.onSubmitBooking()
    await tick()
    await tick()
    const submittedSelect = submitted[submitted.length - 1]
    kit.ok('C6 选择类表单项按选项值提交并获取预约码',
      submitted.length === beforeSelectSubmit + 1 && submittedSelect.formValues && submittedSelect.formValues['1'] === '学术研讨'
        && submittedSelect.remark === '' && qrRequests.length === 2 && qrRequests[1].id === '30035261'
        && page.data.successQr.imageUrl === 'data:image/png;base64,AAAA')
    page.onCloseSuccess()

    // 我的预约中待使用记录可查看预约码
    const originalQueryHistory = syncMod.queryReserveHistory
    syncMod.queryReserveHistory = function () {
      historyQueries++
      return Promise.resolve({
        ok: true,
        data: {
          cpage: 1, totalRow: 1, totalPage: 1,
          rows: [{ id: '30035260', group: 'study', groupLabel: '2–4楼研习室', name: '2楼研习室', date: tomorrow, startTime: '11:00', endTime: '12:00', status: 0, statusLabel: '待使用', cancelled: false, signInModel: 4 }],
        },
      })
    }
    page.loadHistory(1, true)
    await tick()
    kit.ok('C7 待使用预约记录显示预约码入口', page.data.historyRows.length === 1
      && page.data.historyRows[0].canQr === true && page.data.historyRows[0].group === 'study')
    const qrBeforeHistory = qrRequests.length
    page.onOpenHistoryQr({ currentTarget: { dataset: { index: 0 } } })
    await tick()
    await tick()
    kit.ok('C8 从我的预约打开预约码并校验记录归属参数',
      qrRequests.length === qrBeforeHistory + 1 && qrRequests[qrRequests.length - 1].id === '30035260'
        && page.data.success && page.data.success.fromHistory === true
        && page.data.successQr.imageUrl === 'data:image/png;base64,AAAA')
    page.onCloseSuccess()
    syncMod.queryReserveHistory = originalQueryHistory

    // ── 我的预约取消预约 ──
    const originalCancel = syncMod.cancelReserveBooking
    const originalModal = wxStub.showModal
    let modalCalls = []
    let modalConfirm = false
    wxStub.showModal = function (opts) {
      modalCalls.push(opts)
      if (opts && typeof opts.success === 'function') opts.success({ confirm: modalConfirm, cancel: !modalConfirm })
    }
    let cancelCalls = []
    let cancelResult = { ok: true, data: { cancelled: true, reserveUserId: '30035260' } }
    let histStatus = 0
    syncMod.cancelReserveBooking = function (app, id) {
      cancelCalls.push({ app: app, id: id })
      if (cancelResult.ok && cancelResult.data && cancelResult.data.cancelled) histStatus = 7
      return Promise.resolve(cancelResult)
    }
    syncMod.queryReserveHistory = function () {
      return Promise.resolve({
        ok: true,
        data: {
          cpage: 1, totalRow: 1, totalPage: 1,
          rows: [{
            id: '30035260', group: 'study', groupLabel: '2–4楼研习室', name: '2楼研习室',
            date: tomorrow, startTime: '11:00', endTime: '12:00',
            status: histStatus, statusLabel: histStatus === 7 ? '已取消' : '待使用',
            cancelled: histStatus === 7, signInModel: 4,
          }],
        },
      })
    }
    page.loadHistory(1, true)
    await tick()
    kit.ok('C9 待使用预约记录显示取消入口', page.data.historyRows.length === 1
      && page.data.historyRows[0].canCancel === true && page.data.historyRows[0].canQr === true)
    modalCalls = []
    modalConfirm = false
    page.onCancelHistory(tap({ index: 0 }))
    kit.ok('C10 取消前弹出确认框且按钮不超过四个字',
      modalCalls.length === 1 && modalCalls[0].confirmText === '取消预约' && modalCalls[0].cancelText.length <= 4
        && modalCalls[0].confirmText.length <= 4 && /2楼研习室/.test(modalCalls[0].content)
        && typeof modalCalls[0].fail === 'function' && cancelCalls.length === 0)
    modalCalls = []
    modalConfirm = true
    page.onOpenHistoryQr(tap({ index: 0 }))
    await tick()
    await tick()
    page.onCancelSuccess()
    await tick()
    await tick()
    await tick()
    kit.ok('C11 从预约码面板取消成功并关闭面板',
      page.data.success === null && page.data.successQr.imageUrl === ''
        && cancelCalls.length === 1 && cancelCalls[0].app === 'study' && cancelCalls[0].id === '30035260')
    kit.ok('C12 取消成功后移除本地日程缓存并刷新记录',
      reserveEventsMod.loadEvents().every(function (e) { return e.id !== '30035260' })
        && page.data.historyRows.length === 1 && page.data.historyRows[0].cancelled === true
        && page.data.historyRows[0].canCancel === false && page.data.historyRows[0].canQr === false
        && page.data.cancellingKey === '')

    histStatus = 0
    reserveEventsMod.upsert({
      id: '30035260', app: 'study', groupLabel: '2–4楼研习室', itemId: 7162, name: '2楼研习室',
      date: tomorrow, startTime: '11:00', endTime: '12:00', status: 0, signInModel: 4,
    })
    page.loadHistory(1, true)
    await tick()
    cancelResult = { ok: false, msg: '取消次数已用完' }
    modalCalls = []
    modalConfirm = true
    page.onCancelHistory(tap({ index: 0 }))
    await tick()
    await tick()
    const failModal = modalCalls.filter(function (o) { return o.title === '取消失败' }).pop()
    kit.ok('C13 取消失败时显示安全提示且保留本地日程',
      !!failModal && /取消次数已用完/.test(failModal.content)
        && reserveEventsMod.loadEvents().some(function (e) { return e.id === '30035260' })
        && page.data.historyRows[0].canCancel === true && page.data.cancellingKey === '')
    cancelResult = { ok: false, uncertain: true, msg: '取消结果未确认' }
    modalCalls = []
    modalConfirm = true
    page.onCancelHistory(tap({ index: 0 }))
    await tick()
    await tick()
    const uncertainModal = modalCalls.filter(function (o) { return o.title === '取消结果待确认' }).pop()
    kit.ok('C14 取消结果待确认时提示刷新核对且不移除本地日程',
      !!uncertainModal && /刷新/.test(uncertainModal.content) && typeof uncertainModal.fail === 'function'
        && reserveEventsMod.loadEvents().some(function (e) { return e.id === '30035260' })
        && page.data.cancellingKey === '')
    syncMod.queryReserveHistory = originalQueryHistory
    syncMod.cancelReserveBooking = originalCancel
    wxStub.showModal = originalModal

    const beforeOverview = overviewCalls.length
    libraryMod.clearTicket()
    libraryMod.clearCookie()
    libraryMod.saveAccount('student-001', 'TestPass!2026')
    loginCalls = []
    loginResult = { ok: true, data: { sessionTicket: 'ticket-auto' } }
    page.loadPage(true)
    await tick()
    await tick()
    kit.ok('P14 票据缺失时用记住的账号自动登录并恢复',
      loginCalls.length === 1 && loginCalls[0].username === 'student-001'
        && loginCalls[0].password === 'TestPass!2026' && libraryMod.getTicket() === 'ticket-auto'
        && libraryMod.hasCookie() === false && page.data.view === 'ready'
        && page.data.selectedGroup === 'study' && page.data.selectedRoomId === 7162
        && overviewCalls.length === beforeOverview + 2
        && page.data.selectedDate === tomorrow && page.data.slots.length === 2)

    overviewFailure = 'needAuth'
    loginResult = { ok: true, data: { sessionTicket: 'ticket-second' } }
    page.loadPage(true)
    await tick()
    await tick()
    await tick()
    kit.ok('P15 自动重登后仍失效时停止循环并提示重新登录',
      page.data.view === 'auth' && loginCalls.length === 2 && libraryMod.hasTicket() === false
        && /过期|自动登录/.test(page.data.viewMessage || ''))

    libraryMod.clearAccount()
    page.onRetryAuth()
    kit.ok('P16 清除记住账号后重试进入未连接状态', page.data.view === 'no_auth')
    const callsNow = overviewCalls.length
    page.loadPage(true)
    await tick()
    kit.ok('P17 无凭证且未记住账号时不请求云函数',
      page.data.view === 'no_auth' && overviewCalls.length === callsNow && loginCalls.length === 2)

    // ── 自动登录触发短信二次认证：转交登录页 ──
    libraryMod.saveAccount('student-002', 'TestPass!2026')
    loginCalls = []
    loginResult = {
      ok: false, needMfa: true, msg: '验证码已发送到手机尾号 1234',
      data: { mfa: true, mfaTicket: 'mfa-ticket-auto', cooldownSec: 60 },
    }
    navCalls.length = 0
    page.onRetryAuth()
    await tick()
    const pending = fakeApp.globalData.reserveMfaPending
    kit.ok('P18 自动登录需要短信二次验证时转交登录页', loginCalls.length === 1
      && !!pending && pending.mfaTicket === 'mfa-ticket-auto' && /1234/.test(pending.hint || '')
      && navCalls.length === 1 && navCalls[0].url === '/pages/reserve/liblogin?mfa=1'
      && libraryMod.hasTicket() === false && /自动登录/.test(page.data.loadingDesc || ''))
    fakeApp.globalData.reserveMfaPending = null
    page.onShow()
    await tick()
    kit.ok('P19 从验证页返回且未完成验证时显示重新登录提示且不重复发码',
      page.data.view === 'auth' && /二次验证/.test(page.data.viewMessage || '')
        && loginCalls.length === 1 && libraryMod.hasAccount() === true)

    // ── 从周课表/今日跳过进来直接打开我的预约 ──
    libraryMod.clearAccount()
    libraryMod.clearTicket()
    libraryMod.saveCookie('oa_uid=555; x=1')
    overviewFailure = ''
    const page2 = Object.assign({}, page)
    page2.data = JSON.parse(JSON.stringify(page.data))
    page2.setData = function (patch) {
      Object.keys(patch).forEach(function (k) { this.data[k] = patch[k] }, this)
    }
    const overviewBeforeTab = overviewCalls.length
    page2.onLoad({ tab: 'history' })
    await tick()
    await tick()
    kit.ok('P20 带 tab=history 进入时直接打开我的预约并加载记录',
      page2.data.view === 'ready' && page2.data.mode === 'history'
        && page2.data.historyLoaded === true && page2.data.historyRows.length === 3
        && overviewCalls.length === overviewBeforeTab + 2)
    page2.onUnload()
  } finally {
    page.onUnload()
    if (prevWx === undefined) delete global.wx
    else global.wx = prevWx
    if (prevPage === undefined) delete global.Page
    else global.Page = prevPage
    if (prevGetApp === undefined) delete global.getApp
    else global.getApp = prevGetApp
  }
}

async function run() {
  await serverTests()
  utilTests()
  libraryTests()
  await pageTests()
  kit.finish('研习室预约')
}

run().catch(function (e) {
  console.error(e)
  process.exitCode = 1
})
