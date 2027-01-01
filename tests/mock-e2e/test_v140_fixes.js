'use strict'
/**
 * 回归测试：v1.4.0 提审前修复与登录态/体验优化
 *   1) 续期网络超时/5xx/预算耗尽保留凭据，不误判 1002
 *   2) 空教室列表成功但楼栋页失败/过期时优先返回教室，且不污染 roomMetaCache
 *   3) 并发请求（先 1002 后 0 / 先 0 续期后 1002 / 全 1002）统一协调
 *   4) 壁纸非本周灰卡不覆盖本周课程 + 一键恢复默认排版
 *   5) 空教室重登保留查询条件并自动续查 + 客户端筛选空页自动翻页 + 记住校区楼栋 + 快捷查询
 *   6) 凭据写入存储失败检查与提示 + 7 天滑动 / 30 天上限 + 登录态展示 + 楼栋缓存定期更新
 *   7) 今日课表下一节课开课倒计时
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')

const axiosStub = require('axios')
const cf = require(path.join(paths.CF_DIR, 'index.js'))
const security = require(path.join(paths.CF_DIR, 'security.js'))
const internal = cf._internal
const scheduleUtil = require(path.join(paths.PROJECT_ROOT, 'miniprogram', 'utils', 'schedule_util.js'))
const build = require(path.join(paths.PROJECT_ROOT, 'miniprogram', 'utils', 'build.js'))

const FAKE_USER = '202600000000'
const FAKE_PWD = 'MockPass!2026'
const DAY_MS = 24 * 60 * 60 * 1000

function makeWxStore() {
  const store = {}
  return {
    store: store,
    getStorageSync: function (k) { return store[k] },
    setStorageSync: function (k, v) { store[k] = v },
    removeStorageSync: function (k) { delete store[k] },
    showToast: function () {},
    showLoading: function () {},
    hideLoading: function () {},
  }
}

function loadPageWithMocks(pageRelPath, deps, wxObj) {
  let pageDef = null
  const context = {
    module: { exports: {} },
    getApp: function () { return {} },
    Page: function (def) { pageDef = def },
    require: function (mod) {
      if (deps && Object.prototype.hasOwnProperty.call(deps, mod)) return deps[mod]
      return {}
    },
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    Date: Date,
    wx: wxObj || makeWxStore(),
    console: console,
  }
  const src = fs.readFileSync(path.join(paths.PROJECT_ROOT, pageRelPath), 'utf8')
  vm.runInNewContext(src, context)
  return { page: pageDef, context: context }
}

async function run() {
  kit.out('=== 测试：v1.4.0 提审前修复与登录态/体验优化 ===')

  // ── 0. 基础有效票据 ──
  const syncRes = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  const baseTicket = syncRes.data.sessionTicket
  kit.ok('F0 获取基础 sessionTicket 成功', syncRes.code === 0 && !!baseTicket, '')

  // ── 1. 7 天滑动有效期 + 30 天绝对上限 ──
  const now = Date.now()
  let tSlidingOk, tOver30d, tIdle8d
  security.run('mock-test-user', function () {
    tSlidingOk = security.encrypt({
      kind: 'jwSession',
      cookieEntries: [{ name: 'WFWSESSID', value: 'MOCK', path: '/' }],
      originIssuedAt: now - 20 * DAY_MS,
      issuedAt: now - 2 * DAY_MS,
    })
    tOver30d = security.encrypt({
      kind: 'jwSession',
      cookieEntries: [{ name: 'WFWSESSID', value: 'MOCK', path: '/' }],
      originIssuedAt: now - 31 * DAY_MS,
      issuedAt: now - 1 * DAY_MS,
    })
    tIdle8d = security.encrypt({
      kind: 'jwSession',
      cookieEntries: [{ name: 'WFWSESSID', value: 'MOCK', path: '/' }],
      originIssuedAt: now - 10 * DAY_MS,
      issuedAt: now - 8 * DAY_MS,
    })
  })
  const decSliding = security.run('mock-test-user', function () {
    return internal.decryptMfaTicket(tSlidingOk, internal.SESSION_TICKET_TTL, 'jwSession', internal.SESSION_TICKET_MAX_TTL)
  })
  const decOver30 = security.run('mock-test-user', function () {
    return internal.decryptMfaTicket(tOver30d, internal.SESSION_TICKET_TTL, 'jwSession', internal.SESSION_TICKET_MAX_TTL)
  })
  const decIdle8 = security.run('mock-test-user', function () {
    return internal.decryptMfaTicket(tIdle8d, internal.SESSION_TICKET_TTL, 'jwSession', internal.SESSION_TICKET_MAX_TTL)
  })
  kit.ok('F1.1 首次登录 20 天但 2 天前续期的票据仍有效（7 天滑动 / 30 天上限）',
    !!decSliding && internal.SESSION_TICKET_MAX_TTL === 30 * DAY_MS, '')
  kit.ok('F1.2 超过 30 天上限或 7 天未续期的票据均失效',
    decOver30 === null && decIdle8 === null, '')

  // ── 2. Bug #1：续期遇超时/502/预算不足返回 -1 而非 1002，保留本地票据 ──
  const origAxiosReq = axiosStub.request
  try {
    axiosStub.request = function (cfg) {
      const u = String((cfg && cfg.url) || '')
      if (u.indexOf('/cdjy/cdjy_cxKxcdlb.html') >= 0) {
        return Promise.resolve({ status: 901, headers: {}, data: '' })
      }
      if (/\/https:\/\/jw\.gdou\.edu\.cn\/?$/.test(u)) {
        return Promise.reject(Object.assign(new Error('timeout of 10000ms exceeded'), { code: 'ECONNABORTED' }))
      }
      if (u.indexOf('/authserver/login?service=') >= 0) {
        return Promise.resolve({ status: 502, headers: {}, data: 'Bad Gateway' })
      }
      return origAxiosReq(cfg)
    }
    const prevDelay = process.env.KB_JW_RETRY_DELAY_MS
    process.env.KB_JW_RETRY_DELAY_MS = '0'
    const timeoutRes = await cf.main({
      action: 'queryRooms',
      sessionTicket: baseTicket,
      weeks: [1],
      days: [1],
      sections: [1, 2],
    })
    if (prevDelay === undefined) delete process.env.KB_JW_RETRY_DELAY_MS
    else process.env.KB_JW_RETRY_DELAY_MS = prevDelay
    kit.ok('F2.1 续期超时 + 网关 502 返回 code=-1 而非 1002，提示保留登录态',
      timeoutRes.code === -1 && /保留/.test(timeoutRes.msg),
      'res=' + JSON.stringify(timeoutRes))

    // 预算不足时的 withSilentRenewal 也必须返回非过期错误
    let budgetErr = null
    const lowBudget = {
      elapsed: function () { return 42000 },
      remaining: function () { return 8000 },
      check: function () {},
      record: function () {},
    }
    try {
      await internal.withSilentRenewal(internal.createJar(), lowBudget, function () {
        return Promise.reject(new Error('教务接口返回 HTTP 901'))
      })
    } catch (e) { budgetErr = e }
    kit.ok('F2.2 续期预算不足抛可重试超时错误而非 901 会话过期',
      !!budgetErr && /超时/.test(budgetErr.message) && !/901|403|302|登录态已失效/.test(budgetErr.message),
      'err=' + (budgetErr && budgetErr.message))

    // ── 3. Bug #2：空教室列表成功但楼栋页返回 403/过期或 500，优先展示已查到的教室 ──
    axiosStub.request = function (cfg) {
      const u = String((cfg && cfg.url) || '')
      if (u.indexOf('/cdjy/cdjy_cxCdjyIndex.html') >= 0) {
        return Promise.resolve({ status: 403, headers: {}, data: '<input id="pwdEncryptSalt" value="S"><input name="password">' })
      }
      return origAxiosReq(cfg)
    }
    const partialRes = await cf.main({
      action: 'queryRooms',
      sessionTicket: baseTicket,
      needMeta: true,
      xnm: '2025',
      xqm: '12',
      xqh_id: '1',
      weeks: [14],
      days: [1],
      sections: [1, 2],
    })
    kit.ok('F3.1 楼栋页 403 但空教室列表成功时仍返回 code=0 和教室列表，且不下发空兜底 meta',
      partialRes.code === 0
        && Array.isArray(partialRes.data && partialRes.data.rooms)
        && partialRes.data.rooms.length === 2
        && partialRes.data.meta === undefined,
      'res=' + JSON.stringify({ code: partialRes.code, len: partialRes.data && partialRes.data.rooms && partialRes.data.rooms.length, meta: partialRes.data && partialRes.data.meta }))

    // ── 3b. roomMeta 遇 200 繁忙页 / 502 / 200 空白页均返回 -1（保留登录态），且 901 优先走续期 ──
    axiosStub.request = function (cfg) {
      const u = String((cfg && cfg.url) || '')
      if (u.indexOf('/cdjy/cdjy_cxCdjyIndex.html') >= 0) {
        return Promise.resolve({ status: 200, headers: {}, data: '<html><body>系统繁忙，请稍后再试</body></html>' })
      }
      return origAxiosReq(cfg)
    }
    const busyMetaRes = await cf.main({ action: 'roomMeta', sessionTicket: baseTicket })
    const busyQueryRes = await cf.main({
      action: 'queryRooms', sessionTicket: baseTicket, needMeta: true,
      xnm: '2025', xqm: '12', xqh_id: '1', weeks: [14], days: [1], sections: [1, 2],
    })
    kit.ok('F3.1b roomMeta 遇 HTTP 200 繁忙页返回 code=-1 保留凭据，并行 queryRooms 仍正常返回教室且无空 meta',
      busyMetaRes.code === -1 && busyQueryRes.code === 0
        && busyQueryRes.data.rooms.length === 2 && busyQueryRes.data.meta === undefined,
      JSON.stringify({ busyMeta: busyMetaRes.code, busyQuery: busyQueryRes.code, meta: busyQueryRes.data && busyQueryRes.data.meta }))

    axiosStub.request = function (cfg) {
      const u = String((cfg && cfg.url) || '')
      if (u.indexOf('/cdjy/cdjy_cxCdjyIndex.html') >= 0) {
        return Promise.resolve({ status: 502, headers: {}, data: 'Bad Gateway' })
      }
      return origAxiosReq(cfg)
    }
    const gw502Meta = await cf.main({ action: 'roomMeta', sessionTicket: baseTicket })

    axiosStub.request = function (cfg) {
      const u = String((cfg && cfg.url) || '')
      if (u.indexOf('/cdjy/cdjy_cxCdjyIndex.html') >= 0) {
        return Promise.resolve({ status: 200, headers: {}, data: '' })
      }
      return origAxiosReq(cfg)
    }
    const blankMeta = await cf.main({ action: 'roomMeta', sessionTicket: baseTicket })
    kit.ok('F3.1c roomMeta 遇 502 与 200 空白页均返回 code=-1 而非伪成功',
      gw502Meta.code === -1 && blankMeta.code === -1,
      JSON.stringify({ gw502: gw502Meta.code, blank: blankMeta.code }))

    let meta901Count = 0
    axiosStub.request = function (cfg) {
      const u = String((cfg && cfg.url) || '')
      if (u.indexOf('/cdjy/cdjy_cxCdjyIndex.html') >= 0 && meta901Count === 0) {
        meta901Count++
        return Promise.resolve({ status: 901, headers: {}, data: '' })
      }
      if (/\/https:\/\/jw\.gdou\.edu\.cn\/?$/.test(u)) {
        return Promise.resolve({ status: 200, headers: { 'set-cookie': ['urlss_jw=RENEWED_901; Path=/'] }, data: '<html><title>教务平台</title></html>' })
      }
      if (u.indexOf('/xtgl/dl_loginForward.html') >= 0) {
        return Promise.resolve({ status: 200, headers: { 'set-cookie': ['JSESSIONID=RENEWED_901; Path=/'] }, data: '<html></html>' })
      }
      return origAxiosReq(cfg)
    }
    const recover901Meta = await cf.main({ action: 'roomMeta', sessionTicket: baseTicket })
    kit.ok('F3.1d roomMeta 遇 HTTP 901 不被 isGatewayBusyPage 误吞，优先静默续期并成功返回元数据',
      meta901Count === 1 && recover901Meta.code === 0 && recover901Meta.data && recover901Meta.data.meta.buildings.length > 1,
      JSON.stringify({ count: meta901Count, code: recover901Meta.code }))
  } finally {
    axiosStub.request = origAxiosReq
  }

  // ── 4. 前端 sync.js：空兜底不入缓存、roomMeta TTL、凭据写入失败检查、并发协调、登录态状态 ──
  const wxMock = makeWxStore()
  const resolvers = []
  wxMock.cloud = {
    callFunction: function (opt) {
      return new Promise(function (resolve) {
        resolvers.push({ data: opt && opt.data, resolve: resolve })
      })
    },
  }
  const prevWx = global.wx
  global.wx = wxMock
  delete require.cache[require.resolve(paths.SYNC_FILE)]
  const sync = require(paths.SYNC_FILE)

  // 4a. parseRoomMetaHtml('') 含 2 个默认类别也不得被 saveRoomMeta 误存
  const savedFallback = sync.saveRoomMeta(internal.parseRoomMetaHtml(''))
  kit.ok('F3.2 saveRoomMeta 拒绝缓存 parseRoomMetaHtml("") 空降级壳',
    savedFallback === false && sync.loadRoomMeta() === null, '')

  // 4b. roomMeta 缓存时间戳与定期更新判定
  const realMeta = {
    campuses: [{ value: '1', label: '湖光校区' }],
    buildings: [{ value: '', label: '全部' }, { value: '18', label: '广学楼' }],
    categories: [{ value: '', label: '全部' }, { value: '01', label: '多媒体教室' }, { value: '02', label: '智慧教室' }],
  }
  sync.saveRoomMeta(realMeta)
  const freshMeta = sync.loadRoomMeta()
  kit.ok('F4.1 saveRoomMeta 写入 cachedAt 且刚写入不过期',
    !!(freshMeta && freshMeta.cachedAt > 0) && sync.isRoomMetaStale(freshMeta) === false, '')
  wxMock.store[sync.ROOM_META_KEY].cachedAt = Date.now() - sync.ROOM_META_TTL_MS - 1000
  kit.ok('F4.2 roomMetaCache 超过 7 天判定为需刷新',
    sync.isRoomMetaStale() === true, '')

  // 4c. Bug #3 并发场景 A：queryRooms 先返回 1002，在途 roomMeta 后返回成功 + 新票据 T1 → queryRooms 自动用 T1 重试一次并成功
  sync.saveSessionTicket('T0')
  resolvers.length = 0
  const pRoomsA = sync.queryEmptyRoomsViaCloud({ weeks: [1], days: [1], sections: [1] })
  const pMetaA = sync.fetchRoomMetaViaCloud()
  kit.ok('F5.1 并发发起 queryRooms 与 roomMeta 两条请求', resolvers.length === 2, 'n=' + resolvers.length)
  let roomsASettledEarly = false
  pRoomsA.then(function () { roomsASettledEarly = true })
  resolvers[0].resolve({ result: { code: 1002, msg: 'expired' } })
  await new Promise(function (r) { setTimeout(r, 10) })
  kit.ok('F5.2 queryRooms 先返回 1002 时等待在途兄弟，暂不清票据且不提前报错中断',
    roomsASettledEarly === false && sync.loadSessionTicket() === 'T0',
    JSON.stringify({ early: roomsASettledEarly, ticket: sync.loadSessionTicket() }))
  resolvers[1].resolve({ result: { code: 0, data: { meta: realMeta, sessionTicket: 'T1' } } })
  await new Promise(function (r) { setTimeout(r, 10) })
  const retryRoomsA = resolvers[2]
  if (retryRoomsA) {
    retryRoomsA.resolve({ result: { code: 0, data: { rooms: [{ id: '1', name: '广学楼101' }], totalCount: 1, totalPage: 1, currentPage: 1, sessionTicket: 'T1' } } })
  }
  const [rRoomsA, rMetaA] = await Promise.all([pRoomsA, pMetaA])
  kit.ok('F5.3 兄弟续期到 T1 后，先前 1002 的 queryRooms 自动用 T1 重试一次并成功',
    !!retryRoomsA && retryRoomsA.data.sessionTicket === 'T1'
      && rRoomsA.ok === true && rRoomsA.data.rooms.length === 1
      && rMetaA.ok === true && sync.loadSessionTicket() === 'T1',
    JSON.stringify({ retry: !!(retryRoomsA && retryRoomsA.data.sessionTicket === 'T1'), rRoomsA: rRoomsA.ok, ticket: sync.loadSessionTicket() }))

  // 4d. Bug #3 并发场景 B：请求 1 先成功并续期到 T2，请求 2 后返回 1002 → 自动用 T2 重试一次并成功
  resolvers.length = 0
  const pRooms2 = sync.queryEmptyRoomsViaCloud({ weeks: [1], days: [1], sections: [1] })
  const pMeta2 = sync.fetchRoomMetaViaCloud()
  resolvers[0].resolve({ result: { code: 0, data: { rooms: [], totalCount: 0, totalPage: 0, currentPage: 1, sessionTicket: 'T2' } } })
  await pRooms2
  resolvers[1].resolve({ result: { code: 1002, msg: 'expired' } })
  await new Promise(function (r) { setTimeout(r, 10) })
  const retryReq = resolvers[2]
  if (retryReq) {
    retryReq.resolve({ result: { code: 0, data: { meta: realMeta, sessionTicket: 'T2' } } })
  }
  const rMeta2 = await pMeta2
  kit.ok('F5.4 另一请求已续期到 T2 时，后到 1002 自动以 T2 重试并成功',
    !!retryReq && retryReq.data.sessionTicket === 'T2' && rMeta2.ok === true && sync.loadSessionTicket() === 'T2',
    'retried=' + !!(retryReq && retryReq.data.sessionTicket === 'T2') + ' ok=' + (rMeta2 && rMeta2.ok))

  // 4e. Bug #3 并发场景 C：queryRooms 先 1002、roomMeta 后 1002 → 两者均收到 needReauth 且票据被清除
  resolvers.length = 0
  const pBoth1 = sync.queryEmptyRoomsViaCloud({ weeks: [1], days: [1], sections: [1] })
  const pBoth2 = sync.fetchRoomMetaViaCloud()
  resolvers[0].resolve({ result: { code: 1002, msg: 'expired' } })
  resolvers[1].resolve({ result: { code: 1002, msg: 'expired' } })
  const [rBoth1, rBoth2] = await Promise.all([pBoth1, pBoth2])
  kit.ok('F5.5 同批全部返回 1002 时两条请求均拿到 needReauth 并清除过期票据',
    rBoth1.ok === false && rBoth1.needReauth === true
      && rBoth2.ok === false && rBoth2.needReauth === true
      && sync.loadSessionTicket() === '',
    JSON.stringify({ rBoth1: rBoth1.needReauth, rBoth2: rBoth2.needReauth, ticket: sync.loadSessionTicket() }))

  // 4e2. Bug #3 并发场景 D：queryRooms 先 1002、roomMeta 后网络失败 → 票据清除且 queryRooms 及时返回 needReauth
  sync.saveSessionTicket('T3')
  resolvers.length = 0
  const pExpNet1 = sync.queryEmptyRoomsViaCloud({ weeks: [1], days: [1], sections: [1] })
  const pExpNet2 = sync.fetchRoomMetaViaCloud()
  resolvers[0].resolve({ result: { code: 1002, msg: 'expired' } })
  resolvers[1].resolve({ result: { code: -1, msg: '教务网络异常' } })
  const [rExpNet1, rExpNet2] = await Promise.all([pExpNet1, pExpNet2])
  kit.ok('F5.6 查询先 1002、楼栋后网络失败时，结束后清除过期票据且查询及时返回 needReauth',
    rExpNet1.ok === false && rExpNet1.needReauth === true
      && rExpNet2.ok === false && !rExpNet2.needReauth
      && sync.loadSessionTicket() === '',
    JSON.stringify({ r1: rExpNet1, r2: rExpNet2, ticket: sync.loadSessionTicket() }))

  // 4e3. Bug #3 并发场景 E：两条均网络异常 → 绝不误清票据
  sync.saveSessionTicket('T4')
  resolvers.length = 0
  const pNet1 = sync.queryEmptyRoomsViaCloud({ weeks: [1], days: [1], sections: [1] })
  const pNet2 = sync.fetchRoomMetaViaCloud()
  resolvers[0].resolve({ result: { code: -1, msg: '网络超时' } })
  resolvers[1].resolve({ result: { code: -1, msg: '网络超时' } })
  await Promise.all([pNet1, pNet2])
  kit.ok('F5.7 并发均遇网络异常时完整保留本地登录凭据',
    sync.loadSessionTicket() === 'T4',
    'ticket=' + sync.loadSessionTicket())

  // 4e4. Bug #3 并发场景 F：等待续期期间换号/新登录 → 旧等待请求立即 stale，禁止用新账号票据重试
  resolvers.length = 0
  const pWaitOld = sync.queryEmptyRoomsViaCloud({ weeks: [1], days: [1], sections: [1] })
  const pSibOld = sync.fetchRoomMetaViaCloud()
  resolvers[0].resolve({ result: { code: 1002, msg: 'expired' } })
  await new Promise(function (r) { setTimeout(r, 10) })
  sync.saveSessionTicket('NEW_ACC_TICKET', false)
  const rWaitOld = await pWaitOld
  resolvers[1].resolve({ result: { code: 0, data: { meta: realMeta, sessionTicket: 'OLD_LATE_T' } } })
  const rSibOld = await pSibOld
  kit.ok('F5.8 等待续期期间换号时，旧请求立即按 stale 终止且不拿新账号票据重试',
    rWaitOld.stale === true && rSibOld.stale === true
      && resolvers.length === 2 && sync.loadSessionTicket() === 'NEW_ACC_TICKET',
    JSON.stringify({ wait: rWaitOld.stale, sib: rSibOld.stale, calls: resolvers.length, ticket: sync.loadSessionTicket() }))

  // 4f. Bug #7：凭据写入本地失败检查（主动重登清旧过期票据，普通后台续期保留原可用票据）
  sync.saveSessionTicket('OLD_EXPIRED_TICKET', false)
  const origSet = wxMock.setStorageSync
  wxMock.setStorageSync = function (k, v) {
    if (k === sync.SESSION_TICKET_KEY) throw new Error('storage quota exceeded')
    origSet(k, v)
  }
  const bgRenewSaved = sync.saveSessionTicket('NEW_RENEW_TICKET', true, false)
  const ticketAfterBgFail = sync.loadSessionTicket()
  const failSave = sync.saveCloudResult({
    code: 0,
    data: {
      schedule: { courses: [{ name: '高等数学' }] },
      grades: { courses: [] },
      gxk: { courses: [] },
      exams: { exams: [] },
      degraded: { grades: false, exams: false },
      sessionTicket: 'NEW_TICKET',
    },
  }, 'current', false, true)
  const ticketAfterManualFail = sync.loadSessionTicket()
  wxMock.setStorageSync = origSet
  kit.ok('F6.1 后台续期写盘失败保留旧票据；主动重登写盘失败返回 ticketSaved=false 并清理旧失效票据',
    bgRenewSaved === false && ticketAfterBgFail === 'OLD_EXPIRED_TICKET'
      && failSave.ok === true && failSave.ticketSaved === false && /存储/.test(failSave.ticketMsg)
      && ticketAfterManualFail === '',
    JSON.stringify({ bg: ticketAfterBgFail, manual: ticketAfterManualFail, ticketSaved: failSave.ticketSaved }))

  // 4g. 登录态状态与清缓存同步清理空教室偏好
  sync.saveClassroomPref({ campusValue: '1', buildingValue: '18', buildingLabel: '广学楼' })
  const resetBeforeClear = sync.getAccountResetVersion()
  sync.clearLocalData()
  kit.ok('F6.1b clearLocalData 一并清除空教室楼栋记忆并递增 accountResetVersion',
    sync.loadClassroomPref() === null && sync.getAccountResetVersion() === resetBeforeClear + 1,
    JSON.stringify({ pref: sync.loadClassroomPref(), ver: sync.getAccountResetVersion() }))
  const stNone = sync.getSessionTicketStatus()
  sync.saveSessionTicket('LIVE_T', false)
  const stValid = sync.getSessionTicketStatus(Date.now() + 2 * DAY_MS)
  const stExp = sync.getSessionTicketStatus(Date.now() + 8 * DAY_MS)
  kit.ok('F6.2 getSessionTicketStatus 准确区分未登录、有效剩余天数与可能已过期',
    stNone.state === 'none' && !stNone.loggedIn
      && stValid.state === 'valid' && stValid.loggedIn && stValid.daysLeft === 5
      && stExp.state === 'expired' && !stExp.loggedIn,
    JSON.stringify({ stNone: stNone.text, stValid: stValid.text, stExp: stExp.text }))

  // ── 5. Bug #4 & 壁纸一键恢复默认排版 ──
  const savedAppearances = []
  const wpWx = makeWxStore()
  const wpLoaded = loadPageWithMocks('miniprogram/pages/wallpaper/wallpaper.js', {
    '../../utils/local_store.js': { effectiveCourses: function (c) { return { courses: c } } },
    '../../utils/sync.js': sync,
    '../../utils/build.js': build,
    '../../utils/schedule_util.js': scheduleUtil,
    '../../utils/theme.js': {
      DEFAULT_APPEARANCE: { wallpaperTop: 24, wallpaperBottom: 12, wallpaperSide: 3, wallpaperFont: 100 },
      getThemeById: function () { return { id: 'ocean-blue', pageBg: '#F5F7FB', palette: ['#3B7DDD', '#1F9D7A'] } },
      getAppearance: function () { return { wallpaperTop: 24, wallpaperBottom: 12, wallpaperSide: 3, wallpaperFont: 100, bgType: 'none' } },
      saveAppearance: function (patch) { savedAppearances.push(patch) },
      applyPageTheme: function () { return { id: 'ocean-blue', pageBg: '#F5F7FB', palette: ['#3B7DDD', '#1F9D7A'] } },
    },
    '../../utils/share.js': {},
    '../../utils/ad.js': { createRewardedController: function () { return { init: function () {}, destroy: function () {} } } },
  }, wpWx)
  const wp = wpLoaded.page
  wp.setData = function (p) { Object.assign(this.data, p) }
  wp.queuePreview = function () {}
  wp.updateBgStyle = function () {}
  wp._courses = [
    { name: '本周高数', day: 1, sectionStart: 1, sectionEnd: 2, weeks: [2], location: '广学楼101' },
    { name: '非本周完全重叠课', day: 1, sectionStart: 1, sectionEnd: 2, weeks: [3], location: '广学楼102' },
    { name: '非本周部分重叠课', day: 1, sectionStart: 1, sectionEnd: 4, weeks: [3], location: '广学楼103' },
  ]
  wp._startDate = '2026-08-31'
  wp._totalWeeks = 19
  wp.data.activeWeek = 2
  wp.data.showNonCurrentWeek = true
  wp.buildPreviewGrid()
  const monCards = wp.data.dayColumns[0]
  kit.ok('F7.1 壁纸过滤被本周课完全覆盖的灰卡，且部分重叠灰卡排在本周课之前（下层）',
    monCards.length === 2
      && monCards[0].name === '非本周部分重叠课' && monCards[0].active === false
      && monCards[1].name === '本周高数' && monCards[1].active === true,
    JSON.stringify(monCards.map(function (c) { return c.name + ':' + c.active })))

  // 同名同教室同节次单双周拆条：非本周排在前面也不得顶掉本周课，且保留本周教师等信息
  wp._courses = [
    { name: '高等数学', day: 1, sectionStart: 1, sectionEnd: 2, weeks: [1, 3], location: '广学楼101', teacher: '旧周教师' },
    { name: '高等数学', day: 1, sectionStart: 1, sectionEnd: 2, weeks: [2, 4], location: '广学楼101', teacher: '本周教师' },
  ]
  wp.buildPreviewGrid()
  const dupCards = wp.data.dayColumns[0]
  kit.ok('F7.1b 壁纸同名同槽单双周拆条时本周课优先覆盖非本周灰卡并保留本周信息',
    dupCards.length === 1 && dupCards[0].active === true && dupCards[0].teacher === '本周教师',
    JSON.stringify(dupCards))

  wp.data.topOffset = 35
  wp.data.bottomOffset = 20
  wp.data.sideOffset = 10
  wp.data.fontScale = 125
  wp.data.cardOpacity = 70
  wp.data.glassMode = 'full'
  wp.data.bgMode = 'dark'
  wp.data.showTeacher = true
  wp.onResetLayout()
  kit.ok('F7.2 壁纸一键恢复默认排版并持久化默认留白与字号',
    wp.data.topOffset === 24 && wp.data.bottomOffset === 12 && wp.data.sideOffset === 3
      && wp.data.fontScale === 100 && wp.data.cardOpacity === 92 && wp.data.glassMode === 'header'
      && wp.data.bgMode === 'theme' && wp.data.showNonCurrentWeek === false && wp.data.showTeacher === false
      && savedAppearances.length === 1 && savedAppearances[0].wallpaperTop === 24,
    JSON.stringify({ top: wp.data.topOffset, font: wp.data.fontScale, saved: savedAppearances[0] }))

  // ── 6. Bug #5/#6 + 记住校区楼栋 + 快捷查询（空教室页） ──
  const roomWx = makeWxStore()
  let roomCallCount = 0
  let roomMockHandler = null
  const mockSyncForRoom = {
    _ver: 1,
    _resetVer: 1,
    _ticket: 'TK_INIT',
    _pref: null,
    _metaHandler: null,
    getDataVersion: function () { return this._ver },
    getAccountResetVersion: function () { return this._resetVer },
    hasUsefulRoomMeta: sync.hasUsefulRoomMeta,
    loadLocalData: function () { return null },
    loadTermConfig: function () { return { semesterStartDate: '2026-08-31', semesterTotalWeeks: 20 } },
    displaySchedule: function (s) { return s },
    loadRoomMeta: function () { return null },
    isRoomMetaStale: function () { return false },
    loadSessionTicket: function () { return this._ticket },
    getSessionTicketStatus: function () { return { loggedIn: !!this._ticket, savedAt: Date.now() } },
    loadClassroomPref: function () { return this._pref },
    saveClassroomPref: function (p) { this._pref = p; return true },
    fetchRoomMetaViaCloud: function () {
      if (this._metaHandler) return this._metaHandler()
      return Promise.resolve({ ok: true, data: { meta: realMeta } })
    },
    queryEmptyRoomsViaCloud: function (params) {
      roomCallCount++
      return roomMockHandler(params)
    },
  }
  const crLoaded = loadPageWithMocks('miniprogram/pages/classroom/classroom.js', {
    '../../utils/sync.js': mockSyncForRoom,
    '../../utils/build.js': build,
    '../../utils/theme.js': { applyPageTheme: function () {} },
    '../../utils/share.js': {},
  }, roomWx)
  const cr = crLoaded.page
  const resolveQuickSections = crLoaded.context.resolveQuickSections
  cr.setData = function (patch) {
    Object.keys(patch).forEach(function (k) {
      const m = /^rooms\[(\d+)\]$/.exec(k)
      if (m) cr.data.rooms[parseInt(m[1], 10)] = patch[k]
      else cr.data[k] = patch[k]
    })
  }
  cr.onLoad()
  await new Promise(function (r) { setTimeout(r, 10) })

  // 记住校区与教学楼（含真实编码与兜底名称双向匹配）
  cr.onBuildingChange({ detail: { value: 1 } })
  kit.ok('F8.1 切换楼栋时记住上次选择的校区、楼栋编码与名称',
    mockSyncForRoom._pref && mockSyncForRoom._pref.buildingValue === '18' && mockSyncForRoom._pref.buildingLabel === '广学楼',
    JSON.stringify(mockSyncForRoom._pref))

  // 无楼栋缓存、后台加载尚未返回时，按 buildingLabel 在兜底列表里先选中「广学楼」；后台选类别后元数据到达不重置类别
  let resolveSlowMeta = null
  const richMeta = {
    campuses: [{ value: '1', label: '湖光校区' }],
    buildings: [{ value: '', label: '全部' }, { value: '18', label: '广学楼' }],
    categories: [
      { value: '', label: '全部' },
      { value: '01', label: '多媒体教室' },
      { value: '02', label: '普通教室' },
      { value: '03', label: '智慧教室' },
    ],
  }
  mockSyncForRoom._metaHandler = function () {
    return new Promise(function (resolve) { resolveSlowMeta = resolve })
  }
  cr.data.buildings = crLoaded.context.FALLBACK_META.buildings
  cr.data.categories = crLoaded.context.FALLBACK_META.categories
  cr.data.buildingIndex = 0
  cr.data.categoryIndex = 0
  cr.data.hasLoadedMeta = false
  cr.onLoad()
  const fallbackBuildingLabel = cr.data.buildings[cr.data.buildingIndex] && cr.data.buildings[cr.data.buildingIndex].label
  const fallbackPlainIdx = cr.data.categories.findIndex(function (c) { return c.label === '普通教室' })
  cr.onCategoryChange({ detail: { value: fallbackPlainIdx } })
  // 无效空元数据不应覆盖有效列表或置 hasLoadedMeta=true
  cr._applyMeta(internal.parseRoomMetaHtml(''), true)
  const stillNotLoaded = cr.data.hasLoadedMeta === false
  resolveSlowMeta({ ok: true, data: { meta: richMeta } })
  await new Promise(function (r) { setTimeout(r, 10) })
  mockSyncForRoom._metaHandler = null
  kit.ok('F8.2 无缓存按名称双向恢复楼栋、无效元数据不锁死 hasLoadedMeta，且后台加载不重置已选类别',
    fallbackBuildingLabel === '广学楼'
      && stillNotLoaded
      && cr.data.buildings[cr.data.buildingIndex] && cr.data.buildings[cr.data.buildingIndex].value === '18'
      && cr.data.categories[cr.data.categoryIndex] && cr.data.categories[cr.data.categoryIndex].value === '02',
    JSON.stringify({
      fb: fallbackBuildingLabel,
      b: cr.data.buildings[cr.data.buildingIndex],
      c: cr.data.categories[cr.data.categoryIndex],
    }))

  // Bug #5：自定义周次/星期/节次 → 查询遇过期 → 重登返回 onShow 保留条件并自动继续查询
  cr.setData({
    weekOptions: crLoaded.context.buildWeekOptions(20, [5]),
    dayOptions: crLoaded.context.buildDayOptions([3]),
    sectionOptions: crLoaded.context.buildSectionOptions([7, 8]),
  })
  roomMockHandler = function () { return Promise.resolve({ ok: false, needReauth: true, msg: 'expired' }) }
  cr.onQueryTap()
  await new Promise(function (r) { setTimeout(r, 10) })
  kit.ok('F8.3 查询遇 1002 进入重登引导并标记待续查', cr.data.needReauth === true && cr._pendingQuery === true, '')

  let resumedParams = null
  mockSyncForRoom._ver += 1
  mockSyncForRoom._ticket = 'TK_AFTER_LOGIN'
  roomMockHandler = function (p) {
    resumedParams = p
    return Promise.resolve({ ok: true, data: { rooms: [{ id: 'r1', name: '广学楼201' }], totalCount: 1, totalPage: 1, currentPage: 1 } })
  }
  cr.onShow()
  await new Promise(function (r) { setTimeout(r, 10) })
  kit.ok('F8.4 重新登录返回后保留所选周次/星期/节次并自动继续查询',
    cr.data.needReauth === false
      && cr.data.queried === true
      && cr.data.rooms.length === 1
      && resumedParams
      && JSON.stringify(resumedParams.weeks) === '[5]'
      && JSON.stringify(resumedParams.days) === '[3]'
      && JSON.stringify(resumedParams.sections) === '[7,8]',
    JSON.stringify(resumedParams && { w: resumedParams.weeks, d: resumedParams.days, s: resumedParams.sections }))

  // Bug #6：客户端类别筛选第 1 页为空，第 2 页有结果 → 自动续翻第 2 页并返回结果
  cr.setData({
    categories: [{ value: '', label: '全部' }, { value: 'catkw:智慧教室', label: '智慧教室' }],
    categoryIndex: 1,
    hasLoadedMeta: true,
  })
  const fetchedPages = []
  roomMockHandler = function (p) {
    fetchedPages.push(p.page)
    if (p.page === 1) {
      return Promise.resolve({
        ok: true,
        data: { rooms: [{ id: 'a', name: '普通101', category: '多媒体教室' }], totalCount: 3, totalPage: 2, currentPage: 1 },
      })
    }
    return Promise.resolve({
      ok: true,
      data: { rooms: [{ id: 'b', name: '广学楼智慧301', category: '智慧教室' }], totalCount: 3, totalPage: 2, currentPage: 2 },
    })
  }
  cr.onQueryTap()
  await new Promise(function (r) { setTimeout(r, 20) })
  kit.ok('F8.5 客户端筛选第 1 页为空时自动续查后续分页并展示匹配教室',
    JSON.stringify(fetchedPages) === '[1,2]'
      && cr.data.rooms.length === 1
      && cr.data.rooms[0].name === '广学楼智慧301'
      && cr.data.hasMore === false,
    JSON.stringify({ pages: fetchedPages, rooms: cr.data.rooms }))

  // 快捷查询节次推导
  kit.ok('F8.6 快捷查询「现在有空」「接下来两节有空」按真实节次时间推导准确',
    JSON.stringify(resolveQuickSections('now', build.SECTION_TIMES, 8 * 60 + 20)) === '[1]'
      && JSON.stringify(resolveQuickSections('now', build.SECTION_TIMES, 9 * 60 + 50)) === '[3]'
      && JSON.stringify(resolveQuickSections('now', build.SECTION_TIMES, 22 * 60)) === '[]'
      && JSON.stringify(resolveQuickSections('nextTwo', build.SECTION_TIMES, 8 * 60 + 20)) === '[2,3]'
      && JSON.stringify(resolveQuickSections('nextTwo', build.SECTION_TIMES, 9 * 60 + 50)) === '[3,4]'
      && JSON.stringify(resolveQuickSections('nextTwo', build.SECTION_TIMES, 20 * 60)) === '[10]'
      && JSON.stringify(resolveQuickSections('nextTwo', build.SECTION_TIMES, 20 * 60 + 30)) === '[]',
    '')

  // 跨周/跨天：周日打开页面、周一点击「本周」「今天」「现在有空」均自动刷新为新周次与新星期
  const RealDate = crLoaded.context.Date
  let fakeNowMs = new RealDate(2026, 8, 6, 10, 0, 0).getTime() // 2026-09-06 周日，第 1 周（startDate=2026-08-31）
  function FakeDate() {
    if (arguments.length === 0) return new RealDate(fakeNowMs)
    if (arguments.length === 1) return new RealDate(arguments[0])
    return new RealDate(arguments[0], arguments[1], arguments[2], arguments[3] || 0, arguments[4] || 0, arguments[5] || 0)
  }
  FakeDate.now = function () { return fakeNowMs }
  FakeDate.parse = RealDate.parse
  FakeDate.UTC = RealDate.UTC
  FakeDate.prototype = RealDate.prototype
  crLoaded.context.Date = FakeDate
  cr._syncTermInfo(true)
  const sunWeek = cr.data.currentWeek
  const sunDay = cr.data.todayDay
  fakeNowMs = new RealDate(2026, 8, 7, 10, 0, 0).getTime() // 2026-09-07 周一，第 2 周
  cr.onQuickThisWeek()
  cr.onQuickToday()
  const monWeeks = crLoaded.context.selectedNums(cr.data.weekOptions)
  const monDays = crLoaded.context.selectedNums(cr.data.dayOptions)
  crLoaded.context.Date = RealDate
  kit.ok('F8.7 跨周跨天后点击「本周」「今天」自动刷新为新周次与新星期',
    sunWeek === 1 && sunDay === 7 && JSON.stringify(monWeeks) === '[2]' && JSON.stringify(monDays) === '[1]',
    JSON.stringify({ sunWeek: sunWeek, sunDay: sunDay, monWeeks: monWeeks, monDays: monDays }))

  // 换号/清缓存后：清空楼栋选择与待续查状态，不再携带旧账号楼栋自动查询
  cr.onBuildingChange({ detail: { value: 1 } })
  cr._pendingQuery = true
  const callsBeforeSwitch = roomCallCount
  mockSyncForRoom._pref = null
  mockSyncForRoom._ver += 1
  mockSyncForRoom._resetVer += 1
  mockSyncForRoom._ticket = 'TK_USER_B'
  cr.onShow()
  await new Promise(function (r) { setTimeout(r, 10) })
  kit.ok('F8.8 换号/清缓存返回空教室页时重置旧楼栋选择与待续查状态，不自动发旧账号查询',
    cr.data.buildingIndex === 0 && cr._pendingQuery === false && roomCallCount === callsBeforeSwitch,
    JSON.stringify({ bIdx: cr.data.buildingIndex, pending: cr._pendingQuery, calls: roomCallCount - callsBeforeSwitch }))

  // ── 7. 今日课表：下一节课开课前显示剩余时间 ──
  const tlNext = scheduleUtil.buildDayTimeline({
    dateStr: '2026-09-07',
    todayStr: '2026-09-07',
    nowMinutes: 9 * 60 + 50,
    mySchedule: {
      startDate: '2026-08-31',
      totalWeeks: 19,
      courses: [
        { name: '早八课', day: 1, sectionStart: 1, sectionEnd: 2, weeks: [2], location: '兴教101' },
        { name: '第三节高数', day: 1, sectionStart: 3, sectionEnd: 4, weeks: [2], location: '兴教201' },
        { name: '下午英语', day: 1, sectionStart: 5, sectionEnd: 6, weeks: [2], location: '兴教301' },
      ],
    },
    exams: [],
    tempEvents: [],
    compareMode: true,
    partnerSchedule: {
      nickname: '好友',
      semester: { startDate: '2026-08-31', totalWeeks: 19 },
      courses: [
        { name: '好友10点课', day: 1, sectionStart: 3, sectionEnd: 4, weeks: [2], location: '广学楼101' },
      ],
    },
  })
  const nextCourse = tlNext.nodes.find(function (n) { return n.title === '第三节高数' })
  const laterCourse = tlNext.nodes.find(function (n) { return n.title === '下午英语' })
  const partnerCourse = tlNext.nodes.find(function (n) { return n.title === '好友10点课' })
  kit.ok('F9 今日课表仅对本人下一节课标注距开课剩余时间',
    !!nextCourse && nextCourse.isNextUpcoming === true && nextCourse.untilStartMin === 25 && nextCourse.untilStartLabel === '距上课还有 25分钟'
      && !!laterCourse && laterCourse.isNextUpcoming === false
      && !!partnerCourse && partnerCourse.isNextUpcoming === false,
    JSON.stringify(nextCourse && { isNext: nextCourse.isNextUpcoming, min: nextCourse.untilStartMin, label: nextCourse.untilStartLabel }))

  global.wx = prevWx
  kit.finish('v1.4.0 提审前修复与登录态/体验优化')
}

run().catch(function (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})
