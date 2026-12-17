'use strict'
/**
 * 测试：v1.0.7 全局主题配色与自定义背景（theme.js + appearance 页 + 工程规范静态检查）
 */
const fs = require('fs')
const path = require('path')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')
const createWxStub = require('./lib/wxstub.js').createWxStub

const THEME_FILE = path.join(paths.PROJECT_ROOT, 'miniprogram', 'utils', 'theme.js')
const APPEARANCE_JS = path.join(paths.PAGES_DIR, 'appearance', 'appearance.js')
const APPEARANCE_WXML = path.join(paths.PAGES_DIR, 'appearance', 'appearance.wxml')

function walkWxss(dir, list) {
  list = list || []
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  entries.forEach(function (e) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkWxss(p, list)
    else if (e.isFile() && path.extname(e.name) === '.wxss') list.push(p)
  })
  return list
}

async function run() {
  kit.out('=== 测试：全局主题配色与自定义背景 ===')

  const fsOps = { copied: [], unlinked: [] }
  const wxStub = createWxStub()
  wxStub.env = { USER_DATA_PATH: 'wxfile://usr' }
  wxStub.getFileSystemManager = function () {
    return {
      copyFile: function (o) {
        fsOps.copied.push({ src: o.srcPath, dest: o.destPath })
        if (typeof o.success === 'function') o.success({ errMsg: 'copyFile:ok' })
      },
      unlink: function (o) {
        fsOps.unlinked.push(o.filePath)
        if (typeof o.success === 'function') o.success({ errMsg: 'unlink:ok' })
      },
    }
  }

  const prevWx = global.wx
  global.wx = wxStub
  delete require.cache[require.resolve(THEME_FILE)]
  const theme = require(THEME_FILE)

  // ── 1. 预设完整性 ──
  const themes = theme.getThemePresets()
  const bgs = theme.getBgPresets()
  const hexRe = /^#[0-9A-Fa-f]{6}$/
  const allThemesValid = themes.length === 10 && themes.every(function (t) {
    return t.id && t.name
      && hexRe.test(t.primary)
      && hexRe.test(t.primaryDark)
      && hexRe.test(t.primaryContainer)
      && hexRe.test(t.onPrimaryContainer)
      && hexRe.test(t.pageBg)
      && hexRe.test(t.tintBg)
      && hexRe.test(t.border)
      && hexRe.test(t.todayBg)
      && Array.isArray(t.palette) && t.palette.length === 10
      && t.palette.every(function (c) { return hexRe.test(c) })
  })
  kit.ok('T1.1 10 套 MD3 主题预设字段与 10 色盘合法', allThemesValid, 'count=' + themes.length)

  const allBgsValid = bgs.length === 4 && bgs.every(function (b) {
    return b.id && b.name && typeof b.gradient === 'string' && b.gradient.indexOf('linear-gradient(') === 0
  })
  kit.ok('T1.2 4 套渐变背景预设合法', allBgsValid, 'count=' + bgs.length)

  // ── 2. 默认值、持久化与重置 ──
  const def = theme.getAppearance()
  kit.ok('T2.1 默认配置正确',
    def.themeId === 'ocean-blue'
      && def.customPrimary === '#2B6CB0'
      && def.bgType === 'none'
      && def.bgBlur === 2
      && def.bgScrim === 45
      && def.bgOpacity === 100
      && def.bgScope === 'all'
      && def.weekAnim === 'light',
    JSON.stringify(def))

  const saved = theme.saveAppearance({ themeId: 'forest-mint', bgType: 'gradient', bgPresetId: 'aurora-mist', bgScrim: 60, bgOpacity: 75, bgScope: 'index', weekAnim: 'vivid' })
  const reloaded = theme.getAppearance()
  kit.ok('T2.2 saveAppearance / getAppearance 持久化到 appAppearance 键',
    saved.themeId === 'forest-mint'
      && reloaded.themeId === 'forest-mint'
      && reloaded.bgType === 'gradient'
      && reloaded.bgPresetId === 'aurora-mist'
      && reloaded.bgScrim === 60
      && reloaded.bgOpacity === 75
      && reloaded.bgScope === 'index'
      && reloaded.weekAnim === 'vivid'
      && !!wxStub._store[theme.APPEARANCE_KEY]
      && !wxStub._store.localData,
    JSON.stringify(reloaded))

  // 边界钳位与非法主题回退
  const clampedLow = theme.saveAppearance({ themeId: 'non-existent', bgBlur: 99, bgScrim: -5, bgOpacity: 5, weekAnim: 'invalid-mode' })
  const clampedHigh = theme.saveAppearance({ bgScrim: 120, bgOpacity: 150, weekAnim: 'off' })
  const offThemeData = theme.buildThemeData('index')
  kit.ok('T2.3 非法 themeId 回退 ocean-blue、blur/scrim/opacity 钳位且 weekAnim 仅接受 off/light/vivid',
    clampedLow.themeId === 'ocean-blue'
      && clampedLow.bgBlur === 12
      && clampedLow.bgScrim === 0
      && clampedLow.bgOpacity === 20
      && clampedLow.weekAnim === 'light'
      && clampedHigh.bgScrim === 85
      && clampedHigh.bgOpacity === 100
      && clampedHigh.weekAnim === 'off'
      && offThemeData.weekAnim === 'off',
    JSON.stringify(clampedLow) + ' | ' + JSON.stringify(clampedHigh))

  // ── 3. buildThemeData 与作用范围 ──
  theme.saveAppearance({ themeId: 'iris-violet', bgType: 'gradient', bgPresetId: 'sakura-dusk', bgScrim: 50, bgOpacity: 80, bgScope: 'index' })
  const idxData = theme.buildThemeData('index')
  const gradesData = theme.buildThemeData('grades')
  kit.ok('T3.1 bgScope="index" 时首页启用背景、透明度与半透明 surface，成绩页不启用',
    idxData.hasCustomBg === true
      && idxData.bgGradient.indexOf('linear-gradient(') === 0
      && idxData.bgGradStyle.indexOf('opacity:0.80;') >= 0
      && idxData.bgMediaOpacity === '0.80'
      && idxData.bgScrimOpacity === '0.17'
      && idxData.themeStyle.indexOf('--theme-surface:rgba(255,255,255,0.86)') >= 0
      && gradesData.hasCustomBg === false
      && gradesData.bgGradient === ''
      && gradesData.bgGradStyle === ''
      && gradesData.bgMediaOpacity === '0'
      && gradesData.themeStyle.indexOf('--theme-surface:#FFFFFF') >= 0,
    'idx=' + idxData.hasCustomBg + ' grades=' + gradesData.hasCustomBg + ' opacity=' + idxData.bgMediaOpacity + ' scrim=' + idxData.bgScrimOpacity)

  theme.saveAppearance({ bgScope: 'all' })
  const gradesAllData = theme.buildThemeData('grades')
  kit.ok('T3.2 bgScope="all" 时成绩页同步启用自定义背景',
    gradesAllData.hasCustomBg === true && gradesAllData.themeStyle.indexOf('--theme-surface:rgba(255,255,255,0.86)') >= 0,
    'hasCustomBg=' + gradesAllData.hasCustomBg)

  // ── 4. 相册图片持久化与旧文件清理 ──
  const savedImg1 = await theme.saveCustomBgTempFile('wxfile://tmp_12345.png')
  const imgData1 = theme.buildThemeData('index')
  kit.ok('T4.1 saveCustomBgTempFile 复制图片到 USER_DATA_PATH 并生成 blur/scale/opacity/scrim',
    savedImg1.indexOf('wxfile://usr/custom_bg_') === 0
      && savedImg1.slice(-4) === '.png'
      && fsOps.copied.length === 1
      && imgData1.hasCustomBg === true
      && imgData1.bgImage === savedImg1
      && imgData1.bgMediaOpacity === '0.80'
      && imgData1.bgImgStyle === 'filter:blur(12px);transform:scale(1.06);opacity:0.80;'
      && imgData1.bgScrimOpacity === '0.50',
    savedImg1 + ' | ' + imgData1.bgImgStyle + ' | ' + imgData1.bgScrimOpacity)

  // blur=0, scrim=0, opacity=100
  theme.saveAppearance({ bgBlur: 0, bgScrim: 0, bgOpacity: 100 })
  const imgData0 = theme.buildThemeData('index')
  kit.ok('T4.2 bgBlur=0/bgScrim=0/bgOpacity=100 时 transform:scale(1) 且 opacity:1.00 / bgScrimOpacity="0.00"',
    imgData0.bgImgStyle === 'filter:blur(0px);transform:scale(1);opacity:1.00;'
      && imgData0.bgMediaOpacity === '1.00'
      && imgData0.bgScrimOpacity === '0.00',
    imgData0.bgImgStyle + ' | ' + imgData0.bgScrimOpacity)

  // 再次选图应清理旧文件
  const savedImg2 = await theme.saveCustomBgTempFile('wxfile://tmp_67890.jpg')
  kit.ok('T4.3 替换背景图时清理前一张 custom_bg_ 文件',
    savedImg2 !== savedImg1 && fsOps.unlinked.indexOf(savedImg1) >= 0,
    'unlinked=' + JSON.stringify(fsOps.unlinked))

  // resetAppearance 清理图片并恢复默认
  const afterReset = theme.resetAppearance()
  kit.ok('T4.4 resetAppearance 清理当前背景图并恢复默认状态',
    afterReset.themeId === 'ocean-blue' && afterReset.bgType === 'none' && fsOps.unlinked.indexOf(savedImg2) >= 0,
    JSON.stringify(afterReset))

  // 安全守卫：不删除非 USER_DATA_PATH 路径
  const unlinkGuard = theme.removeCustomBgFile('/etc/passwd')
  kit.ok('T4.5 removeCustomBgFile 拒绝删除受管目录外路径', unlinkGuard === false, '')

  // applyPageTheme 返回主题对象并更新页面数据
  let appliedPatch = null
  const mockPage = { setData: function (d) { appliedPatch = d } }
  theme.saveAppearance({ themeId: 'sakura-rose' })
  const appliedTheme = theme.applyPageTheme(mockPage, 'index')
  kit.ok('T4.6 applyPageTheme 更新页面数据并返回选中主题调色板',
    appliedTheme.id === 'sakura-rose'
      && Array.isArray(appliedTheme.palette) && appliedTheme.palette.length === 10
      && appliedPatch && appliedPatch.themeId === 'sakura-rose',
    appliedTheme.id)

  // ── 4b. 自定义配色方案与色彩辅助函数 ──
  const normShort = theme.normalizeHex('abc', '#2B6CB0')
  const normFull = theme.normalizeHex(' #0d9488 ', '#2B6CB0')
  const normInvalid = theme.normalizeHex('#ZZZZZZ', '#2B6CB0')
  kit.ok('T4.7 normalizeHex 规范化 #RGB / #RRGGBB 与非法回退',
    normShort === '#AABBCC' && normFull === '#0D9488' && normInvalid === '#2B6CB0',
    normShort + ' | ' + normFull + ' | ' + normInvalid)

  const hslSample = theme.hexToHsl('#16A34A')
  const roundTripHex = theme.hslToHex(hslSample.h, hslSample.s, hslSample.l)
  const rgbOrig = theme.hexToRgb('#16A34A')
  const rgbRound = theme.hexToRgb(roundTripHex)
  const channelDiff = Math.max(
    Math.abs(rgbOrig.r - rgbRound.r),
    Math.abs(rgbOrig.g - rgbRound.g),
    Math.abs(rgbOrig.b - rgbRound.b)
  )
  kit.ok('T4.8 hexToHsl / hslToHex 往返转换误差在整数舍入范围内 (<=3)',
    hslSample.h >= 0 && hslSample.h < 360 && channelDiff <= 3,
    JSON.stringify(hslSample) + ' -> ' + roundTripHex + ' diff=' + channelDiff)

  const customBuilt = theme.buildCustomTheme('#DB2777')
  const customValid = customBuilt.id === 'custom'
    && customBuilt.name === '自定义配色'
    && customBuilt.primary === '#DB2777'
    && hexRe.test(customBuilt.primaryDark)
    && hexRe.test(customBuilt.primaryContainer)
    && hexRe.test(customBuilt.onPrimaryContainer)
    && hexRe.test(customBuilt.accent)
    && hexRe.test(customBuilt.pageBg)
    && hexRe.test(customBuilt.tintBg)
    && hexRe.test(customBuilt.border)
    && hexRe.test(customBuilt.todayBg)
    && Array.isArray(customBuilt.palette) && customBuilt.palette.length === 10
    && customBuilt.palette.every(function (c) { return hexRe.test(c) })
  kit.ok('T4.9 buildCustomTheme 动态生成完整 MD3 tokens 与 10 色盘',
    customValid && Array.isArray(theme.CUSTOM_QUICK_COLORS) && theme.CUSTOM_QUICK_COLORS.length >= 10,
    customBuilt.primary + ' palette[0]=' + customBuilt.palette[0])

  theme.saveAppearance({ themeId: 'custom', customPrimary: '#9333EA' })
  let customPatch = null
  const customPage = { setData: function (d) { customPatch = d } }
  const appliedCustom = theme.applyPageTheme(customPage, 'index')
  kit.ok('T4.10 themeId="custom" 时 applyPageTheme 生效自定义主色与调色板',
    appliedCustom.id === 'custom'
      && appliedCustom.primary === '#9333EA'
      && customPatch && customPatch.themeId === 'custom'
      && customPatch.themeStyle.indexOf('--theme-primary:#9333EA') >= 0,
    appliedCustom.primary)

  if (prevWx === undefined) delete global.wx
  else global.wx = prevWx

  // ── 5. 静态规范与工程红线校验 ──
  const strictEs5Files = [
    THEME_FILE,
    APPEARANCE_JS,
    path.join(paths.PAGES_DIR, 'settings', 'settings.js'),
    path.join(paths.PROJECT_ROOT, 'miniprogram', 'utils', 'changelog.js'),
  ]
  const es5Violations = []
  strictEs5Files.forEach(function (f) {
    const s = fs.readFileSync(f, 'utf8')
    if (/\b(const|let)\s+/.test(s) || /=>/.test(s) || /`/.test(s)) {
      es5Violations.push(path.basename(f))
    }
  })
  kit.ok('T5.1 theme.js / appearance.js / settings.js / changelog.js 严格 ES5',
    es5Violations.length === 0, JSON.stringify(es5Violations))

  const allWxss = walkWxss(path.join(paths.PROJECT_ROOT, 'miniprogram'))
  const gapHits = []
  const cnClassHits = []
  allWxss.forEach(function (f) {
    const s = fs.readFileSync(f, 'utf8')
    if (/(?:^|[^\w-])gap\s*:/m.test(s)) gapHits.push(path.basename(f))
    if (/\.[\u4e00-\u9fa5]/.test(s)) cnClassHits.push(path.basename(f))
  })
  kit.ok('T5.2 全部 miniprogram .wxss 无 flex gap 且无中文类名',
    gapHits.length === 0 && cnClassHits.length === 0,
    'gap=' + JSON.stringify(gapHits) + ' cn=' + JSON.stringify(cnClassHits))

  const appJson = JSON.parse(fs.readFileSync(path.join(paths.PROJECT_ROOT, 'miniprogram', 'app.json'), 'utf8'))
  kit.ok('T5.3 app.json 已注册 pages/appearance/appearance',
    Array.isArray(appJson.pages) && require('./lib/routes')(appJson).indexOf('pages/appearance/appearance') >= 0, '')

  const clPath = path.join(paths.PROJECT_ROOT, 'miniprogram', 'utils', 'changelog.js')
  const clSrc = fs.readFileSync(clPath, 'utf8')
  kit.ok('T5.4 changelog.js 包含主题与背景更新条目',
    clSrc.indexOf('主题与背景设置') >= 0
      && clSrc.indexOf('自定义配色') >= 0
      && clSrc.indexOf('自定义背景') >= 0,
    '')

  delete require.cache[require.resolve(clPath)]
  const clMod = require(clPath)
  kit.ok('T5.5 changelog.js 包含 v1.0.7 记录且 APP_VERSION/CHANGELOG 首位一致',
    typeof clMod.APP_VERSION === 'string'
      && clMod.VERSION_TAG === ('v' + clMod.APP_VERSION)
      && Array.isArray(clMod.CHANGELOG)
      && clMod.CHANGELOG.length > 0
      && clMod.CHANGELOG[0].version === clMod.VERSION_TAG
      && clMod.CHANGELOG.some(function (x) { return x && x.version === 'v1.0.7' }),
    'APP_VERSION=' + clMod.APP_VERSION + ' VERSION_TAG=' + clMod.VERSION_TAG + ' top=' + (clMod.CHANGELOG && clMod.CHANGELOG[0] && clMod.CHANGELOG[0].version))

  const apWxml = fs.readFileSync(APPEARANCE_WXML, 'utf8')
  kit.ok('T5.6 appearance.wxml 存在实时预览、主题网格、自定义配色与透明度控件',
    apWxml.indexOf('onSelectTheme') >= 0
      && apWxml.indexOf('onChooseImage') >= 0
      && apWxml.indexOf('onScopeChange') >= 0
      && apWxml.indexOf('onOpacityChange') >= 0
      && apWxml.indexOf('onSelectQuickColor') >= 0
      && apWxml.indexOf('onHslChange') >= 0
      && apWxml.indexOf('onApplyHex') >= 0,
    '')

  kit.finish('主题配色与自定义背景')
}

run().catch(function (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})
