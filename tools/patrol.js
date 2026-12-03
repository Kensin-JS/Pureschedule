#!/usr/bin/env node
/**
 * tools/patrol.js —— 一键巡检：把每轮巡检的回归步骤固化成一条命令
 *
 * 覆盖（任一项 FAIL → 退出码 1）：
 *   ①   node tests/mock-e2e/run_all.js              mock 端到端套件（贴「总计」行）
 *   ②   node server/check_build_parity.js           构建副本一致性（贴 summary）
 *   ③   node server/test_snapshot_shape.js          快照形状 / 隐私护栏（贴 summary）
 *   ④   node server/test_week_parser_current.js     parseWeeks 当前行为基线（贴 summary）
 *   ④b  node server/test_week_parser_spec.js        parseWeeks 参考规格对照（贴 summary）
 *   ⑤   node --check 全部 miniprogram / cloudfunctions 下的 .js   语法检查
 *   ⑥   node tools/sim-smoke.js                     模拟器冒烟（只连本机 IDE 端口 9421）
 *   ⑦   隐私 grep：miniprogram/ cloudfunctions/ tests/ 下 *.js *.wxml *.json *.html
 *   ⑧   产物一致性：miniprogram/data/snapshot.js + server/public/exams.json + grades.json
 *
 * 用法（项目根目录）：
 *   node tools/patrol.js [--skip-sim] [--json]
 *
 *   --skip-sim  跳过 ⑥ sim-smoke（不连 IDE 端口）
 *   --json      只输出 JSON（results + summary），供巡检面板解析
 *
 * 隐私 grep 说明（重要，脚本内不写任何真实身份字面量）：
 *   内置的是**通用正则骨架**（12 位纯数字 / 11 位纯数字，覆盖学号/手机号形态）。
 *   需要更精确的模式时，从环境变量 KB_PRIVACY_PATTERNS 或项目根的 .privacy-patterns
 *   读取（两者格式一致：JSON 数组，或每行一个正则）。读取后会**覆盖**内置骨架，例如：
 *     # .privacy-patterns（每行一个正则）
 *     \b2024\d{8}\b
 *     陈某某
 *   也可用环境变量一次注入：$env:KB_PRIVACY_PATTERNS='["\b\d{12}\b","张三"]'
 *
 * 默认排除：tests/mock-e2e/（HANDOVER §8.8 明确为「假身份，含隐私字段以验证脱敏」的
 * mock fixtures）。可用 KB_PRIVACY_EXCLUDE 追加排除项（逗号或换行分隔）。
 *
 * sim-smoke 说明：只连接本机开发者工具自动化端口（默认 9421）。端口未开 → SKIP，不算 FAIL。
 *
 * 退出码：全部 PASS / SKIP → 0；任一 FAIL → 1。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const net = require('net');
const cp = require('child_process');

const ROOT = path.join(__dirname, '..');
const ITEM_TIMEOUT = 120000; // 每项超时 120s
const SIM_PORT = 9421;        // 本机 IDE 自动化端口

// ---------------------------------------------------------------------------
// 参数
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const args = { skipSim: false, json: false, help: false };
  for (const a of argv) {
    if (a === '--skip-sim') args.skipSim = true;
    else if (a === '--json') args.json = true;
    else if (a === '--help' || a === '-h') args.help = true;
  }
  return args;
}

const USAGE = [
  '用法: node tools/patrol.js [--skip-sim] [--json]',
  '',
  '  --skip-sim  跳过 ⑥ sim-smoke（不连本机 IDE 端口 9421）',
  '  --json      以 JSON 输出全部结果与汇总（供面板解析）',
  '',
  '退出码：任一 FAIL → 1；否则 0。',
].join('\n');

// ---------------------------------------------------------------------------
// 输出 / 结果
// ---------------------------------------------------------------------------
const state = { json: false };
function out(line) { if (!state.json) console.log(line); }

const results = [];
function record(id, name, status, detail) {
  results.push({ id: id, name: name, status: status, detail: detail });
}

// ---------------------------------------------------------------------------
// 子进程
// ---------------------------------------------------------------------------
function runNode(scriptRel, extraArgs) {
  const script = path.join(ROOT, scriptRel);
  const r = cp.spawnSync(process.execPath, [script].concat(extraArgs || []), {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: ITEM_TIMEOUT,
    maxBuffer: 64 * 1024 * 1024,
    env: Object.assign({}, process.env),
  });
  return r;
}

function combined(r) {
  return String(r.stdout || '') + String(r.stderr || '');
}

function runStatusNote(r) {
  if (r.error) return '异常：' + r.error.message;
  if (r.signal) return '被信号终止：' + r.signal;
  return '';
}

// ---------------------------------------------------------------------------
// ① mock 端到端套件
// ---------------------------------------------------------------------------
function checkRunAll() {
  const r = runNode('tests/mock-e2e/run_all.js');
  const m = /总计: (\d+)\/(\d+) 断言通过，(\d+) 个测试文件失败/.exec(combined(r));
  const ok = r.status === 0 && m !== null && Number(m[3]) === 0;
  const detail = m ? m[0] : (runStatusNote(r) || ('未解析到「总计」行，exit=' + r.status));
  record('1', 'mock 端到端套件 (tests/mock-e2e/run_all.js)', ok ? 'PASS' : 'FAIL', detail);
}

// ---------------------------------------------------------------------------
// ② 构建副本一致性
// ---------------------------------------------------------------------------
function checkParity() {
  const r = runNode('server/check_build_parity.js');
  const m = /summary: (\d+)\/(\d+) PASS/.exec(combined(r));
  const ok = r.status === 0 && m !== null && Number(m[1]) === Number(m[2]);
  const detail = m ? m[0] : (runStatusNote(r) || ('未解析到 summary，exit=' + r.status));
  record('2', '构建副本一致性 (server/check_build_parity.js)', ok ? 'PASS' : 'FAIL', detail);
}

// ---------------------------------------------------------------------------
// ③ 快照形状 / 隐私护栏
// ---------------------------------------------------------------------------
function checkSnapshotShape() {
  const r = runNode('server/test_snapshot_shape.js');
  const m = /summary: (\d+)\/(\d+) PASS/.exec(combined(r));
  const ok = r.status === 0 && m !== null && Number(m[1]) === Number(m[2]);
  const detail = m ? m[0] : (runStatusNote(r) || ('未解析到 summary，exit=' + r.status));
  record('3', '快照形状/隐私护栏 (server/test_snapshot_shape.js)', ok ? 'PASS' : 'FAIL', detail);
}

// ---------------------------------------------------------------------------
// ④ parseWeeks 当前行为基线
// ---------------------------------------------------------------------------
function checkWeekCurrent() {
  const r = runNode('server/test_week_parser_current.js');
  const m = /summary: (\d+)\/(\d+) PASS/.exec(combined(r));
  const ok = r.status === 0 && m !== null && Number(m[1]) === Number(m[2]);
  const detail = m ? m[0] : (runStatusNote(r) || ('未解析到 summary，exit=' + r.status));
  record('4', 'parseWeeks 当前行为基线 (server/test_week_parser_current.js)', ok ? 'PASS' : 'FAIL', detail);
}

// ---------------------------------------------------------------------------
// ④b parseWeeks 参考规格对照
// ---------------------------------------------------------------------------
function checkWeekSpec() {
  const r = runNode('server/test_week_parser_spec.js');
  const m = /summary: PASS (\d+) \/ KNOWN-DEV (\d+) \/ FAIL (\d+) \/ 共 (\d+) 条/.exec(combined(r));
  const ok = r.status === 0 && m !== null && Number(m[3]) === 0;
  const detail = m ? m[0] : (runStatusNote(r) || ('未解析到 summary，exit=' + r.status));
  record('4b', 'parseWeeks 参考规格对照 (server/test_week_parser_spec.js)', ok ? 'PASS' : 'FAIL', detail);
}

// ---------------------------------------------------------------------------
// ⑤ node --check 语法检查
// ---------------------------------------------------------------------------
function walkFiles(dir, fn) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name.charAt(0) === '.') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, fn);
    else if (e.isFile()) fn(p);
  }
}

function checkNodeSyntax() {
  const files = [];
  ['miniprogram', 'cloudfunctions'].forEach(function (d) {
    walkFiles(path.join(ROOT, d), function (f) {
      if (path.extname(f).toLowerCase() === '.js') files.push(f);
    });
  });
  files.sort();
  const failed = [];
  for (const f of files) {
    const r = cp.spawnSync(process.execPath, ['--check', f], {
      cwd: ROOT, encoding: 'utf8', timeout: ITEM_TIMEOUT,
    });
    if (r.status !== 0) failed.push(path.relative(ROOT, f).split(path.sep).join('/'));
  }
  const ok = failed.length === 0 && files.length > 0;
  const detail = failed.length === 0
    ? '通过 ' + files.length + ' 个文件 node --check，0 失败'
    : '失败 ' + failed.length + '/' + files.length + ' 个：' + failed.join(', ');
  record('5', '语法检查 node --check (miniprogram + cloudfunctions)', ok ? 'PASS' : 'FAIL', detail);
}

// ---------------------------------------------------------------------------
// ⑥ sim-smoke（只连本机 IDE 端口）
// ---------------------------------------------------------------------------
function portOpen(port, host, timeoutMs) {
  return new Promise(function (resolve) {
    const s = new net.Socket();
    let done = false;
    function finish(v) {
      if (done) return;
      done = true;
      try { s.destroy(); } catch (_) { /* ignore */ }
      resolve(v);
    }
    s.setTimeout(timeoutMs);
    s.once('connect', function () { finish(true); });
    s.once('timeout', function () { finish(false); });
    s.once('error', function () { finish(false); });
    try { s.connect(port, host); } catch (_) { finish(false); }
  });
}

