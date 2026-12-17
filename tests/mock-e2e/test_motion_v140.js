'use strict'
var assert = require('assert')
var fs = require('fs')
var path = require('path')
var root = path.resolve(__dirname, '../../miniprogram')
var store = {}, reads = 0
var previousWx = global.wx
global.wx = {
  getStorageSync: function (key) { reads++; return store[key] },
  setStorageSync: function (key, value) { store[key] = value }
}
var theme = require(path.join(root, 'utils/theme.js'))
theme.invalidateAppearanceCache()
var first = theme.getAppearance()
first.themeId = 'mutated'
assert.notStrictEqual(theme.getAppearance().themeId, 'mutated')
assert.strictEqual(reads, 1)
theme.saveAppearance({ weekAnim: 'off' })
assert.strictEqual(theme.getAppearance().weekAnim, 'off')
var updates = 0
var page = { data: {}, setData: function (patch) { updates++; Object.keys(patch).forEach(function (k) { page.data[k] = patch[k] }) } }
theme.applyPageTheme(page, 'today')
theme.applyPageTheme(page, 'today')
assert.strictEqual(updates, 1)
;['today', 'index', 'appearance'].forEach(function (name) {
  var css = fs.readFileSync(path.join(root, 'pages', name, name + '.wxss'), 'utf8')
  var markup = fs.readFileSync(path.join(root, 'pages', name, name + '.wxml'), 'utf8')
  assert.ok(css.indexOf('.motion-off') >= 0)
  assert.ok(markup.indexOf('motion-off') >= 0)
})
var markup = fs.readFileSync(path.join(root, 'pages/index/index.wxml'), 'utf8')
assert.ok(markup.indexOf('data-card="{{c}}"') < 0)
global.wx = previousWx
console.log('PASS v1.4 motion: cached defensive appearance, writes, unchanged theme, motion preference and compact event payload')
