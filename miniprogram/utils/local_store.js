// utils/local_store.js —— 个人临时日程、好友比对课表与升级引导隔离存储（严格 ES5）
var scheduleUtil = require('./schedule_util.js')

var TEMP_EVENTS_KEY = 'dailyTempEvents'
var PARTNER_KEY = 'partnerSchedule'
var V110_GUIDE_KEY = 'v110GuideShown'
var COMPARE_AUTO_KEY = 'compareAutoEnable'

var _compareAutoEnable = false

function hasWxStorage() {
  return typeof wx !== 'undefined'
    && typeof wx.getStorageSync === 'function'
    && typeof wx.setStorageSync === 'function'
    && typeof wx.removeStorageSync === 'function'
}

function trimStr(val) {
  return String(val == null ? '' : val).replace(/^\s+|\s+$/g, '')
}

function cloneEvent(ev) {
  if (!ev || typeof ev !== 'object') return null
  return {
    id: ev.id || '',
    date: ev.date || '',
    time: ev.time || '',
    endTime: ev.endTime || '',
    title: ev.title || '',
    location: ev.location || '',
    note: ev.note || '',
    done: !!ev.done,
    createdAt: ev.createdAt || 0,
    updatedAt: ev.updatedAt || 0,
  }
}

function validateTempEvent(input) {
  if (!input || typeof input !== 'object') {
    return { ok: false, msg: '无效的日程数据' }
  }
  var dateStr = trimStr(input.date)
  if (!scheduleUtil.parseLocalDate(dateStr)) {
    return { ok: false, msg: '请选择有效日期' }
  }
  var timeStr = scheduleUtil.normalizeDigits(trimStr(input.time)).replace(/：/g, ':')
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(timeStr)) {
    return { ok: false, msg: '请填写有效开始时间（HH:mm）' }
  }
  var endTimeStr = scheduleUtil.normalizeDigits(trimStr(input.endTime)).replace(/：/g, ':')
  if (endTimeStr) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(endTimeStr)) {
      return { ok: false, msg: '请填写有效结束时间（HH:mm）' }
    }
    if (scheduleUtil.timeToMin(endTimeStr) <= scheduleUtil.timeToMin(timeStr)) {
      return { ok: false, msg: '结束时间需晚于开始时间' }
    }
  }
  var title = trimStr(input.title)
  if (!title) {
    return { ok: false, msg: '请输入日程标题' }
  }
  if (title.length > 60) {
    return { ok: false, msg: '标题不能超过60个字' }
  }
  var location = trimStr(input.location)
  if (location.length > 60) {
    return { ok: false, msg: '地点不能超过60个字' }
  }
  var note = trimStr(input.note)
  if (note.length > 200) {
    return { ok: false, msg: '备注不能超过200个字' }
  }
  return {
    ok: true,
    event: {
      id: trimStr(input.id),
      date: dateStr,
      time: timeStr,
      endTime: endTimeStr,
      title: title,
      location: location,
      note: note,
      done: !!input.done,
    },
  }
}

function sortEventsAsc(list) {
  list.sort(function (a, b) {
    if (a.time !== b.time) return a.time < b.time ? -1 : 1
    var ea = a.endTime || a.time
    var eb = b.endTime || b.time
    if (ea !== eb) return ea < eb ? -1 : 1
    if ((a.createdAt || 0) !== (b.createdAt || 0)) return (a.createdAt || 0) - (b.createdAt || 0)
    return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0)
  })
}

function loadAllTempEvents() {
  var out = {}
  if (!hasWxStorage()) return out
  try {
    var raw = wx.getStorageSync(TEMP_EVENTS_KEY)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
    var keys = Object.keys(raw)
    var i, j
    for (i = 0; i < keys.length; i++) {
      var dateKey = keys[i]
      if (!scheduleUtil.parseLocalDate(dateKey)) continue
      var arr = raw[dateKey]
      if (!Array.isArray(arr) || arr.length === 0) continue
      var cleanArr = []
      for (j = 0; j < arr.length; j++) {
        var c = cloneEvent(arr[j])
        if (c && c.id && c.time && c.title) {
          c.date = dateKey
          cleanArr.push(c)
        }
      }
      if (cleanArr.length > 0) {
        sortEventsAsc(cleanArr)
        out[dateKey] = cleanArr
      }
    }
  } catch (e) { /* 忽略异常缓存 */ }
  return out
}

