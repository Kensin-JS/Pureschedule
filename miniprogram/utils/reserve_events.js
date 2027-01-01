// utils/reserve_events.js —— 图书馆研习室/研讨室预约事件的本地缓存（严格 ES5）
// 预约成功后立即写入；取消成功后立即移除；今日页与周课表从同一份缓存读取。
// 联网时后台用云函数 reserveCurrent 校准（外部取消或状态变化会被清理）。
var build = require('./build.js')

var STORE_KEY = 'kbLibraryReserveEventsV1'
var DEFAULT_MAX_AGE_MS = 3 * 60 * 1000
var MIN_WEEK_CARD_HEIGHT = 64
var RESERVE_COLOR = '#0F766E'
var _lastAttemptAt = 0
var _cache = null
var _accountVersion = -1

function hasWxStorage() {
  return typeof wx !== 'undefined' && wx && typeof wx.getStorageSync === 'function'
}

function trimText(value, maxLen) {
  var s = String(value == null ? '' : value).replace(/^\s+|\s+$/g, '')
  return s.length > maxLen ? s.slice(0, maxLen) : s
}

function normalizeDate(value) {
  var s = trimText(value, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : ''
}

function normalizeClock(value) {
  var s = trimText(value, 5)
  var m = /^(\d{1,2}):(\d{2})$/.exec(s)
  if (!m) return ''
  var h = parseInt(m[1], 10)
  var mi = parseInt(m[2], 10)
  if (!(h >= 0 && h < 24 && mi >= 0 && mi < 60)) return ''
  return (h < 10 ? '0' + h : '' + h) + ':' + (mi < 10 ? '0' + mi : '' + mi)
}

function normalizeEvent(raw) {
  if (!raw || typeof raw !== 'object') return null
  var date = normalizeDate(raw.date)
  var startTime = normalizeClock(raw.startTime)
  if (!date || !startTime) return null
  var endTime = normalizeClock(raw.endTime)
  var status = Number(raw.status)
  if (status !== 0 && status !== 1) status = 0
  var itemId = Number(raw.itemId)
  return {
    id: trimText(raw.id, 40),
    app: raw.app === 'seminar' ? 'seminar' : 'study',
    groupLabel: trimText(raw.groupLabel, 24) || (raw.app === 'seminar' ? '5–7楼研讨室' : '2–4楼研习室'),
    itemId: isFinite(itemId) && itemId > 0 ? Math.floor(itemId) : 0,
    name: trimText(raw.name, 60) || '研习室',
    date: date,
    startTime: startTime,
    endTime: endTime || '',
    status: status,
    signInModel: Number(raw.signInModel) || 0,
  }
}

function eventKey(event) {
  if (!event) return ''
  if (event.id) return event.app + '|' + event.id
  return event.app + '|' + event.date + '|' + event.startTime + '|' + event.name
}

function sortEvents(events) {
  return events.slice().sort(function (a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1
    if (a.startTime !== b.startTime) return a.startTime < b.startTime ? -1 : 1
    if (a.app !== b.app) return a.app < b.app ? -1 : 1
    return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0)
  })
}

function signature(events) {
  return sortEvents(events).map(function (e) {
    return [e.app, e.id, e.itemId, e.name, e.date, e.startTime, e.endTime, e.status, e.signInModel].join('~')
  }).join('|')
}

function emptyStore() {
  return { events: [], updatedAt: 0, lastSyncAt: 0, rev: 0 }
}

function cloneStore(store) {
  return {
    events: (store.events || []).slice(),
    updatedAt: Number(store.updatedAt) || 0,
    lastSyncAt: Number(store.lastSyncAt) || 0,
    rev: Number(store.rev) || 0,
  }
}

