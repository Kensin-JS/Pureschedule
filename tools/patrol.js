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
 *   ⑦   全仓隐私扫描，包括 server、tools、测试、Markdown 和根目录配置
 *   ⑧   产物一致性：miniprogram/data/snapshot.js + server/public/exams.json + grades.json
 *
 * 用法（项目根目录）：
 *   node tools/patrol.js [--skip-sim] [--json]
 *
 *   --skip-sim  跳过 ⑥ sim-smoke（不连 IDE 端口）
 *   --json      只输出 JSON（results + summary），供巡检面板解析
 *
 * 可在根目录 .privacy-patterns 或 KB_PRIVACY_PATTERNS 中追加正则，不能覆盖内置规则。
 * 本地项目配置只豁免相应的应用标识，公开工程无此豁免。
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
function checkPrivacy() {
  const { scan } = require('./privacy')
  const result = scan(ROOT, { publicTree: !fs.existsSync(path.join(ROOT, '.private-project')) })
  record('7', '全仓隐私扫描', result.hits.length ? 'FAIL' : 'PASS',
    result.files + ' 个文件，' + result.hits.length + ' 处命中 ' + result.hits.slice(0, 20).join(' '))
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
  const check = runNode('tools/verify-client.js');
  record('5b', '页面路由、事件和分包引用', check.status === 0 ? 'PASS' : 'FAIL', combined(check).trim().slice(0, 480));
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
