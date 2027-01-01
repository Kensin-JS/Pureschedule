// pages/reserve/libcookie.js —— 导入超星学习通（研习室）Cookie：本机保存并先用官方查询接口验证登录态
var sync = require('../../utils/sync.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')
var library = require('../../utils/library.js')

Page({
  data: {
    cookie: '',
    loading: false,
    statusText: '',
    hasSaved: false,
    savedAtText: '',
  },

  onLoad: function () {
    theme.applyPageTheme(this, 'reserve')
    this.refreshSaved()
  },

  onShow: function () {
    theme.applyPageTheme(this, 'reserve')
    this.refreshSaved()
  },

  onUnload: function () {
    this._closed = true
    clearTimeout(this._backTimer)
  },

  refreshSaved: function () {
    var saved = library.hasCookie()
    this.setData({
      hasSaved: saved,
      savedAtText: saved ? library.formatSavedAt(library.savedAt()) : '',
    })
  },

  onCookieInput: function (e) {
    this.setData({ cookie: (e && e.detail && e.detail.value) || '' })
  },

  onSaveTap: function () {
    var that = this
    if (that.data.loading) return
    var cookie = library.normalizeCookie(that.data.cookie)
    if (!cookie) {
      that.setData({ statusText: '没有识别到有效的 Cookie，请按步骤复制包含分号的整行内容' })
      wx.showToast({ title: 'Cookie 格式无效', icon: 'none' })
      return
    }
    that.setData({ loading: true, statusText: '正在验证 Cookie 并读取研习室…' })
    sync.queryReserveOverview(cookie).then(function (res) {
      if (that._closed) return
      if (!res || !res.ok) {
        var msg = !res
          ? '验证失败，请稍后重试'
          : (res.needAuth ? 'Cookie 无效或已过期，请重新从预约页面复制' : (res.msg || '验证失败，请稍后重试'))
        that.setData({ loading: false, statusText: msg })
        wx.showToast({ title: '验证未通过', icon: 'none', duration: 3000 })
        return
      }
      var data = res.data || {}
      if (!Array.isArray(data.rooms) || !data.rooms.length || !Array.isArray(data.dates) || !data.dates.length) {
        that.setData({ loading: false, statusText: 'Cookie 有效，但暂时没有读到研习室时段，请稍后重试' })
        wx.showToast({ title: '暂未读到时段', icon: 'none' })
        return
      }
      if (!library.saveCookie(cookie)) {
        that.setData({ loading: false, statusText: '保存失败，请检查微信存储空间后重试' })
        wx.showToast({ title: '保存失败', icon: 'none' })
        return
      }
      // 手动 Cookie 与账号登录二选一，保存 Cookie 后不再沿用旧票据与记住的账号密码
      library.clearTicket()
      library.clearAccount()
      that.setData({ loading: false, cookie: '', statusText: '验证成功，Cookie 已保存到本机' })
      that.refreshSaved()
      wx.showToast({ title: '连接成功', icon: 'success' })
      clearTimeout(that._backTimer)
      that._backTimer = setTimeout(function () {
        if (that._closed) return
        wx.navigateBack({
          fail: function () {
            wx.redirectTo({ url: '/pages/reserve/reserve' })
          },
        })
      }, 450)
    }).catch(function () {
      if (that._closed) return
      that.setData({ loading: false, statusText: '验证失败，请稍后重试' })
      wx.showToast({ title: '验证失败', icon: 'none' })
    })
  },

  onClearTap: function () {
    var that = this
    if (that.data.loading) return
    wx.showModal({
      title: '清除研习室 Cookie',
      content: '清除后需要重新导入才能查询研习室，确定清除吗？',
      confirmText: '清除',
      cancelText: '取消',
      success: function (res) {
        if (!res || !res.confirm) return
        library.clearCookie()
        that.setData({ statusText: '已清除本机保存的研习室 Cookie' })
        that.refreshSaved()
        wx.showToast({ title: '已清除', icon: 'success' })
      },
    })
  },

  onShareAppMessage: function () {
    return share.getShareAppMessage()
  },

  onShareTimeline: function () {
    return share.getShareTimeline()
  },
})
