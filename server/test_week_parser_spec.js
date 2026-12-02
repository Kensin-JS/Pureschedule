#!/usr/bin/env node
/**
 * test_week_parser_spec.js —— 参考实现「规格」对照护栏（xfail 白名单机制）
 *
 * 规格来源：ref/gdou-shiguang-tools/week_parser.py 及其单测
 *           ref/gdou-shiguang-tools/tests/test_week_parser.py
 *           期望值已用参考实现的真实输出逐条核对（Python parse_weeks 实跑），非猜测。
 *
 * 语义映射（Python → JS）：
 *   - Python 返回 list[int]（已排序去重）  → JS 为升序整数数组
 *   - Python re.fullmatch                  → JS 隐式全串匹配（^…$）
 *   - Python 的 ambiguous 标记             → 当前实现无该概念，等价判据 =「必须解析不出任何周次（返回空数组）」
 *   - Python 的 excluded / out_of_range    → 当前实现无对应概念 → 记 KNOWN-DEV
 *
 * 白名单机制：
 *   用例结果与规格一致                → PASS
 *   不一致但登记在 KNOWN_DEV_WHITELIST → KNOWN-DEV（不算失败，只提示缺什么能力）
 *   不一致且不在白名单               → FAIL，exit 1
 *   因此：白名单里「当前已经达标」的条目只会被提醒移除，不会让脚本变红。
 *
 * 运行：node server/test_week_parser_spec.js
 * 退出码：无 FAIL → 0；有 FAIL → 1
 */

'use strict';

const path = require('path');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const A_PATH = path.join(ROOT, 'miniprogram', 'utils', 'build.js');
const B_PATH = path.join(ROOT, 'cloudfunctions', 'getSchedule', 'build.js');

