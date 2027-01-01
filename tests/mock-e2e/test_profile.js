'use strict'
/**
 * 独立测试：schedule.profile 提取 + sync.js 缓存合并/换号隔离/学分目标与进度缓存
 *
 * 覆盖：
 *  P. 两份 build.js 从 N255010 选课记录提取 profile={campus,major,grade,direction}
 *     - 全部字符串，缺失为空串；grade 取 njmc 中的四位入学年
 *     - 同字段多条记录矛盾时不猜测（置空）；不采集 xh/xm/sjhm/zjhm 等身份标识
 *  S. sync.js：落盘/重启还原、同账号合并（含旧版云函数无 profile 兼容）、
 *     换号清空手动学分目标与方案进度、同一账号保留、清缓存保留手动目标、
 *     fetchedAt（ISO 字符串）原样保留
 */
const path = require('path')
const fs = require('fs')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')
const createWxStub = require('./lib/wxstub.js').createWxStub

const mpBuild = require(paths.MP_BUILD)
const cfBuild = require(path.join(paths.CF_DIR, 'build.js'))
const sync = require(paths.SYNC_FILE)

const P1 = { campus: '湖光校区', major: '计算机科学与技术', grade: '2024', direction: '软件开发' }
const P2 = { campus: '海滨校区', major: '软件工程', grade: '2023', direction: '人工智能' }
const P3 = { campus: '湖光校区', major: '数据科学与大数据技术', grade: '2025', direction: '机器学习' }
const EMPTY = { campus: '', major: '', grade: '', direction: '' }
const TARGET_KEY = 'gxkCreditTargets'
const FORBIDDEN = ['xh', 'xm', 'sjhm', 'zjhm']
const FORBIDDEN_VALUES = ['202600000000', '测试同学', '13800000000', '000000000000000000']

function rec(over) {
  const base = {
    xnm: '2026', xnmc: '2026-2027', xqmc: '1',
    kcmc: '海洋生物学', kch: 'BIOL101', jxbmc: '生科2201班', xsmc: '理论',
    kclbmc: '专业基础课', xf: '3.0', jsxx: '测试教师/李老师/副教授',
    jxdd: '理学楼A101;理学楼A102', sksj: '星期一第1-2节{1-16周(单)};星期四第5-6节{1-16周(单)}',
    qsjsz: '1-16周(单)', jxbzc: '生物科学专业2201',
    xqhmc: '湖光校区', zymc: '计算机科学与技术', njmc: '2024级', zyfxmc: '软件开发',
    sjhm: '13800000000', zjhm: '000000000000000000', xh: '202600000000', xm: '测试同学',
  }
  const o = over || {}
  Object.keys(o).forEach(function (k) {
    if (o[k] === undefined) delete base[k]
    else base[k] = o[k]
  })
  return base
}

function sameProfile(actual, expected) {
  return kit.deepDiff(actual, expected, 'profile').length === 0
}

function readMock(name) {
  return JSON.parse(fs.readFileSync(path.join(paths.MOCKDATA, name), 'utf8'))
}

const wxStub = createWxStub({})
global.wx = wxStub

