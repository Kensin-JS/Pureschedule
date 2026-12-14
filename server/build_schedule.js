/**
 * build_schedule.js —— 从教务「选课记录」接口数据生成本地课表 schedule.json（schemaVersion 2）
 *
 * 数据来源（已实测验证 200）：
 *  - 选课记录：POST /xkcx/xkmdcx_cxXkmdcxIndex.html?doType=query&gnmkdm=N255010&xnm=2026&xqm=3&kzlx=ck&queryModel.showCount=1000
 *    （xnm=四位学年数字 "2026"，xqm："3"=第1学期/"12"=第2学期/"16"=第3学期）
 *  - 周次安排：POST /kbcx/xskbcxZccx_cxZcByXnxq.html?gnmkdm=N2154（xnm=2026&xqm=3）
 *    → 19 周，第1周 zcrq="1(2026-08-31至2026-09-06)"，开学日期必须从 zcrq 正则提取
 *      （dateDigitSeparator 是响应生成日，不是开学日期）
 *
 * 脱敏源文件：server/data/xkmdcx-slim.json（白名单字段，不含证件号/手机号）
 * 解析逻辑参考 gdou-shiguang-tools/gdou-adapter/gdou_wecom.js（Apache-2.0）
 *
 * 运行：node build_schedule.js
 */

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, 'data', 'xkmdcx-slim.json');
const OUT = path.join(__dirname, 'public', 'schedule.json');

const SEMESTER = require('../miniprogram/utils/build.js').SEMESTER;

// 当前学期过滤（2026-11-30）：选课记录接口 xnm/xqm 空时返回全部学期，
// 必须按 xnmc/xqmc 过滤，否则大一大二课程会混进当前课表。
// 映射（教务接口实测）：xnm=四位起始年，xqm 3=第1学期/12=第2学期/16=第3学期
const CURRENT_TERM = {
  xnmc: SEMESTER.yearText,   // "2026-2027"
  xqmc: String(SEMESTER.term), // "1"
};

// 不内置任何学生信息：与 miniprogram/utils/build.js、cloudfunctions/getSchedule/build.js 口径一致，
// 姓名/学号/学院/班级/校区一律不落盘（教务原始数据里也没有可靠的学生字段）。
const STUDENT = null;

// ── 湛江主校区（湖光校区）作息时间表（参考 gdou_wecom.js TimeSlots）──
const SECTION_TIMES = {
  1: ['08:10', '08:55'], 2: ['09:00', '09:45'],
  3: ['10:15', '11:00'], 4: ['11:05', '11:50'],
  5: ['14:30', '15:15'], 6: ['15:20', '16:05'],
  7: ['16:30', '17:15'], 8: ['17:20', '18:05'],
  9: ['19:30', '20:15'], 10: ['20:25', '21:10'],
};

const DAY_MAP = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 };

/** "2-4周(双),7周,10-12周(单)" → [2,4,6,7,10,12,...] */
// 参考 gdou-shiguang-tools/week_parser.py 的归一化、分段单双周和停课规则。
// 教务导入允许裁剪；编辑器 strict 模式下任何越界都拒绝，避免静默丢课。
function parseWeeks(str, totalWeeks, info, strict) {
  var limit = Number(totalWeeks) || 0
  var selected = {}, excluded = {}, beyond = []
  var invalid = false
  var text = String(str || '').replace(/[０-９]/g, function (ch) {
    return String(ch.charCodeAt(0) - 65296)
  }).replace(/\s/g, '').replace(/[至－﹣—–~～]/g, '-').replace(/[、，；;]/g, ',')
    .replace(/週/g, '周').replace(/（/g, '(').replace(/）/g, ')')
  if (limit < 0 || limit > 53 || text.length > 512) return []
  text = text.replace(/\(?第?(\d+)(?:-(\d+))?周停课\)?/g, function (_, a, b) {
    var last = Number(b || a)
    if (+a < 1 || last < +a || last > 53 || (strict && limit && last > limit)) invalid = true
    else for (var k = +a; k <= last; k++) excluded[k] = true
    return ''
  })
  if (invalid) return []
  var parts = text.split(',')
  for (var i = 0; i < parts.length; i++) {
    var token = parts[i]
    if (!token) continue
    if (/^[单双]周?$/.test(token) && limit) token = '1-' + limit + token
    var m = token.match(/^第?(\d+)(?:周?-第?(\d+))?周?(?:\(?([单双])周?\)?)?$/)
    if (!m) return []
    var first = +m[1], end = +(m[2] || m[1])
    if (!first || end < first || end > 53 || (strict && limit && end > limit)) return []
    for (var j = first; j <= end; j++) {
      if (m[3] && j % 2 !== (m[3] === '单' ? 1 : 0)) continue
      selected[j] = true
    }
  }
  var weeks = [], stops = []
  for (var w = 1; w <= 53; w++) {
    if (excluded[w]) stops.push(w)
    else if (selected[w] && limit && w > limit) beyond.push(w)
    else if (selected[w]) weeks.push(w)
  }
  if (info) {
    info.excluded = stops
    info.outOfRange = beyond
  }
  return weeks
}

