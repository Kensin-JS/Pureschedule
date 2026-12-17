'use strict'
/**
 * 测试 1：云函数 getSchedule 主链路（全部 HTTP 被本地 axios 桩拦截，绝不联网）
 * 覆盖：正常同步 / 学期过滤 / 隐私字段 / 密码不外泄 / cheerio 降级路径 / 三种错误路径
 */
const path = require('path')
const fs = require('fs')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')

// 本脚本专门跑「cheerio 缺失 -> 正则降级」路径（模拟显式启用但找不到可选依赖）
process.env.KB_MOCK_CHEERIO = 'off'

// ── 先捕获 console 输出（用于验证密码不外泄 + cheerio 降级提示）──
const captured = []
;['log', 'warn', 'error', 'info'].forEach(function (level) {
  const orig = console[level].bind(console)
  console[level] = function () {
    const line = level + ': ' + Array.prototype.map.call(arguments, function (a) {
      return typeof a === 'string' ? a : JSON.stringify(a)
    }).join(' ')
    captured.push(line)
    orig.apply(null, arguments)
  }
})

const CF_DIR = paths.CF_DIR
const OUT = paths.OUT_DIR
process.env.KB_USE_CHEERIO = '1'
const cf = require(path.join(CF_DIR, 'index.js'))
const axiosStub = require('axios')

const FAKE_USER = '202600000000'
const FAKE_PWD = 'MockPass!2026'
const WRONG_PWD = 'WrongPwd!9999'
const FORBIDDEN_KEYS = ['sjhm', 'zjhm', 'xh', 'xm']

function resetEnv() {
  delete process.env.KB_MOCK_FORCE_LOGIN_FAIL
  delete process.env.KB_MOCK_FAULT
  delete process.env.KB_MOCK_TERM_BAD
}

