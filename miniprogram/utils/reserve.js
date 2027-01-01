// utils/reserve.js —— 研习室状态与本地课表匹配（纯函数、严格 ES5，无 wx 依赖）
var scheduleUtil = require('./schedule_util.js')

var STALE_MS = 2 * 60 * 1000
var CHINA_OFFSET_MS = 8 * 60 * 60 * 1000
var STATUS_META = {
  available: { label: '可预约', tone: 'ok' },
  full: { label: '已约满', tone: 'busy' },
  closed: { label: '不可预约', tone: 'off' },
  mine: { label: '我的预约', tone: 'mine' },
  unconfirmed: { label: '待确认', tone: 'pending' },
}

function clean(value, max) {
  if (value == null) return ''
  var text = String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/^\s+|\s+$/g, '')
  return text.length > max ? text.slice(0, max) : text
}

function statusMeta(status) {
  return Object.prototype.hasOwnProperty.call(STATUS_META, status) ? STATUS_META[status] : STATUS_META.unconfirmed
}

function normalizeStatus(value) {
  return Object.prototype.hasOwnProperty.call(STATUS_META, value) ? value : 'unconfirmed'
}

function slotRange(start, end) {
  var startMin = scheduleUtil.timeToMin(start)
  var endMin = scheduleUtil.timeToMin(end)
  if (startMin < 0 || endMin < 0 || endMin <= startMin) return null
  return { startMin: startMin, endMin: endMin }
}

/** 把今日时间轴节点整理为本地占用项：本人课程、考试、未完成临时安排 */
function buildBusyItems(nodes) {
  var list = []
  ;(nodes || []).forEach(function (node) {
    if (!node || typeof node !== 'object') return
    var kind = node.kind
    if (kind !== 'course' && kind !== 'exam' && kind !== 'temp') return
    if (kind === 'course' && node.owner !== 'me') return
    if (kind === 'temp' && node.done) return
    var startMin = Number(node.startMin)
    var endMin = Number(node.endMin)
    if (!isFinite(startMin) || startMin < 0 || startMin > 1439) return
    if (!isFinite(endMin) || endMin < startMin) endMin = startMin
    if (endMin > 1440) endMin = 1440
    var kindLabel = kind === 'course' ? '课程' : (kind === 'exam' ? '考试' : '临时')
    var title = clean(node.title, 40) || (kind === 'course' ? '课程' : (kind === 'exam' ? '考试' : '临时安排'))
    var timeText = typeof node.timeText === 'string' && node.timeText
      ? node.timeText
      : (scheduleUtil.minToTime(startMin) + (endMin > startMin ? '-' + scheduleUtil.minToTime(endMin) : ''))
    list.push({
      kind: kind,
      kindLabel: kindLabel,
      kindClass: kind,
      title: title,
      location: clean(node.location, 30),
      startMin: startMin,
      endMin: endMin,
      timeText: timeText,
      soft: endMin <= startMin,
    })
  })
  list.sort(function (a, b) {
    if (a.startMin !== b.startMin) return a.startMin - b.startMin
    return a.endMin - b.endMin
  })
  return list
}

/**
 * 判断本地安排是否与时段重叠；没有结束时间的临时安排按时间点处理，
 * 落在 [startMin, endMin) 内即提示冲突，避免把未知时长误当成整段占用。
 */
function findConflicts(startMin, endMin, busy) {
  var out = []
  if (!isFinite(startMin) || !isFinite(endMin) || endMin <= startMin) return out
  ;(busy || []).forEach(function (item) {
    if (!item || typeof item !== 'object') return
    var s = Number(item.startMin)
    var e = Number(item.endMin)
    if (!isFinite(s) || !isFinite(e)) return
    if (e > s) {
      if (s < endMin && e > startMin) out.push(item)
    } else if (s >= startMin && s < endMin) {
      out.push(item)
    }
  })
  return out
}

function conflictText(conflicts) {
  var seen = {}
  var titles = []
  ;(conflicts || []).forEach(function (item) {
    var title = clean(item && item.title, 20)
    if (!title || seen[title]) return
    seen[title] = true
    titles.push(title)
  })
  var text = titles.slice(0, 3).join('、')
  if (titles.length > 3) text += ' 等' + titles.length + '项'
  return text
}

/**
 * 生成展示用时段列表。
 * opts.stale=true 时，所有官方状态降级为“待确认”，且不产生推荐。
 */
