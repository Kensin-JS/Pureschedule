#!/usr/bin/env node
/**
 * tools/sim-smoke.js —— 模拟器冒烟验收（可复用，一键回归）
 *
 * 只连接本机「开发者工具自动化端口」（默认 ws://127.0.0.1:9421），
 * 不调用任何云函数、不访问教务域名、不修改页面 data，仅做只读渲染断言。
 *
 * 用法：
 *   node tools/sim-smoke.js [--ws ws://127.0.0.1:9421] [--automator-dir <path>] [--json]
 *
 * 参数：
 *   --ws            自动化端口 ws 地址（默认 ws://127.0.0.1:9421）
 *   --automator-dir  miniprogram-automator 所在目录（含 node_modules），
 *                   默认取环境变量 KB_AUTOMATOR_DIR，否则 %TEMP%/kb-automator
 *   --json          输出 JSON（供巡检解析），否则输出人读行
 *
 * 退出码：全部 PASS → 0；任一 FAIL → 1。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRequire } = require('module');

const DEFAULT_WS = 'ws://127.0.0.1:9421';
const STEP_TIMEOUT = 8000;   // 每步 ≤ 8s
const TOTAL_TIMEOUT = 60000; // 总超时 60s

// ---------------------------------------------------------------------------
// 参数解析
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const args = { ws: DEFAULT_WS, automatorDir: '', json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') args.json = true;
    else if (a === '--ws') args.ws = argv[++i];
    else if (a === '--automator-dir') args.automatorDir = argv[++i];
  }
  if (!args.ws) args.ws = DEFAULT_WS;
  return args;
}

function resolveAutomatorDir(arg) {
  let dir = arg || process.env.KB_AUTOMATOR_DIR || '';
  if (!dir) dir = path.join(process.env.TEMP || os.tmpdir(), 'kb-automator');
  return path.resolve(dir);
}

// ---------------------------------------------------------------------------
// 输出 / 汇总
// ---------------------------------------------------------------------------
const results = [];
function report(name, passed, detail) {
  results.push({ name, status: passed ? 'PASS' : 'FAIL', detail });
  if (!state.json) console.log((passed ? 'PASS' : 'FAIL') + '  ' + name + '  — ' + detail);
}

const state = { json: false };

function printSummary() {
  const passed = results.filter((r) => r.status === 'PASS').length;
  const total = results.length;
  if (state.json) {
    console.log(JSON.stringify({
      ws: state.ws,
      automatorDir: state.automatorDir,
      results,
      passed,
      total,
      ok: passed === total,
    }, null, 2));
  } else {
    console.log('汇总 ' + passed + '/' + total);
  }
  return passed === total;
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label + ' 超时（>' + (ms / 1000) + 's）')), ms);
    Promise.resolve(promise).then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}

let startedAt = 0;
function checkDeadline() {
  if (Date.now() - startedAt > TOTAL_TIMEOUT) throw new Error('总超时（>60s）');
}

async function guard(name, fn) {
  try {
    checkDeadline();
    const out = await fn();
    report(name, !!out[0], out[1]);
  } catch (e) {
    report(name, false, '异常：' + (e && e.message ? e.message : String(e)));
  }
}

async function textOf(el) {
  try { const t = await el.text(); return t == null ? '' : String(t); } catch (_) { return ''; }
}

async function queryAll(page, selectors) {
  const out = [];
  for (const sel of selectors) {
    try {
      const els = await withTimeout(page.$$(sel), STEP_TIMEOUT, '查询 ' + sel);
      for (const el of els || []) out.push(el);
    } catch (_) { /* 选择器不支持则跳过 */ }
  }
  return out;
}

const TEXT_SELECTORS = ['view', 'button', 'scroll-view', 'picker'];

