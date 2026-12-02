// server/console_sync.js —— 生成「粘到已登录教务页面控制台」的自包含同步脚本
//
// 背景：微信小程序 wx.request 带不了教务系统的登录 Cookie（跨域+凭证限制），
//       所以「抓教务接口」这一步在浏览器里做：把本脚本产物粘到已登录教务移动端页面
//       （企业微信工作台→教务应用）的控制台运行，抓完 POST 给本地代理 /sync/ingest。
// 参考路径（实测验证）：ref/gdou-shiguang-tools/gdou-adapter/gdou_wecom.js（Apache-2.0）
//
// 用法：node server/console_sync.js [proxyBase] > sync.js  然后把 sync.js 内容粘到控制台。

'use strict';

// 内嵌脚本模板（会在教务页面上下文里执行）。注意保持 ES5 兼容（教务页面旧浏览器内核也能跑）。
const SCRIPT_TEMPLATE = `(function () {
  'use strict';
  var PROXY = '__PROXY__';
  var log = function (msg) { console.log('[gdou-sync] ' + msg); };

  // ── 抓取函数（带登录态 fetch，credentials:'include'）──
  function fetchText(url, opts) {
    opts = opts || {};
    return fetch(url, {
      method: opts.method || 'GET',
      credentials: 'include',
      headers: opts.body ? { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8', 'x-requested-with': 'XMLHttpRequest' } : { 'x-requested-with': 'XMLHttpRequest' },
      body: opts.body || undefined,
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
      return r.text();
    });
  }

  function fetchJson(url, opts) {
    return fetchText(url, opts).then(function (t) { return JSON.parse(t); });
  }

  // ── 各数据源 ──

  // 成绩（移动端，候选双路径，特征词「成绩」验证）
  function fetchGrades() {
    var paths = [
      '/https://jw.gdou.edu.cn/pkmdgl/cjmdglMobile_cxCjmdglIndex.html?hasHeader=true',
      '/https://jw.gdou.edu.cn/pkmdgl/cjmdglMobile_cxXscjmdglIndex.html?hasHeader=true'
    ];
    var i = 0;
    function tryNext() {
      if (i >= paths.length) throw new Error('成绩接口两个候选路径都失败');
      var p = paths[i++];
      return fetchText(p).then(function (html) {
        if (html.indexOf('成绩') < 0) throw new Error('not grades page');
        return html;
      }).catch(function (e) { log('成绩路径失败: ' + e.message); return tryNext(); });
    }
    return tryNext().then(function (html) {
      // 移动端成绩页是服务端渲染的 HTML 表格 → 解析为 raw items 数组
      return parseGradesHtml(html);
    });
  }

  // 考试（移动端，服务端渲染 HTML）
  function fetchExams() {
    return fetchText('/https://jw.gdou.edu.cn/pkmdgl/ksmdglMobile_cxKsmdglIndex.html?hasHeader=true').then(function (html) {
      if (html.indexOf('考试') < 0) throw new Error('not exams page');
      return parseExamsHtml(html);
    });
  }

  // 选课记录（课表源，JSON 接口，xnm/xqm 空 = 全部学期）
  function fetchSchedule() {
    var p = '/https://jw.gdou.edu.cn/xkcx/xkmdcx_cxXkmdcxIndex.html' +
      '?doType=query&gnmkdm=N255010&xnm=&xqm=&kzlx=ck' +
      '&queryModel.showCount=1000&queryModel.sortName=xnmc';
    return fetchJson(p).then(function (j) {
      if (!j || !Array.isArray(j.items)) throw new Error('选课记录返回格式不对');
      return j;
    });
  }

  // ── HTML 解析（移动端服务端渲染表格 → raw items）──

  function parseTable(html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var rows = [];
    var trs = doc.querySelectorAll('table tr');
    trs.forEach(function (tr) {
      var cells = [];
      tr.querySelectorAll('th,td').forEach(function (c) { cells.push(c.textContent.trim()); });
      if (cells.length) rows.push(cells);
    });
    return rows;
  }

  function parseGradesHtml(html) {
    var rows = parseTable(html);
    // 找表头行（含「课程」），映射列名 → 教务字段
    var headerIdx = -1, colMap = {};
    for (var i = 0; i < rows.length; i++) {
      var joined = rows[i].join('|');
      if (joined.indexOf('课程') >= 0 && (joined.indexOf('成绩') >= 0 || joined.indexOf('学分') >= 0)) {
        headerIdx = i;
        rows[i].forEach(function (h, ci) {
          if (h.indexOf('课程名称') >= 0 || h === '课程') colMap.kcmc = ci;
          else if (h.indexOf('课程代码') >= 0 || h.indexOf('课程号') >= 0) colMap.kch_id = ci;
          else if (h.indexOf('成绩') >= 0 && h.indexOf('补考') < 0) colMap.cj = ci;
          else if (h.indexOf('绩点') >= 0) colMap.jd = ci;
          else if (h.indexOf('学分') >= 0) colMap.xf = ci;
          else if (h.indexOf('教师') >= 0) colMap.jsxm = ci;
          else if (h.indexOf('教学班') >= 0) colMap.jxbmc = ci;
          else if (h.indexOf('考核') >= 0) colMap.khfsmc = ci;
          else if (h.indexOf('学年') >= 0) colMap.xnmmc = ci;
          else if (h.indexOf('学期') >= 0) colMap.xqmmc = ci;
          else if (h.indexOf('性质') >= 0) colMap.kcxzmc = ci;
          else if (h.indexOf('类别') >= 0) colMap.kclbmc = ci;
          else if (h.indexOf('归属') >= 0 || h.indexOf('类型') >= 0) colMap.kklxdm = ci;
          else if (h.indexOf('补考') >= 0) colMap.bfzcj = ci;
          else if (h.indexOf('班级') >= 0) colMap.kcbj = ci;
          else if (h.indexOf('专业') >= 0) colMap.zymc = ci;
        });
        break;
      }
    }
    if (headerIdx < 0 || colMap.kcmc === undefined) {
      throw new Error('成绩页表格解析失败：没找到表头（colMap=' + JSON.stringify(colMap) + '）');
    }
    var items = [];
    for (var r = headerIdx + 1; r < rows.length; r++) {
      var cells = rows[r];
      var it = {};
      Object.keys(colMap).forEach(function (k) {
        var v = cells[colMap[k]];
        if (v !== undefined) it[k] = v;
      });
      if (it.kcmc) items.push(it);
    }
    return items;
  }

  function parseExamsHtml(html) {
    var rows = parseTable(html);
    var headerIdx = -1, colMap = {};
    for (var i = 0; i < rows.length; i++) {
      var joined = rows[i].join('|');
      if (joined.indexOf('课程') >= 0 && joined.indexOf('时间') >= 0) {
        headerIdx = i;
        rows[i].forEach(function (h, ci) {
          // 与 parseGradesHtml 同款严格匹配：不能用 indexOf('课程')，否则「课程性质」「课程代码」等
          // 表头会覆盖真正的课程名称列，导致 courseName 取到性质/代码值。
          if (h.indexOf('课程名称') >= 0 || h === '课程') colMap.kcmc = ci;
          else if (h.indexOf('考试名称') >= 0 || h.indexOf('场次') >= 0) colMap.ksmc = ci;
          else if (h.indexOf('日期') >= 0) colMap.ksrq = ci;
          else if (h.indexOf('时间') >= 0) colMap.kssj = ci;
          else if (h.indexOf('地点') >= 0 || h.indexOf('教室') >= 0) colMap.cdmc = ci;
          else if (h.indexOf('楼') >= 0 && h.indexOf('号') < 0) colMap.jxlmc = ci;
          else if (h.indexOf('教师') >= 0) colMap.jsxm = ci;
          else if (h.indexOf('校区') >= 0) colMap.xqmc = ci;
          else if (h.indexOf('性质') >= 0) colMap.kcxzmc = ci;
        });
        break;
      }
    }
    if (headerIdx < 0 || colMap.kcmc === undefined) {
      throw new Error('考试页表格解析失败：没找到表头');
    }
    var items = [];
    for (var r = headerIdx + 1; r < rows.length; r++) {
      var cells = rows[r];
      var it = {};
      Object.keys(colMap).forEach(function (k) {
        var v = cells[colMap[k]];
        if (v !== undefined) it[k] = v;
      });
      if (it.kcmc) items.push(it);
    }
    return items;
  }

  // ── 主流程 ──
  log('开始同步，目标代理: ' + PROXY);
  var tasks = {};
  tasks.grades = fetchGrades().then(function (items) { log('成绩抓到 ' + items.length + ' 条'); return items; });
  tasks.exams = fetchExams().then(function (items) { log('考试抓到 ' + items.length + ' 条'); return items; });
  tasks.schedule = fetchSchedule().then(function (j) { log('选课记录抓到 ' + j.items.length + ' 条'); return j; });

  Promise.all([
    tasks.grades.then(function (v) { return v; }, function (e) { log('成绩抓取失败(跳过): ' + e.message); return null; }),
    tasks.exams.then(function (v) { return v; }, function (e) { log('考试抓取失败(跳过): ' + e.message); return null; }),
    tasks.schedule.then(function (v) { return v; }, function (e) { log('选课记录抓取失败(跳过): ' + e.message); return null; }),
  ]).then(function (vals) {
    var body = { grades: vals[0], exams: vals[1], schedule: vals[2] };
    if (!body.grades && !body.exams && !body.schedule) {
      console.error('[gdou-sync] 三类数据全部抓取失败，不提交');
      return;
    }
    return fetch(PROXY + '/sync/ingest', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (r) { return r.json(); }).then(function (j) {
      log('入库结果: ' + JSON.stringify(j.saved || j));
      console.log('%c[gdou-sync] 同步完成 ✅ 刷新小程序即可看到新数据', 'color:green;font-weight:bold');
    });
  }).catch(function (e) {
    console.error('[gdou-sync] 同步失败:', e);
  });
})();`;

function buildScript(proxyBase) {
  return SCRIPT_TEMPLATE.replace('__PROXY__', proxyBase || 'http://127.0.0.1:8787');
}

module.exports = { buildScript };

// CLI：node server/console_sync.js [proxyBase]
if (require.main === module) {
  const base = process.argv[2] || 'http://127.0.0.1:8787';
  console.log(buildScript(base));
}
