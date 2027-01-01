'use strict'
const zlib = require('zlib')
const crypto = require('crypto')
const { createJar } = require('./cookies')
/**
 * 图书馆研习室 / 研讨室查询与预约（广东海洋大学 2-4 楼研习室与 5-7 楼研讨室）
 *
 * 依据 2026-12-31《图书馆研习室预约接口调研》直接调用超星网页接口：
 *   POST /data/apps/reserve/info                         项目规则（advanceDays / durationLimitMin 等）
 *   POST /data/apps/reserve/special/rule                 服务端时间 serverNow
 *   POST /data/apps/reserve/item/list/time               研习室列表
 *   GET  /data/apps/reserve/item/detail                  房间详情与暂停日期
 *   GET  /data/apps/reserve/item/setting                 每周开放时段模板
 *   GET  /data/apps/reserve/item/user/list               指定日期范围内的占用记录
 *   POST /data/apps/reservepc/user/histroy               当前用户自己的预约记录
 *   GET  /data/apps/reserve/user/list/myself             当前用户的当前/历史预约
 *   POST /data/apps/reserve/verify/data                  提交预约前复查时段与名额
 *   POST /data/apps/reserve/multiple/submit              提交预约（仅 reserveSubmit 确认后）
 *   POST /data/apps/forms/fore/user/info                 读取新版独立预约表单配置
 *   POST /data/apps/forms/fore/user/save                 保存新版独立表单并返回预约凭据
 *   POST /data/apps/reserve/getqrcode                    获取本人预约记录的官方预约码图片
 *
 * 安全边界：
 *   - Cookie 由小程序本机保存并在每次请求时传给云函数，只在本次调用的内存里转发给
 *     office.chaoxing.com；不写入数据库、不落盘、不记录 Cookie 内容、不回传。
 *   - 只访问 office.chaoxing.com 与 *.chaoxing.com 的 HTTPS 地址；表单登录跳转只用于
 *     取得本次表单会话 Cookie，不落盘、不回传。
 *   - 仅 reserveSubmit 确认后调用预约写接口；新版表单在服务端校验后保存并携带
 *     formsData/formUserId 提交，旧版表单直接随预约提交。
 *   - 返回客户端的数据逐字段白名单构造；丢弃其他读者的 uid、表单等内容。新版表单
 *     的姓名/学号只用于回填当前用户自己的表单，不记录其内容、不落盘。
 *   - 任何规则/占用数据缺失或格式异常时，不猜测可预约，时段状态标为 unconfirmed。
 */

const FID_ENC = '93dc853a97097427'
const ORIGIN = 'https://office.chaoxing.com'
const API_BASE = ORIGIN + '/data/apps'
// 两个独立的超星预约应用：2-4 楼研习室（reserveId=4085）与 5-7 楼研讨室（reserveId=2318）。
const RESERVE_APPS = {
  study: { key: 'study', label: '2–4楼研习室', reserveId: '4085', fidEnc: FID_ENC },
  seminar: { key: 'seminar', label: '5–7楼研讨室', reserveId: '2318', fidEnc: FID_ENC },
}
const APP_KEYS = Object.keys(RESERVE_APPS)
const DEFAULT_APP = 'study'
const RESERVE_ID = RESERVE_APPS[DEFAULT_APP].reserveId

function landingUrlOf(app) {
  return ORIGIN + '/front/web/apps/reservepc/index?reserveId=' + app.reserveId
    + '&fidEnc=' + app.fidEnc + '&sortIdStr=&tabs=1'
}

function resolveApp(value) {
  const key = typeof value === 'string' && value ? value : DEFAULT_APP
  const app = RESERVE_APPS[key]
  if (!APP_KEYS.includes(key)) throw ReserveError('input', '预约分组参数无效')
  return app
}

function resolveHistoryApps(value) {
  if (value === 'all' || value === '*') return APP_KEYS.map(function (key) { return RESERVE_APPS[key] })
  return [resolveApp(value)]
}
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
const TIMEOUT_MS = 8000
const MAX_BODY_BYTES = 2 * 1024 * 1024
const MAX_COOKIE_LENGTH = 8192
const MAX_RANGE_DAYS = 14
const MAX_ROOMS = 20
const CHINA_OFFSET_MS = 8 * 3600 * 1000
const AUTH_MESSAGE = '超星学习通登录状态已过期，请重新导入研习室 Cookie'
const MISSING_COOKIE_MESSAGE = '请先导入超星研习室 Cookie'
const UPSTREAM_MESSAGE = '研习室服务暂时不可用，请稍后重试'
const CONTEXT_MESSAGE = '研习室应用信息获取失败，请稍后重试'
const RULE_FIELDS = [
  'advanceDays', 'advanceTime', 'openTimeType', 'leastDays', 'leastTime',
  'allowReserveNowTime', 'allowReserveSameTime', 'allowReserveItemSameTime',
  'durationLimitOpen', 'durationLimitMin', 'numLimit', 'reserveNum',
  'minUserNum', 'maxUserNum', 'timeUnit', 'multiReserve', 'selectMode',
  'selectWay', 'modelType',
]
const HISTORY_STATUS_LABELS = {
  '0': '待使用',
  '1': '使用中',
  '2': '已履约',
  '7': '已取消',
  '8': '违约',
  '9': '待审批',
}

function ReserveError(kind, message) {
  const err = new Error(message || 'reserve error')
  err.name = 'ReserveError'
  err.kind = kind
  return err
}

function pad2(n) {
  return n < 10 ? '0' + n : String(n)
}

function cleanText(value, max) {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  const text = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  return text.length > max ? text.slice(0, max) : text
}

function parseDateParts(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null
  const parts = dateStr.split('-')
  const y = parseInt(parts[0], 10)
  const m = parseInt(parts[1], 10)
  const d = parseInt(parts[2], 10)
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null
  return { y: y, m: m, d: d }
}

function isValidDateString(dateStr) {
  return !!parseDateParts(dateStr)
}

function weekdayOf(dateStr) {
  const p = parseDateParts(dateStr)
  if (!p) return 0
  const w = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()
  return w === 0 ? 7 : w
}

function addDays(dateStr, delta) {
  const p = parseDateParts(dateStr)
  if (!p) return ''
  const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + Number(delta || 0)))
  return dt.getUTCFullYear() + '-' + pad2(dt.getUTCMonth() + 1) + '-' + pad2(dt.getUTCDate())
}

function daysBetween(fromDate, toDate) {
  const a = parseDateParts(fromDate)
  const b = parseDateParts(toDate)
  if (!a || !b) return NaN
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86400000)
}

/** 把 Unix 毫秒按北京时间（UTC+8）拆成日期/时间；云函数运行时区不一定在 Asia/Shanghai。 */
function cnParts(ms) {
  const dt = new Date(Number(ms) + CHINA_OFFSET_MS)
  const y = dt.getUTCFullYear()
  const m = dt.getUTCMonth() + 1
  const d = dt.getUTCDate()
  const hh = dt.getUTCHours()
  const mm = dt.getUTCMinutes()
  const ss = dt.getUTCSeconds()
  const w = dt.getUTCDay()
  return {
    date: y + '-' + pad2(m) + '-' + pad2(d),
    weekday: w === 0 ? 7 : w,
    minutes: hh * 60 + mm,
    secondsMs: (hh * 3600 + mm * 60 + ss) * 1000 + dt.getUTCMilliseconds(),
    time: pad2(hh) + ':' + pad2(mm),
  }
}

function cnDate(ms) {
  const n = Number(ms)
  if (!isFinite(n) || n <= 0) return ''
  return cnParts(n).date
}

function cnTime(ms) {
  const n = Number(ms)
  if (!isFinite(n) || n <= 0) return ''
  return cnParts(n).time
}

function parseHHMM(value) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || ''))
  return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : -1
}

function cnDateTimeMs(dateStr, timeStr) {
  const p = parseDateParts(dateStr)
  const min = parseHHMM(timeStr)
  if (!p || min < 0) return NaN
  return Date.UTC(p.y, p.m - 1, p.d, 0, min, 0, 0) - CHINA_OFFSET_MS
}

function maxDate(a, b) {
  return a >= b ? a : b
}

function minDate(a, b) {
  return a <= b ? a : b
}

function normalizeCookie(raw) {
  if (typeof raw !== 'string') return ''
  let cookie = raw.trim()
  if (/^cookie\s*:/i.test(cookie)) cookie = cookie.replace(/^cookie\s*:/i, '').trim()
  if (!cookie || cookie.length > MAX_COOKIE_LENGTH) return ''
  if (/[\r\n]/.test(cookie) || cookie.indexOf('=') < 0) return ''
  return cookie
}

function cookieValue(cookie, name) {
  const parts = String(cookie || '').split(';')
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i].trim()
    const eq = seg.indexOf('=')
    if (eq <= 0) continue
    if (seg.slice(0, eq).trim() !== name) continue
    let value = seg.slice(eq + 1).trim()
    try { value = decodeURIComponent(value) } catch (_) { /* 保留原值 */ }
    return value
  }
  return ''
}

