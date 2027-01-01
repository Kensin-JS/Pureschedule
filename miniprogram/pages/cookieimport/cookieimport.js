// pages/cookieimport/cookieimport.js —— Cookie 导入同步：粘贴电脑浏览器的教务 Cookie，云函数跳过 CAS 直接抓取
//
// 链路：textarea 粘贴 Cookie → wx.cloud.callFunction({name:'getSchedule', data:{action:'syncCookie', cookie}})
//   → 云函数用该 Cookie 抓三端点并构建四类数据。结果处理与 login.js onLoginTap 同构：
//   code!==0 → 底部 statusText 显示 msg + 短 toast；
//   code===0 → isValidSchedule → sync.saveLocalData → toast → navigateBack。
//
// 隐私红线：Cookie 只存内存（data.cookie），成功/失败后都清空 textarea；不写 storage、不打 console。

var sync = require('../../utils/sync.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')

Page({
  data: {
    cookie: '',
    loading: false,
    statusText: '',
  },

  onUnload: function () {
    this._closed = true
    clearTimeout(this._backTimer)
  },

  onLoad: function (options) {
    theme.applyPageTheme(this, 'cookieimport')
    this._syncScope = (options && options.scope === 'full') ? 'full' : 'current'
  },

  onShow: function () {
    theme.applyPageTheme(this, 'cookieimport')
  },

  onCookieInput: function (e) {
    this.setData({ cookie: e.detail.value })
  },

  /** 开始同步：把粘贴的 Cookie 交给云函数 getSchedule 的 syncCookie 分支 */
  onSyncTap: function () {
    var that = this
    if (that.data.loading) return
    var cookie = that.data.cookie
    if (!cookie || !cookie.trim()) {
      wx.showToast({ title: '请粘贴 Cookie', icon: 'none' })
      return
    }
    if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.callFunction) {
      that.setData({ statusText: '云开发能力未初始化，暂时无法同步' })
      wx.showToast({ title: '无法同步', icon: 'none' })
      return
    }

    var scope = that._syncScope || 'current'
    that.setData({ loading: true, statusText: '正在用 Cookie 同步数据…' })
    var call
    var startEpoch = sync.getAccountEpoch()
    try {
      call = wx.cloud.callFunction({
        name: 'getSchedule',
        data: { action: 'syncCookie', cookie: cookie, scope: scope, skipGradeDetails: scope === 'current' },
      })
    } catch (e) {
      // Cookie 用完即清：调用失败也清空输入框，不留内存残留
      that.setData({ loading: false, cookie: '', statusText: '云函数调用失败，请稍后重试' })
      wx.showToast({ title: '同步失败', icon: 'none' })
      return
    }
    Promise.resolve(call).then(function (res) {
      if (that._closed) return
      if (startEpoch !== sync.getAccountEpoch()) {
        that.setData({ loading: false, cookie: '', statusText: '登录状态已更改，请重试' })
        return
      }
      var r = res && res.result
      that.setData({ loading: false, cookie: '' })
      if (!r || typeof r !== 'object') {
        that.setData({ statusText: '云函数未返回结果，请确认 getSchedule 已上传并部署' })
        wx.showToast({ title: '同步失败', icon: 'none' })
        return
      }
      if (r.code !== 0) {
        var msg = r.msg || '同步失败，请重试'
        that.setData({ statusText: msg })
        wx.showToast({ title: '同步失败', icon: 'none', duration: 3000 })
        return
      }
      return sync.saveManualResult(r, scope)
    }).then(function (saved) {
      if (saved === undefined) return
      if (!saved || !saved.ok) {
        that.setData({ statusText: (saved && saved.msg) || '同步失败，请重试' })
        wx.showToast({ title: (saved && saved.msg) || '数据不完整', icon: 'none' })
        return
      }
      var payload = saved.data
      var degraded = saved.degraded || {}
      var degradedGrades = !!degraded.grades
      var degradedExams = !!degraded.exams

      var parts = []
      if (degradedGrades) parts.push('成绩')
      if (degradedExams) parts.push('考试')
      var ticketFailed = saved.ticketSaved === false
      if (parts.length || ticketFailed) {
        var warnParts = []
        if (parts.length) {
          warnParts.push(parts.join('与') + '数据未同步（教务接口抓取失败）')
        }
        if (ticketFailed) {
          warnParts.push(saved.ticketMsg || '登录凭据未能写入本地存储，空教室和免密同步可能需要重新登录')
        }
        that.setData({
          statusText: '同步完成（' + that.fmtCount(payload) + '）；' + warnParts.join('；'),
        })
        wx.showToast({
          title: ticketFailed ? '凭据写入失败，请查空间' : '部分数据未同步',
          icon: 'none',
          duration: 3000,
        })
        clearTimeout(that._backTimer)
        that._backTimer = setTimeout(function () {
          if (that._closed) return
          wx.navigateBack({
            fail: function () {
              wx.switchTab({
                url: '/pages/index/index',
                fail: function () { wx.reLaunch({ url: '/pages/index/index' }) },
              })
            },
          })
        }, 1500)
        return
      }

      that.setData({ statusText: '同步完成（' + that.fmtCount(payload) + '）' })
      wx.showToast({ title: '同步完成', icon: 'success' })
      clearTimeout(that._backTimer)
      that._backTimer = setTimeout(function () {
        if (that._closed) return
        wx.navigateBack({
          fail: function () {
            wx.switchTab({
              url: '/pages/index/index',
              fail: function () { wx.reLaunch({ url: '/pages/index/index' }) },
            })
          },
        })
      }, 250)
    }).catch(function () {
      that.setData({ loading: false, cookie: '', statusText: '同步失败，请重试' })
      wx.showToast({ title: '同步失败，请重试', icon: 'none' })
    })
  },

  fmtCount: function (payload) {
    if (!payload || !payload.schedule) return '课表已更新'
    var n = (payload.schedule.courses || []).length
    var g = (payload.grades && payload.grades.courses || []).length
    var e = (payload.exams && payload.exams.exams || []).length
    return '课表' + n + '门·成绩' + g + '条·考试' + e + '场'
  },

  onShareAppMessage: function () {
    return share.getShareAppMessage()
  },

  onShareTimeline: function () {
    return share.getShareTimeline()
  },
})