function decorateSlots(slots, busy, opts) {
  var options = opts || {}
  var stale = !!options.stale
  var out = []
  ;(slots || []).forEach(function (raw) {
    if (!raw || typeof raw !== 'object') return
    var range = slotRange(raw.start, raw.end)
    if (!range) return
    var status = normalizeStatus(raw.status)
    var reason = clean(raw.reason, 80)
    var mine = !!raw.mine
    var conflicts = findConflicts(range.startMin, range.endMin, busy || [])
    if (stale) {
      status = 'unconfirmed'
      reason = '数据已过期，请刷新'
    }
    var meta = statusMeta(status)
    var recommended = status === 'available' && !mine && conflicts.length === 0
    var reasonText = ''
    if (stale) reasonText = reason
    else if (status === 'closed') reasonText = reason || '当前不可预约'
    else if (status === 'unconfirmed') reasonText = reason || '状态待确认'
    out.push({
      start: raw.start,
      end: raw.end,
      startMin: range.startMin,
      endMin: range.endMin,
      timeText: raw.start + '-' + raw.end,
      status: status,
      statusLabel: meta.label,
      tone: meta.tone,
      reason: reason,
      reasonText: reasonText,
      mine: mine,
      conflicts: conflicts,
      conflictText: conflicts.length ? conflictText(conflicts) : '',
      recommended: recommended,
    })
  })
  out.sort(function (a, b) {
    if (a.startMin !== b.startMin) return a.startMin - b.startMin
    return a.endMin - b.endMin
  })
  return out
}

function recommendationsOf(rows) {
  var out = []
  ;(rows || []).forEach(function (row) {
    if (!row || !row.recommended) return
    out.push({ start: row.start, end: row.end, timeText: row.timeText })
  })
  return out
}

function isStale(receivedAt, nowMs) {
  var received = Number(receivedAt)
  var now = typeof nowMs === 'number' && isFinite(nowMs) ? nowMs : Date.now()
  if (!isFinite(received) || received <= 0) return true
  return now - received > STALE_MS
}

function buildDateTabs(dates, selectedDate, todayStr) {
  var out = []
  ;(dates || []).forEach(function (item) {
    if (!item || typeof item !== 'object' || typeof item.date !== 'string' || !item.date) return
    var weekday = Number(item.weekday) || scheduleUtil.getIsoWeekday(item.date)
    out.push({
      date: item.date,
      monthDay: item.date.slice(5),
      weekdayLabel: scheduleUtil.getWeekdayLabel(weekday),
      isToday: item.date === todayStr,
      selected: item.date === selectedDate,
    })
  })
  return out
}

function decorateRooms(rooms, selectedRoomId) {
  var out = []
  ;(rooms || []).forEach(function (room) {
    if (!room || typeof room !== 'object') return
    var id = Number(room.id)
    if (!isFinite(id) || id <= 0) return
    out.push({
      id: id,
      name: clean(room.name, 40),
      openText: clean(room.openText, 20),
      selected: id === Number(selectedRoomId),
    })
  })
  return out
}

function toMs(value) {
  if (typeof value === 'number' && isFinite(value)) return value
  if (typeof value === 'string' && value) {
    var parsed = Date.parse(value)
    return isFinite(parsed) ? parsed : NaN
  }
  return NaN
}

function pad2(n) {
  return n < 10 ? '0' + n : String(n)
}

/** 北京时间 HH:mm（用于显示官方 serverNow / 拉取时间） */
function formatChinaClock(value) {
  var ms = toMs(value)
  if (!isFinite(ms)) return ''
  var d = new Date(ms + CHINA_OFFSET_MS)
  return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes())
}

function formatChinaDateTime(value) {
  var ms = toMs(value)
  if (!isFinite(ms)) return ''
  var d = new Date(ms + CHINA_OFFSET_MS)
  return pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()) + ' ' + pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes())
}

module.exports = {
  STALE_MS: STALE_MS,
  STATUS_META: STATUS_META,
  statusMeta: statusMeta,
  normalizeStatus: normalizeStatus,
  slotRange: slotRange,
  buildBusyItems: buildBusyItems,
  findConflicts: findConflicts,
  conflictText: conflictText,
  decorateSlots: decorateSlots,
  recommendationsOf: recommendationsOf,
  isStale: isStale,
  buildDateTabs: buildDateTabs,
  decorateRooms: decorateRooms,
  formatChinaClock: formatChinaClock,
  formatChinaDateTime: formatChinaDateTime,
}
