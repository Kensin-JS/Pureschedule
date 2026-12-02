// utils/jwdata.js —— 登录态下抓教务三类原始 JSON（成绩/考试/选课记录）
//
// 均走 WebVPN 前缀（jw.gdou.edu.cn 校外直连不可达）：
//   https://wfw.gdou.edu.cn/https://jw.gdou.edu.cn/...
// 端点与参数照 HANDOVER 第五节（探测+实抓确认）：
//   成绩     POST /cjcx/cjcx_cxXsgrcj.html?doType=query&gnmkdm=N305005
//   考试     POST /kwgl/kscx_cxXsksxxIndex.html?gnmkdm=N358105
//   选课记录 POST /xkcx/xkmdcx_cxXkmdcxIndex.html?gnmkdm=N255010（kzlx=ck 查详情）
// 头：content-type: application/x-www-form-urlencoded;charset=UTF-8
//     x-requested-with: XMLHttpRequest
// body：xnm=&xqm=&queryModel.showCount=1000（拉全量，CURRENT_TERM 过滤在 build.js）
//
// 原始 JSON 不落盘、不进 storage，只在内存传给 build.js 构建后丢弃。

var request = require('./request.js')
var cookie = require('./cookie.js')
var cas = require('./cas.js')
var build = require('./build.js')

var JW_BASE = 'https://wfw.gdou.edu.cn/https://jw.gdou.edu.cn'

var ENDPOINTS = {
  grades: JW_BASE + '/cjcx/cjcx_cxXsgrcj.html?doType=query&gnmkdm=N305005',
  exams: JW_BASE + '/kwgl/kscx_cxXsksxxIndex.html?gnmkdm=N358105',
  electives: JW_BASE + '/xkcx/xkmdcx_cxXkmdcxIndex.html?gnmkdm=N255010',
  termInfo: JW_BASE + '/kbcx/xskbcxZccx_cxZcByXnxq.html?gnmkdm=N2154',
}

// 教务接口 xqm 编码（实测）：3=第1学期 / 12=第2学期 / 16=第3学期
// build.SEMESTER.term 是展示序号 1/2/3，请求 N2154 时需要换算
var XQM_MAP = { 1: '3', 2: '12', 3: '16' }

function authHeaders() {
  return {
    'content-type': 'application/x-www-form-urlencoded;charset=UTF-8',
    'x-requested-with': 'XMLHttpRequest',
  }
}

/** 从响应体提取 items 数组：兼容 [..] 或 {items:[..]} */
function itemsOf(data) {
  if (Array.isArray(data)) return data
  if (data && Array.isArray(data.items)) return data.items
  return []
}

/** 单个端点抓取：返回 {items, statusCode}；items 为原始记录（含敏感字段，内存即焚） */
function fetchEndpoint(url, extraBody) {
  if (!cas.hasLogin()) {
    return Promise.reject(new Error('未登录或登录已过期，请先登录'))
  }
  var body = 'xnm=&xqm=&queryModel.showCount=1000&queryModel.currentPage=1'
  if (extraBody) body = extraBody + '&' + body
  return request.requestFollow({
    url: url,
    method: 'POST',
    header: authHeaders(),
    data: body,
    dataType: 'json',
  }).then(function (res) {
    // 登录态失效时端点会 302 回 CAS 或返回登录页 HTML
    if (res.statusCode === 403 || (typeof res.data === 'string' && /pwdEncryptSalt/.test(res.data))) {
      cookie.clear()
      throw new Error('登录态已失效，请重新登录')
    }
    var items = itemsOf(res.data)
    if (!items.length) {
      // 有些端点空数据返回 {items:[]} 或 []；但 HTML 则是异常
      if (typeof res.data === 'string') {
        throw new Error('端点返回非 JSON（HTTP ' + res.statusCode + '），可能未登录')
      }
    }
    return { items: items, statusCode: res.statusCode }
  })
}

function fetchGrades() {
  return fetchEndpoint(ENDPOINTS.grades)
}

function fetchExams() {
  return fetchEndpoint(ENDPOINTS.exams)
}

/** 选课记录（课表源）需要 kzlx=ck */
function fetchElectives() {
  return fetchEndpoint(ENDPOINTS.electives, 'kzlx=ck')
}

