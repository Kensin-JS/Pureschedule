'use strict'

/**
 * 解析正方教务成绩明细 HTML（cjcx_cxCjxqGjh.html）。
 * 典型三列表格：成绩分项 | 成绩分项比例 | 成绩（如 【平时】| 50% | 85）。
 * 仅提取白名单字符串字段 { name, ratio, score }，绝不携带隐私。
 */
function parseGradeDetailHtml(html) {
  const src = String(html || '')
  if (!src) return []
  const out = []
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi
  let trM
  while ((trM = trRe.exec(src)) !== null) {
    const rowHtml = trM[1]
    if (/<th\b/i.test(rowHtml)) continue
    const cells = []
    const tdRe = /<td\b[^>]*>([\s\S]*?)<\/td>/gi
    let tdM
    while ((tdM = tdRe.exec(rowHtml)) !== null) {
      const text = tdM[1]
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/\s+/g, ' ')
        .trim()
      cells.push(text)
    }
    if (cells.length < 2) continue
    const rawName = cells[0].replace(/^【+|】+$/g, '').trim()
    if (!rawName || rawName === '成绩分项') continue
    let ratio = ''
    let score = ''
    if (cells.length >= 3) {
      ratio = cells[1]
      score = cells[2]
    } else {
      score = cells[1]
    }
    if (!score && !ratio) continue
    out.push({ name: rawName, ratio: ratio, score: score })
  }
  return out
}

/** 仅接受 JSON 及受支持的包装格式，拒绝把登录页面内的脚本当成响应。 */
function parseJsonBody(text) {
  const s = String(text || '').replace(/^\uFEFF/, '').trim()
  if (!s) return null
  try { return JSON.parse(s) } catch (e) { /* 继续兜底 */ }
  if (/<(?:!doctype|html|script|body|head)\b/i.test(s)) return null
  const i = s.indexOf('{')
  const j = s.lastIndexOf('}')
  if (i >= 0 && j > i) { try { return JSON.parse(s.slice(i, j + 1)) } catch (e) { /* 继续 */ } }
  const a = s.indexOf('[')
  const b = s.lastIndexOf(']')
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)) } catch (e) { /* 放弃 */ } }
  return null
}

/** 兼容裸数组 / {items:[...]} 两种响应壳 */
function itemsOf(payload) {
  if (Array.isArray(payload)) return payload
  if (payload && Array.isArray(payload.items)) return payload.items
  return []
}

/** 各种日期写法（2026/8/31、2026-8-31、2026.8.31、2026年8月31日、"1(2026-08-31至…)"）
 *  → 严格 YYYY-MM-DD；无法识别返回 null（与 miniprogram/utils/jwdata.js 的 normalizeStartDate 一致）。 */
function normalizeStartDate(value) {
  const m = String(value || '').match(/(\d{4})[-\/.年](\d{1,2})[-\/.月](\d{1,2})/)
  if (!m) return null
  // 月/日越界校验：否则 "2026-13-45" 能通过后面的格式校验，下游 new Date() 得到 Invalid Date
  const month = parseInt(m[2], 10)
  const day = parseInt(m[3], 10)
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const p = function (n) { return (n.length < 2 ? '0' : '') + n }
  return m[1] + '-' + p(m[2]) + '-' + p(m[3])
}

// ────────────────────────────── 空闲教室查询（N2155） ──────────────────────────────

/** 周次/节次位掩码计算：去重并校验 1..30 整数，sum(Math.pow(2, n - 1))，空数组返回 '' */
function calcBitmask(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return ''
  const seen = Object.create(null)
  let sum = 0
  for (let i = 0; i < arr.length; i++) {
    const n = parseInt(arr[i], 10)
    if (isNaN(n) || n < 1 || n > 30) continue
    if (seen[n]) continue
    seen[n] = true
    sum += Math.pow(2, n - 1)
  }
  return sum > 0 ? String(sum) : ''
}

function decodeHtmlText(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

/** 从 HTML 中解析指定 id/name 的 <select> 下拉选项（兼容属性含 >、空白与常见 cx 别名） */
function parseSelectOptions(html, key) {
  const src = String(html || '')
  const out = { options: [], defaultValue: '' }
  if (!src || !key) return out
  const k = String(key)
  const candidates = [k, k + '_cx', 'cx_' + k]
  if (k === 'lh') candidates.push('jxlh', 'lh_id')
  else if (k === 'cdlb_id') candidates.push('cdlb')
  else if (k === 'xqh_id') candidates.push('xqh')

  const selRe = /<select\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/select>/gi
  const allSelects = []
  let sm
  while ((sm = selRe.exec(src)) !== null) {
    allSelects.push({ attrs: sm[1] || '', inner: sm[2] || '' })
  }

  let matchedInner = null
  for (let c = 0; c < candidates.length && matchedInner === null; c++) {
    const esc = candidates[c].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const attrRe = new RegExp('(?:^|\\s)(?:id|name)\\s*=\\s*["\']?' + esc + '["\']?(?=[\\s>]|$)', 'i')
    for (let i = 0; i < allSelects.length; i++) {
      if (attrRe.test(allSelects[i].attrs)) {
        matchedInner = allSelects[i].inner
        break
      }
    }
  }
  if (matchedInner === null) return out

  const optRe = /<option\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)(?=<\/option>|<option\b|$)/gi
  let om
  while ((om = optRe.exec(matchedInner)) !== null) {
    const attrs = om[1] || ''
    const label = decodeHtmlText(om[2])
    const vm = /value\s*=\s*["']([^"']*)["']/i.exec(attrs) || /value\s*=\s*([^\s>]+)/i.exec(attrs)
    const val = vm ? vm[1].trim() : ''
    if (!label && !val) continue
    out.options.push({ value: val, label: label || val })
    if (/\bselected\b/i.test(attrs) && !out.defaultValue) {
      out.defaultValue = val
    }
  }
  if (!out.defaultValue && out.options.length > 0) {
    out.defaultValue = out.options[0].value
  }
  return out
}