async function checkSimSmoke(args) {
  if (args.skipSim) {
    record('6', '模拟器冒烟 (tools/sim-smoke.js)', 'SKIP', '--skip-sim，跳过 sim-smoke');
    return;
  }
  const open = await portOpen(SIM_PORT, '127.0.0.1', 3000);
  if (!open) {
    record('6', '模拟器冒烟 (tools/sim-smoke.js)', 'SKIP',
      '本机 IDE 自动化端口 ' + SIM_PORT + ' 未开（SKIP，不算 FAIL）');
    return;
  }
  const r = runNode('tools/sim-smoke.js', ['--json']);
  let parsed = null;
  try { parsed = JSON.parse(String(r.stdout || '').trim()); } catch (_) { parsed = null; }
  const ok = r.status === 0 && parsed !== null && parsed.ok === true && parsed.total > 0;
  const detail = parsed ? ('汇总 ' + parsed.passed + '/' + parsed.total) : (runStatusNote(r) || ('未解析到汇总，exit=' + r.status));
  record('6', '模拟器冒烟 (tools/sim-smoke.js)', ok ? 'PASS' : 'FAIL', detail);
}

// ---------------------------------------------------------------------------
// ⑦ 隐私 grep
// ---------------------------------------------------------------------------
const SCAN_ROOTS = ['miniprogram', 'cloudfunctions', 'tests'];
const SCAN_EXTS = { '.js': true, '.wxml': true, '.json': true, '.html': true };
const DEFAULT_EXCLUDES = ['tests/mock-e2e'];