function parseSksj(sksj) {
  const entries = [];
  const re = /星期([一二三四五六日天])\s*第\s*(\d+)\s*(?:-\s*(\d+))?\s*节\s*\{([^}]*)\}/g;
  let m;
  while ((m = re.exec(String(sksj || ''))) !== null) {
    entries.push({
      day: DAY_MAP[m[1]],
      start: parseInt(m[2], 10),
      end: m[3] ? parseInt(m[3], 10) : parseInt(m[2], 10),
      weeks: parseWeeks(m[4]),
      weekStr: m[4],
    });
  }
  return entries;
}

/** "广学楼411(多)" → "广学楼411"（去多媒体后缀） */
function cleanRoom(loc) {
  return String(loc || '').trim().replace(/\(多\)$/, '');
}

/** "1123138/谭明堂/无" → { name: '谭明堂', title: '' } */
function teacherOf(jsxx) {
  const parts = String(jsxx || '').split('/');
  const name = (parts[1] || '').trim();
  const title = (parts[2] || '').trim();
  return { name, title: title === '无' ? '' : title };
}

/**
 * 当前学期判定（三份 build 副本同名同语义，便于一致性检查）。
 * 教务可能把学年写成 '2026-2027' / '2026-2027学年' / '2026-2027学年第一学期' 等变体，
 * 严格相等一旦遇到格式变化就会把全部记录滤掉（→ courses=0 → 课表空）。
 * 这里放宽为「前缀匹配」：xnmc 以 '2026-2027' 开头即命中；其它学年（如 '2025-2026'）
 * 不含该前缀，不会被误选。学期号 xqmc 仍严格相等。
 */
function isCurrentTerm(it) {
  if (!it) return false;
  if (it.xnmc === undefined && it.xqmc === undefined && it.xnm === undefined) return false;
  const xnmc = (it.xnmc === undefined || it.xnmc === null) ? '' : String(it.xnmc).trim();
  if (!xnmc) return false;
  if (xnmc.indexOf(CURRENT_TERM.xnmc) !== 0) return false;
  return String(it.xqmc) === CURRENT_TERM.xqmc;
}

/**
 * 学期元信息：termInfo（N2154 真实值 {startDate,totalWeeks}）存在且合法时覆盖内置 SEMESTER，
 * 标记 source='N2154'；否则用内置 SEMESTER 并标记 source='builtin'。null 安全，绝不抛错。
 */
function semesterOf(termInfo) {
  const semester = {
    name: SEMESTER.name,
    year: SEMESTER.year,
    yearText: SEMESTER.yearText,
    term: SEMESTER.term,
    startDate: SEMESTER.startDate,
    totalWeeks: SEMESTER.totalWeeks,
  };
  if (termInfo && typeof termInfo === 'object') {
    const sd = termInfo.startDate;
    const tw = termInfo.totalWeeks;
    if (sd && /^\d{4}-\d{2}-\d{2}$/.test(String(sd))
      && tw && parseInt(tw, 10) >= 1 && parseInt(tw, 10) <= 30) {
      semester.startDate = String(sd);
      semester.totalWeeks = parseInt(tw, 10);
      semester.source = 'N2154';
      return semester;
    }
  }
  semester.source = 'builtin';
  return semester;
}

function extractTermMeta(it) {
  if (!it || typeof it !== 'object') return null;
  const rawYear = String(it.xnmc || '').trim();
  const ym = /^(\d{4}-\d{4})/.exec(rawYear);
  let yearText = ym ? ym[1] : '';
  if (!yearText && it.xnm && /^\d{4}$/.test(String(it.xnm).trim())) {
    const y0 = parseInt(String(it.xnm).trim(), 10);
    yearText = y0 + '-' + (y0 + 1);
  }
  const rawTerm = String(it.xqmc || '').trim();
  const tm = /^(\d+)/.exec(rawTerm);
  const termStr = tm ? tm[1] : '';
  if (!yearText || !termStr) return null;
  return {
    key: yearText + '-' + termStr,
    yearText,
    termStr,
    term: parseInt(termStr, 10) || 0,
  };
}

