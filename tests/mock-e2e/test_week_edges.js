var kit = require('./lib/kit.js')
var util = require('../../miniprogram/utils/schedule_util.js')
var store = require('../../miniprogram/utils/local_store.js')
var data = {}, fail = false
global.wx = { getStorageSync: function (key) { return data[key] }, setStorageSync: function (key, value) { data[key] = value }, removeStorageSync: function (key) { if (fail) throw new Error('storage'); delete data[key] } }
kit.ok('裸单周无排课按总周数匹配', util.filterUnscheduledForWeek([{weeksText:'单周'}], 3, 19).count === 1 && util.filterUnscheduledForWeek([{weeksText:'单周'}], 4, 19).count === 0)
kit.ok('裸双周无排课按总周数匹配', util.filterUnscheduledForWeek([{weeksText:'双周'}], 4, 19).count === 1)
kit.ok('越界周次不退化为每周', util.filterUnscheduledForWeek([{weeksText:'21-25周'}], 3, 19).count === 0)
var course = {name:'test', day:1, sectionStart:3, sectionEnd:4, location:'广学楼', weeks:[1,2,3]}
var key = util.buildCourseSlotKey(course, 'term'), edits = {}
edits[key + '|once|1'] = { weeks:[4] }
edits[key + '|once|2'] = { hidden:true }
var merged = util.mergeCoursesWithUserEdits([course], [], edits, 'term', 19)
var moved = merged.courses.filter(function (item) { return item.sourceWeek === 1 })[0]
kit.ok('一次调课继承缺省字段', moved.day === 1 && moved.sectionStart === 3 && moved.sectionEnd === 4 && moved.location === '广学楼')
kit.ok('一次调课的停课列表独立', moved.skippedWeeks.length === 0 && merged.courses.filter(function (item) { return !item.sourceWeek })[0].skippedWeeks.length === 2)
data[store.RECURRING_EVENTS_KEY] = [{id:'r',title:'限周',weekday:1,time:'09:00',startWeek:1,endWeek:10}]
kit.ok('开学前限周日程不显示', store.getRecurringEventsForDate('2026-08-31', 0).length === 0 && store.getRecurringEventsForDate('2026-08-31', -1).length === 0)
;['clearAllCountdowns','clearAllCourseNotes','clearAllCustomCourses','clearAllCourseOverrides'].forEach(function (name) {
  var before = store.editVersion()
  kit.ok(name + '成功更新版本', store[name]() === true && store.editVersion() === before + 1)
  fail = true
  before = store.editVersion()
  kit.ok(name + '失败返回false不更新版本', store[name]() === false && store.editVersion() === before)
  fail = false
})
kit.finish('周次与清理边界')
