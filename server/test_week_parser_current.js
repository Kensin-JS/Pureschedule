#!/usr/bin/env node
/**
 * test_week_parser_current.js —— 锁住「当前 parseWeeks 行为基线」的回归护栏
 *
 * 目的：现有 parseWeeks 对真实数据 113 种写法 100% 覆盖，且与参考实现
 *       ref/gdou-shiguang-tools/week_parser.py 在真实数据上输出差异 0，
 *       所以这轮**不升级** parseWeeks。本脚本把「当前行为」冻结成断言，
 *       防止后续改动悄悄破坏既有行为。
 *
 * 覆盖两份可 require 的同源副本：
 *   A) miniprogram/utils/build.js
 *   B) cloudfunctions/getSchedule/build.js
 * 两份副本必须给出**逐元素相同**的结果（这是本脚本的核心断言）。
 *
 * 运行：node server/test_week_parser_current.js
 * 退出码：全部 PASS → 0；任一 FAIL → 1
 *
 * 本脚本只 require 纯函数模块，不写任何文件。
 */

'use strict';

const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const A_PATH = path.join(ROOT, 'miniprogram', 'utils', 'build.js');
const B_PATH = path.join(ROOT, 'cloudfunctions', 'getSchedule', 'build.js');

const results = [];
function pass(name, detail) {
  results.push(true);
  console.log('[PASS] ' + name + (detail ? ' — ' + detail : ''));
}
function fail(name, detail) {
  results.push(false);
  console.log('[FAIL] ' + name + (detail ? ' — ' + detail : ''));
}

/**
 * 2026-12-01 实测的当前行为基线。
 * 这批期望值由「当前实现实际输出」冻结而来 —— 升级 parseWeeks 时这批用例不应变化，
 * 变了就是行为回归（若是有意的规格变更，请同步更新 server/test_week_parser_spec.js 的白名单）。
 */
const BASELINE = [
  { input: '1-16周',               expect: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16] },
  { input: '13-16周',              expect: [13, 14, 15, 16] },
  { input: '1-8周',                expect: [1, 2, 3, 4, 5, 6, 7, 8] },
  { input: '3周',                  expect: [3] },
  { input: '8周',                  expect: [8] },
  { input: '19周',                 expect: [19] },
  { input: '5-13周(单)',           expect: [5, 7, 9, 11, 13] },
  { input: '12-13周,15-17周(单)',  expect: [12, 13, 15, 17] },
  { input: '2周,7周,11-13周(单)',   expect: [2, 7, 11, 13] },
  { input: '6-8周(双)',            expect: [6, 8] },
  { input: '2-4周(双),7周,10-12周(双)', expect: [2, 4, 7, 10, 12] },
  { input: '1-9周,12-14周',        expect: [1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 13, 14] },
  { input: '1-3周,5-9周,12-16周',  expect: [1, 2, 3, 5, 6, 7, 8, 9, 12, 13, 14, 15, 16] },
  { input: '1周,2周',              expect: [1, 2] },
];

// KNOWN DEFECT（待修）：未识别片段被原样 push 进 weeks 数组，字符串混入整数数组。
// 参考实现的做法是标记 ambiguous 并返回空数组。当前实现会把 '未知' 直接放进 weeks。
const KNOWN_DEFECT_CASES = [
  { input: '未知', expect: ['未知'] },
];

function deepEqual(a, b) {
  try {
    assert.deepStrictEqual(a, b);
    return true;
  } catch (e) {
    return false;
  }
}