async function run() {
  kit.out('=== 测试 1：云函数 getSchedule ===')
  kit.info('axios 桩来源: ' + require.resolve('axios'))
  kit.info('cheerio 可用? ' + (function () { try { require.resolve('cheerio'); return 'yes(异常!)' } catch (e) { return 'no -> 走正则降级路径' } })())

  // ───────── 场景 1：正常同步 ─────────
  resetEnv()
  const mark = axiosStub.__reqLog.length
  const res = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  if (!res.data) res.data = {}
  const log1 = axiosStub.__reqLog.slice(mark)
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(path.join(OUT, 'cloudfn-regex.json'), JSON.stringify(res.data, null, 2))

  kit.ok('S1.1 返回 code===0', res.code === 0, '实际 code=' + res.code + ' msg=' + res.msg)
  kit.ok('S1.2 返回 msg===\'success\'', res.msg === 'success', '实际 msg=' + JSON.stringify(res.msg))
  // 新契约：成功返回恒含 6 键 —— 四类数据键(schedule/grades/gxk/exams) + degraded + sessionTicket
  kit.ok('S1.3 data 含四类数据键 + degraded + sessionTicket',
    Object.keys(res.data || {}).sort().join(',') === 'degraded,exams,grades,gxk,schedule,sessionTicket',
    '实际=' + Object.keys(res.data || {}).sort().join(','))
  kit.ok('S1.3b degraded 恒存在且类型为 {grades:boolean, exams:boolean}',
    !!(res.data && res.data.degraded && typeof res.data.degraded === 'object' && !Array.isArray(res.data.degraded)
      && typeof res.data.degraded.grades === 'boolean' && typeof res.data.degraded.exams === 'boolean'
      && Object.keys(res.data.degraded).sort().join(',') === 'exams,grades'),
    '实际=' + JSON.stringify(res.data && res.data.degraded))
  kit.ok('S1.4 data.schedule.courses 是非空数组',
    !!(res.data && res.data.schedule && Array.isArray(res.data.schedule.courses) && res.data.schedule.courses.length > 0),
    '实际条数=' + (res.data.schedule.courses ? res.data.schedule.courses.length : 'n/a'))

  // 学期过滤：mock 喂了 4 条本学期 + 2 条其它学期 + 1 条无学期
  const codes = res.data.schedule.courses.map(function (c) { return c.courseCode })
  kit.ok('S1.5 本学期课表条数=4 (A拆2段+B+D)', codes.length === 4, '实际=' + codes.length + ' 明细=' + JSON.stringify(codes))
  kit.ok('S1.6 过滤掉 2025-2026 学期 (OLD101)', codes.indexOf('OLD101') < 0, 'codes=' + JSON.stringify(codes))
  kit.ok('S1.7 过滤掉 2026-2027 第2学期 (NEXT101)', codes.indexOf('NEXT101') < 0, 'codes=' + JSON.stringify(codes))
  kit.ok('S1.8 过滤掉 无学期归属 (NONE101)', codes.indexOf('NONE101') < 0, 'codes=' + JSON.stringify(codes))
  kit.ok('S1.9 无固定时段课进 unscheduled', res.data.schedule.unscheduled.length === 1,
    '实际=' + res.data.schedule.unscheduled.length + ' 课程=' + JSON.stringify(res.data.schedule.unscheduled.map(function (u) { return u.courseCode })))
  const terms1 = res.data.schedule.terms || []
  const termKeys1 = terms1.map(function (t) { return t.key })
  kit.ok('S1.9b schedule.terms 含全部三个学期分组（2026-2027-2 / 2026-2027-1 / 2025-2026-2 倒序）',
    JSON.stringify(termKeys1) === JSON.stringify(['2026-2027-2', '2026-2027-1', '2025-2026-2']),
    '实际=' + JSON.stringify(termKeys1))
  const curTerm1 = terms1.filter(function (t) { return t.key === '2026-2027-1' })[0]
  kit.ok('S1.9c schedule.terms 中当前学期课表条数与顶层 courses 一致（4 条）',
    !!curTerm1 && curTerm1.courses.length === 4 && curTerm1.unscheduled.length === 1,
    '实际=' + JSON.stringify(curTerm1 ? { c: curTerm1.courses.length, u: curTerm1.unscheduled.length } : null))
  kit.ok('S1.10 semester 常量为 2026-2027 第1学期',
    res.data.schedule.semester.yearText === '2026-2027' && res.data.schedule.semester.term === 1,
    '实际=' + JSON.stringify(res.data.schedule.semester))
  // N2154 学期信息端点接入：真实学期起始日/总周数来自接口，source 标记来源
  kit.ok('S1.10b N2154 真实值覆盖内置常量(startDate=2026-08-31/totalWeeks=20)',
    res.data.schedule.semester.startDate === '2026-08-31' && res.data.schedule.semester.totalWeeks === 20,
    '实际=' + JSON.stringify(res.data.schedule.semester))
  kit.ok("S1.10c semester.source==='N2154'",
    res.data.schedule.semester.source === 'N2154',
    '实际=' + JSON.stringify(res.data.schedule.semester.source))
  kit.ok('S1.11 gxk 非空', res.data.gxk.courses.length > 0, '实际=' + res.data.gxk.courses.length)
  kit.ok('S1.12 grades 非空', res.data.grades.courses.length > 0, '实际=' + res.data.grades.courses.length)
  kit.ok('S1.13 exams 非空', res.data.exams.exams.length > 0, '实际=' + res.data.exams.exams.length)

  // 隐私断言
  const keyMap = kit.collectKeys(res.data)
  const leaked = FORBIDDEN_KEYS.filter(function (k) { return keyMap[k] })
  kit.ok('S1.14 输出结构里没有 sjhm/zjhm/xh/xm 键', leaked.length === 0,
    '泄漏键=' + JSON.stringify(leaked) + (leaked.length ? ' 位置=' + JSON.stringify(keyMap[leaked[0]]) : ''))
  const rawDataNoTicket = Object.assign({}, res.data, { sessionTicket: '<TICKET>' })
  const rawJson = JSON.stringify(rawDataNoTicket)
  const rawHit = FORBIDDEN_KEYS.filter(function (k) { return rawJson.indexOf(k) >= 0 })
  kit.ok('S1.15 输出 JSON 原始串里搜不到 sjhm/zjhm/xh/xm', rawHit.length === 0, '命中=' + JSON.stringify(rawHit))
  kit.ok('S1.16 输出里没有手机号/学号/姓名占位串',
    rawJson.indexOf('13800000000') < 0 && rawJson.indexOf('202600000000') < 0 && rawJson.indexOf('测试同学') < 0,
    '手机号命中=' + (rawJson.indexOf('13800000000') >= 0) + ' 学号命中=' + (rawJson.indexOf('202600000000') >= 0))

  // 密码不外泄
  kit.ok('S1.17 返回值里没有明文密码', JSON.stringify(res).indexOf(FAKE_PWD) < 0, '')
  const capHasPwd = captured.some(function (l) { return l.indexOf(FAKE_PWD) >= 0 })
  kit.ok('S1.18 console 输出里没有明文密码', !capHasPwd, '命中行数=' + captured.filter(function (l) { return l.indexOf(FAKE_PWD) >= 0 }).length)

  // 降级路径证据
  const cheerioWarn = captured.filter(function (l) { return l.indexOf('cheerio') >= 0 })
  kit.ok('S1.19 cheerio 缺失并走了正则降级路径', cheerioWarn.length > 0, '证据: ' + (cheerioWarn[0] || '(无)').slice(0, 110))
  kit.info('已导出正则路径结果 -> out/cloudfn-regex.json')

  // mock 链路证据
  kit.info('--- mock HTTP 请求链 ---')
  log1.forEach(function (r, i) { kit.info('#' + i + ' ' + r.method + ' ' + r.url.slice(0, 96) + ' -> ' + r.status + (r.referer ? ' referer=' + r.referer : '') + (r.hasSessionCookie ? ' [session cookie ✓]' : '')) })
  const dataCalls = log1.filter(function (r) {
    return r.url.indexOf('/https://jw.gdou.edu.cn/') >= 0
      && !/\/https:\/\/jw\.gdou\.edu\.cn\/?$/.test(r.url)
      && r.url.indexOf('/cjcx/cjcx_cxCjxqGjh.html') < 0
  })
  const detailCalls = log1.filter(function (r) {
    return r.url.indexOf('/cjcx/cjcx_cxCjxqGjh.html') >= 0
  })
  const countBy = function (kw) {
    return dataCalls.filter(function (r) { return r.url.indexOf(kw) >= 0 }).length
  }
  const nElectives = countBy('N255010')
  const nGrades = countBy('N305005')
  const nExams = countBy('N358105')
  const nTerm = countBy('N2154')
  kit.ok('S1.20 成绩(N305005)=1、考试(N358105)=1、N2154=1、选课记录(N255010) 为 1~2 次',
    nGrades === 1 && nExams === 1 && nTerm === 1 && (nElectives === 1 || nElectives === 2) && dataCalls.length === nGrades + nExams + nTerm + nElectives,
    '实际=' + JSON.stringify({ total: dataCalls.length, N255010: nElectives, N305005: nGrades, N358105: nExams, N2154: nTerm }))
  const parsedDetail = cf._internal.parseGradeDetailHtml('<table><tr><th>成绩分项</th><th>成绩分项比例</th><th>成绩</th></tr><tr><td>【平时】</td><td>50%</td><td>85</td></tr><tr><td>【期末】</td><td>50%</td><td>53</td></tr><tr><td>【总评】</td><td>&nbsp;</td><td>69</td></tr></table>')
  kit.ok('S1.20b parseGradeDetailHtml 正确解析 平时/期末/总评 三行',
    parsedDetail.length === 3
      && parsedDetail[0].name === '平时' && parsedDetail[0].ratio === '50%' && parsedDetail[0].score === '85'
      && parsedDetail[1].name === '期末' && parsedDetail[1].ratio === '50%' && parsedDetail[1].score === '53'
      && parsedDetail[2].name === '总评' && parsedDetail[2].score === '69',
    '实际=' + JSON.stringify(parsedDetail))
  const withDetails = (res.data.grades.courses || []).filter(function (c) { return Array.isArray(c.details) && c.details.length > 0 })
  kit.ok('S1.20c grades.courses 含平时/期末分项 details（平时 50% 85 / 期末 50% 53）',
    withDetails.length >= 1
      && withDetails[0].details.some(function (d) { return d.name === '平时' && d.ratio === '50%' && d.score === '85' })
      && withDetails[0].details.some(function (d) { return d.name === '期末' && d.ratio === '50%' && d.score === '53' }),
    '实际=' + JSON.stringify(withDetails.map(function (c) { return c.details })))
  kit.ok('S1.20d 成绩明细端点请求均带 Referer=https://wfw.gdou.edu.cn/ 与会话 cookie',
    detailCalls.length >= 1 && detailCalls.every(function (r) { return r.referer === 'https://wfw.gdou.edu.cn/' && r.hasSessionCookie === true }),
    '实际次数=' + detailCalls.length)
  kit.ok('S1.20e 返回值不含 xh_id 等隐私字段',
    rawJson.indexOf('xh_id') < 0 && !keyMap.xh_id,
    'xh_id 命中=' + (rawJson.indexOf('xh_id') >= 0))
  const dataReferers = dataCalls.map(function (r) { return r.referer }).filter(Boolean)
  kit.ok('S1.21 数据端点非空 Referer 均为 https://wfw.gdou.edu.cn/',
    dataReferers.length === dataCalls.length && dataReferers.length >= 4 && dataReferers.every(function (ref) { return ref === 'https://wfw.gdou.edu.cn/' }),
    '实际=' + JSON.stringify(dataCalls.map(function (r) { return r.referer })))
  kit.ok('S1.22 数据端点都带上了 WFWSESSID 会话 cookie',
    dataCalls.length >= 4 && dataCalls.every(function (r) { return r.hasSessionCookie === true }),
    '实际=' + JSON.stringify(dataCalls.map(function (r) { return r.hasSessionCookie })))
  const termCall = log1.filter(function (r) { return r.url.indexOf('/kbcx/xskbcxZccx_cxZcByXnxq.html') >= 0 })
  kit.ok('S1.22b N2154 学期端点请求体 xnm=2026&xqm=3',
    termCall.length === 1 && String(termCall[0].body || '') === 'xnm=2026&xqm=3',
    '实际=' + JSON.stringify(termCall.map(function (r) { return r.body })))
  const loginGet = log1.filter(function (r) { return r.method === 'GET' && r.url.indexOf('/authserver/login?type=userNameLogin') >= 0 })
  const loginPost = log1.filter(function (r) { return r.method === 'POST' && r.url.indexOf('/authserver/login') >= 0 })
  kit.ok('S1.23 CAS 登录页 GET 一次', loginGet.length === 1, '实际=' + loginGet.length)
  kit.ok('S1.24 CAS 登录 POST 一次且返回 302', loginPost.length === 1 && loginPost[0].status === 302, '实际=' + JSON.stringify(loginPost.map(function (r) { return r.status })))
  const loginBody = loginPost.length ? String(loginPost[0].body || '') : ''
  kit.ok('S1.25 登录表单字段由登录页解析而来',
    loginBody.indexOf('username=202600000000') >= 0 && loginBody.indexOf('pwdEncryptSalt=MOCKSALT12345678') >= 0 && loginBody.indexOf('execution=e1s1') >= 0 && loginBody.indexOf('lt=LT-MOCK-0001') >= 0,
    'body=' + loginBody.replace(/password=[^&]*/g, 'password=<enc>'))
  kit.ok('S1.26 登录 POST 发送了加密后的密码(非明文)',
    /password=[^&]*/.test(loginBody) && loginBody.indexOf('password=' + FAKE_PWD) < 0, 'password 段=' + (loginBody.match(/password=[^&]*/) || [''])[0].slice(0, 40) + '...')
  const landing = log1.filter(function (r) { return r.url.indexOf('/casclient/accept') >= 0 })
  kit.ok('S1.27 手动跟 302 到落地页(200 非登录表单)', landing.length === 1 && landing[0].status === 200, '实际=' + JSON.stringify(landing.map(function (r) { return r.status })))

  // ───────── 场景 2：错误密码 ─────────
  process.env.KB_MOCK_FORCE_LOGIN_FAIL = '1'
  const capMark2 = captured.length
  const res2 = await cf.main({ action: 'sync', username: FAKE_USER, password: WRONG_PWD })
  if (!res2.data) res2.data = {}
  kit.ok('S2.1 错误密码返回 code===-1', res2.code === -1, '实际 code=' + res2.code)
  kit.ok('S2.2 错误密码 msg 含 CAS 报错(正则降级路径提取)', res2.msg.indexOf('用户名或者密码有误') >= 0, '实际 msg=' + JSON.stringify(res2.msg))
  kit.ok('S2.3 错误密码 msg 不含明文密码', res2.msg.indexOf(WRONG_PWD) < 0, '实际 msg=' + JSON.stringify(res2.msg))
  kit.ok('S2.4 错误密码返回值不含明文密码', JSON.stringify(res2).indexOf(WRONG_PWD) < 0, '')
  const capHasWrong = captured.slice(capMark2).some(function (l) { return l.indexOf(WRONG_PWD) >= 0 })
  kit.ok('S2.5 错误密码 console 输出不含明文密码', !capHasWrong, '')
  resetEnv()

  // ───────── 场景 3：课表源(选课记录) 500 ─────────
  process.env.KB_MOCK_FAULT = 'electives'
  const res3 = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  kit.ok('S3.1 课表源 500 -> code===-1', res3.code === -1, '实际 code=' + res3.code)
  kit.ok('S3.2 课表源 500 -> msg 说明是选课记录失败', res3.msg.indexOf('选课记录（课表源）抓取失败') >= 0, '实际 msg=' + JSON.stringify(res3.msg))
  kit.ok('S3.3 课表源 500 -> msg 带上 HTTP 状态码', res3.msg.indexOf('500') >= 0, '实际 msg=' + JSON.stringify(res3.msg))
  kit.ok('S3.4 课表源 500 -> 不返回任何 data', !res3.data, '实际=' + JSON.stringify(res3.data))

  // ───────── 场景 4：成绩 500 → 降级为空 ─────────
  process.env.KB_MOCK_FAULT = 'grades'
  const res4 = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  if (!res4.data) res4.data = {}
  kit.ok('S4.1 成绩 500 -> 整体仍成功 code===0', res4.code === 0, '实际 code=' + res4.code + ' msg=' + res4.msg)
  kit.ok('S4.2 成绩 500 -> 课表仍完整(4条)', res4.data.schedule.courses.length === 4, '实际=' + res4.data.schedule.courses.length)
  // 新契约：抓取失败的端点降级为 null（不是空结构）——空结构是 truthy，前端会误当成「有数据」
  kit.ok('S4.3 成绩 500 -> grades 降级为 null', res4.data.grades === null, '实际=' + JSON.stringify(res4.data.grades))
  kit.ok('S4.4 成绩 500 -> gxk 随之降级为 null', res4.data.gxk === null, '实际=' + JSON.stringify(res4.data.gxk))
  kit.ok('S4.4b 成绩 500 -> degraded.grades===true 且 degraded.exams===false',
    !!res4.data.degraded && res4.data.degraded.grades === true && res4.data.degraded.exams === false,
    '实际=' + JSON.stringify(res4.data.degraded))
  kit.ok('S4.5 成绩 500 -> exams 不受影响(3条)', res4.data.exams.exams.length === 3, '实际=' + res4.data.exams.exams.length)

  // ───────── 场景 5：考试 500 → 降级为空 ─────────
  process.env.KB_MOCK_FAULT = 'exams'
  const res5 = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  if (!res5.data) res5.data = {}
  kit.ok('S5.1 考试 500 -> 整体仍成功 code===0', res5.code === 0, '实际 code=' + res5.code + ' msg=' + res5.msg)
  kit.ok('S5.2 考试 500 -> 课表仍完整(4条)', res5.data.schedule.courses.length === 4, '实际=' + res5.data.schedule.courses.length)
  kit.ok('S5.3 考试 500 -> exams 降级为 null', res5.data.exams === null, '实际=' + JSON.stringify(res5.data.exams))
  kit.ok('S5.3b 考试 500 -> degraded.exams===true 且 degraded.grades===false',
    !!res5.data.degraded && res5.data.degraded.exams === true && res5.data.degraded.grades === false,
    '实际=' + JSON.stringify(res5.data.degraded))
  kit.ok('S5.4 考试 500 -> grades 不受影响(3条)', res5.data.grades.courses.length === 3, '实际=' + res5.data.grades.courses.length)
  resetEnv()

  // ───────── 场景 6：参数校验 ─────────
  const res6 = await cf.main({ action: 'sync' })
  kit.ok('S6.1 缺账号密码 -> code===-1 且给出可操作提示',
    res6.code === -1 && res6.msg.indexOf('缺少账号密码') >= 0, '实际=' + JSON.stringify(res6))
  const res7 = await cf.main({ action: 'unknown' })
  kit.ok('S6.2 不支持的操作 -> code===-1', res7.code === -1 && res7.msg.indexOf('不支持的操作') >= 0, '实际=' + JSON.stringify(res7))

  // ───────── 场景 7：教务学期字段格式变化（硬编码 SEMESTER 常量的失效点）─────────
  // 本轮修复：学期过滤由「严格相等」改成「前缀锚定」(build.js isCurrentTerm)，
  // 所以 "2026-2027学年" 这类带后缀写法**不再**被全量过滤
  // （原断言写的是旧 bug，本轮反转为回归护栏）。
  process.env.KB_MOCK_XNMC_FORMAT = '学年'
  const res8 = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  kit.ok('S7.1 教务 xnmc 变成 "2026-2027学年" -> 前缀锚定仍命中本学期 -> code===0', res8.code === 0, '实际 code=' + res8.code + ' msg=' + JSON.stringify(res8.msg))
  kit.ok('S7.2 该场景课表条数仍=4（未被过滤掉）', !!res8.data && res8.data.schedule.courses.length === 4,
    '实际=' + (res8.data && res8.data.schedule ? res8.data.schedule.courses.length : 'n/a'))
  kit.ok('S7.3 该场景 unscheduled 仍=1', !!res8.data && res8.data.schedule.unscheduled.length === 1,
    '实际=' + (res8.data && res8.data.schedule ? res8.data.schedule.unscheduled.length : 'n/a'))
  delete process.env.KB_MOCK_XNMC_FORMAT

  // ───────── 场景 8：教务真的换了学年（全部记录都不命中当前学期）→ 整体失败 ─────────
  process.env.KB_MOCK_XNMC_OVERRIDE = '2025-2026'
  const res9 = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  kit.ok('S8.1 全部记录学年=2025-2026 -> 课表全被过滤 -> code===-1', res9.code === -1, '实际 code=' + res9.code)
  kit.ok('S8.2 无课时提示核实排课，无需手工改代码', res9.msg.includes('本学期是否已排课') && !res9.msg.includes('SEMESTER'), '实际 msg=' + JSON.stringify(res9.msg))
  kit.ok('S8.3 报错文案带条数便于排查', /选课记录 \d+ 条/.test(res9.msg), '实际 msg=' + JSON.stringify(res9.msg))
  kit.ok('S8.4 整体失败 -> 不返回 data / 不返回 degraded', !res9.data && !res9.degraded,
    'data=' + JSON.stringify(res9.data) + ' degraded=' + JSON.stringify(res9.degraded))
  delete process.env.KB_MOCK_XNMC_OVERRIDE

  // ───────── 场景 9：N2154 学期端点失败(500) → 回落内置常量，整体仍成功 ─────────
  process.env.KB_MOCK_FAULT = 'termInfo'
  const resTerm = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  if (!resTerm.data) resTerm.data = {}
  kit.ok('S9.1 N2154 500 -> 整体仍成功 code===0', resTerm.code === 0, '实际 code=' + resTerm.code + ' msg=' + JSON.stringify(resTerm.msg))
  kit.ok("S9.2 N2154 500 -> semester.source==='builtin'",
    !!(resTerm.data.schedule && resTerm.data.schedule.semester && resTerm.data.schedule.semester.source === 'builtin'),
    '实际=' + JSON.stringify(resTerm.data.schedule && resTerm.data.schedule.semester))
  kit.ok('S9.3 N2154 500 -> 值等于内置 SEMESTER 常量(2026-08-31/19)',
    !!(resTerm.data.schedule && resTerm.data.schedule.semester
      && resTerm.data.schedule.semester.startDate === '2026-08-31'
      && resTerm.data.schedule.semester.totalWeeks === 19),
    '实际=' + JSON.stringify(resTerm.data.schedule && resTerm.data.schedule.semester))
  kit.ok('S9.4 N2154 500 -> 课表仍完整(4条)',
    !!(resTerm.data.schedule && resTerm.data.schedule.courses.length === 4),
    '实际=' + (resTerm.data.schedule ? resTerm.data.schedule.courses.length : 'n/a'))
  resetEnv()

  // ───────── 场景 10：N2154 返回非 JSON → 同样回落内置常量，整体仍成功 ─────────
  process.env.KB_MOCK_TERM_BAD = '1'
  const resTermBad = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  if (!resTermBad.data) resTermBad.data = {}
  kit.ok('S10.1 N2154 非 JSON -> 整体仍成功 code===0', resTermBad.code === 0, '实际 code=' + resTermBad.code + ' msg=' + JSON.stringify(resTermBad.msg))
  kit.ok("S10.2 N2154 非 JSON -> semester.source==='builtin'",
    !!(resTermBad.data.schedule && resTermBad.data.schedule.semester && resTermBad.data.schedule.semester.source === 'builtin'),
    '实际=' + JSON.stringify(resTermBad.data.schedule && resTermBad.data.schedule.semester))
  kit.ok('S10.3 N2154 非 JSON -> 值等于内置 SEMESTER 常量(2026-08-31/19)',
    !!(resTermBad.data.schedule && resTermBad.data.schedule.semester
      && resTermBad.data.schedule.semester.startDate === '2026-08-31'
      && resTermBad.data.schedule.semester.totalWeeks === 19),
    '实际=' + JSON.stringify(resTermBad.data.schedule && resTermBad.data.schedule.semester))
  delete process.env.KB_MOCK_TERM_BAD

  kit.out('')
  kit.out('--- 捕获到的云函数 console 输出（检查无密码）---')
  captured.forEach(function (l) { kit.out('  ' + l.slice(0, 160)) })

  kit.finish('测试1 云函数')
}

run().catch(function (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})
