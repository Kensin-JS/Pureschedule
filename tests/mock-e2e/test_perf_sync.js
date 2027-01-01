'use strict'
/**
 * 测试：v1.0.6 性能优化与 UX 改造
 *   - 云函数 scope:'current' vs 'full'（按需抓取选课/考试/本学期明细，保留全量成绩与公选课）
 *   - syncWithTicket（current / full / gradeDetail / 1002 过期处理与零 PII）
 *   - 前端 sync.js：mergeLocalData / patchCourseDetails / historySyncedAt / syncViaTicket / runSyncFlow
 *   - 文案、版本号、ES5 与 WXSS 规范校验
 */
const fs = require('fs')
const path = require('path')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')
const createWxStub = require('./lib/wxstub.js').createWxStub

const axiosStub = require('axios')
const cf = require(path.join(paths.CF_DIR, 'index.js'))
const internal = cf._internal

const FAKE_USER = '202600000000'
const FAKE_PWD = 'MockPass!2026'
const FORBIDDEN_KEYS = ['sjhm', 'zjhm', 'xh', 'xm', 'xh_id']
const FORBIDDEN_VALUES = ['13800000000', '202600000000', '测试同学', '000000000000000000']

async function run() {
  kit.out('=== 测试：v1.0.6 按需同步、票据续抓与本地合并 ===')

  // ── 1. scope: 'current' vs 'full' ──
  const idx0 = axiosStub.__reqLog.length
  const curRes = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD, scope: 'current' })
  const curLogs = axiosStub.__reqLog.slice(idx0)
  const curElectiveLog = curLogs.find(function (l) { return l.url.indexOf('/xkcx/xkmdcx_cxXkmdcxIndex.html') >= 0 })
  const curGradesLog = curLogs.find(function (l) { return l.url.indexOf('/cjcx/cjcx_cxXsgrcj.html') >= 0 })
  const curExamsLog = curLogs.find(function (l) { return l.url.indexOf('/kwgl/kscx_cxXsksxxIndex.html') >= 0 })
  const curDetailLogs = curLogs.filter(function (l) { return l.url.indexOf('/cjcx/cjcx_cxCjxqGjh.html') >= 0 })

  kit.ok('P1.1 sync(current) 成功且返回标准 6 键',
    curRes.code === 0 && Object.keys(curRes.data || {}).sort().join(',') === 'degraded,exams,grades,gxk,schedule,sessionTicket',
    'keys=' + JSON.stringify(Object.keys(curRes.data || {})))
  kit.ok('P1.2 sync(current) 选课与考试请求带当前学期 xnm=2026&xqm=3',
    !!(curElectiveLog && String(curElectiveLog.body).indexOf('xnm=2026&xqm=3') >= 0
      && curExamsLog && String(curExamsLog.body).indexOf('xnm=2026&xqm=3') >= 0),
    'elective=' + (curElectiveLog && curElectiveLog.body) + ' exams=' + (curExamsLog && curExamsLog.body))
  kit.ok('P1.3 sync(current) 成绩请求仍拉全量（保障总GPA与公选课完整）',
    !!(curGradesLog && String(curGradesLog.body).indexOf('xnm=&xqm=') >= 0
      && curRes.data.grades.courses.length === 3 && curRes.data.gxk.courses.length === 1),
    'grades=' + (curRes.data.grades && curRes.data.grades.courses.length) + ' gxk=' + (curRes.data.gxk && curRes.data.gxk.courses.length))
  kit.ok('P1.4 sync(current) 仅抓当前学期成绩明细 (MOCK_JXB_002)',
    curDetailLogs.length === 1 && String(curDetailLogs[0].body).indexOf('MOCK_JXB_002') >= 0,
    'detailCount=' + curDetailLogs.length)
  kit.ok('P1.5 sync(current) schedule.terms 仅含当前学期 1 个 term',
    curRes.data.schedule.terms.length === 1 && curRes.data.schedule.terms[0].key === '2026-2027-1',
    'terms=' + JSON.stringify(curRes.data.schedule.terms.map(function (t) { return t.key })))

  const idx1 = axiosStub.__reqLog.length
  const fullRes = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  const fullDetailLogs = axiosStub.__reqLog.slice(idx1).filter(function (l) { return l.url.indexOf('/cjcx/cjcx_cxCjxqGjh.html') >= 0 })
  kit.ok('P1.6 sync(省略scope) 默认 full，拉取全部学期课表与全部成绩明细',
    fullRes.code === 0 && fullRes.data.schedule.terms.length >= 2 && fullDetailLogs.length === 2,
    'terms=' + fullRes.data.schedule.terms.length + ' details=' + fullDetailLogs.length)

  // ── 2. syncWithTicket ──
  const ticket = curRes.data.sessionTicket
  const badTkRes = await cf.main({ action: 'syncWithTicket', sessionTicket: 'invalid-ticket', scope: 'current' })
  kit.ok('P2.1 syncWithTicket 无效票据返回 code=1002', badTkRes.code === 1002, 'code=' + badTkRes.code)

  const expiredTicket = ((payload) => require('../../cloudfunctions/getSchedule/security').run('mock-test-user', () => internal.encryptMfaTicket(payload)))({
    kind: 'jwSession',
    cookieEntries: [{ name: 'WFWSESSID', value: 'MOCK', path: '/' }],
    issuedAt: Date.now() - internal.SESSION_TICKET_TTL - 10000,
  })
  const expTkRes = await cf.main({ action: 'syncWithTicket', sessionTicket: expiredTicket, scope: 'current' })
  kit.ok('P2.2 syncWithTicket 过期票据返回 code=1002', expTkRes.code === 1002, 'code=' + expTkRes.code)

  const tkCur = await cf.main({ action: 'syncWithTicket', sessionTicket: ticket, scope: 'current' })
  kit.ok('P2.3 syncWithTicket(current) 成功且返回标准 6 键',
    tkCur.code === 0 && Object.keys(tkCur.data || {}).sort().join(',') === 'degraded,exams,grades,gxk,schedule,sessionTicket',
    'code=' + tkCur.code)

  const tkFull = await cf.main({ action: 'syncWithTicket', sessionTicket: ticket, scope: 'full' })
  kit.ok('P2.4 syncWithTicket(full) 成功且包含历年学期',
    tkFull.code === 0 && tkFull.data.schedule.terms.length >= 2,
    'terms=' + (tkFull.data && tkFull.data.schedule ? tkFull.data.schedule.terms.length : 0))

  const tkDetail = await cf.main({
    action: 'syncWithTicket',
    sessionTicket: ticket,
    scope: 'gradeDetail',
    yearText: '2025-2026',
    term: '2',
  })
  const detailKeys = kit.collectKeys(tkDetail.data)
  const leakedDetail = FORBIDDEN_KEYS.filter(function (k) { return detailKeys[k] })
  const detailStr = JSON.stringify(tkDetail.data || {})
  const leakedVals = FORBIDDEN_VALUES.filter(function (v) { return detailStr.indexOf(v) >= 0 })
  kit.ok('P2.5 syncWithTicket(gradeDetail) 成功返回明细且零 PII 泄漏',
    tkDetail.code === 0 && Array.isArray(tkDetail.data.courses) && tkDetail.data.courses.length === 2
      && Array.isArray(tkDetail.data.courses[0].details) && tkDetail.data.courses[0].details.length === 3
      && leakedDetail.length === 0 && leakedVals.length === 0 && !!tkDetail.data.sessionTicket,
    'courses=' + (tkDetail.data && tkDetail.data.courses ? tkDetail.data.courses.length : 0) + ' leaked=' + JSON.stringify(leakedDetail))

  // ── 3. 前端 sync.js：mergeLocalData / syncViaTicket / runSyncFlow / historySyncedAt ──
  let cloudHandler = function (o) {
    return cf.main(o.data).then(function (r) { return { result: r } })
  }
  let modalCalls = 0
  const wxStub = createWxStub({
    callFunction: function (o) { return cloudHandler(o) },
  })
  wxStub.showActionSheet = function (o) { o.success({ tapIndex: 0 }) }
  wxStub.showLoading = function () {}
  wxStub.hideLoading = function () {}
  wxStub.showModal = function (o) {
    modalCalls++
    if (o && typeof o.success === 'function') o.success({ confirm: false, cancel: true })
  }
  const prevWx = global.wx
  global.wx = wxStub

  delete require.cache[require.resolve(paths.SYNC_FILE)]
  const sync = require(paths.SYNC_FILE)

  // 先做一次 full 同步，落盘多学期数据与 historySyncedAt
  const fullSync = await sync.syncViaCloud(FAKE_USER, FAKE_PWD, 'full')
  kit.ok('P3.1 syncViaCloud("full") 写入 historySyncedAt 与 syncScope="full"',
    fullSync.ok && !!sync.getHistorySyncedAt() && sync.hasRecentHistorySync(30)
      && fullSync.data.config.syncScope === 'full',
    'config=' + JSON.stringify(fullSync.data && fullSync.data.config))

  // 制造历史考试与历史学期课表、历史成绩明细
  const seeded = sync.loadLocalData()
  seeded.exams.exams.push({
    courseName: '高等数学A(旧)',
    courseCode: 'OLD101',
    examName: '期末考试',
    yearText: '2025-2026',
    term: '2',
    date: '2026-06-20',
    time: '09:00-11:00',
    location: '理学楼A201',
    teacher: '旧老师',
    campus: '湖光校区',
  })
  wxStub.setStorageSync('localData', seeded)
  sync.invalidateLocalData()

  // 再做一次 current 同步（只抓本学期，但应保留历史 terms / 历史 exams / 旧课程 details / historySyncedAt）
  const curSync = await sync.syncViaCloud(FAKE_USER, FAKE_PWD, 'current')
  const afterCur = sync.loadLocalData()
  const oldGradeAfter = afterCur.grades.courses.find(function (c) { return c.yearText === '2025-2026' && c.courseCode === 'CS101' })
  kit.ok('P3.2 current 同步保留历史课表 terms、历史考试、旧成绩 details 与 historySyncedAt',
    curSync.ok
      && afterCur.schedule.terms.length >= 2
      && afterCur.exams.exams.some(function (e) { return e.yearText === '2025-2026' })
      && !!(oldGradeAfter && Array.isArray(oldGradeAfter.details) && oldGradeAfter.details.length === 3)
      && !!afterCur.config.historySyncedAt
      && afterCur.config.syncScope === 'current',
    'terms=' + afterCur.schedule.terms.length + ' exams=' + afterCur.exams.exams.length)

  // 验证 saveLocalData 顶层键集合未被破坏
  kit.ok('P3.3 合并后 localData 顶层键保持为 7 个契约键',
    Object.keys(afterCur).sort().join(',') === 'config,degraded,exams,grades,gxk,schedule,syncedAt',
    'keys=' + Object.keys(afterCur).sort().join(','))

  // 测试 syncViaTicket 静默刷新 & runSyncFlow 命中票据不弹登录 modal
  modalCalls = 0
  let reloaded = false
  await sync.runSyncFlow({}, '课表', function () { reloaded = true })
  kit.ok('P3.4 有有效 sessionTicket 时 runSyncFlow 静默同步成功且不弹登录框',
    reloaded === true && modalCalls === 0,
    'reloaded=' + reloaded + ' modalCalls=' + modalCalls)

  // 测试 1002 清票据并回落 modal
  sync.saveSessionTicket(expiredTicket)
  modalCalls = 0
  await sync.runSyncFlow({}, '课表', function () {}).catch(function () {})
  kit.ok('P3.5 票据过期(1002)时清除本地票据并回落登录弹窗',
    sync.loadSessionTicket() === '' && modalCalls === 1,
    'ticket=' + JSON.stringify(sync.loadSessionTicket()) + ' modalCalls=' + modalCalls)

  // 测试 fetchTermGradeDetailsViaTicket(1002) 与成功路径
  const gdExpired = await sync.fetchTermGradeDetailsViaTicket('2025-2026', '2')
  kit.ok('P3.6 fetchTermGradeDetailsViaTicket 无票据返回 needLogin:true, code:1002',
    gdExpired.ok === false && gdExpired.needLogin === true && gdExpired.code === 1002,
    JSON.stringify(gdExpired))

  sync.saveSessionTicket(ticket)
  // 清掉 2025-2026 details 后按需补回
  const localForPatch = sync.loadLocalData()
  localForPatch.grades.courses.forEach(function (c) { if (c.yearText === '2025-2026') delete c.details })
  wxStub.setStorageSync('localData', localForPatch)
  sync.invalidateLocalData()
  const gdOk = await sync.fetchTermGradeDetailsViaTicket('2025-2026', '2')
  const patchedLocal = sync.loadLocalData()
  const patchedCourse = patchedLocal.grades.courses.find(function (c) { return c.yearText === '2025-2026' && c.courseCode === 'CS101' })
  kit.ok('P3.7 fetchTermGradeDetailsViaTicket 成功后回填本地课程 details',
    gdOk.ok === true && !!(patchedCourse && Array.isArray(patchedCourse.details) && patchedCourse.details.length === 3),
    JSON.stringify(gdOk && gdOk.ok))

  global.wx = prevWx

  // ── 4. 文案、版本与工程红线校验 ──
  const aboutWxml = fs.readFileSync(path.join(paths.PAGES_DIR, 'about', 'about.wxml'), 'utf8')
  const donateCopy = '利用课余时间打磨与维护，承诺不加开屏广告；教务密码不保存，学习通账号密码仅在主动开启「记住账号密码」时保存在本机并可清除。如果日常用着顺手，欢迎看一段激励视频免费支持或随心赞赏鼓励，都是满满心意~'
  kit.ok('P4.1 about.wxml 更新打赏文案完整匹配', aboutWxml.indexOf(donateCopy) >= 0, '')

  const clSrc = fs.readFileSync(path.join(paths.PROJECT_ROOT, 'miniprogram', 'utils', 'changelog.js'), 'utf8')
  kit.ok('P4.2 changelog.js 保留 v1.0.6 更新记录', clSrc.indexOf("'v1.0.6'") >= 0, '')

  const es5Files = [
    paths.SYNC_FILE,
    path.join(paths.PAGES_DIR, 'login', 'login.js'),
    path.join(paths.PAGES_DIR, 'cookieimport', 'cookieimport.js'),
    path.join(paths.PAGES_DIR, 'settings', 'settings.js'),
    path.join(paths.PROJECT_ROOT, 'miniprogram', 'utils', 'changelog.js'),
  ]
  const es5Violations = []
  es5Files.forEach(function (f) {
    const s = fs.readFileSync(f, 'utf8')
    if (/\b(const|let)\s+/.test(s) || /=>/.test(s) || /`/.test(s)) {
      es5Violations.push(path.basename(f))
    }
  })
  kit.ok('P4.3 本次修改的核心 ES5 文件无 const/let/=>/模板字符串', es5Violations.length === 0, JSON.stringify(es5Violations))

  const wxssFiles = ['grades', 'exams', 'settings', 'about'].map(function (p) {
    return path.join(paths.PAGES_DIR, p, p + '.wxss')
  })
  const gapViolations = []
  wxssFiles.forEach(function (f) {
    const s = fs.readFileSync(f, 'utf8')
    if (/(?:^|[^\w-])gap\s*:/m.test(s)) gapViolations.push(path.basename(f))
  })
  kit.ok('P4.4 WXSS 文件无 flex gap 属性', gapViolations.length === 0, JSON.stringify(gapViolations))

  // ── 5. exams.js buildExamRows 排序校验 ──
  const prevGetApp = global.getApp
  const prevPage = global.Page
  const hadGetApp = Object.prototype.hasOwnProperty.call(global, 'getApp')
  const hadPage = Object.prototype.hasOwnProperty.call(global, 'Page')
  if (!global.getApp) global.getApp = () => ({})
  if (!global.Page) global.Page = () => {}
  let examsPage
  try {
    const examsPath = path.join(paths.PAGES_DIR, 'exams', 'exams.js')
    delete require.cache[require.resolve(examsPath)]
    examsPage = require(examsPath)
  } finally {
    if (hadGetApp) global.getApp = prevGetApp
    else delete global.getApp
    if (hadPage) global.Page = prevPage
    else delete global.Page
  }

  const sampleExams = [
    { courseName: '大学英语(过去较早)', yearText: '2026-2027', term: '1', time: '2026-11-20(14:00-16:00)' },
    { courseName: '数据结构(未来较晚)', yearText: '2026-2027', term: '1', time: '2026-12-10(14:00-16:00)' },
    { courseName: '高等数学(今天下午)', yearText: '2026-2027', term: '1', time: '2026-12-04(14:30-16:30)' },
    { courseName: '线性代数(今天上午)', yearText: '2026-2027', term: '1', time: '2026-12-04(08:30-10:30)' },
    { courseName: '物理实验(昨天下午)', yearText: '2026-2027', term: '1', time: '2026-12-03(14:00-16:00)' },
    { courseName: '程序基础(昨天上午)', yearText: '2026-2027', term: '1', time: '2026-12-03(09:00-11:00)' },
    { courseName: '待定科目(无日期)', yearText: '2026-2027', term: '1', time: '' },
  ]
  const sortedRows = examsPage.buildExamRows(sampleExams, '2026-2027-1', '2026-12-04', 8 * 60)
  const names = sortedRows.map(function (r) { return r.courseName })
  const upcomingRows = sortedRows.filter(function (r) { return r.upcoming })
  const pastRows = sortedRows.filter(function (r) { return r.past })
  const firstPastIdx = sortedRows.findIndex(function (r) { return r.past })
  const allUpcomingBeforePast = firstPastIdx === upcomingRows.length + 1
    && sortedRows[firstPastIdx - 1].status === '日期待定'
    && sortedRows.slice(0, firstPastIdx - 1).every(function (r) { return r.upcoming && !r.past })
    && sortedRows.slice(firstPastIdx).every(function (r) { return !r.upcoming && r.past })

  kit.ok('P5.1 buildExamRows 所有未考(upcoming)科目排在已考(past)科目之前',
    sortedRows.length === 7 && upcomingRows.length === 3 && pastRows.length === 3 && allUpcomingBeforePast,
    'names=' + JSON.stringify(names))

  const upcomingExpected = ['线性代数(今天上午)', '高等数学(今天下午)', '数据结构(未来较晚)']
  kit.ok('P5.2 buildExamRows 未考科目按 date + clock 升序排列',
    JSON.stringify(upcomingRows.map(function (r) { return r.courseName })) === JSON.stringify(upcomingExpected),
    'upcoming=' + JSON.stringify(upcomingRows.map(function (r) { return r.courseName + '@' + r.date + ' ' + r.clock })))

  const pastExpected = ['物理实验(昨天下午)', '程序基础(昨天上午)', '大学英语(过去较早)']
  kit.ok('P5.3 buildExamRows 已考科目按 date + clock 倒序排列',
    JSON.stringify(pastRows.map(function (r) { return r.courseName })) === JSON.stringify(pastExpected),
    'past=' + JSON.stringify(pastRows.map(function (r) { return r.courseName + '@' + r.date + ' ' + r.clock })))

  const timedRows = (minutes) => examsPage.buildExamRows(sampleExams, '2026-2027-1', '2026-12-04', minutes)
  kit.ok('开考当分钟标为考试中', timedRows(510)[0].status === '考试中')
  kit.ok('结束当分钟归入已结束，下午仍待考', timedRows(630).filter(r => r.past).length === 4 &&
    timedRows(630)[0].courseName === '高等数学(今天下午)')
  const idxExpected = ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6']
  kit.ok('P5.4 buildExamRows 重建后的 r.idx 从 r0 连续递增',
    JSON.stringify(sortedRows.map(function (r) { return r.idx })) === JSON.stringify(idxExpected),
    'idx=' + JSON.stringify(sortedRows.map(function (r) { return r.idx })))

  // ── 6. 提速与会话静默续期回归测试 ──
  // 6.1 SESSION_TICKET_TTL = 7 天；2 天前的票据仍有效
  kit.ok('P6.1 SESSION_TICKET_TTL 为 7 天 (604800000ms)',
    internal.SESSION_TICKET_TTL === 7 * 24 * 60 * 60 * 1000,
    'ttl=' + internal.SESSION_TICKET_TTL)

  const twoDaysAgoTicket = ((payload) => require('../../cloudfunctions/getSchedule/security').run('mock-test-user', () => internal.encryptMfaTicket(payload)))({
    kind: 'jwSession',
    cookieEntries: [{ name: 'WFWSESSID', value: 'MOCKWFWSESSION456', path: '/' }],
    issuedAt: Date.now() - 2 * 24 * 60 * 60 * 1000,
  })
  const twoDayRes = await cf.main({
    action: 'syncWithTicket',
    sessionTicket: twoDaysAgoTicket,
    scope: 'current',
    skipGradeDetails: true,
  })
  kit.ok('P6.2 签发 2 天的票据仍可静默同步成功', twoDayRes.code === 0, 'code=' + twoDayRes.code + ' msg=' + twoDayRes.msg)

  // 6.2 skipGradeDetails: true 跳过成绩分项明细请求（sync / syncCookie / syncWithTicket）
  const skSyncIdx = axiosStub.__reqLog.length
  const skSyncRes = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD, scope: 'current', skipGradeDetails: true })
  const skSyncDetails = axiosStub.__reqLog.slice(skSyncIdx).filter(function (l) { return l.url.indexOf('/cjcx/cjcx_cxCjxqGjh.html') >= 0 })
  kit.ok('P6.3 sync(skipGradeDetails=true) 跳过成绩分项明细请求',
    skSyncRes.code === 0 && skSyncDetails.length === 0,
    'details=' + skSyncDetails.length)

  const skCookieIdx = axiosStub.__reqLog.length
  const skCookieRes = await cf.main({ action: 'syncCookie', cookie: 'WFWSESSID=MOCKWFWSESSION456; route=mockroute', scope: 'current', skipGradeDetails: true })
  const skCookieDetails = axiosStub.__reqLog.slice(skCookieIdx).filter(function (l) { return l.url.indexOf('/cjcx/cjcx_cxCjxqGjh.html') >= 0 })
  kit.ok('P6.4 syncCookie(skipGradeDetails=true) 跳过成绩分项明细请求',
    skCookieRes.code === 0 && skCookieDetails.length === 0,
    'details=' + skCookieDetails.length)

  const skTkIdx = axiosStub.__reqLog.length
  const skTkRes = await cf.main({ action: 'syncWithTicket', sessionTicket: ticket, scope: 'current', skipGradeDetails: true })
  const skTkDetails = axiosStub.__reqLog.slice(skTkIdx).filter(function (l) { return l.url.indexOf('/cjcx/cjcx_cxCjxqGjh.html') >= 0 })
  kit.ok('P6.5 syncWithTicket(current, skipGradeDetails=true) 跳过明细请求且返回标准 6 键',
    skTkRes.code === 0 && skTkDetails.length === 0
      && Object.keys(skTkRes.data || {}).sort().join(',') === 'degraded,exams,grades,gxk,schedule,sessionTicket',
    'details=' + skTkDetails.length)

  // 6.3 静默续期：遇到 901 / 302 先走 enterJwHome + dl_loginForward，必要时升级 CAS ?service=JW_HOME；落回登录页则立即 1002
  const origAxiosReq = axiosStub.request
  try {
    // 6.3a: roomMeta 首次 901，enterJwHome + dl_loginForward 后恢复 200
    let metaCalls = 0
    let jwHomeCalls = 0
    let dlCalls = 0
    axiosStub.request = function (cfg) {
      const u = String((cfg && cfg.url) || '')
      if (u.indexOf('/cdjy/cdjy_cxCdjyIndex.html') >= 0) {
        metaCalls++
        if (metaCalls === 1) {
          return Promise.resolve({ status: 901, headers: {}, data: '' })
        }
        return origAxiosReq(cfg)
      }
      if (/\/https:\/\/jw\.gdou\.edu\.cn\/?$/.test(u)) {
        jwHomeCalls++
        return Promise.resolve({ status: 200, headers: { 'set-cookie': ['urlss_jw=RENEWED; Path=/'] }, data: '<html><title>教务平台</title></html>' })
      }
      if (u.indexOf('/xtgl/dl_loginForward.html') >= 0) {
        dlCalls++
        return Promise.resolve({ status: 200, headers: { 'set-cookie': ['JSESSIONID=RENEWED_JSESS; Path=/'] }, data: '<html></html>' })
      }
      return origAxiosReq(cfg)
    }
    const rmRenew = await cf.main({ action: 'roomMeta', sessionTicket: ticket })
    kit.ok('P6.6 roomMeta 遇 901 经 JW_HOME + dl_loginForward 静默续期成功',
      rmRenew.code === 0 && metaCalls === 2 && jwHomeCalls === 1 && dlCalls === 1 && !!rmRenew.data.sessionTicket,
      'code=' + rmRenew.code + ' meta=' + metaCalls + ' jw=' + jwHomeCalls + ' dl=' + dlCalls)

    // 6.3b: syncWithTicket(current) 前 2 次 electives 均返回 901，升级 CAS ?service=JW_HOME 后第 3 次成功
    let elecCalls = 0
    let casSvcCalls = 0
    axiosStub.request = function (cfg) {
      const u = String((cfg && cfg.url) || '')
      if (u.indexOf('/xkcx/xkmdcx_cxXkmdcxIndex.html') >= 0) {
        elecCalls++
        if (elecCalls <= 2) {
          return Promise.resolve({ status: 901, headers: {}, data: '' })
        }
        return origAxiosReq(cfg)
      }
      if (/\/https:\/\/jw\.gdou\.edu\.cn\/?$/.test(u)) {
        return Promise.resolve({ status: 200, headers: {}, data: '<html><title>教务平台</title></html>' })
      }
      if (u.indexOf('/authserver/login?service=') >= 0) {
        casSvcCalls++
        return Promise.resolve({
          status: 302,
          headers: {
            location: 'https://wfw.gdou.edu.cn/https://jw.gdou.edu.cn/?ticket=ST-MOCK-1',
            'set-cookie': ['JSESSIONID=CAS_RENEWED; Path=/'],
          },
          data: '',
        })
      }
      if (u.indexOf('ticket=ST-MOCK-1') >= 0) {
        return Promise.resolve({ status: 200, headers: { 'set-cookie': ['urlss_jw=CAS_JW; Path=/'] }, data: '<html><title>教务平台</title></html>' })
      }
      if (u.indexOf('/xtgl/dl_loginForward.html') >= 0) {
        return Promise.resolve({ status: 200, headers: {}, data: '<html></html>' })
      }
      return origAxiosReq(cfg)
    }
    const tkRenew = await cf.main({ action: 'syncWithTicket', sessionTicket: ticket, scope: 'current', skipGradeDetails: true })
    kit.ok('P6.7 syncWithTicket 遇连续 901 升级 CAS ?service=JW_HOME 静默续期成功',
      tkRenew.code === 0 && casSvcCalls === 1 && elecCalls === 3,
      'code=' + tkRenew.code + ' cas=' + casSvcCalls + ' elec=' + elecCalls)

    // 6.3c: gradeDetail 遇 302 且 JW_HOME 直接落回 CAS 登录表单 → 立即止损返回 1002，不白打 CAS ?service=JW_HOME
    let casSvcCallsStop = 0
    axiosStub.request = function (cfg) {
      const u = String((cfg && cfg.url) || '')
      if (u.indexOf('/cjcx/cjcx_cxXsgrcj.html') >= 0) {
        return Promise.resolve({ status: 302, headers: { location: '/authserver/login' }, data: '' })
      }
      if (/\/https:\/\/jw\.gdou\.edu\.cn\/?$/.test(u)) {
        return Promise.resolve({ status: 200, headers: {}, data: '<input id="pwdEncryptSalt" value="S"><input name="password">' })
      }
      if (u.indexOf('/authserver/login?service=') >= 0) {
        casSvcCallsStop++
        return Promise.resolve({ status: 200, headers: {}, data: '<input id="pwdEncryptSalt" value="S"><input name="password">' })
      }
      return origAxiosReq(cfg)
    }
    const gdStop = await cf.main({
      action: 'syncWithTicket',
      sessionTicket: ticket,
      scope: 'gradeDetail',
      yearText: '2025-2026',
      term: '2',
    })
    kit.ok('P6.8 JW_HOME 落回登录页时立即止损返回 code=1002（不白打 CAS service）',
      gdStop.code === 1002 && casSvcCallsStop === 0,
      'code=' + gdStop.code + ' casCalls=' + casSvcCallsStop)

    // 6.4 Keep-Alive agent 注入校验
    let sawKeepAliveAgent = false
    axiosStub.request = function (cfg) {
      if (cfg && cfg.httpsAgent && cfg.httpsAgent.keepAlive === true) sawKeepAliveAgent = true
      return origAxiosReq(cfg)
    }
    const kaRes = await cf.main({ action: 'syncWithTicket', sessionTicket: ticket, scope: 'current', skipGradeDetails: true })
    kit.ok('P6.9 云函数请求启用 HTTPS Keep-Alive Agent',
      kaRes.code === 0 && sawKeepAliveAgent === true,
      'keepAlive=' + sawKeepAliveAgent)
  } finally {
    axiosStub.request = origAxiosReq
  }

  // 6.5 前端 sync.js：current 传 skipGradeDetails:true，mfaLogin 不传 username/password
  const capturedPayloads = []
  const wxCap = createWxStub({
    callFunction: function (o) {
      capturedPayloads.push(o && o.data)
      if (o && o.data && o.data.action === 'prelogin') {
        return Promise.resolve({ result: { code: 1001, msg: '请输入验证码', data: { mfa: true, mfaTicket: 'MOCK_MFA_TK' } } })
      }
      return Promise.resolve({ result: { code: -1, msg: 'stop' } })
    },
  })
  const prevWx2 = global.wx
  global.wx = wxCap
  delete require.cache[require.resolve(paths.SYNC_FILE)]
  const syncCap = require(paths.SYNC_FILE)
  await syncCap.syncViaCloudMfa(FAKE_USER, FAKE_PWD, function () { return Promise.resolve('123456') }, null, 'current')
  global.wx = prevWx2
  const prePayload = capturedPayloads.find(function (p) { return p && p.action === 'prelogin' })
  const mfaPayload = capturedPayloads.find(function (p) { return p && p.action === 'mfaLogin' })
  kit.ok('P6.10 前端 current MFA 登录传 skipGradeDetails=true 且 mfaLogin 不再重传账号密码',
    !!(prePayload && prePayload.skipGradeDetails === true
      && mfaPayload && mfaPayload.skipGradeDetails === true
      && !('username' in mfaPayload) && !('password' in mfaPayload)),
    'pre=' + JSON.stringify(prePayload && Object.keys(prePayload)) + ' mfa=' + JSON.stringify(mfaPayload && Object.keys(mfaPayload)))

  // 6.6 createBudget timingText 仅含步骤名与毫秒数
  const tb = internal.createBudget(10000)
  tb.record('casLogin', 123.7)
  tb.record('fetchAll', 456.2)
  kit.ok('P6.11 createBudget timingText 输出格式为 step=Nms',
    tb.timingText() === 'casLogin=124ms fetchAll=456ms',
    'timingText=' + tb.timingText())

  kit.finish('v1.0.6 性能优化与 UX 改造')
}

run().catch(function (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})
