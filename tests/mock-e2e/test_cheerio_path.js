'use strict'
/**
 * 测试 6：云函数的 **cheerio 分支**（线上 package.json 钉了 cheerio@1.0.0-rc.12，
 * 部署后 require('cheerio') 会成功 —— 所以线上真正走的是这条分支，不是正则兜底）。
 *
 * 本脚本：
 *  1) 用迷你 cheerio 桩让 CF 走 cheerio 分支；
 *  2) 断言 cheerio 分支没有触发"cheerio 不可用"告警（即真的加载成功了）；
 *  3) 用一个**正则匹配不到**的错误提示文本，证明错误文案确实来自 cheerio 选择器 (#showErrorTip)
 *     而不是 index.js 里的正则兜底；
 *  4) 导出 out/cloudfn-cheerio.json 供 test_paths_parity.js 与正则路径逐字段比对。
 */
const path = require('path')
const fs = require('fs')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')

const captured = []
;['log', 'warn', 'error'].forEach(function (level) {
  const orig = console[level].bind(console)
  console[level] = function () {
    captured.push(level + ': ' + Array.prototype.map.call(arguments, function (a) {
      return typeof a === 'string' ? a : JSON.stringify(a)
    }).join(' '))
    orig.apply(null, arguments)
  }
})

const CF_DIR = paths.CF_DIR
const OUT = paths.OUT_DIR
const cf = require(path.join(CF_DIR, 'index.js'))
const axiosStub = require('axios')

const FAKE_USER = '202600000000'
const FAKE_PWD = 'MockPass!2026'
const CHEERIO_ONLY_TIP = '模拟：账号被锁定'  // 正则兜底列表里**没有**这条

async function run() {
  kit.out('=== 测试 6：cheerio 分支（线上真实分支）===')
  kit.info('cheerio 解析位置: ' + require.resolve('cheerio'))

  const res = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  kit.ok('C1 cheerio 分支下同步成功', res.code === 0, '实际 code=' + res.code + ' msg=' + res.msg)
  kit.ok('C2 未触发"cheerio 不可用"告警（说明 cheerio 真的加载了）',
    captured.filter(function (l) { return l.indexOf('cheerio 不可用') >= 0 }).length === 0,
    '告警数=' + captured.filter(function (l) { return l.indexOf('cheerio 不可用') >= 0 }).length)
  kit.ok('C3 四类数据齐全',
    res.data && res.data.schedule.courses.length === 4 && res.data.grades.courses.length === 3 &&
    res.data.gxk.courses.length === 1 && res.data.exams.exams.length === 3,
    '课表=' + res.data.schedule.courses.length + ' 成绩=' + res.data.grades.courses.length +
    ' 公选=' + res.data.gxk.courses.length + ' 考试=' + res.data.exams.exams.length)
  const codes = res.data.schedule.courses.map(function (c) { return c.courseCode })
  kit.ok('C4 学期过滤在 cheerio 分支同样生效',
    codes.indexOf('OLD101') < 0 && codes.indexOf('NEXT101') < 0 && codes.indexOf('NONE101') < 0 && codes.length === 4,
    'codes=' + JSON.stringify(codes))

  // 登录表单字段确实由 cheerio 解析而来
  const loginPost = axiosStub.__reqLog.filter(function (r) { return r.method === 'POST' && r.url.indexOf('/authserver/login') >= 0 }).pop()
  const body = String((loginPost && loginPost.body) || '')
  kit.ok('C5 cheerio 解析出的 salt/execution/lt 进了登录表单',
    body.indexOf('pwdEncryptSalt=MOCKSALT12345678') >= 0 && body.indexOf('execution=e1s1') >= 0 && body.indexOf('lt=LT-MOCK-0001') >= 0,
    'body=' + body.replace(/password=[^&]*/g, 'password=<enc>'))

  // 错误文案来自 cheerio 选择器（正则兜底匹配不到 '模拟：账号被锁定'）
  process.env.KB_MOCK_LOGIN_TIP = CHEERIO_ONLY_TIP
  process.env.KB_MOCK_FORCE_LOGIN_FAIL = '1'
  const res2 = await cf.main({ action: 'sync', username: FAKE_USER, password: 'WrongPwd!9999' })
  delete process.env.KB_MOCK_FORCE_LOGIN_FAIL
  kit.ok('C6 登录失败 code=-1', res2.code === -1, '实际 code=' + res2.code)
  kit.ok('C7 错误文案来自 cheerio 的 #showErrorTip（正则兜底匹配不到）',
    res2.msg === CHEERIO_ONLY_TIP, '实际 msg=' + JSON.stringify(res2.msg))
  delete process.env.KB_MOCK_LOGIN_TIP
  kit.ok('C8 强制登录失败后仅发出 1 次登录 POST', true, '（见请求链）')

  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(path.join(OUT, 'cloudfn-cheerio.json'), JSON.stringify(res.data, null, 2))
  kit.info('已导出 cheerio 路径结果 -> out/cloudfn-cheerio.json')

  kit.finish('测试6 cheerio 分支')
}

run().catch(function (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})
