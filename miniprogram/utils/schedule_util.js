// utils/schedule_util.js —— 日期、周次、今日时间轴与双人共同空闲引擎（纯函数，无 wx 依赖，严格 ES5）
var build = require('./build.js')

var DEFAULT_PALETTE = [
  '#3B7DDD', '#1F9D7A', '#E06C4A', '#7E57C2', '#D9822B',
  '#2E8BC0', '#C85A82', '#4F8A4B', '#5C6BC0', '#00897B',
]
var PARTNER_ACCENT = '#0D9488'
var WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

function pad2(n) {
  return n < 10 ? '0' + n : '' + n
}

function normalizeDigits(s) {
  return String(s == null ? '' : s).replace(/[０-９]/g, function (ch) {
    return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)
  })
}

function parseLocalDate(str) {
  var s = String(str == null ? '' : str).replace(/^\s+|\s+$/g, '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null
  var parts = s.split('-')
  var y = parseInt(parts[0], 10)
  var m = parseInt(parts[1], 10)
  var d = parseInt(parts[2], 10)
  if (!y || !m || !d) return null
  var dt = new Date(y, m - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== (m - 1) || dt.getDate() !== d) return null
  return dt
}

function formatLocalDate(d) {
  if (!d || typeof d.getFullYear !== 'function' || isNaN(d.getTime())) return ''
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

function addDays(dateStr, delta) {
  var dt = parseLocalDate(dateStr)
  if (!dt) return ''
  var n = parseInt(delta, 10)
  if (isNaN(n)) n = 0
  dt.setDate(dt.getDate() + n)
  return formatLocalDate(dt)
}

function getIsoWeekday(dateStr) {
  var dt = parseLocalDate(dateStr)
  if (!dt) return 0
  var w = dt.getDay()
  return w === 0 ? 7 : w
}

function getWeekdayLabel(weekday) {
  var idx = (parseInt(weekday, 10) || 0) - 1
  return (idx >= 0 && idx < 7) ? WEEKDAY_LABELS[idx] : ''
}

function getRawWeekOfDate(dateStr, startDateStr) {
  if (!dateStr || !startDateStr) return 0
  var cur = parseLocalDate(dateStr)
  var start = parseLocalDate(startDateStr)
  if (!cur || !start) return 0
  var utcCur = Date.UTC(cur.getFullYear(), cur.getMonth(), cur.getDate())
  var utcStart = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate())
  var diffDays = Math.floor((utcCur - utcStart) / 86400000)
  return Math.floor(diffDays / 7) + 1
}

function timeToMin(hhmm) {
  var s = normalizeDigits(hhmm).replace(/：/g, ':').replace(/^\s+|\s+$/g, '')
  var m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s)
  if (!m) return -1
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10)
}

function minToTime(min) {
  var n = parseInt(min, 10)
  if (isNaN(n) || n < 0 || n > 1439) return ''
  return pad2(Math.floor(n / 60)) + ':' + pad2(n % 60)
}

function colorIndexOf(name, paletteLen) {
  var s = String(name || '')
  var h = 0
  var len = paletteLen || DEFAULT_PALETTE.length
  var i
  for (i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) >>> 0
  }
  return h % len
}

function resolveScheduleTerm(scheduleData, fallbackCfg) {
  if (!scheduleData || typeof scheduleData !== 'object') return null
  var sem = (scheduleData.semester && typeof scheduleData.semester === 'object') ? scheduleData.semester : {}
  var cfg = (fallbackCfg && typeof fallbackCfg === 'object') ? fallbackCfg : {}
  var curKey = (sem.yearText && sem.term !== undefined && sem.term !== null && sem.term !== '')
    ? (String(sem.yearText) + '-' + String(sem.term))
    : ''
  var sectionTimes = (scheduleData.sectionTimes && typeof scheduleData.sectionTimes === 'object')
    ? scheduleData.sectionTimes
    : build.SECTION_TIMES

  if (Array.isArray(scheduleData.terms) && scheduleData.terms.length > 0) {
    var picked = scheduleData.terms[0]
    var i
    if (curKey) {
      for (i = 0; i < scheduleData.terms.length; i++) {
        if (scheduleData.terms[i] && scheduleData.terms[i].key === curKey) {
          picked = scheduleData.terms[i]
          break
        }
      }
    }
    if (!picked || typeof picked !== 'object') return null
    var isCur = !curKey || !picked.key || picked.key === curKey
    var startDate = picked.startDate || (isCur ? (sem.startDate || cfg.semesterStartDate || '') : '')
    var totalWeeks = picked.totalWeeks || (isCur ? (sem.totalWeeks || cfg.semesterTotalWeeks || 19) : 19)
    return {
      semesterName: picked.name || sem.name || '',
      key: picked.key || curKey || '',
      yearText: picked.yearText || sem.yearText || '',
      term: picked.term || sem.term || 1,
      startDate: startDate,
      totalWeeks: totalWeeks,
      sectionTimes: sectionTimes,
      courses: Array.isArray(picked.courses) ? picked.courses : [],
      unscheduled: Array.isArray(picked.unscheduled) ? picked.unscheduled : [],
    }
  }

  return {
    semesterName: sem.name || '',
    key: curKey,
    yearText: sem.yearText || '',
    term: sem.term || 1,
    startDate: sem.startDate || cfg.semesterStartDate || '',
    totalWeeks: sem.totalWeeks || cfg.semesterTotalWeeks || 19,
    sectionTimes: sectionTimes,
    courses: Array.isArray(scheduleData.courses) ? scheduleData.courses : [],
    unscheduled: Array.isArray(scheduleData.unscheduled) ? scheduleData.unscheduled : [],
  }
}