function extractReserveIdEnc(html) {
  const src = String(html || '')
  const m = /reserveIdEnc\s*[:=]\s*['"]([0-9a-fA-F]{8,64})['"]/.exec(src)
  return m ? m[1] : ''
}

function isLoginHtml(html) {
  const src = String(html || '')
  return /passport2\.chaoxing\.com|passport\.chaoxing\.com|\/wlogin|用户登录/.test(src)
}

function encodeForm(fields) {
  return Object.keys(fields || {}).map(function (key) {
    return encodeURIComponent(key) + '=' + encodeURIComponent(fields[key] == null ? '' : String(fields[key]))
  }).join('&')
}

function defaultRequest(options) {
  const axios = require('axios')
  return axios.request({
    method: options.method,
    url: options.url,
    params: options.params,
    data: options.data,
    headers: options.headers,
    timeout: TIMEOUT_MS,
    maxRedirects: 0,
    maxContentLength: MAX_BODY_BYTES,
    maxBodyLength: 64 * 1024,
    responseType: 'text',
    validateStatus: function () { return true },
    transformResponse: [function (data) { return data }],
  }).then(function (res) {
    return { status: res.status, headers: res.headers || {}, data: res.data }
  })
}

function safeUpstreamMessage(json) {
  const msg = json && typeof json.msg === 'string' ? cleanText(json.msg, 120) : ''
  if (/登录|login/i.test(msg)) return 'auth'
  if (/未查询到您所访问的应用/.test(msg)) return 'context'
  if (/已满|约满/.test(msg)) return 'full'
  return msg ? 'other' : 'none'
}

async function send(deps, options) {
  const request = typeof deps.request === 'function' ? deps.request : defaultRequest
  let res
  try {
    res = await request(options)
  } catch (_) {
    throw ReserveError('upstream', UPSTREAM_MESSAGE)
  }
  const status = res && Number(res.status)
  if (!res || !isFinite(status)) throw ReserveError('upstream', UPSTREAM_MESSAGE)
  if (status >= 300 && status < 400) throw ReserveError('auth', AUTH_MESSAGE)
  if (status !== 200) throw ReserveError('upstream', UPSTREAM_MESSAGE)
  return res
}

function baseHeaders(cookie, html, app) {
  const target = app || RESERVE_APPS[DEFAULT_APP]
  const headers = {
    'User-Agent': USER_AGENT,
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'Cookie': cookie,
    'Referer': landingUrlOf(target),
  }
  if (html) {
    headers.Accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
  } else {
    headers.Accept = 'application/json, text/javascript, */*; q=0.01'
    headers['X-Requested-With'] = 'XMLHttpRequest'
  }
  return headers
}

function parseJsonBody(data) {
  if (data && typeof data === 'object' && !Buffer.isBuffer(data)) return data
  const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data == null ? '' : data)
  if (!text) throw ReserveError('upstream', UPSTREAM_MESSAGE)
  if (/^\s*</.test(text)) throw ReserveError('auth', AUTH_MESSAGE)
  try {
    return JSON.parse(text)
  } catch (_) {
    throw ReserveError('upstream', UPSTREAM_MESSAGE)
  }
}

async function apiGet(deps, cookie, path, params, app) {
  const res = await send(deps, {
    method: 'GET',
    url: API_BASE + path,
    params: params,
    headers: baseHeaders(cookie, false, app),
  })
  return parseJsonBody(res.data)
}

async function apiPost(deps, cookie, path, fields, app, extraHeaders) {
  const headers = baseHeaders(cookie, false, app)
  headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
  if (extraHeaders && typeof extraHeaders === 'object') {
    Object.keys(extraHeaders).forEach(function (key) { headers[key] = extraHeaders[key] })
  }
  const res = await send(deps, {
    method: 'POST',
    url: API_BASE + path,
    data: encodeForm(fields),
    headers: headers,
  })
  return parseJsonBody(res.data)
}

function ensureSuccess(json) {
  if (json && json.success === true && json.data && typeof json.data === 'object') return json.data
  const kind = safeUpstreamMessage(json)
  if (kind === 'auth') throw ReserveError('auth', AUTH_MESSAGE)
  if (kind === 'context') throw ReserveError('context', CONTEXT_MESSAGE)
  throw ReserveError('upstream', UPSTREAM_MESSAGE)
}

async function getContext(cookie, app, deps) {
  const res = await send(deps, {
    method: 'GET',
    url: landingUrlOf(app),
    headers: baseHeaders(cookie, true, app),
  })
  const html = Buffer.isBuffer(res.data) ? res.data.toString('utf8') : String(res.data == null ? '' : res.data)
  const enc = extractReserveIdEnc(html)
  if (enc) return { reserveIdEnc: enc }
  if (isLoginHtml(html)) throw ReserveError('auth', AUTH_MESSAGE)
  throw ReserveError('context', CONTEXT_MESSAGE)
}

function serverNowOf(ruleData) {
  const now = Number(ruleData && ruleData.serverNow)
  if (!isFinite(now) || now <= 0) throw ReserveError('upstream', UPSTREAM_MESSAGE)
  return now
}

function pickRules(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const out = {}
  RULE_FIELDS.forEach(function (key) {
    const value = source[key]
    if (typeof value === 'number' && isFinite(value)) out[key] = value
    else if (typeof value === 'boolean') out[key] = value
    else if (typeof value === 'string') out[key] = cleanText(value, 60)
    else out[key] = ''
  })
  return out
}

/**
 * 复刻页面 initHeader 的日期窗口：今天起 advanceDays 天；
 * 当前时间超过 advanceTime 时加 1 天；leastDays/leastTime 满足时整体后移。
 */
function computeDatePlan(serverNowMs, rules) {
  const now = cnParts(serverNowMs)
  const r = rules || {}
  let advanceDays = Number(r.advanceDays)
  if (!isFinite(advanceDays) || advanceDays < 0) advanceDays = 0
  const advanceTimeMin = parseHHMM(r.advanceTime)
  if (advanceTimeMin >= 0 && now.minutes > advanceTimeMin) advanceDays += 1
  let diff = 0
  const leastDays = Number(r.leastDays) || 0
  const leastTimeMin = parseHHMM(r.leastTime)
  if (leastDays !== 0 && leastTimeMin >= 0) {
    diff = leastDays === -1 ? 0 : Math.max(0, Math.trunc(leastDays))
    if (now.minutes > leastTimeMin) diff += 1
  }
  let count = Math.max(0, Math.trunc(advanceDays) - diff)
  if (count > 31) count = 31
  const startDate = addDays(now.date, diff)
  const dates = []
  for (let i = 0; i < count; i++) dates.push(addDays(startDate, i))
  return { startDate: startDate, endDate: dates.length ? dates[dates.length - 1] : '', dates: dates }
}

function openTextOf(item) {
  const list = item && Array.isArray(item.reserveIntervalList) ? item.reserveIntervalList : []
  let start = ''
  let end = ''
  list.forEach(function (seg) {
    if (!seg || Number(seg.available) !== 1) return
    const st = typeof seg.startTime === 'string' && parseHHMM(seg.startTime) >= 0 ? seg.startTime : ''
    const en = typeof seg.endTime === 'string' && parseHHMM(seg.endTime) >= 0 ? seg.endTime : ''
    if (!st || !en) return
    if (!start || st < start) start = st
    if (!end || en > end) end = en
  })
  return start && end ? start + '-' + end : ''
}

function normalizeRooms(items) {
  if (!Array.isArray(items)) throw ReserveError('upstream', UPSTREAM_MESSAGE)
  const rooms = []
  const seen = Object.create(null)
  for (let i = 0; i < items.length && rooms.length < MAX_ROOMS; i++) {
    const item = items[i]
    if (!item || typeof item !== 'object') continue
    const id = typeof item.id === 'number' ? item.id : parseInt(item.id, 10)
    const name = cleanText(item.name, 60)
    if (!isFinite(id) || id <= 0 || !name || seen[id]) continue
    seen[id] = true
    rooms.push({ id: id, name: name, openText: openTextOf(item) })
  }
  return rooms
}

function parsePauseList(itemData) {
  const pause = itemData && itemData.pauseDate
  let raw = pause && typeof pause === 'object' && !Array.isArray(pause) ? pause.dateJson : pause
  if (typeof raw === 'string') {
    if (!raw.trim()) raw = []
    else {
      try { raw = JSON.parse(raw) } catch (_) { return null }
    }
  }
  if (raw == null) return []
  if (!Array.isArray(raw)) return []
  const out = []
  raw.forEach(function (entry) {
    if (!entry || typeof entry !== 'object') return
    const startDate = typeof entry.startDate === 'string' ? entry.startDate.trim() : ''
    const endDate = typeof entry.endDate === 'string' ? entry.endDate.trim() : ''
    if (!/^\d{4}-\d{2}-\d{2}/.test(startDate) || !/^\d{4}-\d{2}-\d{2}/.test(endDate)) return
    out.push({ startDate: startDate, endDate: endDate, reason: cleanText(entry.reason, 80) })
  })
  return out
}

