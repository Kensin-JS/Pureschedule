'use strict'
/**
 * 测试：v1.1.0「今日」时间轴引擎（utils/schedule_util.js）与个人临时日程存储（utils/local_store.js）
 */
const path = require('path')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')
const createWxStub = require('./lib/wxstub.js').createWxStub

const MINI_DIR = path.join(paths.PROJECT_ROOT, 'miniprogram')
const SCHED_UTIL_FILE = path.join(MINI_DIR, 'utils', 'schedule_util.js')
const LOCAL_STORE_FILE = path.join(MINI_DIR, 'utils', 'local_store.js')

function run() {
  kit.out('=== 测试：v1.1.0 今日时间轴与临时日程 CRUD ===')

  const prevWx = global.wx
  const wxStub = createWxStub()
  global.wx = wxStub

  delete require.cache[require.resolve(SCHED_UTIL_FILE)]
  delete require.cache[require.resolve(LOCAL_STORE_FILE)]
  const su = require(SCHED_UTIL_FILE)
  const localStore = require(LOCAL_STORE_FILE)

  // ── 1. 本地日期解析与边界 ──
  const dt = su.parseLocalDate('2026-08-31')
  const dtLeap = su.parseLocalDate('2024-02-29')
  kit.ok('T1 parseLocalDate 本地零点解析与非法日期拒绝',
    dt instanceof Date
      && dt.getFullYear() === 2026
      && dt.getMonth() === 7
      && dt.getDate() === 31
      && dt.getHours() === 0
      && dt.getMinutes() === 0
      && dtLeap instanceof Date
      && su.parseLocalDate('2026-02-30') === null
      && su.parseLocalDate('2026-02-29') === null
      && su.parseLocalDate('2026-13-01') === null
      && su.parseLocalDate('2026-00-10') === null
      && su.parseLocalDate('2026/08/31') === null
      && su.parseLocalDate('') === null
      && su.parseLocalDate(null) === null,
    'dt=' + su.formatLocalDate(dt))

  kit.ok('T2 formatLocalDate / addDays / getIsoWeekday 跨月跨年正确',
    su.formatLocalDate(dt) === '2026-08-31'
      && su.addDays('2026-08-31', 1) === '2026-09-01'
      && su.addDays('2026-09-01', -1) === '2026-08-31'
      && su.addDays('2026-12-31', 1) === '2027-01-01'
      && su.getIsoWeekday('2026-08-31') === 1
      && su.getIsoWeekday('2026-09-06') === 7
      && su.getIsoWeekday('2026-02-30') === 0,
    '')

  // ── 2. 非截断周次计算 getRawWeekOfDate ──
  const start = '2026-08-31'
  const wStart = su.getRawWeekOfDate('2026-08-31', start)
  const wEndW1 = su.getRawWeekOfDate('2026-09-06', start)
  const wW2 = su.getRawWeekOfDate('2026-09-07', start)
  const wBefore0 = su.getRawWeekOfDate('2026-08-30', start)
  const wBeforeNeg = su.getRawWeekOfDate('2026-08-23', start)
  const wAfter20 = su.getRawWeekOfDate('2027-01-11', start)
  const wAfter25 = su.getRawWeekOfDate('2027-02-15', start)
  kit.ok('T3 getRawWeekOfDate 不截断（开学前 <= 0，结课后 > totalWeeks）',
    wStart === 1 && wEndW1 === 1 && wW2 === 2
      && wBefore0 === 0 && wBeforeNeg === -1
      && wAfter20 === 20 && wAfter25 === 25
      && su.getRawWeekOfDate('2026-09-07', '') === 0
      && su.getRawWeekOfDate('2026-02-30', start) === 0,
    'before=' + wBefore0 + ',' + wBeforeNeg + ' after=' + wAfter20 + ',' + wAfter25)

  // ── 3. buildDayTimeline 聚合、排序、重叠检测与实时此刻标记 ──
  const mySchedule = {
    startDate: '2026-08-31',
    totalWeeks: 19,
    courses: [
      {
        name: '高等数学',
        day: 1,
        sectionStart: 1,
        sectionEnd: 2,
        weeks: [1, 2, 3],
        weeksText: '1-3周',
        location: '主楼A-101',
        teacher: '张老师',
        type: '理论',
      },
      {
        name: '非本周课程',
        day: 1,
        sectionStart: 3,
        sectionEnd: 4,
        weeks: [1, 3],
        weeksText: '1,3周',
        location: '主楼B-202',
        teacher: '李老师',
        type: '理论',
      },
      {
        name: '越界节次测试',
        day: 1,
        sectionStart: 11,
        sectionEnd: 12,
        weeks: [2],
        weeksText: '2周',
        location: '操场',
        teacher: '王老师',
        type: '实践',
      },
    ],
    unscheduled: [
      { name: '实训A', weeksText: '２周', teacher: '赵老师', type: '实践' },
      { name: '实训B', weeksText: '１-３周', teacher: '钱老师', type: '实践' },
      { name: '实训C', weeksText: '待定通知', teacher: '孙老师', type: '实践' },
      { name: '非本周实训', weeksText: '５-６周', teacher: '周老师', type: '实践' },
    ],
  }
  const exams = [
    { courseName: '线性代数', examName: '期中考试', time: '2026-09-07 (10:00-12:00)', location: '教1-101', teacher: '陈老师' },
    { courseName: '大学英语口试', examName: '口试', date: '2026-09-07', time: '时间待定', location: '外语楼' },
    { courseName: '次日考试', examName: '期末', time: '2026-09-08 (09:00-11:00)', location: '教2-202' },
  ]
  const tempEvents = [
    { id: 'te1', date: '2026-09-07', time: '09:00', title: '交作业', location: '主楼', note: '', done: false },
    { id: 'te2', date: '2026-09-07', time: '10:00', title: '考前签到', location: '', note: '', done: false },
    { id: 'te3', date: '2026-09-07', time: '12:30', title: '午饭聚餐', location: '一食堂', note: '带校园卡', done: true },
  ]

  const tlToday = su.buildDayTimeline({
    dateStr: '2026-09-07',
    todayStr: '2026-09-07',
    nowMinutes: 11 * 60,
    mySchedule: mySchedule,
    exams: exams,
    tempEvents: tempEvents,
    compareMode: false,
    partnerSchedule: null,
  })

  const kinds = tlToday.nodes.map(function (n) { return n.kind + ':' + (n.title || n.label || '') })
  const te1Node = tlToday.nodes.find(function (n) { return n.id === 'te1' })
  const te2Node = tlToday.nodes.find(function (n) { return n.id === 'te2' })
  const te3Node = tlToday.nodes.find(function (n) { return n.id === 'te3' })
  const examNode = tlToday.nodes.find(function (n) { return n.kind === 'exam' && n.title === '线性代数' })
  let monoSorted = true
  for (let i = 1; i < tlToday.nodes.length; i++) {
    if (tlToday.nodes[i].startMin < tlToday.nodes[i - 1].startMin) monoSorted = false
  }

  const tlGap = su.buildDayTimeline({
    dateStr: '2026-09-07',
    todayStr: '2026-09-07',
    nowMinutes: 9 * 60 + 55,
    mySchedule: mySchedule,
    exams: exams,
    tempEvents: tempEvents,
    compareMode: false,
    partnerSchedule: null,
  })
  const gapNowNode = tlGap.nodes.find(function (n) { return n.kind === 'now' })

  kit.ok('T4 buildDayTimeline 聚合课程/考试/临时日程、进行中节点与间隙此刻线',
    tlToday.myRawWeek === 2
      && tlToday.weekday === 1
      && tlToday.nodes.length === 5
      && monoSorted
      && !!te1Node && te1Node.hasOverlap === true && te1Node.overlapText === '时段重叠' && te1Node.isPast === true
      && !!te2Node && te2Node.hasOverlap === true
      && !!te3Node && te3Node.hasOverlap === false && te3Node.timeStatus === 'upcoming'
      && tlToday.hasOngoing === true && tlToday.nowLineIndex === -1
      && !!examNode && examNode.isOngoing === true && examNode.progressPct === 50 && examNode.nowText === '11:00'
      && tlGap.hasOngoing === false && !!gapNowNode && gapNowNode.label === '此刻 09:55' && tlGap.nowLineIndex === 2
      && tlToday.unplacedExams.length === 1 && tlToday.unplacedExams[0].courseName === '大学英语口试'
      && !tlToday.nodes.some(function (n) { return n.title === '非本周课程' || n.title === '越界节次测试' }),
    'nodes=' + JSON.stringify(kinds))

  // 非今天不插入 now；空日即使为今天也不插入孤立此刻线
  const tlOtherDay = su.buildDayTimeline({
    dateStr: '2026-09-07',
    todayStr: '2026-09-08',
    nowMinutes: 660,
    mySchedule: mySchedule,
    exams: exams,
    tempEvents: tempEvents,
  })
  const tlEmptyToday = su.buildDayTimeline({
    dateStr: '2026-09-06',
    todayStr: '2026-09-06',
    nowMinutes: 660,
    mySchedule: mySchedule,
    exams: [],
    tempEvents: [],
  })
  kit.ok('T5 非今日不显示此刻线；空日不显示孤立此刻线',
    tlOtherDay.nowLineIndex === -1
      && !tlOtherDay.nodes.some(function (n) { return n.kind === 'now' })
      && tlEmptyToday.nodes.length === 0
      && tlEmptyToday.nowLineIndex === -1,
    'otherNow=' + tlOtherDay.nowLineIndex + ' emptyNodes=' + tlEmptyToday.nodes.length)

  // 未登录空课表态（mySchedule = null）
  let nullErr = null
  let tlNoLogin = null
  try {
    tlNoLogin = su.buildDayTimeline({
      dateStr: '2026-09-07',
      todayStr: '2026-09-07',
      nowMinutes: 600,
      mySchedule: null,
      exams: exams,
      tempEvents: [tempEvents[2]],
    })
  } catch (e) { nullErr = e }
  kit.ok('T6 mySchedule 为 null 时不报错且正常展示临时日程与考试',
    nullErr === null
      && tlNoLogin
      && tlNoLogin.myRawWeek === 0
      && tlNoLogin.unscheduledWeek.count === 0
      && tlNoLogin.nodes.some(function (n) { return n.kind === 'temp' && n.id === 'te3' })
      && tlNoLogin.nodes.some(function (n) { return n.kind === 'exam' && n.title === '线性代数' }),
    'err=' + (nullErr && nullErr.message))

  // 临时日程重叠检测：仅检测我方，不与好友课程触发重叠
  const partnerSched = {
    nickname: '小华',
    semester: { startDate: '2026-08-31', totalWeeks: 19, yearText: '2026-2027', term: 1 },
    courses: [
      { name: '好友物理实验', day: 1, sectionStart: 3, sectionEnd: 4, weeks: [2], location: '实验楼' },
    ],
  }
  const tlCompareOverlap = su.buildDayTimeline({
    dateStr: '2026-09-07',
    todayStr: '2026-09-08',
    nowMinutes: -1,
    mySchedule: mySchedule,
    exams: [],
    tempEvents: [
      { id: 'te_p', date: '2026-09-07', time: '10:30', title: '自习', location: '图书馆', note: '', done: false },
    ],
    compareMode: true,
    partnerSchedule: partnerSched,
  })
  const tePartnerTime = tlCompareOverlap.nodes.find(function (n) { return n.id === 'te_p' })
  const partnerNode = tlCompareOverlap.nodes.find(function (n) { return n.owner === 'partner' })
  kit.ok('T7 个人临时日程仅与我方课程/考试判重叠，不与好友课程冲突',
    !!partnerNode && partnerNode.ownerLabel === '小华'
      && !!tePartnerTime && tePartnerTime.hasOverlap === false && tePartnerTime.isPrivate === true,
    'hasOverlap=' + (tePartnerTime && tePartnerTime.hasOverlap))

  // ── 4. filterUnscheduledForWeek ──
  const unschedList = mySchedule.unscheduled.concat([{ name: '数组周次', weeksText: '', weeks: [2] }])
  const uOutBefore = su.filterUnscheduledForWeek(unschedList, 0, 19)
  const uOutAfter = su.filterUnscheduledForWeek(unschedList, 20, 19)
  const uWeek2 = su.filterUnscheduledForWeek(unschedList, 2, 19)
  const uWeek3 = su.filterUnscheduledForWeek(unschedList, 3, 19)
  kit.ok('T8 filterUnscheduledForWeek 周外早退、全角数字归一及无法解析保留',
    uOutBefore.count === 0 && uOutBefore.items.length === 0
      && uOutAfter.count === 0 && uOutAfter.items.length === 0
      && uWeek2.count === 4
      && uWeek2.items.every(function (x) { return x.weekMatched === true })
      && uWeek3.count === 2
      && uWeek3.items.some(function (x) { return x.name === '实训B' })
      && uWeek3.items.some(function (x) { return x.name === '实训C' }),
    'w2=' + uWeek2.count + ' w3=' + uWeek3.count)

  // ── 5. resolveScheduleTerm ──
  const multiTermData = {
    semester: { yearText: '2026-2027', term: 1, name: '2026-2027学年第1学期', startDate: '2026-08-31', totalWeeks: 19 },
    terms: [
      { key: '2025-2026-2', yearText: '2025-2026', term: 2, name: '旧学期', startDate: '', totalWeeks: 19, courses: [{ name: '旧课' }], unscheduled: [] },
      { key: '2026-2027-1', yearText: '2026-2027', term: 1, name: '2026-2027学年第1学期', startDate: '2026-08-31', totalWeeks: 20, courses: [{ name: '新课' }], unscheduled: [] },
    ],
  }
  const resolvedTerm = su.resolveScheduleTerm(multiTermData)
  kit.ok('T9 resolveScheduleTerm 命中当前学期 terms 条目',
    !!resolvedTerm && resolvedTerm.key === '2026-2027-1' && resolvedTerm.courses[0].name === '新课' && resolvedTerm.totalWeeks === 20,
    JSON.stringify(resolvedTerm && { key: resolvedTerm.key, totalWeeks: resolvedTerm.totalWeeks }))

  // ── 6. local_store.js 临时日程 CRUD ──
  const badDate = localStore.saveTempEvent('2026-02-30', { time: '09:00', title: '测试' })
  const badTime = localStore.saveTempEvent('2026-09-07', { time: '25:00', title: '测试' })
  const badTitle = localStore.saveTempEvent('2026-09-07', { time: '09:00', title: '   ' })
  const longTitle = localStore.saveTempEvent('2026-09-07', { time: '09:00', title: '一'.repeat(61) })
  const longLoc = localStore.saveTempEvent('2026-09-07', { time: '09:00', title: '测试', location: '地'.repeat(61) })
  const longNote = localStore.saveTempEvent('2026-09-07', { time: '09:00', title: '测试', note: '注'.repeat(201) })
  kit.ok('T10 validateTempEvent / saveTempEvent 校验日期/时间/标题/长度限制',
    !badDate.ok && !badTime.ok && !badTitle.ok && !longTitle.ok && !longLoc.ok && !longNote.ok,
    '')

  const s1 = localStore.saveTempEvent('2026-09-07', { time: '14:00', endTime: '15:30', title: '下午开会', location: '', note: '' })
  const s2 = localStore.saveTempEvent('2026-09-07', { time: '０８：３０', title: '早读', location: '图书馆', note: '带书' })
  const s3 = localStore.saveTempEvent('2026-09-07', { time: '11:30', title: '拿快递' })
  const badEndBefore = localStore.saveTempEvent('2026-09-07', { time: '14:00', endTime: '13:30', title: '无效结束' })
  const badEndEqual = localStore.saveTempEvent('2026-09-07', { time: '14:00', endTime: '14:00', title: '相等结束' })
  const badEndFmt = localStore.saveTempEvent('2026-09-07', { time: '14:00', endTime: '25:00', title: '越界结束' })
  const list07 = localStore.getTempEventsForDate('2026-09-07')
  const tlEndCheck = su.buildDayTimeline({
    dateStr: '2026-09-07',
    todayStr: '2026-09-08',
    nowMinutes: -1,
    mySchedule: mySchedule,
    exams: [],
    tempEvents: [
      { id: 'te_span_hit', date: '2026-09-07', time: '07:30', endTime: '08:30', title: '跨课前段', location: '', note: '', done: false },
      { id: 'te_span_miss', date: '2026-09-07', time: '14:00', endTime: '15:30', title: '无重叠段', location: '', note: '', done: false },
    ],
  })
  const spanHitNode = tlEndCheck.nodes.find(function (n) { return n.id === 'te_span_hit' })
  const spanMissNode = tlEndCheck.nodes.find(function (n) { return n.id === 'te_span_miss' })
  kit.ok('T11 新增临时日程按 time 升序排列且支持可选结束时间/地点/备注',
    s1.ok && s2.ok && s3.ok
      && !badEndBefore.ok && !badEndEqual.ok && !badEndFmt.ok
      && list07.length === 3
      && list07[0].time === '08:30' && list07[0].endTime === '' && list07[0].location === '图书馆' && list07[0].note === '带书'
      && list07[1].time === '11:30' && list07[1].location === ''
      && list07[2].time === '14:00' && list07[2].endTime === '15:30'
      && !!spanHitNode && spanHitNode.hasOverlap === true && spanHitNode.endTime === '08:30'
      && !!spanMissNode && spanMissNode.hasOverlap === false && spanMissNode.timeText === '14:00-15:30'
      && localStore.countTempEvents() === 3,
    'times=' + list07.map(function (x) { return x.time + (x.endTime ? '-' + x.endTime : '') }).join(','))

  // 编辑并跨日期移动
  const edited = localStore.saveTempEvent('2026-09-08', {
    id: s3.event.id,
    date: '2026-09-08',
    time: '12:15',
    title: '拿快递(改期)',
    location: '菜鸟驿站',
    note: '取件码',
  })
  const afterMove07 = localStore.getTempEventsForDate('2026-09-07')
  const afterMove08 = localStore.getTempEventsForDate('2026-09-08')
  kit.ok('T12 编辑临时日程并跨日期迁移时旧日移除新日落盘',
    edited.ok
      && edited.event.id === s3.event.id
      && afterMove07.length === 2
      && afterMove08.length === 1
      && afterMove08[0].title === '拿快递(改期)'
      && afterMove08[0].createdAt === s3.event.createdAt
      && localStore.countTempEvents() === 3,
    '')

  // toggle done
  const toggled1 = localStore.toggleTempEventDone('2026-09-08', s3.event.id)
  const toggled2 = localStore.toggleTempEventDone('2026-09-08', s3.event.id)
  const toggleMiss = localStore.toggleTempEventDone('2026-09-08', 'no_such_id')
  kit.ok('T13 toggleTempEventDone 正确切换 done 状态并持久化',
    !!toggled1 && toggled1.done === true
      && !!toggled2 && toggled2.done === false
      && toggleMiss === null,
    '')

  // delete & clearAll
  const delOk = localStore.deleteTempEvent('2026-09-08', s3.event.id)
  const delMiss = localStore.deleteTempEvent('2026-09-08', s3.event.id)
  const rawAfterDel = wxStub.getStorageSync(localStore.TEMP_EVENTS_KEY)
  kit.ok('T14 deleteTempEvent 删除后清理空日期桶且 count 准确',
    delOk === true && delMiss === false
      && !Object.prototype.hasOwnProperty.call(rawAfterDel, '2026-09-08')
      && localStore.countTempEvents() === 2,
    '')

  localStore.clearAllTempEvents()
  kit.ok('T15 clearAllTempEvents 清空全部临时日程',
    localStore.countTempEvents() === 0 && wxStub.getStorageSync(localStore.TEMP_EVENTS_KEY) === '',
    '')

  // 引导标记与自动比对标记
  const g0 = localStore.hasSeenV110Guide()
  localStore.markV110GuideShown()
  const g1 = localStore.hasSeenV110Guide()
  localStore.requestCompareAutoEnable()
  const a1 = localStore.consumeCompareAutoEnable()
  const a2 = localStore.consumeCompareAutoEnable()
  kit.ok('T16 v1.1.0 引导标记与 compareAutoEnable 一次性消费',
    g0 === false && g1 === true && a1 === true && a2 === false,
    '')

  if (prevWx === undefined) delete global.wx
  else global.wx = prevWx

  kit.finish('v1.1.0 今日时间轴与临时日程')
}

try {
  run()
} catch (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
}
