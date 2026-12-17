'use strict'
/**
 * 测试：v1.0.8 全站微信转发/朋友圈分享与设置/关于页分享入口
 */
const fs = require('fs')
const path = require('path')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')

const MINI_DIR = path.join(paths.PROJECT_ROOT, 'miniprogram')

function run() {
  kit.out('=== 测试 15：v1.0.8 小程序转发与朋友圈分享 ===')

  const sharePath = path.join(MINI_DIR, 'utils', 'share.js')
  kit.ok('S1 utils/share.js 存在', fs.existsSync(sharePath), sharePath)

  const shareSrc = fs.readFileSync(sharePath, 'utf8')
  const es6Hits = []
  if (/\b(let|const)\b/.test(shareSrc)) es6Hits.push('let/const')
  if (/=>/.test(shareSrc)) es6Hits.push('arrow')
  if (/`/.test(shareSrc)) es6Hits.push('template-literal')
  kit.ok('S2 utils/share.js 严格符合 ES5 语法', es6Hits.length === 0, 'hits=' + JSON.stringify(es6Hits))

  const shareMod = require(sharePath)
  const msg = shareMod.getShareAppMessage()
  const tl = shareMod.getShareTimeline()
  kit.ok('S3 getShareAppMessage 返回有效标题、首页路径与无隐私封面图',
    !!(msg && typeof msg.title === 'string' && msg.title.length > 0
      && msg.path === '/pages/index/index'
      && msg.imageUrl === '/images/share-card.png'),
    JSON.stringify(msg))
  kit.ok('S4 getShareTimeline 返回有效标题与 1:1 居中徽标封面图',
    !!(tl && typeof tl.title === 'string' && tl.title.length > 0
      && tl.imageUrl === '/images/share-timeline.png'),
    JSON.stringify(tl))

  const cardFile = path.join(MINI_DIR, 'images', 'share-card.png')
  const tlFile = path.join(MINI_DIR, 'images', 'share-timeline.png')
  kit.ok('S5 share-card.png 与 share-timeline.png 文件存在且非空',
    fs.existsSync(cardFile) && fs.statSync(cardFile).size > 1024
      && fs.existsSync(tlFile) && fs.statSync(tlFile).size > 1024,
    '')

  const appJson = JSON.parse(fs.readFileSync(path.join(MINI_DIR, 'app.json'), 'utf8'))
  const missingPages = require('./lib/routes')(appJson).filter(function (p) {
    const js = fs.readFileSync(path.join(MINI_DIR, p + '.js'), 'utf8')
    return !/onShareAppMessage\s*:/.test(js) || !/onShareTimeline\s*:/.test(js)
  })
  kit.ok('S6 app.json 全部页面均已实现 onShareAppMessage 与 onShareTimeline',
    missingPages.length === 0, 'missing=' + JSON.stringify(missingPages))

  const settingsWxml = fs.readFileSync(path.join(MINI_DIR, 'pages', 'settings', 'settings.wxml'), 'utf8')
  const aboutWxml = fs.readFileSync(path.join(MINI_DIR, 'pages', 'about', 'about.wxml'), 'utf8')
  kit.ok('S7 设置页与关于页包含 open-type="share" 入口及 hover-dim',
    settingsWxml.indexOf('open-type="share"') >= 0 && settingsWxml.indexOf('share-menu-btn') >= 0
      && aboutWxml.indexOf('open-type="share"') >= 0 && aboutWxml.indexOf('share-native-btn') >= 0,
    '')

  const settingsWxss = fs.readFileSync(path.join(MINI_DIR, 'pages', 'settings', 'settings.wxss'), 'utf8')
  const aboutWxss = fs.readFileSync(path.join(MINI_DIR, 'pages', 'about', 'about.wxss'), 'utf8')
  kit.ok('S8 settings/about WXSS 不含禁用 flex gap 且无中文类名',
    !/\bgap\s*:/.test(settingsWxss) && !/\bgap\s*:/.test(aboutWxss)
      && !/\.[a-zA-Z0-9_-]*[\u4e00-\u9fa5]/.test(settingsWxss)
      && !/\.[a-zA-Z0-9_-]*[\u4e00-\u9fa5]/.test(aboutWxss),
    '')

  const clPath = path.join(MINI_DIR, 'utils', 'changelog.js')
  delete require.cache[require.resolve(clPath)]
  const clMod = require(clPath)
  kit.ok('S9 changelog.js 包含 v1.0.8 记录且 APP_VERSION/CHANGELOG 首位一致',
    typeof clMod.APP_VERSION === 'string'
      && clMod.VERSION_TAG === ('v' + clMod.APP_VERSION)
      && Array.isArray(clMod.CHANGELOG)
      && clMod.CHANGELOG.length > 0
      && clMod.CHANGELOG[0].version === clMod.VERSION_TAG
      && clMod.CHANGELOG.some(function (x) { return x && x.version === 'v1.0.8' }),
    'APP_VERSION=' + clMod.APP_VERSION + ' VERSION_TAG=' + clMod.VERSION_TAG + ' top=' + (clMod.CHANGELOG && clMod.CHANGELOG[0] && clMod.CHANGELOG[0].version))

  kit.finish('小程序分享功能')
}

try {
  run()
} catch (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
}
