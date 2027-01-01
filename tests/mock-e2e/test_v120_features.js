'use strict'
/**
 * 测试：v1.2.0 全部新特性（深色模式、每周重复与倒计时、课程便签与自定义/调课、成绩搜索/模拟/趋势、N255076 与公选目标、工程红线）
 */
const fs = require('fs')
const path = require('path')
const cp = require('child_process')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')
const createWxStub = require('./lib/wxstub.js').createWxStub

const MINI_DIR = path.join(paths.PROJECT_ROOT, 'miniprogram')
const THEME_FILE = path.join(MINI_DIR, 'utils', 'theme.js')
const LOCAL_STORE_FILE = path.join(MINI_DIR, 'utils', 'local_store.js')
const SCHED_UTIL_FILE = path.join(MINI_DIR, 'utils', 'schedule_util.js')
const SYNC_FILE = path.join(MINI_DIR, 'utils', 'sync.js')
const GRADES_JS = path.join(MINI_DIR, 'pages', 'grades', 'grades.js')
const GXK_JS = path.join(MINI_DIR, 'pages', 'gxk', 'gxk.js')

function walkFiles(dir, extFilter, list) {
  list = list || []
  if (!fs.existsSync(dir)) return list
  fs.readdirSync(dir, { withFileTypes: true }).forEach(function (e) {
    if (e.name === 'node_modules' || e.name.charAt(0) === '.') return
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkFiles(p, extFilter, list)
    else if (e.isFile() && (!extFilter || extFilter(p))) list.push(p)
  })
  return list
}