/** 与页面 pauseDateList 的处理一致：暂停区间内（按日期时间）的时段不可预约。 */
function matchPause(dateStr, startMin, endMin, pauses) {
  if (!Array.isArray(pauses) || !pauses.length) return null
  for (let i = 0; i < pauses.length; i++) {
    const p = pauses[i]
    const sd = p.startDate
    const ed = p.endDate
    let startDay
    let endDay
    let startTime = '00:00'
    let endTime = '23:59'
    if (sd.length <= 10 && ed.length <= 10) {
      startDay = sd.slice(0, 10)
      endDay = ed.slice(0, 10)
      if (dateStr < startDay || dateStr > endDay) continue
      return p.reason || ''
    }
    startDay = sd.slice(0, 10)
    endDay = ed.slice(0, 10)
    if (dateStr < startDay || dateStr > endDay) continue
    const sm = /^\d{4}-\d{2}-\d{2}[ T](\d{2}:\d{2})/.exec(sd)
    const em = /^\d{4}-\d{2}-\d{2}[ T](\d{2}:\d{2})/.exec(ed)
    if (sm) startTime = sm[1]
    if (em) endTime = em[1]
    const sMin = parseHHMM(startTime)
    const eMin = parseHHMM(endTime)
    if (dateStr === startDay && sMin >= 0 && endMin <= sMin) continue
    if (dateStr === endDay && eMin >= 0 && startMin >= eMin) continue
    return p.reason || ''
  }
  return null
}

function parseHolidayBound(value, isEnd) {
  if (typeof value !== 'string') return NaN
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(value.trim())
  if (!m) return NaN
  const y = parseInt(m[1], 10)
  const mo = parseInt(m[2], 10)
  const d = parseInt(m[3], 10)
  const hh = m[4] != null ? parseInt(m[4], 10) : (isEnd ? 23 : 0)
  const mi = m[5] != null ? parseInt(m[5], 10) : (isEnd ? 59 : 0)
  const ss = m[6] != null ? parseInt(m[6], 10) : (isEnd ? 59 : 0)
  return Date.UTC(y, mo - 1, d, hh, mi, ss) - CHINA_OFFSET_MS
}

/** 与 BaseUtils.isHoilday 一致：在节假日 startTime ~ endTime 内选用 hoildayIntervalMap 的覆盖模板。 */
function findHoliday(serverNowMs, dateStr, holidays) {
  if (!Array.isArray(holidays) || !holidays.length) return null
  const today = cnDate(serverNowMs)
  const diff = daysBetween(today, dateStr)
  if (!isFinite(diff)) return null
  const current = Number(serverNowMs) + diff * 86400000
  for (let i = 0; i < holidays.length; i++) {
    const h = holidays[i]
    if (!h || typeof h !== 'object') continue
    const start = parseHolidayBound(h.startTime, false)
    const end = parseHolidayBound(h.endTime, true)
    if (isFinite(start) && isFinite(end) && current >= start && current <= end) return h
  }
  return null
}

function templateFor(settings, weekday, holiday) {
  const common = settings && settings.commonIntervalMap && typeof settings.commonIntervalMap === 'object'
    ? settings.commonIntervalMap
    : {}
  let intervals = common[weekday]
  if (holiday && Number(holiday.hoildayIntervalBetweenId) > 0) {
    const map = settings && (settings.hoildayIntervalMap || settings.holidayIntervalMap)
    const group = map && typeof map === 'object' ? map[holiday.hoildayIntervalBetweenId] : null
    intervals = group && typeof group === 'object' ? group[weekday] : []
  }
  return Array.isArray(intervals) ? intervals : []
}

function buildOccupancy(rows, myUid) {
  const map = Object.create(null)
  if (!Array.isArray(rows)) return null
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (!row || typeof row !== 'object') return null
    const intervalId = row.reserveIntervalId == null ? '' : String(row.reserveIntervalId)
    if (!intervalId) return null
    const startMs = Number(row.starttime)
    const date = isFinite(startMs) && startMs > 0
      ? cnDate(startMs)
      : (isValidDateString(row.today) ? row.today : '')
    if (!date) return null
    const key = intervalId + '_' + date
    let entry = map[key]
    if (!entry) {
      entry = map[key] = { count: 0, firstStatus: row.status, mine: false }
    }
    const num = Number(row.reserveNum)
    entry.count += isFinite(num) && num > 0 ? num : 1
    if (myUid && String(row.uid) === myUid && Number(row.status) !== 8) entry.mine = true
  }
  return map
}

function extractMyUid(cookie) {
  const value = cookieValue(cookie, 'oa_uid')
  return /^\d{1,20}$/.test(value) ? value : ''
}

function normalizeSettings(settings) {
  if (!settings || typeof settings !== 'object') throw ReserveError('upstream', UPSTREAM_MESSAGE)
  const common = settings.commonIntervalMap
  if (!common || typeof common !== 'object' || Array.isArray(common)) {
    throw ReserveError('upstream', UPSTREAM_MESSAGE)
  }
  return settings
}

/**
 * 计算指定日期范围内每天的时段状态。
 * 返回的每个时段只含 start/end/status/reason/mine，不包含其他读者的任何信息。
 */
function buildBoardDates(opts) {
  const options = opts || {}
  const serverNow = options.serverNow
  const rules = options.rules || {}
  const settings = normalizeSettings(options.settings)
  const itemData = options.reserveItemData || {}
  const occupancyRows = Array.isArray(options.occupancyRows) ? options.occupancyRows : []
  const myUid = options.myUid || ''
  const startDate = options.startDate
  const endDate = options.endDate
  const plan = computeDatePlan(serverNow, rules)
  const allowed = Object.create(null)
  plan.dates.forEach(function (d) { allowed[d] = true })
  const pauses = parsePauseList(itemData)
  if (pauses === null) throw ReserveError('upstream', UPSTREAM_MESSAGE)
  const occupancy = buildOccupancy(occupancyRows, myUid)
  if (!occupancy) throw ReserveError('upstream', UPSTREAM_MESSAGE)
  const now = cnParts(serverNow)
  const holidays = Array.isArray(settings.hoildays) ? settings.hoildays
    : (Array.isArray(settings.holidays) ? settings.holidays : [])
  const dates = []
  const span = daysBetween(startDate, endDate)
  if (!isFinite(span) || span < 0 || span + 1 > MAX_RANGE_DAYS) throw ReserveError('input', '查询日期范围无效')
  for (let i = 0; i <= span; i++) {
    const date = addDays(startDate, i)
    const weekday = weekdayOf(date)
    const holiday = findHoliday(serverNow, date, holidays)
    const intervals = templateFor(settings, weekday, holiday)
    const slots = []
    intervals.forEach(function (raw) {
      if (!raw || typeof raw !== 'object') return
      const startMin = parseHHMM(raw.startTime)
      const endMin = parseHHMM(raw.endTime)
      if (startMin < 0 || endMin <= startMin) return
      const intervalId = raw.id == null ? '' : String(raw.id)
      const capacityRaw = Number(raw.userNum)
      const capacity = isFinite(capacityRaw) && capacityRaw > 0 ? capacityRaw : 1
      const entry = intervalId ? occupancy[intervalId + '_' + date] : null
      let status = 'closed'
      let reason = ''
      const open = Number(raw.available) === 1
      if (!open) {
        if (Number(raw.available) === 0) reason = ''
      } else if (!allowed[date]) {
        reason = '不在可预约日期范围'
      } else {
        const pauseReason = matchPause(date, startMin, endMin, pauses)
        if (pauseReason !== null) {
          reason = pauseReason || '暂停开放'
        } else if (date === now.date && endMin <= now.minutes) {
          reason = '已过时段'
        } else if (date === now.date && Number(rules.allowReserveNowTime) === 1 && now.minutes >= startMin && now.minutes <= endMin) {
          reason = '当前时段不可预约'
        } else if (Number(rules.allowReserveNowTime) > 1 && cnDateTimeMs(date, raw.startTime) - serverNow <= Number(rules.allowReserveNowTime)) {
          reason = '即将开始，暂不可预约'
        } else if (entry && Number(entry.firstStatus) === 8) {
          reason = '该时段不可预约'
        } else if (entry && entry.mine) {
          status = 'mine'
        } else if (entry && entry.count >= capacity) {
          status = 'full'
        } else {
          status = 'available'
        }
      }
      slots.push({
        start: raw.startTime,
        end: raw.endTime,
        status: status,
        reason: reason,
        mine: !!(entry && entry.mine),
        _startMin: startMin,
        _intervalId: raw.id,
      })
    })
    slots.sort(function (a, b) { return a._startMin - b._startMin })
    const cleanSlots = slots.map(function (s) {
      const slot = { start: s.start, end: s.end, status: s.status, reason: s.reason, mine: s.mine }
      if (options.forBooking) slot.intervalId = s._intervalId
      return slot
    })
    dates.push({ date: date, weekday: weekday, slots: cleanSlots })
  }
  return {
    dates: dates,
    allowedDates: plan.dates.slice(),
  }
}