function readStore() {
  if (!hasWxStorage()) return emptyStore()
  checkAccountReset()
  if (_cache) return cloneStore(_cache)
  var raw = null
  try { raw = wx.getStorageSync(STORE_KEY) } catch (e) { raw = null }
  if (typeof raw === 'string' && raw) {
    try { raw = JSON.parse(raw) } catch (e) { raw = null }
  }
  if (!raw || typeof raw !== 'object') {
    _cache = emptyStore()
    return cloneStore(_cache)
  }
  var events = []
  var seen = {}
  if (Array.isArray(raw.events)) {
    raw.events.forEach(function (item) {
      var event = normalizeEvent(item)
      if (!event) return
      var key = eventKey(event)
      if (seen[key]) return
      seen[key] = true
      events.push(event)
    })
  }
  _cache = {
    events: sortEvents(events),
    updatedAt: Number(raw.updatedAt) || 0,
    lastSyncAt: Number(raw.lastSyncAt) || 0,
    rev: Number(raw.rev) || 0,
  }
  return cloneStore(_cache)
}

/** 清缓存或切换账号后丢弃旧账号的预约日程（sync 会同步清掉本机存储）。 */
function checkAccountReset() {
  var sync = require('./sync.js')
  var current = typeof sync.getAccountResetVersion === 'function' ? sync.getAccountResetVersion() : 0
  if (_accountVersion === -1) {
    _accountVersion = current
    return
  }
  if (current === _accountVersion) return
  _accountVersion = current
  _cache = emptyStore()
  try {
    if (typeof wx !== 'undefined' && wx.removeStorageSync) wx.removeStorageSync(STORE_KEY)
  } catch (e) {}
}

function writeStore(store) {
  var next = {
    events: sortEvents(store.events || []),
    updatedAt: Number(store.updatedAt) || 0,
    lastSyncAt: Number(store.lastSyncAt) || 0,
    rev: Number(store.rev) || 0,
  }
  if (!hasWxStorage() || typeof wx.setStorageSync !== 'function') {
    _cache = next
    return false
  }
  try {
    wx.setStorageSync(STORE_KEY, next)
    _cache = next
    return true
  } catch (e) {
    return false
  }
}

/** 当前缓存里的全部有效预约事件（按日期、开始时间排序）。 */
function loadEvents() {
  return readStore().events
}

/** 取某一天的预约事件，供今日时间轴使用。 */
function eventsForDate(dateStr) {
  var date = normalizeDate(dateStr)
  if (!date) return []
  return readStore().events.filter(function (event) { return event.date === date })
}

/** 缓存版本号；预约新增、修改或取消后都会变化，用于触发页面重绘。 */
function version() {
  var store = readStore()
  return String(store.rev) + ':' + String(store.updatedAt) + ':' + store.events.length
}

/** 写入/覆盖一条预约事件（按 app + id 去重；无 id 时按 app + 日期 + 开始时间 + 房间名去重）。 */
function upsert(rawEvent) {
  var event = normalizeEvent(rawEvent)
  if (!event) return { ok: false, changed: false, event: null }
  var store = readStore()
  var key = eventKey(event)
  var next = []
  var replaced = false
  store.events.forEach(function (item) {
    if (eventKey(item) === key) {
      next.push(event)
      replaced = true
    } else {
      next.push(item)
    }
  })
  if (!replaced) next.push(event)
  var changed = signature(next) !== signature(store.events)
  if (changed) {
    store.events = sortEvents(next)
    store.updatedAt = Date.now()
    store.rev = (store.rev || 0) + 1
    writeStore(store)
  }
  return { ok: true, changed: changed, event: event }
}

/** 取消/移除预约；传入 app 时只移除该分组下的同 id 记录。 */
function remove(id, app) {
  var rid = trimText(id, 40)
  if (!rid) return { ok: false, changed: false }
  var store = readStore()
  var next = store.events.filter(function (event) {
    return !(event.id === rid && (!app || event.app === app))
  })
  if (next.length === store.events.length) return { ok: true, changed: false }
  store.events = next
  store.updatedAt = Date.now()
  store.rev = (store.rev || 0) + 1
  writeStore(store)
  return { ok: true, changed: true }
}

/** 用云端当前有效预约列表整体替换缓存；保留外部取消/结束后的清理能力。 */
function replaceCurrent(rows) {
  var input = Array.isArray(rows) ? rows : []
  var events = []
  var seen = {}
  input.forEach(function (row) {
    var event = normalizeEvent(row)
    if (!event) return
    var key = eventKey(event)
    if (seen[key]) return
    seen[key] = true
    events.push(event)
  })
  events = sortEvents(events)
  var store = readStore()
  var changed = signature(events) !== signature(store.events)
  store.events = events
  store.lastSyncAt = Date.now()
  if (changed) {
    store.updatedAt = Date.now()
    store.rev = (store.rev || 0) + 1
  }
  writeStore(store)
  return { ok: true, changed: changed, events: events }
}