// 返回文本含 needle 的所有元素（{ el, text }）
async function findByText(page, needle) {
  const els = await queryAll(page, TEXT_SELECTORS);
  const hits = [];
  for (const el of els) {
    const t = await textOf(el);
    if (t && t.indexOf(needle) >= 0) hits.push({ el, t });
  }
  return hits;
}

// 返回文本含 needle 且文本最短（最内层、最可能可点）的元素
async function findDeepestByText(page, needle) {
  const hits = await findByText(page, needle);
  if (!hits.length) return null;
  hits.sort((a, b) => a.t.length - b.t.length);
  return hits[0].el;
}

async function reLaunch(mp, route) {
  const page = await withTimeout(mp.reLaunch('/' + route), STEP_TIMEOUT, 'reLaunch ' + route);
  if (!page || !page.path) throw new Error('reLaunch 未返回页面：' + route);
  return page;
}

async function switchTab(mp, route) {
  const page = await withTimeout(mp.switchTab('/' + route), STEP_TIMEOUT, 'switchTab ' + route);
  if (!page || !page.path) throw new Error('switchTab 未返回页面：' + route);
  return page;
}

// ---------------------------------------------------------------------------
// 用例
// ---------------------------------------------------------------------------

// a. 连接成功 + systemInfo.platform === 'devtools'
async function testConnect() {
  const mp = await withTimeout(state.automator.connect({ wsEndpoint: state.ws }), STEP_TIMEOUT, '连接');
  state.mp = mp;
  let sys = null;
  try { sys = await withTimeout(mp.systemInfo(), STEP_TIMEOUT, 'systemInfo'); } catch (_) { sys = null; }
  const platform = sys && sys.platform;
  const ok = platform === 'devtools';
  return [ok, 'ws=' + state.ws + ' platform=' + JSON.stringify(platform)];
}

// b. index：页面存在；空态下能找到「去登录」或「Cookie 同步」入口
async function testIndex() {
  const mp = state.mp;
  // reLaunch 返回的是导航后的「当前页」。无本地缓存时 sync.guideFirstUse 会在 index.onLoad
  // 里用纯本地 navigateTo 把 login 顶到栈顶（不触网），所以 index 可能不是当前页。
  // 这里先 reLaunch，若当前页不是 index 就 navigateBack 回 index（仍为纯本地导航）再断言。
  await withTimeout(mp.reLaunch('/pages/index/index'), STEP_TIMEOUT, 'reLaunch index');
  await sleep(1500);

  let page = await withTimeout(mp.currentPage(), STEP_TIMEOUT, 'index.currentPage');
  if (!page || page.path !== 'pages/index/index') {
    await withTimeout(mp.navigateBack(), STEP_TIMEOUT, 'index.navigateBack').catch(() => null);
    await sleep(800);
    page = await withTimeout(mp.currentPage(), STEP_TIMEOUT, 'index.currentPage');
  }
  const pageOk = !!page && page.path === 'pages/index/index';
  if (!pageOk) {
    return [false, 'index 未成为当前页，currentPage=' + (page && page.path)];
  }

  const data = await withTimeout(page.data(), STEP_TIMEOUT, 'index.data');
  const empty = !(data && data.semester) || !!(data && data.error);
  if (!empty) {
    return [true, 'index 已加载数据（非空态），仅校验页面存在，path=' + page.path];
  }
  const hits = [];
  for (const needle of ['去登录', 'Cookie 同步']) {
    const h = await findByText(page, needle);
    hits.push({ needle, count: h.length });
    if (h.length > 0) break;
  }
  const ok = hits.some((h) => h.count > 0);
  const detail = '空态入口 ' + JSON.stringify(hits) + ' path=' + page.path;
  return [ok, detail];
}

