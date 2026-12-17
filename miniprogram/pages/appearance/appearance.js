// pages/appearance/appearance.js —— 主题配色与自定义背景设置页（严格 ES5）
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')

var DARK_MODE_OPTIONS = [
  { id: 'light', label: '浅色', desc: '始终使用明亮清爽浅色界面' },
  { id: 'dark', label: '深色', desc: '夜间低亮度护眼深色界面' },
  { id: 'system', label: '跟随系统', desc: '自动跟随微信与系统外观切换' },
]

function darkModeDescOf(mode) {
  var i
  for (i = 0; i < DARK_MODE_OPTIONS.length; i++) {
    if (DARK_MODE_OPTIONS[i].id === mode) return DARK_MODE_OPTIONS[i].desc
  }
  return DARK_MODE_OPTIONS[0].desc
}

function buildThemeCards(activeId, customPrimary) {
  var list = theme.getThemePresets()
  var out = []
  var i
  for (i = 0; i < list.length; i++) {
    var p = list[i]
    out.push({
      id: p.id,
      name: p.name,
      primary: p.primary,
      primaryContainer: p.primaryContainer,
      swatches: [p.primary, p.palette[0], p.palette[1], p.palette[2]],
      active: p.id === activeId,
    })
  }
  out.push(customCard(theme.buildCustomTheme(customPrimary), activeId))
  return out
}

function customCard(customTheme, activeId) {
  return {
    id: 'custom',
    name: '自定义',
    primary: customTheme.primary,
    primaryContainer: customTheme.primaryContainer,
    swatches: [
      'linear-gradient(135deg, #EF4444 0%, #F59E0B 35%, #10B981 68%, #3B82F6 100%)',
      customTheme.primary,
      customTheme.palette[1],
      customTheme.palette[2],
    ],
    active: activeId === 'custom',
  }
}

function buildBgCards(ap, isDark) {
  var list = theme.getBgPresets()
  var out = []
  var i
  for (i = 0; i < list.length; i++) {
    var b = list[i]
    out.push({
      id: b.id,
      name: b.name,
      gradient: (isDark && b.darkGradient) ? b.darkGradient : b.gradient,
      active: ap.bgType === 'gradient' && ap.bgPresetId === b.id,
    })
  }
  return out
}

function buildPreviewBlocks(t) {
  var pal = (t && t.palette) ? t.palette : []
  return [
    { name: '高等数学', loc: '钟海楼', color: pal[0] || '#3B7DDD' },
    { name: '程序设计', loc: '兴教楼', color: pal[1] || '#1F9D7A' },
    { name: '大学英语', loc: '广学楼', color: pal[2] || '#E06C4A' },
  ]
}

function buildPreviewMeta(ap, isDark) {
  var preset = ap.bgType === 'gradient' ? theme.getBgPresetById(ap.bgPresetId) : null
  var validImage = ap.bgType === 'image' && !!ap.bgImage
  var validGrad = ap.bgType === 'gradient' && !!preset
  var hasBg = validImage || validGrad
  var mediaOpacity = (ap.bgOpacity / 100).toFixed(2)
  var scrim = '0'
  if (validImage) {
    scrim = (isDark ? Math.max(ap.bgScrim, 40) / 100 : ap.bgScrim / 100).toFixed(2)
  } else if (validGrad) {
    scrim = (isDark ? (Math.max(ap.bgScrim, 25) * 0.45) / 100 : (ap.bgScrim * 0.35) / 100).toFixed(2)
  }
  var gradVal = (validGrad && isDark && preset.darkGradient) ? preset.darkGradient : (validGrad ? preset.gradient : '')
  var imgFilter = 'blur(' + ap.bgBlur + 'px)' + (isDark ? ' brightness(0.58)' : '')
  return {
    previewHasBg: hasBg,
    previewBgImage: validImage ? ap.bgImage : '',
    previewBgGradient: gradVal,
    previewBgImgStyle: validImage
      ? ('filter:' + imgFilter + ';transform:scale(' + (ap.bgBlur > 0 ? '1.06' : '1') + ');opacity:' + mediaOpacity + ';')
      : '',
    previewBgGradStyle: validGrad
      ? ('background:' + gradVal + ';opacity:' + mediaOpacity + ';')
      : '',
    previewMediaOpacity: mediaOpacity,
    previewScrimOpacity: scrim,
  }
}

