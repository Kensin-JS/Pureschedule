'use strict'
/**
 * v1.5.0 页面回归：考试页默认隐藏已结束考试，可展开/收起；空态与计数一致。
 * 全部离线，使用 lib/fixture_time.js 的 2026-12-14 时钟（由 run_all.js 统一预加载）。
 */
var fs = require('fs')
var path = require('path')
var kit = require('./lib/kit.js')
var paths = require('./lib/paths.js')

var storage = {}
global.wx = {
  getStorageSync: function (k) { return storage[k] },
  setStorageSync: function (k, v) { storage[k] = v },
  removeStorageSync: function (k) { delete storage[k] },
  showToast: function () {},
}
if (!global.getApp) global.getApp = function () { return { globalData: {} } }
var prevPage = global.Page
var pageDef
global.Page = function (p) { pageDef = p }
var examsPath = path.join(paths.PAGES_DIR, 'exams', 'exams.js')
delete require.cache[require.resolve(examsPath)]
try {
  require(examsPath)
} finally {
  if (prevPage) global.Page = prevPage
  else delete global.Page
}
pageDef.setData = function (obj) { Object.assign(this.data, obj) }

var sample = [
  { courseName: '昨日已结束', yearText: '2026-2027', term: '1', time: '2026-12-13(09:00-11:00)' },
  { courseName: '今日已结束', yearText: '2026-2027', term: '1', time: '2026-12-14(08:00-09:00)' },
  { courseName: '今日待考', yearText: '2026-2027', term: '1', time: '2026-12-14(14:00-16:00)' },
  { courseName: '未来待考', yearText: '2026-2027', term: '1', time: '2026-12-20(14:00-16:00)' },
  { courseName: '日期待定', yearText: '2026-2027', term: '1', time: '' },
]
pageDef.applyExamsData(sample, '')
kit.ok('E1 默认不展开已结束考试', pageDef.data.showPastExams === false && pageDef.data.rows.length === 3)
kit.ok('E2 已结束计数与总数正确', pageDef.data.pastCount === 2 && pageDef.data.totalCount === 5 && pageDef.data.upcomingCount === 2)
kit.ok('E3 默认列表不含已结束考试且保留日期待定',
  pageDef.data.rows.every(function (r) { return !r.past })
    && pageDef.data.rows.some(function (r) { return r.courseName === '日期待定' && r.status === '日期待定' }))
pageDef.onTogglePastExams()
kit.ok('E4 展开后包含全部考试', pageDef.data.showPastExams === true && pageDef.data.rows.length === 5
  && pageDef.data.rows.some(function (r) { return r.courseName === '昨日已结束' && r.past }))
pageDef.onTogglePastExams()
kit.ok('E5 再次收起回到默认隐藏', pageDef.data.showPastExams === false && pageDef.data.rows.length === 3)
var wxml = fs.readFileSync(path.join(paths.PAGES_DIR, 'exams', 'exams.wxml'), 'utf8')
kit.ok('E6 考试页模板提供展开入口与计数', wxml.indexOf('bindtap="onTogglePastExams"') >= 0
  && wxml.indexOf('exam-past-toggle') >= 0 && wxml.indexOf('pastCount') >= 0)
kit.finish('v1.5.0 考试页隐藏已结束考试')