function persistAllTempEvents(map) {
  if (!hasWxStorage()) return
  try {
    var keys = Object.keys(map || {})
    if (keys.length === 0) {
      wx.removeStorageSync(TEMP_EVENTS_KEY)
    } else {
      wx.setStorageSync(TEMP_EVENTS_KEY, map)
    }
  } catch (e) { /* 忽略写入异常 */ }
}

function getTempEventsForDate(dateStr) {
  var d = trimStr(dateStr)
  if (!d) return []
  var all = loadAllTempEvents()
  var list = all[d] || []
  var out = []
  var i
  for (i = 0; i < list.length; i++) {
    out.push(cloneEvent(list[i]))
  }
  return out
}

function saveTempEvent(dateStr, eventInput) {
  var targetDate = dateStr
  var payload = eventInput
  if (dateStr && typeof dateStr === 'object' && !eventInput) {
    payload = dateStr
    targetDate = payload.date || ''
  }
  var merged = {}
  if (payload && typeof payload === 'object') {
    var keys = Object.keys(payload)
    var k
    for (k = 0; k < keys.length; k++) {
      merged[keys[k]] = payload[keys[k]]
    }
  }
  if (!merged.date && targetDate) merged.date = targetDate

  var valid = validateTempEvent(merged)
  if (!valid.ok) return valid

  var all = loadAllTempEvents()
  var now = Date.now()
  var prevCreatedAt = 0
  var evId = valid.event.id

  if (evId) {
    var allDates = Object.keys(all)
    var di, ei
    for (di = 0; di < allDates.length; di++) {
      var dk = allDates[di]
      var bucket = all[dk]
      for (ei = bucket.length - 1; ei >= 0; ei--) {
        if (bucket[ei].id === evId) {
          if (!prevCreatedAt) prevCreatedAt = bucket[ei].createdAt || 0
          bucket.splice(ei, 1)
        }
      }
      if (bucket.length === 0) {
        delete all[dk]
      }
    }
  } else {
    evId = 'te_' + now + '_' + Math.floor(Math.random() * 10000)
  }

  var saved = {
    id: evId,
    date: valid.event.date,
    time: valid.event.time,
    endTime: valid.event.endTime,
    title: valid.event.title,
    location: valid.event.location,
    note: valid.event.note,
    done: valid.event.done,
    createdAt: prevCreatedAt || now,
    updatedAt: now,
  }
  if (!all[saved.date]) all[saved.date] = []
  all[saved.date].push(saved)
  sortEventsAsc(all[saved.date])
  persistAllTempEvents(all)

  return { ok: true, event: cloneEvent(saved) }
}

function toggleTempEventDone(dateStr, id) {
  var d = trimStr(dateStr)
  var targetId = trimStr(id)
  if (!d || !targetId) return null
  var all = loadAllTempEvents()
  var list = all[d]
  if (!Array.isArray(list)) return null
  var i
  for (i = 0; i < list.length; i++) {
    if (list[i].id === targetId) {
      list[i].done = !list[i].done
      list[i].updatedAt = Date.now()
      persistAllTempEvents(all)
      return cloneEvent(list[i])
    }
  }
  return null
}

function deleteTempEvent(dateStr, id) {
  var d = trimStr(dateStr)
  var targetId = trimStr(id)
  if (!d || !targetId) return false
  var all = loadAllTempEvents()
  var list = all[d]
  if (!Array.isArray(list)) return false
  var i
  var removed = false
  for (i = list.length - 1; i >= 0; i--) {
    if (list[i].id === targetId) {
      list.splice(i, 1)
      removed = true
    }
  }
  if (!removed) return false
  if (list.length === 0) {
    delete all[d]
  }
  persistAllTempEvents(all)
  return true
}