function extractSelectKeys(html) {
  const src = String(html || '')
  const keys = []
  const selRe = /<select\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi
  let sm
  while ((sm = selRe.exec(src)) !== null) {
    const attrs = sm[1] || ''
    const idm = /(?:^|\s)id\s*=\s*["']?([^\s"'>]+)["']?/i.exec(attrs)
    const nm = /(?:^|\s)name\s*=\s*["']?([^\s"'>]+)["']?/i.exec(attrs)
    const tag = (idm ? idm[1] : '') + (nm && (!idm || nm[1] !== idm[1]) ? ('/' + nm[1]) : '')
    if (tag) keys.push(tag)
  }
  return keys
}

function ensureAllOption(list) {
  const arr = Array.isArray(list) ? list.slice() : []
  const hasAll = arr.some(function (o) { return o && o.value === '' })
  if (!hasAll) {
    arr.unshift({ value: '', label: '全部' })
  }
  return arr
}

/** 解析空教室元数据页 HTML，提取校区/楼号/场地类别/学年/学期下拉项及合理兜底 */
function parseRoomMetaHtml(html) {
  const c = parseSelectOptions(html, 'xqh_id')
  const b = parseSelectOptions(html, 'lh')
  const cat = parseSelectOptions(html, 'cdlb_id')
  const y = parseSelectOptions(html, 'xnm')
  const t = parseSelectOptions(html, 'xqm')

  const campuses = c.options.length > 0 ? c.options : [{ value: '1', label: '湖光校区' }]
  const buildings = ensureAllOption(b.options)
  const rawCats = ensureAllOption(cat.options)
  const categories = rawCats.length > 1
    ? rawCats
    : [{ value: '', label: '全部' }, { value: '01', label: '多媒体教室' }]
  const defaultCampus = c.defaultValue || (campuses[0] ? campuses[0].value : '1')
  const defaultCategory = cat.defaultValue || ''
  return {
    campuses: campuses,
    buildings: buildings,
    categories: categories,
    years: y.options,
    terms: t.options,
    defaultCampus: defaultCampus,
    defaultBuilding: b.defaultValue || '',
    defaultCategory: defaultCategory,
    defaultYear: y.defaultValue || '',
    defaultTerm: t.defaultValue || '',
  }
}

/** 仅按白名单提取空教室字段，严禁收录管理员姓名/联系方式，并脱敏备注中可能出现的 11 位手机号 */
function buildRoomsPayload(payload) {
  const raw = (payload && typeof payload === 'object') ? payload : {}
  const items = itemsOf(raw)
  const rooms = []
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (!it || typeof it !== 'object') continue
    const rawNote = String(it.cdbz || it.cdjybz || it.bz || '').trim()
    const cleanNote = /^[01]{8,}$/.test(rawNote) ? '' : rawNote
    const safeNote = cleanNote.replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '***')
    rooms.push({
      id: String(it.cd_id || it.cdbh || i),
      code: String(it.cdbh || ''),
      name: String(it.cdmc || it.cdbh || ''),
      campus: String(it.xqmc || it.xqhmc || ''),
      category: String(it.cdlbmc || ''),
      seats: parseInt(it.zws, 10) || 0,
      examSeats: parseInt(it.kszws1 != null ? it.kszws1 : it.kszws, 10) || 0,
      building: String(it.jxlmc || it.lhmc || it.lh || ''),
      note: safeNote,
    })
  }
  const totalCount = parseInt(raw.totalCount != null ? raw.totalCount : raw.totalResult, 10)
  const totalPage = parseInt(raw.totalPage, 10)
  const currentPage = parseInt(raw.currentPage, 10) || 1
  return {
    totalCount: isNaN(totalCount) ? rooms.length : totalCount,
    totalPage: isNaN(totalPage) ? (rooms.length > 0 ? 1 : 0) : totalPage,
    currentPage: currentPage,
    rooms: rooms,
  }
}