function normalizeHistoryPage(data, cpage, nowMs, appMeta) {
  const source = data && typeof data === 'object' ? data : {}
  const rows = []
  const inputRows = Array.isArray(source.rows) ? source.rows : []
  inputRows.forEach(function (row) {
    if (!row || typeof row !== 'object') return
    const startMs = Number(row.starttime)
    const endMs = Number(row.endtime)
    const date = isValidDateString(row.today) ? row.today : cnDate(startMs)
    if (!date) return
    const name = cleanText(row.name, 60)
    const statusNum = Number(row.status)
    const status = isFinite(statusNum) ? statusNum : -1
    rows.push({
      id: row.id == null ? '' : cleanText(String(row.id), 40),
      group: appMeta ? appMeta.key : '',
      groupLabel: appMeta ? appMeta.label : '',
      name: name,
      date: date,
      startTime: isFinite(startMs) && startMs > 0 ? cnTime(startMs) : '',
      endTime: isFinite(endMs) && endMs > 0 ? cnTime(endMs) : '',
      status: status,
      statusLabel: HISTORY_STATUS_LABELS[String(status)] || '其他状态',
      cancelled: row.isCancel === 1 || Number(row.isCancel) === 1 || status === 7,
      signInModel: Number(row.signInModel) || 0,
    })
  })
  const totalRowNum = Number(source.totalRow)
  const totalPageNum = Number(source.totalPage)
  const totalRow = isFinite(totalRowNum) && totalRowNum >= 0 ? Math.trunc(totalRowNum) : rows.length
  const totalPage = isFinite(totalPageNum) && totalPageNum >= 0 ? Math.trunc(totalPageNum) : (rows.length ? 1 : 0)
  return {
    cpage: cpage,
    totalRow: totalRow,
    totalPage: totalPage,
    rows: rows,
    fetchedAt: nowMs,
    updatedAt: new Date(nowMs).toISOString(),
  }
}

function parsedNow(deps) {
  const now = typeof deps.now === 'function' ? Number(deps.now()) : Date.now()
  return isFinite(now) && now > 0 ? now : Date.now()
}

async function buildOverview(cookie, ev, deps) {
  const app = resolveApp(ev && ev.app)
  const context = await getContext(cookie, app, deps)
  const enc = context.reserveIdEnc
  const [ruleJson, infoJson, listJson] = await Promise.all([
    apiPost(deps, cookie, '/reserve/special/rule', { reserveId: app.reserveId, fidEnc: app.fidEnc }, app),
    apiPost(deps, cookie, '/reserve/info', { reserveId: app.reserveId, reserveIdEnc: enc, fidEnc: app.fidEnc }, app),
    apiPost(deps, cookie, '/reserve/item/list/time', {
      sw: '',
      reserveId: app.reserveId,
      resvAppId: app.reserveId,
      startTime: '',
      endTime: '',
      reserveIdEnc: enc,
      fidEnc: app.fidEnc,
    }, app),
  ])
  const ruleData = ensureSuccess(ruleJson)
  const infoData = ensureSuccess(infoJson)
  const listData = ensureSuccess(listJson)
  if (infoData.loginStatus === false) throw ReserveError('auth', AUTH_MESSAGE)
  const serverNow = serverNowOf(ruleData)
  if (!infoData.reserveData || typeof infoData.reserveData !== 'object') throw ReserveError('upstream', UPSTREAM_MESSAGE)
  const rules = pickRules(infoData.reserveData)
  if (Number(rules.openTimeType) !== 0) {
    throw ReserveError('unsupported', '当前预约开放规则暂不支持，请稍后再试')
  }
  const plan = computeDatePlan(serverNow, rules)
  if (!plan.dates.length) throw ReserveError('empty', '当前没有可预约日期，请稍后再试')
  const rooms = normalizeRooms(listData.reserveItemList)
  if (!rooms.length) throw ReserveError('upstream', UPSTREAM_MESSAGE)
  const fetchedAt = parsedNow(deps)
  return {
    app: app.key,
    appLabel: app.label,
    serverNow: serverNow,
    fetchedAt: fetchedAt,
    updatedAt: new Date(fetchedAt).toISOString(),
    rules: rules,
    dates: plan.dates.map(function (date) { return { date: date, weekday: weekdayOf(date) } }),
    rooms: rooms,
  }
}

async function buildBoard(cookie, ev, deps, forBooking = false) {
  const app = resolveApp(ev && ev.app)
  const itemId = parseInt(ev && ev.itemId, 10)
  const startDate = ev && typeof ev.startDate === 'string' ? ev.startDate.trim() : ''
  const endDate = ev && typeof ev.endDate === 'string' ? ev.endDate.trim() : ''
  if (!isFinite(itemId) || itemId <= 0) throw ReserveError('input', '房间参数无效')
  if (!isValidDateString(startDate) || !isValidDateString(endDate)) throw ReserveError('input', '日期参数无效')
  const span = daysBetween(startDate, endDate)
  if (!isFinite(span) || span < 0 || span + 1 > MAX_RANGE_DAYS) throw ReserveError('input', '查询日期范围无效')

  const context = await getContext(cookie, app, deps)
  const enc = context.reserveIdEnc
  const [ruleJson, detailJson, settingJson, userJson] = await Promise.all([
    apiPost(deps, cookie, '/reserve/special/rule', { reserveId: app.reserveId, fidEnc: app.fidEnc }, app),
    apiGet(deps, cookie, '/reserve/item/detail', { id: itemId, reserveIdEnc: enc, fidEnc: app.fidEnc }, app),
    apiGet(deps, cookie, '/reserve/item/setting', { reserveId: app.reserveId, itemId: itemId, fidEnc: app.fidEnc }, app),
    apiGet(deps, cookie, '/reserve/item/user/list', {
      reserveId: app.reserveId,
      itemId: itemId,
      fidEnc: app.fidEnc,
      startTime: startDate,
      endTime: endDate,
    }, app),
  ])
  const ruleData = ensureSuccess(ruleJson)
  const detail = ensureSuccess(detailJson)
  const settings = ensureSuccess(settingJson)
  const occupancy = ensureSuccess(userJson)
  if (detail.loginStatus === false) throw ReserveError('auth', AUTH_MESSAGE)
  const itemData = detail.reserveItemData
  if (!itemData || typeof itemData !== 'object') throw ReserveError('upstream', UPSTREAM_MESSAGE)
  if (Number(itemData.id) !== itemId) throw ReserveError('upstream', UPSTREAM_MESSAGE)
  if (!Array.isArray(occupancy.reserveUserList)) throw ReserveError('upstream', UPSTREAM_MESSAGE)
  if (!detail.reserveData || typeof detail.reserveData !== 'object') throw ReserveError('upstream', UPSTREAM_MESSAGE)
  if (Number(detail.reserveData.openTimeType) !== 0) {
    throw ReserveError('unsupported', '当前预约开放规则暂不支持，请稍后再试')
  }
  const serverNow = serverNowOf(ruleData)
  const rules = pickRules(detail.reserveData)
  const board = buildBoardDates({
    forBooking,
    serverNow: serverNow,
    rules: rules,
    settings: settings,
    reserveItemData: itemData,
    occupancyRows: occupancy.reserveUserList,
    myUid: extractMyUid(cookie),
    startDate: startDate,
    endDate: endDate,
  })
  if (forBooking) return { detail, slots: board.dates[0].slots }
  const fetchedAt = parsedNow(deps)
  return {
    app: app.key,
    appLabel: app.label,
    serverNow: serverNow,
    fetchedAt: fetchedAt,
    updatedAt: new Date(fetchedAt).toISOString(),
    itemId: itemId,
    name: cleanText(itemData.name, 60),
    rules: rules,
    dates: board.dates,
  }
}

function bookingFailure(json) {
  const msg = typeof json.msg === 'string' ? json.msg : ''
  if (/登录/.test(msg)) throw ReserveError('auth', AUTH_MESSAGE)
  if (/上限|次数|限制/.test(msg)) return '已达到预约限制，请查看我的预约和学校规则'
  if (/冲突|重复|已约|已满|占用/.test(msg)) return '时段已满或与已有预约冲突，请刷新后重选'
  if (/违约|黑名单/.test(msg)) return '预约资格受限，请在学习通查看违约记录'
  if (/未开放|未到|时间|时段/.test(msg)) return '当前时段不可预约或不在开放时间内，请刷新后重选'
  if (/表单|填写|必填|字段/.test(msg)) return '预约表单未通过校验，请检查填写内容'
  return '学习通未接受预约，请刷新时段或到官方页面核对预约要求'
}

/** 该房间是否要求填写官方表单，以及属于新版独立表单还是旧版 room 内置表单。 */
function formMetaOf(item) {
  if (Number(item.isForms) !== 1) return { required: false, mode: 'none' }
  const version = Number(item.version) || 0
  if (version === 1) {
    const candidates = [item.formPcUrl, item.formApplyUrl, item.formWechatUrl]
    for (let i = 0; i < candidates.length; i++) {
      const raw = candidates[i]
      if (typeof raw !== 'string' || !raw) continue
      let url
      try { url = new URL(raw, ORIGIN) } catch (_) { continue }
      if (url.protocol === 'http:') url.protocol = 'https:'
      if (url.hostname !== 'office.chaoxing.com') continue
      const formId = url.searchParams.get('id') || ''
      const enc = url.searchParams.get('enc') || ''
      if (!/^\d+$/.test(formId) || !enc) continue
      return { required: true, mode: 'new', formId: formId, enc: enc, formAppId: url.searchParams.get('formAppId') || '' }
    }
    return { required: true, mode: 'unsupported', reason: '该房间的预约表单地址无效' }
  }
  if (version === 0) {
    let config = item.formsNow
    if (typeof config === 'string') {
      try { config = JSON.parse(config) } catch (_) { config = null }
    }
    if (!Array.isArray(config) || !config.length) {
      return { required: true, mode: 'unsupported', reason: '该房间的预约表单配置为空' }
    }
    return { required: true, mode: 'old', config: config }
  }
  return { required: true, mode: 'unsupported', reason: '该房间的预约表单版本暂不支持' }
}