function clearAllTempEvents() {
  if (!hasWxStorage()) return
  try {
    wx.removeStorageSync(TEMP_EVENTS_KEY)
  } catch (e) { /* 忽略 */ }
}

function countTempEvents() {
  var all = loadAllTempEvents()
  var keys = Object.keys(all)
  var total = 0
  var i
  for (i = 0; i < keys.length; i++) {
    total += all[keys[i]].length
  }
  return total
}

function sanitizePartnerSchedule(partnerData) {
  if (!partnerData || typeof partnerData !== 'object') return null
  var nickname = trimStr(partnerData.nickname)
  var semester = partnerData.semester
  var courses = partnerData.courses
  if (!nickname || !semester || typeof semester !== 'object' || !Array.isArray(courses)) {
    return null
  }
  return {
    version: partnerData.version || 1,
    nickname: nickname.slice(0, 24),
    semester: {
      yearText: trimStr(semester.yearText),
      term: parseInt(semester.term, 10) || 1,
      name: trimStr(semester.name),
      startDate: trimStr(semester.startDate),
      totalWeeks: parseInt(semester.totalWeeks, 10) || 19,
    },
    courses: courses.slice(),
    importedAt: trimStr(partnerData.importedAt) || new Date().toISOString(),
  }
}

function getPartnerSchedule() {
  if (!hasWxStorage()) return null
  try {
    var raw = wx.getStorageSync(PARTNER_KEY)
    return sanitizePartnerSchedule(raw)
  } catch (e) {
    return null
  }
}

function savePartnerSchedule(partnerData) {
  var clean = sanitizePartnerSchedule(partnerData)
  if (!clean) return null
  if (hasWxStorage()) {
    try {
      wx.setStorageSync(PARTNER_KEY, clean)
    } catch (e) {
      return null
    }
  }
  return clean
}

function clearPartnerSchedule() {
  if (!hasWxStorage()) return
  try {
    wx.removeStorageSync(PARTNER_KEY)
  } catch (e) { /* 忽略 */ }
}

function requestCompareAutoEnable() {
  _compareAutoEnable = true
  if (hasWxStorage()) {
    try { wx.setStorageSync(COMPARE_AUTO_KEY, true) } catch (e) { /* 忽略 */ }
  }
}

function consumeCompareAutoEnable() {
  var flag = _compareAutoEnable
  _compareAutoEnable = false
  if (hasWxStorage()) {
    try {
      if (!flag && wx.getStorageSync(COMPARE_AUTO_KEY)) flag = true
      wx.removeStorageSync(COMPARE_AUTO_KEY)
    } catch (e) { /* 忽略 */ }
  }
  return !!flag
}

function hasSeenV110Guide() {
  if (!hasWxStorage()) return false
  try {
    return !!wx.getStorageSync(V110_GUIDE_KEY)
  } catch (e) {
    return false
  }
}

function markV110GuideShown() {
  if (!hasWxStorage()) return
  try {
    wx.setStorageSync(V110_GUIDE_KEY, true)
  } catch (e) { /* 忽略 */ }
}

module.exports = {
  TEMP_EVENTS_KEY: TEMP_EVENTS_KEY,
  PARTNER_KEY: PARTNER_KEY,
  V110_GUIDE_KEY: V110_GUIDE_KEY,
  validateTempEvent: validateTempEvent,
  loadAllTempEvents: loadAllTempEvents,
  getTempEventsForDate: getTempEventsForDate,
  saveTempEvent: saveTempEvent,
  toggleTempEventDone: toggleTempEventDone,
  deleteTempEvent: deleteTempEvent,
  clearAllTempEvents: clearAllTempEvents,
  countTempEvents: countTempEvents,
  getPartnerSchedule: getPartnerSchedule,
  savePartnerSchedule: savePartnerSchedule,
  clearPartnerSchedule: clearPartnerSchedule,
  requestCompareAutoEnable: requestCompareAutoEnable,
  consumeCompareAutoEnable: consumeCompareAutoEnable,
  hasSeenV110Guide: hasSeenV110Guide,
  markV110GuideShown: markV110GuideShown,
}
