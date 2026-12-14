// app.js —— 课表小程序入口
App({
  globalData: {
    // 云开发环境 ID（wx.cloud.init 显式指定，防止多环境混乱）
    // 注意：必须是云控制台里的真实环境 ID（cloud1-xxxxxxxx），不是环境名称 'cloud1'
    cloudEnv: 'YOUR_CLOUD_ENV_ID',
    // 本地开发代理地址（开发调试用；主数据链路已改走云函数）
    proxyBase: 'http://127.0.0.1:8787',
    // 云能力是否就绪：init 成功才置 true；未初始化/初始化失败保持 false，供业务侧判断兜底
    cloudReady: false,
  },

  onShow() {
    require('./utils/build.js').refreshSemester()
  },

  onLaunch() {
    if (wx.cloud) {
      try {
        wx.cloud.init({
          env: this.globalData.cloudEnv,
          traceUser: true,
        })
        this.globalData.cloudReady = true
      } catch (e) {
        // 云环境 ID 非法或云能力初始化异常时，不能让 onLaunch 直接抛错崩掉，
        // 置 cloudReady=false：登录页「登录并同步」会给出云函数未就绪的可操作提示，
        // 页面数据加载（sync.loadDataFor）走本地缓存/内置快照兜底
        console.error('[app] wx.cloud.init 失败:', e)
        this.globalData.cloudReady = false
      }
    }
  },

  // 系统主题切换（仅当外观配置为跟随系统时动态刷新当前栈顶页）
  onThemeChange: function () {
    try {
      var theme = require('./utils/theme.js')
      var ap = theme.getAppearance()
      if (!ap || ap.darkMode !== 'system') return
      if (typeof getCurrentPages !== 'function') return
      var pages = getCurrentPages()
      var top = pages && pages.length ? pages[pages.length - 1] : null
      if (!top || !top.route) return
      var segs = String(top.route).split('/')
      var pageName = segs.length ? segs[segs.length - 1] : 'index'
      theme.applyPageTheme(top, pageName)
    } catch (e) { /* 忽略主题切换异常 */ }
  },

  // 全局未捕获异常日志：App 级兜底记录，便于线上排查（不影响正常流程）
  onError(error) {
    console.error('[app] 未捕获异常:', error)
  },
})