function filterUnscheduledForWeek(unscheduledList, rawWeek, totalWeeks) {
  var tw = (typeof totalWeeks === 'number' && totalWeeks > 0) ? totalWeeks : 19
  var rw = parseInt(rawWeek, 10)
  if (isNaN(rw) || rw < 1 || rw > tw) {
    return { items: [], count: 0 }
  }
  var list = Array.isArray(unscheduledList) ? unscheduledList : []
  var items = []
  var i, j
  for (i = 0; i < list.length; i++) {
    var u = list[i]
    if (!u || typeof u !== 'object') continue
    var normText = normalizeDigits(u.weeksText || '').replace(/^\s+|\s+$/g, '')
    var matched = false
    if (normText) {
      var parsedInfo = {}
      var parsed = build.parseWeeks(normText, tw, parsedInfo)
      var nums = []
      for (j = 0; j < parsed.length; j++) {
        if (typeof parsed[j] === 'number' && !isNaN(parsed[j])) {
          nums.push(parsed[j])
        }
      }
      if (nums.length > 0) {
        matched = nums.indexOf(rw) >= 0
      } else {
        // 保留教务的待定说明，已解析但整段越界或停课的周次不再展示。
        matched = !parsedInfo.outOfRange
      }
    } else if (Array.isArray(u.weeks) && u.weeks.length > 0) {
      matched = u.weeks.indexOf(rw) >= 0
    }
    if (matched) {
      items.push({
        name: u.name || '',
        teacher: u.teacher || '',
        type: u.type || '',
        weeksText: u.weeksText || '',
        location: u.location || '',
        weekMatched: true,
      })
    }
  }
  return { items: items, count: items.length }
}

function parseExamTime(timeStr) {
  var raw = normalizeDigits(timeStr).replace(/：/g, ':').replace(/^\s+|\s+$/g, '')
  var date = ''
  var clock = raw
  var m = /^(\d{4}-\d{2}-\d{2})\s*\(([^)]*)\)$/.exec(raw)
  if (m) {
    date = m[1]
    clock = m[2].replace(/^\s+|\s+$/g, '')
  }
  var normClock = clock.replace(/[～—–－]/g, '-')
  var range = /(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/.exec(normClock)
  if (range) {
    var sMin = timeToMin(range[1])
    var eMin = timeToMin(range[2])
    if (sMin >= 0 && eMin >= 0) {
      return {
        date: date,
        clock: minToTime(sMin) + '-' + minToTime(eMin),
        startTime: minToTime(sMin),
        endTime: minToTime(eMin),
        startMin: sMin,
        endMin: eMin >= sMin ? eMin : sMin,
      }
    }
  }
  var single = /(\d{1,2}:\d{2})/.exec(normClock)
  if (single) {
    var oneMin = timeToMin(single[1])
    if (oneMin >= 0) {
      return {
        date: date,
        clock: minToTime(oneMin),
        startTime: minToTime(oneMin),
        endTime: '',
        startMin: oneMin,
        endMin: oneMin,
      }
    }
  }
  return {
    date: date,
    clock: clock,
    startTime: '',
    endTime: '',
    startMin: -1,
    endMin: -1,
  }
}

// 湖光校区广学楼、明德楼：每节 45 分钟，3–4、7–8 节之间不休息。
// 左侧节次栏仍用校历时间，按调课后的实际地点单独解析每门课。
var HUGUANG_TIMES = {
  3: ['10:05', '10:50'], 4: ['10:50', '11:35'],
  7: ['16:25', '17:10'], 8: ['17:10', '17:55'],
}

function usesHuguangTimes(course) {
  var campus = String(course.campus || '').replace(/\s/g, '')
  // 手动课程和好友转递码可能只有地点。
  if (campus && campus !== '湖光校区' && campus !== '湖光') return false
  var location = String(course.location || '').replace(/\s/g, '')
  return /^[@＠]?(?:[（(【\[]?湖光(?:校区)?[）)】\]]?[-·/]?)?(广学楼|明德楼)/.test(location)
}