/** 清除缓存（测试或退出登录时使用）。 */
function clear() {
  _cache = emptyStore()
  if (!hasWxStorage() || typeof wx.removeStorageSync !== 'function') return false
  try {
    wx.removeStorageSync(STORE_KEY)
    return true
  } catch (e) {
    return false
  }
}

/**
 * 后台从云端校准当前预约。
 * - 无云能力或未登录学习通时静默跳过；
 * - 默认 3 分钟内不重复请求；force 可强制；
 * - 失败不抛错，保留本地旧缓存。
 */
function refreshFromCloud(options) {
  var opts = options || {}
  var force = !!opts.force
  var maxAgeMs = (typeof opts.maxAgeMs === 'number' && opts.maxAgeMs >= 0) ? opts.maxAgeMs : DEFAULT_MAX_AGE_MS
  if (typeof wx === 'undefined' || !wx || !wx.cloud || typeof wx.cloud.callFunction !== 'function') {
    return Promise.resolve({ ok: false, skipped: 'cloud', changed: false })
  }
  var sync = require('./sync.js')
  var library = require('./library.js')
  if (!library.getTicket() && !library.getCookie()) {
    return Promise.resolve({ ok: false, skipped: 'auth', changed: false })
  }
  var store = readStore()
  var now = Date.now()
  if (!force && store.lastSyncAt && (now - store.lastSyncAt) < maxAgeMs) {
    return Promise.resolve({ ok: true, skipped: 'fresh', changed: false })
  }
  if (!force && _lastAttemptAt && (now - _lastAttemptAt) < 15000) {
    return Promise.resolve({ ok: true, skipped: 'pending', changed: false })
  }
  _lastAttemptAt = now
  return Promise.resolve()
    .then(function () { return sync.queryReserveCurrent() })
    .then(function (res) {
      _lastAttemptAt = 0
      if (!res || !res.ok || res.uncertain) {
        return { ok: false, changed: false, msg: (res && res.msg) || '' }
      }
      var data = res.data && typeof res.data === 'object' ? res.data : {}
      var result = replaceCurrent(Array.isArray(data.rows) ? data.rows : [])
      return { ok: true, changed: result.changed, events: result.events }
    }, function () {
      _lastAttemptAt = 0
      return { ok: false, changed: false }
    })
}

function parseClock(value) {
  var m = /^(\d{1,2}):(\d{2})$/.exec(String(value == null ? '' : value).replace(/^\s+|\s+$/g, ''))
  if (!m) return -1
  var h = parseInt(m[1], 10)
  var mi = parseInt(m[2], 10)
  if (!(h >= 0 && h < 24 && mi >= 0 && mi < 60)) return -1
  return h * 60 + mi
}

function sectionBoundsOf(sectionTimes, maxSection, rowH) {
  var times = sectionTimes && typeof sectionTimes === 'object' ? sectionTimes : build.SECTION_TIMES
  var fallback = build.SECTION_TIMES
  var bounds = []
  var count = maxSection > 0 ? maxSection : 10
  for (var s = 1; s <= count; s++) {
    var pair = times[s] || fallback[s] || null
    var startMin = pair ? parseClock(pair[0]) : -1
    var endMin = pair ? parseClock(pair[1]) : -1
    if (startMin < 0 || endMin <= startMin) {
      startMin = 8 * 60 + (s - 1) * 45
      endMin = startMin + 45
    }
    bounds.push({
      startMin: startMin,
      endMin: endMin,
      top: (s - 1) * rowH,
      bottom: s * rowH,
    })
  }
  return bounds
}

