// 离线教务样本属于 2026 秋季。仅测试子进程模拟该学期，时钟照常推进。
// 测试统一按北京时间解释本地日期，避免 CI 的 UTC 环境与开发机出现日期/时段偏差。
process.env.TZ = 'Asia/Shanghai'
const Clock = Date
const delta = Clock.parse('2026-12-14T04:00:00Z') - Clock.now()
global.Date = class FixtureDate extends Clock {
  constructor(...args) { super(...(args.length ? args : [Clock.now() + delta])) }
  static now() { return Clock.now() + delta }
}

// 隔离的离线测试凭据，不读生产配置。
process.env.KB_MFA_KEY = require('crypto').randomBytes(32).toString('base64')