function resolveCourseRange(course, sectionTimes) {
  var s = parseInt(course.sectionStart, 10)
  var e = parseInt(course.sectionEnd, 10)
  if (isNaN(s) || s < 1) s = 1
  if (isNaN(e) || e < s) e = s
  var stMap = (sectionTimes && typeof sectionTimes === 'object') ? sectionTimes : build.SECTION_TIMES
  var special = usesHuguangTimes(course)
  var earlyStart = special && HUGUANG_TIMES[s]
  var stPair = earlyStart || stMap[s] || build.SECTION_TIMES[s]
  var enPair = (special && HUGUANG_TIMES[e]) || stMap[e] || build.SECTION_TIMES[e]
  var startMin = (stPair && stPair[0]) ? timeToMin(stPair[0]) : -1
  var endMin = (enPair && enPair[1]) ? timeToMin(enPair[1]) : -1
  if (startMin < 0 || endMin < 0) return null
  return {
    sectionStart: s,
    sectionEnd: e,
    cardTime: earlyStart ? earlyStart[0] : '',
    continuous: special && ((s === 3 && e === 4) || (s === 7 && e === 8)),
    startTime: minToTime(startMin),
    endTime: minToTime(endMin),
    startMin: startMin,
    endMin: endMin,
  }
}

function collectSectionOccupancy(scheduleObj, targetWeek, weekday, occupied) {
  if (!scheduleObj || !Array.isArray(scheduleObj.courses)) return
  if (targetWeek < 1) return
  var list = scheduleObj.courses
  var i, sec
  for (i = 0; i < list.length; i++) {
    var c = list[i]
    if (!c || c.day !== weekday) continue
    if (!Array.isArray(c.weeks) || c.weeks.indexOf(targetWeek) < 0) continue
    var s = parseInt(c.sectionStart, 10) || 1
    var e = parseInt(c.sectionEnd, 10) || s
    if (s < 1) s = 1
    if (e > 10) e = 10
    for (sec = s; sec <= e; sec++) {
      occupied[sec] = true
    }
  }
}

function sectionGroupId(sec) {
  if (sec <= 4) return 1
  if (sec <= 8) return 2
  return 3
}

function computeDaySharedFreeSlots(params) {
  var p = params || {}
  var dateStr = p.dateStr || ''
  var weekday = p.weekday || getIsoWeekday(dateStr)
  var mySchedule = p.mySchedule || null
  var partnerSchedule = p.partnerSchedule || null
  var stMap = (p.sectionTimes && typeof p.sectionTimes === 'object')
    ? p.sectionTimes
    : ((mySchedule && mySchedule.sectionTimes) || build.SECTION_TIMES)

  if (!weekday || weekday < 1 || weekday > 7) {
    return { slots: [], text: '' }
  }

  var occupied = {}
  if (mySchedule) {
    var myStart = mySchedule.startDate || ''
    var myTotal = mySchedule.totalWeeks || 19
    var myWeek = (typeof p.myWeek === 'number') ? p.myWeek : (myStart ? getRawWeekOfDate(dateStr, myStart) : 0)
    if (myWeek >= 1 && myWeek <= myTotal) {
      collectSectionOccupancy(mySchedule, myWeek, weekday, occupied)
    }
  }
  if (partnerSchedule) {
    var pSem = partnerSchedule.semester || {}
    var pStart = pSem.startDate || (mySchedule && mySchedule.startDate) || ''
    var pTotal = pSem.totalWeeks || 19
    var pWeek = (typeof p.partnerWeek === 'number') ? p.partnerWeek : (pStart ? getRawWeekOfDate(dateStr, pStart) : 0)
    if (pWeek >= 1 && pWeek <= pTotal) {
      collectSectionOccupancy(partnerSchedule, pWeek, weekday, occupied)
    }
  }

  var slots = []
  var curStart = 0
  var curEnd = 0
  var sec

  function flushBlock() {
    if (!curStart) return
    var stPair = stMap[curStart] || build.SECTION_TIMES[curStart]
    var enPair = stMap[curEnd] || build.SECTION_TIMES[curEnd]
    var tStart = (stPair && stPair[0]) ? stPair[0] : ''
    var tEnd = (enPair && enPair[1]) ? enPair[1] : ''
    var label = (curStart === curEnd) ? ('第' + curStart + '节') : (curStart + '-' + curEnd + '节')
    var timeRange = (tStart && tEnd) ? (tStart + '-' + tEnd) : ''
    slots.push({
      sectionStart: curStart,
      sectionEnd: curEnd,
      label: label,
      timeRange: timeRange,
    })
    curStart = 0
    curEnd = 0
  }

  for (sec = 1; sec <= 10; sec++) {
    if (!occupied[sec]) {
      if (!curStart) {
        curStart = sec
        curEnd = sec
      } else if (sectionGroupId(sec) === sectionGroupId(curEnd)) {
        curEnd = sec
      } else {
        flushBlock()
        curStart = sec
        curEnd = sec
      }
    } else {
      flushBlock()
    }
  }
  flushBlock()

  var parts = []
  var k
  for (k = 0; k < slots.length; k++) {
    parts.push(slots[k].timeRange ? (slots[k].label + ' ' + slots[k].timeRange) : slots[k].label)
  }
  return {
    slots: slots,
    text: parts.join(' · '),
  }
}

