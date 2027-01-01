'use strict'
/**
 * 一键跑全部测试（每个用例独立子进程，互不污染模块状态）
 *
 * 用法（在项目根目录直接跑，本脚本会自己给子进程注入 NODE_PATH）：
 *   node tests/mock-e2e/run_all.js
 *
 * 单独跑某一份（NODE_PATH 必须在 node 启动前设置，让 require('axios') 命中本地桩）：
 *   $env:NODE_PATH='<项目根>/tests/mock-e2e/mockenv/node_modules'; node tests/mock-e2e/test_cloudfn.js
 *
 * 全部路径都相对 __dirname 解析，不依赖系统临时目录 / 任何绝对路径。
 */
const path = require('path')
const cp = require('child_process')
const paths = require('./lib/paths.js')

const FILES = [
  'test_cloudfn.js',
  'test_cookie_jar.js',
  'test_sync.js',
  'test_build_parity.js',
  'test_consistency.js',
  'test_contract.js',
  'test_cheerio_path.js',
  'test_paths_parity.js',
  'test_cookie_sync.js',
  'test_mfa_login.js',
  'test_sms_login.js',
  'test_empty_rooms.js',
  'test_perf_sync.js',
  'test_theme.js',
  'test_share.js',
  'test_ad.js',
  'test_v110_today.js',
  'test_v110_transfer_qr.js',
  'test_v110_compare_nav.js',
  'test_v120_features.js',
  'test_course_workflows.js',
  'test_cloud_security.js',
  'test_week_edges.js',
  'test_data_v140.js',
  'test_motion_v140.js',
  'test_pages_v140.js',
  'test_v140_fixes.js',
  'test_academic.js',
  'test_profile.js',
  'test_plan_rules.js',
  'test_academic_pages.js',
  'test_v150_pages.js',
  'test_reserve.js',
  'test_booking.js',
  'test_reserve_schedule.js',
  'test_chaoxing.js',
]
const env = Object.assign({}, process.env)
env.NODE_PATH = paths.NODE_MODULES

let failed = 0
const rows = []
FILES.forEach(function (f) {
  const r = cp.spawnSync(process.execPath, ['--require', path.join(__dirname, 'lib', 'fixture_time.js'), path.join(paths.SUITE_DIR, f)], { env: env, encoding: 'utf8', cwd: paths.SUITE_DIR })
  const out = (r.stdout || '') + (r.stderr || '')
  const m = /==== .*?: (\d+)\/(\d+) passed, (\d+) failed ====/.exec(out)
  const passed = m ? Number(m[1]) : (r.status === 0 ? 1 : 0)
  const total = m ? Number(m[2]) : 1
  const fails = m ? Number(m[3]) : (r.status === 0 ? 0 : 1)
  if (r.status !== 0 || fails > 0) {
    failed++
    console.error(f, out.split('\n').filter(line => /^(FAILED >>|\w*Error:|TEST HARNESS ERROR)/.test(line)).join('\n') || '进程退出 ' + r.status)
  }
  rows.push({ file: f, exit: r.status, passed: passed, total: total, failed: fails })
})

console.log('')
console.log('================= 汇总 =================')
rows.forEach(function (r) {
  console.log((r.failed === 0 && r.exit === 0 ? 'OK  ' : 'FAIL') + ' | ' + r.file.padEnd(26) + ' | ' + r.passed + '/' + r.total + ' passed | exit=' + r.exit + ' | failed=' + r.failed)
})
const tp = rows.reduce(function (a, b) { return a + b.passed }, 0)
const tt = rows.reduce(function (a, b) { return a + b.total }, 0)
console.log('总计: ' + tp + '/' + tt + ' 断言通过，' + failed + ' 个测试文件失败')
console.log('套件目录: ' + paths.SUITE_DIR)
console.log('项目根:   ' + paths.PROJECT_ROOT)
process.exitCode = failed ? 1 : 0
