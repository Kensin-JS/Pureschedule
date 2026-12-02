#!/usr/bin/env node
/**
 * check_build_parity.js —— 构建逻辑「多副本一致性」回归护栏（只读，不写任何文件）
 *
 * 背景：同一套「教务原始 JSON → 小程序数据结构」的构建逻辑在项目里有三份副本：
 *   A) miniprogram/utils/build.js          小程序端主副本（var / ES5）
 *   B) cloudfunctions/getSchedule/build.js  云函数副本（与 A 逐字相同，仅顶部注释块不同）
 *   C) server/build_schedule.js             Node 侧第三份（const / ES6，多一条 console.warn）
 * 「改一边忘另一边」是本项目最大的回归风险，本脚本就是用来当场抓这种不一致的。
 *
 * 检查项：
 *   1) A/B 文本一致性：去注释 + 统一空白后逐行比对
 *   2) parseWeeks 三副本行为一致性：同一批输入，三份输出必须完全相同
 *   3) 学期过滤语义：三份的学期匹配器在同一批探针上必须给出相同判定
 *      （支持两种形态：过滤谓词内联比较 / 过滤谓词委托给 isCurrentTerm(it) 辅助函数）
 *   4) gxk 判据：三份构建 gxk 的地方都必须且只能用 c.type === '通识选修课'
 *
 * 运行：node server/check_build_parity.js
 * 退出码：全部 PASS → 0；任一 FAIL → 1
 *
 * 只读保证：本脚本从不 require 有副作用的模块
 * （server/build_grades_gxk_exams.js 顶层会调用 main() 写盘），
 * 这类文件一律按「源码文本抽取函数」的方式比对。
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FILES = {
  app: path.join(ROOT, 'miniprogram', 'utils', 'build.js'),
  cloud: path.join(ROOT, 'cloudfunctions', 'getSchedule', 'build.js'),
  nodeSchedule: path.join(ROOT, 'server', 'build_schedule.js'),
  nodeGrades: path.join(ROOT, 'server', 'build_grades_gxk_exams.js'),
};

const results = [];

function pass(name, detail) {
  results.push({ name: name, ok: true });
  console.log('[PASS] ' + name + (detail ? ' — ' + detail : ''));
}
function fail(name, detail) {
  results.push({ name: name, ok: false });
  console.log('[FAIL] ' + name + (detail ? ' — ' + detail : ''));
}
function note(name, detail) {
  console.log('[NOTE] ' + name + (detail ? ' — ' + detail : ''));
}

function readSource(file) {
  return fs.readFileSync(file, 'utf8');
}

// ── 通用：去注释 + 统一空白（保留原始行号用于报错定位）──
function normalizeLines(src) {
  const out = [];
  let inBlock = false;
  src.split(/\r?\n/).forEach(function (raw, idx) {
    let t = raw.trim();
    if (inBlock) {
      const end = t.indexOf('*/');
      if (end === -1) return;
      t = t.slice(end + 2).trim();
      inBlock = false;
      if (!t) return;
    }
    while (t.indexOf('/*') === 0) {
      const end = t.indexOf('*/');
      if (end === -1) { inBlock = true; t = ''; break; }
      t = t.slice(end + 2).trim();
    }
    if (!t) return;
    if (t.indexOf('//') === 0) return;
    out.push({ line: idx + 1, text: t });
  });
  return out;
}

// ── 通用：从源码里抽取函数源码文本（不 require，避免模块副作用）──
function extractFunctionSource(src, name) {
  const idx = src.indexOf('function ' + name + '(');
  if (idx === -1) return null;
  const braceStart = src.indexOf('{', idx);
  if (braceStart === -1) return null;
  let depth = 0;
  let i = braceStart;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) break; }
  }
  return src.slice(idx, i + 1);
}

