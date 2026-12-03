'use strict'
/**
 * 测试 7：正则兜底路径 vs cheerio 路径 —— 对同一份 mock 原始 JSON 的最终输出逐字段比对
 */
const path = require('path')
const fs = require('fs')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')

const OUT = paths.OUT_DIR

function run() {
  kit.out('=== 测试 7：两条解析路径输出比对 ===')
  const f1 = path.join(OUT, 'cloudfn-regex.json')
  const f2 = path.join(OUT, 'cloudfn-cheerio.json')
  if (!fs.existsSync(f1) || !fs.existsSync(f2)) {
    kit.ok('P1 两份结果文件齐备', false, '缺: ' + (!fs.existsSync(f1) ? 'cloudfn-regex.json ' : '') + (!fs.existsSync(f2) ? 'cloudfn-cheerio.json' : ''))
    kit.finish('测试7 路径比对')
    return
  }
  const A = JSON.parse(fs.readFileSync(f1, 'utf8'))
  const B = JSON.parse(fs.readFileSync(f2, 'utf8'))
  const A2 = Object.assign({}, A); delete A2.sessionTicket
  const B2 = Object.assign({}, B); delete B2.sessionTicket
  const diffs = kit.deepDiff(A2, B2, '', { ignoreGeneratedAt: true })
  kit.ok('P1 两条路径输出 deep-equal（忽略 generatedAt 与随机 sessionTicket）', diffs.length === 0,
    '差异数=' + diffs.length + (diffs.length ? ' | ' + diffs.slice(0, 10).join(' ;; ') : ''))
  kit.ok('P2 键集合一致', Object.keys(A).sort().join(',') === Object.keys(B).sort().join(','),
    '正则=' + Object.keys(A).sort().join(',') + ' cheerio=' + Object.keys(B).sort().join(','))
  kit.ok('P3 课表条数一致', A.schedule.courses.length === B.schedule.courses.length,
    '正则=' + A.schedule.courses.length + ' cheerio=' + B.schedule.courses.length)
  kit.info('generatedAt 正则=' + A.schedule.generatedAt + ' cheerio=' + B.schedule.generatedAt)
  kit.finish('测试7 路径比对')
}

run()