function main() {
  console.log('=== parseWeeks 当前行为基线 (test_week_parser_current) ===');

  // ── 前置：确认两份副本可以安全 require（无外部依赖、无副作用）──
  const fs = require('fs');
  const forbidden = ['require(', 'wx.', 'process.', 'setTimeout', 'setInterval', 'fs.'];
  ['A ' + A_PATH, 'B ' + B_PATH].forEach(function (label) {
    const file = label.slice(2);
    const src = fs.readFileSync(file, 'utf8');
    const hits = forbidden.filter(function (t) { return src.indexOf(t) !== -1; });
    if (hits.length) {
      fail('副作用检查 ' + label, '源码含外部依赖/副作用标记：' + hits.join(', '));
    } else {
      pass('副作用检查 ' + label, '无 require/wx/process/fs/定时器，纯函数模块');
    }
  });

  let A;
  let B;
  try {
    A = require(A_PATH);
    B = require(B_PATH);
  } catch (e) {
    fail('加载副本', e.message);
    return finish();
  }
  if (typeof A.parseWeeks !== 'function' || typeof B.parseWeeks !== 'function') {
    fail('导出接口', 'parseWeeks 不是函数');
    return finish();
  }
  pass('导出接口', 'A/B 均导出 parseWeeks');

  // ── 核心断言：两份副本必须逐元素相同 ──
  const allInputs = BASELINE.map(function (c) { return c.input; })
    .concat(KNOWN_DEFECT_CASES.map(function (c) { return c.input; }))
    .concat(['']);

  let parityOk = true;
  allInputs.forEach(function (input) {
    const a = A.parseWeeks(input);
    const b = B.parseWeeks(input);
    if (!deepEqual(a, b)) {
      parityOk = false;
      fail('A/B 逐元素一致 · ' + JSON.stringify(input),
        'A=' + JSON.stringify(a) + '  B=' + JSON.stringify(b));
    }
  });
  if (parityOk) {
    pass('A/B 逐元素一致', allInputs.length + ' 条输入（含空串与未识别片段）两份副本输出完全相同');
  }

  // ── 基线断言：逐条冻结当前行为 ──
  let baseOk = true;
  BASELINE.forEach(function (c) {
    const a = A.parseWeeks(c.input);
    const b = B.parseWeeks(c.input);
    if (!deepEqual(a, c.expect)) {
      baseOk = false;
      fail('基线 ' + JSON.stringify(c.input), '期望 ' + JSON.stringify(c.expect) + '  实际 ' + JSON.stringify(a));
    } else if (!deepEqual(b, c.expect)) {
      baseOk = false;
      fail('基线 ' + JSON.stringify(c.input) + ' (B)', '期望 ' + JSON.stringify(c.expect) + '  实际 ' + JSON.stringify(b));
    }
  });
  if (baseOk) {
    pass('当前行为基线', BASELINE.length + ' 条真实数据形态输入，输出与 2026-12-01 实测基线一致');
  }

  // ── 已知缺陷的显式断言（修好之后这里会红，届时应同步删掉本用例并改用严格断言）──
  let defectOk = true;
  KNOWN_DEFECT_CASES.forEach(function (c) {
    const a = A.parseWeeks(c.input);
    const b = B.parseWeeks(c.input);
    if (!deepEqual(a, c.expect)) {
      defectOk = false;
      fail('KNOWN DEFECT ' + JSON.stringify(c.input), '期望 ' + JSON.stringify(c.expect) + '  实际 ' + JSON.stringify(a));
    } else if (!deepEqual(b, c.expect)) {
      defectOk = false;
      fail('KNOWN DEFECT ' + JSON.stringify(c.input) + ' (B)', '期望 ' + JSON.stringify(c.expect) + '  实际 ' + JSON.stringify(b));
    } else if (!Array.isArray(a) || !a.some(function (x) { return typeof x !== 'number'; })) {
      defectOk = false;
      fail('KNOWN DEFECT ' + JSON.stringify(c.input), '实际不是「字符串混入整数数组」形态：' + JSON.stringify(a));
    }
  });
  if (defectOk) {
    pass('KNOWN DEFECT 断言', KNOWN_DEFECT_CASES.length +
      ' 条：未识别片段被原样 push 进 weeks 数组（字符串混入整数数组）—— 行为已锁定，待修');
  }

  // ── 单双周只作用于本片段（必须保住的行为）──
  const scopeCase = { input: '2周,7-13周(单)', expect: [2, 7, 9, 11, 13] };
  const scopeA = A.parseWeeks(scopeCase.input);
  const scopeB = B.parseWeeks(scopeCase.input);
  if (deepEqual(scopeA, scopeCase.expect) && deepEqual(scopeB, scopeCase.expect)) {
    pass('单双周作用域', JSON.stringify(scopeCase.input) + ' → ' + JSON.stringify(scopeCase.expect) + '（单双周只作用于本片段）');
  } else {
    fail('单双周作用域', '期望 ' + JSON.stringify(scopeCase.expect) + '  A=' + JSON.stringify(scopeA) + '  B=' + JSON.stringify(scopeB));
  }

  return finish();
}

function finish() {
  const failed = results.filter(function (ok) { return !ok; }).length;
  console.log('---');
  console.log('summary: ' + (results.length - failed) + '/' + results.length + ' PASS' + (failed ? '，' + failed + ' FAIL' : ''));
  if (failed) {
    console.log('FAILED');
    process.exit(1);
  }
  console.log('ALL PASSED');
  process.exit(0);
}

main();