// 内置通用正则骨架（不含任何真实身份字面量）
const DEFAULT_PRIVACY_PATTERNS = [
  { name: '12 位纯数字（学号形态）', re: /\b\d{12}\b/ },
  { name: '11 位纯数字（手机号形态）', re: /\b\d{11}\b/ },
];

function parsePatternText(raw) {
  const s = String(raw).trim();
  if (s.charAt(0) === '[') {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr)) return arr.map(String);
    } catch (_) { /* 回退按行解析 */ }
  }
  return s.split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
}

function loadPrivacyPatterns() {
  let raw = process.env.KB_PRIVACY_PATTERNS;
  if (!raw) {
    const f = path.join(ROOT, '.privacy-patterns');
    if (fs.existsSync(f)) raw = fs.readFileSync(f, 'utf8');
  }
  if (!raw) return DEFAULT_PRIVACY_PATTERNS;
  return parsePatternText(raw).map(function (s, i) {
    try { return { name: 'pattern#' + (i + 1), re: new RegExp(s) }; }
    catch (e) { return { name: 'pattern#' + (i + 1) + '(非法)', re: null }; }
  }).filter(function (p) { return p.re !== null; });
}

function loadExcludes() {
  const list = DEFAULT_EXCLUDES.slice();
  const extra = process.env.KB_PRIVACY_EXCLUDE;
  if (extra) {
    extra.split(/[,\n]/).map(function (s) { return s.trim(); }).filter(Boolean).forEach(function (s) { list.push(s); });
  }
  return list;
}

function isExcluded(rel, excludes) {
  const r = rel.split(path.sep).join('/');
  if (r.split('/').indexOf('node_modules') !== -1) return true;
  return excludes.some(function (ex) {
    const e = String(ex).replace(/^\/+|\/+$/g, '');
    if (!e) return false;
    return r === e || r.indexOf(e + '/') === 0 || r.indexOf('/' + e + '/') !== -1;
  });
}

function checkPrivacy() {
  const patterns = loadPrivacyPatterns();
  const excludes = loadExcludes();
  const hits = [];
  let files = 0;
  SCAN_ROOTS.forEach(function (root) {
    walkFiles(path.join(ROOT, root), function (file) {
      if (!SCAN_EXTS[path.extname(file).toLowerCase()]) return;
      const rel = path.relative(ROOT, file).split(path.sep).join('/');
      if (isExcluded(rel, excludes)) return;
      files++;
      let lines;
      try { lines = fs.readFileSync(file, 'utf8').split(/\r?\n/); } catch (_) { return; }
      lines.forEach(function (line, i) {
        for (const p of patterns) {
          if (p.re.test(line)) { hits.push(rel + ':' + (i + 1)); break; }
        }
      });
    });
  });
  hits.sort();
  const ok = hits.length === 0;
  const shown = hits.slice(0, 20).join('  ');
  const detail = ok
    ? '扫描 ' + files + ' 个文件，0 命中（内置骨架 ' + patterns.length + ' 条）'
    : '命中 ' + hits.length + ' 处：' + shown + (hits.length > 20 ? ' …' : '');
  record('7', '隐私 grep (miniprogram/ cloudfunctions/ tests/)', ok ? 'PASS' : 'FAIL', detail);
}

