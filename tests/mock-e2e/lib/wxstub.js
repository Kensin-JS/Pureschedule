'use strict'
/**
 * 极简 wx 运行时 stub。
 * 语义尽量贴近真实微信：
 *  - getStorageSync 缺失键返回 ''（空串）
 *  - getStorageSync 每次返回反序列化后的新对象（真实 wx 每次重新反序列化）
 *  - setStorageSync 做 JSON 序列化（对象入、对象出）
 */
function createWxStub(opts) {
  opts = opts || {}
  const store = {}
  const calls = {
    toast: [], modal: [], nav: [], callFunction: 0, request: 0,
    chooseMessageFile: [], readFile: [],
    lastCallName: null, lastCallDataKeys: [],
  }
  const stub = {
    _store: store,
    _calls: calls,
    getStorageSync: function (k) {
      if (!Object.prototype.hasOwnProperty.call(store, k)) return ''
      return JSON.parse(JSON.stringify(store[k]))
    },
    setStorageSync: function (k, v) { store[k] = JSON.parse(JSON.stringify(v)) },
    removeStorageSync: function (k) { delete store[k] },
    showToast: function (o) { calls.toast.push(o) },
    showModal: function (o) {
      calls.modal.push(o)
      if (o && typeof o.success === 'function') o.success({ confirm: false, cancel: true })
    },
    showLoading: function () {}, hideLoading: function () {},
    navigateTo: function (o) { calls.nav.push(o); if (o && typeof o.fail === 'function') o.fail({ errMsg: 'navigateTo:fail mock' }) },
    redirectTo: function () {}, navigateBack: function () {}, reLaunch: function () {},
    nextTick: function (fn) { if (typeof fn === 'function') fn() },
    arrayBufferToBase64: function (buf) { return Buffer.from(buf).toString('base64') },
    request: function () { calls.request++; throw new Error('wx.request 不应在本组本地缓存测试中被调用') },
    setClipboardData: function () {}, stopPullDownRefresh: function () {},
    // ── 文件导入桩：chooseMessageFile / getFileSystemManager ──
    // 可配置：
    //   opts.chooseMessageFile：函数(o) 自行决定回调；或对象——成功结果 {tempFiles:[...]}，
    //                           或 {fail:true} 模拟失败；不配则默认模拟「用户取消」。
    //   opts.readFile：函数(o) 自行决定回调；或对象——成功结果 {data:'...'}，或 {fail:true}。
    chooseMessageFile: function (o) {
      calls.chooseMessageFile.push(o)
      const impl = opts.chooseMessageFile
      if (typeof impl === 'function') { impl(o); return }
      if (impl && impl.fail) { if (typeof o.fail === 'function') o.fail(impl); return }
      if (impl && typeof impl === 'object') { if (typeof o.success === 'function') o.success(impl); return }
      if (o && typeof o.fail === 'function') o.fail({ errMsg: 'chooseMessageFile:fail cancel' })
    },
    getFileSystemManager: function () {
      return {
        readFile: function (o) {
          calls.readFile.push(o)
          const impl = opts.readFile
          if (typeof impl === 'function') { impl(o); return }
          if (impl && impl.fail) { if (typeof o.fail === 'function') o.fail(impl); return }
          if (impl && typeof impl === 'object') { if (typeof o.success === 'function') o.success(impl); return }
          if (o && typeof o.fail === 'function') o.fail({ errMsg: 'readFile:fail' })
        },
      }
    },
    cloud: null,
  }
  if (typeof opts.callFunction === 'function') {
    stub.cloud = {
      callFunction: function (o) {
        calls.callFunction++
        calls.lastCallName = o.name
        // 只记录键名，不保留密码明文
        calls.lastCallDataKeys = Object.keys((o && o.data) || {})
        return opts.callFunction(o)
      },
    }
  }
  return stub
}

module.exports = { createWxStub: createWxStub }
