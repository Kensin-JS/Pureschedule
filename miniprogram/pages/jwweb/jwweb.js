// pages/jwweb/jwweb.js —— 教务系统网页版（纯 web-view 显示教务站点）
//
// web-view 无原生导航栏，用 cover-view 提供返回按钮回到小程序。
// 不做任何本地抓取：登录、课表/成绩/考试均在教务站点内完成。
Page({
  onWebLoad: function (e) {
    // web-view 加载完成，可在此记录状态
  },
  onWebError: function (e) {
    wx.showToast({ title: '教务页面加载失败，请重试', icon: 'none' })
  },
  onBack: function () {
    wx.navigateBack({
      fail: function () { wx.reLaunch({ url: '/pages/index/index' }) }
    })
  },
  /**
   * 去同步：返回后小程序无法读取网页版登录态，引导用户到 Cookie 粘贴页。
   * 用 navigateTo 保留当前 web-view 页栈；失败回落首页。
   */
  onGoCookieSync: function () {
    wx.navigateTo({
      url: '/pages/cookieimport/cookieimport',
      fail: function () { wx.reLaunch({ url: '/pages/index/index' }) }
    })
  }
})
