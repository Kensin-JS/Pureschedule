'use strict'
/**
 * 测试：空教室实时查询（N2155）—— 位掩码、HTML 元数据解析、sessionTicket 签发与校验、
 * 正常分页查询、隐私白名单与手机号脱敏、过期/篡改票据 1002、下游 500 容错。
 */
const path = require('path')
const paths = require('./lib/paths.js')
const kit = require('./lib/kit.js')

const axiosStub = require('axios')
const cf = require(path.join(paths.CF_DIR, 'index.js'))
const internal = cf._internal

const FAKE_USER = '202600000000'
const FAKE_PWD = 'MockPass!2026'
const VALID_COOKIE = 'WFWSESSID=MOCKWFWSESSION456; route=mockroute'

function resetEnv() {
  delete process.env.KB_MOCK_FAULT
  delete process.env.KB_MOCK_LOGIN_FAIL
  delete process.env.KB_MOCK_MFA
}

async function run() {
  kit.out('=== 测试：空教室查询 (N2155) ===')
  resetEnv()

  // ── 1. 纯函数：位掩码与元数据解析 ──
  kit.ok('E1.1 calcBitmask([14..19]) === "516096"',
    internal.calcBitmask([14, 15, 16, 17, 18, 19]) === '516096',
    '实际=' + internal.calcBitmask([14, 15, 16, 17, 18, 19]))
  kit.ok('E1.2 calcBitmask([1..10]) === "1023"',
    internal.calcBitmask([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) === '1023',
    '实际=' + internal.calcBitmask([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))
  kit.ok('E1.3 calcBitmask 去重且忽略非法值',
    internal.calcBitmask([1, 1, 2, 0, -3, 35, 'abc']) === '3',
    '实际=' + internal.calcBitmask([1, 1, 2, 0, -3, 35, 'abc']))

  const parsedEmpty = internal.parseRoomMetaHtml('')
  kit.ok('E1.4 parseRoomMetaHtml 空 HTML 返回兜底校区、全部楼栋与多媒体教室(01)类别',
    parsedEmpty.campuses.length === 1 && parsedEmpty.campuses[0].value === '1'
      && parsedEmpty.buildings[0].value === ''
      && parsedEmpty.categories.length === 2
      && parsedEmpty.categories[0].value === ''
      && parsedEmpty.categories[1].value === '01'
      && parsedEmpty.categories[1].label === '多媒体教室',
    '实际=' + JSON.stringify(parsedEmpty))

  const trickyHtml = '<select data-tip="a>b" name = "cx_lh"><option value="">全部<option value="18">广学楼</option></select>'
  const parsedTricky = internal.parseSelectOptions(trickyHtml, 'lh')
  kit.ok('E1.5 parseSelectOptions 兼容属性含 >、别名 cx_lh 与未闭合 option',
    parsedTricky.options.length === 2 && parsedTricky.options[1].value === '18' && parsedTricky.options[1].label === '广学楼',
    '实际=' + JSON.stringify(parsedTricky))

  // ── 1b. 前端 sync.js 缓存守卫：不缓存只有全部的降级壳 ──
  const fakeStore = {}
  const prevWx = global.wx
  global.wx = {
    getStorageSync: function (k) { return fakeStore[k] },
    setStorageSync: function (k, v) { fakeStore[k] = v },
    removeStorageSync: function (k) { delete fakeStore[k] },
  }
  const syncMod = require(path.join(paths.PROJECT_ROOT, 'miniprogram/utils/sync.js'))
  syncMod.saveRoomMeta({
    campuses: [{ value: '1', label: '湖光校区' }],
    buildings: [{ value: '', label: '全部' }],
    categories: [{ value: '', label: '全部' }],
  })
  kit.ok('E1.6 saveRoomMeta 不缓存只有全部的空降级壳',
    fakeStore[syncMod.ROOM_META_KEY] === undefined && syncMod.loadRoomMeta() === null,
    'store=' + JSON.stringify(fakeStore[syncMod.ROOM_META_KEY]))
  fakeStore[syncMod.ROOM_META_KEY] = {
    campuses: [{ value: '1', label: '湖光校区' }, { value: '2', label: '海滨校区' }],
    buildings: [{ value: '', label: '全部' }],
    categories: [{ value: '', label: '全部' }],
  }
  kit.ok('E1.7 loadRoomMeta 遇到楼栋与类别均<=1 的旧缓存时返回 null',
    syncMod.loadRoomMeta() === null,
    'loaded=' + JSON.stringify(syncMod.loadRoomMeta()))
  if (prevWx === undefined) delete global.wx
  else global.wx = prevWx

  // ── 2. sync 与 syncCookie 均下发 sessionTicket ──
  const syncRes = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  kit.ok('E2.1 sync 返回有效 sessionTicket',
    syncRes.code === 0 && typeof syncRes.data.sessionTicket === 'string' && syncRes.data.sessionTicket.length > 20,
    'len=' + (syncRes.data && syncRes.data.sessionTicket ? syncRes.data.sessionTicket.length : 0))

  const cookieRes = await cf.main({ action: 'syncCookie', cookie: VALID_COOKIE })
  kit.ok('E2.2 syncCookie 返回有效 sessionTicket',
    cookieRes.code === 0 && typeof cookieRes.data.sessionTicket === 'string' && cookieRes.data.sessionTicket.length > 20,
    'len=' + (cookieRes.data && cookieRes.data.sessionTicket ? cookieRes.data.sessionTicket.length : 0))

  const ticket = syncRes.data.sessionTicket

  // ── 3. roomMeta 正常拉取 ──
  const metaRes = await cf.main({ action: 'roomMeta', sessionTicket: ticket })
  kit.ok('E3.1 roomMeta code===0', metaRes.code === 0, '实际 code=' + metaRes.code + ' msg=' + metaRes.msg)
  kit.ok('E3.2 roomMeta 解析出 3 个校区 / 楼栋 / 场地类别',
    !!(metaRes.data && metaRes.data.meta
      && metaRes.data.meta.campuses.length === 3
      && metaRes.data.meta.buildings.length === 3
      && metaRes.data.meta.categories.length === 3),
    '实际=' + JSON.stringify(metaRes.data && metaRes.data.meta))
  kit.ok('E3.3 roomMeta 刷新并返回 sessionTicket',
    !!(metaRes.data && typeof metaRes.data.sessionTicket === 'string' && metaRes.data.sessionTicket.length > 20),
    '')

  // ── 4. queryRooms 正常查询 + 白名单与手机号脱敏 + 表单编码校验 ──
  const mark = axiosStub.__reqLog.length
  const q1 = await cf.main({
    action: 'queryRooms',
    sessionTicket: ticket,
    needMeta: true,
    xqh_id: '1',
    xnm: '2025',
    xqm: '12',
    weeks: [14, 15, 16, 17, 18, 19],
    days: [1, 3],
    sections: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    page: 1,
    pageSize: 50,
  })
  const qLog = axiosStub.__reqLog.slice(mark)
  const overlap = require('./lib/overlap').overlap
  kit.ok('空教室参数齐全时列表和下拉菜单并发请求',
    await overlap(axiosStub, 'cdjy_cxCdjyIndex', 'cdjy_cxKxcdlb', () => cf.main({
      action: 'queryRooms', sessionTicket: ticket, weeks: [1], days: [2], sections: [3],
      xnm: '2025', xqm: '12', xqh_id: '1', needMeta: true,
    })))
  const beforeDefaults = axiosStub.__reqLog.length
  const auto = await cf.main({ action: 'queryRooms', sessionTicket: ticket, needMeta: true, weeks: [1], days: [2], sections: [3] })
  const autoPost = axiosStub.__reqLog.slice(beforeDefaults).find(e => e.url.includes('cdjy_cxKxcdlb'))
  kit.ok('缺参数时仍读取教务菜单的默认学年学期', auto.code === 0 && autoPost &&
    autoPost.body.includes('xnm=2025') && autoPost.body.includes('xqm=12'))
  const postEntry = qLog.find(function (e) { return e.url.indexOf('/cdjy/cdjy_cxKxcdlb.html') >= 0 })
  kit.ok('E4.1 queryRooms code===0 且返回 2 条第 1 页数据',
    q1.code === 0 && q1.data && q1.data.rooms.length === 2 && q1.data.totalCount === 3 && q1.data.totalPage === 2,
    '实际=' + JSON.stringify(q1))
  kit.ok('E4.2 POST 表单含正确 zcd=516096 / xqj=1%2C3 / jcd=1023 且无冗余 fwzt',
    !!(postEntry && postEntry.body.indexOf('zcd=516096') >= 0
      && postEntry.body.indexOf('xqj=1%2C3') >= 0
      && postEntry.body.indexOf('jcd=1023') >= 0
      && postEntry.body.indexOf('fwzt=') < 0),
    'body=' + (postEntry ? postEntry.body : 'none'))
  const serialized = JSON.stringify(q1.data.rooms)
  kit.ok('E4.3 备注中 11 位手机号已脱敏为 ***',
    q1.data.rooms[0].note.indexOf('***') >= 0 && serialized.indexOf('13800138000') < 0,
    'note=' + JSON.stringify(q1.data.rooms[0].note))
  kit.ok('E4.3b 正方 16 位二进制占位备注 bz="1011000000000000" 已过滤为空串',
    q1.data.rooms[1].note === '',
    'note=' + JSON.stringify(q1.data.rooms[1].note))
  kit.ok('E4.4 白名单过滤：不含管理员姓名与电话',
    serialized.indexOf('张三管理员') < 0 && serialized.indexOf('13900139000') < 0,
    'rooms=' + serialized)
  kit.ok('E4.5 needMeta=true 时同时返回 meta',
    !!(q1.data.meta && q1.data.meta.campuses && q1.data.meta.campuses.length === 3),
    '')

  // ── 5. 分页加载第 2 页 ──
  const q2 = await cf.main({
    action: 'queryRooms',
    sessionTicket: q1.data.sessionTicket,
    weeks: [14],
    days: [1],
    sections: [1, 2],
    page: 2,
    pageSize: 50,
  })
  kit.ok('E5.1 第 2 页返回 1 条数据且 currentPage===2',
    q2.code === 0 && q2.data && q2.data.currentPage === 2 && q2.data.rooms.length === 1 && q2.data.rooms[0].code === 'ZH305',
    '实际=' + JSON.stringify(q2))

  // ── 6. 参数缺失校验 ──
  const badParam = await cf.main({
    action: 'queryRooms',
    sessionTicket: ticket,
    weeks: [],
    days: [1],
    sections: [1, 2],
  })
  kit.ok('E6.1 空周次返回 code===-1 可读提示', badParam.code === -1 && /周次/.test(badParam.msg), '实际=' + JSON.stringify(badParam))

  // ── 7. 缺失 / 篡改 / 过期 sessionTicket 返回 1002 ──
  const noTicket = await cf.main({ action: 'roomMeta' })
  kit.ok('E7.1 缺 sessionTicket 返回 code===1002', noTicket.code === 1002, '实际=' + JSON.stringify(noTicket))

  const badTicket = await cf.main({ action: 'queryRooms', sessionTicket: 'tampered.invalid.ticket', weeks: [1], days: [1], sections: [1] })
  kit.ok('E7.2 篡改 sessionTicket 返回 code===1002', badTicket.code === 1002, '实际=' + JSON.stringify(badTicket))

  const expiredTicket = ((payload) => require('../../cloudfunctions/getSchedule/security').run('mock-test-user', () => internal.encryptMfaTicket(payload)))({
    kind: 'jwSession',
    cookieEntries: [['WFWSESSID', 'MOCKWFWSESSION456']],
    issuedAt: Date.now() - internal.SESSION_TICKET_TTL - 5000,
  })
  const expRes = await cf.main({ action: 'roomMeta', sessionTicket: expiredTicket })
  kit.ok('E7.3 过期 sessionTicket 返回 code===1002', expRes.code === 1002, '实际=' + JSON.stringify(expRes))

  // ── 8. 下游 500 故障容错 ──
  process.env.KB_MOCK_FAULT = 'emptyRooms'
  const faultRes = await cf.main({
    action: 'queryRooms',
    sessionTicket: ticket,
    weeks: [1],
    days: [1],
    sections: [1, 2],
  })
  resetEnv()
  kit.ok('E8.1 emptyRooms 500 时返回 code===-1 且不崩溃',
    faultRes.code === -1 && typeof faultRes.msg === 'string' && faultRes.msg.length > 0,
    '实际=' + JSON.stringify(faultRes))

  kit.finish('空教室查询测试')
}

run().catch(function (e) {
  console.error(e)
  process.exit(1)
})
