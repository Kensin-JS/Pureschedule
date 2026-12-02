/**
 * server/sync.js —— 教务数据同步（服务端 ingest 部分）
 *
 * 小程序端在「已登录」的教务移动端页面上下文（企业微信工作台入口）里抓取教务接口，
 * POST 到本地代理 /sync/ingest，由本模块完成：校验 + 白名单脱敏落盘 → 重建 public JSON → 重建小程序快照。
 *
 * 请求体：{ schedule: {items:[...]} | [...] | null,
 *          grades:   {items:[...]} | [...] | null,
 *          exams:    [...] | {items:[...]} | null }
 * 传 null 的数据块跳过（不覆盖已有 data/ 文件）。
 *
 * 脱敏：data/ 落盘层只保留白名单字段，学号/姓名/手机号等身份字段一律丢弃。
 * rebuild：依次调用 build_schedule.js → build_grades_gxk_exams.js → sync_snapshot.js（同步执行）。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const SERVER_DIR = __dirname;
const DATA_DIR = path.join(SERVER_DIR, 'data');

// ── 白名单字段（2026-11-30 依据 data/kb_grades_raw.json、kb_exams_raw.json 实测键名核对）──
const GRADES_FIELDS = [
  'kch', 'kch_id', 'kcmc', 'kcxzmc', 'kclbmc', 'kklxdm', 'kcgsmc',
  'cj', 'bfzcj', 'jd', 'xf', 'xfjd',
  'jsxm', 'jxbmc', 'jxb_id', 'khfsmc', 'xnmmc', 'xqmmc', 'kcbj',
  // 专业名称：非身份字段，保留供导出/匹配使用；构建层已不再产出 majorName（§7 #9 已删除该字段位）。
  'zymc',
];
const EXAMS_FIELDS = [
  // 桌面版 N358105 端点（2026-11-30 实测）
  'kch', 'kcmc', 'ksmc', 'ksrq', 'kssj', 'cdmc', 'cdxqmc', 'jxlmc', 'lh',
  'jsxx', 'jsxm', 'jxbmc', 'jxbzc', 'ksxkrs', 'kszws1', 'apfsmc',
  'xqmc', 'xqmmc', 'xnmc', 'xnmmc', 'xnm', 'xqm', 'khfs', 'ksfs', 'kcxzmc',
];
// 选课记录（课表源）——学期字段必须保留（2026-11-30 实测：xnm/xqm 空时返回全部学期 106 条，
// 不带学期字段会把大一大二课程混进当前学期课表）。
// xnm=四位起始年(2024→2024-2025学年)，xqm: 3=第1学期/12=第2学期/16=第3学期；xnmc/xqmc 为对应文本。
// 注意：接口原样含 sjhm(手机号)/zjhm(身份证号)，绝不加入白名单。
const SCHEDULE_FIELDS = [
  'kcmc', 'kch', 'jxbmc', 'xsmc', 'kclbmc', 'xf', 'jsxx', 'jsmc',
  'jxdd', 'sksj', 'xqhmc', 'qsjsz', 'rwzxs', 'jxbzc',
  'xnmc', 'xnm', 'xqmc', 'njmc', 'xkbjmc', 'xksj',
];

/** 只挑白名单字段；输入非对象返回 null */
function pick(obj, fields) {
  if (!obj || typeof obj !== 'object') return null;
  const out = {};
  for (const k of fields) {
    if (obj[k] !== undefined && obj[k] !== null) out[k] = obj[k];
  }
  return out;
}

/** 输入兼容：数组 或 正方分页对象 {items:[...]}；其余返回 null */
function itemsOf(input) {
  if (Array.isArray(input)) return input;
  if (input && typeof input === 'object' && Array.isArray(input.items)) return input.items;
  return null;
}

function sanitizeGrades(input) {
  const arr = itemsOf(input);
  if (!arr) return null;
  const out = [];
  for (const it of arr) {
    const row = pick(it, GRADES_FIELDS);
    if (row && row.kcmc) out.push(row);
  }
  return out;
}

function sanitizeExams(input) {
  const arr = itemsOf(input);
  if (!arr) return null;
  const out = [];
  for (const it of arr) {
    const row = pick(it, EXAMS_FIELDS);
    if (row && row.kcmc) out.push(row);
  }
  return out;
}

function sanitizeSchedule(input) {
  const arr = itemsOf(input);
  if (!arr) return null;
  const out = [];
  for (const it of arr) {
    const row = pick(it, SCHEDULE_FIELDS);
    if (row && row.kcmc) out.push(row);
  }
  return out;
}

/** 依次重建 public JSON 与小程序快照（同步执行，任一步失败抛错） */
function rebuild() {
  const steps = ['build_schedule.js', 'build_grades_gxk_exams.js', 'sync_snapshot.js'];
  const logs = [];
  for (const script of steps) {
    const file = path.join(SERVER_DIR, script);
    if (!fs.existsSync(file)) {
      logs.push('[skip] ' + script + ' 不存在');
      continue;
    }
    const out = execFileSync(process.execPath, [file], { cwd: SERVER_DIR, encoding: 'utf8', timeout: 60000 });
    logs.push('[' + script + '] ' + String(out).trim());
  }
  return logs;
}

/**
 * 处理 /sync/ingest 请求体，返回结果摘要；校验失败抛 Error(message)。
 * body: { schedule?, grades?, exams? }，全 null 视为无效请求。
 */
function handleIngest(body) {
  if (!body || typeof body !== 'object') throw new Error('请求体必须是 JSON 对象');

  const schedule = sanitizeSchedule(body.schedule);
  const grades = sanitizeGrades(body.grades);
  const exams = sanitizeExams(body.exams);

  if (!schedule && !grades && !exams) {
    throw new Error('没有可入库的数据：schedule/grades/exams 均为空或格式不正确（需数组或 {items:[...]}）');
  }

  const saved = {};
  if (schedule) {
    if (!schedule.length) throw new Error('schedule 数据为空数组，拒绝覆盖');
    fs.writeFileSync(path.join(DATA_DIR, 'xkmdcx-slim.json'), JSON.stringify(schedule, null, 2), 'utf8');
    saved.schedule = schedule.length;
  }
  if (grades) {
    if (!grades.length) throw new Error('grades 数据为空数组，拒绝覆盖');
    fs.writeFileSync(path.join(DATA_DIR, 'kb_grades_raw.json'), JSON.stringify({ items: grades, totalCount: grades.length }, null, 2), 'utf8');
    saved.grades = grades.length;
  }
  if (exams) {
    if (!exams.length) throw new Error('exams 数据为空数组，拒绝覆盖');
    fs.writeFileSync(path.join(DATA_DIR, 'kb_exams_raw.json'), JSON.stringify(exams, null, 2), 'utf8');
    saved.exams = exams.length;
  }

  const buildLogs = rebuild();
  return { ok: true, saved, buildLogs, syncedAt: new Date().toISOString() };
}

module.exports = { handleIngest };

// 供 Node 冒烟测试复用（不影响运行）
module.exports._internals = { pick, itemsOf, sanitizeGrades, sanitizeExams, sanitizeSchedule, GRADES_FIELDS, EXAMS_FIELDS, SCHEDULE_FIELDS };