function optionsOf(field) {
  const raw = field && Array.isArray(field.options) ? field.options : []
  const out = []
  raw.forEach(function (option) {
    const text = option && typeof option === 'object'
      ? (option.title != null ? option.title : (option.label != null ? option.label : (option.value != null ? option.value : option.val)))
      : option
    const value = cleanText(text, 60)
    if (value) out.push({ value: value, label: value })
  })
  return out
}

function normalizeFormComponents(config, mode, prefill) {
  const fields = []
  let unsupported = ''
  const profile = prefill && typeof prefill === 'object' ? prefill : {}
  for (let i = 0; i < config.length; i++) {
    const widget = config[i]
    if (!widget || typeof widget !== 'object') continue
    const compt = String(widget.compt || '')
    if (!compt) continue
    const field = Array.isArray(widget.fields) && widget.fields[0] ? widget.fields[0] : null
    if (!field) { unsupported = '表单包含无法识别的字段'; break }
    if (mode === 'new' && (field.visible === false || field.editable === false)) continue
    const label = cleanText(field.label, 40) || ('字段' + widget.id)
    const required = !!(field.verify && field.verify.required)
    let defaultValue = ''
    if (/姓名/.test(label) && profile.name) defaultValue = profile.name
    else if (/学号/.test(label) && profile.sno) defaultValue = profile.sno
    if (compt === 'editinput' || compt === 'numberinput' || compt === 'edittextarea') {
      const charLimit = field.verify && field.verify.charLimit ? field.verify.charLimit : {}
      let maxLength = 0
      if (charLimit.open) {
        const size = Number(charLimit.size)
        if (isFinite(size) && size > 0) maxLength = Math.max(1, Math.min(300, Math.round(size)))
      }
      fields.push({
        id: widget.id,
        key: String(widget.id),
        compt: compt,
        control: compt === 'edittextarea' ? 'textarea' : 'text',
        label: label,
        required: required,
        maxLength: maxLength,
        defaultValue: defaultValue,
      })
      continue
    }
    if (compt === 'selectbox' || compt === 'radiobutton') {
      const options = optionsOf(field)
      if (!options.length) { unsupported = '表单选项缺失'; break }
      fields.push({
        id: widget.id,
        key: String(widget.id),
        compt: compt,
        control: 'select',
        label: label,
        required: required,
        maxLength: 0,
        options: options,
        defaultValue: '',
      })
      continue
    }
    unsupported = '该房间的表单包含暂不支持的题型'
    break
  }
  return { fields: fields, unsupported: unsupported }
}

function formRefererOf(meta, app) {
  return 'https://office.chaoxing.com/front/web/apps/forms/fore/apply?id=' + encodeURIComponent(meta.formId)
    + '&formAppId=' + encodeURIComponent(meta.formAppId || '')
    + '&enc=' + encodeURIComponent(meta.enc)
    + '&successLoading=1&fidEnc=' + encodeURIComponent(app.fidEnc)
}

function mergeCookieHeaders(base, extra) {
  const map = Object.create(null)
  function take(raw) {
    String(raw == null ? '' : raw).split(';').forEach(function (part) {
      const idx = part.indexOf('=')
      if (idx <= 0) return
      const name = part.slice(0, idx).trim()
      if (!name) return
      map[name] = part.slice(idx + 1).trim()
    })
  }
  take(base)
  take(extra)
  return Object.keys(map).map(function (name) { return name + '=' + map[name] }).join('; ')
}

/**
 * 进入官方表单会发生一次 /api/third/user/login 跳转，并在 office.chaoxing.com
 * 下发 session_oa 等会话 Cookie。表单保存接口要求带上这次会话，否则会返回
 * “当前用户信息发生变化，请刷新页面后重试”。这里用本机现有 Cookie 模拟这次跳转。
 */
async function openFormSession(cookie, app, item, deps) {
  const request = typeof deps.request === 'function' ? deps.request : defaultRequest
  let current = ''
  try {
    current = new URL(item.pcUrl || item.applyUrl || item.wechatUrl, ORIGIN).toString()
  } catch (_) {
    throw ReserveError('upstream', '学习通表单入口异常，请稍后重试')
  }
  if (!/^https:\/\/([a-z0-9-]+\.)*chaoxing\.com\//i.test(current)) {
    throw ReserveError('upstream', '学习通表单入口异常，请稍后重试')
  }
  const jar = createJar()
  let finalUrl = ''
  for (let hop = 0; hop < 8; hop++) {
    let res
    try {
      res = await request({
        method: 'GET',
        url: current,
        headers: baseHeaders(mergeCookieHeaders(cookie, jar.header(current)), true, app),
      })
    } catch (_) {
      throw ReserveError('upstream', '学习通表单会话建立失败，请稍后重试')
    }
    if (res && res.headers && res.headers['set-cookie']) jar.update(res.headers['set-cookie'], current)
    finalUrl = current
    if (res && res.status >= 300 && res.status < 400 && res.headers && res.headers.location) {
      let next
      try { next = new URL(res.headers.location, current) } catch (_) { break }
      if (next.protocol !== 'https:' || !/(^|\.)chaoxing\.com$/i.test(next.hostname)) break
      current = next.toString()
      continue
    }
    break
  }
  let finalPath = ''
  let finalHost = ''
  try {
    const u = new URL(finalUrl)
    finalHost = u.hostname
    finalPath = u.pathname
  } catch (_) {}
  if (finalHost === 'passport2.chaoxing.com' || /\/login/i.test(finalPath)) {
    throw ReserveError('auth', AUTH_MESSAGE)
  }
  const sessionCookie = mergeCookieHeaders(cookie, jar.header(ORIGIN + '/data/apps/forms/fore/user/save'))
  return { cookie: sessionCookie, jar: jar, finalUrl: finalHost + finalPath }
}

async function loadFormDefinition(cookie, app, item, deps, prefill) {
  const meta = formMetaOf(item)
  if (!meta.required) return null
  if (meta.mode === 'unsupported') throw ReserveError('unsupported', meta.reason)
  if (meta.mode === 'old') {
    const normalized = normalizeFormComponents(meta.config, 'old', prefill)
    if (normalized.unsupported || !normalized.fields.length) {
      throw ReserveError('unsupported', normalized.unsupported || '该房间的预约表单没有可填写字段')
    }
    return { mode: 'old', title: '预约表单', fields: normalized.fields }
  }
  const formSession = await openFormSession(cookie, app, item, deps)
  // 官方表单页加载时实际调用的是 GET /data/web/apps/forms/fore/user/verify/info，
  // 它除了返回表单配置，还会建立保存表单所需的用户校验会话。
  const infoUrl = ORIGIN + '/data/web/apps/forms/fore/user/verify/info'
  const infoHeaders = baseHeaders(mergeCookieHeaders(cookie, formSession.jar.header(infoUrl)), false, app)
  infoHeaders.Referer = formRefererOf(meta, app)
  const infoRes = await send(deps, {
    method: 'GET',
    url: infoUrl,
    params: {
      formId: meta.formId,
      formAppId: meta.formAppId || '',
      enc: meta.enc,
      fidEnc: app.fidEnc,
    },
    headers: infoHeaders,
  })
  if (infoRes.headers && infoRes.headers['set-cookie']) formSession.jar.update(infoRes.headers['set-cookie'], infoUrl)
  const info = parseJsonBody(infoRes.data)
  if (!info || info.success !== true) {
    const msg = info && typeof info.msg === 'string' ? info.msg : ''
    if (/登录/.test(msg)) throw ReserveError('auth', AUTH_MESSAGE)
    throw ReserveError('unsupported', '该房间的预约表单暂时无法读取，请稍后重试')
  }
  const forms = info.data && info.data.forms
  const checkCode = info.data && info.data.eo != null ? String(info.data.eo) : ''
  if (!forms || typeof forms !== 'object' || !Array.isArray(forms.formConfig)) {
    throw ReserveError('unsupported', '该房间的预约表单配置异常，请稍后重试')
  }
  const normalized = normalizeFormComponents(forms.formConfig, 'new', prefill)
  if (normalized.unsupported || !normalized.fields.length) {
    throw ReserveError('unsupported', normalized.unsupported || '该房间的预约表单没有可填写字段')
  }
  return {
    mode: 'new',
    formId: forms.id != null ? String(forms.id) : meta.formId,
    formAppId: meta.formAppId,
    enc: meta.enc,
    title: cleanText(forms.name, 40) || '预约表单',
    submitVersion: forms.updatetime == null ? '' : forms.updatetime,
    version: forms.version == null ? '' : forms.version,
    checkCode: checkCode,
    fields: normalized.fields,
    cookie: mergeCookieHeaders(cookie, formSession.jar.header(ORIGIN + '/data/apps/forms/fore/user/save')),
  }
}