// ── 规格用例（期望值来自参考实现实测输出）──
const CASES = [
  // test_plain_range
  { id: 'plain_range', expr: '1-16周', kind: 'weeks', expect: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16] },
  // test_prefix_di
  { id: 'prefix_di', expr: '第1-16周', kind: 'weeks', expect: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16] },
  // test_zhi
  { id: 'zhi', expr: '1至16周', kind: 'weeks', expect: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16] },
  // test_dunhao_separator
  { id: 'dunhao_separator', expr: '1-8、10-16周', kind: 'weeks', expect: [1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16] },
  // test_fullwidth
  { id: 'fullwidth', expr: '１－１６周（单周）', kind: 'weeks', expect: [1, 3, 5, 7, 9, 11, 13, 15] },
  // test_comma_ranges_and_single
  { id: 'comma_ranges_1', expr: '1-4周,6-15周,17周', kind: 'weeks', expect: [1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17] },
  { id: 'comma_ranges_2', expr: '1-6周,8周', kind: 'weeks', expect: [1, 2, 3, 4, 5, 6, 8] },
  { id: 'comma_ranges_3', expr: '5周,9-11周', kind: 'weeks', expect: [5, 9, 10, 11] },
  // test_di_single_week
  { id: 'di_single_week_1', expr: '第14周', kind: 'weeks', expect: [14] },
  { id: 'di_single_week_2', expr: '第6周', kind: 'weeks', expect: [6] },
  // test_odd_even_whole_semester
  { id: 'odd_even_whole_1', expr: '单周', total: 16, kind: 'weeks', expect: [1, 3, 5, 7, 9, 11, 13, 15] },
  { id: 'odd_even_whole_2', expr: '双周', total: 16, kind: 'weeks', expect: [2, 4, 6, 8, 10, 12, 14, 16] },
  { id: 'odd_even_whole_ambiguous', expr: '单周', total: null, kind: 'ambiguous' },
  // test_odd_even_suffix
  { id: 'odd_even_suffix_1', expr: '1-16周单周', kind: 'weeks', expect: [1, 3, 5, 7, 9, 11, 13, 15] },
  { id: 'odd_even_suffix_2', expr: '1-16周(单周)', kind: 'weeks', expect: [1, 3, 5, 7, 9, 11, 13, 15] },
  { id: 'odd_even_suffix_3', expr: '1-16周（双周）', kind: 'weeks', expect: [2, 4, 6, 8, 10, 12, 14, 16] },
  { id: 'odd_even_suffix_4', expr: '1-16周(单)', kind: 'weeks', expect: [1, 3, 5, 7, 9, 11, 13, 15] },
  // test_parity_applies_only_to_own_token
  { id: 'parity_scope_1', expr: '2周,7-13周(单)', kind: 'weeks', expect: [2, 7, 9, 11, 13] },
  { id: 'parity_scope_2', expr: '1-3周(单),7-13周(单)', kind: 'weeks', expect: [1, 3, 7, 9, 11, 13] },
  { id: 'parity_scope_3', expr: '2-4周(双)', kind: 'weeks', expect: [2, 4] },
  { id: 'parity_scope_4', expr: '8-12周(双)', kind: 'weeks', expect: [8, 10, 12] },
  { id: 'parity_scope_5', expr: '8-10周(双)', kind: 'weeks', expect: [8, 10] },
  // test_line_broken_parity
  { id: 'line_broken_parity', expr: '7-13周(单', kind: 'weeks', expect: [7, 9, 11, 13] },
  // test_stop_week
  { id: 'stop_week_fullwidth', expr: '1-16周（第8周停课）', kind: 'weeks', expect: [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16] },
  { id: 'stop_week_halfwidth', expr: '1-16周(第8周停课)', kind: 'weeks', expect: [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16] },
  { id: 'stop_week_excluded', expr: '1-16周（第8周停课）', kind: 'excluded', expect: [8] },
  // test_total_weeks_clip
  { id: 'clip_weeks', expr: '16-19周', total: 16, kind: 'weeks', expect: [16] },
  { id: 'clip_out_of_range', expr: '16-19周', total: 16, kind: 'outOfRange', expect: [17, 18, 19] },
  { id: 'clip_not_ambiguous', expr: '16-19周', total: 16, kind: 'notAmbiguous' },
  // test_ambiguous
  { id: 'ambiguous_empty', expr: '', kind: 'ambiguous' },
  { id: 'ambiguous_unknown', expr: '未知', kind: 'ambiguous' },
  { id: 'ambiguous_dash', expr: '1-周', kind: 'ambiguous' },
  { id: 'ambiguous_zero', expr: '0周', kind: 'ambiguous' },
  { id: 'ambiguous_reversed', expr: '5-3周', kind: 'ambiguous' },
  { id: 'ambiguous_di', expr: '第周', kind: 'ambiguous' },
  // test_all_real_pdf_expressions
  { id: 'pdf_01', expr: '1-5周,7-10周', total: 20, kind: 'weeks', expect: [1, 2, 3, 4, 5, 7, 8, 9, 10] },
  { id: 'pdf_02', expr: '1-11周,13-14周', total: 20, kind: 'weeks', expect: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14] },
  { id: 'pdf_03', expr: '3-4周,6-11周', total: 20, kind: 'weeks', expect: [3, 4, 6, 7, 8, 9, 10, 11] },
  { id: 'pdf_04', expr: '2周,7-13周(单),14周', total: 20, kind: 'weeks', expect: [2, 7, 9, 11, 13, 14] },
  { id: 'pdf_05', expr: '1-17周', total: 20, kind: 'weeks', expect: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17] },
  { id: 'pdf_06', expr: '13-16周', total: 20, kind: 'weeks', expect: [13, 14, 15, 16] },
  { id: 'pdf_07', expr: '1-5周,7-14周', total: 20, kind: 'weeks', expect: [1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14] },
  { id: 'pdf_08', expr: '1-6周', total: 20, kind: 'weeks', expect: [1, 2, 3, 4, 5, 6] },
  { id: 'pdf_09', expr: '7-12周', total: 20, kind: 'weeks', expect: [7, 8, 9, 10, 11, 12] },
  { id: 'pdf_10', expr: '1-10周', total: 20, kind: 'weeks', expect: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
  { id: 'pdf_11', expr: '6-9周', total: 20, kind: 'weeks', expect: [6, 7, 8, 9] },
];

