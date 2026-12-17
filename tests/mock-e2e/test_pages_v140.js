'use strict'
var assert = require('assert')
var fs = require('fs')
var path = require('path')
var vm = require('vm')
var root = path.resolve(__dirname, '../../miniprogram/pages')
function load(name, extra) {
  var definition
  var context = { module: { exports: {} }, getApp: function () { return {} }, Page: function (p) { definition = p }, require: function () { return { getThemeById: function () { return {} } } },
    setTimeout: setTimeout, clearTimeout: clearTimeout, wx: extra || {}, console: console }
  vm.runInNewContext(fs.readFileSync(path.join(root, name, name + '.js'), 'utf8'), context)
  return definition
}
async function run() {
  var grades = load('grades'), calls = 0
  grades.data = {}; grades.setData = function (p) { Object.assign(this.data, p) }
  grades.applyFilter = function () { calls++ }
  grades.onKeywordInput({ detail: { value: 'A' } })
  grades.onKeywordInput({ detail: { value: 'AB' } })
  assert.strictEqual(calls, 0)
  await new Promise(function (resolve) { setTimeout(resolve, 180) })
  assert.strictEqual(calls, 1)
  assert.strictEqual(grades.data.keyword, 'AB')
  grades.onKeywordInput({ detail: { value: 'C' } })
  grades.onUnload()
  await new Promise(function (resolve) { setTimeout(resolve, 180) })
  assert.strictEqual(calls, 1)
  var wp = load('wallpaper', { hideLoading: function () {}, showToast: function () {} })
  wp.data = { exporting: false }; wp.setData = function (p) { Object.assign(this.data, p) }
  wp._sampleCache = { key: 'image|1|0', value: true }
  wp.sampleImageLuminance('image', 1, 0)
  assert.strictEqual(wp.data.isLightText, true)
  wp._exportCanvas = { width: 1440, height: 2560 }
  var canvas = wp._exportCanvas
  wp.finishExportError('test')
  assert.strictEqual(canvas.width, 1); assert.strictEqual(canvas.height, 1)
  wp.data.exporting = true
  wp.sampleImageLuminance('different', 1, 0)
  ;['grades', 'wallpaper', 'classroom', 'gxk'].forEach(function (name) {
    var css = fs.readFileSync(path.join(root, name, name + '.wxss'), 'utf8')
    assert.ok(css.indexOf('.motion-off') >= 0)
  })
  console.log('PASS v1.4 pages: search coalescing/unload, luminance cache, export mutex/release, motion preference')
}
run().catch(function (e) { console.error(e); process.exitCode = 1 })