/** 解析教务 N255076（学生选课学分及退课情况查询）HTML 页面，仅提取数值白名单，绝不返回原始文本或 PII */
function parseCreditProgressHtml(html) {
  const raw = String(html || '')
  const plain = raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/[０-９]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0) })
    .replace(/\s+/g, ' ')
    .trim()

  function matchNum(patterns) {
    for (let i = 0; i < patterns.length; i++) {
      const m = patterns[i].exec(plain)
      if (m && m[1] !== undefined) {
        const n = parseFloat(m[1])
        if (!isNaN(n) && n >= 0) return Math.round(n * 100) / 100
      }
    }
    return null
  }

  const requiredTotal = matchNum([
    /培养方案[^0-9]{0,20}(?:最低)?要求学分[是为：:\s]*(\d+(?:\.\d+)?)\s*分?/,
    /(?:计划要求总学分|要求总学分|毕业最低学分|最低要求学分|要求学分)[是为：:\s]*(\d+(?:\.\d+)?)\s*分?/,
    /毕业要求总?学分[是为：:\s]*(\d+(?:\.\d+)?)/,
  ])
  const innovationRequired = matchNum([
    /创新创业实践学分[^0-9]{0,16}(?:要求|需修)[^0-9]{0,8}(\d+(?:\.\d+)?)/,
    /创新创业[^0-9]{0,20}(?:要求|需修)[为是：:\s]*(\d+(?:\.\d+)?)/,
  ])
  const innovationEarned = matchNum([
    /创新创业实践学分[^。；\n]{0,40}已获得[^0-9]{0,8}(\d+(?:\.\d+)?)/,
    /已获得[^0-9]{0,12}(\d+(?:\.\d+)?)\s*(?:分|学分)[^。；\n]{0,16}创新创业/,
  ])
  const earnedTotal = matchNum([
    /(?:毕业总学分|累计已获|已获得总?学分|已修总?学分|已获得学分)[^0-9]{0,12}(\d+(?:\.\d+)?)\s*(?:分|学分)?/,
    /已获得[：:\s]*(\d+(?:\.\d+)?)\s*(?:分|学分)/,
  ])
  const selectedTotal = matchNum([
    /共选修了?\s*(\d+(?:\.\d+)?)\s*学?分/,
    /累计选修[：:\s]*(\d+(?:\.\d+)?)\s*学?分/,
  ])
  const publicElectiveRequired = matchNum([
    /(?:通识选修课?|公共选修课?|公选课?)[^0-9]{0,18}(?:最低)?(?:要求|应修|需修)[^0-9]{0,8}(\d+(?:\.\d+)?)/,
  ])

  return {
    source: 'N255076',
    requiredTotal: requiredTotal,
    earnedTotal: earnedTotal,
    selectedTotal: selectedTotal,
    publicElectiveRequired: publicElectiveRequired,
    innovationRequired: innovationRequired,
    innovationEarned: innovationEarned,
    fetchedAt: new Date().toISOString(),
  }
}

/** 解析正方 N105515（学业情况查询）教学执行计划学分树 JSON，仅提取数值白名单 */
function parseAcademicPlanJson(payload) {
  const list = Array.isArray(payload) ? payload : itemsOf(payload)
  let requiredTotal = null
  let earnedTotal = null
  let publicElectiveRequired = null
  let innovationRequired = null
  let innovationEarned = null

  function toCredit(v) {
    if (v === null || v === undefined || v === '') return null
    const n = parseFloat(v)
    return (!isNaN(n) && n >= 0) ? Math.round(n * 100) / 100 : null
  }

  for (let i = 0; i < list.length; i++) {
    const it = list[i]
    if (!it || typeof it !== 'object') continue
    const name = String(it.xfyqjd_mc || it.kclbmc || it.kcxzmc || it.mc || it.jdmc || '').trim()
    const req = toCredit(it.yqzxf !== undefined ? it.yqzxf : (it.xfyq !== undefined ? it.xfyq : it.zxf))
    const earned = toCredit(it.hdzxf !== undefined ? it.hdzxf : (it.yhxf !== undefined ? it.yhxf : it.yxzxf))
    if (!name) continue
    if (/毕业|总学分|培养方案|主修/.test(name) && req !== null && req > 0) {
      if (requiredTotal === null || req > requiredTotal) {
        requiredTotal = req
        if (earned !== null) earnedTotal = earned
      }
    }
    if (/通识选修|公共选修|公选/.test(name) && req !== null && req > 0) {
      if (publicElectiveRequired === null) publicElectiveRequired = req
    }
    if (/创新创业/.test(name)) {
      if (req !== null && innovationRequired === null) innovationRequired = req
      if (earned !== null && innovationEarned === null) innovationEarned = earned
    }
  }

  return {
    source: 'N105515',
    requiredTotal: requiredTotal,
    earnedTotal: earnedTotal,
    selectedTotal: null,
    publicElectiveRequired: publicElectiveRequired,
    innovationRequired: innovationRequired,
    innovationEarned: innovationEarned,
    itemCount: list.length,
    fetchedAt: new Date().toISOString(),
  }
}

module.exports = { parseGradeDetailHtml, parseJsonBody, itemsOf, normalizeStartDate, calcBitmask, parseSelectOptions, extractSelectKeys, parseRoomMetaHtml, buildRoomsPayload, parseCreditProgressHtml, parseAcademicPlanJson }