function computeWeekSharedFreeSlots(weekDaysOrOpts, myScheduleArg, partnerScheduleArg, rowHArg) {
  var weekDays, mySchedule, partnerSchedule, rowH, myWeekOverride, partnerWeekOverride
  if (weekDaysOrOpts && !Array.isArray(weekDaysOrOpts) && typeof weekDaysOrOpts === 'object') {
    weekDays = weekDaysOrOpts.weekDays || []
    mySchedule = weekDaysOrOpts.mySchedule || null
    partnerSchedule = weekDaysOrOpts.partnerSchedule || null
    rowH = weekDaysOrOpts.rowH || 100
    myWeekOverride = weekDaysOrOpts.myWeek
    partnerWeekOverride = weekDaysOrOpts.partnerWeek
  } else {
    weekDays = Array.isArray(weekDaysOrOpts) ? weekDaysOrOpts : []
    mySchedule = myScheduleArg || null
    partnerSchedule = partnerScheduleArg || null
    rowH = rowHArg || 100
  }

  var freeMap = [[], [], [], [], [], [], []]
  var d, k
  for (d = 0; d < 7; d++) {
    var entry = weekDays[d]
    var dateStr = ''
    if (typeof entry === 'string') {
      dateStr = entry
    } else if (entry && typeof entry === 'object') {
      dateStr = entry.dateStr || ''
    }
    var dayRes = computeDaySharedFreeSlots({
      dateStr: dateStr,
      weekday: d + 1,
      mySchedule: mySchedule,
      partnerSchedule: partnerSchedule,
      myWeek: myWeekOverride,
      partnerWeek: partnerWeekOverride,
    })
    for (k = 0; k < dayRes.slots.length; k++) {
      var sl = dayRes.slots[k]
      freeMap[d].push({
        sectionStart: sl.sectionStart,
        sectionEnd: sl.sectionEnd,
        label: sl.label,
        timeRange: sl.timeRange,
        top: (sl.sectionStart - 1) * rowH,
        height: (sl.sectionEnd - sl.sectionStart + 1) * rowH - 4,
      })
    }
  }
  return freeMap
}

function formatRemainMin(m) {
  var mins = Math.max(0, parseInt(m, 10) || 0)
  if (mins >= 60) {
    var h = Math.floor(mins / 60)
    var r = mins % 60
    return r > 0 ? (h + '小时' + r + '分') : (h + '小时')
  }
  return mins + '分钟'
}