function yForMinute(bounds, minute, isEnd) {
  if (!bounds.length) return 0
  var i
  for (i = 0; i < bounds.length; i++) {
    var b = bounds[i]
    if (isEnd) {
      if (minute < b.startMin) return b.top
      if (minute <= b.endMin) {
        return b.top + ((minute - b.startMin) / (b.endMin - b.startMin)) * (b.bottom - b.top)
      }
    } else {
      if (minute <= b.startMin) return b.top
      if (minute < b.endMin) {
        return b.top + ((minute - b.startMin) / (b.endMin - b.startMin)) * (b.bottom - b.top)
      }
    }
  }
  return bounds[bounds.length - 1].bottom
}

/**
 * 把预约事件转换成周课表的绝对定位卡片，返回长度 7 的列数组。
 * days 为周一~周日表头（含 dateStr）；没有 dateStr 的日期不会显示预约。
 */
function buildWeekCards(events, days, sectionTimes, rowH, maxSection) {
  var columns = [[], [], [], [], [], [], []]
  if (!Array.isArray(days) || !days.length || !Array.isArray(events) || !events.length) return columns
  var rowHeight = (typeof rowH === 'number' && rowH > 0) ? rowH : 100
  var maxSec = (typeof maxSection === 'number' && maxSection > 0) ? maxSection : 10
  var gridHeight = maxSec * rowHeight
  var bounds = sectionBoundsOf(sectionTimes, maxSec, rowHeight)
  var dayIndex = {}
  for (var d = 0; d < days.length && d < 7; d++) {
    if (days[d] && days[d].dateStr) dayIndex[days[d].dateStr] = d
  }
  events.forEach(function (raw) {
    var event = normalizeEvent(raw)
    if (!event) return
    var di = dayIndex[event.date]
    if (di === undefined) return
    var startMin = parseClock(event.startTime)
    if (startMin < 0) return
    var endMin = event.endTime ? parseClock(event.endTime) : -1
    if (endMin <= startMin) endMin = startMin + 60
    var top = yForMinute(bounds, startMin, false)
    var bottom = yForMinute(bounds, endMin, true)
    var height = bottom - top
    if (height < MIN_WEEK_CARD_HEIGHT) height = MIN_WEEK_CARD_HEIGHT
    if (top < 0) top = 0
    if (top + height > gridHeight) {
      height = gridHeight - top
      if (height < MIN_WEEK_CARD_HEIGHT) {
        height = Math.min(gridHeight, MIN_WEEK_CARD_HEIGHT)
        top = Math.max(0, gridHeight - height)
      }
    }
    columns[di].push({
      key: 'reserve|' + event.app + '|' + event.id + '|' + event.date + '|' + event.startTime,
      kind: 'reserve',
      owner: 'me',
      ownerLabel: '预约',
      half: '',
      name: event.name,
      title: event.name,
      groupLabel: event.groupLabel,
      location: event.groupLabel,
      app: event.app,
      itemId: event.itemId,
      id: event.id,
      date: event.date,
      startTime: event.startTime,
      endTime: event.endTime,
      timeText: event.endTime ? (event.startTime + '-' + event.endTime) : event.startTime,
      status: event.status,
      signInModel: event.signInModel,
      active: true,
      color: RESERVE_COLOR,
      top: Math.round(top),
      height: Math.round(height),
      dayIdx: di,
      timing: { cardTime: '' },
    })
  })
  columns.forEach(function (list) {
    list.sort(function (a, b) {
      if (a.top !== b.top) return a.top - b.top
      return a.startTime < b.startTime ? -1 : (a.startTime > b.startTime ? 1 : 0)
    })
  })
  return columns
}

module.exports = {
  STORE_KEY: STORE_KEY,
  DEFAULT_MAX_AGE_MS: DEFAULT_MAX_AGE_MS,
  MIN_WEEK_CARD_HEIGHT: MIN_WEEK_CARD_HEIGHT,
  RESERVE_COLOR: RESERVE_COLOR,
  normalizeEvent: normalizeEvent,
  eventKey: eventKey,
  loadEvents: loadEvents,
  eventsForDate: eventsForDate,
  version: version,
  upsert: upsert,
  remove: remove,
  replaceCurrent: replaceCurrent,
  clear: clear,
  refreshFromCloud: refreshFromCloud,
  parseClock: parseClock,
  buildWeekCards: buildWeekCards,
}