/**
 * N2154 周次接口 → {semesterStartDate, semesterTotalWeeks}；任何失败返回 null，绝不阻断主流程。
 * 来源：gdou-shiguang-tools gdou-adapter/gdou_wecom.js fetchSemesterInfo（Apache-2.0）。
 * 请求：POST termInfo，body xnm={四位起始年}&xqm={3|12|16}（无 queryModel 参数）。
 * 响应为周次数组：取 zs/zsmc=="1" 那条（第 1 周），日期字段依次尝试 zrq/zcrq/rq/ksrq。
 * server/build_schedule.js 实测补充：zcrq 形如 "1(2026-08-31至2026-09-06)"，
 * 日期需正则提取；统一规范化为严格 YYYY-MM-DD（LocalDate.parse 兼容格式）。
 */
function fetchTermInfo() {
  if (!cas.hasLogin()) return Promise.resolve(null)
  var sem = build.SEMESTER
  var xqm = XQM_MAP[sem.term] || '3'
  var body = 'xnm=' + encodeURIComponent(sem.year) + '&xqm=' + xqm
  return request.requestFollow({
    url: ENDPOINTS.termInfo,
    method: 'POST',
    header: authHeaders(),
    data: body,
    dataType: 'json',
  }).then(function (res) {
    if (res.statusCode === 403 || (typeof res.data === 'string' && /pwdEncryptSalt/.test(res.data))) {
      return null // 登录态失效等：直接放弃学期信息，不清 cookie（三类数据抓取会统一处理）
    }
    var weeks = Array.isArray(res.data) ? res.data : []
    if (!weeks.length) return null
    var first = null
    for (var i = 0; i < weeks.length; i++) {
      var w = weeks[i]
      if (w && (String(w.zs) === '1' || String(w.zsmc) === '1')) { first = w; break }
    }
    // 未匹配到 zs/zsmc=="1" 时退到首条；首条也可能是非对象（如直接给日期字符串），保持原值交给下面规范化
    if (!first) first = weeks[0]
    var fields = ['zrq', 'zcrq', 'rq', 'ksrq']
    var startDate = null
    for (var j = 0; j < fields.length; j++) {
      // 兼容非对象形态的周次记录（参考 gdou_wecom.js）：对象取字段，非对象整体作为日期
      var raw = (first && typeof first === 'object') ? first[fields[j]] : first
      startDate = normalizeStartDate(raw)
      if (startDate) break
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate || '')) startDate = null
    if (!startDate) return null
    return { semesterStartDate: startDate, semesterTotalWeeks: weeks.length }
  }).catch(function () {
    return null
  })
}

/** 各种日期写法（2026/8/31、2026-8-31、2026.8.31、2026年8月31日、"1(2026-08-31至…)"）
 *  → 严格 YYYY-MM-DD；无法识别返回 null */
function normalizeStartDate(value) {
  var m = String(value || '').match(/(\d{4})[-\/.年](\d{1,2})[-\/.月](\d{1,2})/)
  if (!m) return null
  // 月/日越界校验：否则 "2026-13-45" 能通过后面的 ^\d{4}-\d{2}-\d{2}$ 格式校验，
  // 下游 new Date(startDate + 'T00:00:00') 得到 Invalid Date，周次/课表渲染异常
  var month = parseInt(m[2], 10)
  var day = parseInt(m[3], 10)
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  var p = function (n) { return (n.length < 2 ? '0' : '') + n }
  return m[1] + '-' + p(m[2]) + '-' + p(m[3])
}

/**
 * 抓全部三类 → {rawSchedule, rawGrades, rawExams}（仅内存）。
 * 单类失败不阻塞其他类：失败的 key 返回 null，由调用方决定兜底策略。
 */
function fetchAllRaw() {
  return Promise.all([
    fetchElectives().then(function (r) { return r.items }).catch(function () { return null }),
    fetchGrades().then(function (r) { return r.items }).catch(function () { return null }),
    fetchExams().then(function (r) { return r.items }).catch(function () { return null }),
  ]).then(function (rs) {
    return { rawSchedule: rs[0], rawGrades: rs[1], rawExams: rs[2] }
  })
}

module.exports = {
  fetchGrades: fetchGrades,
  fetchExams: fetchExams,
  fetchElectives: fetchElectives,
  fetchTermInfo: fetchTermInfo,
  fetchAllRaw: fetchAllRaw,
  normalizeStartDate: normalizeStartDate,
  ENDPOINTS: ENDPOINTS,
  JW_BASE: JW_BASE,
}