function buildDayTimeline(params) {
  var p = params || {}
  var dateStr = p.dateStr || ''
  var todayStr = p.todayStr || ''
  var nowMinutes = (typeof p.nowMinutes === 'number' && !isNaN(p.nowMinutes)) ? p.nowMinutes : -1
  var mySchedule = p.mySchedule || null
  var exams = Array.isArray(p.exams) ? p.exams : []
  var tempEvents = Array.isArray(p.tempEvents) ? p.tempEvents : []
  var reserveEvents = Array.isArray(p.reserveEvents) ? p.reserveEvents : []
  var compareMode = !!p.compareMode
  var partnerSchedule = p.partnerSchedule || null
  var myPalette = (Array.isArray(p.myPalette) && p.myPalette.length > 0) ? p.myPalette : DEFAULT_PALETTE

  var weekday = getIsoWeekday(dateStr)
  var myStartDate = (mySchedule && mySchedule.startDate) || ''
  var myTotalWeeks = (mySchedule && mySchedule.totalWeeks) || 19
  var myRawWeek = (dateStr && myStartDate) ? getRawWeekOfDate(dateStr, myStartDate) : 0

  var nodes = []
  var unplacedExams = []
  var meTimedWindows = []
  var seenCourse = {}
  var i

  // 1. 我的固定课程
  if (mySchedule && weekday >= 1 && myRawWeek >= 1 && myRawWeek <= myTotalWeeks) {
    var myCourses = Array.isArray(mySchedule.courses) ? mySchedule.courses : []
    var mySt = mySchedule.sectionTimes || build.SECTION_TIMES
    for (i = 0; i < myCourses.length; i++) {
      var c = myCourses[i]
      if (!c || c.day !== weekday) continue
      if (!Array.isArray(c.weeks) || c.weeks.indexOf(myRawWeek) < 0) continue
      var range = resolveCourseRange(c, mySt)
      if (!range) continue
      var ck = 'me|' + (c.name || '') + '|' + range.sectionStart + '|' + range.sectionEnd + '|' + (c.location || '')
      if (seenCourse[ck]) continue
      seenCourse[ck] = true
      var color = myPalette[colorIndexOf(c.name, myPalette.length)]
      var cNode = {
        kind: 'course',
        owner: 'me',
        ownerLabel: '我',
        title: c.name || '',
        location: c.location || '',
        teacher: c.teacher || '',
        teacherTitle: c.teacherTitle || '',
        type: c.type || '',
        weeksText: c.weeksText || '',
        sectionStart: range.sectionStart,
        sectionEnd: range.sectionEnd,
        sectionLabel: range.sectionStart === range.sectionEnd
          ? ('第' + range.sectionStart + '节')
          : (range.sectionStart + '-' + range.sectionEnd + '节'),
        startTime: range.startTime,
        endTime: range.endTime,
        timeText: range.startTime + '-' + range.endTime,
        startMin: range.startMin,
        endMin: range.endMin,
        color: color,
        isPrivate: false,
      }
      nodes.push(cNode)
      meTimedWindows.push({ startMin: range.startMin, endMin: range.endMin })
    }
  }

  // 2. 好友课程（仅比对模式开启且存在有效好友课表）
  var pRawWeek = 0
  if (compareMode && partnerSchedule && weekday >= 1) {
    var pSem = partnerSchedule.semester || {}
    var pStartDate = pSem.startDate || myStartDate
    var pTotalWeeks = pSem.totalWeeks || 19
    pRawWeek = (dateStr && pStartDate) ? getRawWeekOfDate(dateStr, pStartDate) : 0
    if (pRawWeek >= 1 && pRawWeek <= pTotalWeeks) {
      var pCourses = Array.isArray(partnerSchedule.courses) ? partnerSchedule.courses : []
      var seenPartner = {}
      for (i = 0; i < pCourses.length; i++) {
        var pc = pCourses[i]
        if (!pc || pc.day !== weekday) continue
        if (!Array.isArray(pc.weeks) || pc.weeks.indexOf(pRawWeek) < 0) continue
        var pRange = resolveCourseRange(pc, partnerSchedule.sectionTimes)
        if (!pRange) continue
        var pk = 'partner|' + (pc.name || '') + '|' + pRange.sectionStart + '|' + pRange.sectionEnd + '|' + (pc.location || '')
        if (seenPartner[pk]) continue
        seenPartner[pk] = true
        nodes.push({
          kind: 'course',
          owner: 'partner',
          ownerLabel: partnerSchedule.nickname || 'Ta',
          title: pc.name || '',
          location: pc.location || '',
          teacher: pc.teacher || '',
          teacherTitle: '',
          type: pc.type || '',
          weeksText: pc.weeksText || '',
          sectionStart: pRange.sectionStart,
          sectionEnd: pRange.sectionEnd,
          sectionLabel: pRange.sectionStart === pRange.sectionEnd
            ? ('第' + pRange.sectionStart + '节')
            : (pRange.sectionStart + '-' + pRange.sectionEnd + '节'),
          startTime: pRange.startTime,
          endTime: pRange.endTime,
          timeText: pRange.startTime + '-' + pRange.endTime,
          startMin: pRange.startMin,
          endMin: pRange.endMin,
          color: PARTNER_ACCENT,
          isPrivate: false,
        })
      }
    }
  }

  // 3. 当日考试
  for (i = 0; i < exams.length; i++) {
    var ex = exams[i]
    if (!ex || typeof ex !== 'object') continue
    var pt = parseExamTime(ex.time)
    var exDate = ex.date || pt.date
    if (!exDate || exDate !== dateStr) continue
    if (pt.startMin >= 0) {
      nodes.push({
        kind: 'exam',
        owner: 'me',
        ownerLabel: '考试',
        title: ex.courseName || '考试',
        examName: ex.examName || '',
        location: ex.location || '',
        teacher: ex.teacher || '',
        campus: ex.campus || '',
        startTime: pt.startTime,
        endTime: pt.endTime,
        timeText: pt.endTime ? (pt.startTime + '-' + pt.endTime) : pt.startTime,
        startMin: pt.startMin,
        endMin: pt.endMin,
        color: '#D97706',
        isPrivate: false,
      })
      meTimedWindows.push({ startMin: pt.startMin, endMin: pt.endMin })
    } else {
      unplacedExams.push({
        courseName: ex.courseName || '考试',
        examName: ex.examName || '',
        location: ex.location || '',
        teacher: ex.teacher || '',
        campus: ex.campus || '',
        rawTime: ex.time || '',
      })
    }
  }

  // 3.5 图书馆研习室/研讨室预约（已同步到本地的本人有效预约）
  for (i = 0; i < reserveEvents.length; i++) {
    var rv = reserveEvents[i]
    if (!rv || typeof rv !== 'object') continue
    var rvDate = rv.date || ''
    if (rvDate && rvDate !== dateStr) continue
    var rvStart = timeToMin(rv.startTime)
    if (rvStart < 0) continue
    var rvRawEnd = rv.endTime ? timeToMin(rv.endTime) : -1
    var rvHasEnd = rvRawEnd > rvStart
    var rvEnd = rvHasEnd ? rvRawEnd : rvStart
    var rvStatus = Number(rv.status) || 0
    var rvStartText = rv.startTime || minToTime(rvStart)
    var rvEndText = rvHasEnd ? (rv.endTime || minToTime(rvEnd)) : ''
    nodes.push({
      kind: 'reserve',
      id: rv.id || '',
      app: rv.app || '',
      itemId: Number(rv.itemId) || 0,
      date: rvDate || dateStr,
      owner: 'me',
      ownerLabel: '预约',
      title: rv.name || '研习室预约',
      name: rv.name || '研习室预约',
      groupLabel: rv.groupLabel || '',
      location: rv.groupLabel || '',
      status: rvStatus,
      statusLabel: rvStatus === 1 ? '使用中' : '待使用',
      signInModel: Number(rv.signInModel) || 0,
      isPrivate: false,
      startTime: rvStartText,
      endTime: rvEndText,
      timeText: rvEndText ? (rvStartText + '-' + rvEndText) : rvStartText,
      startMin: rvStart,
      endMin: rvEnd,
      color: '#0F766E',
    })
    if (rvHasEnd) meTimedWindows.push({ startMin: rvStart, endMin: rvEnd })
  }

  // 4. 我方私有临时安排（仅检测与我方课程/考试/预约的时间重叠）
  for (i = 0; i < tempEvents.length; i++) {
    var te = tempEvents[i]
    if (!te || typeof te !== 'object') continue
    var sMin = timeToMin(te.time)
    if (sMin < 0) continue
    var rawEndMin = te.endTime ? timeToMin(te.endTime) : -1
    var hasEnd = rawEndMin > sMin
    var eMin = hasEnd ? rawEndMin : sMin
    var hasOverlap = false
    var wi
    for (wi = 0; wi < meTimedWindows.length; wi++) {
      var w = meTimedWindows[wi]
      if (hasEnd) {
        if (w.endMin > w.startMin) {
          if (sMin < w.endMin && eMin > w.startMin) {
            hasOverlap = true
            break
          }
        } else if (sMin <= w.startMin && w.startMin < eMin) {
          hasOverlap = true
          break
        }
      } else if ((w.startMin <= sMin && sMin < w.endMin) || w.startMin === sMin) {
        hasOverlap = true
        break
      }
    }
    var tStr = minToTime(sMin)
    var endStr = hasEnd ? minToTime(eMin) : ''
    nodes.push({
      kind: 'temp',
      id: te.id || '',
      date: te.date || dateStr,
      time: tStr,
      owner: 'me',
      ownerLabel: '临时',
      title: te.title || '',
      location: te.location || '',
      note: te.note || '',
      done: !!te.done,
      isPrivate: true,
      hasOverlap: hasOverlap,
      overlapText: hasOverlap ? '时段重叠' : '',
      startTime: tStr,
      endTime: endStr,
      timeText: endStr ? (tStr + '-' + endStr) : tStr,
      startMin: sMin,
      endMin: eMin,
      color: '#475569',
      isRecurring: !!te.isRecurring,
      repeatLabel: te.repeatLabel || '',
      weekday: te.weekday || 0,
      startWeek: te.startWeek || 0,
      endWeek: te.endWeek || 0,
    })
  }

  // 5. 排序：startMin 升序 -> endMin 升序 -> 类型优先级（course -> exam -> reserve -> temp）
  var kindRank = { course: 0, exam: 1, reserve: 2, temp: 3 }
  nodes.sort(function (a, b) {
    if (a.startMin !== b.startMin) return a.startMin - b.startMin
    if (a.endMin !== b.endMin) return a.endMin - b.endMin
    return (kindRank[a.kind] || 9) - (kindRank[b.kind] || 9)
  })

  var clock = markTime(nodes, dateStr, todayStr, nowMinutes)

  // 7. 双人比对共同空闲摘要
  var sharedFreeSummary = null
  if (compareMode && partnerSchedule) {
    sharedFreeSummary = computeDaySharedFreeSlots({
      dateStr: dateStr,
      weekday: weekday,
      mySchedule: mySchedule,
      partnerSchedule: partnerSchedule,
    })
  }

  var unscheduledWeek = mySchedule
    ? filterUnscheduledForWeek(mySchedule.unscheduled, myRawWeek, myTotalWeeks)
    : { items: [], count: 0 }

  return {
    dateStr: dateStr,
    weekday: weekday,
    weekdayLabel: getWeekdayLabel(weekday),
    myRawWeek: myRawWeek,
    partnerRawWeek: pRawWeek,
    nodes: nodes,
    unplacedExams: unplacedExams,
    unscheduledWeek: unscheduledWeek,
    sharedFreeSummary: sharedFreeSummary,
    nowLineIndex: clock.nowLineIndex,
    hasOngoing: clock.hasOngoing,
  }
}

