'use strict'
/**
 * 测试 5：云函数返回结构 <-> 小程序消费结构的键名一致性
 */
const path = require('path')
const fs = require('fs')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')

const CF_DIR = paths.CF_DIR
const SYNC_FILE = paths.SYNC_FILE
const PAGES = ['index', 'grades', 'gxk', 'exams'].map(function (p) {
  return path.join(paths.PAGES_DIR, p, p + '.js')
})

const cf = require(path.join(CF_DIR, 'index.js'))
const FAKE_USER = '202600000000'
const FAKE_PWD = 'MockPass!2026'

function uniq(arr) { return arr.filter(function (v, i, a) { return a.indexOf(v) === i }) }

async function run() {
  kit.out('=== 测试 5：云端 <-> 前端 键名一致性 ===')
  const res = await cf.main({ action: 'sync', username: FAKE_USER, password: FAKE_PWD })
  const cloudKeys = Object.keys(res.data || {}).sort()
  const DATA_KINDS = ['exams', 'grades', 'gxk', 'schedule']   // 四类「数据」键
  const cloudDataKeys = cloudKeys.filter(function (k) { return DATA_KINDS.indexOf(k) >= 0 })
  kit.ok('K1 云函数返回 data 的键 = 四类数据键 + degraded + sessionTicket',
    res.code === 0 && cloudKeys.join(',') === 'degraded,exams,grades,gxk,schedule,sessionTicket' && cloudDataKeys.join(',') === DATA_KINDS.join(','),
    '实际=' + JSON.stringify(cloudKeys))
  kit.ok('K1b 云函数 data.degraded 存在且类型为 {grades:boolean, exams:boolean}',
    !!(res.data && res.data.degraded && typeof res.data.degraded === 'object' && !Array.isArray(res.data.degraded)
      && typeof res.data.degraded.grades === 'boolean' && typeof res.data.degraded.exams === 'boolean'
      && Object.keys(res.data.degraded).sort().join(',') === 'exams,grades'),
    '实际=' + JSON.stringify(res.data && res.data.degraded))

  const syncSrc = fs.readFileSync(SYNC_FILE, 'utf8')
  // sync.js 从云函数结果里读取的键：data.<key>
  const readKeys = uniq((syncSrc.match(/data\.([A-Za-z_$][\w$]*)/g) || []).map(function (s) { return s.slice(5) }))
    .filter(function (k) { return ['schedule', 'grades', 'gxk', 'exams'].indexOf(k) >= 0 })
    .sort()
  kit.ok('K2 sync.js 从云端结果读取的键 = 云函数返回的四类数据键（degraded 是元数据，单列）',
    readKeys.join(',') === cloudDataKeys.join(','), 'sync读取=' + JSON.stringify(readKeys) + ' 云端数据键=' + JSON.stringify(cloudDataKeys))

  // 四个页面传给 loadDataFor 的 kind
  const pageKinds = []
  const pageDetail = []
  PAGES.forEach(function (p) {
    const src = fs.readFileSync(p, 'utf8')
    const m = src.match(/loadDataFor\([^,]+,\s*['"]([a-z]+)['"]/)
    if (m) { pageKinds.push(m[1]); pageDetail.push(path.basename(p) + '->' + m[1]) }
  })
  kit.ok('K3 四个页面请求的 kind 集合 = 云函数四类数据键',
    uniq(pageKinds).sort().join(',') === cloudDataKeys.join(','),
    '页面=' + JSON.stringify(pageDetail) + ' 云端数据键=' + JSON.stringify(cloudDataKeys))

  // saveLocalData 的 payload 键
  // 新签名 saveLocalData(built, termInfo, degraded)：旧正则写死了两参签名，已改成通用签名匹配
  const m2 = syncSrc.match(/function saveLocalData\([^)]*\) \{([\s\S]*?)\n\}/)
  const payloadKeys = m2 ? uniq((m2[1].match(/^\s{4}(\w+):/gm) || []).map(function (s) { return s.trim().replace(':', '') })) : []
  kit.ok('K4 saveLocalData 落盘 payload 含四类键',
    ['schedule', 'grades', 'gxk', 'exams'].every(function (k) { return payloadKeys.indexOf(k) >= 0 }),
    '实际 payloadKeys=' + JSON.stringify(payloadKeys))
  kit.ok('K4b saveLocalData 落盘 payload 含 degraded 键',
    payloadKeys.indexOf('degraded') >= 0, '实际 payloadKeys=' + JSON.stringify(payloadKeys))

  // 落盘键 = 云端键 + 本地元数据
  const extra = payloadKeys.filter(function (k) { return cloudKeys.indexOf(k) < 0 })
  kit.ok('K5 落盘额外键仅为本地元数据(syncedAt/config/degraded)', extra.every(function (k) { return ['syncedAt', 'config', 'degraded'].indexOf(k) >= 0 }),
    '额外键=' + JSON.stringify(extra))

  // 结构一致性：云端各子对象自带的键
  kit.ok('K6 云端 data.schedule 与前端 isValidSchedule 契约一致',
    !!(res.data.schedule && Array.isArray(res.data.schedule.courses) && res.data.schedule.courses.length > 0), '')
  kit.ok('K7 云端 data.grades 含 semesters/courses 数组',
    Array.isArray(res.data.grades.semesters) && Array.isArray(res.data.grades.courses), 'semesters=' + res.data.grades.semesters.length)
  kit.ok('K8 云端 data.gxk / data.exams 含 courses/exams 数组',
    Array.isArray(res.data.gxk.courses) && Array.isArray(res.data.exams.exams), '')

  kit.finish('测试5 键名一致性')
}

run().catch(function (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})