function publicFormOf(def) {
  if (!def) return null
  return {
    title: def.title,
    fields: def.fields.map(function (f) {
      return {
        key: f.key,
        label: f.label,
        control: f.control,
        required: !!f.required,
        maxLength: f.maxLength || 0,
        options: f.options || [],
        defaultValue: f.defaultValue || '',
      }
    }),
  }
}

function collectFormValues(def, raw) {
  if (!def) return {}
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const values = {}
  def.fields.forEach(function (f) {
    let value = source[f.key]
    if (value == null) value = ''
    if (typeof value !== 'string') value = String(value)
    value = value.trim()
    if (f.control === 'select') {
      const allowed = f.options.some(function (o) { return o.value === value })
      if (value && !allowed) throw ReserveError('input', '请选择正确的' + f.label)
      if (f.required && !value) throw ReserveError('input', '请选择' + f.label)
    } else {
      if (f.required && !value) throw ReserveError('input', '请填写' + f.label)
      if (value.length > 200) throw ReserveError('input', f.label + '最多 200 个字')
      if (f.maxLength && value.length > f.maxLength) throw ReserveError('input', f.label + '最多 ' + f.maxLength + ' 个字')
      if (/[\u0000-\u001f\u007f]/.test(value)) throw ReserveError('input', f.label + '包含无法识别的字符')
    }
    values[f.key] = value
  })
  return values
}

function buildOldFormData(def, values) {
  const rows = def.fields.map(function (f) {
    const choice = f.compt === 'selectbox' || f.compt === 'radiobutton' || f.compt === 'checklist' || f.compt === 'selectmultibox'
    return {
      id: f.id,
      compt: choice ? 'selectbox' : f.compt,
      label: f.label,
      value: values[f.key] || '',
    }
  })
  return JSON.stringify(rows)
}

function encodeFormIdValueData(text) {
  // 官方前端：pako.deflate -> 每字节 XOR 102 -> base64
  const bytes = zlib.deflateSync(Buffer.from(text, 'utf8'))
  for (let i = 0; i < bytes.length; i++) bytes[i] = bytes[i] ^ 102
  return bytes.toString('base64')
}

/**
 * 官方表单页会在加载时请求 /data/common/cookie/userinfo，用 AES-128-ECB 解出
 * oaCookieUserInfo.oaUidEnc。保存表单需要把 oaUidEnc 一并提交，否则服务端会返回
 * “当前用户信息发生变化，请刷新页面后重试”。
 */
async function fetchOaUserInfo(cookie, app, deps) {
  const res = await send(deps, {
    method: 'GET',
    url: ORIGIN + '/data/common/cookie/userinfo',
    headers: baseHeaders(cookie, false, app),
  })
  const json = parseJsonBody(res.data)
  if (!json || json.success !== true || typeof json.data !== 'string') {
    throw ReserveError('upstream', '学习通用户信息读取失败，请稍后重试')
  }
  let out
  try {
    const key = Buffer.from('anZHRFg2ekNaVmliZmExTA==', 'base64')
    const decipher = crypto.createDecipheriv('aes-128-ecb', key, null)
    decipher.setAutoPadding(true)
    const plain = Buffer.concat([
      decipher.update(Buffer.from(json.data, 'base64')),
      decipher.final(),
    ]).toString('utf8')
    out = JSON.parse(plain)
  } catch (_) {
    throw ReserveError('upstream', '学习通用户信息解析失败，请稍后重试')
  }
  const oa = out && out.oaCookieUserInfo && typeof out.oaCookieUserInfo === 'object' ? out.oaCookieUserInfo : {}
  return oa
}

function buildNewFormValueData(def, values) {
  const map = {}
  def.fields.forEach(function (f) {
    map[String(f.id)] = {
      compt: f.compt,
      inDetailGroupIndex: -1,
      id: f.id,
      fromDetail: false,
      hasAuthority: true,
      groupValues: [{ values: [[{ val: values[f.key] || '' }]], hasAuthority: true, isShow: true }],
      isShow: true,
    }
  })
  return encodeFormIdValueData(JSON.stringify(map))
}

async function saveNewForm(cookie, app, def, values, deps) {
  const formCookie = def.cookie || cookie
  // 表单登录跳转可能刷新 oa_uid；lookuid 必须与本次表单会话及 oaUidEnc 使用同一用户。
  const uid = cookieValue(formCookie, 'oa_uid') || extractMyUid(formCookie)
    || cookieValue(cookie, 'oa_uid') || extractMyUid(cookie) || ''
  let oaUser = {}
  try {
    oaUser = await fetchOaUserInfo(formCookie, app, deps)
  } catch (e) {
    if (e && e.kind === 'auth') throw e
    throw ReserveError('upstream', '学习通表单会话读取失败，请稍后重试')
  }
  const fields = {
    formId: def.formId,
    formAppId: def.formAppId || '',
    enc: def.enc,
    uuid: crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex'),
    formData: '',
    formIdValueData: buildNewFormValueData(def, values),
    version: def.version == null ? '' : def.version,
    uniqueCondition: '[]',
    t: 1,
    submitVersion: def.submitVersion == null ? '' : def.submitVersion,
    checkCode: def.checkCode || '',
    gatherId: '',
    anonymous: '',
    gverify: '',
    stateFid: '',
    oaUidEnc: oaUser && oaUser.oaUidEnc ? String(oaUser.oaUidEnc) : '',
    pFormId: 0,
    pFormType: 0,
    relateAdd: 0,
  }
  const json = await apiPost(deps, formCookie, '/forms/fore/user/save?lookuid=' + encodeURIComponent(uid), fields, app, {
    Referer: formRefererOf(def, app),
  })
  if (!json || json.success !== true) {
    const rawMsg = json && typeof json.msg === 'string' ? json.msg : ''
    const msg = cleanText(rawMsg.replace(/<[^>]*>/g, ' ').replace(/https?:\/\/\S+/g, ' '), 100)
    if (/登录/.test(msg)) throw ReserveError('auth', AUTH_MESSAGE)
    throw ReserveError('input', msg || '预约表单未通过校验，请检查填写内容')
  }
  const data = json.data && typeof json.data === 'object' ? json.data : {}
  const post = data.postDataMap && typeof data.postDataMap === 'object' ? data.postDataMap : null
  let formUserId = post && post.formUserId != null ? post.formUserId : data.formUserId
  let formsData = post && Object.prototype.hasOwnProperty.call(post, 'formData') ? post.formData : data.formData
  if (formsData && typeof formsData === 'object') formsData = JSON.stringify(formsData)
  if (!formUserId || formsData == null || formsData === '') {
    throw ReserveError('upstream', '表单已保存，但学习通未返回预约凭据，请到学习通官方页面核对并完成预约')
  }
  return { formsData: String(formsData), formUserId: formUserId }
}

function signInInfoOf(project) {
  return {
    model: Number(project.signInModel) || 0,
    preMinutes: Number(project.preSignDuration) || 0,
    afterMinutes: Number(project.signDuration) || 0,
    qrcodeOpen: Number(project.qrcodeOpen) || 0,
  }
}

function officialBookingUrl(app, itemId) {
  return ORIGIN + '/front/web/apps/reservepc/item?itemId=' + itemId + '&reserveId=' + app.reserveId
    + '&fidEnc=' + app.fidEnc + '&sortIdStr=&mappId=&wfwEngineEnc='
}

function unavailableReasonOf(item, project) {
  if (Number(item.isAprv) === 1) return '该房间需要审批，请在学习通完成预约'
  if (Number(project.multiReserve) === 2 || Number(item.multiReserve) === 2) return '该房间需要多人组队预约，请在学习通完成预约'
  const single = (Number(project.timeModel) === 0 && Number(item.isSpecial) === 0) ||
    (Number(project.timeModel) === 0 && Number(item.isSpecial) === 1 && Number(item.timeModel) === 0) ||
    (Number(project.timeModel) === 1 && Number(item.isSpecial) === 1 && Number(item.timeModel) === 0)
  if (single || Number(project.timeModel) !== 1) return '该房间的预约模式暂不支持在小程序内提交，请在学习通完成预约'
  return ''
}