function markTime(nodes, dateStr, todayStr, nowMinutes) {
  var i
  // 6. 今日实时时间线标记与进行中节点状态（仅当天且存在节点时计算）
  var nowLineIndex = -1
  var hasOngoing = false
  var nextCourseMarked = false
  if (dateStr && dateStr === todayStr && nowMinutes >= 0 && nodes.length > 0) {
    var nowText = minToTime(nowMinutes)
    for (i = 0; i < nodes.length; i++) {
      var n = nodes[i]
      n.isNextUpcoming = false
      n.untilStartMin = 0
      n.untilStartLabel = ''
      var hasDuration = n.endMin > n.startMin
      if (hasDuration && n.startMin <= nowMinutes && nowMinutes < n.endMin) {
        n.timeStatus = 'ongoing'
        n.isOngoing = true
        n.isPast = false
        n.nowText = nowText
        n.remainMin = n.endMin - nowMinutes
        n.progressPct = Math.max(0, Math.min(100, Math.round(((nowMinutes - n.startMin) / (n.endMin - n.startMin)) * 100)))
        n.ongoingLabel = '此刻 ' + nowText + ' · 剩' + formatRemainMin(n.remainMin)
        hasOngoing = true
      } else if (hasDuration ? (n.endMin <= nowMinutes) : (n.startMin < nowMinutes)) {
        n.timeStatus = 'past'
        n.isOngoing = false
        n.isPast = true
      } else {
        n.timeStatus = 'upcoming'
        n.isOngoing = false
        n.isPast = false
        if (!nextCourseMarked && n.kind === 'course' && n.owner !== 'partner' && n.startMin > nowMinutes) {
          n.isNextUpcoming = true
          n.untilStartMin = n.startMin - nowMinutes
          n.untilStartLabel = '距上课还有 ' + formatRemainMin(n.untilStartMin)
          nextCourseMarked = true
        }
      }
    }
    if (!hasOngoing) {
      var insertIdx = nodes.length
      for (i = 0; i < nodes.length; i++) {
        if (nodes[i].startMin >= nowMinutes) {
          insertIdx = i
          break
        }
      }
      nodes.splice(insertIdx, 0, {
        kind: 'now', motionKey: 'clock',
        startMin: nowMinutes,
        endMin: nowMinutes,
        time: nowText,
        startTime: nowText,
        timeText: nowText,
        label: '此刻 ' + nowText,
      })
      nowLineIndex = insertIdx
    }
  }

  return { nowLineIndex: nowLineIndex, hasOngoing: hasOngoing }
}

