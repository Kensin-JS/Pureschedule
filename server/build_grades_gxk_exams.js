/**
 * build_grades_gxk_exams.js —— 从教务原始数据生成 grades/gxk/exams 三个 public JSON
 *
 * 输入：
 *  - data/kb_grades_raw.json：正方分页壳 {items:[...], totalCount}（由 ingest 或手工抓取落盘，白名单脱敏字段）
 *  - data/kb_exams_raw.json：裸数组（同上）
 *
 * 输出：
 *  - public/grades.json：{schemaVersion, generatedAt, semesters, courses}
 *  - public/gxk.json：{schemaVersion, generatedAt, courses}（kklxdm==='通识选修课'，group=kcgsmc）
 *  - public/exams.json：{schemaVersion, generatedAt, exams}
 *
 * 运行：node build_grades_gxk_exams.js
 */

'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');

// ── 成绩 raw item 键（kb_grades_raw.json 实测）──
const G = {
  courseCode: 'kch_id',
  courseName: 'kcmc',
  nature: 'kcxzmc',
  category: 'kclbmc',
  type: 'kklxdm',
  group: 'kcgsmc',
  score: 'cj',
  makeup: 'bfzcj',
  gp: 'jd',
  credit: 'xf',
  teacher: 'jsxm',
  teachingClass: 'jxbmc',
  examMode: 'khfsmc',
  yearText: 'xnmmc',
  term: 'xqmmc',
};

// ── 考试 raw item 键（kb_exams_raw.json 实测，桌面版 N358105 端点字段）──
const E = {
  courseName: 'kcmc',   // 桌面端 kcmc 就是纯课名（code 在 kch 字段）
  examName: 'ksmc',
  date: 'ksrq',         // 桌面端无 ksrq，日期含在 kssj "2026-12-29(14:30-16:30)" 里，下面兜底解析
  time: 'kssj',
  location: 'cdmc',     // "(多)" 后缀去掉
  building: 'jxlmc',
  buildingNo: 'lh',
  teacher: 'jsxx',      // "1110012/朱国萍" → 取姓名（桌面端是 jsxx）
  classGroup: 'jxbzc',
  campus: 'xqmc',       // 桌面端校区字段是 cdxqmc/xqmc
};

/** 空值判断 */
function has(v) {
  return v !== undefined && v !== null && String(v).trim() !== '';
}

/** 取字符串字段（trim），空则 fallback */
function val(obj, key, fallback) {
  const v = obj[key];
  return has(v) ? String(v).trim() : (fallback || '');
}

/** 学期排序键：学年升序 + 学期升序 */
function termOrder(yearLabel, term) {
  const y = parseInt(yearLabel, 10) || 0;
  const t = parseInt(term, 10) || 0;
  return y * 10 + t;
}

/** 考试 courseName "12181102x0/食品生物技术导论" → {code, name}；无"/"时 code 为空 */
function splitCourseName(raw) {
  const s = String(raw || '');
  const i = s.indexOf('/');
  if (i < 0) return { code: '', name: s.trim() };
  return { code: s.slice(0, i).trim(), name: s.slice(i + 1).trim() };
}

/** 考试 teacher "1110012/朱国萍" → "朱国萍"；无"/"时原样 */
function teacherName(raw) {
  const s = String(raw || '');
  const i = s.indexOf('/');
  if (i < 0) return s.trim();
  return s.slice(i + 1).trim();
}

/** "(多)" 后缀去掉：广学楼327(多) → 广学楼327 */
function cleanRoom(loc) {
  return String(loc || '').replace(/\(多\)\s*$/, '').trim();
}

// ── 主流程 ──

/** 兼容裸数组 / {items:[...]} 两种响应壳（与两份 build.js 的 itemsOf 同语义） */
function itemsOf(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && Array.isArray(raw.items)) return raw.items;
  return [];
}

/**
 * 成绩构建：入参 null/undefined 表示「该端点抓取失败/无数据」→ 返回 null，
 * 与 miniprogram/utils/build.js、cloudfunctions/getSchedule/build.js 同语义
 * （空结构是 truthy，前端会误当「有数据」）。
 */
function buildGrades(rawGrades, now) {
  if (rawGrades === undefined || rawGrades === null) return null;
  const gradeItems = itemsOf(rawGrades);
  const courses = [];
  const semesterMap = {};

  for (const it of gradeItems) {
    const courseName = val(it, G.courseName);
    if (!courseName) continue;
    const yearLabel = val(it, G.yearText);
    const term = val(it, G.term);
    if (yearLabel && term) {
      const key = yearLabel + '|' + term;
      if (!semesterMap[key]) {
        // 与旧 grades.json schema 保持一致：year = yearLabel = 完整学年文本（"2024-2025"），term 为数字
        semesterMap[key] = {
          year: yearLabel,
          yearLabel,
          term: parseInt(term, 10) || 0,
        };
      }
    }
    const obj = {
      courseName,
      courseCode: val(it, G.courseCode) || val(it, 'kch'),
      category: val(it, G.category),
      nature: val(it, G.nature),
      type: val(it, G.type),
      group: val(it, G.group),
      score: val(it, G.score),
      // 键名必须与小程序 build.js 保持一致（grades.js onShowDetail 读的是 c.bfzcj）。
      // 此处曾误写为 makeupScore，快照重建后补考成绩恒显示「—」。
      bfzcj: val(it, G.makeup),
      gp: val(it, G.gp),
      credit: val(it, G.credit),
      teacher: val(it, G.teacher),
      teachingClass: val(it, G.teachingClass),
      examMode: val(it, G.examMode),
      yearText: yearLabel,
      term,
      className: val(it, 'kcbj'),
    };
    if (Array.isArray(it.cjfx) && it.cjfx.length > 0) {
      const details = [];
      for (let di = 0; di < it.cjfx.length; di++) {
        const d = it.cjfx[di];
        if (!d || typeof d !== 'object') continue;
        const dn = String(d.name == null ? '' : d.name).trim();
        if (!dn) continue;
        details.push({
          name: dn,
          ratio: String(d.ratio == null ? '' : d.ratio).trim(),
          score: String(d.score == null ? '' : d.score).trim(),
        });
      }
      if (details.length > 0) obj.details = details;
    }
    courses.push(obj);
  }

  // 学期列表：按学年学期升序
  const semesters = Object.values(semesterMap).sort(function (a, b) {
    return termOrder(a.yearLabel, a.term) - termOrder(b.yearLabel, b.term);
  });

  return { schemaVersion: 1, generatedAt: now || new Date().toISOString(), semesters, courses };
}

