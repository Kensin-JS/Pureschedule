'use strict'
var fs = require('fs')
var path = require('path')
var kit = require('./lib/kit.js')
var sync = require('../../miniprogram/utils/sync.js')
var build = require('../../miniprogram/utils/build.js')
var store = require('../../miniprogram/utils/local_store.js')
var storage = {}
global.getApp = function () { return { globalData: {} } }
global.wx = {
  getStorageSync: function (k) { return storage[k] },
  setStorageSync: function (k, v) { storage[k] = v },
  removeStorageSync: function (k) { delete storage[k] },
  showToast: function () {},
}
function page(name) {
  var result
  global.Page = function (def) { result = def }
  require('../../miniprogram/pages/' + name + '/' + name + '.js')
  result.setData = function (obj) { Object.assign(this.data, obj) }
  return result
}
var settings = page('settings')
var electives = page('gxk')
function load(grade) {
  var schedule = build.buildSchedule([{ xqhmc: '湖光校区', zymc: '信息与计算科学', njmc: grade,
    kcmc: '测试课', sksj: '周一第1-2节{1-16周}', xnmc: build.CURRENT_TERM.xnmc, xqmc: build.CURRENT_TERM.xqmc }])
  var grades = build.buildGrades({ items: [
    { kcmc: '测试艺术', kch: 'a', kklxdm: '通识选修课', kcgsmc: '艺术类', cj: '59', xf: '2' },
    { kcmc: '测试科技', kch: 'b', kklxdm: '通识选修课', kcgsmc: '科技文明与海洋科学类', cj: '90', xf: '1' },
  ] })
  var gxk = build.buildGxk(grades)
  sync.saveLocalData({ schedule: schedule, grades: grades, gxk: gxk })
  sync.saveCreditProgress({ source: 'N255076', requiredTotal: 160, earnedTotal: 80 })
  settings.refreshAcademic()
  electives.applyGxkData(gxk, '')
}
load('2025级')
kit.ok('设置页显示年级与教务毕业进度', settings.data.academic.gradeText === '2025级' && settings.data.academic.grad.pct === 50)
kit.ok('设置页和公选页使用同一版本目标', settings.data.academic.gxk.target === '12.0' && electives.data.progress.gxkTarget === '12.0')
kit.ok('课程列表保留未通过记录，进度不计入', electives.data.stats.count === 2 && electives.data.stats.credit === '1.0')
kit.ok('按门数检查科技类，艺术类仍待补齐', electives.data.requirements.some(function (m) { return m.unit === '门' && m.done }) && electives.data.requirements.some(function (m) { return m.unit === '学分' && !m.done }))
store.saveGxkTargets({ totalTarget: 15 })
electives.refreshProgressOnly()
settings.refreshAcademic()
kit.ok('两页同时反映手动覆盖', electives.data.progress.gxkTarget === '15.0' && settings.data.academic.gxk.target === '15.0')
store.clearGxkTargets()
load('2024级')
kit.ok('切换年级后使用 2021 版要求', electives.data.ruleInfo && electives.data.ruleInfo.version === '2021' && electives.data.progress.gxkTarget === '10.0')
electives.applyGxkData({ courses: [] }, '')
kit.ok('还未修课时可见缺修模块', electives.data.requirements.length > 0 && electives.data.requirements.every(function (m) { return !m.done }))
electives.onOpenTargetModal()
kit.ok('目标弹层打开并读取本机已保存值', electives.data.showTargetModal === true && electives.data.formGxkTarget === '' && electives.data.formGradTarget === '')
electives.onGxkTargetInput({ detail: { value: '18' } })
electives.onGradTargetInput({ detail: { value: '170' } })
electives.onSaveTargets()
settings.refreshAcademic()
var savedTargets = store.loadGxkTargets()
kit.ok('公选页设置目标后保存到本机并同步到设置页', savedTargets.totalTarget === 18 && savedTargets.gradTotalTarget === 170 && electives.data.progress.gxkTarget === '18.0' && settings.data.academic.gxk.target === '18.0')
electives.onOpenTargetModal()
electives.onGxkTargetInput({ detail: { value: '' } })
electives.onGradTargetInput({ detail: { value: '' } })
electives.onSaveTargets()
settings.refreshAcademic()
kit.ok('清空目标后回到培养方案要求', store.loadGxkTargets().totalTarget === 0 && electives.data.progress.gxkTarget === '10.0' && settings.data.academic.gxk.target === '10.0')
var gxkWxml = fs.readFileSync(path.join(__dirname, '../../miniprogram/pages/gxk/gxk.wxml'), 'utf8')
kit.ok('公选页提供设置目标入口与两个输入框', gxkWxml.indexOf('bindtap="onOpenTargetModal"') >= 0 && gxkWxml.indexOf('bindinput="onGxkTargetInput"') >= 0 && gxkWxml.indexOf('bindinput="onGradTargetInput"') >= 0)
kit.ok('公选页保留修改培养方案入口并独立于目标弹层', gxkWxml.indexOf('bindtap="onOpenPlanModal"') >= 0 && gxkWxml.indexOf('bindtap="onSavePlan"') >= 0 && gxkWxml.indexOf('showPlanModal') >= 0)
electives.onOpenPlanModal()
kit.ok('修改方案弹层可打开', electives.data.showPlanModal === true)
electives.onClosePlanModal()
kit.ok('修改方案弹层可关闭', electives.data.showPlanModal === false)
sync.clearLocalData()
settings.refreshAcademic()
kit.ok('清缓存移除设置页学业信息', !settings.data.academic.hasData)
kit.finish('学业页面联测')