async function run() {
  kit.out('=== 测试 profile：画像提取 + 缓存合并/换号隔离 ===')

  // ───────── P. 两份 build.js 的 profile 提取 ─────────
  const s1 = mpBuild.buildSchedule([rec()])
  kit.ok('P1 当前学期选课记录提取四字段，grade 取四位入学年', sameProfile(s1.profile, P1), JSON.stringify(s1.profile))
  kit.ok('P1b profile 仅含 campus/major/grade/direction 四键且均为字符串',
    Object.keys(s1.profile).sort().join(',') === 'campus,direction,grade,major'
    && Object.keys(s1.profile).every(function (k) { return typeof s1.profile[k] === 'string' }),
    JSON.stringify(s1.profile))

  const s2 = mpBuild.buildSchedule([rec({ xqhmc: '  ', zymc: null, njmc: undefined, zyfxmc: {} })])
  kit.ok('P2 缺失/空白/非字符串字段统一为空串，且仍为字符串',
    sameProfile(s2.profile, EMPTY) && Object.keys(s2.profile).every(function (k) { return typeof s2.profile[k] === 'string' }),
    JSON.stringify(s2.profile))

  const s2b = mpBuild.buildSchedule([rec({ xqhmc: ' 湖光校区 ', zymc: ' 计算机科学与技术 ', njmc: ' 2024级 ', zyfxmc: ' 软件开发 ' })])
  kit.ok('P2b 字段首尾空白被裁剪', sameProfile(s2b.profile, P1), JSON.stringify(s2b.profile))

  const gradeCases = [
    ['2024级', '2024'], ['2024', '2024'], ['2024-2025学年', '2024'], ['2024级（本科）', '2024'],
    ['24级', ''], ['未知年级', ''], ['', ''], [null, ''],
  ]
  const badGrade = gradeCases.filter(function (c) {
    return mpBuild.buildSchedule([rec({ njmc: c[0] })]).profile.grade !== c[1]
  })
  kit.ok('P3 grade 只从 njmc 提取四位入学年，无法确定时为空', badGrade.length === 0, JSON.stringify(badGrade))

  const s4 = mpBuild.buildSchedule([rec(), rec({ xnmc: '2025-2026', xqmc: '2' })])
  kit.ok('P4 跨学期多条记录取值一致时保留画像', sameProfile(s4.profile, P1), JSON.stringify(s4.profile))

  const conflictAll = mpBuild.buildSchedule([rec(), rec({
    xqhmc: P2.campus, zymc: P2.major, njmc: P2.grade + '级', zyfxmc: P2.direction,
  })]).profile
  kit.ok('P5 各字段多条记录互相矛盾时一律置空，不投票/不取第一条', sameProfile(conflictAll, EMPTY), JSON.stringify(conflictAll))

  const partialConflict = mpBuild.buildSchedule([rec(), rec({ xqhmc: '海滨校区' })]).profile
  kit.ok('P5b 仅冲突字段置空，其余一致字段保留',
    partialConflict.campus === '' && partialConflict.major === P1.major
    && partialConflict.grade === P1.grade && partialConflict.direction === P1.direction,
    JSON.stringify(partialConflict))

  const gradeAgree = mpBuild.buildSchedule([rec({ njmc: '2024级' }), rec({ njmc: '2024' })]).profile
  const gradeConflict = mpBuild.buildSchedule([rec({ njmc: '2024级' }), rec({ njmc: '2023级' })]).profile
  kit.ok('P5c grade 以规范化后的四位年份判一致/矛盾',
    gradeAgree.grade === '2024' && gradeConflict.grade === '', JSON.stringify([gradeAgree.grade, gradeConflict.grade]))

  const identifiers = { xh: '2024-MOCK-STUDENT', xm: '别校同学', sjhm: 'mock-phone', zjhm: 'mock-document' }
  const idOnly = mpBuild.buildSchedule([rec(Object.assign({
    xqhmc: undefined, zymc: undefined, njmc: undefined, zyfxmc: undefined,
  }, identifiers))])
  const idJson = JSON.stringify(idOnly.profile)
  const leakedKeys = FORBIDDEN.filter(function (k) { return Object.prototype.hasOwnProperty.call(idOnly.profile, k) })
  const leakedVals = Object.values(identifiers).filter(function (v) { return idJson.indexOf(v) >= 0 })
  kit.ok('P6 不采集身份标识，也不从学号等字段推断入学年',
    sameProfile(idOnly.profile, EMPTY) && leakedKeys.length === 0 && leakedVals.length === 0 && idJson.indexOf('2024') < 0,
    'profile=' + idJson + ' leakedKeys=' + JSON.stringify(leakedKeys) + ' leakedVals=' + JSON.stringify(leakedVals))

  const rawPair = [rec({ xnmc: '2025-2026', xqmc: '2' }), rec()]
  const mpProfile = mpBuild.buildSchedule(rawPair).profile
  const cfProfile = cfBuild.buildSchedule(rawPair).profile
  const allProfile = mpBuild.buildAll(rawPair, null, []).schedule.profile
  const shellProfile = mpBuild.buildSchedule({ items: [rec()] }).profile
  kit.ok('P7 云端/前端两份 build.js 提取结果一致，buildAll 与 {items} 壳同样生效',
    kit.deepDiff(mpProfile, cfProfile, 'profile').length === 0 && sameProfile(mpProfile, P1)
    && sameProfile(allProfile, P1) && sameProfile(shellProfile, P1),
    JSON.stringify({ mp: mpProfile, cf: cfProfile, all: allProfile, shell: shellProfile }))

  const mockSchedule = mpBuild.buildSchedule(readMock('electives.json'))
  kit.ok('P8 旧离线样本无 zymc/njmc/zyfxmc 时仅取 campus，其余为空串',
    sameProfile(mockSchedule.profile, { campus: '湖光校区', major: '', grade: '', direction: '' }),
    JSON.stringify(mockSchedule.profile))
  kit.ok('P8b 离线样本全量 schedule 中不含 mock 身份字段的取值',
    FORBIDDEN_VALUES.every(function (v) {
      return JSON.stringify(mockSchedule).indexOf(v) < 0
    }), '')

  // ───────── S. sync.js 缓存/换号/目标/进度缓存 ─────────
  let built = mpBuild.buildAll([rec()], null, [])
  sync.clearLocalData()
  sync.saveLocalData(built)
  const disk = wxStub.getStorageSync('localData')
  const curKey = built.schedule.semester.yearText + '-' + built.schedule.semester.term
  const diskCur = (disk.schedule.terms || []).filter(function (t) { return t.key === curKey })[0]
  kit.ok('S1 落盘缓存保留 schedule.profile', sameProfile(disk.schedule.profile, P1), JSON.stringify(disk.schedule.profile))
  kit.ok('S1b 当前学期 term 去重后仍可从 profile 还原学生信息',
    !!diskCur && diskCur.sameCourses === true && !Object.prototype.hasOwnProperty.call(diskCur, 'courses') && !!disk.schedule.profile,
    JSON.stringify(diskCur && Object.keys(diskCur)))
  sync.invalidateLocalData()
  const loaded = sync.loadLocalData()
  kit.ok('S1c 重启后 loadLocalData 还原 profile 与当前学期课程',
    !!loaded && sameProfile(loaded.schedule.profile, P1) && loaded.schedule.courses.length === 2
    && (loaded.schedule.terms || []).some(function (t) { return t.key === curKey && t.courses && t.courses.length === 2 }),
    JSON.stringify(loaded && loaded.schedule.profile))

  const newBuilt = mpBuild.buildAll([rec({ xqhmc: P2.campus, zymc: P2.major, njmc: P2.grade + '级', zyfxmc: P2.direction })], null, [])
  sync.clearLocalData()
  sync.saveLocalData(mpBuild.buildAll([rec({ xnmc: '2025-2026', xqmc: '2' }), rec()], null, []))
  sync.invalidateLocalData()
  const existing = sync.loadLocalData()
  const merged = sync.mergeLocalData(existing, { schedule: newBuilt.schedule }, 'current')
  kit.ok('S2 同账号合并以新 profile 为准，同时保留历史学期', sameProfile(merged.schedule.profile, P2) && merged.schedule.terms.length >= 2,
    JSON.stringify(merged.schedule.profile) + ' terms=' + merged.schedule.terms.length)

  const legacySchedule = JSON.parse(JSON.stringify(newBuilt.schedule))
  delete legacySchedule.profile
  const mergedLegacy = sync.mergeLocalData(existing, { schedule: legacySchedule }, 'current')
  const mergedLegacyFull = sync.mergeLocalData(existing, { schedule: legacySchedule }, 'full')
  kit.ok('S3 新结果未携带 profile（旧版云函数）时同账号沿用旧画像',
    sameProfile(mergedLegacy.schedule.profile, P1) && sameProfile(mergedLegacyFull.schedule.profile, P1),
    JSON.stringify([mergedLegacy.schedule.profile, mergedLegacyFull.schedule.profile]))

  const emptyProfileSchedule = JSON.parse(JSON.stringify(newBuilt.schedule))
  emptyProfileSchedule.profile = { campus: '', major: '', grade: '', direction: '' }
  const mergedEmpty = sync.mergeLocalData(existing, { schedule: emptyProfileSchedule }, 'current')
  kit.ok('S3b 新结果显式给出矛盾置空画像时不回填旧值', sameProfile(mergedEmpty.schedule.profile, EMPTY),
    JSON.stringify(mergedEmpty.schedule.profile))

  sync.clearLocalData()
  sync.saveLocalData(mpBuild.buildAll([rec()], null, []))
  const saved = sync.saveCloudResult({ code: 0, data: { schedule: legacySchedule } }, 'current', false, true)
  kit.ok('S3c saveCloudResult 同账号旧版响应不丢 profile',
    saved.ok && sameProfile(saved.data.schedule.profile, P1), JSON.stringify(saved.ok && saved.data.schedule.profile))

  // 换号：先放好旧账号画像 + 手动学分目标 + 方案进度缓存 + 会话票据
  function seedAccount() {
    sync.clearLocalData()
    sync.saveLocalData(mpBuild.buildAll([rec()], null, []))
    wxStub.setStorageSync(TARGET_KEY, { totalTarget: 50, gradTotalTarget: 120, modules: { '艺术类': 2 }, updatedAt: 123 })
    wxStub.setStorageSync(sync.CREDIT_PROGRESS_KEY, {
      source: 'N255076', requiredTotal: 120, earnedTotal: 60, fetchedAt: '2026-12-01T00:00:00.000Z',
    })
    sync.saveSessionTicket('old-ticket')
  }

  seedAccount()
  wxStub.showActionSheet = function (opt) { opt.success({ tapIndex: 1 }) }
  wxStub.showModal = function (opt) { opt.success({ confirm: true }) }
  const switched = await sync.saveManualResult({ code: 0, data: { schedule: newBuilt.schedule } }, 'current')
  const switchedLocal = sync.loadLocalData()
  const switchedJson = JSON.stringify(switchedLocal || {})
  kit.ok('S4 换号成功写入新账号课表与画像', !!switched && switched.ok && sameProfile(switchedLocal.schedule.profile, P2),
    JSON.stringify(switched && switchedLocal && switchedLocal.schedule.profile))
  kit.ok('S4b 换号清空手动学分目标与方案进度缓存，并清除旧会话票据',
    wxStub.getStorageSync(TARGET_KEY) === '' && wxStub.getStorageSync(sync.CREDIT_PROGRESS_KEY) === ''
    && wxStub.getStorageSync(sync.SESSION_TICKET_KEY) === '',
    JSON.stringify([wxStub.getStorageSync(TARGET_KEY), wxStub.getStorageSync(sync.CREDIT_PROGRESS_KEY), wxStub.getStorageSync(sync.SESSION_TICKET_KEY)]))
  kit.ok('S4c 换号后旧账号画像不残留', switchedJson.indexOf(P1.campus) < 0 && switchedJson.indexOf(P1.major) < 0
    && switchedJson.indexOf(P1.grade) < 0 && switchedJson.indexOf(P1.direction) < 0, '')

  // 同一账号：保留手动目标与进度缓存，仅更新画像
  seedAccount()
  wxStub.showActionSheet = function (opt) { opt.success({ tapIndex: 0 }) }
  const sameAccount = await sync.saveManualResult({
    code: 0,
    data: { schedule: mpBuild.buildSchedule([rec({ xqhmc: P3.campus, zymc: P3.major, njmc: P3.grade + '级', zyfxmc: P3.direction })]) },
  }, 'current')
  const sameLocal = sync.loadLocalData()
  const keptTarget = wxStub.getStorageSync(TARGET_KEY)
  const keptCp = wxStub.getStorageSync(sync.CREDIT_PROGRESS_KEY)
  kit.ok('S5 同一账号保留手动学分目标与方案进度缓存', !!sameAccount && sameAccount.ok
    && !!keptTarget && keptTarget.totalTarget === 50 && !!keptCp && keptCp.fetchedAt === '2026-12-01T00:00:00.000Z',
    JSON.stringify({ target: keptTarget, cp: keptCp && keptCp.fetchedAt }))
  kit.ok('S5b 同一账号画像仍更新为新结果', sameProfile(sameLocal.schedule.profile, P3), JSON.stringify(sameLocal.schedule.profile))

  // 清缓存：清课表/进度缓存，但保留手动学分目标
  sync.clearLocalData()
  kit.ok('S6 清缓存清除课表/方案进度，但保留手动学分目标',
    wxStub.getStorageSync(sync.LOCAL_KEY) === '' && wxStub.getStorageSync(sync.CREDIT_PROGRESS_KEY) === ''
    && !!wxStub.getStorageSync(TARGET_KEY) && wxStub.getStorageSync(TARGET_KEY).totalTarget === 50,
    JSON.stringify({ target: wxStub.getStorageSync(TARGET_KEY), cp: wxStub.getStorageSync(sync.CREDIT_PROGRESS_KEY) }))

  // 换号且新结果没有 profile：不得沿用旧画像
  seedAccount()
  wxStub.showActionSheet = function (opt) { opt.success({ tapIndex: 1 }) }
  wxStub.showModal = function (opt) { opt.success({ confirm: true }) }
  const noProfileSchedule = JSON.parse(JSON.stringify(newBuilt.schedule))
  delete noProfileSchedule.profile
  const switchedNoProfile = await sync.saveManualResult({ code: 0, data: { schedule: noProfileSchedule } }, 'current')
  const noProfileLocal = sync.loadLocalData()
  kit.ok('S7 换号且新结果无 profile 时不带入旧账号画像',
    !!switchedNoProfile && switchedNoProfile.ok && !!noProfileLocal
    && noProfileLocal.schedule.profile === undefined
    && JSON.stringify(noProfileLocal).indexOf(P1.major) < 0,
    JSON.stringify(noProfileLocal && noProfileLocal.schedule.profile))

  // fetchedAt：parsers.js 产出 ISO 字符串，sync 原样保存/读取/拉取
  const ISO1 = '2026-12-20T01:02:03.000Z'
  const ISO2 = '2026-12-31T04:05:06.000Z'
  sync.saveCreditProgress({ source: 'N255076', requiredTotal: 160, earnedTotal: 80, fetchedAt: ISO1 })
  const cpStored = sync.loadCreditProgress()
  kit.ok('S8 saveCreditProgress/loadCreditProgress 原样保留 fetchedAt ISO 字符串',
    !!cpStored && cpStored.fetchedAt === ISO1 && typeof cpStored.fetchedAt === 'string',
    JSON.stringify(cpStored && cpStored.fetchedAt))

  sync.saveSessionTicket('ticket-1')
  let fetchReq = null
  wxStub.cloud = {
    callFunction: function (o) {
      fetchReq = o.data
      return Promise.resolve({
        result: {
          code: 0,
          data: {
            creditProgress: { source: 'N255076', requiredTotal: 160, earnedTotal: 80, fetchedAt: ISO2 },
            sessionTicket: 'ticket-2',
          },
        },
      })
    },
  }
  const fetched = await sync.fetchCreditProgressViaTicket()
  const cpAfter = sync.loadCreditProgress()
  kit.ok('S8b fetchCreditProgressViaTicket 落盘不覆盖 exported fetchedAt（保持 ISO 字符串）',
    !!fetched && fetched.ok === true && fetchReq && fetchReq.scope === 'creditProgress'
    && !!cpAfter && cpAfter.fetchedAt === ISO2 && typeof cpAfter.fetchedAt === 'string',
    JSON.stringify({ req: fetchReq, fetchedAt: cpAfter && cpAfter.fetchedAt, ok: fetched && fetched.ok }))

  kit.finish('测试 profile：画像提取、缓存合并与换号隔离')
}

run().catch(function (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})