// b2. index 空态连续 reLaunch 两次，页面栈里 login 最多 1 个（不叠加双跳）
async function testIndexB2() {
  const mp = state.mp;
  await withTimeout(mp.reLaunch('/pages/index/index'), STEP_TIMEOUT, 'b2.reLaunch index 第一次');
  await withTimeout(mp.reLaunch('/pages/index/index'), STEP_TIMEOUT, 'b2.reLaunch index 第二次');
  await sleep(1500);
  const stack = await withTimeout(mp.pageStack(), STEP_TIMEOUT, 'b2.pageStack');
  const paths = (stack || []).map((p) => p && p.path);
  const loginCount = paths.filter((p) => p === 'pages/login/login').length;
  const ok = loginCount <= 1;
  return [ok, 'login 在页面栈中出现 ' + loginCount + ' 次，栈=' + JSON.stringify(paths)];
}

// b3. 原生 tabBar 切换：today <-> settings <-> index
async function testTabBar() {
  const mp = state.mp;
  const todayPage = await switchTab(mp, 'pages/today/today');
  await sleep(600);
  const settingsPage = await switchTab(mp, 'pages/settings/settings');
  await sleep(600);
  await withTimeout(mp.switchTab('/pages/index/index'), STEP_TIMEOUT, 'switchTab pages/index/index');
  await sleep(600);
  let cur = await withTimeout(mp.currentPage(), STEP_TIMEOUT, 'tabBar.currentPage');
  if (cur && cur.path === 'pages/login/login') {
    await withTimeout(mp.navigateBack(), STEP_TIMEOUT, 'tabBar.navigateBack').catch(() => null);
    await sleep(500);
    cur = await withTimeout(mp.currentPage(), STEP_TIMEOUT, 'tabBar.currentPage');
  }
  const ok = todayPage.path === 'pages/today/today'
    && settingsPage.path === 'pages/settings/settings'
    && !!cur && cur.path === 'pages/index/index';
  return [ok, 'today=' + todayPage.path + ' settings=' + settingsPage.path + ' back=' + (cur && cur.path)];
}

// c. 三页空态「去登录」：找到 → tap → 跳 login → navigateBack
async function testEmptyGoLogin(mp, name, route) {
  const page = await reLaunch(mp, route);
  await sleep(800);
  const target = await findDeepestByText(page, '去登录');
  if (!target) return [false, route + ' 未找到文本含「去登录」的元素'];

  await target.tap();
  let cur = null;
  for (let i = 0; i < 10; i++) {
    await sleep(400);
    try { cur = await mp.currentPage(); } catch (_) { cur = null; }
    if (cur && cur.path === 'pages/login/login') break;
  }
  const navOk = !!(cur && cur.path === 'pages/login/login');
  const back = await withTimeout(mp.navigateBack(), STEP_TIMEOUT, 'navigateBack').catch(() => null);
  return [navOk, route + ' tap→currentPage=' + (cur && cur.path) + ' navigateBack=' + (back ? 'ok' : 'noop')];
}

// d. login：三个入口文本 + MFA data 字段
async function testLogin() {
  const mp = state.mp;
  const page = await reLaunch(mp, 'pages/login/login');
  await sleep(700);
  const texts = {};
  let allText = true;
  // 文件导入链路已于 2026-12-02 移除（见 HANDOVER §3.6），登录页不再有「导入数据文件」入口；
  // 改为校验当前登录页真实存在的三个入口：登录并同步 / 暂不登录 / 用 Cookie 同步。
  for (const needle of ['登录并同步', '用 Cookie 同步', '暂不登录']) {
    const hits = await findByText(page, needle);
    texts[needle] = hits.length;
    if (hits.length === 0) allText = false;
  }
  const data = await withTimeout(page.data(), STEP_TIMEOUT, 'login.data');
  const fields = ['mfaVisible', 'mfaHint', 'mfaCode', 'mfaRetryAfter'];
  const missing = fields.filter((f) => !data || !Object.prototype.hasOwnProperty.call(data, f));
  const ok = allText && missing.length === 0;
  const detail = '文本=' + JSON.stringify(texts) + ' 缺字段=' + JSON.stringify(missing);
  return [ok, detail];
}

