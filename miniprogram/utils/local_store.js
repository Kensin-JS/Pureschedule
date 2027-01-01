// utils/local_store.js —— 个人临时日程、好友比对课表与升级引导隔离存储（严格 ES5）
var scheduleUtil = require('./schedule_util.js')
var build = require('./build.js')

var TEMP_EVENTS_KEY = 'dailyTempEvents'
var RECURRING_EVENTS_KEY = 'dailyRecurringEvents'
var COUNTDOWNS_KEY = 'importantCountdowns'
var COURSE_NOTES_KEY = 'courseNotes'
var CUSTOM_COURSES_KEY = 'customCourses'
var COURSE_OVERRIDES_KEY = 'courseOverrides'
var GXK_TARGETS_KEY = 'gxkCreditTargets'
var PROFILE_OVERRIDE_KEY = 'academicProfileOverride'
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

var editVersion = 0
function writeFailed() { return { ok: false, msg: '未能保存，请检查本地存储空间' } }

function persistAllTempEvents(map) {
  if (!hasWxStorage()) return false
  try {
    var keys = Object.keys(map || {})
    if (keys.length === 0) {
      wx.removeStorageSync(TEMP_EVENTS_KEY)
    } else {
      wx.setStorageSync(TEMP_EVENTS_KEY, map)
    }
    editVersion += 1
    return true
  } catch (e) { return false }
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
  if (!persistAllTempEvents(all)) return writeFailed()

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
      if (!persistAllTempEvents(all)) return null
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
  if (!persistAllTempEvents(all)) return false
  return true
}

function clearAllTempEvents() {
  var first = persistAllTempEvents({})
  return persistRecurringEvents([]) && first
}

function countTempEvents() {
  var all = loadAllTempEvents()
  var keys = Object.keys(all)
  var total = 0
  var i
  for (i = 0; i < keys.length; i++) {
    total += all[keys[i]].length
  }
  total += loadRecurringEvents().length
  return total
}

// ── 每周重复临时日程 ──

function cloneRecurringEvent(ev) {
  if (!ev || typeof ev !== 'object') return null
  var doneDates = {}
  if (ev.doneDates && typeof ev.doneDates === 'object' && !Array.isArray(ev.doneDates)) {
    var dk = Object.keys(ev.doneDates)
    var i
    for (i = 0; i < dk.length; i++) {
      if (ev.doneDates[dk[i]]) doneDates[dk[i]] = true
    }
  }
  return {
    id: ev.id || '',
    weekday: parseInt(ev.weekday, 10) || 1,
    startWeek: parseInt(ev.startWeek, 10) || 0,
    endWeek: parseInt(ev.endWeek, 10) || 0,
    time: ev.time || '',
    endTime: ev.endTime || '',
    title: ev.title || '',
    location: ev.location || '',
    note: ev.note || '',
    doneDates: doneDates,
    createdAt: ev.createdAt || 0,
    updatedAt: ev.updatedAt || 0,
  }
}