// ── 已知不达标清单（xfail 白名单）：写明每条缺什么能力 ──
const KNOWN_DEV_WHITELIST = {
  prefix_di: '不支持「第」前缀（第1-16周）',
  zhi: '不支持「至」连接词（1至16周）',
  dunhao_separator: '不支持顿号「、」作分隔符',
  fullwidth: '不支持全角数字/全角括号（NFKC 归一化缺失）',
  di_single_week_1: '不支持「第」前缀（第14周）',
  di_single_week_2: '不支持「第」前缀（第6周）',
  odd_even_whole_1: '不支持独立「单周」（需学期总周数才能展开）',
  odd_even_whole_2: '不支持独立「双周」（需学期总周数才能展开）',
  odd_even_whole_ambiguous: '无「歧义不乱猜」概念，且不支持独立单/双周',
  odd_even_suffix_1: '不支持无括号后缀式单双周（1-16周单周）',
  odd_even_suffix_2: '不支持「(单周)」写法（只认 (单)/(双)）',
  odd_even_suffix_3: '不支持全角括号 + 「(双周)」写法',
  line_broken_parity: '不支持右括号被换行切断（7-13周(单）',
  stop_week_fullwidth: '不支持停课周（1-16周（第8周停课））',
  stop_week_halfwidth: '不支持停课周（1-16周(第8周停课)）',
  stop_week_excluded: '无 excluded（停课周）概念',
  clip_weeks: '不支持越界裁剪（parseWeeks 无 totalWeeks 参数）',
  clip_out_of_range: '无 out_of_range 概念',
  ambiguous_unknown: '不识别歧义：未识别片段被原样塞进 weeks 数组（KNOWN DEFECT）',
  ambiguous_dash: '不识别歧义：未识别片段被原样塞进 weeks 数组（KNOWN DEFECT）',
  ambiguous_zero: '不拦截非法周次 0（0周 被当成合法周次）',
  ambiguous_di: '不识别歧义：未识别片段被原样塞进 weeks 数组（KNOWN DEFECT）',
};

function sameArray(a, b) {
  try {
    assert.deepStrictEqual(a, b);
    return true;
  } catch (e) {
    return false;
  }
}

/** 判定单条用例是否达标；返回 'PASS' | 'FAIL' | 'NOCAP' */
function evaluate(c, current) {
  if (c.kind === 'weeks') {
    return sameArray(current, c.expect) ? 'PASS' : 'FAIL';
  }
  if (c.kind === 'ambiguous') {
    // 当前实现没有 ambiguous 标记：等价判据 = 解析不出任何周次（空数组）
    return (Array.isArray(current) && current.length === 0) ? 'PASS' : 'FAIL';
  }
  if (c.kind === 'notAmbiguous') {
    return (Array.isArray(current) && current.length > 0) ? 'PASS' : 'FAIL';
  }
  // excluded / out_of_range：当前实现根本没有对应概念
  return 'NOCAP';
}