// ── 通用：抽取函数（可执行）──
function extractFunction(src, name) {
  const text = extractFunctionSource(src, name);
  if (!text) return null;
  const quiet = { log: function () {}, warn: function () {}, error: function () {} };
  try {
    return new Function('console', 'return (' + text + ');')(quiet);
  } catch (e) {
    return null;
  }
}

// ── 通用：抽取学期过滤谓词（filter 回调里最后一条 return 表达式）──
function extractTermPredicate(src) {
  const m = /\.filter\s*\(\s*function\s*\(\s*it\s*\)\s*\{/.exec(src);
  if (!m) return null;
  const bodyStart = m.index + m[0].length;
  let depth = 1;
  let i = bodyStart;
  for (; i < src.length && depth > 0; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') depth--;
  }
  const body = src.slice(bodyStart, i - 1);
  const lastReturn = body.lastIndexOf('return');
  if (lastReturn === -1) return null;
  const expr = body.slice(lastReturn + 6).trim().replace(/;\s*$/, '');
  return { expr: expr, body: body };
}

// ── 通用：抽取学期常量（yearText / term）──
function extractTerm(src) {
  const y = /yearText:\s*'([^']*)'/.exec(src);
  const t = /\bterm:\s*(\d+)/.exec(src);
  if (!y || !t) return null;
  return { xnmc: y[1], xqmc: String(parseInt(t[1], 10)) };
}

// ── 通用：编译「学期匹配器」
// 两种形态都支持：
//   1) 过滤谓词内联写比较表达式（旧形态）
//   2) 过滤谓词委托给辅助函数（如 isCurrentTerm(it)，新形态）
// CURRENT_TERM 会被替换成字面量，辅助函数因此可以脱离模块作用域独立求值。
function compileTermMatcher(src) {
  const pred = extractTermPredicate(src);
  if (!pred) return null;
  const term = extractTerm(src);
  if (!term) return null;
  const termLit = JSON.stringify(term);
  const call = /^\s*([A-Za-z_$][\w$]*)\s*\(/.exec(pred.expr);
  let srcText = null;
  let kind = 'inline';
  let name = null;
  if (call && call[1] !== 'String') {
    const helperSrc = extractFunctionSource(src, call[1]);
    if (helperSrc) { srcText = helperSrc; kind = 'helper'; name = call[1]; }
  }
  if (!srcText) srcText = 'function (it) { return (' + pred.expr + '); }';
  const injected = srcText.replace(/\bCURRENT_TERM\b/g, termLit);
  let fn = null;
  try {
    fn = new Function('return (' + injected + ');')();
  } catch (e) {
    fn = null;
  }
  return { kind: kind, name: name, src: srcText, fn: fn, term: term, expr: pred.expr };
}

// ══════════════════════════════════════════════════════════════════
// 检查 1：A/B 文本一致性
// ══════════════════════════════════════════════════════════════════
function checkTextParity(sources) {
  const a = normalizeLines(sources.app);
  const b = normalizeLines(sources.cloud);
  const diffs = [];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i++) {
    const la = a[i];
    const lb = b[i];
    const ta = la ? la.text : '<缺失>';
    const tb = lb ? lb.text : '<缺失>';
    if (ta !== tb) {
      diffs.push('第' + (i + 1) + ' 行  A[' + (la ? la.line : '-') + ']: ' + ta +
        '  ≠  B[' + (lb ? lb.line : '-') + ']: ' + tb);
    }
  }
  if (!diffs.length) {
    pass('检查1 A/B 文本一致性', 'PARITY OK —— 去注释后 ' + a.length + ' 行完全相同');
    return true;
  }
  fail('检查1 A/B 文本一致性', 'PARITY BROKEN —— ' + diffs.length + ' 行不同：');
  diffs.slice(0, 40).forEach(function (d) { console.log('       ' + d); });
  if (diffs.length > 40) console.log('       ...（其余 ' + (diffs.length - 40) + ' 行略）');
  return false;
}