function validateRecurringEvent(input) {
  if (!input || typeof input !== 'object') {
    return { ok: false, msg: '无效的重复日程数据' }
  }
  var weekday = parseInt(input.weekday, 10)
  if (isNaN(weekday) || weekday < 1 || weekday > 7) {
    return { ok: false, msg: '请选择有效星期（周一至周日）' }
  }
  var startWeek = input.startWeek === '' || input.startWeek === undefined || input.startWeek === null
    ? 0 : parseInt(input.startWeek, 10)
  var endWeek = input.endWeek === '' || input.endWeek === undefined || input.endWeek === null
    ? 0 : parseInt(input.endWeek, 10)
  if (isNaN(startWeek) || startWeek < 0 || startWeek > 25) startWeek = 0
  if (isNaN(endWeek) || endWeek < 0 || endWeek > 25) endWeek = 0
  if ((startWeek > 0 && endWeek === 0) || (endWeek > 0 && startWeek === 0)) {
    return { ok: false, msg: '请完整填写起止周次，或均留空表示每周' }
  }
  if (startWeek > 0 && endWeek > 0 && endWeek < startWeek) {
    return { ok: false, msg: '结束周次不能早于起始周次' }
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
  if (!title) return { ok: false, msg: '请输入日程标题' }
  if (title.length > 60) return { ok: false, msg: '标题不能超过60个字' }
  var location = trimStr(input.location)
  if (location.length > 60) return { ok: false, msg: '地点不能超过60个字' }
  var note = trimStr(input.note)
  if (note.length > 200) return { ok: false, msg: '备注不能超过200个字' }
  return {
    ok: true,
    event: {
      id: trimStr(input.id),
      weekday: weekday,
      startWeek: startWeek,
      endWeek: endWeek,
      time: timeStr,
      endTime: endTimeStr,
      title: title,
      location: location,
      note: note,
    },
  }
}

function loadRecurringEvents() {
  var out = []
  if (!hasWxStorage()) return out
  try {
    var raw = wx.getStorageSync(RECURRING_EVENTS_KEY)
    if (!Array.isArray(raw)) return out
    var i
    for (i = 0; i < raw.length; i++) {
      var c = cloneRecurringEvent(raw[i])
      if (c && c.id && c.time && c.title) out.push(c)
    }
    sortEventsAsc(out)
  } catch (e) { /* 忽略异常缓存 */ }
  return out
}

function persistRecurringEvents(list) {
  if (!hasWxStorage()) return false
  try {
    if (!list || list.length === 0) {
      wx.removeStorageSync(RECURRING_EVENTS_KEY)
    } else {
      wx.setStorageSync(RECURRING_EVENTS_KEY, list)
    }
    editVersion += 1
    return true
  } catch (e) { return false }
}

function saveRecurringEvent(input) {
  var valid = validateRecurringEvent(input)
  if (!valid.ok) return valid
  var list = loadRecurringEvents()
  var now = Date.now()
  var evId = valid.event.id
  var prevCreatedAt = 0
  var prevDoneDates = {}
  var i
  if (evId) {
    for (i = list.length - 1; i >= 0; i--) {
      if (list[i].id === evId) {
        prevCreatedAt = list[i].createdAt || 0
        prevDoneDates = list[i].doneDates || {}
        list.splice(i, 1)
      }
    }
  } else {
    evId = 're_' + now + '_' + Math.floor(Math.random() * 10000)
  }
  var saved = {
    id: evId,
    weekday: valid.event.weekday,
    startWeek: valid.event.startWeek,
    endWeek: valid.event.endWeek,
    time: valid.event.time,
    endTime: valid.event.endTime,
    title: valid.event.title,
    location: valid.event.location,
    note: valid.event.note,
    doneDates: prevDoneDates,
    createdAt: prevCreatedAt || now,
    updatedAt: now,
  }
  list.push(saved)
  sortEventsAsc(list)
  if (!persistRecurringEvents(list)) return writeFailed()
  return { ok: true, event: cloneRecurringEvent(saved) }
}

function deleteRecurringEvent(id) {
  var targetId = trimStr(id)
  if (!targetId) return false
  var list = loadRecurringEvents()
  var i
  var removed = false
  for (i = list.length - 1; i >= 0; i--) {
    if (list[i].id === targetId) {
      list.splice(i, 1)
      removed = true
    }
  }
  if (!removed) return false
  if (!persistRecurringEvents(list)) return false
  return true
}

function toggleRecurringDoneForDate(id, dateStr) {
  var targetId = trimStr(id)
  var d = trimStr(dateStr)
  if (!targetId || !d) return null
  var list = loadRecurringEvents()
  var i
  for (i = 0; i < list.length; i++) {
    if (list[i].id === targetId) {
      if (!list[i].doneDates || typeof list[i].doneDates !== 'object') {
        list[i].doneDates = {}
      }
      if (list[i].doneDates[d]) {
        delete list[i].doneDates[d]
      } else {
        list[i].doneDates[d] = true
      }
      list[i].updatedAt = Date.now()
      if (!persistRecurringEvents(list)) return null
      return cloneRecurringEvent(list[i])
    }
  }
  return null
}

function getRecurringEventsForDate(dateStr, rawWeek) {
  var d = trimStr(dateStr)
  var weekday = scheduleUtil.getIsoWeekday(d)
  if (!weekday) return []
  var rw = parseInt(rawWeek, 10) || 0
  var list = loadRecurringEvents()
  var out = []
  var i
  for (i = 0; i < list.length; i++) {
    var ev = list[i]
    if (ev.weekday !== weekday) continue
    if (ev.startWeek > 0 && ev.endWeek > 0) {
      if (!(rw > 0)) continue
      if (rw < ev.startWeek || rw > ev.endWeek) continue
    }
    var weekDesc = (ev.startWeek > 0 && ev.endWeek > 0)
      ? ('第' + ev.startWeek + '-' + ev.endWeek + '周 每' + scheduleUtil.getWeekdayLabel(ev.weekday))
      : ('每' + scheduleUtil.getWeekdayLabel(ev.weekday))
    out.push({
      id: ev.id,
      date: d,
      time: ev.time,
      endTime: ev.endTime,
      title: ev.title,
      location: ev.location,
      note: ev.note,
      done: !!(ev.doneDates && ev.doneDates[d]),
      isRecurring: true,
      repeatLabel: weekDesc,
      weekday: ev.weekday,
      startWeek: ev.startWeek,
      endWeek: ev.endWeek,
      createdAt: ev.createdAt,
      updatedAt: ev.updatedAt,
    })
  }
  return out
}

function getEffectiveTempEventsForDate(dateStr, rawWeek) {
  var single = getTempEventsForDate(dateStr)
  var recurring = getRecurringEventsForDate(dateStr, rawWeek)
  var merged = single.concat(recurring)
  sortEventsAsc(merged)
  return merged
}

// ── 重要日程倒计时 ──

function loadCountdowns() {
  var out = []
  if (!hasWxStorage()) return out
  try {
    var raw = wx.getStorageSync(COUNTDOWNS_KEY)
    if (!Array.isArray(raw)) return out
    var i
    for (i = 0; i < raw.length; i++) {
      var item = raw[i]
      if (!item || typeof item !== 'object') continue
      var title = trimStr(item.title)
      var targetDate = trimStr(item.targetDate)
      if (!item.id || !title || !scheduleUtil.parseLocalDate(targetDate)) continue
      out.push({
        id: String(item.id),
        title: title.slice(0, 30),
        targetDate: targetDate,
        createdAt: item.createdAt || 0,
        updatedAt: item.updatedAt || 0,
      })
    }
  } catch (e) { /* 忽略 */ }
  return out
}

function persistCountdowns(list) {
  if (!hasWxStorage()) return false
  try {
    if (!list || list.length === 0) wx.removeStorageSync(COUNTDOWNS_KEY)
    else wx.setStorageSync(COUNTDOWNS_KEY, list)
    editVersion += 1
    return true
  } catch (e) { return false }
}

function saveCountdown(input) {
  if (!input || typeof input !== 'object') {
    return { ok: false, msg: '无效的倒计时数据' }
  }
  var title = trimStr(input.title)
  if (!title) return { ok: false, msg: '请输入倒计时名称' }
  if (title.length > 30) return { ok: false, msg: '名称不能超过30个字' }
  var targetDate = trimStr(input.targetDate)
  if (!scheduleUtil.parseLocalDate(targetDate)) {
    return { ok: false, msg: '请选择有效目标日期' }
  }
  var list = loadCountdowns()
  var id = trimStr(input.id)
  var now = Date.now()
  var prevCreatedAt = 0
  var i
  if (id) {
    for (i = list.length - 1; i >= 0; i--) {
      if (list[i].id === id) {
        prevCreatedAt = list[i].createdAt || 0
        list.splice(i, 1)
      }
    }
  } else {
    if (list.length >= 12) {
      return { ok: false, msg: '最多添加 12 条重要日程倒计时' }
    }
    id = 'cd_' + now + '_' + Math.floor(Math.random() * 10000)
  }
  var saved = {
    id: id,
    title: title,
    targetDate: targetDate,
    createdAt: prevCreatedAt || now,
    updatedAt: now,
  }
  list.push(saved)
  if (!persistCountdowns(list)) return writeFailed()
  return { ok: true, countdown: saved }
}

function deleteCountdown(id) {
  var targetId = trimStr(id)
  if (!targetId) return false
  var list = loadCountdowns()
  var i
  var removed = false
  for (i = list.length - 1; i >= 0; i--) {
    if (list[i].id === targetId) {
      list.splice(i, 1)
      removed = true
    }
  }
  if (!removed) return false
  if (!persistCountdowns(list)) return false
  return true
}

function clearAllCountdowns() {
  if (!hasWxStorage()) return false
  try { wx.removeStorageSync(COUNTDOWNS_KEY); editVersion += 1; return true } catch (e) { return false }
}

// ── 课程便签（按课程名存储，重同步不丢失） ──

function loadAllCourseNotes() {
  var out = {}
  if (!hasWxStorage()) return out
  try {
    var raw = wx.getStorageSync(COURSE_NOTES_KEY)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
    var keys = Object.keys(raw)
    var i
    for (i = 0; i < keys.length; i++) {
      var k = trimStr(keys[i])
      var v = raw[keys[i]]
      if (!k || !v || typeof v !== 'object') continue
      var txt = trimStr(v.note)
      if (txt) {
        out[k] = {
          note: txt.slice(0, 500),
          updatedAt: v.updatedAt || 0,
        }
      }
    }
  } catch (e) { /* 忽略 */ }
  return out
}

function getCourseNote(courseName) {
  var key = trimStr(courseName)
  if (!key) return ''
  var all = loadAllCourseNotes()
  return (all[key] && all[key].note) ? all[key].note : ''
}

function saveCourseNote(courseName, noteText) {
  var key = trimStr(courseName)
  if (!key) return { ok: false, msg: '缺少课程名称' }
  var txt = trimStr(noteText)
  if (txt.length > 500) return { ok: false, msg: '便签内容不能超过500字' }
  var all = loadAllCourseNotes()
  if (!txt) {
    delete all[key]
  } else {
    all[key] = { note: txt, updatedAt: Date.now() }
  }
  if (hasWxStorage()) {
    try {
      if (Object.keys(all).length === 0) wx.removeStorageSync(COURSE_NOTES_KEY)
      else wx.setStorageSync(COURSE_NOTES_KEY, all)
    } catch (e) { return writeFailed() }
  } else return writeFailed()
  editVersion += 1
  return { ok: true, note: txt }
}

function clearAllCourseNotes() {
  if (!hasWxStorage()) return false
  try { wx.removeStorageSync(COURSE_NOTES_KEY); editVersion += 1; return true } catch (e) { return false }
}

// ── 自定义课程 ──

function validateCustomCourse(input) {
  if (!input || typeof input !== 'object') return { ok: false, msg: '无效的课程数据' }
  var name = trimStr(input.name)
  if (!name) return { ok: false, msg: '请输入课程名称' }
  if (name.length > 40) return { ok: false, msg: '课程名称不能超过40字' }
  var day = parseInt(input.day, 10)
  if (isNaN(day) || day < 1 || day > 7) return { ok: false, msg: '请选择有效星期' }
  var sectionStart = parseInt(input.sectionStart, 10)
  var sectionEnd = parseInt(input.sectionEnd, 10)
  if (isNaN(sectionStart) || sectionStart < 1 || sectionStart > 10) {
    return { ok: false, msg: '开始节次需在 1-10 之间' }
  }
  if (isNaN(sectionEnd) || sectionEnd < sectionStart || sectionEnd > 10) {
    return { ok: false, msg: '结束节次需不小于开始节次且不超过 10' }
  }
  var weeksText = trimStr(input.weeksText)
  if (!weeksText) return { ok: false, msg: '请填写上课周次（如 1-16周）' }
  var parsedWeeks = build.parseWeeks(weeksText, input.totalWeeks || build.SEMESTER.totalWeeks, null, true)
  if (!Array.isArray(parsedWeeks) || parsedWeeks.length === 0) {
    return { ok: false, msg: '周次格式有误或超出本学期范围' }
  }
  var location = trimStr(input.location)
  if (location.length > 40) return { ok: false, msg: '地点不能超过40字' }
  var teacher = trimStr(input.teacher)
  if (teacher.length > 30) return { ok: false, msg: '教师姓名不能超过30字' }
  var note = trimStr(input.note)
  if (note.length > 200) return { ok: false, msg: '备注不能超过200字' }
  return {
    ok: true,
    course: {
      id: trimStr(input.id),
      termKey: trimStr(input.termKey),
      name: name,
      day: day,
      sectionStart: sectionStart,
      sectionEnd: sectionEnd,
      weeks: parsedWeeks,
      weeksText: weeksText,
      location: location,
      teacher: teacher,
      note: note,
      type: '自定义',
      category: '手动添加',
      isCustom: true,
    },
  }
}

function loadCustomCourses(termKey) {
  var out = []
  if (!hasWxStorage()) return out
  try {
    var raw = wx.getStorageSync(CUSTOM_COURSES_KEY)
    if (!Array.isArray(raw)) return out
    var filterKey = trimStr(termKey)
    var i
    for (i = 0; i < raw.length; i++) {
      var c = raw[i]
      if (!c || typeof c !== 'object' || !c.id || !c.name) continue
      if (filterKey && c.termKey && c.termKey !== filterKey) continue
      out.push({
        id: String(c.id),
        termKey: c.termKey || '',
        name: c.name,
        day: parseInt(c.day, 10) || 1,
        sectionStart: parseInt(c.sectionStart, 10) || 1,
        sectionEnd: parseInt(c.sectionEnd, 10) || 1,
        weeks: Array.isArray(c.weeks) ? c.weeks.slice() : [],
        weeksText: c.weeksText || '',
        location: c.location || '',
        teacher: c.teacher || '',
        note: c.note || '',
        type: '自定义',
        category: '手动添加',
        isCustom: true,
        createdAt: c.createdAt || 0,
        updatedAt: c.updatedAt || 0,
      })
    }
  } catch (e) { /* 忽略 */ }
  return out
}

function persistCustomCourses(list) {
  if (!hasWxStorage()) return false
  try {
    if (!list || list.length === 0) wx.removeStorageSync(CUSTOM_COURSES_KEY)
    else wx.setStorageSync(CUSTOM_COURSES_KEY, list)
    editVersion += 1
    return true
  } catch (e) { return false }
}

function saveCustomCourse(input) {
  var valid = validateCustomCourse(input)
  if (!valid.ok) return valid
  var list = loadCustomCourses('')
  var id = valid.course.id
  var now = Date.now()
  var prevCreatedAt = 0
  var i
  if (id) {
    for (i = list.length - 1; i >= 0; i--) {
      if (list[i].id === id) {
        prevCreatedAt = list[i].createdAt || 0
        list.splice(i, 1)
      }
    }
  } else {
    id = 'cc_' + now + '_' + Math.floor(Math.random() * 10000)
  }
  var saved = {
    id: id,
    termKey: valid.course.termKey,
    name: valid.course.name,
    day: valid.course.day,
    sectionStart: valid.course.sectionStart,
    sectionEnd: valid.course.sectionEnd,
    weeks: valid.course.weeks,
    weeksText: valid.course.weeksText,
    location: valid.course.location,
    teacher: valid.course.teacher,
    note: valid.course.note,
    type: '自定义',
    category: '手动添加',
    isCustom: true,
    createdAt: prevCreatedAt || now,
    updatedAt: now,
  }
  list.push(saved)
  if (!persistCustomCourses(list)) return writeFailed()
  return { ok: true, course: saved }
}

function deleteCustomCourse(id) {
  var targetId = trimStr(id)
  if (!targetId) return false
  var list = loadCustomCourses('')
  var i
  var removed = false
  for (i = list.length - 1; i >= 0; i--) {
    if (list[i].id === targetId) {
      list.splice(i, 1)
      removed = true
    }
  }
  if (!removed) return false
  if (!persistCustomCourses(list)) return false
  return true
}

function clearAllCustomCourses() {
  if (!hasWxStorage()) return false
  try { wx.removeStorageSync(CUSTOM_COURSES_KEY); editVersion += 1; return true } catch (e) { return false }
}

// ── 教务调课 / 隐藏覆写 ──

function courseSlotKey(c, termKey) {
  return scheduleUtil.buildCourseSlotKey(c, termKey)
}

function effectiveCourses(base, termKey, totalWeeks, edits) {
  var key = termKey || (build.SEMESTER.yearText + '-' + build.SEMESTER.term)
  return scheduleUtil.mergeCoursesWithUserEdits(base, edits ? edits.custom : loadCustomCourses(key),
    edits ? edits.overrides : loadCourseOverrides(), key, totalWeeks)
}

function courseEdits() {
  return { custom: loadCustomCourses(''), overrides: loadCourseOverrides() }
}

function loadCourseOverrides() {
  var out = {}
  if (!hasWxStorage()) return out
  try {
    var raw = wx.getStorageSync(COURSE_OVERRIDES_KEY)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
    var keys = Object.keys(raw)
    var i
    for (i = 0; i < keys.length; i++) {
      var k = keys[i]
      var v = raw[k]
      if (!k || !v || typeof v !== 'object') continue
      // 1.2.0 没有学期标记，只允许在该版本所属学期使用旧记录。
      if (k.indexOf('term:') !== 0) k = 'term:2026-2027-1|legacy|' + k
      out[k] = {
        hidden: !!v.hidden,
        location: v.location !== undefined ? trimStr(v.location) : undefined,
        day: v.day ? parseInt(v.day, 10) : undefined,
        sectionStart: v.sectionStart ? parseInt(v.sectionStart, 10) : undefined,
        sectionEnd: v.sectionEnd ? parseInt(v.sectionEnd, 10) : undefined,
        weeksText: v.weeksText !== undefined ? trimStr(v.weeksText) : undefined,
        weeks: Array.isArray(v.weeks) ? v.weeks.slice() : undefined,
        updatedAt: v.updatedAt || 0,
      }
    }
  } catch (e) { /* 忽略 */ }
  return out
}

function persistCourseOverrides(map) {
  if (!hasWxStorage()) return false
  try {
    if (!map || Object.keys(map).length === 0) wx.removeStorageSync(COURSE_OVERRIDES_KEY)
    else wx.setStorageSync(COURSE_OVERRIDES_KEY, map)
    editVersion += 1
    return true
  } catch (e) { return false }
}

function saveCourseOverride(slotKey, patch) {
  var k = trimStr(slotKey)
  if (!k || !patch || typeof patch !== 'object') return { ok: false, msg: '无效的调课参数' }
  var ov = {
    hidden: !!patch.hidden,
    updatedAt: Date.now(),
  }
  if (!ov.hidden) {
    if (patch.location !== undefined) ov.location = trimStr(patch.location)
    if (patch.day !== undefined) {
      var d = parseInt(patch.day, 10)
      if (isNaN(d) || d < 1 || d > 7) return { ok: false, msg: '请选择有效星期' }
      ov.day = d
    }
    if (patch.sectionStart !== undefined || patch.sectionEnd !== undefined) {
      var s = parseInt(patch.sectionStart, 10)
      var e = parseInt(patch.sectionEnd, 10)
      if (isNaN(s) || s < 1 || s > 10 || isNaN(e) || e < s || e > 10) {
        return { ok: false, msg: '请填写有效节次（1-10 节）' }
      }
      ov.sectionStart = s
      ov.sectionEnd = e
    }
    if (patch.weeksText !== undefined) {
      var wt = trimStr(patch.weeksText)
      if (!wt) return { ok: false, msg: '请填写周次' }
      var parsed = build.parseWeeks(wt, patch.totalWeeks || build.SEMESTER.totalWeeks, null, true)
      if (!Array.isArray(parsed) || parsed.length === 0) {
        return { ok: false, msg: '周次格式有误或超出本学期范围' }
      }
      ov.weeksText = wt
      ov.weeks = parsed
    }
  }
  var all = loadCourseOverrides()
  all[k] = ov
  if (!persistCourseOverrides(all)) return writeFailed()
  return { ok: true, override: ov }
}

function removeCourseOverride(slotKey) {
  var k = trimStr(slotKey)
  if (!k) return false
  var all = loadCourseOverrides()
  if (!Object.prototype.hasOwnProperty.call(all, k)) return false
  delete all[k]
  if (!persistCourseOverrides(all)) return false
  return true
}

function clearAllCourseOverrides() {
  if (!hasWxStorage()) return false
  try { wx.removeStorageSync(COURSE_OVERRIDES_KEY); editVersion += 1; return true } catch (e) { return false }
}

// ── 公选 / 毕业目标学分（本地自填兜底） ──

function toTargetNum(v) {
  if (v === '' || v === null || v === undefined) return 0
  var n = parseFloat(v)
  if (isNaN(n) || n <= 0) return 0
  return Math.round(n * 10) / 10
}

function loadGxkTargets() {
  var fallback = { totalTarget: 0, gradTotalTarget: 0, modules: {}, updatedAt: 0 }
  if (!hasWxStorage()) return fallback
  try {
    var raw = wx.getStorageSync(GXK_TARGETS_KEY)
    if (!raw || typeof raw !== 'object') return fallback
    var modules = {}
    if (raw.modules && typeof raw.modules === 'object') {
      var mKeys = Object.keys(raw.modules)
      var i
      for (i = 0; i < mKeys.length; i++) {
        var mk = trimStr(mKeys[i])
        var mv = toTargetNum(raw.modules[mKeys[i]])
        if (mk && mv > 0) modules[mk] = mv
      }
    }
    return {
      totalTarget: toTargetNum(raw.totalTarget),
      gradTotalTarget: toTargetNum(raw.gradTotalTarget),
      modules: modules,
      updatedAt: raw.updatedAt || 0,
    }
  } catch (e) {
    return fallback
  }
}

function saveGxkTargets(patch) {
  var cur = loadGxkTargets()
  var next = {
    totalTarget: patch && patch.totalTarget !== undefined ? toTargetNum(patch.totalTarget) : cur.totalTarget,
    gradTotalTarget: patch && patch.gradTotalTarget !== undefined ? toTargetNum(patch.gradTotalTarget) : cur.gradTotalTarget,
    modules: cur.modules || {},
    updatedAt: Date.now(),
  }
  if (patch && patch.modules && typeof patch.modules === 'object') {
    var mods = {}
    var keys = Object.keys(patch.modules)
    var i
    for (i = 0; i < keys.length; i++) {
      var mk = trimStr(keys[i])
      var mv = toTargetNum(patch.modules[keys[i]])
      if (mk && mv > 0) mods[mk] = mv
    }
    next.modules = mods
  }
  if (hasWxStorage()) {
    try { wx.setStorageSync(GXK_TARGETS_KEY, next) } catch (e) { return null }
  } else return null
  return next
}

function clearGxkTargets() {
  if (!hasWxStorage()) return
  try { wx.removeStorageSync(GXK_TARGETS_KEY) } catch (e) { /* 忽略 */ }
}

function normalizeProfileOverride(raw) {
  if (!raw || typeof raw !== 'object') return null
  var planVersion = trimStr(raw.planVersion)
  if (planVersion !== '2021' && planVersion !== '2025') planVersion = ''
  var grade = trimStr(raw.grade).replace(/级$/, '').slice(0, 12)
  var major = trimStr(raw.major).slice(0, 48)
  var direction = trimStr(raw.direction).slice(0, 48)
  var campus = trimStr(raw.campus).slice(0, 24)
  if (!planVersion && !grade && !major && !direction && !campus) return null
  return {
    planVersion: planVersion,
    grade: grade,
    major: major,
    direction: direction,
    campus: campus,
    updatedAt: raw.updatedAt || 0,
  }
}

function loadProfileOverride() {
  if (!hasWxStorage()) return null
  try {
    return normalizeProfileOverride(wx.getStorageSync(PROFILE_OVERRIDE_KEY))
  } catch (e) {
    return null
  }
}

function saveProfileOverride(patch) {
  var next = normalizeProfileOverride(patch)
  if (!next) {
    clearProfileOverride()
    return null
  }
  next.updatedAt = Date.now()
  if (!hasWxStorage()) return null
  try {
    wx.setStorageSync(PROFILE_OVERRIDE_KEY, next)
    return next
  } catch (e) {
    return null
  }
}

function clearProfileOverride() {
  if (!hasWxStorage()) return
  try { wx.removeStorageSync(PROFILE_OVERRIDE_KEY) } catch (e) { /* 忽略 */ }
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
  try {
    wx.removeStorageSync(PARTNER_KEY)
    return true
  } catch (e) { return false }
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
  editVersion: function () { return editVersion },
  effectiveCourses: effectiveCourses,
  courseEdits: courseEdits,
  persistCourseOverrides: persistCourseOverrides,
  TEMP_EVENTS_KEY: TEMP_EVENTS_KEY,
  RECURRING_EVENTS_KEY: RECURRING_EVENTS_KEY,
  COUNTDOWNS_KEY: COUNTDOWNS_KEY,
  COURSE_NOTES_KEY: COURSE_NOTES_KEY,
  CUSTOM_COURSES_KEY: CUSTOM_COURSES_KEY,
  COURSE_OVERRIDES_KEY: COURSE_OVERRIDES_KEY,
  GXK_TARGETS_KEY: GXK_TARGETS_KEY,
  PROFILE_OVERRIDE_KEY: PROFILE_OVERRIDE_KEY,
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
  validateRecurringEvent: validateRecurringEvent,
  loadRecurringEvents: loadRecurringEvents,
  saveRecurringEvent: saveRecurringEvent,
  deleteRecurringEvent: deleteRecurringEvent,
  toggleRecurringDoneForDate: toggleRecurringDoneForDate,
  getRecurringEventsForDate: getRecurringEventsForDate,
  getEffectiveTempEventsForDate: getEffectiveTempEventsForDate,
  loadCountdowns: loadCountdowns,
  saveCountdown: saveCountdown,
  deleteCountdown: deleteCountdown,
  clearAllCountdowns: clearAllCountdowns,
  loadAllCourseNotes: loadAllCourseNotes,
  getCourseNote: getCourseNote,
  saveCourseNote: saveCourseNote,
  clearAllCourseNotes: clearAllCourseNotes,
  validateCustomCourse: validateCustomCourse,
  loadCustomCourses: loadCustomCourses,
  saveCustomCourse: saveCustomCourse,
  deleteCustomCourse: deleteCustomCourse,
  clearAllCustomCourses: clearAllCustomCourses,
  courseSlotKey: courseSlotKey,
  loadCourseOverrides: loadCourseOverrides,
  saveCourseOverride: saveCourseOverride,
  removeCourseOverride: removeCourseOverride,
  clearAllCourseOverrides: clearAllCourseOverrides,
  loadGxkTargets: loadGxkTargets,
  saveGxkTargets: saveGxkTargets,
  clearGxkTargets: clearGxkTargets,
  loadProfileOverride: loadProfileOverride,
  saveProfileOverride: saveProfileOverride,
  clearProfileOverride: clearProfileOverride,
  getPartnerSchedule: getPartnerSchedule,
  savePartnerSchedule: savePartnerSchedule,
  clearPartnerSchedule: clearPartnerSchedule,
  requestCompareAutoEnable: requestCompareAutoEnable,
  consumeCompareAutoEnable: consumeCompareAutoEnable,
  hasSeenV110Guide: hasSeenV110Guide,
  markV110GuideShown: markV110GuideShown,
}