function main() {
  let A;
  let B;
  try {
    A = require(A_PATH);
    B = require(B_PATH);
  } catch (e) {
    console.log('[FAIL] 加载副本 — ' + e.message);
    process.exit(1);
  }

  const outcomes = [];
  let parityFail = 0;

  CASES.forEach(function (c) {
    if (c.unverified) {
      outcomes.push({ c: c, state: 'UNVERIFIED' });
      return;
    }
    const a = A.parseWeeks(c.expr);
    const b = B.parseWeeks(c.expr);
    if (!sameArray(a, b)) {
      parityFail++;
      outcomes.push({ c: c, state: 'FAIL', actual: a, actualB: b, why: 'A/B 两份副本输出不同：' + JSON.stringify(a) + ' ≠ ' + JSON.stringify(b) });
      return;
    }
    const verdict = evaluate(c, a);
    if (verdict === 'PASS') {
      outcomes.push({ c: c, state: 'PASS', actual: a });
    } else if (verdict === 'NOCAP') {
      outcomes.push({ c: c, state: 'NOCAP', actual: a });
    } else {
      outcomes.push({ c: c, state: 'FAIL', actual: a });
    }
  });

  // 统计
  let pass = 0;
  let dev = 0;
  let fail = 0;
  let unver = 0;
  outcomes.forEach(function (o) {
    if (o.state === 'PASS') { pass++; return; }
    if (o.state === 'UNVERIFIED') { unver++; return; }
    const whitelisted = Object.prototype.hasOwnProperty.call(KNOWN_DEV_WHITELIST, o.c.id);
    if (o.state === 'NOCAP') {
      if (whitelisted) dev++;
      else { fail++; o.why = '规格要求的能力当前完全缺失，且未登记进 KNOWN_DEV_WHITELIST'; }
      return;
    }
    if (whitelisted) dev++;
    else { fail++; o.why = o.why || ('与规格不一致：期望 ' + JSON.stringify(o.c.expect || '空数组/非空') + '  实际 ' + JSON.stringify(o.actual)); }
  });

  const graded = pass + dev + fail;
  console.log('=== parseWeeks 参考规格对照 (test_week_parser_spec) ===');
  console.log('spec conformance: ' + pass + '/' + graded +
    '  (PASS ' + pass + ', KNOWN-DEV ' + dev + ', FAIL ' + fail + (unver ? ', UNVERIFIED ' + unver : '') + ')');
  console.log('参考规格：ref/gdou-shiguang-tools/tests/test_week_parser.py（期望值已按参考实现实测输出核对）');
  console.log('---');

  outcomes.forEach(function (o) {
    const label = o.c.id + ' [' + JSON.stringify(o.c.expr) + ']';
    if (o.state === 'PASS') {
      console.log('[PASS] ' + label + ' → ' + JSON.stringify(o.actual));
    } else if (o.state === 'UNVERIFIED') {
      console.log('[UNVERIFIED] ' + label + ' —— 期望值无法确定，已跳过');
    } else if (o.state === 'NOCAP' || KNOWN_DEV_WHITELIST[o.c.id]) {
      console.log('[KNOWN-DEV] ' + label + ' → 实际 ' + JSON.stringify(o.actual) +
        '  缺的能力：' + KNOWN_DEV_WHITELIST[o.c.id]);
    } else {
      console.log('[FAIL] ' + label + ' → 实际 ' + JSON.stringify(o.actual) + '  ' + (o.why || ''));
    }
  });

  // 白名单里已经达标的条目：提醒移除（不算失败）
  const stale = Object.keys(KNOWN_DEV_WHITELIST).filter(function (id) {
    const o = outcomes.filter(function (x) { return x.c.id === id; })[0];
    return o && o.state === 'PASS';
  });
  if (stale.length) {
    console.log('---');
    console.log('[NOTE] 白名单中已达标、可移除的条目：' + stale.join(', '));
  }

  console.log('---');
  console.log('summary: PASS ' + pass + ' / KNOWN-DEV ' + dev + ' / FAIL ' + fail + ' / 共 ' + graded + ' 条' +
    (parityFail ? '（另含 ' + parityFail + ' 条 A/B 副本分歧）' : ''));
  if (fail) {
    console.log('FAILED');
    process.exit(1);
  }
  console.log('NO FAILURE（KNOWN-DEV 不算失败）');
  process.exit(0);
}

main();
