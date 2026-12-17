'use strict'
/**
 * 测试：v1.1.0 双人共同空闲、比对时间轴、存储隔离、设置清理边界及全量工程合规静态检查
 */
const fs = require('fs')
const path = require('path')
const cp = require('child_process')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')
const createWxStub = require('./lib/wxstub.js').createWxStub

const MINI_DIR = path.join(paths.PROJECT_ROOT, 'miniprogram')
const SCHED_UTIL_FILE = path.join(MINI_DIR, 'utils', 'schedule_util.js')
const LOCAL_STORE_FILE = path.join(MINI_DIR, 'utils', 'local_store.js')
const SYNC_FILE = path.join(MINI_DIR, 'utils', 'sync.js')
const SETTINGS_JS = path.join(MINI_DIR, 'pages', 'settings', 'settings.js')
const INDEX_JS = path.join(MINI_DIR, 'pages', 'index', 'index.js')
const COMPARE_JS = path.join(MINI_DIR, 'pages', 'compare', 'compare.js')
const COMPARE_WXML = path.join(MINI_DIR, 'pages', 'compare', 'compare.wxml')

function walkFiles(dir, extFilter, list) {
  list = list || []
  if (!fs.existsSync(dir)) return list
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  entries.forEach(function (e) {
    if (e.name === 'node_modules' || e.name.charAt(0) === '.') return
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkFiles(p, extFilter, list)
    else if (e.isFile() && (!extFilter || extFilter(p))) list.push(p)
  })
  return list
}

function stripComments(src) {
  return String(src || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
}

function extractCallBlocks(src, re) {
  const blocks = []
  let m
  while ((m = re.exec(src)) !== null) {
    let idx = m.index + m[0].length - 1
    let depth = 0
    let inStr = ''
    let esc = false
    for (; idx < src.length; idx++) {
      const ch = src.charAt(idx)
      if (esc) { esc = false; continue }
      if (inStr) {
        if (ch === '\\') esc = true
        else if (ch === inStr) inStr = ''
        continue
      }
      if (ch === '\'' || ch === '"' || ch === '`') { inStr = ch; continue }
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          blocks.push(src.slice(m.index, idx + 1))
          break
        }
      }
    }
  }
  return blocks
}

function stripNestedBraces(callBlock) {
  const start = callBlock.indexOf('{')
  if (start < 0) return callBlock
  let out = ''
  let depth = 0
  let inStr = ''
  let esc = false
  for (let i = start; i < callBlock.length; i++) {
    const ch = callBlock.charAt(i)
    if (esc) {
      if (depth <= 1) out += ch
      esc = false
      continue
    }
    if (inStr) {
      if (depth <= 1) out += ch
      if (ch === '\\') esc = true
      else if (ch === inStr) inStr = ''
      continue
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      if (depth <= 1) out += ch
      inStr = ch
      continue
    }
    if (ch === '{') {
      depth++
      if (depth === 1) out += ch
      continue
    }
    if (ch === '}') {
      if (depth === 1) out += ch
      depth--
      continue
    }
    if (depth <= 1) out += ch
  }
  return out
}