function computeCountdownItems(countdowns, todayStr) {
  var list = Array.isArray(countdowns) ? countdowns : []
  var todayDt = parseLocalDate(todayStr)
  if (!todayDt) todayDt = parseLocalDate(formatLocalDate(new Date()))
  var todayUtc = Date.UTC(todayDt.getFullYear(), todayDt.getMonth(), todayDt.getDate())
  var items = []
  var i
  for (i = 0; i < list.length; i++) {
    var cd = list[i]
    if (!cd || typeof cd !== 'object') continue
    var dt = parseLocalDate(cd.targetDate)
    if (!dt) continue
    var targetUtc = Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate())
    var daysLeft = Math.round((targetUtc - todayUtc) / 86400000)
    var statusText
    if (daysLeft === 0) statusText = '就是今天'
    else if (daysLeft > 0) statusText = '还有 ' + daysLeft + ' 天'
    else statusText = '已过 ' + Math.abs(daysLeft) + ' 天'
    items.push({
      id: cd.id || '',
      title: cd.title || '',
      targetDate: cd.targetDate || '',
      daysLeft: daysLeft,
      statusText: statusText,
      isToday: daysLeft === 0,
      isPast: daysLeft < 0,
      isUrgent: daysLeft >= 0 && daysLeft <= 7,
    })
  }
  items.sort(function (a, b) {
    if (a.isPast !== b.isPast) return a.isPast ? 1 : -1
    if (!a.isPast) return a.daysLeft - b.daysLeft
    return b.daysLeft - a.daysLeft
  })
  return items
}

function termPrefix(key) {
  return 'term:' + (key || build.SEMESTER.yearText + '-' + build.SEMESTER.term) + '|'
}

function buildCourseSlotKey(c, termKey, legacy) {
  if (!c) return ''
  var prefix = termPrefix(termKey)
  if (c.isCustom) return prefix + 'custom|' + (c.customId || c.id)
  var parts = [c.name, c.day, c.sectionStart, c.sectionEnd, c.weeksText]
  if (!legacy) parts.unshift(c.courseCode, c.classNo)
  return prefix + (legacy ? 'legacy|' : 'course|') + parts.map(function (v) {
    var value = String(v || '').trim()
    return legacy ? value : encodeURIComponent(value)
  }).join('|')
}