// ══════════════════════════════════════════════════════════════════
// 检查 2：parseWeeks 三副本行为一致性
// ══════════════════════════════════════════════════════════════════
const WEEK_INPUTS = [
  '1-16周', '13-16周', '1-8周', '3周', '8周', '19周', '5-13周(单)',
  '12-13周,15-17周(单)', '2周,7周,11-13周(单)', '6-8周(双)',
  '2-4周(双),7周,10-12周(双)', '1-9周,12-14周', '1-3周,5-9周,12-16周', '1周,2周',
  '未知', '',
];

function checkParseWeeksParity(sources, impls) {
  const missing = ['app', 'cloud', 'nodeSchedule'].filter(function (k) { return !impls[k]; });
  if (missing.length) {
    fail('检查2 parseWeeks 三副本一致性', '无法取得实现：' + missing.join(', '));
    return false;
  }
  const diffs = [];
  WEEK_INPUTS.forEach(function (input) {
    const a = impls.app(input);
    const c = impls.cloud(input);
    const n = impls.nodeSchedule(input);
    const sa = JSON.stringify(a);
    const sc = JSON.stringify(c);
    const sn = JSON.stringify(n);
    if (sa !== sc || sa !== sn) {
      diffs.push('输入 ' + JSON.stringify(input) + '  A=' + sa + '  B=' + sc + '  C=' + sn);
    }
  });
  if (!diffs.length) {
    pass('检查2 parseWeeks 三副本一致性', WEEK_INPUTS.length + ' 条输入，A/B/C 输出逐元素相同');
    return true;
  }
  fail('检查2 parseWeeks 三副本一致性', diffs.length + ' 条输入三份输出不同：');
  diffs.forEach(function (d) { console.log('       ' + d); });
  return false;
}