Page({
  data: {
    themeCards: [],
    bgCards: [],
    darkModeOptions: DARK_MODE_OPTIONS,
    darkMode: 'light',
    darkModeDesc: DARK_MODE_OPTIONS[0].desc,
    isDark: false,
    quickColors: theme.CUSTOM_QUICK_COLORS,
    appearance: theme.DEFAULT_APPEARANCE,
    activeTheme: theme.getThemeById('ocean-blue'),
    isCustomTheme: false,
    customHsl: { h: 211, s: 61, l: 43 },
    hexInput: theme.DEFAULT_APPEARANCE.customPrimary,
    previewBlocks: [],
    hasBgActive: false,
    isImageBg: false,
    onlyIndex: false,
    previewHasBg: false,
    previewBgImage: '',
    previewBgGradient: '',
    previewBgImgStyle: '',
    previewBgGradStyle: '',
    previewScrimOpacity: '0',
  },

  onLoad: function () {
    this.syncState()
  },

  onShow: function () {
    this.syncState()
  },

  syncState: function () {
    var ap = theme.getAppearance()
    var effectiveTheme = theme.applyPageTheme(this, 'appearance')
    var isDark = theme.resolveIsDark(ap)
    var preview = buildPreviewMeta(ap, isDark)
    var hsl = theme.hexToHsl(ap.customPrimary)
    this.setData({
      appearance: ap,
      activeTheme: effectiveTheme,
      darkMode: ap.darkMode || 'light',
      darkModeDesc: darkModeDescOf(ap.darkMode || 'light'),
      isDark: isDark,
      isCustomTheme: ap.themeId === 'custom',
      customHsl: hsl,
      hexInput: ap.customPrimary,
      themeCards: buildThemeCards(ap.themeId, ap.customPrimary),
      bgCards: buildBgCards(ap, isDark),
      previewBlocks: buildPreviewBlocks(effectiveTheme),
      hasBgActive: ap.bgType !== 'none',
      isImageBg: ap.bgType === 'image' && !!ap.bgImage,
      onlyIndex: ap.bgScope === 'index',
      previewHasBg: preview.previewHasBg,
      previewBgImage: preview.previewBgImage,
      previewBgGradient: preview.previewBgGradient,
      previewBgImgStyle: preview.previewBgImgStyle,
      previewBgGradStyle: preview.previewBgGradStyle,
      previewScrimOpacity: preview.previewScrimOpacity,
    })
  },

  applyLiveCustomHex: function (hex, hslOverride) {
    var isDark = !!this.data.isDark
    var baseCustom = theme.buildCustomTheme(hex)
    var effectiveCustom = isDark ? theme.buildDarkTheme(baseCustom) : baseCustom
    var hsl = hslOverride || theme.hexToHsl(baseCustom.primary)
    var themeStyle = theme.buildThemeStyle(effectiveCustom, this.data.hasCustomBg, isDark)
    var patch = {
      activeTheme: effectiveCustom,
      themeStyle: themeStyle,
      previewBlocks: buildPreviewBlocks(effectiveCustom),
      customHsl: hsl,
      hexInput: baseCustom.primary,
      'appearance.customPrimary': baseCustom.primary,
    }
    var last = (this.data.themeCards || []).length - 1
    if (last >= 0) patch['themeCards[' + last + ']'] = customCard(baseCustom, 'custom')
    this.setData(patch)
  },

  onSelectDarkMode: function (e) {
    var mode = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.mode
    if (!mode) return
    if (!theme.saveAppearance({ darkMode: mode })) return this.syncState()
    this.syncState()
  },

  onSelectTheme: function (e) {
    var id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (!id) return
    if (!theme.saveAppearance({ themeId: id })) return this.syncState()
    this.syncState()
  },

  onSelectQuickColor: function (e) {
    var hex = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.hex
    if (!hex) return
    if (!theme.saveAppearance({ themeId: 'custom', customPrimary: hex })) return this.syncState()
    this.syncState()
  },

  onHslChanging: function (e) {
    var now = Date.now()
    if (this._hslPreviewAt && now - this._hslPreviewAt < 50) return
    this._hslPreviewAt = now
    var ch = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.channel
    var val = parseInt(e && e.detail && e.detail.value, 10)
    if (!ch || isNaN(val)) return
    var cur = this.data.customHsl || { h: 211, s: 61, l: 43 }
    var h = ch === 'h' ? val : cur.h
    var s = ch === 's' ? val : cur.s
    var l = ch === 'l' ? val : cur.l
    var hex = theme.hslToHex(h, s, l)
    this.applyLiveCustomHex(hex, { h: h, s: s, l: l })
  },

  onHslChange: function (e) {
    var ch = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.channel
    var val = parseInt(e && e.detail && e.detail.value, 10)
    if (!ch || isNaN(val)) return
    var cur = this.data.customHsl || { h: 211, s: 61, l: 43 }
    var h = ch === 'h' ? val : cur.h
    var s = ch === 's' ? val : cur.s
    var l = ch === 'l' ? val : cur.l
    var hex = theme.hslToHex(h, s, l)
    if (!theme.saveAppearance({ themeId: 'custom', customPrimary: hex })) return this.syncState()
    this.syncState()
  },

  onHexInput: function (e) {
    var val = (e && e.detail && typeof e.detail.value === 'string') ? e.detail.value : ''
    this.setData({ hexInput: val })
  },

  onApplyHex: function () {
    var raw = String(this.data.hexInput || '').replace(/^\s+|\s+$/g, '')
    if (!/^#?([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/.test(raw)) {
      wx.showToast({ title: '请输入合法 HEX 色值', icon: 'none' })
      return
    }
    var norm = theme.normalizeHex(raw, theme.DEFAULT_APPEARANCE.customPrimary)
    if (!theme.saveAppearance({ themeId: 'custom', customPrimary: norm })) return this.syncState()
    this.syncState()
    wx.showToast({ title: '已应用配色', icon: 'success' })
  },

  onSelectBgNone: function () {
    if (!theme.saveAppearance({ bgType: 'none', bgPresetId: '', bgImage: '' })) return this.syncState()
    this.syncState()
  },

  onSelectBgPreset: function (e) {
    var id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id
    if (!id) return
    if (!theme.saveAppearance({ bgType: 'gradient', bgPresetId: id, bgImage: '' })) return this.syncState()
    this.syncState()
  },

  onChooseImage: function () {
    var that = this
    function handleTempPath(tempPath) {
      if (!tempPath) {
        wx.showToast({ title: '未获取到图片路径', icon: 'none' })
        return
      }
      if (typeof wx.showLoading === 'function') {
        wx.showLoading({ title: '正在保存…' })
      }
      theme.saveCustomBgTempFile(tempPath).then(function () {
        if (typeof wx.hideLoading === 'function') wx.hideLoading()
        that.syncState()
        wx.showToast({ title: '已应用背景图', icon: 'success' })
      }).catch(function () {
        if (typeof wx.hideLoading === 'function') wx.hideLoading()
        wx.showToast({ title: '保存图片失败', icon: 'none' })
      })
    }

    function handleFail(err) {
      var msg = (err && err.errMsg) ? String(err.errMsg) : ''
      if (msg.indexOf('cancel') >= 0) return
      wx.showToast({ title: '选择图片失败', icon: 'none' })
    }

    if (typeof wx.chooseMedia === 'function') {
      wx.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sourceType: ['album'],
        sizeType: ['compressed'],
        success: function (res) {
          var first = res && res.tempFiles && res.tempFiles[0]
          handleTempPath(first && first.tempFilePath)
        },
        fail: handleFail,
      })
      return
    }

    if (typeof wx.chooseImage === 'function') {
      wx.chooseImage({
        count: 1,
        sourceType: ['album'],
        sizeType: ['compressed'],
        success: function (res) {
          var p = res && res.tempFilePaths && res.tempFilePaths[0]
          handleTempPath(p)
        },
        fail: handleFail,
      })
      return
    }

    wx.showToast({ title: '当前环境不支持选图', icon: 'none' })
  },

  onClearBg: function () {
    if (!theme.saveAppearance({ bgType: 'none', bgPresetId: '', bgImage: '' })) return this.syncState()
    this.syncState()
    wx.showToast({ title: '已清除背景', icon: 'success' })
  },

  onOpacityChanging: function (e) {
    var val = parseInt(e && e.detail && e.detail.value, 10)
    if (isNaN(val)) return
    var ap = theme.getAppearance()
    ap.bgOpacity = val
    var preview = buildPreviewMeta(ap, !!this.data.isDark)
    var patch = {
      'appearance.bgOpacity': val,
      previewBgImgStyle: preview.previewBgImgStyle,
      previewBgGradStyle: preview.previewBgGradStyle,
    }
    if (this.data.hasCustomBg) {
      patch.bgMediaOpacity = preview.previewMediaOpacity
      if (this.data.bgImage) {
        patch.bgImgStyle = preview.previewBgImgStyle
      } else if (this.data.bgGradient) {
        patch.bgGradStyle = preview.previewBgGradStyle
      }
    }
    this.setData(patch)
  },

  onOpacityChange: function (e) {
    var val = parseInt(e && e.detail && e.detail.value, 10)
    if (isNaN(val)) return
    if (!theme.saveAppearance({ bgOpacity: val })) return this.syncState()
    this.syncState()
  },

  onScrimChanging: function (e) {
    var val = parseInt(e && e.detail && e.detail.value, 10)
    if (isNaN(val)) return
    var ap = theme.getAppearance()
    ap.bgScrim = val
    var preview = buildPreviewMeta(ap, !!this.data.isDark)
    var patch = {
      'appearance.bgScrim': val,
      previewScrimOpacity: preview.previewScrimOpacity,
    }
    if (this.data.hasCustomBg) {
      patch.bgScrimOpacity = preview.previewScrimOpacity
    }
    this.setData(patch)
  },

  onScrimChange: function (e) {
    var val = parseInt(e && e.detail && e.detail.value, 10)
    if (isNaN(val)) return
    if (!theme.saveAppearance({ bgScrim: val })) return this.syncState()
    this.syncState()
  },

  onBlurChanging: function (e) {
    var val = parseInt(e && e.detail && e.detail.value, 10)
    if (isNaN(val)) return
    var ap = theme.getAppearance()
    ap.bgBlur = val
    var preview = buildPreviewMeta(ap, !!this.data.isDark)
    var patch = {
      'appearance.bgBlur': val,
      previewBgImgStyle: preview.previewBgImgStyle,
    }
    if (this.data.hasCustomBg && this.data.bgImage) {
      patch.bgImgStyle = preview.previewBgImgStyle
    }
    this.setData(patch)
  },

  onBlurChange: function (e) {
    var val = parseInt(e && e.detail && e.detail.value, 10)
    if (isNaN(val)) return
    if (!theme.saveAppearance({ bgBlur: val })) return this.syncState()
    this.syncState()
  },

  onScopeChange: function (e) {
    var onlyIndex = !!(e && e.detail && e.detail.value)
    if (!theme.saveAppearance({ bgScope: onlyIndex ? 'index' : 'all' })) return this.syncState()
    this.syncState()
  },

  onResetDefault: function () {
    var that = this
    wx.showModal({
      title: '恢复默认外观',
      content: '将恢复为「海大蔚蓝」配色并清除自定义背景，是否继续？',
      confirmText: '恢复默认',
      cancelText: '取消',
      success: function (res) {
        if (!res || !res.confirm) return
        if (!theme.resetAppearance()) return
        that.syncState()
        wx.showToast({ title: '已恢复默认', icon: 'success' })
      },
      fail: function () {
        wx.showToast({ title: '操作失败，请重试', icon: 'none' })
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