async function booking(cookie, ev, deps, submit) {
  const itemId = Number(ev && ev.itemId)
  const date = ev && ev.date
  const start = ev && ev.start
  const end = ev && ev.end
  if (!ev || !APP_KEYS.includes(ev.app) || !Number.isSafeInteger(itemId) || itemId <= 0 ||
      typeof date !== 'string' || !isValidDateString(date) ||
      typeof start !== 'string' || typeof end !== 'string' ||
      parseHHMM(start) < 0 || parseHHMM(end) <= parseHHMM(start)) throw ReserveError('input', '房间或时段无效')
  const remark = typeof ev.remark === 'string' ? ev.remark.trim() : ''
  if (submit && ev.confirmed !== true) throw ReserveError('input', '请先确认预约信息')
  if (remark.length > 300) throw ReserveError('input', '备注最多 300 字')
  const app = resolveApp(ev.app)
  const { detail, slots } = await buildBoard(cookie, { app: app.key, itemId: itemId, startDate: date, endDate: date }, deps, true)
  const project = detail.reserveData
  const item = detail.reserveItemData
  if (detail.loginStatus !== true || !project || !item || String(project.id) !== app.reserveId || String(item.reserveId) !== app.reserveId || Number(item.id) !== itemId) {
    throw ReserveError('input', '房间归属或登录状态异常，请刷新后重试')
  }
  const selected = slots.filter(function (s) { return s.start < end && s.end > start })
  const duration = parseHHMM(end) - parseHHMM(start)
  const limitOn = Number(project.durationLimitOpen) === 1
  const limitMinutes = limitOn ? Number(project.durationLimitMin) : 0
  if (limitOn && isFinite(limitMinutes) && limitMinutes > 0 && duration > limitMinutes) {
    throw ReserveError('input', '超过单次预约时长限制')
  }
  if (!selected.length || selected[0].start !== start || selected[selected.length - 1].end !== end ||
      selected.some(function (s, i) {
        return s.status !== 'available' || (i && selected[i - 1].end !== s.start) ||
          !Number.isSafeInteger(Number(s.intervalId)) || Number(s.intervalId) <= 0
      })) throw ReserveError('input', '时段已变化，请刷新后重新选择')

  const unavailable = unavailableReasonOf(item, project)
  if (unavailable) {
    if (submit) throw ReserveError('input', unavailable)
    return {
      requiresOfficial: true,
      officialUrl: officialBookingUrl(app, itemId),
      reason: unavailable,
      remarkRequired: false,
      form: null,
      signIn: signInInfoOf(project),
    }
  }

  let formDef = null
  try {
    formDef = await loadFormDefinition(cookie, app, item, deps, {
      name: cleanText(detail.uname, 40),
      sno: cleanText(detail.sno, 40),
    })
  } catch (err) {
    if (err && err.kind === 'unsupported' && !submit) {
      return {
        requiresOfficial: true,
        officialUrl: officialBookingUrl(app, itemId),
        reason: err.message || '该房间的预约表单暂不支持在小程序内填写',
        remarkRequired: false,
        form: null,
        signIn: signInInfoOf(project),
      }
    }
    throw err
  }
  const remarkRequired = Number(item.isMark) === 2 && Number(project.confirmDialog) !== 0
  const info = {
    requiresOfficial: false,
    officialUrl: officialBookingUrl(app, itemId),
    reason: '',
    remarkRequired: remarkRequired,
    form: publicFormOf(formDef),
    signIn: signInInfoOf(project),
  }
  if (!submit) return info
  if (remarkRequired && !remark) throw ReserveError('input', '请填写预约备注')
  const formValues = collectFormValues(formDef, ev.formValues)
  const user = {
    itemId: itemId,
    starttime: date + ' ' + start,
    endtime: date + ' ' + end,
    today: date,
    remark: '',
    intervalIds: JSON.stringify(selected.map(function (s) { return Number(s.intervalId) })),
  }
  const common = { reserveId: app.reserveId, fidEnc: app.fidEnc, itemId: itemId, reserveNum: 1 }
  const check = await apiPost(deps, cookie, '/reserve/verify/data', {
    ...common,
    administrator: false,
    timeModel: project.timeModel,
    reserveUsers: JSON.stringify([user]),
  }, app)
  if (!check || check.success !== true) throw ReserveError('input', bookingFailure(check || {}))
  if (!check.data || !(Number(check.data.reserveNum) >= 1) || (check.data.errData && check.data.errData.length)) {
    throw ReserveError('input', '无法确认剩余名额，请刷新后重选')
  }

  let formPayload = { formsData: null, formUserId: null }
  if (formDef && formDef.mode === 'old') {
    formPayload.formsData = buildOldFormData(formDef, formValues)
  } else if (formDef && formDef.mode === 'new') {
    formPayload = await saveNewForm(cookie, app, formDef, formValues, deps)
  }

  // 写请求不重试。超时、跳转或异常响应都可能发生在官方已受理之后。
  let result
  try {
    result = await apiPost(deps, cookie, '/reserve/multiple/submit', {
      ...common,
      teamId: '',
      formsData: formPayload.formsData,
      formUserId: formPayload.formUserId,
      aprvId: null,
      aprvStatusTypeId: null,
      cycleType: 0,
      startDate: '',
      endDate: '',
      ua: 'pc',
      wfwEngineEnc: '',
      reserveUsers: JSON.stringify([{
        ...user,
        remark: remark,
        formUserId: formPayload.formUserId,
        aprvId: null,
        aprvStatusTypeId: null,
      }]),
    }, app)
  } catch (_) { throw ReserveError('uncertain', '') }
  if (result && result.success === false) throw ReserveError('input', bookingFailure(result))
  if (!result || result.success !== true) throw ReserveError('uncertain', '')
  const resultData = result.data && typeof result.data === 'object' ? result.data : {}
  const reserveUserId = resultData.id != null ? cleanText(String(resultData.id), 40) : ''
  const payUrl = typeof resultData.payUrl === 'string' ? resultData.payUrl.slice(0, 300) : ''
  return {
    submitted: true,
    reserveUserId: reserveUserId,
    payUrl: payUrl,
    signIn: signInInfoOf(project),
  }
}

async function fetchMyRecords(cookie, app, deps) {
  const context = await getContext(cookie, app, deps)
  const json = await apiPost(deps, cookie, '/reserve/user/list/myself', {
    reserveId: app.reserveId,
    reserveIdEnc: context.reserveIdEnc,
    fidEnc: app.fidEnc,
  }, app)
  if (!json || json.success !== true) {
    const msg = json && typeof json.msg === 'string' ? json.msg : ''
    if (/登录/.test(msg)) throw ReserveError('auth', AUTH_MESSAGE)
    throw ReserveError('upstream', UPSTREAM_MESSAGE)
  }
  const data = json.data && typeof json.data === 'object' ? json.data : {}
  return {
    current: Array.isArray(data.current) ? data.current : [],
    history: Array.isArray(data.history) ? data.history : [],
    context: context,
  }
}

function normalizeCurrentEvent(row, app) {
  if (!row || typeof row !== 'object') return null
  const startMs = Number(row.starttime)
  const endMs = Number(row.endtime)
  if (!isFinite(startMs) || startMs <= 0) return null
  const statusNum = Number(row.status)
  const date = isValidDateString(row.today) ? row.today : cnDate(startMs)
  if (!date) return null
  return {
    id: row.id == null ? '' : cleanText(String(row.id), 40),
    app: app.key,
    groupLabel: app.label,
    itemId: Number(row.itemId) || 0,
    name: cleanText(row.name, 60) || '研习室',
    date: date,
    startTime: cnTime(startMs),
    endTime: isFinite(endMs) && endMs > 0 ? cnTime(endMs) : '',
    status: isFinite(statusNum) ? statusNum : 0,
    signInModel: Number(row.signInModel) || 0,
    startAt: startMs,
    endAt: isFinite(endMs) && endMs > 0 ? endMs : 0,
  }
}

async function reserveCancel(cookie, ev, deps) {
  const app = resolveApp(ev && ev.app)
  const reserveUserId = cleanText(ev && ev.reserveUserId, 40)
  if (!/^\d+$/.test(reserveUserId)) throw ReserveError('input', '预约记录无效')
  const records = await fetchMyRecords(cookie, app, deps)
  let target = null
  records.current.forEach(function (row) {
    if (!target && row && String(row.id) === reserveUserId) target = row
  })
  if (!target) {
    let history = null
    records.history.forEach(function (row) {
      if (!history && row && String(row.id) === reserveUserId) history = row
    })
    if (history && (history.isCancel === 1 || Number(history.isCancel) === 1 || Number(history.status) === 7)) {
      throw ReserveError('input', '该预约已取消，无需重复操作')
    }
    throw ReserveError('input', '当前没有可取消的预约，请刷新「我的预约」后重试')
  }
  const statusNum = Number(target.status)
  if (isFinite(statusNum) && statusNum !== 0) throw ReserveError('input', '该预约当前状态不支持取消')
  let result
  try {
    result = await apiPost(deps, cookie, '/reserve/item/user/cancel', {
      id: reserveUserId,
      allCancel: 0,
    }, app)
  } catch (_) {
    throw ReserveError('uncertain', '取消结果未确认，请刷新「我的预约」确认是否已取消')
  }
  if (result && result.success === false) {
    const rawMsg = typeof result.msg === 'string' ? result.msg : ''
    const msg = cleanText(rawMsg.replace(/<[^>]*>/g, ' ').replace(/https?:\/\/\S+/g, ' '), 100)
    if (/登录/.test(msg)) throw ReserveError('auth', AUTH_MESSAGE)
    throw ReserveError('input', msg || '取消失败，请到学习通查看预约规则或稍后重试')
  }
  if (!result || result.success !== true) {
    throw ReserveError('uncertain', '取消结果未确认，请刷新「我的预约」确认是否已取消')
  }
  let verified = false
  try {
    const after = await fetchMyRecords(cookie, app, deps)
    verified = !after.current.some(function (row) {
      return row && String(row.id) === reserveUserId
    })
  } catch (_) {}
  return { cancelled: true, reserveUserId: reserveUserId, verified: verified }
}