/** 公选课构建：成绩为 null（降级）时返回 null（与两份 build.js 的 buildGxk 同语义） */
function buildGxk(gradesOut) {
  if (gradesOut === undefined || gradesOut === null) return null;
  const gxkCourses = gradesOut.courses
    .filter(function (c) { return c.type === '通识选修课'; })
    .map(function (c) {
      return {
        courseName: c.courseName,
        courseCode: c.courseCode,
        group: c.group || '',
        score: c.score,
        gp: c.gp,
        credit: c.credit,
        yearText: c.yearText,
        term: c.term,
        teachingClass: c.teachingClass,
        teacher: c.teacher,
        examMode: c.examMode,
        nature: c.nature,
      };
    });
  return { schemaVersion: 1, generatedAt: gradesOut.generatedAt, courses: gxkCourses };
}

/** 考试构建：入参 null/undefined → 返回 null（与两份 build.js 的 buildExams 同语义） */
function buildExams(rawExams, now) {
  if (rawExams === undefined || rawExams === null) return null;
  const examItems = itemsOf(rawExams);
  const exams = [];
  for (const it of examItems) {
    // 桌面端 N358105：kcmc 为纯课名，code 在 kch；旧移动端格式 "code/name" 兼容保留
    let cn;
    if (has(it.kch)) {
      cn = { code: val(it, 'kch'), name: val(it, E.courseName) };
    } else {
      cn = splitCourseName(val(it, E.courseName));
    }
    // 日期：优先 ksrq；桌面端无 ksrq 时从 kssj "2026-12-29(14:30-16:30)" 提取日期与时段
    let date = val(it, E.date);
    let time = val(it, E.time);
    if (!date && time) {
      const m = time.match(/^(\d{4}-\d{2}-\d{2})\s*\(([^)]+)\)$/);
      if (m) { date = m[1]; time = m[2]; }
    }
    exams.push({
      courseName: cn.name,
      courseCode: cn.code,
      examName: val(it, E.examName),
      yearText: val(it, 'xnmmc') || val(it, 'xnmc'),
      term: val(it, 'xqmmc'),
      date,
      time,
      location: cleanRoom(val(it, E.location)),
      building: val(it, E.building),
      buildingNo: val(it, E.buildingNo),
      teacher: teacherName(val(it, E.teacher) || val(it, 'jsxm')), // 桌面端教师在 jsxx；console_sync 解析移动端 HTML 表时写入 jsxm，两者都兜底，否则教师恒为空
      classGroup: val(it, E.classGroup),
      campus: val(it, 'cdxqmc') || val(it, E.campus),
    });
  }

  return { schemaVersion: 1, generatedAt: now || new Date().toISOString(), exams };
}

function main() {
  // 成绩
  const gradesRaw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'kb_grades_raw.json'), 'utf8'));
  const now = new Date().toISOString();
  const gradesOut = buildGrades(gradesRaw, now);
  if (!gradesOut) throw new Error('成绩原始数据为空，无法生成 grades.json');
  const gxkOut = buildGxk(gradesOut);
  if (!gxkOut) throw new Error('成绩数据缺失，无法生成 gxk.json');

  // 考试
  const examsRaw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'kb_exams_raw.json'), 'utf8'));
  const examsOut = buildExams(examsRaw, now);
  if (!examsOut) throw new Error('考试原始数据为空，无法生成 exams.json');

  fs.writeFileSync(path.join(PUBLIC_DIR, 'grades.json'), JSON.stringify(gradesOut, null, 2), 'utf8');
  fs.writeFileSync(path.join(PUBLIC_DIR, 'gxk.json'), JSON.stringify(gxkOut, null, 2), 'utf8');
  fs.writeFileSync(path.join(PUBLIC_DIR, 'exams.json'), JSON.stringify(examsOut, null, 2), 'utf8');

  console.log('[build_grades_gxk_exams] OK');
  console.log('  grades: ' + gradesOut.courses.length + ' 门 / ' + gradesOut.semesters.length + ' 个学期');
  console.log('  gxk: ' + gxkOut.courses.length + ' 门');
  console.log('  exams: ' + examsOut.exams.length + ' 场');
}

// 仅直接运行时才落盘（被 require 时只导出纯函数，便于测试而不动 server/public/**）
if (require.main === module) main();

module.exports = {
  G, E, has, val, termOrder, splitCourseName, teacherName, cleanRoom,
  itemsOf, buildGrades, buildGxk, buildExams,
};
