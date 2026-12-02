#!/usr/bin/env node
/**
 * test_snapshot_shape.js —— 内置离线快照的**隐私护栏**
 *
 * 快照：miniprogram/data/snapshot.js（由 server/sync_snapshot.js 生成）
 * 该文件随小程序包分发给所有用户，任何拿到体验版的人无需登录即可读取，
 * 所以本脚本把护栏反转为隐私护栏，锁死一件事：**快照必须恒为空占位，绝不内置真实个人数据**。
 *
 * 断言：
 *   1) 顶层恰好四个分区键，且四个数据分区（schedule/grades/gxk/exams）均为 null
 *   2) 文件体积 < 2KB（空占位硬上限，防止有人偷偷把数据塞回包里）
 *   3) 不含任何课程/成绩/考试条目（递归扫描：不得出现数组或对象节点）
 *   4) 不含学号 / 姓名 / 手机号等隐私字符串
 *
 * 运行：node server/test_snapshot_shape.js
 * 退出码：全部 PASS → 0；任一 FAIL → 1
 *
 * 本脚本只读快照文件，不写任何文件、不重新生成快照。
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SNAPSHOT = path.join(ROOT, 'miniprogram', 'data', 'snapshot.js');

const results = [];
function pass(name, detail) {
  results.push(true);
  console.log('[PASS] ' + name + (detail ? ' — ' + detail : ''));
}
function fail(name, detail) {
  results.push(false);
  console.log('[FAIL] ' + name + (detail ? ' — ' + detail : ''));
}

// 顶层结构
const EXPECT_TOP_KEYS = ['exams', 'grades', 'gxk', 'schedule'];
// 必须为 null 的数据分区
const DATA_KEYS = ['schedule', 'grades', 'gxk', 'exams'];
// 体积上限（空占位硬上限）
const MAX_BYTES = 2 * 1024;
// 隐私字段名（按字段名递归判定，避免短串误报）
const BANNED_KEYS = ['sjhm', 'zjhm', 'xh', 'xm', 'studentId', 'student', 'classGroup'];
// 隐私字符串值（可通过环境变量 KB_PRIVACY_VALUES 逗号分隔传入个人特征，默认检查通用占位）
const BANNED_VALUES = (process.env.KB_PRIVACY_VALUES
  ? String(process.env.KB_PRIVACY_VALUES).split(',').map(function (s) { return s.trim() }).filter(Boolean)
  : ['202600000000', '测试同学']);
// 长数字串（手机号 / 学号形态）
const LONG_DIGITS = /\b\d{11,}\b/;

function main() {
  console.log('=== 快照隐私护栏 (test_snapshot_shape) ===');

  // ── 读取原始文本（同时用于体积与字符串值检查）──
  let raw = null;
  try {
    raw = fs.readFileSync(SNAPSHOT, 'utf8');
  } catch (e) {
    fail('读取快照文件', e.message);
    return finish();
  }

  // ── 体积护栏：必须远小于 2KB ──
  const bytes = Buffer.byteLength(raw, 'utf8');
  if (bytes < MAX_BYTES) {
    pass('快照体积 < 2KB', bytes + ' B');
  } else {
    fail('快照体积 < 2KB', bytes + ' B（疑似被塞入真实数据）');
  }

  // ── 字符串值护栏：原始文本中不得出现隐私取值 / 长数字串 ──
  const valueHits = BANNED_VALUES.filter(function (v) { return raw.indexOf(v) !== -1; });
  if (valueHits.length === 0) {
    pass('隐私字符串值', '未出现 ' + BANNED_VALUES.join('/'));
  } else {
    fail('隐私字符串值', '出现被禁值：' + valueHits.join('/'));
  }
  const longDigitHits = raw.match(LONG_DIGITS) || [];
  if (longDigitHits.length === 0) {
    pass('不含长数字串(手机号/学号)', '未命中 11 位以上连续数字');
  } else {
    fail('不含长数字串(手机号/学号)', '命中 ' + longDigitHits.length + ' 处，如 ' + longDigitHits[0]);
  }

  // ── 加载快照数据 ──
  let snapshot;
  try {
    snapshot = require(SNAPSHOT);
  } catch (e) {
    fail('加载快照', e.message);
    return finish();
  }
  pass('加载快照', SNAPSHOT);

  // ── 顶层键必须恰好是四个分区 ──
  const topKeys = Object.keys(snapshot).sort();
  if (JSON.stringify(topKeys) === JSON.stringify(EXPECT_TOP_KEYS)) {
    pass('顶层键', topKeys.join(', '));
  } else {
    fail('顶层键', '期望 [' + EXPECT_TOP_KEYS.join(', ') + ']  实际 [' + topKeys.join(', ') + ']');
  }

  // ── 数据分区必须全为 null（隐私：未登录不得显示任何个人数据）──
  DATA_KEYS.forEach(function (k) {
    const v = snapshot[k];
    if (v === null) {
      pass('数据分区 ' + k + ' = null', String(v));
    } else {
      fail('数据分区 ' + k + ' = null', '实际类型 ' + (Array.isArray(v) ? 'array' : typeof v) + '，疑似内置真实数据');
    }
  });

  // ── 递归扫描：不得出现课程/成绩/考试条目（除根对象外的任何数组/对象节点都算）──
  const keyHits = {};
  let arrays = 0;
  let objects = 0;
  let visited = 0;
  function walk(node, trail, isRoot) {
    visited++;
    if (Array.isArray(node)) {
      arrays++;
      for (let i = 0; i < node.length; i++) walk(node[i], trail + '[' + i + ']', false);
      return;
    }
    if (node && typeof node === 'object') {
      if (!isRoot) objects++;
      Object.keys(node).forEach(function (k) {
        const where = trail + '.' + k;
        if (BANNED_KEYS.indexOf(k) !== -1) {
          keyHits[k] = keyHits[k] || [];
          keyHits[k].push(where);
        }
        walk(node[k], where, false);
      });
      return;
    }
  }
  walk(snapshot, 'snapshot', true);

  if (arrays === 0 && objects === 0) {
    pass('不含课程/成绩/考试条目', '递归扫描 ' + visited + ' 个节点，除根对象外无数组/对象节点');
  } else {
    fail('不含课程/成绩/考试条目', '出现 ' + arrays + ' 个数组 / ' + objects + ' 个对象节点');
  }

  const keyNames = Object.keys(keyHits);
  if (!keyNames.length) {
    pass('隐私字段名', '递归扫描 ' + visited + ' 个节点，未出现 ' + BANNED_KEYS.join('/'));
  } else {
    fail('隐私字段名', '出现被禁字段：' + keyNames.map(function (k) {
      return k + '×' + keyHits[k].length + '（如 ' + keyHits[k][0] + '）';
    }).join('; '));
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
