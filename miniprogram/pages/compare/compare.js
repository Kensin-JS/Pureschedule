// pages/compare/compare.js —— 双人课表离线导出、二维码生成、扫码与口令导入（严格 ES5）
var build = require('../../utils/build.js')
var sync = require('../../utils/sync.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')
var localStore = require('../../utils/local_store.js')
var transfer = require('./transfer.js')
var qrcode = require('./qrcode.js')

function trimStr(val) {
  return String(val == null ? '' : val).replace(/^\s+|\s+$/g, '')
}

function pad2(n) {
  return n < 10 ? '0' + n : '' + n
}

function formatImportedAt(iso) {
  if (!iso) return ''
  var d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
    + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
}

function scheduleNextTick(fn) {
  if (typeof wx !== 'undefined' && typeof wx.nextTick === 'function') {
    wx.nextTick(fn)
  } else {
    setTimeout(fn, 30)
  }
}

Page({
  data: {
    hasSchedule: false,
    termLabels: [],
    selectedTermIndex: 0,
    selectedTermName: '',
    selectedTermStartDate: '未设开学日期',
    selectedCourseCount: 0,
    nickname: '',
    transferCode: '',
    qrVisible: false,
    qrTooLarge: false,
    hasPartner: false,
    partnerInfo: null,
    importCode: '',
  },

  onUnload: function () {
    this._closed = true
    clearTimeout(this._backTimer)
  },

  onLoad: function (options) {
    theme.applyPageTheme(this, 'compare')
    this._initTermKey = (options && options.termKey) ? trimStr(options.termKey) : ''
    this.refreshState()
  },

  onShow: function () {
    theme.applyPageTheme(this, 'compare')
    this.refreshState()
  },

  refreshState: function () {
    var localData = sync.loadLocalData()
    var termCfg = sync.loadTermConfig(localData)
    var terms = []
    var curKey = ''

    if (localData && localData.schedule) {
      var sched = sync.displaySchedule(localData.schedule)
      var curSem = (sched.semester && typeof sched.semester === 'object') ? sched.semester : {}
      if (curSem.yearText && curSem.term !== undefined && curSem.term !== null && curSem.term !== '') {
        curKey = String(curSem.yearText) + '-' + String(curSem.term)
      }
      if (Array.isArray(sched.terms) && sched.terms.length > 0) {
        var i
        for (i = 0; i < sched.terms.length; i++) {
          var t = sched.terms[i]
          if (!t || typeof t !== 'object') continue
          var tKey = t.key || ((t.yearText && t.term !== undefined && t.term !== null) ? (String(t.yearText) + '-' + String(t.term)) : ('term_' + i))
          var isCur = !curKey || tKey === curKey
          terms.push({
            key: tKey,
            yearText: trimStr(t.yearText || curSem.yearText),
            term: parseInt(t.term || curSem.term || 1, 10) || 1,
            name: trimStr(t.name || curSem.name || tKey),
            startDate: trimStr(t.startDate || (isCur ? (curSem.startDate || termCfg.semesterStartDate || '') : '')),
            totalWeeks: parseInt(t.totalWeeks || (isCur ? (curSem.totalWeeks || termCfg.semesterTotalWeeks || 19) : 19), 10) || 19,
            courses: Array.isArray(t.courses) ? t.courses : [],
          })
        }
      } else if (Array.isArray(sched.courses) && sched.courses.length > 0) {
        terms.push({
          key: curKey || 'current',
          yearText: trimStr(curSem.yearText),
          term: parseInt(curSem.term || 1, 10) || 1,
          name: trimStr(curSem.name || '当前学期'),
          startDate: trimStr(curSem.startDate || termCfg.semesterStartDate || ''),
          totalWeeks: parseInt(curSem.totalWeeks || termCfg.semesterTotalWeeks || 19, 10) || 19,
          courses: sched.courses,
        })
      }
    }

    var edits = localStore.courseEdits()
    if (!terms.length && edits.custom.length) {
      var sem = build.SEMESTER
      terms.push(Object.assign({}, sem, { key: sem.yearText + '-' + sem.term, courses: [] }))
    }
    terms.forEach(function (term) {
      term.courses = localStore.effectiveCourses(term.courses, term.key, term.totalWeeks, edits).courses
    })
    this._terms = terms
    var selectedIdx = 0
    var targetKey = this._selectedTermKey || this._initTermKey || curKey
    if (targetKey && terms.length > 0) {
      var ti
      for (ti = 0; ti < terms.length; ti++) {
        if (terms[ti].key === targetKey) {
          selectedIdx = ti
          break
        }
      }
    }

    var termLabels = []
    var li
    for (li = 0; li < terms.length; li++) {
      termLabels.push(terms[li].name || terms[li].key)
    }

    var picked = terms[selectedIdx] || null
    if (picked) {
      this._selectedTermKey = picked.key
    }
    var hasSchedule = !!(picked && Array.isArray(picked.courses) && picked.courses.length > 0)

    var partner = localStore.getPartnerSchedule()
    var partnerInfo = null
    if (partner) {
      var pSem = partner.semester || {}
      partnerInfo = {
        nickname: partner.nickname || '好友',
        semesterName: pSem.name || '未知学期',
        startDateText: pSem.startDate || '未设开学日期',
        courseCount: Array.isArray(partner.courses) ? partner.courses.length : 0,
        importedAtText: formatImportedAt(partner.importedAt),
      }
    }

    this.setData({
      hasSchedule: hasSchedule,
      termLabels: termLabels,
      selectedTermIndex: selectedIdx,
      selectedTermName: picked ? (picked.name || '当前学期') : '',
      selectedTermStartDate: (picked && picked.startDate) ? picked.startDate : '未设开学日期',
      selectedCourseCount: (picked && Array.isArray(picked.courses)) ? picked.courses.length : 0,
      hasPartner: !!partner,
      partnerInfo: partnerInfo,
    })
  },

  onTermPick: function (e) {
    var idx = parseInt(e && e.detail && e.detail.value, 10)
    var terms = this._terms || []
    if (isNaN(idx) || idx < 0 || idx >= terms.length) return
    var picked = terms[idx]
    this._selectedTermKey = picked.key
    this._qrCanvas = null
    this.setData({
      selectedTermIndex: idx,
      selectedTermName: picked.name || '当前学期',
      selectedTermStartDate: picked.startDate || '未设开学日期',
      selectedCourseCount: Array.isArray(picked.courses) ? picked.courses.length : 0,
      hasSchedule: !!(Array.isArray(picked.courses) && picked.courses.length > 0),
      transferCode: '',
      qrVisible: false,
      qrTooLarge: false,
    })
  },

  onNicknameInput: function (e) {
    this.setData({
      nickname: (e && e.detail && e.detail.value) || '',
    })
  },

  onGenerateExport: function () {
    if (!this.data.termLabels || this.data.termLabels.length === 0) {
      wx.showToast({ title: '请先同步个人课表后再导出', icon: 'none' })
      return
    }
    if (!this.data.hasSchedule) {
      wx.showToast({ title: '当前学期暂无固定课程，暂不可导出', icon: 'none' })
      return
    }
    var terms = this._terms || []
    var picked = terms[this.data.selectedTermIndex] || terms[0]
    if (!picked || !Array.isArray(picked.courses) || picked.courses.length === 0) {
      wx.showToast({ title: '当前学期暂无课程可导出', icon: 'none' })
      return
    }
    var nick = trimStr(this.data.nickname)
    if (!nick) {
      wx.showToast({ title: '请先输入展示昵称', icon: 'none' })
      return
    }
    if (nick.length > 24) {
      wx.showToast({ title: '昵称不能超过24个字', icon: 'none' })
      return
    }

    var res = transfer.encodeTransferCode({
      nickname: nick,
      semester: {
        yearText: picked.yearText,
        term: picked.term,
        name: picked.name,
        startDate: picked.startDate,
        totalWeeks: picked.totalWeeks,
      },
      courses: picked.courses,
    })

    if (!res || !res.ok) {
      wx.showToast({ title: (res && res.msg) || '生成转递码失败', icon: 'none' })
      return
    }

    var code = res.code
    this._qrCanvas = null
    this.setData({
      transferCode: code,
      qrVisible: true,
      qrTooLarge: false,
    })

    var that = this
    scheduleNextTick(function () {
      that.drawQrCode(code)
    })
  },

  drawQrCode: function (code) {
    if (!code) return
    var that = this
    if (typeof wx === 'undefined' || typeof wx.createSelectorQuery !== 'function') {
      this.setData({ qrVisible: false, qrTooLarge: true })
      return
    }
    var query = wx.createSelectorQuery().in(this)
    query.select('#qrCanvas').fields({ node: true, size: true }).exec(function (resList) {
      var item = resList && resList[0]
      if (!item || !item.node) {
        that.setData({ qrVisible: false, qrTooLarge: true })
        return
      }
      var canvas = item.node
      var dpr = 1
      try {
        if (typeof wx.getWindowInfo === 'function') {
          dpr = wx.getWindowInfo().pixelRatio || 1
        } else if (typeof wx.getSystemInfoSync === 'function') {
          dpr = wx.getSystemInfoSync().pixelRatio || 1
        }
      } catch (e) { dpr = 1 }
      if (dpr > 3) dpr = 3

      var cssW = item.width || 220
      var cssH = item.height || cssW
      var side = Math.min(cssW, cssH)
      canvas.width = Math.round(side * dpr)
      canvas.height = Math.round(side * dpr)
      var ctx = canvas.getContext('2d')
      if (ctx && typeof ctx.setTransform === 'function') {
        ctx.setTransform(1, 0, 0, 1, 0, 0)
      }

      var drawn = qrcode.drawToCanvas(canvas, ctx, code, {
        eccLevel: 'L',
        sizePx: canvas.width,
        marginModules: 4,
      })
      if (!drawn) {
        that._qrCanvas = null
        that.setData({ qrVisible: false, qrTooLarge: true })
        return
      }
      that._qrCanvas = canvas
    })
  },

  onCopyCode: function () {
    var code = this.data.transferCode
    if (!code) return
    wx.setClipboardData({
      data: code,
      success: function () {
        wx.showToast({ title: '已复制转递码', icon: 'success' })
      },
      fail: function () {
        wx.showToast({ title: '复制失败，请重试', icon: 'none' })
      },
    })
  },

  onSaveQrImage: function () {
    if (!this._qrCanvas || !this.data.qrVisible) {
      wx.showToast({ title: '请先生成二维码', icon: 'none' })
      return
    }
    wx.canvasToTempFilePath({
      canvas: this._qrCanvas,
      fileType: 'png',
      quality: 1,
      success: function (res) {
        if (!res || !res.tempFilePath) {
          wx.showToast({ title: '生成图片失败', icon: 'none' })
          return
        }
        wx.saveImageToPhotosAlbum({
          filePath: res.tempFilePath,
          success: function () {
            wx.showToast({ title: '已保存到相册', icon: 'success' })
          },
          fail: function (err) {
            var msg = (err && err.errMsg) || ''
            if (/cancel/i.test(msg)) return
            if (/auth|deny|authorize/i.test(msg)) {
              wx.showModal({
                title: '需要相册权限',
                content: '请在设置中开启“保存到相册”权限后重试',
                confirmText: '去设置',
                cancelText: '取消',
                success: function (m) {
                  if (m && m.confirm && typeof wx.openSetting === 'function') {
                    wx.openSetting({ fail: function () {} })
                  }
                },
                fail: function () {
                  wx.showToast({ title: '保存失败，请重试', icon: 'none' })
                },
              })
              return
            }
            wx.showToast({ title: '保存失败，请重试', icon: 'none' })
          },
        })
      },
      fail: function () {
        wx.showToast({ title: '生成图片失败', icon: 'none' })
      },
    })
  },

  onImportInput: function (e) {
    this.setData({
      importCode: (e && e.detail && e.detail.value) || '',
    })
  },

  onReadClipboard: function () {
    var that = this
    wx.getClipboardData({
      success: function (res) {
        var text = (res && res.data) ? String(res.data) : ''
        if (!trimStr(text)) {
          wx.showToast({ title: '剪贴板内容为空', icon: 'none' })
          return
        }
        that.setData({ importCode: text })
        wx.showToast({ title: '已读取剪贴板', icon: 'none' })
      },
      fail: function () {
        wx.showToast({ title: '读取剪贴板失败', icon: 'none' })
      },
    })
  },

  onScanImport: function () {
    var that = this
    wx.scanCode({
      onlyFromCamera: false,
      scanType: ['qrCode'],
      success: function (res) {
        var text = (res && res.result) ? String(res.result) : ''
        if (!trimStr(text)) {
          wx.showToast({ title: '未识别到二维码内容', icon: 'none' })
          return
        }
        that.setData({ importCode: text })
        that.doImportCode(text)
      },
      fail: function (err) {
        var msg = (err && err.errMsg) || ''
        if (/cancel/i.test(msg)) return
        wx.showToast({ title: '扫码失败，请重试', icon: 'none' })
      },
    })
  },

  onImportSubmit: function () {
    this.doImportCode(this.data.importCode)
  },

  doImportCode: function (rawText) {
    var dec = transfer.decodeTransferCode(rawText)
    if (!dec || !dec.ok) {
      wx.showToast({ title: (dec && dec.msg) || '转递码无效', icon: 'none' })
      return
    }
    var saved = localStore.savePartnerSchedule(dec.data)
    if (!saved) {
      wx.showToast({ title: '保存好友课表失败', icon: 'none' })
      return
    }
    localStore.requestCompareAutoEnable()
    this.refreshState()
    wx.showToast({ title: '已导入 ' + saved.nickname, icon: 'success' })
    var that = this
    clearTimeout(that._backTimer)
    that._backTimer = setTimeout(function () {
      if (that._closed) return
      wx.navigateBack({
        delta: 1,
        fail: function () {
          wx.switchTab({
            url: '/pages/index/index',
            fail: function () {},
          })
        },
      })
    }, 450)
  },

  onClearPartner: function () {
    var that = this
    wx.showModal({
      title: '清空比对',
      content: '确认移除当前好友课表并关闭比对吗？',
      confirmText: '清空',
      cancelText: '取消',
      confirmColor: '#e04f4f',
      success: function (res) {
        if (!res || !res.confirm) return
        localStore.clearPartnerSchedule()
        that.refreshState()
        wx.showToast({ title: '已清空比对', icon: 'success' })
      },
      fail: function () {
        wx.showToast({ title: '操作失败，请重试', icon: 'none' })
      },
    })
  },

  onGoLogin: function () {
    wx.navigateTo({
      url: '/pages/login/login',
      fail: function () {
        wx.showToast({ title: '打开登录页失败', icon: 'none' })
      },
    })
  },

  onGoCookieSync: function () {
    wx.navigateTo({
      url: '/pages/cookieimport/cookieimport',
      fail: function () {
        wx.showToast({ title: '打开同步页失败', icon: 'none' })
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
