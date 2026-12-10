'use strict'
/**
 * 测试：广告配置 utils/ad.js、激励视频解锁（含补偿凭证与无广告临时放行）、设置页与壁纸页接入检查
 */
const fs = require('fs')
const path = require('path')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')
const createWxStub = require('./lib/wxstub.js').createWxStub

const MINI_DIR = path.join(paths.PROJECT_ROOT, 'miniprogram')
const AD_FILE = path.join(MINI_DIR, 'utils', 'ad.js')

function flushMicrotasks() {
  return new Promise(function (resolve) { setTimeout(resolve, 0) })
}

async function run() {
  kit.out('=== 测试：广告模块与激励视频解锁流程 ===')

  kit.ok('A1 utils/ad.js 存在', fs.existsSync(AD_FILE), AD_FILE)
  const adSrc = fs.readFileSync(AD_FILE, 'utf8')
  const es6Hits = []
  if (/\b(let|const)\b/.test(adSrc)) es6Hits.push('let/const')
  if (/=>/.test(adSrc)) es6Hits.push('arrow')
  if (/`/.test(adSrc)) es6Hits.push('template-literal')
  kit.ok('A2 utils/ad.js 严格符合 ES5 语法', es6Hits.length === 0, 'hits=' + JSON.stringify(es6Hits))

  const prevWx = global.wx
  const wxStub = createWxStub()

  // 构建可控 RewardedVideoAd 桩
  let mockAdState = {
    instances: 0,
    destroyed: 0,
    shows: 0,
    loads: 0,
    onLoadCbs: [],
    onErrorCbs: [],
    onCloseCbs: [],
    offCounts: { load: 0, error: 0, close: 0 },
    showMode: 'resolve', // 'resolve' | 'reject_then_load_resolve' | 'reject_all'
  }
  function resetMockAd(mode) {
    mockAdState = {
      instances: 0,
      destroyed: 0,
      shows: 0,
      loads: 0,
      onLoadCbs: [],
      onErrorCbs: [],
      onCloseCbs: [],
      offCounts: { load: 0, error: 0, close: 0 },
      showMode: mode || 'resolve',
    }
  }

  let modalConfirm = true
  wxStub.showModal = function (o) {
    wxStub._calls.modal.push(o)
    if (o && typeof o.success === 'function') {
      o.success({ confirm: modalConfirm, cancel: !modalConfirm })
    }
  }
  wxStub.createRewardedVideoAd = function () {
    mockAdState.instances++
    return {
      onLoad: function (fn) { mockAdState.onLoadCbs.push(fn) },
      onError: function (fn) { mockAdState.onErrorCbs.push(fn) },
      onClose: function (fn) { mockAdState.onCloseCbs.push(fn) },
      offLoad: function () { mockAdState.offCounts.load++ },
      offError: function () { mockAdState.offCounts.error++ },
      offClose: function () { mockAdState.offCounts.close++ },
      destroy: function () { mockAdState.destroyed++ },
      load: function () {
        mockAdState.loads++
        if (mockAdState.showMode === 'reject_then_load_resolve') {
          return Promise.resolve()
        }
        return Promise.reject({ errCode: 1004, errMsg: 'no ad' })
      },
      show: function () {
        mockAdState.shows++
        if (mockAdState.showMode === 'resolve') {
          return Promise.resolve()
        }
        if (mockAdState.showMode === 'reject_then_load_resolve' && mockAdState.loads > 0) {
          return Promise.resolve()
        }
        return Promise.reject({ errCode: 1004, errMsg: 'no ad' })
      },
    }
  }

  global.wx = wxStub
  delete require.cache[require.resolve(AD_FILE)]
  const ad = require(AD_FILE)

  const MOCK_REWARDED_UNIT_ID = 'adunit-mock-rewarded-001'
  kit.ok('A3 广告位 ID 已脱敏占位且校验函数正常',
    typeof ad.BANNER_UNIT_ID === 'string'
      && typeof ad.WALLPAPER_REWARDED_UNIT_ID === 'string'
      && typeof ad.SUPPORT_REWARDED_UNIT_ID === 'string'
      && ad.isValidUnitId(MOCK_REWARDED_UNIT_ID) === true
      && ad.isValidUnitId('') === false
      && ad.isValidUnitId('invalid') === false,
    'banner=' + ad.BANNER_UNIT_ID + ' rewarded=' + ad.WALLPAPER_REWARDED_UNIT_ID + ' support=' + ad.SUPPORT_REWARDED_UNIT_ID)

  // 1) 用户取消说明弹窗：不展示广告、不触发导出
  resetMockAd('resolve')
  modalConfirm = false
  let proceeded = []
  let cancelled = 0
  const ctrl = ad.createRewardedController({ adUnitId: MOCK_REWARDED_UNIT_ID })
  ctrl.init()
  ctrl.requestUnlock({
    featureKey: 'wallpaper_export',
    onProceed: function (info) { proceeded.push(info) },
    onCancel: function () { cancelled++ },
  })
  kit.ok('A4 说明弹窗点取消时不拉起广告且不执行导出',
    mockAdState.instances === 1 && mockAdState.shows === 0 && proceeded.length === 0 && cancelled === 1,
    'shows=' + mockAdState.shows + ' cancelled=' + cancelled)

  // 2) 中途关闭视频（isEnded: false）：不触发导出、不发补偿凭证
  modalConfirm = true
  ctrl.requestUnlock({
    featureKey: 'wallpaper_export',
    onProceed: function (info) { proceeded.push(info) },
  })
  await flushMicrotasks()
  mockAdState.onCloseCbs[0]({ isEnded: false })
  kit.ok('A5 视频中途关闭时不放行且不发放补偿凭证',
    mockAdState.shows === 1 && proceeded.length === 0 && !ad.hasPendingCredit('wallpaper_export'),
    'proceeded=' + proceeded.length)

  // 3) 完整观看（isEnded: true）：触发导出并写入补偿凭证；再次点击跳过广告直接走补偿；消费后需重新看
  ctrl.requestUnlock({
    featureKey: 'wallpaper_export',
    onProceed: function (info) { proceeded.push(info) },
  })
  await flushMicrotasks()
  mockAdState.onCloseCbs[0]({ isEnded: true })
  kit.ok('A6 完整观看后立即回调导出并保留补偿凭证',
    proceeded.length === 1 && proceeded[0].source === 'rewarded' && ad.hasPendingCredit('wallpaper_export'),
    JSON.stringify(proceeded))

  ctrl.requestUnlock({
    featureKey: 'wallpaper_export',
    onProceed: function (info) { proceeded.push(info) },
  })
  kit.ok('A7 存在补偿凭证时再次点击直接放行不重看广告',
    proceeded.length === 2 && proceeded[1].source === 'credit' && mockAdState.shows === 2,
    'shows=' + mockAdState.shows + ' proceeded=' + JSON.stringify(proceeded))

  ad.consumePendingCredit('wallpaper_export')
  kit.ok('A8 保存成功后消费补偿凭证', !ad.hasPendingCredit('wallpaper_export'), '')

  // 4) show 失败 -> load 重试成功后再关闭完成
  ctrl.destroy()
  resetMockAd('reject_then_load_resolve')
  proceeded = []
  const ctrlRetry = ad.createRewardedController({ adUnitId: MOCK_REWARDED_UNIT_ID })
  ctrlRetry.init()
  ctrlRetry.requestUnlock({
    featureKey: 'wallpaper_export',
    onProceed: function (info) { proceeded.push(info) },
  })
  await flushMicrotasks()
  mockAdState.onCloseCbs[0]({ isEnded: true })
  kit.ok('A9 首次 show 失败后自动 load 重试并正常展示完成',
    mockAdState.loads === 1 && mockAdState.shows === 2 && proceeded.length === 1 && proceeded[0].source === 'rewarded',
    'loads=' + mockAdState.loads + ' shows=' + mockAdState.shows)
  ad.consumePendingCredit('wallpaper_export')
  ctrlRetry.destroy()

  // 5) 无可用广告（1004 / show + load 均失败）：临时放行
  resetMockAd('reject_all')
  proceeded = []
  const ctrlNoAd = ad.createRewardedController({ adUnitId: MOCK_REWARDED_UNIT_ID })
  ctrlNoAd.init()
  ctrlNoAd.requestUnlock({
    featureKey: 'wallpaper_export',
    onProceed: function (info) { proceeded.push(info) },
  })
  await flushMicrotasks()
  kit.ok('A10 无合适广告（show 与 load 均失败）时临时放行导出',
    mockAdState.loads === 1 && proceeded.length === 1 && proceeded[0].source === 'fallback',
    JSON.stringify(proceeded))
  ctrlNoAd.destroy()
  kit.ok('A11 destroy 正确解绑监听并销毁实例',
    mockAdState.destroyed === 1 && mockAdState.offCounts.load === 1 && mockAdState.offCounts.error === 1 && mockAdState.offCounts.close === 1,
    JSON.stringify(mockAdState.offCounts))

  // 6) 低版本基础库无 createRewardedVideoAd 时也临时放行
  const prevCreate = wxStub.createRewardedVideoAd
  wxStub.createRewardedVideoAd = undefined
  proceeded = []
  const ctrlLowSdk = ad.createRewardedController({ adUnitId: MOCK_REWARDED_UNIT_ID })
  ctrlLowSdk.init()
  ctrlLowSdk.requestUnlock({
    featureKey: 'wallpaper_export',
    onProceed: function (info) { proceeded.push(info) },
  })
  kit.ok('A12 不支持激励视频 API 时临时放行导出',
    proceeded.length === 1 && proceeded[0].source === 'fallback' && proceeded[0].reason === 'unsupported',
    JSON.stringify(proceeded))
  wxStub.createRewardedVideoAd = prevCreate
  ctrlLowSdk.destroy()

  // 7) 静态结构检查：settings / about / wallpaper
  const settingsWxml = fs.readFileSync(path.join(MINI_DIR, 'pages', 'settings', 'settings.wxml'), 'utf8')
  const settingsJs = fs.readFileSync(path.join(MINI_DIR, 'pages', 'settings', 'settings.js'), 'utf8')
  const aboutWxml = fs.readFileSync(path.join(MINI_DIR, 'pages', 'about', 'about.wxml'), 'utf8')
  const aboutJs = fs.readFileSync(path.join(MINI_DIR, 'pages', 'about', 'about.js'), 'utf8')
  const wallpaperJs = fs.readFileSync(path.join(MINI_DIR, 'pages', 'wallpaper', 'wallpaper.js'), 'utf8')

  kit.ok('A13 设置页在关于下方包含广告说明卡片及合规 Banner 组件',
    settingsWxml.indexOf('ad-note-card') >= 0
      && settingsWxml.indexOf('支持开发者') >= 0
      && settingsWxml.indexOf('ad-intervals="30"') >= 0
      && settingsWxml.indexOf('bindload="onBannerAdLoad"') >= 0
      && settingsWxml.indexOf('binderror="onBannerAdError"') >= 0
      && settingsJs.indexOf('onBannerAdLoad') >= 0
      && settingsJs.indexOf('onBannerAdError') >= 0,
    '')
  kit.ok('A14 关于页已同步更新“无广告”旧描述并接入支持开发者激励视频',
    aboutWxml.indexOf('无广告') === -1
      && aboutWxml.indexOf('不加开屏广告') >= 0
      && aboutWxml.indexOf('bindtap="onWatchSupportAd"') >= 0
      && aboutJs.indexOf("require('../../utils/ad.js')") >= 0
      && aboutJs.indexOf('SUPPORT_REWARDED_UNIT_ID') >= 0
      && aboutJs.indexOf('onUnload:') >= 0
      && aboutJs.indexOf('onWatchSupportAd:') >= 0
      && aboutJs.indexOf('this._rewardedAd = null') >= 0
      && !/\b(let|const)\b/.test(aboutJs)
      && !/=>/.test(aboutJs),
    '')
  kit.ok('A15 壁纸页已接入页面级激励视频与补偿凭证消费',
    wallpaperJs.indexOf("require('../../utils/ad.js')") >= 0
      && wallpaperJs.indexOf('onUnload:') >= 0
      && wallpaperJs.indexOf('requestUnlock(') >= 0
      && wallpaperJs.indexOf("consumePendingCredit('wallpaper_export')") >= 0,
    '')

  const clPath = path.join(MINI_DIR, 'utils', 'changelog.js')
  delete require.cache[require.resolve(clPath)]
  const clMod = require(clPath)
  const v110 = clMod.CHANGELOG.find(function (x) { return x && x.version === 'v1.1.0' })
  const v109 = clMod.CHANGELOG.find(function (x) { return x && x.version === 'v1.0.9' })
  const v108 = clMod.CHANGELOG.find(function (x) { return x && x.version === 'v1.0.8' })
  kit.ok('A16 changelog.js 版本号与 CHANGELOG 首位一致且保留历史版本记录',
    typeof clMod.APP_VERSION === 'string'
      && clMod.VERSION_TAG === ('v' + clMod.APP_VERSION)
      && Array.isArray(clMod.CHANGELOG)
      && clMod.CHANGELOG.length > 0
      && clMod.CHANGELOG[0].version === clMod.VERSION_TAG
      && clMod.CHANGELOG[0].tag === '当前版本'
      && !!v110
      && !!v109 && v109.tag === ''
      && !!v108 && v108.tag === '',
    'APP_VERSION=' + clMod.APP_VERSION + ' top=' + (clMod.CHANGELOG && clMod.CHANGELOG[0] && clMod.CHANGELOG[0].version))

  global.wx = prevWx
  kit.finish('广告模块与解锁流程')
}

run().catch(function (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})