function buildScheduleItems(list) {
  const courses = [];
  const unscheduled = [];
  let warnings = 0;
  let maxWeek = 0;
  for (const it of list) {
    const segs = parseSksj(it.sksj);
    const locs = String(it.jxdd || '').split(';').map(s => s.trim()).filter(Boolean);
    const t = teacherOf(it.jsxx);
    const base = {
      name: it.kcmc,
      courseCode: it.kch,
      classNo: it.jxbmc,
      type: it.xsmc || '理论',
      category: it.kclbmc || '',
      credit: parseFloat(it.xf) || 0,
      teacher: t.name,
      teacherTitle: t.title,
      classGroup: it.jxbzc || '',
      campus: it.xqhmc || '',
    };
    if (!segs.length) {
      unscheduled.push(Object.assign({}, base, { weeksText: it.qsjsz || '' }));
      continue;
    }
    if (locs.length && locs.length !== segs.length) {
      console.warn('[build_schedule] 地点数与时段数不一致:', it.kcmc, 'sksj段=', segs.length, 'jxdd段=', locs.length);
      warnings++;
    }
    segs.forEach((seg, i) => {
      if (Array.isArray(seg.weeks)) {
        for (let wi = 0; wi < seg.weeks.length; wi++) {
          if (seg.weeks[wi] > maxWeek) maxWeek = seg.weeks[wi];
        }
      }
      courses.push(Object.assign({}, base, {
        day: seg.day,
        sectionStart: seg.start,
        sectionEnd: seg.end,
        weeksText: seg.weekStr,
        weeks: seg.weeks,
        location: cleanRoom(locs[i] || locs[0] || ''),
      }));
    });
  }
  return { courses, unscheduled, warnings, maxWeek };
}

/**
 * 选课记录 → schedule（只保留白名单字段，隐私字段进不来）；termInfo 为可选 N2154 真实学期信息。
 * 返回 { schedule, warnings }（warnings 仅用于 main 的汇总日志，不进 schedule 输出）。
 */
function buildSchedule(rawItems, termInfo) {
  const list = Array.isArray(rawItems) ? rawItems : [];
  const sem = semesterOf(termInfo);
  const builtMain = buildScheduleItems(list);
  const groupMap = {};
  for (const it of list) {
    const meta = extractTermMeta(it);
    if (!meta) continue;
    if (!groupMap[meta.key]) groupMap[meta.key] = { meta, list: [] };
    groupMap[meta.key].list.push(it);
  }
  const curKey = CURRENT_TERM.xnmc + '-' + CURRENT_TERM.xqmc;
  const terms = Object.keys(groupMap).map(function (k) {
    const g = groupMap[k];
    const isCur = g.meta.key === curKey;
    const b = buildScheduleItems(g.list);
    return {
      key: g.meta.key,
      yearText: g.meta.yearText,
      term: g.meta.term,
      name: g.meta.yearText + '学年第' + g.meta.termStr + '学期',
      startDate: isCur ? sem.startDate : '',
      totalWeeks: isCur ? sem.totalWeeks : (b.maxWeek >= 16 ? b.maxWeek : 19),
      courses: b.courses,
      unscheduled: b.unscheduled,
    };
  }).sort(function (a, b) {
    return (parseInt(b.yearText, 10) * 10 + b.term) - (parseInt(a.yearText, 10) * 10 + a.term);
  });

  return {
    schedule: {
      schemaVersion: 2,
      generatedAt: new Date().toISOString(),
      source: '本地代理抓取教务选课记录（选课记录 N255010）与周次接口(N2154)，仅存本人课表',
      semester: sem,
      student: STUDENT,
      sectionTimes: SECTION_TIMES,
      courses: builtMain.courses,
      unscheduled: builtMain.unscheduled,
      terms,
    },
    warnings: builtMain.warnings,
  };
}

/** 总入口（与两份 build.js 的 buildAll 同签名，termInfo 为可选参数，null 安全）：原始选课记录 → { schedule } */
function buildAll(rawSchedule, termInfo) {
  return { schedule: buildSchedule(rawSchedule, termInfo).schedule };
}

function main(termInfo) {
  const allItems = JSON.parse(fs.readFileSync(SRC, 'utf8'));
  // 按当前学期过滤：xnmc/xqmc 缺失的旧数据（白名单修复前落盘）无法判断学期，跳过并警告
  let skippedNoTerm = 0;
  const items = allItems.filter(function (it) {
    if (it.xnmc === undefined && it.xqmc === undefined && it.xnm === undefined) {
      skippedNoTerm++;
      return false;
    }
    return isCurrentTerm(it);
  });
  if (skippedNoTerm) {
    console.warn(`[build_schedule] ${skippedNoTerm} 条记录无学期字段（旧数据），已跳过——请重新同步`);
  }
  console.log(`[build_schedule] 选课记录共 ${allItems.length} 条，当前学期(${CURRENT_TERM.xnmc} 第${CURRENT_TERM.xqmc}学期) ${items.length} 条`);
  const built = buildSchedule(items, termInfo);

  fs.writeFileSync(OUT, JSON.stringify(built.schedule, null, 2), 'utf8');
  console.log(`[build_schedule] OK -> ${OUT}`);
  console.log(`  课程时段: ${built.schedule.courses.length} 条, 无固定时段环节: ${built.schedule.unscheduled.length} 个, 警告: ${built.warnings}`);
}

// 仅直接运行时才落盘（被 require 时只导出纯函数，便于测试而不动 server/public/**）
if (require.main === module) main();

module.exports = { isCurrentTerm, CURRENT_TERM, SEMESTER, semesterOf, buildSchedule, buildAll };