// ---------------------------------------------------------------------------
// ⑧ 产物一致性
// ---------------------------------------------------------------------------
function checkArtifacts() {
  const problems = [];

  // snapshot.js：< 2KB 且四分区为 null
  const snapPath = path.join(ROOT, 'miniprogram', 'data', 'snapshot.js');
  let snapRaw = '';
  try { snapRaw = fs.readFileSync(snapPath, 'utf8'); } catch (e) { problems.push('snapshot.js 读取失败：' + e.message); }
  let snapObj = null;
  try {
    delete require.cache[require.resolve(snapPath)];
    snapObj = require(snapPath);
  } catch (e) { problems.push('snapshot.js 加载失败：' + e.message); }
  const snapBytes = Buffer.byteLength(snapRaw, 'utf8');
  if (snapBytes >= 2048) problems.push('snapshot.js 体积 ' + snapBytes + 'B ≥ 2KB');
  const parts = ['schedule', 'grades', 'gxk', 'exams'];
  const allNull = parts.every(function (k) { return snapObj !== null && snapObj[k] === null; });
  if (!allNull) problems.push('snapshot.js 四分区未全为 null');

  // exams.json：不含 "nature" / "enrolled"（server/public 仅本地导出时存在）
  const examsPath = path.join(ROOT, 'server', 'public', 'exams.json');
  const hasExams = fs.existsSync(examsPath);
  if (hasExams) {
    let examsRaw = '';
    try { examsRaw = fs.readFileSync(examsPath, 'utf8'); } catch (e) { problems.push('exams.json 读取失败：' + e.message); }
    if (/"nature"/.test(examsRaw)) problems.push('exams.json 含 "nature"');
    if (/"enrolled"/.test(examsRaw)) problems.push('exams.json 含 "enrolled"');
  }

  // grades.json：不含 "majorName"（server/public 仅本地导出时存在）
  const gradesPath = path.join(ROOT, 'server', 'public', 'grades.json');
  const hasGrades = fs.existsSync(gradesPath);
  if (hasGrades) {
    let gradesRaw = '';
    try { gradesRaw = fs.readFileSync(gradesPath, 'utf8'); } catch (e) { problems.push('grades.json 读取失败：' + e.message); }
    if (/"majorName"/.test(gradesRaw)) problems.push('grades.json 含 "majorName"');
  }

  const ok = problems.length === 0;
  const pubNote = (hasExams || hasGrades)
    ? 'exams.json 无 nature/enrolled；grades.json 无 majorName'
    : 'server/public 未生成（已跳过）';
  const detail = ok
    ? 'snapshot.js ' + snapBytes + 'B 四分区 null；' + pubNote
    : problems.join('；');
  record('8', '产物一致性 (snapshot.js / exams.json / grades.json)', ok ? 'PASS' : 'FAIL', detail);
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(USAGE); return 0; }
  state.json = args.json;

  if (!state.json) {
    out('=== kb-miniprogram 一键巡检 (tools/patrol.js) ===');
    out('项目根：' + ROOT);
    out('');
  }

  checkRunAll();
  checkParity();
  checkSnapshotShape();
  checkWeekCurrent();
  checkWeekSpec();
  checkNodeSyntax();
  await checkSimSmoke(args);
  checkPrivacy();
  checkArtifacts();

  const pass = results.filter(function (r) { return r.status === 'PASS'; }).length;
  const fail = results.filter(function (r) { return r.status === 'FAIL'; }).length;
  const skip = results.filter(function (r) { return r.status === 'SKIP'; }).length;

  if (state.json) {
    console.log(JSON.stringify({
      root: ROOT,
      results: results,
      summary: { pass: pass, fail: fail, skip: skip, ok: fail === 0 },
    }, null, 2));
  } else {
    results.forEach(function (r) {
      out('[' + r.status + '] ' + r.id + '. ' + r.name + ' — ' + r.detail);
    });
    out('');
    out('巡检汇总 ' + pass + ' PASS / ' + fail + ' FAIL / ' + skip + ' SKIP');
  }

  return fail > 0 ? 1 : 0;
}

main().then(function (code) {
  process.exitCode = code;
}).catch(function (e) {
  // 兜底：巡检脚本自身异常也要给出明确 FAIL，而不是裸崩
  console.error('[FAIL] patrol 自身异常 — ' + (e && e.message ? e.message : String(e)));
  process.exitCode = 1;
});