// e. cookieimport：textarea（或 Cookie placeholder 输入）+「开始同步」按钮
async function testCookieImport() {
  const mp = state.mp;
  const page = await reLaunch(mp, 'pages/cookieimport/cookieimport');
  await sleep(700);

  let hasTextarea = false;
  let hasCookieInput = false;
  const ta = await page.$('textarea').catch(() => null);
  if (ta) {
    hasTextarea = true;
    const ph = await ta.attribute('placeholder').catch(() => '');
    if (ph && String(ph).indexOf('粘贴') >= 0) hasCookieInput = true;
  }
  const inputs = await queryAll(page, ['input']);
  for (const inp of inputs) {
    const ph = await inp.attribute('placeholder').catch(() => '');
    if (ph && String(ph).indexOf('粘贴') >= 0) hasCookieInput = true;
  }

  const syncHits = await findByText(page, '开始同步');
  const ok = (hasTextarea || hasCookieInput) && syncHits.length > 0;
  const detail = 'textarea=' + hasTextarea + ' cookieInput=' + hasCookieInput + ' 开始同步=' + syncHits.length;
  return [ok, detail];
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function main() {
  const args = parseArgs(process.argv.slice(2));
  state.json = args.json;
  state.ws = args.ws;
  state.automatorDir = resolveAutomatorDir(args.automatorDir);
  startedAt = Date.now();

  if (!state.json) {
    console.log('[sim-smoke] ws=' + state.ws + ' automator=' + state.automatorDir);
  }

  // 加载 miniprogram-automator（项目本身不装依赖）
  if (!fs.existsSync(state.automatorDir)) {
    report('a. 加载 miniprogram-automator', false, '目录不存在：' + state.automatorDir);
    printSummary();
    process.exit(1);
  }
  try {
    const req = createRequire(path.join(state.automatorDir, 'index.js'));
    state.automator = req('miniprogram-automator');
  } catch (e) {
    report('a. 加载 miniprogram-automator', false, '加载失败：' + (e && e.message ? e.message : String(e)));
    printSummary();
    process.exit(1);
  }

  // a
  await guard('a. 连接模拟器', testConnect);

  if (!state.mp) {
    const rest = [
      'b. index 空态入口',
      'b2. index 空态双 reLaunch 不叠加 login',
      'b3. 原生 tabBar 切换 (today / settings / index)',
      'c. grades 空态入口',
      'c. gxk 空态入口',
      'c. exams 空态入口',
      'd. login 渲染',
      'e. cookieimport 渲染',
    ];
    for (const name of rest) report(name, false, '跳过：连接失败');
    printSummary();
    process.exit(1);
  }

  // b
  await guard('b. index 空态入口', testIndex);

  // b2
  await guard('b2. index 空态双 reLaunch 不叠加 login', testIndexB2);

  // b3
  await guard('b3. 原生 tabBar 切换 (today / settings / index)', testTabBar);

  // c（三个页面）
  await guard('c. grades 空态入口', () => testEmptyGoLogin(state.mp, 'c. grades 空态入口', 'pages/grades/grades'));
  await guard('c. gxk 空态入口', () => testEmptyGoLogin(state.mp, 'c. gxk 空态入口', 'pages/gxk/gxk'));
  await guard('c. exams 空态入口', () => testEmptyGoLogin(state.mp, 'c. exams 空态入口', 'pages/exams/exams'));

  // d
  await guard('d. login 渲染', testLogin);

  // e
  await guard('e. cookieimport 渲染', testCookieImport);

  // 收尾：尽量断开
  try { await state.mp.disconnect(); } catch (_) { /* 忽略 */ }

  const ok = printSummary();
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  // 兜底：任何未捕获异常都转成 FAIL，不让脚本裸崩
  report('未捕获异常', false, (e && e.message ? e.message : String(e)));
  try { printSummary(); } catch (_) { /* ignore */ }
  process.exit(1);
});
