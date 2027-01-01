// pages/login/login.js —— 登录教务（服务端 CAS：云函数 getSchedule 代登录 + 抓取四类数据）
//
// 为什么走云函数：教务 CAS 登录页会拦微信小程序的 servicewechat.com Referer（404），
// 数据端点也要求 Referer 为 https://wfw.gdou.edu.cn/（否则 403）。小程序端直连必然失败，
// 所以账号密码交给云函数，由服务端完成登录与抓取，小程序只拿构建好的四类数据。
//
// 隐私红线：密码只存在于输入框/内存变量，绝不持久化、绝不打印 console。
// 登录成功 → 本地缓存 localData（含 syncedAt）→ 返回上一页。

var cas = require('../../utils/cas.js')
var sync = require('../../utils/sync.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')

Page({
  data: {
    loginMode: 'pwd', // 'pwd' 密码登录 | 'sms' 验证码登录
    username: '',
    password: '',
    captcha: '',
    needCaptcha: false, // 是否显示验证码区域（仅登录失败且 msg 提到验证码时置 true）
    captchaUrl: '', // base64 dataURL
    smsMobile: '',
    smsCaptcha: '',
    smsCode: '',
    smsTicket: '',
    smsCaptchaImg: '',
    smsCaptchaLoading: false,
    smsSending: false,
    smsCountdown: 0,
    mfaVisible: false, // 二次认证浮层是否显示
    mfaHint: '', // 浮层提示文案（教务返回的 hint）
    mfaCode: '', // 用户输入的验证码
    mfaTicket: '', // 云函数下发的二次认证票据（内存暂存，用于重发/提交）
    mfaRateLimited: false, // 发码被限流：浮层「重发」进入倒计时
    mfaRetryAfter: 0, // 距可重发的剩余秒数（>0 时「重发」显示倒计时）
    loading: false, // 登录中
    syncing: false, // 同步中
    statusText: '', // 底部状态行
  },

  onLoad: function (options) {
    theme.applyPageTheme(this, 'login')
    this._syncScope = (options && options.scope === 'full') ? 'full' : 'current'
    this.setData({ statusText: '' })
    // 页面栈长度 ==1 说明是首屏（首页）自动跳转过来的，给出「为什么进到这里」的提示；
    // 用 navigateTo 打开时栈长度 >=2，此时不覆盖状态行。
    var stackLen = 0
    try {
      stackLen = getCurrentPages().length
    } catch (e) {
      stackLen = 0 // 某些基础库在特定时机可能未定义
    }
    if (stackLen === 1) {
      this.setData({ statusText: '还没有同步过数据，请登录教务后自动抓取课表、成绩、考试' })
    } else if (this._syncScope === 'full') {
      this.setData({ statusText: '将同步全部历史学年数据，耗时略长请耐心等待' })
    }
  },

  onShow: function () {
    theme.applyPageTheme(this, 'login')
    // 本地 cookie 罐（utils/cookie.js）与云函数链路不冲突：云函数每次自行登录，
    // 这里只作为「上次曾登录过」的提示，仍需重新输入密码。
    if (cas.hasLogin()) {
      this.setData({ statusText: '检测到历史登录记录；云端同步每次都会重新登录，请输入密码后点「登录并同步」' })
    }
  },

  onUnload: function () {
    this._closed = true
    if (this._mfaResolve) this._mfaResolve('')
    this._mfaResolve = null
    clearTimeout(this._backTimer)
    // 页面销毁时清内存中的密码、验证码及定时器引用
    this.stopMfaCountdown()
    this.stopSmsCountdown()
    this.setData({
      password: '',
      captcha: '',
      mfaCode: '',
      mfaTicket: '',
      smsMobile: '',
      smsCaptcha: '',
      smsCode: '',
      smsTicket: '',
      smsCaptchaImg: '',
    })
  },

  onSwitchLoginMode: function (e) {
    var mode = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.mode
    if (mode !== 'pwd' && mode !== 'sms') return
    if (mode === this.data.loginMode) return
    this.setData({ loginMode: mode, statusText: '' })
    if (mode === 'sms' && !this.data.smsCaptchaImg && !this.data.smsCaptchaLoading) {
      this.loadSmsCaptcha()
    }
  },

  onSmsMobileInput: function (e) { this.setData({ smsMobile: e.detail.value }) },
  onSmsCaptchaInput: function (e) { this.setData({ smsCaptcha: e.detail.value }) },
  onSmsCodeInput: function (e) { this.setData({ smsCode: e.detail.value }) },

  onRefreshSmsCaptcha: function () {
    if (this.data.smsCaptchaLoading) return
    this.loadSmsCaptcha()
  },

  loadSmsCaptcha: function () {
    var that = this
    that.setData({ smsCaptchaLoading: true })
    sync.smsInitViaCloud().then(function (r) {
      if (that._closed) return
      if (!r || !r.ok || !r.data) {
        that.setData({
          smsCaptchaLoading: false,
          statusText: (r && r.msg) || '获取图形验证码失败，请点图片重试',
        })
        return
      }
      that.setData({
        smsCaptchaLoading: false,
        smsCaptchaImg: r.data.captchaImage || '',
        smsTicket: r.data.smsTicket || '',
        smsCaptcha: '',
      })
    }).catch(function () {
      that.setData({ smsCaptchaLoading: false, statusText: '获取图形验证码失败，请重试' })
    })
  },

  startSmsCountdown: function (sec) {
    var that = this
    var s = Number(sec) > 0 ? Number(sec) : 120
    that.stopSmsCountdown()
    that.setData({ smsCountdown: s })
    that._smsTimer = setInterval(function () {
      var left = Math.max(0, Number(that.data.smsCountdown || 0) - 1)
      that.setData({ smsCountdown: left })
      if (left <= 0) {
        that.stopSmsCountdown()
      }
    }, 1000)
  },

  stopSmsCountdown: function () {
    if (this._smsTimer) {
      clearInterval(this._smsTimer)
      this._smsTimer = null
    }
  },

  onSendSmsCode: function () {
    var that = this
    if (that.data.smsSending || that.data.smsCountdown > 0 || that.data.loading) return
    var mobile = (that.data.smsMobile || '').trim()
    var captcha = (that.data.smsCaptcha || '').trim()
    var ticket = that.data.smsTicket || ''
    if (!mobile) { wx.showToast({ title: '请输入手机号/学号', icon: 'none' }); return }
    if (!captcha) { wx.showToast({ title: '请输入图形验证码', icon: 'none' }); return }
    if (!ticket) {
      wx.showToast({ title: '请先加载图形验证码', icon: 'none' })
      that.loadSmsCaptcha()
      return
    }
    that.setData({ smsSending: true, statusText: '正在发送短信验证码…' })
    sync.smsSendViaCloud(mobile, captcha, ticket).then(function (r) {
      if (that._closed) return
      that.setData({ smsSending: false })
      if (r && r.ok) {
        var d = r.data || {}
        that.setData({
          smsTicket: d.smsTicket || ticket,
          statusText: r.msg || '短信验证码已发送，请查收短信',
        })
        that.startSmsCountdown(d.retryAfterSec || 120)
        wx.showToast({ title: '验证码已发送', icon: 'success' })
        return
      }
      var errData = (r && r.data) || {}
      var patch = { statusText: (r && r.msg) || '短信验证码发送失败' }
      if (errData.smsTicket) patch.smsTicket = errData.smsTicket
      if (errData.captchaImage) {
        patch.smsCaptchaImg = errData.captchaImage
        patch.smsCaptcha = ''
      }
      that.setData(patch)
      if (r && r.rateLimited) {
        that.startSmsCountdown(errData.retryAfterSec || 60)
      }
      wx.showToast({ title: '发送失败', icon: 'none' })
    }).catch(function () {
      that.setData({ smsSending: false, statusText: '短信验证码发送失败，请重试' })
      wx.showToast({ title: '发送失败', icon: 'none' })
    })
  },

  handleSyncResult: function (r) {
    var that = this
    if (!r || !r.ok) {
      var msg = (r && r.msg) || '同步失败，请重试'
      var errData = (r && r.data) || {}
      var patch = { loading: false, statusText: msg, mfaCode: '', mfaTicket: '' }
      if (errData.smsTicket) patch.smsTicket = errData.smsTicket
      if (errData.captchaImage) {
        patch.smsCaptchaImg = errData.captchaImage
        patch.smsCaptcha = ''
      }
      that.setData(patch)
      wx.showToast({ title: '同步失败', icon: 'none', duration: 3000 })
      if (that.data.loginMode === 'pwd' && /验证码/.test(msg)) {
        that.setData({ needCaptcha: true })
        that.refreshCaptcha()
      }
      return
    }
    var degraded = (r && r.degraded) || (r && r.data && r.data.degraded) || {}
    var degradedParts = []
    if (degraded.grades) degradedParts.push('成绩')
    if (degraded.exams) degradedParts.push('考试')
    var clearPatch = {
      loading: false,
      syncing: false,
      password: '',
      captcha: '',
      mfaCode: '',
      mfaTicket: '',
      smsMobile: '',
      smsCaptcha: '',
      smsCode: '',
      smsTicket: '',
      smsCaptchaImg: '',
    }
    that.stopSmsCountdown()
    var ticketFailed = r.ticketSaved === false
    if (degradedParts.length || ticketFailed) {
      var warnParts = []
      if (degradedParts.length) {
        warnParts.push(degradedParts.join('与') + '数据未同步（教务接口抓取失败）')
      }
      if (ticketFailed) {
        warnParts.push(r.ticketMsg || '登录凭据未能写入本地存储，空教室和免密同步可能需要重新登录')
      }
      clearPatch.statusText = '同步完成（' + that.fmtCount(r.data) + '）；' + warnParts.join('；')
      that.setData(clearPatch)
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
    clearPatch.statusText = '同步完成（' + that.fmtCount(r.data) + '）'
    that.setData(clearPatch)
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
  },

  onSmsLoginTap: function () {
    var that = this
    var mobile = (that.data.smsMobile || '').trim()
    var captcha = (that.data.smsCaptcha || '').trim()
    var code = (that.data.smsCode || '').trim()
    var ticket = that.data.smsTicket || ''
    if (!mobile) { wx.showToast({ title: '请输入手机号/学号', icon: 'none' }); return }
    if (!captcha) { wx.showToast({ title: '请输入图形验证码', icon: 'none' }); return }
    if (!code) { wx.showToast({ title: '请输入短信验证码', icon: 'none' }); return }
    if (!ticket) {
      wx.showToast({ title: '请先刷新图形验证码', icon: 'none' })
      that.loadSmsCaptcha()
      return
    }
    that.setData({ loading: true, statusText: '正在通过验证码登录并同步数据…' })
    sync.smsLoginViaCloud(mobile, captcha, code, ticket, function (hint, info) {
      return that.askMfaCode(hint, info)
    }, that._syncScope || 'current').then(function (r) {
      if (that._closed) return
      that.handleSyncResult(r)
    }).catch(function (err) {
      var msg = (err && err.message) || '同步失败'
      that.setData({ loading: false, syncing: false, statusText: msg, mfaCode: '', mfaTicket: '' })
      wx.showToast({ title: '同步失败，请重试', icon: 'none' })
    })
  },

  onUsernameInput: function (e) { this.setData({ username: e.detail.value }) },
  onPasswordInput: function (e) { this.setData({ password: e.detail.value }) },

  /**
   * 用户名输入后失焦/完成时的本地处理：空实现，不发起任何网络请求。
   * 验证码检查已移到服务端——云函数 getSchedule 登录时自行判断，
   * 失败会通过返回的 msg 说明（登录页按 msg 提示）。
   *
   * 为什么删掉原来的 cas.checkNeedCaptcha 直连：它用 wx.request 请求
   * https://wfw.gdou.edu.cn/authserver/checkNeedCaptcha.htl，带 servicewechat.com Referer
   * 必被拦（404），只会在真机 Console 刷多条 404，且结果本来就不可用。
   */
  onUsernameBlur: function () {
    // 验证码检查已移到服务端，云函数登录失败时按 msg 提示。
  },

  /**
   * 显示验证码提示区域：不发网络请求。
   * 原先的 cas.fetchCaptcha 同样直连 CAS（getCaptcha.htl），必然 404；
   * 云函数链路的验证码由服务端处理，小程序内无法渲染，这里只亮提示并引导用 Cookie 同步。
   */
  refreshCaptcha: function () {
    var tip = '小程序内无法显示图形验证码，请改用下方「Cookie 同步」'
    this.setData({
      needCaptcha: true,
      captchaUrl: '',
      statusText: this.data.statusText ? this.data.statusText + '；' + tip : tip,
    })
  },

  /**
   * 登录并同步：走云函数 getSchedule（服务端 CAS 登录 + 抓取四类数据 + 构建）。
   * 成功后把云端 data 落本地缓存（sync.syncViaCloudMfa 内完成，需要时先过二次认证），清内存密码、toast、返回上一页。
   * 失败保留输入，把云函数返回的 msg 显示在底部并 toast。
   */
  onLoginTap: function () {
    var that = this
    if (that.data.loading || that.data.syncing) return
    if (that.data.loginMode === 'sms') {
      that.onSmsLoginTap()
      return
    }
    var username = that.data.username.trim()
    var password = that.data.password
    if (!username) { wx.showToast({ title: '请输入账号', icon: 'none' }); return }
    if (!password) { wx.showToast({ title: '请输入密码', icon: 'none' }); return }

    that.setData({ loading: true, statusText: '正在登录教务并抓取数据…' })
    sync.syncViaCloudMfa(username, password, function (hint, info) { return that.askMfaCode(hint, info) }, function () { return that.resendMfa() }, that._syncScope || 'current').then(function (r) {
      if (that._closed) return
      that.handleSyncResult(r)
    }).catch(function (err) {
      var msg = (err && err.message) || '同步失败'
      // 同上：完整错误信息留在 statusText，toast 用短文案
      that.setData({ loading: false, syncing: false, statusText: msg, mfaCode: '', mfaTicket: '' })
      wx.showToast({ title: '同步失败，请重试', icon: 'none' })
    })
  },

  /**
   * 二次认证输入浮层：syncViaCloudMfa 的 onNeedMfa 回调，签名 (hint, info)。
   * info 为云函数 prelogin 返回的 data（含 mfaTicket / rateLimited / retryAfterSec）。
   * 显示遮罩 + 输入框，返回 Promise：点「确定」resolve 验证码，点「取消」resolve 空串。
   * 限流时「重发」进入倒计时，倒计时期间点「重发」只提示「请稍候」。
   */
  askMfaCode: function (hint, info) {
    if (this._closed) return Promise.resolve('')
    var that = this
    var d = info || {}
    var rateLimited = !!d.rateLimited
    var retryAfter = rateLimited ? (Number(d.retryAfterSec) > 0 ? Number(d.retryAfterSec) : 120) : 0
    that.stopMfaCountdown()
    that.setData({
      mfaVisible: true,
      mfaHint: hint || '教务要求完成二次认证，请输入收到的验证码',
      mfaCode: '',
      mfaTicket: d.mfaTicket || '',
      mfaRateLimited: rateLimited,
      mfaRetryAfter: retryAfter,
    })
    if (rateLimited) {
      that.startMfaCountdown()
    }
    return new Promise(function (resolve) {
      that._mfaResolve = resolve
    })
  },

  /** 「重发」倒计时：每秒递减，到 0 停止并恢复按钮可点 */
  startMfaCountdown: function () {
    var that = this
    that.stopMfaCountdown()
    that._mfaTimer = setInterval(function () {
      var left = Math.max(0, Number(that.data.mfaRetryAfter || 0) - 1)
      that.setData({ mfaRetryAfter: left })
      if (left <= 0) {
        that.stopMfaCountdown()
        that.setData({ mfaRateLimited: false })
      }
    }, 1000)
  },

  stopMfaCountdown: function () {
    if (this._mfaTimer) {
      clearInterval(this._mfaTimer)
      this._mfaTimer = null
    }
  },

  onMfaInput: function (e) { this.setData({ mfaCode: e.detail.value }) },

  onMfaConfirm: function () {
    var that = this
    var code = (that.data.mfaCode || '').trim()
    that.stopMfaCountdown()
    that.setData({ mfaVisible: false })
    if (typeof that._mfaResolve === 'function') {
      var resolve = that._mfaResolve
      that._mfaResolve = null
      resolve(code)
    }
  },

  onMfaCancel: function () {
    var that = this
    that.stopMfaCountdown()
    that.setData({ mfaVisible: false })
    if (typeof that._mfaResolve === 'function') {
      var resolve = that._mfaResolve
      that._mfaResolve = null
      resolve('')
    }
  },

  onMfaResend: function () {
    if (this.data.mfaRetryAfter > 0) {
      wx.showToast({ title: '请稍候', icon: 'none' })
      return
    }
    this.resendMfa()
  },

  /**
   * 重发二次认证验证码：调云函数 resendMfa，成功 toast「验证码已重发」，失败 toast 短文案。
   * 返回 Promise<{ok,msg}>，供浮层按钮使用。
   */
  resendMfa: function () {
    var that = this
    var ticket = that.data.mfaTicket
    if (!ticket) {
      wx.showToast({ title: '会话已失效', icon: 'none' })
      return Promise.resolve({ ok: false, msg: '会话已失效，请重新登录' })
    }
    if (typeof wx === 'undefined' || !wx.cloud || !wx.cloud.callFunction) {
      return Promise.resolve({ ok: false, msg: '云开发能力未初始化，暂时无法同步' })
    }
    var call
    try {
      call = wx.cloud.callFunction({
        name: 'getSchedule',
        data: { action: 'resendMfa', mfaTicket: ticket },
      })
    } catch (e) {
      return Promise.resolve({ ok: false, msg: (e && e.message) || '重发失败' })
    }
    return Promise.resolve(call).then(function (res) {
      if (that._closed) return { ok: false, cancelled: true }
      var r = res && res.result
      if (!r || typeof r !== 'object') {
        wx.showToast({ title: '重发失败', icon: 'none' })
        return { ok: false, msg: '云函数未返回结果' }
      }
      if (r.code === 1001) {
        if (r.data && r.data.rateLimited) {
          var sec = Number(r.data.retryAfterSec) > 0 ? Number(r.data.retryAfterSec) : 120
          that.setData({
            mfaRateLimited: true,
            mfaRetryAfter: sec,
            mfaHint: r.msg || that.data.mfaHint,
          })
          that.startMfaCountdown()
          return { ok: true, msg: r.msg || '验证码发送过于频繁' }
        }
        wx.showToast({ title: '验证码已重发', icon: 'none' })
        return { ok: true, msg: r.msg || '验证码已重发' }
      }
      wx.showToast({ title: '重发失败', icon: 'none' })
      return { ok: false, msg: r.msg || '重发失败' }
    }).catch(function (err) {
      var msg = (err && (err.errMsg || err.message)) || '重发失败'
      wx.showToast({ title: '重发失败', icon: 'none' })
      return { ok: false, msg: msg }
    })
  },

  fmtCount: function (payload) {
    if (!payload || !payload.schedule) return '课表已更新'
    var n = (payload.schedule.courses || []).length
    var g = (payload.grades && payload.grades.courses || []).length
    var e = (payload.exams && payload.exams.exams || []).length
    return '课表' + n + '门·成绩' + g + '条·考试' + e + '场'
  },

  /** 暂不登录，返回上一页（页面将显示缓存或空态） */
  onSkipTap: function () {
    wx.navigateBack({
      fail: function () {
        wx.switchTab({
          url: '/pages/index/index',
          fail: function () { wx.reLaunch({ url: '/pages/index/index' }) },
        })
      },
    })
  },

  /** Cookie 同步：跳转到 Cookie 导入页（已在电脑登录教务时导入 Cookie 完成同步） */
  onGoCookieSync: function () {
    var scope = this._syncScope || 'current'
    wx.navigateTo({
      url: '/pages/cookieimport/cookieimport?scope=' + scope,
      fail: function () {
        wx.switchTab({
          url: '/pages/index/index',
          fail: function () { wx.reLaunch({ url: '/pages/index/index' }) },
        })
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