// 仅对当前学期的基础课程应用整段调整，再按原周次拆出单次移动或停课。
function mergeCoursesWithUserEdits(baseCourses, customCourses, overrides, termKey, totalWeeks) {
  var ov = overrides || {}
  var result = [], changes = [], hidden = [], unresolved = []
  var base = Array.isArray(baseCourses) ? baseCourses : []
  var custom = Array.isArray(customCourses) ? customCourses : []
  var limit = totalWeeks || 0
  var legacyCounts = {}
  base.forEach(function (c) {
    var key = buildCourseSlotKey(c, termKey, true)
    legacyCounts[key] = (legacyCounts[key] || 0) + 1
  })
  base.concat(custom).forEach(function (c, index) {
    if (!c || (c.termKey && termKey && c.termKey !== termKey)) return
    var item = Object.assign({}, c)
    if (index >= base.length) {
      item.isCustom = true
      item.customId = c.id
    }
    var key = buildCourseSlotKey(item, termKey)
    var oldKey = buildCourseSlotKey(item, termKey, true)
    if (!ov[key] && ov[oldKey] && legacyCounts[oldKey] === 1) key = oldKey
    var rule = ov[key]
    if (rule && rule.hidden) {
      hidden.push(key)
      return
    }
    if (rule) {
      item.isOverridden = true
      ;['day','sectionStart','sectionEnd','location','weeksText','weeks'].forEach(function (k) {
        if (rule[k] !== undefined) item[k] = rule[k]
      })
    }
    item.origSlotKey = key
    var weeks = Array.isArray(item.weeks) ? item.weeks : []
    if (item.weeksText && (!weeks.length || weeks.some(function (w) { return typeof w !== 'number' }))) {
      weeks = build.parseWeeks(item.weeksText, limit)
    }
    item.weeks = []
    item.skippedWeeks = []
    weeks.forEach(function (week) {
      if (week < 1 || (limit && week > limit)) return
      var onceKey = key + '|once|' + week
      var change = ov[onceKey]
      if (!change) {
        item.weeks.push(week)
        return
      }
      var dest = change.weeks && change.weeks[0]
      var label = '第' + week + '周 · ' + item.name
      if (!change.hidden && dest && (!limit || dest <= limit)) {
        var move = Object.assign({}, item, {
          day: change.day !== undefined ? change.day : item.day,
          sectionStart: change.sectionStart !== undefined ? change.sectionStart : item.sectionStart,
          sectionEnd: change.sectionEnd !== undefined ? change.sectionEnd : item.sectionEnd,
          location: change.location !== undefined ? change.location : item.location,
          weeks: [dest], skippedWeeks: [], weeksText: dest + '周',
          onceKey: onceKey, sourceWeek: week, isOverridden: true,
        })
        result.push(move)
        label += ' → 第' + dest + '周 周' + '一二三四五六日'[move.day - 1] + ' ' + move.sectionStart + '–' + move.sectionEnd + '节'
      } else if (change.hidden) label += ' · 停课'
      else { item.weeks.push(week); return }
      item.skippedWeeks.push(week)
      changes.push({ key: onceKey, label: label })
    })
    if (item.weeks.length) result.push(item)
    else if (!item.skippedWeeks.length) unresolved.push(item)
  })
  return { courses: result, hiddenCount: hidden.length, hiddenKeys: hidden, changes: changes, unresolved: unresolved }
}

module.exports = {
  markTime: markTime,
  DEFAULT_PALETTE: DEFAULT_PALETTE,
  PARTNER_ACCENT: PARTNER_ACCENT,
  normalizeDigits: normalizeDigits,
  parseLocalDate: parseLocalDate,
  formatLocalDate: formatLocalDate,
  addDays: addDays,
  getIsoWeekday: getIsoWeekday,
  getWeekdayLabel: getWeekdayLabel,
  getRawWeekOfDate: getRawWeekOfDate,
  timeToMin: timeToMin,
  minToTime: minToTime,
  colorIndexOf: colorIndexOf,
  resolveScheduleTerm: resolveScheduleTerm,
  resolveCourseRange: resolveCourseRange,
  filterUnscheduledForWeek: filterUnscheduledForWeek,
  parseExamTime: parseExamTime,
  buildDayTimeline: buildDayTimeline,
  computeDaySharedFreeSlots: computeDaySharedFreeSlots,
  computeWeekSharedFreeSlots: computeWeekSharedFreeSlots,
  computeCountdownItems: computeCountdownItems,
  buildCourseSlotKey: buildCourseSlotKey,
  mergeCoursesWithUserEdits: mergeCoursesWithUserEdits,
}