async function buildCurrent(cookie, ev, deps) {
  const apps = resolveHistoryApps(ev && ev.app)
  const fetchedAt = parsedNow(deps)
  const results = await Promise.all(apps.map(function (app) {
    return fetchMyRecords(cookie, app, deps)
  }))
  const rows = []
  results.forEach(function (records, index) {
    const app = apps[index]
    records.current.forEach(function (row) {
      const event = normalizeCurrentEvent(row, app)
      if (!event) return
      if (event.status !== 0 && event.status !== 1) return
      rows.push(event)
    })
  })
  rows.sort(function (a, b) {
    if (a.startAt !== b.startAt) return a.startAt - b.startAt
    return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0)
  })
  return {
    rows: rows,
    fetchedAt: fetchedAt,
    updatedAt: new Date(fetchedAt).toISOString(),
  }
}

async function reserveQr(cookie, ev, deps) {
  const app = resolveApp(ev && ev.app)
  const reserveUserId = cleanText(ev && ev.reserveUserId, 40)
  if (!/^\d+$/.test(reserveUserId)) throw ReserveError('input', '预约记录无效')
  const records = await fetchMyRecords(cookie, app, deps)
  let found = null
  records.current.concat(records.history).forEach(function (row) {
    if (!found && row && String(row.id) === reserveUserId) found = row
  })
  if (!found) throw ReserveError('input', '未找到该预约记录，请刷新后重试')
  const json = await apiPost(deps, cookie, '/reserve/getqrcode', {
    reserveId: reserveUserId,
    type: 0,
    fidEnc: app.fidEnc,
  }, app)
  if (!json || json.success !== true) {
    const msg = json && typeof json.msg === 'string' ? cleanText(json.msg, 80) : ''
    if (/登录/.test(msg)) throw ReserveError('auth', AUTH_MESSAGE)
    throw ReserveError('input', msg || '暂时无法获取预约码，请稍后重试')
  }
  const url = json.data && typeof json.data.url === 'string' ? json.data.url : ''
  if (!/^data:image\/(png|jpeg|jpg);base64,/i.test(url) || url.length > 400000) throw ReserveError('upstream', '预约码返回格式异常，请稍后重试')
  const startMs = Number(found.starttime)
  const endMs = Number(found.endtime)
  const project = await apiPost(deps, cookie, '/reserve/info', {
    reserveId: app.reserveId,
    reserveIdEnc: records.context && records.context.reserveIdEnc ? records.context.reserveIdEnc : '',
    fidEnc: app.fidEnc,
  }, app).catch(function () { return null })
  const projectData = project && project.success && project.data && project.data.reserveData ? project.data.reserveData : {}
  return {
    imageUrl: url,
    reserveUserId: reserveUserId,
    itemId: Number(found.itemId) || 0,
    name: cleanText(found.name, 40),
    date: isFinite(startMs) && startMs > 0 ? cnDate(startMs) : (isValidDateString(found.today) ? found.today : ''),
    startTime: isFinite(startMs) && startMs > 0 ? cnTime(startMs) : '',
    endTime: isFinite(endMs) && endMs > 0 ? cnTime(endMs) : '',
    status: Number(found.status) || 0,
    signInModel: Number(found.signInModel != null ? found.signInModel : projectData.signInModel) || 0,
    qrcodeOpen: Number(projectData.qrcodeOpen) || 0,
    preMinutes: Number(projectData.preSignDuration) || 0,
    afterMinutes: Number(projectData.signDuration) || 0,
  }
}

async function buildHistory(cookie, ev, deps) {
  const pageNum = parseInt(ev && ev.cpage, 10)
  const cpage = isFinite(pageNum) && pageNum > 0 && pageNum <= 999 ? pageNum : 1
  const apps = resolveHistoryApps(ev && ev.app)
  const results = await Promise.all(apps.map(function (app) {
    return apiPost(deps, cookie, '/reservepc/user/histroy', {
      cpage: cpage,
      reserveId: app.reserveId,
      sw: '',
      startDate: '',
      endDate: '',
      itemIds: '',
      statuses: '',
      fidEnc: app.fidEnc,
    }, app)
  }))
  const fetchedAt = parsedNow(deps)
  const pages = results.map(function (json, index) {
    const data = ensureSuccess(json)
    if (!Array.isArray(data.rows)) throw ReserveError('upstream', UPSTREAM_MESSAGE)
    return normalizeHistoryPage(data, cpage, fetchedAt, apps[index])
  })
  const rows = []
  pages.forEach(function (page) { page.rows.forEach(function (row) { rows.push(row) }) })
  rows.sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1
    if (a.startTime !== b.startTime) return a.startTime < b.startTime ? 1 : -1
    if (a.group !== b.group) return a.group < b.group ? -1 : 1
    return 0
  })
  let totalRow = 0
  let totalPage = 0
  pages.forEach(function (page) {
    totalRow += page.totalRow
    if (page.totalPage > totalPage) totalPage = page.totalPage
  })
  return {
    cpage: cpage,
    totalRow: totalRow,
    totalPage: totalPage,
    rows: rows,
    fetchedAt: fetchedAt,
    updatedAt: new Date(fetchedAt).toISOString(),
  }
}

function errorPayload(err) {
  const kind = err && err.kind
  if (kind === 'uncertain') return { code: 1003, msg: (err && err.message) || '预约结果未确认，请先查看我的预约，避免重复提交' }
  if (kind === 'auth_missing') return { code: 1002, msg: MISSING_COOKIE_MESSAGE }
  if (kind === 'auth') return { code: 1002, msg: AUTH_MESSAGE }
  if (kind === 'input') return { code: -1, msg: cleanText(err.message, 120) || '参数无效' }
  if (kind === 'unsupported') return { code: -1, msg: cleanText(err.message, 120) || '当前预约暂不支持在小程序内完成' }
  if (kind === 'empty') return { code: -1, msg: '当前没有可预约日期，请稍后再试' }
  if (kind === 'context') return { code: -1, msg: CONTEXT_MESSAGE }
  if (kind === 'upstream') return { code: -1, msg: err.message && err.message !== UPSTREAM_MESSAGE ? cleanText(err.message, 120) : UPSTREAM_MESSAGE }
  return { code: -1, msg: UPSTREAM_MESSAGE }
}

async function handle(action, ev, deps) {
  const d = deps || {}
  const cookie = normalizeCookie(ev && ev.cookie)
  if (!cookie) return errorPayload(ReserveError('auth_missing', MISSING_COOKIE_MESSAGE))
  try {
    if (action === 'reservePrepare' || action === 'reserveSubmit') {
      return { code: 0, msg: 'ok', data: await booking(cookie, ev, d, action === 'reserveSubmit') }
    }
    if (action === 'reserveQr') {
      return { code: 0, msg: 'ok', data: await reserveQr(cookie, ev, d) }
    }
    if (action === 'reserveCancel') {
      return { code: 0, msg: 'ok', data: await reserveCancel(cookie, ev, d) }
    }
    if (action === 'reserveCurrent') {
      return { code: 0, msg: 'ok', data: await buildCurrent(cookie, ev, d) }
    }
    if (action === 'reserveOverview') {
      return { code: 0, msg: 'ok', data: await buildOverview(cookie, ev, d) }
    }
    if (action === 'reserveBoard') {
      return { code: 0, msg: 'ok', data: await buildBoard(cookie, ev, d) }
    }
    if (action === 'reserveHistory') {
      return { code: 0, msg: 'ok', data: await buildHistory(cookie, ev, d) }
    }
    return { code: -1, msg: '不支持的操作' }
  } catch (err) {
    // 只记录安全分类，绝不记录 Cookie、原始响应或上游地址。
    console.warn('[reserve] 查询失败:', (err && (err.kind || err.name)) || 'unknown')
    return errorPayload(err)
  }
}

module.exports = {
  handle: handle,
  _internal: {
    RESERVE_ID: RESERVE_ID,
    FID_ENC: FID_ENC,
    RESERVE_APPS: RESERVE_APPS,
    APP_KEYS: APP_KEYS,
    resolveApp: resolveApp,
    resolveHistoryApps: resolveHistoryApps,
    landingUrlOf: landingUrlOf,
    normalizeCookie: normalizeCookie,
    cookieValue: cookieValue,
    extractReserveIdEnc: extractReserveIdEnc,
    cnParts: cnParts,
    cnDate: cnDate,
    cnTime: cnTime,
    parseHHMM: parseHHMM,
    cnDateTimeMs: cnDateTimeMs,
    addDays: addDays,
    daysBetween: daysBetween,
    weekdayOf: weekdayOf,
    computeDatePlan: computeDatePlan,
    pickRules: pickRules,
    normalizeRooms: normalizeRooms,
    parsePauseList: parsePauseList,
    matchPause: matchPause,
    findHoliday: findHoliday,
    buildOccupancy: buildOccupancy,
    buildBoardDates: buildBoardDates,
    normalizeHistoryPage: normalizeHistoryPage,
    extractMyUid: extractMyUid,
    encodeForm: encodeForm,
  },
}