async function run() {
  kit.out('=== 测试：v1.2.0 新特性与工程红线 ===')

  const prevWx = global.wx
  const prevPage = global.Page
  const prevGetApp = global.getApp

  const navCalls = []
  const tabCalls = []
  let sysTheme = 'light'
  const wxStub = createWxStub()
  wxStub.getAppBaseInfo = function () { return { theme: sysTheme } }
  wxStub.setNavigationBarColor = function (o) { navCalls.push(o) }
  wxStub.setTabBarStyle = function (o) { tabCalls.push(o) }
  global.wx = wxStub

  // ── 1. 全局深色模式 ──
  delete require.cache[require.resolve(THEME_FILE)]
  const theme = require(THEME_FILE)
  const darkSaved = theme.saveAppearance({ darkMode: 'dark' })
  const darkData = theme.buildThemeData('index')
  const darkPage = { setData: function () {} }
  const darkTheme = theme.applyPageTheme(darkPage, 'index')
  const lastNav = navCalls[navCalls.length - 1]
  const lastTab = tabCalls[tabCalls.length - 1]
  kit.ok('V1.1 darkMode="dark" 生成深色 Token 并联动导航栏与 tabBar',
    darkSaved.darkMode === 'dark'
      && darkData.isDark === true
      && darkData.themeStyle.indexOf('--theme-surface:#171E29') >= 0
      && darkData.themeStyle.indexOf('--theme-text:#EEF2F7') >= 0
      && darkTheme.border === '#263143'
      && lastNav && lastNav.frontColor === '#ffffff' && lastNav.backgroundColor === '#141B26'
      && lastTab && lastTab.backgroundColor === '#141B26' && lastTab.borderStyle === 'white',
    'isDark=' + darkData.isDark)

  theme.saveAppearance({ darkMode: 'system' })
  sysTheme = 'dark'
  const sysDark = theme.buildThemeData('today')
  sysTheme = 'light'
  const sysLight = theme.buildThemeData('today')
  const invalidMode = theme.saveAppearance({ darkMode: 'unknown-mode' })
  kit.ok('V1.2 darkMode="system" 跟随系统主题切换且非法值回退 light',
    sysDark.isDark === true && sysLight.isDark === false && invalidMode.darkMode === 'light',
    '')

  // V1.3 新增 4 套配色方案 & 深色模式下渐变背景/自选图片自动压暗
  const newPresetTheme = theme.getThemeById('teal-lagoon')
  theme.saveAppearance({ themeId: 'crimson-coral', darkMode: 'dark', bgType: 'gradient', bgPresetId: 'sea-breeze', bgScrim: 0, bgOpacity: 100 })
  const darkGradData = theme.buildThemeData('index')
  theme.saveAppearance({ themeId: 'indigo-dusk', darkMode: 'dark', bgType: 'image', bgImage: 'wxfile://usr/custom_bg_test.jpg', bgBlur: 2, bgScrim: 0 })
  const darkImgData = theme.buildThemeData('index')
  const seaPreset = theme.getBgPresetById('sea-breeze')
  kit.ok('V1.3 新增 4 套配色且深色模式下渐变背景切深色版、自选图片自动压暗',
    theme.getThemePresets().length === 10
      && newPresetTheme.id === 'teal-lagoon'
      && darkGradData.bgGradient === seaPreset.darkGradient
      && darkGradData.bgGradStyle.indexOf(seaPreset.darkGradient) >= 0
      && darkImgData.bgImgStyle.indexOf('brightness(0.58)') >= 0
      && Number(darkImgData.bgScrimOpacity) >= 0.40,
    'scrim=' + darkImgData.bgScrimOpacity)

  // ── 2. 每周重复临时日程与倒计时 ──
  delete require.cache[require.resolve(SCHED_UTIL_FILE)]
  delete require.cache[require.resolve(LOCAL_STORE_FILE)]
  const su = require(SCHED_UTIL_FILE)
  const localStore = require(LOCAL_STORE_FILE)

  const badRec = localStore.saveRecurringEvent({ weekday: 1, startWeek: 5, endWeek: 2, time: '19:00', title: '无效周次' })
  const recOk = localStore.saveRecurringEvent({ weekday: 1, startWeek: 2, endWeek: 4, time: '19:00', endTime: '20:30', title: '社团例会', location: '活动中心' })
  const hitW2 = localStore.getRecurringEventsForDate('2026-09-07', 2) // 周一，第2周
  const missW5 = localStore.getRecurringEventsForDate('2026-09-28', 5) // 周一，第5周
  localStore.toggleRecurringDoneForDate(recOk.event.id, '2026-09-07')
  const afterDoneW2 = localStore.getRecurringEventsForDate('2026-09-07', 2)
  const afterDoneW3 = localStore.getRecurringEventsForDate('2026-09-14', 3)
  localStore.saveTempEvent('2026-09-07', { time: '08:00', title: '单次早读' })
  const effList = localStore.getEffectiveTempEventsForDate('2026-09-07', 2)
  kit.ok('V2.1 每周重复日程周次范围匹配、按日独立打卡及单次合并排序',
    !badRec.ok && recOk.ok
      && hitW2.length === 1 && hitW2[0].isRecurring === true
      && missW5.length === 0
      && afterDoneW2[0].done === true && afterDoneW3[0].done === false
      && effList.length === 2 && effList[0].time === '08:00' && effList[1].time === '19:00',
    '')

  const cd1 = localStore.saveCountdown({ title: '期末周', targetDate: '2026-09-10' })
  const cd2 = localStore.saveCountdown({ title: '四六级', targetDate: '2026-09-20' })
  const cdPast = localStore.saveCountdown({ title: '开学日', targetDate: '2026-09-05' })
  const cdItems = su.computeCountdownItems(localStore.loadCountdowns(), '2026-09-07')
  kit.ok('V2.2 重要日程倒计时计算天数并按未过期升序置顶',
    cd1.ok && cd2.ok && cdPast.ok
      && cdItems.length === 3
      && cdItems[0].title === '期末周' && cdItems[0].daysLeft === 3 && cdItems[0].isUrgent === true
      && cdItems[1].title === '四六级' && cdItems[1].daysLeft === 13 && cdItems[1].isUrgent === false
      && cdItems[2].title === '开学日' && cdItems[2].isPast === true,
    JSON.stringify(cdItems.map(function (x) { return x.title + ':' + x.daysLeft })))

  // V2.3 广学楼 3–4 节连上，10:41 已过 36 分钟
  const ongoingTl = su.buildDayTimeline({
    dateStr: '2026-12-09',
    todayStr: '2026-12-09',
    nowMinutes: 10 * 60 + 41,
    mySchedule: {
      startDate: '2026-08-31',
      totalWeeks: 19,
      courses: [
        { name: '食品保藏原理', day: 3, sectionStart: 3, sectionEnd: 4, weeks: [15], weeksText: '15周', location: '广学楼605', teacher: '韩老师' },
      ],
    },
    exams: [],
    tempEvents: [],
  })
  const ongoingCourse = ongoingTl.nodes[0]
  kit.ok('V2.3 广学楼进行中 (10:05-11:35 @ 10:41) 高亮课程节点与剩余时长且不生成底部红线',
    ongoingTl.hasOngoing === true
      && ongoingTl.nowLineIndex === -1
      && ongoingTl.nodes.length === 1
      && !!ongoingCourse && ongoingCourse.isOngoing === true
      && ongoingCourse.progressPct === 40
      && ongoingCourse.remainMin === 54
      && ongoingCourse.ongoingLabel === '此刻 10:41 · 剩54分钟',
    JSON.stringify(ongoingCourse))

  // ── 3. 课程便签、自定义课程与教务调课/隐藏覆写 ──
  const noteSaved = localStore.saveCourseNote('高等数学', '每周三交作业，群号 123456')
  const noteRead = localStore.getCourseNote('高等数学')
  const customBad = localStore.saveCustomCourse({ name: '测试', day: 1, sectionStart: 3, sectionEnd: 1, weeksText: '1-8周' })
  const customOk = localStore.saveCustomCourse({ termKey: '2026-2027-1', name: 'ACM 集训', day: 3, sectionStart: 9, sectionEnd: 10, weeksText: '1-16周', location: '机房' })
  const baseCourses = [
    { name: '高等数学', day: 1, sectionStart: 1, sectionEnd: 2, weeks: [1, 2], weeksText: '1-2周', location: '主楼A101' },
    { name: '体育', day: 2, sectionStart: 3, sectionEnd: 4, weeks: [1, 2], weeksText: '1-2周', location: '操场' },
  ]
  const ovRes = localStore.saveCourseOverride(localStore.courseSlotKey(baseCourses[0]), {
    hidden: false, day: 1, sectionStart: 1, sectionEnd: 2, weeksText: '1-2周', location: '钟海楼0302',
  })
  const hideRes = localStore.saveCourseOverride(localStore.courseSlotKey(baseCourses[1]), { hidden: true })
  const mergedCourses = su.mergeCoursesWithUserEdits(baseCourses, localStore.loadCustomCourses('2026-2027-1'), localStore.loadCourseOverrides(), '2026-2027-1')
  kit.ok('V3.1 课程便签、自定义课程校验与教务调课/隐藏覆写',
    noteSaved.ok && noteRead === '每周三交作业，群号 123456'
      && !customBad.ok && customOk.ok
      && ovRes.ok && hideRes.ok
      && mergedCourses.hiddenCount === 1
      && mergedCourses.courses.length === 2
      && mergedCourses.courses[0].location === '钟海楼0302' && mergedCourses.courses[0].isOverridden === true
      && mergedCourses.courses[1].name === 'ACM 集训' && mergedCourses.courses[1].isCustom === true,
    '')

  // ── 4. 成绩页搜索、筛选、GPA 模拟器与趋势图点集 ──
  global.getApp = function () { return {} }
  global.Page = function () {}
  delete require.cache[require.resolve(GRADES_JS)]
  const gradesMod = require(GRADES_JS)
  const sampleGrades = [
    { courseName: '高等数学', courseCode: 'MATH101', teacher: '张老师', credit: 4, score: '90', gp: '4.0', nature: '必修课', yearText: '2025-2026', term: '1' },
    { courseName: '大学英语', courseCode: 'ENG101', teacher: '李老师', credit: 2, score: '55', gp: '0', nature: '必修课', yearText: '2025-2026', term: '2' },
    { courseName: '音乐鉴赏', courseCode: 'ART101', teacher: '王老师', credit: 2, score: '85', gp: '3.5', nature: '通识选修课', type: '通识选修课', yearText: '2026-2027', term: '1' },
  ]
  const kwAll = gradesMod.filterCoursesAdvanced(sampleGrades, { year: '2026-2027', term: '1', keyword: '张老师', searchAllTerms: true })
  const failedList = gradesMod.filterCoursesAdvanced(sampleGrades, { filterTag: 'failed' })
  const reqList = gradesMod.filterCoursesAdvanced(sampleGrades, { filterTag: 'required' })
  const sim = gradesMod.computeSimulatedGpa(sampleGrades, [{ name: '预估课程', credit: 2, gp: 4.5 }])
  const trendPts = gradesMod.buildTrendPoints(gradesMod.computeGpaSummary(sampleGrades).byTerm)
  kit.ok('V4.1 成绩跨学期搜索/不及格筛选、GPA 模拟器与趋势点集',
    kwAll.length === 1 && kwAll[0].courseName === '高等数学'
      && failedList.length === 1 && failedList[0].courseName === '大学英语'
      && reqList.length === 2
      && gradesMod.scoreToGpa(85) === 3.5 && gradesMod.scoreToGpa(55) === 0
      && sim.origGpa === '2.88' && sim.simGpa === '3.20' && sim.deltaText === '+0.32'
      && trendPts.length === 3 && trendPts[0].shortLabel === '25-1',
    'sim=' + JSON.stringify(sim))

  // ── 5. N255076 学业学分抓取 + 公选目标进度双层兜底 ──
  const cf = require(path.join(paths.CF_DIR, 'index.js'))
  const loginRes = await cf.main({ action: 'sync', username: '202600000000', password: 'MockPass!2026' })
  const cpRes = await cf.main({ action: 'syncWithTicket', sessionTicket: loginRes.data.sessionTicket, scope: 'creditProgress' })
  const cpJson = JSON.stringify(cpRes.data || {})
  const noPii = cpJson.indexOf('测试同学') < 0 && cpJson.indexOf('202600000000') < 0

  delete require.cache[require.resolve(SYNC_FILE)]
  const sync = require(SYNC_FILE)
  wxStub.cloud = { callFunction: function (o) { return cf.main(o.data).then(function (r) { return { result: r } }) } }
  sync.saveSessionTicket(loginRes.data.sessionTicket)
  const fetchedCp = await sync.fetchCreditProgressViaTicket()
  const cachedCp = sync.loadCreditProgress()

  delete require.cache[require.resolve(GXK_JS)]
  require(GXK_JS)
  const academic = require('../../miniprogram/utils/academic.js')
  const electives = [{ group: '人文', credit: '4.0', score: '通过' }]
  const progAuto = academic.calculate(null, {}, cachedCp, electives).progress
  const progLocal = academic.calculate({ grades: { courses: sampleGrades } }, { totalTarget: 10, gradTotalTarget: 160, modules: { '人文': 6 } }, null, electives).progress

  kit.ok('V5.1 N255076 解析零 PII、sync 缓存与公选/毕业双层兜底计算',
    cpRes.code === 0 && noPii
      && cpRes.data.creditProgress.requiredTotal === 166
      && cpRes.data.creditProgress.earnedTotal === 118.5
      && cpRes.data.creditProgress.publicElectiveRequired === 12
      && cpRes.data.creditProgress.innovationRequired === 4
      && fetchedCp.ok && !!cachedCp
      && progAuto.gxkSource === '教务方案' && progAuto.gxkTarget === '12.0' && progAuto.gradRequired === '166.0'
      && progLocal.gxkSource === '本地目标' && progLocal.gxkTarget === '10.0' && progLocal.gradEarned === '6.0'
      && progLocal.requirements[0].manual && progLocal.requirements[0].target === '6.0' && progLocal.requirements[0].remaining === '2.0',
    '')

  // V5.2 N255076 空壳时自动回退 N105515 JSON，且未部署云函数返回 needDeploy=true
  process.env.KB_MOCK_N255076_EMPTY = '1'
  const fbRes = await cf.main({ action: 'syncWithTicket', sessionTicket: loginRes.data.sessionTicket, scope: 'creditProgress' })
  delete process.env.KB_MOCK_N255076_EMPTY
  const fbStr = JSON.stringify(fbRes.data || {})
  wxStub.cloud = { callFunction: function () { return Promise.resolve({ result: { code: 0, msg: 'success', data: { schedule: {} } } }) } }
  const oldCloudRes = await sync.fetchCreditProgressViaTicket()
  kit.ok('V5.2 N255076 空壳回退 N105515 JSON 零 PII，且未部署云函数提示 needDeploy',
    fbRes.code === 0
      && fbRes.data.creditProgress.source === 'N105515'
      && fbRes.data.creditProgress.requiredTotal === 168
      && fbRes.data.creditProgress.publicElectiveRequired === 10
      && fbStr.indexOf('测试同学') < 0
      && oldCloudRes.ok === false && oldCloudRes.needDeploy === true,
    '')

  // ── 6. 静态规范检查 ──
  const strictEs5 = [
    'utils/theme.js',
    'utils/local_store.js',
    'utils/schedule_util.js',
    'utils/sync.js',
    'utils/changelog.js',
    'pages/today/today.js',
    'pages/appearance/appearance.js',
    'pages/settings/settings.js',
  ]
  const es5Bad = strictEs5.filter(function (rel) {
    const s = fs.readFileSync(path.join(MINI_DIR, rel), 'utf8')
    return /\b(const|let)\s+/.test(s) || /=>/.test(s) || /`/.test(s)
  })
  const allWxss = walkFiles(MINI_DIR, function (p) { return path.extname(p) === '.wxss' })
  const gapBad = allWxss.filter(function (f) { return /(?:^|[^\w-])gap\s*:/m.test(fs.readFileSync(f, 'utf8')) })
  const varBad = allWxss.filter(function (f) { return /(?:^|[^r])\(--theme-/.test(fs.readFileSync(f, 'utf8')) })
  const allJs = walkFiles(MINI_DIR, function (p) { return path.extname(p) === '.js' })
  const synBad = allJs.filter(function (f) { return cp.spawnSync(process.execPath, ['--check', f]).status !== 0 })
  kit.ok('V6.1 v1.2.0 严格 ES5、全站无 gap:、无畸形 var() 且全部 .js 语法通过',
    es5Bad.length === 0 && gapBad.length === 0 && varBad.length === 0 && synBad.length === 0,
    'es5=' + JSON.stringify(es5Bad) + ' gap=' + JSON.stringify(gapBad) + ' var=' + JSON.stringify(varBad) + ' syn=' + JSON.stringify(synBad))

  if (prevGetApp === undefined) delete global.getApp
  else global.getApp = prevGetApp
  if (prevPage === undefined) delete global.Page
  else global.Page = prevPage
  if (prevWx === undefined) delete global.wx
  else global.wx = prevWx

  kit.finish('v1.2.0 新特性与工程红线')
}

run().catch(function (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})