function extractShowModalBlocks(src) {
  return extractCallBlocks(src, /wx\.showModal\s*\(\s*\{/g)
}

async function run() {
  kit.out('=== 测试：v1.1.0 双人比对、隔离边界与工程规范静态检查 ===')

  const prevWx = global.wx
  const prevPage = global.Page
  const prevGetApp = global.getApp
  let modalConfirm = true
  const wxStub = createWxStub()
  wxStub.showModal = function (o) {
    wxStub._calls.modal.push(o)
    if (o && typeof o.success === 'function') {
      o.success({ confirm: modalConfirm, cancel: !modalConfirm })
    }
  }
  global.wx = wxStub

  delete require.cache[require.resolve(SCHED_UTIL_FILE)]
  delete require.cache[require.resolve(LOCAL_STORE_FILE)]
  delete require.cache[require.resolve(SYNC_FILE)]
  const su = require(SCHED_UTIL_FILE)
  const localStore = require(LOCAL_STORE_FILE)
  const sync = require(SYNC_FILE)

  // ── 1. computeDaySharedFreeSlots & 自然作息分段 ──
  const mySched = {
    startDate: '2026-08-31',
    totalWeeks: 19,
    courses: [
      { name: '早课', day: 1, sectionStart: 1, sectionEnd: 2, weeks: [1, 2], location: 'A1' },
      { name: '仅第一周课', day: 2, sectionStart: 7, sectionEnd: 8, weeks: [1], location: 'A2' },
    ],
  }
  const partnerSched = {
    nickname: '小华',
    semester: { startDate: '2026-08-31', totalWeeks: 19, yearText: '2026-2027', term: 1 },
    courses: [
      { name: '好友午课', day: 1, sectionStart: 5, sectionEnd: 6, weeks: [1, 2], location: 'B1' },
    ],
  }

  const dayFree = su.computeDaySharedFreeSlots({
    dateStr: '2026-09-07',
    mySchedule: mySched,
    partnerSchedule: partnerSched,
  })
  const slotLabels = dayFree.slots.map(function (s) { return s.sectionStart + '-' + s.sectionEnd })
  kit.ok('C1 computeDaySharedFreeSlots 排除双方占课并按 4|5 与 8|9 自然分段',
    JSON.stringify(slotLabels) === '["3-4","7-8","9-10"]'
      && dayFree.slots[0].timeRange === '10:15-11:50'
      && dayFree.slots[1].timeRange === '16:30-18:05'
      && dayFree.slots[2].timeRange === '19:30-21:10',
    'slots=' + JSON.stringify(slotLabels) + ' text=' + dayFree.text)

  // 不同 startDate 跨周映射：我方 2026-08-31 开学，好友晚一周 2026-09-07 开学
  const diffStartPartner = {
    nickname: '晚开学好友',
    semester: { startDate: '2026-09-07', totalWeeks: 19, yearText: '2026-2027', term: 1 },
    courses: [
      { name: '好友第一周课', day: 1, sectionStart: 3, sectionEnd: 4, weeks: [1], location: 'C1' },
    ],
  }
  // 在 2026-09-07：我方为第 2 周（1-2 占课），好友为第 1 周（3-4 占课）
  const diffFree = su.computeDaySharedFreeSlots({
    dateStr: '2026-09-07',
    mySchedule: mySched,
    partnerSchedule: diffStartPartner,
  })
  const diffLabels = diffFree.slots.map(function (s) { return s.sectionStart + '-' + s.sectionEnd })
  kit.ok('C2 双方不同 startDate 按日历日期分别映射周次并准确计算共同空闲',
    JSON.stringify(diffLabels) === '["5-8","9-10"]',
    'diffLabels=' + JSON.stringify(diffLabels))

  // computeWeekSharedFreeSlots
  const weekDays = [
    '2026-09-07', '2026-09-08', '2026-09-09', '2026-09-10', '2026-09-11', '2026-09-12', '2026-09-13',
  ]
  const freeMap = su.computeWeekSharedFreeSlots(weekDays, mySched, partnerSched, 100)
  kit.ok('C3 computeWeekSharedFreeSlots 生成7天网格高亮块且几何坐标合法',
    Array.isArray(freeMap) && freeMap.length === 7
      && freeMap[0].length === 3
      && freeMap[0][0].top === 200 && freeMap[0][0].height === 196
      && freeMap[1].some(function (b) { return b.sectionStart === 5 && b.sectionEnd === 8 }),
    'mon=' + JSON.stringify(freeMap[0]))

  // ── 2. 时间轴双人比对模式 ──
  const tlCmp = su.buildDayTimeline({
    dateStr: '2026-09-07',
    todayStr: '2026-09-08',
    nowMinutes: -1,
    mySchedule: mySched,
    exams: [],
    tempEvents: [
      { id: 't_priv', date: '2026-09-07', time: '14:45', title: '个人预约', location: '', note: '', done: false },
    ],
    compareMode: true,
    partnerSchedule: partnerSched,
  })
  const meCourse = tlCmp.nodes.find(function (n) { return n.owner === 'me' && n.kind === 'course' })
  const partnerCourse = tlCmp.nodes.find(function (n) { return n.owner === 'partner' && n.kind === 'course' })
  const privTemp = tlCmp.nodes.find(function (n) { return n.id === 't_priv' })
  kit.ok('C4 buildDayTimeline 比对模式交错双方课程、保留个人私有日程并生成共同空闲摘要',
    !!meCourse && !!partnerCourse && !!privTemp
      && privTemp.isPrivate === true && privTemp.hasOverlap === false
      && !!tlCmp.sharedFreeSummary && tlCmp.sharedFreeSummary.slots.length === 3,
    '')

  // ── 3. 存储隔离：sync.clearLocalData() & sync.loadLocalData() 自愈 ──
  const validBuilt = {
    schedule: {
      semester: { yearText: '2026-2027', term: 1, name: '2026-2027学年第1学期', startDate: '2026-08-31', totalWeeks: 19 },
      courses: mySched.courses,
      unscheduled: [],
      student: null,
    },
    grades: null,
    gxk: null,
    exams: null,
  }
  sync.saveLocalData(validBuilt, { semesterStartDate: '2026-08-31', semesterTotalWeeks: 19 })
  sync.saveSessionTicket('ticket-abc')
  sync.saveRoomMeta({ campuses: ['湖光校区'] })
  localStore.saveTempEvent('2026-09-07', { time: '18:00', title: '不能被清除的个人日程' })
  localStore.savePartnerSchedule(partnerSched)
  localStore.markV110GuideShown()

  sync.clearLocalData()
  kit.ok('C5a sync.clearLocalData() 清除课表/票据/教室缓存，保留 dailyTempEvents 与 partnerSchedule',
    sync.loadLocalData() === null
      && wxStub.getStorageSync('jwSessionTicket') === ''
      && wxStub.getStorageSync('roomMetaCache') === ''
      && localStore.countTempEvents() === 1
      && !!localStore.getPartnerSchedule() && localStore.getPartnerSchedule().nickname === '小华'
      && localStore.hasSeenV110Guide() === true,
    '')

  // 脏缓存自愈（courses: []）
  wxStub.setStorageSync('localData', {
    schedule: { courses: [], semester: {}, student: null },
    grades: null,
    gxk: null,
    exams: null,
    syncedAt: '2026-12-01T00:00:00.000Z',
    config: {},
  })
  sync.invalidateLocalData()
  const healed = sync.loadLocalData()
  kit.ok('C5b sync.loadLocalData() 脏缓存自愈删除 localData，仍保留 dailyTempEvents 与 partnerSchedule',
    healed === null
      && wxStub.getStorageSync('localData') === ''
      && localStore.countTempEvents() === 1
      && !!localStore.getPartnerSchedule(),
    '')

  // ── 4. Settings 清理边界 ──
  let capturedSettingsDef = null
  global.Page = function (def) { capturedSettingsDef = def }
  delete require.cache[require.resolve(SETTINGS_JS)]
  require(SETTINGS_JS)
  const settingsInst = Object.assign({}, capturedSettingsDef)
  settingsInst.data = JSON.parse(JSON.stringify(capturedSettingsDef.data || {}))
  settingsInst.setData = function (patch) {
    Object.keys(patch || {}).forEach(function (k) { settingsInst.data[k] = patch[k] })
  }

  sync.saveLocalData(validBuilt, { semesterStartDate: '2026-08-31', semesterTotalWeeks: 19 })
  wxStub.setStorageSync('gdouCasCookie', 'CAS=mock')
  localStore.savePartnerSchedule(partnerSched)
  modalConfirm = true
  settingsInst.onClearCache()
  kit.ok('C6a settings.onClearCache 清除课表/Cookie/好友比对缓存，完整保留 dailyTempEvents',
    sync.loadLocalData() === null
      && wxStub.getStorageSync('gdouCasCookie') === ''
      && localStore.getPartnerSchedule() === null
      && localStore.countTempEvents() === 1,
    'tempCount=' + localStore.countTempEvents())

  sync.saveLocalData(validBuilt, { semesterStartDate: '2026-08-31', semesterTotalWeeks: 19 })
  localStore.savePartnerSchedule(partnerSched)
  settingsInst.onClearTempEvents()
  kit.ok('C6b settings.onClearTempEvents 仅清空 dailyTempEvents，保留 localData 与 partnerSchedule',
    localStore.countTempEvents() === 0
      && sync.loadLocalData() !== null
      && !!localStore.getPartnerSchedule(),
    '')

  // ── 4b. index.js 未登录比对空闲回归 + weekOfDate DST 安全回归 + compare.js 多学期零课切换回归 ──
  sync.clearLocalData()
  const noStartPartner = {
    nickname: '无起始日好友',
    semester: { yearText: '2026-2027', term: 1, name: '2026-2027学年第1学期', startDate: '', totalWeeks: 19 },
    courses: [
      {
        name: '好友全周早课',
        day: 1,
        sectionStart: 1,
        sectionEnd: 2,
        weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19],
        location: 'B1',
        teacher: '李老师',
        type: '理论',
      },
    ],
  }
  localStore.savePartnerSchedule(noStartPartner)
  localStore.requestCompareAutoEnable()

  let capturedIndexDef = null
  global.getApp = function () { return { globalData: {} } }
  global.Page = function (def) { capturedIndexDef = def }
  delete require.cache[require.resolve(INDEX_JS)]
  require(INDEX_JS)
  const indexInst = Object.assign({}, capturedIndexDef)
  indexInst.data = JSON.parse(JSON.stringify(capturedIndexDef.data || {}))
  indexInst.setData = function (patch) {
    Object.keys(patch || {}).forEach(function (k) { indexInst.data[k] = patch[k] })
  }
  indexInst.onLoad()
  await new Promise(function (resolve) { setTimeout(resolve, 25) })
  indexInst.buildGrid(undefined, undefined, undefined, 1)

  const monFree = (indexInst.data.freeColumns && indexInst.data.freeColumns[0]) || []
  const monCovers12 = monFree.some(function (b) { return b.sectionStart <= 2 && b.sectionEnd >= 1 })
  kit.ok('C6c index.js 未登录态 + 好友 startDate="" 时 freeColumns 排除好友占课（不误标1-10全空闲）',
    indexInst.data.hasData === false
      && indexInst.data.compareMode === true
      && indexInst.data.highlightFree === true
      && indexInst.data.dayColumns[0].some(function (c) { return c.owner === 'partner' && c.sectionStart === 1 })
      && monFree.length > 0
      && !monCovers12
      && monFree[0].sectionStart === 3,
    'monFree=' + JSON.stringify(monFree.map(function (b) { return b.sectionStart + '-' + b.sectionEnd })))

  // weekOfDate DST 安全回归（在 America/New_York 春季夏令时跳表周运行）
  const dstScript = [
    'const path = require("path");',
    'const createWxStub = require("./lib/wxstub.js").createWxStub;',
    'global.wx = createWxStub();',
    'global.getApp = function () { return { globalData: {} }; };',
    'let def = null; global.Page = function (d) { def = d; };',
    'require(' + JSON.stringify(INDEX_JS) + ');',
    'const su = require(' + JSON.stringify(SCHED_UTIL_FILE) + ');',
    'const w1 = def.weekOfDate("2026-03-08", "2026-03-02", 19);',
    'const w2 = def.weekOfDate("2026-03-09", "2026-03-02", 19);',
    'const w3 = def.weekOfDate("2026-03-16", "2026-03-02", 19);',
    'const r2 = su.getRawWeekOfDate("2026-03-09", "2026-03-02");',
    'console.log(JSON.stringify({ w1: w1, w2: w2, w3: w3, r2: r2 }));',
  ].join(' ')
  const dstEnv = Object.assign({}, process.env, { TZ: 'America/New_York' })
  const dstRun = cp.spawnSync(process.execPath, ['-e', dstScript], {
    cwd: paths.SUITE_DIR,
    env: dstEnv,
    encoding: 'utf8',
  })
  let dstParsed = null
  try { dstParsed = JSON.parse(String(dstRun.stdout || '').trim()) } catch (_) { dstParsed = null }
  kit.ok('C6d index.js weekOfDate 在夏令时跳表跨周下仍与 Date.UTC / getRawWeekOfDate 一致',
    dstRun.status === 0
      && !!dstParsed
      && dstParsed.w1 === 1
      && dstParsed.w2 === 2
      && dstParsed.w3 === 3
      && dstParsed.r2 === 2,
    'dst=' + String(dstRun.stdout || '').trim() + (dstRun.stderr ? (' err=' + dstRun.stderr.trim()) : ''))

  // compare.js 多学期选择器切到 0 课学期后仍保留 termLabels > 1，可切换回其他学期
  const multiTermBuilt = {
    schedule: {
      semester: { yearText: '2026-2027', term: 1, name: '2026-2027学年第1学期', startDate: '2026-08-31', totalWeeks: 19 },
      courses: mySched.courses,
      terms: [
        { key: '2026-2027-1', yearText: '2026-2027', term: 1, name: '2026-2027学年第1学期', startDate: '2026-08-31', totalWeeks: 19, courses: mySched.courses },
        { key: '2025-2026-2', yearText: '2025-2026', term: 2, name: '2025-2026学年第2学期', startDate: '', totalWeeks: 18, courses: [] },
      ],
      unscheduled: [],
      student: null,
    },
    grades: null,
    gxk: null,
    exams: null,
  }
  sync.saveLocalData(multiTermBuilt, { semesterStartDate: '2026-08-31', semesterTotalWeeks: 19 })
  let capturedCompareDef = null
  global.Page = function (def) { capturedCompareDef = def }
  delete require.cache[require.resolve(COMPARE_JS)]
  require(COMPARE_JS)
  const compareInst = Object.assign({}, capturedCompareDef)
  compareInst.data = JSON.parse(JSON.stringify(capturedCompareDef.data || {}))
  compareInst.setData = function (patch) {
    Object.keys(patch || {}).forEach(function (k) { compareInst.data[k] = patch[k] })
  }
  compareInst.onLoad({})
  compareInst.onTermPick({ detail: { value: '1' } })
  const pickedEmptyOk = compareInst.data.termLabels.length === 2
    && compareInst.data.selectedTermIndex === 1
    && compareInst.data.hasSchedule === false
    && compareInst.data.selectedCourseCount === 0
  compareInst.onTermPick({ detail: { value: '0' } })
  const compareWxmlSrc = fs.readFileSync(COMPARE_WXML, 'utf8')
  const pickerBlockIdx = compareWxmlSrc.indexOf('bindchange="onTermPick"')
  const emptyTermIdx = compareWxmlSrc.indexOf('wx:if="{{!hasSchedule}}"')
  kit.ok('C6e compare.js 多学期切到 0 课学期后 termLabels.length > 1 且可切回有课学期',
    pickedEmptyOk
      && compareInst.data.selectedTermIndex === 0
      && compareInst.data.hasSchedule === true
      && pickerBlockIdx >= 0
      && (emptyTermIdx < 0 || pickerBlockIdx < emptyTermIdx),
    'labels=' + JSON.stringify(compareInst.data.termLabels))

  if (prevGetApp === undefined) delete global.getApp
  else global.getApp = prevGetApp
  if (prevPage === undefined) delete global.Page
  else global.Page = prevPage
  if (prevWx === undefined) delete global.wx
  else global.wx = prevWx

  // ── 5. 静态合规与工程红线检查 ──

  // C7: app.json & tabBar & 6 PNG
  const appJson = JSON.parse(fs.readFileSync(path.join(MINI_DIR, 'app.json'), 'utf8'))
  const tabList = (appJson.tabBar && Array.isArray(appJson.tabBar.list)) ? appJson.tabBar.list : []
  const tabPaths = tabList.map(function (t) { return t.pagePath })
  const tabTexts = tabList.map(function (t) { return t.text })
  const iconErrors = []
  tabList.forEach(function (t) {
    [t.iconPath, t.selectedIconPath].forEach(function (rel) {
      const fp = path.join(MINI_DIR, rel || '')
      if (!rel || !fs.existsSync(fp)) iconErrors.push('missing:' + rel)
      else {
        const sz = fs.statSync(fp).size
        if (sz <= 0 || sz >= 40960) iconErrors.push('size:' + rel + '=' + sz)
      }
    })
  })
  kit.ok('C7 app.json 首页在首位、3 项 tabBar 顺序正确且 6 个图标存在且 < 40KB',
    Array.isArray(appJson.pages)
      && appJson.pages[0] === 'pages/index/index'
      && appJson.pages.indexOf('pages/today/today') >= 0
      && require('./lib/routes')(appJson).indexOf('pages/compare/compare') >= 0
      && appJson.pages.indexOf('pages/settings/settings') >= 0
      && JSON.stringify(tabPaths) === '["pages/today/today","pages/index/index","pages/settings/settings"]'
      && JSON.stringify(tabTexts) === '["今日","周课表","设置"]'
      && iconErrors.length === 0,
    'icons=' + JSON.stringify(iconErrors))

  // C8: 禁止 wx.navigateTo / wx.redirectTo 指向三个 tabBar 页面
  const allJsFiles = walkFiles(MINI_DIR, function (p) { return path.extname(p) === '.js' })
  const allWxmlFiles = walkFiles(MINI_DIR, function (p) { return path.extname(p) === '.wxml' })
  const badTabNavs = []
  allJsFiles.forEach(function (f) {
    const clean = stripComments(fs.readFileSync(f, 'utf8'))
    const blocks = extractCallBlocks(clean, /wx\.(navigateTo|redirectTo)\s*\(\s*\{/g)
    blocks.forEach(function (blk) {
      const top = stripNestedBraces(blk)
      if (/url\s*:\s*['"][^'"]*pages\/(index\/index|today\/today|settings\/settings)/.test(top)) {
        badTabNavs.push(path.relative(MINI_DIR, f))
      }
    })
  })
  allWxmlFiles.forEach(function (f) {
    const wxml = fs.readFileSync(f, 'utf8')
    const navRe = /<navigator\b[^>]*url\s*=\s*["'][^"']*pages\/(index\/index|today\/today|settings\/settings)[^>]*>/g
    let nm
    while ((nm = navRe.exec(wxml)) !== null) {
      if (!/open-type\s*=\s*["']switchTab["']/.test(nm[0])) {
        badTabNavs.push(path.relative(MINI_DIR, f))
      }
    }
  })
  kit.ok('C8 miniprogram 内无指向 tabBar 页的 navigateTo / redirectTo',
    badTabNavs.length === 0, 'hits=' + JSON.stringify(badTabNavs))

  // C9: 严格 ES5 检查 + node --check
  const strictEs5Rel = [
    'utils/schedule_util.js',
    'utils/local_store.js',
    'pages/compare/transfer.js',
    'pages/compare/qrcode.js',
    'pages/today/today.js',
    'pages/compare/compare.js',
    'utils/theme.js',
    'utils/changelog.js',
    'pages/settings/settings.js',
    'pages/login/login.js',
    'pages/cookieimport/cookieimport.js',
    'utils/cas.js',
    'utils/sync.js',
  ]
  const es5Violations = []
  const missingEs5Files = []
  strictEs5Rel.forEach(function (rel) {
    const fp = path.join(MINI_DIR, rel)
    if (!fs.existsSync(fp)) { missingEs5Files.push(rel); return }
    const s = fs.readFileSync(fp, 'utf8')
    if (/\b(const|let)\s+/.test(s) || /=>/.test(s) || /`/.test(s)) {
      es5Violations.push(rel)
    }
  })
  const syntaxFails = []
  allJsFiles.forEach(function (f) {
    const r = cp.spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' })
    if (r.status !== 0) syntaxFails.push(path.relative(MINI_DIR, f))
  })
  kit.ok('C9 全部新增及严格 ES5 模块无 ES6 语法且全部 .js 通过 node --check',
    missingEs5Files.length === 0 && es5Violations.length === 0 && syntaxFails.length === 0,
    'missing=' + JSON.stringify(missingEs5Files) + ' es5=' + JSON.stringify(es5Violations) + ' syntax=' + JSON.stringify(syntaxFails))

  // C10: 全站 .wxss 禁止 gap: 与中文类名
  const allWxssFiles = walkFiles(MINI_DIR, function (p) { return path.extname(p) === '.wxss' })
  const gapHits = []
  const cnClassHits = []
  allWxssFiles.forEach(function (f) {
    const s = fs.readFileSync(f, 'utf8')
    if (/(?:^|[^\w-])gap\s*:/m.test(s)) gapHits.push(path.relative(MINI_DIR, f))
    if (/\.[\u4e00-\u9fa5]/.test(s)) cnClassHits.push(path.relative(MINI_DIR, f))
  })
  kit.ok('C10 全部 miniprogram .wxss 无 gap: 与中文类名',
    gapHits.length === 0 && cnClassHits.length === 0,
    'gap=' + JSON.stringify(gapHits) + ' cn=' + JSON.stringify(cnClassHits))

  // C11: wx.showModal 按钮 <= 4 字且有 fail 回调
  const modalTargets = [
    'pages/today/today.js',
    'pages/compare/compare.js',
    'pages/settings/settings.js',
    'pages/index/index.js',
  ]
  const modalViolations = []
  modalTargets.forEach(function (rel) {
    const fp = path.join(MINI_DIR, rel)
    if (!fs.existsSync(fp)) { modalViolations.push('missing:' + rel); return }
    const blocks = extractShowModalBlocks(stripComments(fs.readFileSync(fp, 'utf8')))
    blocks.forEach(function (blk, idx) {
      if (!/\bfail\s*:/.test(blk)) modalViolations.push(rel + '#' + idx + ':no-fail')
      const cm = /confirmText\s*:\s*['"]([^'"]*)['"]/.exec(blk)
      if (cm && cm[1].length > 4) modalViolations.push(rel + '#' + idx + ':confirmText=' + cm[1])
      const xm = /cancelText\s*:\s*['"]([^'"]*)['"]/.exec(blk)
      if (xm && xm[1].length > 4) modalViolations.push(rel + '#' + idx + ':cancelText=' + xm[1])
    })
  })
  kit.ok('C11 today/compare/settings/index 的 wx.showModal 按钮 <= 4 字且均有 fail 回调',
    modalViolations.length === 0, 'violations=' + JSON.stringify(modalViolations))

  // C12: v1.1.0 新功能与首页零广告
  const noAdJs = [
    'pages/today/today.js',
    'pages/compare/compare.js',
    'pages/compare/transfer.js',
    'pages/compare/qrcode.js',
    'pages/index/index.js',
  ]
  const noAdWxml = [
    'pages/today/today.wxml',
    'pages/compare/compare.wxml',
    'pages/index/index.wxml',
  ]
  const adViolations = []
  noAdJs.forEach(function (rel) {
    const fp = path.join(MINI_DIR, rel)
    if (!fs.existsSync(fp)) { adViolations.push('missing:' + rel); return }
    const s = fs.readFileSync(fp, 'utf8')
    if (/ad\.js|createRewardedVideoAd|createInterstitialAd/.test(s)) adViolations.push(rel)
  })
  noAdWxml.forEach(function (rel) {
    const fp = path.join(MINI_DIR, rel)
    if (!fs.existsSync(fp)) { adViolations.push('missing:' + rel); return }
    const s = fs.readFileSync(fp, 'utf8')
    if (/<ad[\s>]/i.test(s)) adViolations.push(rel)
  })
  kit.ok('C12 today/compare/transfer/qrcode/index 无 <ad 组件及 ad.js 引用',
    adViolations.length === 0, 'hits=' + JSON.stringify(adViolations))

  // C13: about.wxml 隐私承诺保留
  const aboutWxml = fs.readFileSync(path.join(MINI_DIR, 'pages', 'about', 'about.wxml'), 'utf8')
  kit.ok('C13 about.wxml 保留本地缓存与不上传第三方服务器隐私承诺',
    aboutWxml.indexOf('不上传第三方服务器') >= 0
      && aboutWxml.indexOf('仅缓存在本地设备') >= 0,
    '')

  // C14: 已清理废弃文件不存在且无悬空 require() / ic-settings.png 引用
  const deadFiles = [
    'libs/crypto-js.min.js',
    'utils/aes.js',
    'utils/request.js',
    'utils/jwdata.js',
    'images/ic-settings.png',
  ]
  const stillExists = deadFiles.filter(function (rel) { return fs.existsSync(path.join(MINI_DIR, rel)) })
  const brokenRequires = []
  const reqRe = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g
  allJsFiles.forEach(function (f) {
    const clean = stripComments(fs.readFileSync(f, 'utf8'))
    let rm
    while ((rm = reqRe.exec(clean)) !== null) {
      const spec = rm[1]
      if (spec.charAt(0) === '.') {
        const resolved = path.resolve(path.dirname(f), spec)
        if (!fs.existsSync(resolved) && !fs.existsSync(resolved + '.js')) {
          brokenRequires.push(path.relative(MINI_DIR, f) + '->' + spec)
        }
      }
    }
  })
  const icSettingsRefs = []
  allWxmlFiles.concat(allJsFiles).forEach(function (f) {
    if (fs.readFileSync(f, 'utf8').indexOf('ic-settings.png') >= 0) {
      icSettingsRefs.push(path.relative(MINI_DIR, f))
    }
  })
  kit.ok('C14 废弃直连文件与 ic-settings.png 已清除且全库无悬空 require()',
    stillExists.length === 0 && brokenRequires.length === 0 && icSettingsRefs.length === 0,
    'exists=' + JSON.stringify(stillExists) + ' broken=' + JSON.stringify(brokenRequires) + ' icRefs=' + JSON.stringify(icSettingsRefs))

  kit.finish('v1.1.0 双人比对、隔离边界与工程合规')
}

run().catch(function (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})
