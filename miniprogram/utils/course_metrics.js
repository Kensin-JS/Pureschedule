// 参考 gdou-shiguang-tools/validator.py：只提示共享周次、星期和节次的冲突，不自动删课。
function conflicts(candidate, courses) {
  var hits = []
  courses.forEach(function (c) {
    if (candidate.day !== c.day || candidate.sectionStart > c.sectionEnd || c.sectionStart > candidate.sectionEnd) return
    var weeks = candidate.weeks.filter(function (w) { return c.weeks.indexOf(w) !== -1 })
    if (weeks.length) hits.push({ name: c.name, weeks: weeks,
      start: Math.max(candidate.sectionStart, c.sectionStart), end: Math.min(candidate.sectionEnd, c.sectionEnd) })
  })
  return hits
}

// 学时按课程逐条累加；空闲节次按去重后的占用格数计算。
function summarize(courses, totalWeeks) {
  var names = Object.create(null), occupied = Object.create(null)
  var hours = 0, sessions = 0, conflictsList = []
  var weeks = []
  for (var i = 0; i < totalWeeks; i++) weeks.push({ week: i + 1, hours: 0, free: 70 })
  courses.forEach(function (c) {
    c.weeks.forEach(function (w) {
      var row = weeks[w - 1]
      if (!row) return
      names[c.courseCode || c.name] = true
      sessions++
      for (var n = c.sectionStart; n <= Math.min(10, c.sectionEnd); n++) {
        var key = w + '/' + c.day + '/' + n
        if (!occupied[key]) row.free--
        else conflictsList.push('第' + w + '周 周' + '一二三四五六日'[c.day - 1] + ' 第' + n + '节 · ' + occupied[key] + ' / ' + c.name)
        occupied[key] = c.name
        hours++
        row.hours++
      }
    })
  })
  return { count: Object.keys(names).length, hours: hours, sessions: sessions,
    free: totalWeeks * 70 - Object.keys(occupied).length, weeks: weeks, conflicts: conflictsList }
}

module.exports = { conflicts: conflicts, summarize: summarize }
