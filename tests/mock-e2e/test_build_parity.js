'use strict'
/**
 * 测试 4：cloudfunctions/getSchedule/build.js 与 miniprogram/utils/build.js
 * 对同一份 mock 原始 JSON 的 buildAll() 输出一致性（deep-equal，忽略对象键顺序与 generatedAt 时间戳）
 */
const path = require('path')
const fs = require('fs')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')

const CF_BUILD = path.join(paths.CF_DIR, 'build.js')
const MP_BUILD = paths.MP_BUILD
const MOCKDATA = paths.MOCKDATA

function readMock(n) { return JSON.parse(fs.readFileSync(path.join(MOCKDATA, n), 'utf8')) }
const rawSchedule = readMock('electives.json')
const rawGrades = readMock('grades.json')
const rawExams = readMock('exams.json')

const cfBuild = require(CF_BUILD)
const mpBuild = require(MP_BUILD)

function codeLines(p) {
  return fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(function (l) { return !/^\s*\/\//.test(l) })
}

function run() {
  kit.out('=== 测试 4：两份 build.js 输出一致性 ===')

  const A = cfBuild.buildAll(rawSchedule, rawGrades, rawExams)
  const B = mpBuild.buildAll(rawSchedule, rawGrades, rawExams)

  const diffs = kit.deepDiff(A, B, '', { ignoreGeneratedAt: true })
  kit.ok('P1 buildAll 整体 deep-equal（忽略 generatedAt）', diffs.length === 0,
    '差异数=' + diffs.length + (diffs.length ? ' | ' + diffs.slice(0, 10).join(' ;; ') : ''))
  kit.ok('P2 buildAll 输出的键集合一致',
    Object.keys(A).sort().join(',') === Object.keys(B).sort().join(','),
    '云端=' + Object.keys(A).sort().join(',') + ' 前端=' + Object.keys(B).sort().join(','))

  // 逐类比对
  ;[['schedule', 'buildSchedule'], ['grades', 'buildGrades'], ['exams', 'buildExams']].forEach(function (pair) {
    const k = pair[0]
    const d = kit.deepDiff(A[k], B[k], k, { ignoreGeneratedAt: true })
    kit.ok('P3.' + k + ' 两份输出一致', d.length === 0, '差异数=' + d.length + (d.length ? ' | ' + d.slice(0, 6).join(' ;; ') : ''))
  })
  const gxkA = cfBuild.buildGxk(A.grades)
  const gxkB = mpBuild.buildGxk(B.grades)
  const dg = kit.deepDiff(gxkA, gxkB, 'gxk', { ignoreGeneratedAt: true })
  kit.ok('P3.gxk 两份输出一致', dg.length === 0, '差异数=' + dg.length + (dg.length ? ' | ' + dg.slice(0, 6).join(' ;; ') : ''))

  // §7 #9：majorName 恒为空且页面从未渲染 —— 字段位已删除，成绩课程不得再出现该键
  const cntMajor = function (courses) {
    return (courses || []).filter(function (c) {
      return Object.prototype.hasOwnProperty.call(c, 'majorName');
    }).length;
  }
  const nA = cntMajor(A.grades.courses), nB = cntMajor(B.grades.courses)
  kit.ok('P9 成绩课程不再输出 majorName（§7 #9 字段位已删除）', nA === 0 && nB === 0, '云端=' + nA + ' 前端=' + nB)

  // 常量比对
  const dc = kit.deepDiff(cfBuild.CURRENT_TERM, mpBuild.CURRENT_TERM, 'CURRENT_TERM', {})
  kit.ok('P4 CURRENT_TERM 常量一致', dc.length === 0, '差异=' + JSON.stringify(dc) + ' 云端=' + JSON.stringify(cfBuild.CURRENT_TERM))
  const ds = kit.deepDiff(cfBuild.SEMESTER, mpBuild.SEMESTER, 'SEMESTER', {})
  kit.ok('P5 SEMESTER 常量一致', ds.length === 0, '差异=' + JSON.stringify(ds))
  const dt = kit.deepDiff(cfBuild.SECTION_TIMES, mpBuild.SECTION_TIMES, 'SECTION_TIMES', {})
  kit.ok('P6 SECTION_TIMES 常量一致', dt.length === 0, '差异数=' + dt.length)

  // 导出面比对
  const expA = Object.keys(cfBuild).sort().join(',')
  const expB = Object.keys(mpBuild).sort().join(',')
  kit.ok('P7 两份导出 API 面一致', expA === expB, '云端=' + expA + ' | 前端=' + expB)

  // generatedAt 说明
  kit.info('generatedAt 云端=' + A.schedule.generatedAt + ' 前端=' + B.schedule.generatedAt + '（同一毫秒内则相同，否则为纯时间戳差异）')
  kit.info('课表条数: 云端=' + A.schedule.courses.length + ' 前端=' + B.schedule.courses.length)

  // 源码逐行比对（去掉注释行）
  const ca = codeLines(CF_BUILD)
  const cb = codeLines(MP_BUILD)
  const maxLen = Math.max(ca.length, cb.length)
  const lineDiffs = []
  for (let i = 0; i < maxLen; i++) {
    if (ca[i] !== cb[i]) lineDiffs.push({ line: i + 1, cf: ca[i], mp: cb[i] })
  }
  kit.ok('P8 两份源码去掉注释后逐行完全相同', lineDiffs.length === 0,
    '不同行数=' + lineDiffs.length + (lineDiffs.length ? ' | 首处 L' + lineDiffs[0].line + ' 云端=' + JSON.stringify(lineDiffs[0].cf) + ' 前端=' + JSON.stringify(lineDiffs[0].mp) : ''))

  kit.finish('测试4 构建层一致性')
}

run()