// ══════════════════════════════════════════════════════════════════
// 检查 3：学期过滤语义（三份必须一致）
// ══════════════════════════════════════════════════════════════════
function checkTermFilter(sources) {
  const copies = ['app', 'cloud', 'nodeSchedule'];
  const matchers = {};
  let bad = false;
  copies.forEach(function (key) {
    const src = sources[key];
    if (!src) { fail('检查3 学期过滤 · ' + key, '源文件缺失'); bad = true; return; }
    const m = compileTermMatcher(src);
    if (!m || !m.fn) { fail('检查3 学期过滤 · ' + key, '无法编译学期匹配器'); bad = true; return; }
    matchers[key] = m;
    if (!/CURRENT_TERM\.xnmc/.test(m.src) || !/CURRENT_TERM\.xqmc/.test(m.src)) {
      fail('检查3 学期过滤 · ' + key,
        '学期匹配逻辑未同时引用 CURRENT_TERM.xnmc 与 CURRENT_TERM.xqmc：' + m.src.replace(/\s+/g, ' '));
      bad = true;
    }
  });
  if (bad) return false;

  const term = matchers.app.term;
  const probes = [
    { name: '当前学期精确匹配(应接受)', item: { xnmc: term.xnmc, xqmc: term.xqmc }, expect: true },
    { name: '旧学年(应排除)', item: { xnmc: '2025-2026', xqmc: term.xqmc }, expect: false },
    { name: '同学年不同学期(应排除)', item: { xnmc: term.xnmc, xqmc: '2' }, expect: false },
    { name: '无学期字段(应排除)', item: { xnmc: undefined, xqmc: undefined, xnm: undefined }, expect: false },
    { name: '缺 xqmc(应排除)', item: { xnmc: term.xnmc }, expect: false },
    { name: 'xqmc 数字型(应与字符串型同判)', item: { xnmc: term.xnmc, xqmc: 1 }, expect: null },
    { name: '带后缀学期名(放宽探针)', item: { xnmc: term.xnmc + '学年第1学期', xqmc: term.xqmc }, expect: null },
  ];
  const answers = {};
  let ok = true;
  probes.forEach(function (probe) {
    const row = {};
    copies.forEach(function (key) {
      row[key] = !!(matchers[key].fn(probe.item));
    });
    answers[probe.name] = row;
    const same = copies.every(function (key) { return row[key] === row.app; });
    if (!same) {
      ok = false;
      fail('检查3 学期过滤 · 探针「' + probe.name + '」', '三份判定不一致：' + JSON.stringify(row));
      return;
    }
    if (probe.expect !== null && row.app !== probe.expect) {
      ok = false;
      fail('检查3 学期过滤 · 探针「' + probe.name + '」', '判定为 ' + row.app + '，期望 ' + probe.expect);
      return;
    }
    console.log('       探针「' + probe.name + '」 → ' + row.app + '（三份一致）');
  });
  if (!ok) return false;

  // 学期匹配是「严格相等」还是「包含/前缀放宽」？
  const style = copies.map(function (key) {
    const soft = /indexOf|includes|startsWith|slice\(|\.match\(|\.test\(|substr|substring/.test(matchers[key].src);
    return soft ? 'SOFT' : 'STRICT';
  });
  const shapes = copies.map(function (key) {
    return key + '=' + matchers[key].kind + (matchers[key].name ? '(' + matchers[key].name + ')' : '');
  }).join(', ');
  if (style[0] !== style[1] || style[1] !== style[2]) {
    fail('检查3 学期过滤 · 比较方式', '三份不一致：' + copies.map(function (k, i) { return k + '=' + style[i]; }).join(', '));
    return false;
  }
  if (style[0] === 'STRICT') {
    note('检查3 学期过滤 · 比较方式',
      'STRICT（严格相等 xnmc === CURRENT_TERM.xnmc，尚未放宽）—— 另一路正在放宽，本项不判失败');
  } else {
    note('检查3 学期过滤 · 比较方式', 'SOFT（已放宽为包含/前缀匹配）· 形态：' + shapes);
  }
  pass('检查3 学期过滤 · 三副本语义一致', '当前学期=' + term.xnmc + ' 第' + term.xqmc + '学期 · ' + shapes);
  return true;
}

// ══════════════════════════════════════════════════════════════════
// 检查 4：gxk 判据
// ══════════════════════════════════════════════════════════════════
function checkGxkCriterion(sources, impls) {
  const GXK_CRITERION = "c.type === '通识选修课'";
  const carriers = ['app', 'cloud', 'nodeGrades'];
  // 基准写法取自 A（miniprogram/utils/build.js）
  const refLine = (sources.app || '').split(/\r?\n/).filter(function (l) { return l.indexOf(GXK_CRITERION) !== -1; })[0] || '';
  const normRef = refLine.replace(/[\s;]/g, '');
  let ok = true;
  carriers.forEach(function (key) {
    const src = sources[key];
    if (!src) { fail('检查4 gxk 判据 · ' + key, '源文件不存在'); ok = false; return; }
    if (src.indexOf(GXK_CRITERION) === -1) {
      fail('检查4 gxk 判据 · ' + key, '未找到判据 ' + GXK_CRITERION);
      ok = false;
      return;
    }
    const line = src.split(/\r?\n/).filter(function (l) { return l.indexOf(GXK_CRITERION) !== -1; })[0];
    const norm = line.replace(/[\s;]/g, '');
    if (key === 'app') {
      if (!norm) { fail('检查4 gxk 判据 · ' + key, '判据所在行为空'); ok = false; }
      return;
    }
    if (norm !== normRef) {
      fail('检查4 gxk 判据 · ' + key, '判据写法与 A 不一致：A=「' + normRef + '」 本份=「' + norm + '」');
      ok = false;
    }
  });
  if (!ok) return false;

  // 行为层：A/B 的 buildGxk 必须选出同一批课程
  const fake = {
    courses: [
      { courseName: '公选A', courseCode: 'C1', type: '通识选修课', group: 'g1', score: '90', gp: '4', credit: 2, yearText: '2024-2025', term: '1', teachingClass: 't', teacher: 'x', examMode: 'm', nature: 'n' },
      { courseName: '专业课', courseCode: 'C2', type: '必修课', group: 'g2', score: '80', gp: '3', credit: 3, yearText: '2024-2025', term: '1', teachingClass: 't', teacher: 'y', examMode: 'm', nature: 'n' },
    ],
  };
  const ga = impls.app.buildGxk(fake);
  const gc = impls.cloud.buildGxk(fake);
  if (JSON.stringify(ga.courses) !== JSON.stringify(gc.courses)) {
    fail('检查4 gxk 判据 · 行为', 'A/B 的 buildGxk 输出不同');
    return false;
  }
  if (ga.courses.length !== 1 || ga.courses[0].courseName !== '公选A') {
    fail('检查4 gxk 判据 · 行为', '未按 通识选修课 正确筛出课程，实际：' + JSON.stringify(ga.courses.map(function (c) { return c.courseName; })));
    return false;
  }
  pass('检查4 gxk 判据', '三份均为 ' + GXK_CRITERION + '，A/B 行为一致（仅选出「公选A」）');
  return true;
}

// ══════════════════════════════════════════════════════════════════
// 主流程
// ══════════════════════════════════════════════════════════════════
function main() {
  console.log('=== 构建副本一致性检查 (check_build_parity) ===');
  const sources = {};
  for (const key in FILES) {
    const file = FILES[key];
    if (!fs.existsSync(file)) {
      fail('读取 ' + key, '文件不存在：' + file);
      sources[key] = null;
      continue;
    }
    sources[key] = readSource(file);
  }

  // A/B 必须是「无外部依赖、无副作用」的模块，才能安全 require
  ['app', 'cloud'].forEach(function (key) {
    const src = sources[key] || '';
    const bad = ['require(', 'wx.', 'process.', 'setTimeout', 'setInterval', 'fs.'].filter(function (t) {
      return src.indexOf(t) !== -1;
    });
    if (bad.length) {
      fail('副作用检查 · ' + key, '源码含外部依赖/副作用标记：' + bad.join(', '));
    } else {
      pass('副作用检查 · ' + key, '无 require/wx/process/fs/定时器，可安全 require');
    }
  });

  const impls = {};
  try {
    const appMod = require(FILES.app);
    const cloudMod = require(FILES.cloud);
    impls.app = appMod.parseWeeks;
    impls.cloud = cloudMod.parseWeeks;
    impls.appBuildGxk = appMod.buildGxk;
    impls.cloudBuildGxk = cloudMod.buildGxk;
  } catch (e) {
    fail('加载 A/B 模块', e.message);
  }
  if (sources.nodeSchedule) {
    impls.nodeSchedule = extractFunction(sources.nodeSchedule, 'parseWeeks');
  }

  checkTextParity(sources);
  checkParseWeeksParity(sources, impls);
  checkTermFilter(sources);

  const gxkImpls = {
    app: impls.appBuildGxk ? { buildGxk: impls.appBuildGxk } : null,
    cloud: impls.cloudBuildGxk ? { buildGxk: impls.cloudBuildGxk } : null,
  };
  if (gxkImpls.app && gxkImpls.cloud) checkGxkCriterion(sources, gxkImpls);
  else fail('检查4 gxk 判据', 'A/B 的 buildGxk 不可用');

  const failed = results.filter(function (r) { return !r.ok; });
  console.log('---');
  console.log('summary: ' + (results.length - failed.length) + '/' + results.length + ' PASS' +
    (failed.length ? '，' + failed.length + ' FAIL' : ''));
  if (failed.length) {
    failed.forEach(function (r) { console.log('  FAILED: ' + r.name); });
    process.exit(1);
  }
  console.log('ALL CHECKS PASSED');
  process.exit(0);
}

main();
