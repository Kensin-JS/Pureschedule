// pages/reserve/liblogin.js —— 用学习通账号登录（云函数 chaoxing 完成学习通登录并签发本机票据）
var sync = require('../../utils/sync.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')
var library = require('../../utils/library.js')

var MFA_COOLDOWN_SEC = 60
var MFA_MASK_TTL = 10 * 60 * 1000

Page({
  data: {
    username: '',
    password: '',
    loading: false,
    statusText: '',
    hasTicket: false,
    hasCookie: false,
    hasSession: false,
    hasAccount: false,
    remember: true,
    savedSummary: '',
    savedAtText: '',
    // 短信/动态码二次认证
    mfaVisible: false,
    mfaHint: '',
    mfaCode: '',
    mfaTicket: '',
    mfaError: '',
    mfaSubmitting: false,
    mfaRetryAfter: 0,
  },

  onLoad: function (options) {
    theme.applyPageTheme(this, 'reserve')
    this.fillSavedAccount()
    this.refreshState()
    if (options && options.mfa === '1') this.restorePendingMfa()
  },

  onShow: function () {
    theme.applyPageTheme(this, 'reserve')
    this.refreshState()
  },

  onUnload: function () {
    this._closed = true
    clearTimeout(this._backTimer)
    this.stopMfaCountdown()
  },

  refreshState: function () {
    var hasTicket = library.hasTicket()
    var hasCookie = library.hasCookie()
    var hasAccount = library.hasAccount()
    var hasSession = hasTicket || hasCookie
    var parts = []
    if (hasSession) parts.push('学习通会话')
    if (hasAccount) parts.push('账号密码')
    var latest = Math.max(library.savedAtAny(), library.accountSavedAt())
    this.setData({
      hasTicket: hasTicket,
      hasCookie: hasCookie,
      hasSession: hasSession,
      hasAccount: hasAccount,
      savedSummary: parts.join(' + '),
      savedAtText: latest ? library.formatSavedAt(latest) : '',
    })
  },

  fillSavedAccount: function () {
    var account = library.getAccount()
    if (!account) return
    this.setData({
      username: account.username,
      password: account.password,
      remember: true,
    })
  },

  onUsernameInput: function (e) {
    this.setData({ username: (e && e.detail && e.detail.value) || '' })
  },

  onPasswordInput: function (e) {
    this.setData({ password: (e && e.detail && e.detail.value) || '' })
  },

  onRememberChange: function (e) {
    var remember = !!(e && e.detail && e.detail.value)
    this.setData({ remember: remember })
    if (!remember) {
      var had = library.hasAccount()
      library.clearAccount()
      this.refreshState()
      if (had) this.setData({ statusText: '已关闭记住账号密码，本机保存的账号密码已清除' })
    }
  },

  onLoginTap: function () {
    var that = this
    if (that.data.loading) return
    var username = String(that.data.username || '').trim()
    var password = String(that.data.password || '')
    if (!username || !password) {
      that.setData({ statusText: '请输入学习通账号和密码' })
      return
    }
    that.setData({ loading: true, statusText: '正在登录学习通…', mfaError: '' })
    sync.chaoxingLoginViaCloud(username, password).then(function (res) {
      if (that._closed) return
      if (res && res.needMfa && res.data && res.data.mfaTicket) {
        that.openMfa({
          mfaTicket: res.data.mfaTicket,
          hint: res.msg || '学习通要求短信二次认证，请输入收到的验证码',
          rateLimited: !!res.data.rateLimited,
          retryAfterSec: res.data.retryAfterSec,
          cooldownSec: res.data.cooldownSec,
        })
        return
      }
      if (!res || !res.ok) {
        var msg = !res ? '登录失败，请稍后重试' : (res.msg || '登录失败，请稍后重试')
        that.setData({ loading: false, statusText: msg })
        wx.showToast({ title: '登录失败', icon: 'none', duration: 3000 })
        return
      }
      that.completeLogin(res.data && res.data.sessionTicket, username, password)
    }).catch(function () {
      if (that._closed) return
      that.setData({ loading: false, statusText: '登录失败，请稍后重试' })
      wx.showToast({ title: '登录失败', icon: 'none' })
    })
  },

  /** 登录成功（含二次认证通过）：保存票据、按需记住账号密码并返回 */
  completeLogin: function (ticket, username, password) {
    var that = this
    if (!ticket || !library.saveTicket(ticket)) {
      that.setData({ loading: false, mfaSubmitting: false, statusText: '登录成功但会话保存失败，请检查微信存储空间后重试' })
      wx.showToast({ title: '保存失败', icon: 'none' })
      return
    }
    // 账号票据与手动 Cookie 二选一，登录后不再沿用手动 Cookie
    library.clearCookie()
    var rememberSaved = true
    if (that.data.remember) {
      rememberSaved = library.saveAccount(username, password)
    } else {
      library.clearAccount()
    }
    that.stopMfaCountdown()
    that.setData({
      loading: false,
      mfaVisible: false,
      mfaCode: '',
      mfaTicket: '',
      mfaError: '',
      mfaSubmitting: false,
      mfaRetryAfter: 0,
      password: '',
      statusText: rememberSaved
        ? '登录成功，学习通会话已加密保存在本机'
        : '登录成功，但账号密码保存失败，请检查微信存储空间',
    })
    that.refreshState()
    wx.showToast({ title: '连接成功', icon: 'success' })
    clearTimeout(that._backTimer)
    that._backTimer = setTimeout(function () {
      if (that._closed) return
      wx.navigateBack({
        fail: function () { wx.redirectTo({ url: '/pages/reserve/reserve' }) },
      })
    }, 500)
  },

  /** 打开二次认证浮层（兼容从研习室页自动登录转交来的 MFA 票据） */
  openMfa: function (challenge) {
    var d = challenge || {}
    var rateLimited = !!d.rateLimited
    var retryAfter = rateLimited
      ? (Number(d.retryAfterSec) > 0 ? Number(d.retryAfterSec) : 120)
      : (Number(d.cooldownSec) > 0 ? Number(d.cooldownSec) : MFA_COOLDOWN_SEC)
    this.stopMfaCountdown()
    this.setData({
      loading: false,
      mfaVisible: true,
      mfaHint: d.hint || '学习通要求短信二次认证，请输入收到的验证码',
      mfaCode: '',
      mfaTicket: d.mfaTicket || '',
      mfaError: '',
      mfaSubmitting: false,
      mfaRetryAfter: retryAfter,
    })
    if (retryAfter > 0) this.startMfaCountdown()
  },

  /** 读取研习室页自动登录时转交的 MFA 挑战（验证码已由云函数发送） */
  restorePendingMfa: function () {
    var app = null
    try { app = typeof getApp === 'function' ? getApp() : null } catch (e) { app = null }
    var pending = app && app.globalData && app.globalData.reserveMfaPending
    if (app && app.globalData) app.globalData.reserveMfaPending = null
    if (!pending || !pending.mfaTicket) return
    if (pending.createdAt && (Date.now() - Number(pending.createdAt) > MFA_MASK_TTL)) {
      this.setData({ statusText: '验证码会话已过期，请重新登录' })
      return
    }
    this._mfaFromAuto = true
    this.openMfa(pending)
  },

  startMfaCountdown: function () {
    var that = this
    that.stopMfaCountdown()
    that._mfaTimer = setInterval(function () {
      var left = Math.max(0, Number(that.data.mfaRetryAfter || 0) - 1)
      that.setData({ mfaRetryAfter: left })
      if (left <= 0) that.stopMfaCountdown()
    }, 1000)
  },

  stopMfaCountdown: function () {
    if (this._mfaTimer) {
      clearInterval(this._mfaTimer)
      this._mfaTimer = null
    }
  },

  onMfaInput: function (e) {
    this.setData({ mfaCode: (e && e.detail && e.detail.value) || '', mfaError: '' })
  },

  onMfaConfirm: function () {
    var that = this
    if (that.data.mfaSubmitting) return
    var code = String(that.data.mfaCode || '').trim()
    if (!code) {
      that.setData({ mfaError: '请输入短信验证码' })
      return
    }
    var ticket = that.data.mfaTicket
    if (!ticket) {
      that.setData({ mfaVisible: false, mfaError: '', statusText: '验证码会话已过期，请重新登录' })
      return
    }
    that.setData({ mfaSubmitting: true, mfaError: '' })
    var username = String(that.data.username || '').trim()
    var password = String(that.data.password || '')
    sync.chaoxingMfaLoginViaCloud(ticket, code).then(function (res) {
      if (that._closed) return
      if (!res || !res.ok) {
        var msg = (res && res.msg) || '验证码校验失败，请重试'
        if (/过期|重新登录/.test(msg)) {
          that.stopMfaCountdown()
          that.setData({ mfaVisible: false, mfaSubmitting: false, mfaTicket: '', mfaCode: '', mfaError: '', statusText: msg })
          return
        }
        that.setData({ mfaSubmitting: false, mfaError: msg })
        return
      }
      that.completeLogin(res.data && res.data.sessionTicket, username, password)
    }).catch(function () {
      if (that._closed) return
      that.setData({ mfaSubmitting: false, mfaError: '验证码校验失败，请检查网络后重试' })
    })
  },

  onMfaResend: function () {
    var that = this
    if (that.data.mfaSubmitting) return
    if (Number(that.data.mfaRetryAfter || 0) > 0) {
      wx.showToast({ title: '请稍候再重发', icon: 'none' })
      return
    }
    var ticket = that.data.mfaTicket
    if (!ticket) {
      that.setData({ mfaVisible: false, statusText: '验证码会话已过期，请重新登录' })
      return
    }
    that.setData({ mfaSubmitting: true, mfaError: '' })
    sync.chaoxingResendMfaViaCloud(ticket).then(function (res) {
      if (that._closed) return
      if (!res || !res.ok) {
        var msg = (res && res.msg) || '验证码重发失败，请稍后重试'
        if (/过期|重新登录/.test(msg)) {
          that.stopMfaCountdown()
          that.setData({ mfaVisible: false, mfaSubmitting: false, mfaTicket: '', mfaCode: '', mfaError: '', statusText: msg })
          return
        }
        that.setData({ mfaSubmitting: false, mfaError: msg })
        return
      }
      var d = res.data || {}
      var patch = {
        mfaSubmitting: false,
        mfaError: '',
        mfaHint: res.msg || that.data.mfaHint || '验证码已重发',
      }
      if (d.mfaTicket) patch.mfaTicket = d.mfaTicket
      var retryAfter = d.rateLimited
        ? (Number(d.retryAfterSec) > 0 ? Number(d.retryAfterSec) : 120)
        : (Number(d.cooldownSec) > 0 ? Number(d.cooldownSec) : MFA_COOLDOWN_SEC)
      patch.mfaRetryAfter = retryAfter
      that.setData(patch)
      if (retryAfter > 0) that.startMfaCountdown()
      wx.showToast({ title: '验证码已重发', icon: 'none' })
    }).catch(function () {
      if (that._closed) return
      that.setData({ mfaSubmitting: false, mfaError: '验证码重发失败，请检查网络后重试' })
    })
  },

  onMfaCancel: function () {
    this.stopMfaCountdown()
    this.setData({
      mfaVisible: false,
      mfaSubmitting: false,
      mfaTicket: '',
      mfaCode: '',
      mfaError: '',
      mfaRetryAfter: 0,
      statusText: '已取消二次认证，可重新登录或改用下方手动 Cookie',
    })
  },

  onClearTicketTap: function () {
    var that = this
    if (that.data.loading) return
    wx.showModal({
      title: '清除学习通登录',
      content: '清除后需要重新登录才能查询研习室，确定清除吗？',
      confirmText: '清除',
      cancelText: '取消',
      success: function (res) {
        if (!res || !res.confirm) return
        library.clearTicket()
        that.setData({ statusText: '已清除本机保存的学习通登录票据' })
        that.refreshState()
        wx.showToast({ title: '已清除', icon: 'success' })
      },
    })
  },

  onClearAccountTap: function () {
    var that = this
    if (that.data.loading) return
    wx.showModal({
      title: '清除记住的账号密码',
      content: '清除后下次需要重新输入学习通账号密码，确定清除吗？',
      confirmText: '清除',
      cancelText: '取消',
      success: function (res) {
        if (!res || !res.confirm) return
        library.clearAccount()
        that.setData({ password: '', statusText: '已清除本机保存的学习通账号密码' })
        that.refreshState()
        wx.showToast({ title: '已清除', icon: 'success' })
      },
    })
  },

  onGoCookieImport: function () {
    this.stopMfaCountdown()
    wx.navigateTo({
      url: '/pages/reserve/libcookie',
      fail: function () { wx.showToast({ title: '请返回首页重试', icon: 'none' }) },
    })
  },

  onShareAppMessage: function () {
    return share.getShareAppMessage()
  },

  onShareTimeline: function () {
    return share.getShareTimeline()
  },
})
