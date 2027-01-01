// pages/wallpaper/wallpaper.js —— 整周课表壁纸预览与 Canvas 2D 高清导出（严格 ES5）
var localStore = require('../../utils/local_store.js')
var sync = require('../../utils/sync.js')
var build = require('../../utils/build.js')
var scheduleUtil = require('../../utils/schedule_util.js')
var theme = require('../../utils/theme.js')
var share = require('../../utils/share.js')
var ad = require('../../utils/ad.js')

var WEEKDAY_HEAD = ['一', '二', '三', '四', '五', '六', '日']
var MAX_SECTION = 10

function pad2(n) {
  return n < 10 ? '0' + n : '' + n
}

function fmtDate(d) {
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

function colorIndexOf(name, paletteLen) {
  var s = String(name || '')
  var h = 0
  var len = paletteLen || 10
  var i
  for (i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) >>> 0
  }
  return h % len
}

function weekOfDate(dateStr, startDate, totalWeeks) {
  if (!startDate) return 1
  var start = new Date(startDate + 'T00:00:00')
  var cur = new Date(dateStr + 'T00:00:00')
  var diffDays = Math.floor((cur - start) / 86400000)
  var w = Math.floor(diffDays / 7) + 1
  if (w < 1) return 1
  if (w > totalWeeks) return totalWeeks
  return w
}

function getDeviceScreenSpec() {
  var sw = 390
  var sh = 844
  var dpr = 3
  var winW = 375
  var winH = 750
  try {
    var info = typeof wx.getWindowInfo === 'function' ? wx.getWindowInfo() : wx.getSystemInfoSync()
    if (info) {
      winW = info.windowWidth || winW
      winH = info.windowHeight || winH
      sw = info.screenWidth || winW
      sh = info.screenHeight || winH
      dpr = info.pixelRatio || dpr
    }
  } catch (e) { /* 忽略 */ }
  var ratio = (sw > 0 && sh > 0) ? (sh / sw) : (844 / 390)
  var canvasW = Math.max(1080, Math.min(1440, Math.round(sw * Math.min(dpr, 3))))
  var canvasH = Math.round(canvasW * ratio)
  return {
    ratio: ratio,
    winW: winW,
    winH: winH,
    canvasW: canvasW,
    canvasH: canvasH,
  }
}

function fitPreviewIntoBox(boxW, boxH, ratio) {
  var maxW = Math.max(1, Math.floor(boxW))
  var maxH = Math.max(1, Math.floor(boxH))
  var h = maxH
  var w = Math.round(h / ratio)
  if (w > maxW) {
    w = maxW
    h = Math.round(w * ratio)
  }
  return { previewW: w, previewH: h }
}

function fillRoundRect(ctx, x, y, w, h, r) {
  var radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.lineTo(x + w - radius, y)
  ctx.arcTo(x + w, y, x + w, y + radius, radius)
  ctx.lineTo(x + w, y + h - radius)
  ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius)
  ctx.lineTo(x + radius, y + h)
  ctx.arcTo(x, y + h, x, y + h - radius, radius)
  ctx.lineTo(x, y + radius)
  ctx.arcTo(x, y, x + radius, y, radius)
  ctx.closePath()
  ctx.fill()
}

function wrapTextLines(ctx, text, maxWidth, maxLines) {
  var str = String(text || '')
  if (!str || maxLines <= 0) return []
  var lines = []
  var cur = ''
  var i
  for (i = 0; i < str.length; i++) {
    var ch = str.charAt(i)
    var test = cur + ch
    if (ctx.measureText(test).width > maxWidth && cur.length > 0) {
      lines.push(cur)
      cur = ch
      if (lines.length >= maxLines) {
        var last = lines[maxLines - 1]
        while (last.length > 1 && ctx.measureText(last + '…').width > maxWidth) {
          last = last.slice(0, -1)
        }
        lines[maxLines - 1] = last + '…'
        return lines
      }
    } else {
      cur = test
    }
  }
  if (cur) lines.push(cur)
  return lines
}

// 缩略图和高清导出共用逻辑像素与换行计算。优先保留时间、课名和地点，避免裁掉半行。
function drawCourseText(ctx, item, x, y, w, h, nameSize, showTeacher) {
  var pad = Math.max(3, Math.min(10, Math.floor(h * 0.07)))
  var width = w - pad * 2
  var room = h - pad * 2
  if (width <= 0 || room <= 0) return
  var hasTeacher = showTeacher && item.teacher
  var required = 1 + (item.cardTime ? 0.84 : 0) + (item.location ? 0.84 : 0) + (hasTeacher ? 0.78 : 0)
  // 单节小卡片先缩小到合适字号，仍不足时按完整行数截断。
  var size = Math.min(nameSize, Math.max(13, Math.floor(room / (required * 1.2))))
  var sub = Math.round(size * 0.83)
  var teacher = Math.round(size * 0.76)
  var nameH = Math.ceil(size * 1.18)
  var subH = Math.ceil(sub * 1.18)
  var teacherH = Math.ceil(teacher * 1.18)
  var textY = y + pad
  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y, w, h)
  ctx.clip()
  ctx.fillStyle = '#FFFFFF'
  ctx.textBaseline = 'middle'
  if (item.cardTime && room >= subH + nameH) {
    ctx.font = 'bold ' + sub + 'px sans-serif'
    ctx.textAlign = 'center'
    var timeWidth = ctx.measureText(item.cardTime).width
    if (timeWidth > width) ctx.font = 'bold ' + Math.max(10, Math.floor(sub * width / timeWidth)) + 'px sans-serif'
    ctx.fillText(item.cardTime, x + w / 2, textY + subH / 2)
    textY += subH
    room -= subH
  }
  ctx.textAlign = 'left'
  function field(text, font, lineHeight, reserve, limit, color) {
    if (!text || room < lineHeight) return
    var count = Math.max(1, Math.min(limit, Math.floor((room - reserve) / lineHeight)))
    ctx.font = font + 'px sans-serif'
    ctx.fillStyle = color
    var lines = wrapTextLines(ctx, text, width, count)
    for (var i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], x + pad, textY + lineHeight / 2)
      textY += lineHeight
      room -= lineHeight
    }
  }
  var reserveTeacher = hasTeacher ? teacherH : 0
  field(item.name, 'bold ' + size, nameH, (item.location ? subH : 0) + reserveTeacher, 6, '#FFFFFF')
  field(item.location, sub, subH, reserveTeacher, 4, 'rgba(255,255,255,0.94)')
  if (hasTeacher) field(item.teacher, teacher, teacherH, 0, 2, 'rgba(255,255,255,0.84)')
  ctx.restore()
}

function parseGradientHexes(gradStr) {
  if (!gradStr) return ['#E8F3FF', '#F5FAFF', '#E3F6F5']
  var matches = gradStr.match(/#[0-9A-Fa-f]{6}/g)
  if (matches && matches.length >= 2) return matches
  return ['#E8F3FF', '#F5FAFF', '#E3F6F5']
}

function hexLuminance(hex) {
  var m = /^#?([0-9A-Fa-f]{6})$/.exec(String(hex || '').trim())
  if (!m) return 245
  var n = parseInt(m[1], 16)
  var r = (n >> 16) & 255
  var g = (n >> 8) & 255
  var b = n & 255
  return 0.299 * r + 0.587 * g + 0.114 * b
}

function effectiveLuminance(baseLum, mediaOpacity, scrimOpacity) {
  var op = (typeof mediaOpacity === 'number') ? mediaOpacity : 1
  var sc = (typeof scrimOpacity === 'number') ? scrimOpacity : 0
  var overWhite = baseLum * op + 255 * (1 - op)
  return overWhite * (1 - sc) + 255 * sc
}

Page({
  data: {
    activeTheme: theme.getThemeById('ocean-blue'),
    activeWeek: 1,
    totalWeeks: 19,
    weekOptions: ['第1周'],
    semesterName: '',
    days: [],
    dayColumns: [[], [], [], [], []],

    activeTab: 'layout',
    showWeekend: false,
    showNonCurrentWeek: false,
    showTeacher: false,
    bgMode: 'theme',
    glassMode: 'header',
    isLightText: false,
    cardOpacity: 92,
    topOffset: 24,
    bottomOffset: 12,
    sideOffset: 3,
    fontScale: 100,
    expanded: false,
    lockDate: '',
    showLockMock: true,

    previewW: 196,
    previewH: 425,
    canvasW: 1170,
    canvasH: 2535,

    wpBgStyle: '',
    wpBgImage: '',
    wpBgGradient: '',
    wpBgImgStyle: '',
    wpBgGradStyle: '',
    wpScrimOpacity: 0,

    exporting: false,
  },

  onLoad: function () {
    var spec = getDeviceScreenSpec()
    var initSize = fitPreviewIntoBox(spec.winW * 0.62, spec.winH * 0.48, spec.ratio)
    this._deviceRatio = spec.ratio
    this._normalPreview = initSize
    var ap = theme.getAppearance()
    var date = new Date()
    this._weekendTouched = false
    this.setData({
      topOffset: ap.wallpaperTop,
      bottomOffset: ap.wallpaperBottom,
      sideOffset: ap.wallpaperSide,
      fontScale: ap.wallpaperFont,
      lockDate: (date.getMonth() + 1) + '月' + date.getDate() + '日 星期' + WEEKDAY_HEAD[(date.getDay() + 6) % 7],
      previewW: initSize.previewW,
      previewH: initSize.previewH,
      canvasW: spec.canvasW,
      canvasH: spec.canvasH,
    })
    this.syncAppearanceState()
    this.loadScheduleData()
    this._rewardedAd = ad.createRewardedController({
      adUnitId: ad.WALLPAPER_REWARDED_UNIT_ID,
    })
    this._rewardedAd.init()
  },

  onReady: function () {
    var that = this
    this.fitPreview()
    wx.createSelectorQuery().in(this).select('#wallpaperPreview').fields({ node: true }).exec(function (res) {
      var canvas = res && res[0] && res[0].node
      if (!canvas || that._closed) return
      that._previewCanvas = canvas
      that.paintPreview()
    })
    this.updateAutoTextColor()
  },

  fitPreview: function () {
    var that = this
    wx.createSelectorQuery().in(this).select('.wp-stage').boundingClientRect(function (rect) {
      if (!rect || !rect.width || !rect.height || that._closed) return
      var fit = fitPreviewIntoBox(rect.width - 16, rect.height - 38, that._deviceRatio)
      that._normalPreview = fit
      if (!that.data.expanded) that.setData(fit)
    }).exec()
  },

  onResize: function () {
    if (this.data.expanded) this.setData({ expanded: false })
    this.fitPreview()
  },

  onTogglePreview: function () {
    var expanded = !this.data.expanded
    var spec = getDeviceScreenSpec()
    var size = expanded ? fitPreviewIntoBox(spec.winW - 20, spec.winH - 50, this._deviceRatio)
      : this._normalPreview
    this.setData({ expanded: expanded, previewW: size.previewW, previewH: size.previewH })
  },

  paintPreview: function () {
    var canvas = this._previewCanvas
    if (!canvas || this._closed) return
    var w = this.data.canvasW
    var h = this.data.canvasH
    // 使用较小的独立画布。导出和背景取色均不会改变预览尺寸。
    var target = Math.min(w, 810)
    if (canvas.width !== target) canvas.width = target
    var targetH = Math.round(h * target / w)
    if (canvas.height !== targetH) canvas.height = targetH
    var ctx = canvas.getContext('2d')
    ctx.clearRect(0, 0, target, targetH)
    ctx.save()
    ctx.scale(target / w, targetH / h)
    this.drawScheduleContent(ctx, w, h)
    ctx.restore()
  },

  queuePreview: function () {
    if (!this._previewCanvas || this._paintTimer || this._closed) return
    var that = this
    this._paintTimer = setTimeout(function () {
      that._paintTimer = null
      that.paintPreview()
    }, 32)
  },

  onShow: function () {
    this.syncAppearanceState()
    this.buildPreviewGrid()
  },

  onUnload: function () {
    this._closed = true
    if (this._paintTimer) clearTimeout(this._paintTimer)
    if (this._previewCanvas) this._previewCanvas.width = this._previewCanvas.height = 1
    this._previewCanvas = null
    this._sampleToken = (this._sampleToken || 0) + 1
    if (this._exportCanvas) this._exportCanvas.width = this._exportCanvas.height = 1
    this._exportCanvas = null
    if (this._rewardedAd) {
      this._rewardedAd.destroy()
      this._rewardedAd = null
    }
  },

  syncAppearanceState: function () {
    var activeTheme = theme.applyPageTheme(this, 'wallpaper')
    var ap = theme.getAppearance()
    var preset = ap.bgType === 'gradient' ? theme.getBgPresetById(ap.bgPresetId) : null
    var validImage = ap.bgType === 'image' && !!ap.bgImage
    var validGrad = ap.bgType === 'gradient' && !!preset
    var mediaOpacity = (ap.bgOpacity / 100).toFixed(2)
    var scrim = 0
    if (validImage) {
      scrim = Number((ap.bgScrim / 100).toFixed(2))
    } else if (validGrad) {
      scrim = Number(((ap.bgScrim * 0.35) / 100).toFixed(2))
    }

    this._appearance = ap
    this._activeTheme = activeTheme
    this._bgPreset = preset

    this.setData({
      activeTheme: activeTheme,
      wpBgImage: validImage ? ap.bgImage : '',
      wpBgGradient: validGrad ? preset.gradient : '',
      wpBgImgStyle: validImage
        ? ('filter:blur(' + ap.bgBlur + 'px);transform:scale(' + (ap.bgBlur > 0 ? '1.06' : '1') + ');opacity:' + mediaOpacity + ';')
        : '',
      wpBgGradStyle: validGrad
        ? ('background:' + preset.gradient + ';opacity:' + mediaOpacity + ';')
        : '',
      wpScrimOpacity: scrim,
    })
    this.updateBgStyle()
  },

  updateBgStyle: function () {
    var mode = this.data.bgMode
    var t = this._activeTheme || theme.getThemeById('ocean-blue')
    var bg = '#FFFFFF'
    if (mode === 'dark') {
      bg = '#12161F'
    } else if (mode === 'theme') {
      bg = t.pageBg || '#F5F7FB'
    }
    this.setData({
      wpBgStyle: 'background:' + bg + ';',
    })
    this.updateAutoTextColor()
  },

  updateAutoTextColor: function () {
    this.queuePreview()
    var mode = this.data.bgMode
    if (mode === 'dark') {
      this.setData({ isLightText: true })
      return
    }
    if (mode === 'white') {
      this.setData({ isLightText: false })
      return
    }
    var ap = this._appearance || theme.getAppearance()
    var t = this._activeTheme || theme.getThemeById('ocean-blue')
    var mediaOp = (ap.bgOpacity || 100) / 100
    var scrimOp = this.data.wpScrimOpacity || 0

    if (this.data.wpBgImage) {
      this.sampleImageLuminance(this.data.wpBgImage, mediaOp, scrimOp)
      return
    }

    if (this.data.wpBgGradient) {
      var stops = parseGradientHexes(this.data.wpBgGradient)
      var sum = 0
      var i
      for (i = 0; i < stops.length; i++) sum += hexLuminance(stops[i])
      var avgLum = sum / stops.length
      var finalLum = effectiveLuminance(avgLum, mediaOp, scrimOp)
      this.setData({ isLightText: finalLum < 150 })
      return
    }

    var pageLum = hexLuminance(t.pageBg || '#F5F7FB')
    this.setData({ isLightText: pageLum < 150 })
  },

  sampleImageLuminance: function (imagePath, mediaOp, scrimOp) {
    var that = this
    if (!imagePath || this.data.exporting) return
    var sampleKey = [imagePath, mediaOp, scrimOp].join("|")
    if (this._sampling === sampleKey) return
    if (this._sampleCache && this._sampleCache.key === sampleKey) {
      this.setData({ isLightText: this._sampleCache.value }); return
    }
    this._sampling = sampleKey
    var token = this._sampleToken = (this._sampleToken || 0) + 1
    var query = wx.createSelectorQuery().in(this)
    query.select('#wallpaperCanvas').fields({ node: true, size: true }).exec(function (res) {
      var canvas = res && res[0] && res[0].node
      if (token !== that._sampleToken) return
      if (!canvas || that.data.exporting) { that._sampling = null; return }
      var sampleSize = 32
      canvas.width = sampleSize
      canvas.height = sampleSize
      var ctx = canvas.getContext('2d')
      var img = canvas.createImage()
      img.onload = function () {
        if (token !== that._sampleToken || that.data.exporting) return
        that._sampling = null
        if (that.data.bgMode !== 'theme' || that.data.wpBgImage !== imagePath) return
        ctx.clearRect(0, 0, sampleSize, sampleSize)
        ctx.drawImage(img, 0, 0, sampleSize, sampleSize)
        try {
          var pixels = ctx.getImageData(0, 0, sampleSize, sampleSize).data
          var totalLum = 0
          var count = pixels.length / 4
          var i
          for (i = 0; i < pixels.length; i += 4) {
            totalLum += 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2]
          }
          var avgLum = count > 0 ? (totalLum / count) : 200
          var finalLum = effectiveLuminance(avgLum, mediaOp, scrimOp)
          that._sampleCache = { key: sampleKey, value: finalLum < 150 }
          that.setData({ isLightText: finalLum < 150 })
          that.queuePreview()
          canvas.width = canvas.height = 1
        } catch (e) { /* 忽略跨域或读取失败 */ } finally { canvas.width = canvas.height = 1 }
      }
      img.onerror = function () {
        if (token !== that._sampleToken) return
        that._sampling = null
        if (!that.data.exporting) canvas.width = canvas.height = 1
      }
      img.src = imagePath
    })
  },

  loadScheduleData: function () {
    var that = this
    var local = sync.loadLocalData()
    if (local && local.schedule) {
      this.applySchedule(sync.displaySchedule(local.schedule))
      return
    }
    sync.loadDataFor(this, 'schedule', function (page, data) {
      that.applySchedule(data)
    }).catch(function () {
      that.applySchedule(null)
    })
  },

  applySchedule: function (data) {
    var cfg = sync.loadTermConfig()
    var sem = (data && data.semester) || build.SEMESTER || {}
    var startDate = sem.startDate || cfg.semesterStartDate || ''
    var totalWeeks = sem.totalWeeks || cfg.semesterTotalWeeks || 19
    var courses = (data && Array.isArray(data.courses)) ? data.courses : []

    if (data && Array.isArray(data.terms) && data.terms.length > 0) {
      var curKey = (sem.yearText && sem.term) ? (sem.yearText + '-' + sem.term) : ''
      var matched = null
      var i
      for (i = 0; i < data.terms.length; i++) {
        if (data.terms[i] && data.terms[i].key === curKey) {
          matched = data.terms[i]
          break
        }
      }
      if (!matched) matched = data.terms[0]
      if (matched) {
        if (matched.startDate) startDate = matched.startDate
        if (matched.totalWeeks) totalWeeks = matched.totalWeeks
        if (Array.isArray(matched.courses)) courses = matched.courses
      }
    }

    var todayStr = fmtDate(new Date())
    var curWeek = startDate ? weekOfDate(todayStr, startDate, totalWeeks) : 1
    var weekOptions = []
    var w
    for (w = 1; w <= totalWeeks; w++) {
      weekOptions.push('第' + w + '周')
    }

    var key = (matched && matched.key) || (sem.yearText && sem.term ? sem.yearText + '-' + sem.term : '')
    courses = localStore.effectiveCourses(courses, key, totalWeeks).courses
    this._courses = courses
    this._sectionTimes = data && data.sectionTimes
    this._startDate = startDate
    this._totalWeeks = totalWeeks

    if (!this._weekendTouched) {
      this.setData({ showWeekend: this.hasWeekendCourses(curWeek, courses) })
    }

    this.setData({
      activeWeek: curWeek,
      totalWeeks: totalWeeks,
      weekOptions: weekOptions,
      semesterName: sem.name || '',
    })
    this.buildPreviewGrid()
  },

  hasWeekendCourses: function (week, courses) {
    var list = courses || this._courses || []
    var i
    for (i = 0; i < list.length; i++) {
      var c = list[i]
      if (!c) continue
      if ((c.day || 1) >= 6) {
        var hasWeeks = Array.isArray(c.weeks) && c.weeks.length > 0
        if (!hasWeeks || c.weeks.indexOf(week) >= 0) return true
      }
    }
    return false
  },

  buildPreviewGrid: function () {
    var week = this.data.activeWeek || 1
    var start = this._startDate || ''
    var courses = this._courses || []
    if (!this._weekendTouched && this.data.showWeekend !== this.hasWeekendCourses(week, courses)) {
      this.setData({ showWeekend: !this.data.showWeekend })
    }
    var dayCount = this.data.showWeekend ? 7 : 5
    var showNonCur = this.data.showNonCurrentWeek
    var t = this._activeTheme || theme.getThemeById('ocean-blue')
    var pal = (t && t.palette && t.palette.length) ? t.palette : ['#3B7DDD', '#1F9D7A', '#E06C4A']

    var days = []
    var d
    for (d = 1; d <= dayCount; d++) {
      if (start) {
        var dt = new Date(start + 'T00:00:00')
        dt.setDate(dt.getDate() + (week - 1) * 7 + (d - 1))
        days.push({
          label: WEEKDAY_HEAD[d - 1],
          date: pad2(dt.getMonth() + 1) + '/' + pad2(dt.getDate()),
        })
      } else {
        days.push({
          label: WEEKDAY_HEAD[d - 1],
          date: '',
        })
      }
    }

    var cols = []
    for (d = 0; d < dayCount; d++) cols.push([])

    var seen = {}
    var i
    for (i = 0; i < courses.length; i++) {
      var c = courses[i]
      if (!c) continue
      var dayIdx = (c.day || 1) - 1
      if (dayIdx < 0 || dayIdx >= dayCount) continue
      var hasWeeks = Array.isArray(c.weeks) && c.weeks.length > 0
      var active = hasWeeks ? c.weeks.indexOf(week) >= 0 : false
      if (!active && (!showNonCur || c.onceKey || (c.skippedWeeks && c.skippedWeeks.indexOf(week) >= 0))) continue

      var s = c.sectionStart || 1
      var e = c.sectionEnd || s
      if (s > MAX_SECTION) continue
      var visEnd = e > MAX_SECTION ? MAX_SECTION : e
      var key = c.name + '|' + dayIdx + '|' + s + '|' + e + '|' + (c.location || '')
      var prevSlot = seen[key]
      if (prevSlot && (prevSlot.active || !active)) continue

      var timing = scheduleUtil.resolveCourseRange(c, this._sectionTimes)
      var card = {
        key: key,
        cardTime: timing ? timing.cardTime : '',
        name: c.name || '',
        location: c.location || '',
        teacher: c.teacher || '',
        sectionStart: s,
        sectionEnd: visEnd,
        active: active,
        bgColor: pal[colorIndexOf(c.name, pal.length)],
      }
      if (prevSlot) {
        cols[dayIdx][prevSlot.index] = card
        seen[key] = { index: prevSlot.index, active: true }
      } else {
        seen[key] = { index: cols[dayIdx].length, active: active }
        cols[dayIdx].push(card)
      }
    }

    // 本周课程始终优先显示：过滤被本周课程完全覆盖的非本周灰卡，再按灰卡在下、本周卡在上排序
    for (d = 0; d < dayCount; d++) {
      var actives = cols[d].filter(function (it) { return it.active })
      cols[d] = cols[d].filter(function (it) {
        if (it.active) return true
        return !actives.some(function (a) {
          return a.sectionStart <= it.sectionStart && a.sectionEnd >= it.sectionEnd
        })
      })
      cols[d].sort(function (a, b) {
        if (a.active !== b.active) return a.active ? 1 : -1
        if (a.sectionStart !== b.sectionStart) return a.sectionStart - b.sectionStart
        return a.sectionEnd - b.sectionEnd
      })
    }

    this.setData({
      days: days,
      dayColumns: cols,
    })
    this.queuePreview()
  },

  // ── 交互事件 ──
  onWeekMinus: function () {
    var w = Math.max(1, this.data.activeWeek - 1)
    this.setData({ activeWeek: w })
    this.buildPreviewGrid()
  },

  onWeekPlus: function () {
    var w = Math.min(this.data.totalWeeks, this.data.activeWeek + 1)
    this.setData({ activeWeek: w })
    this.buildPreviewGrid()
  },

  onWeekPick: function (e) {
    var w = (parseInt(e.detail.value, 10) || 0) + 1
    this.setData({ activeWeek: w })
    this.buildPreviewGrid()
  },

  onSwitchTab: function (e) {
    var tab = e.currentTarget.dataset.tab
    if (tab) this.setData({ activeTab: tab })
  },

  onToggleWeekend: function (e) {
    this._weekendTouched = true
    this.setData({ showWeekend: !!e.detail.value })
    this.buildPreviewGrid()
  },

  onToggleNonCurrent: function (e) {
    this.setData({ showNonCurrentWeek: !!e.detail.value })
    this.buildPreviewGrid()
  },

  onToggleTeacher: function (e) {
    this.setData({ showTeacher: !!e.detail.value })
    this.queuePreview()
  },

  onSelectBgMode: function (e) {
    var mode = e.currentTarget.dataset.mode
    if (!mode) return
    this.setData({ bgMode: mode })
    this.updateBgStyle()
  },

  onSelectGlassMode: function (e) {
    var mode = e.currentTarget.dataset.mode
    if (!mode) return
    this.setData({ glassMode: mode })
    this.queuePreview()
  },

  onCardOpacityChanging: function (e) {
    var val = Number(e.detail.value)
    this.setData({
      cardOpacity: val,
    })
    this.queuePreview()
  },

  onCardOpacityChange: function (e) {
    this.onCardOpacityChanging(e)
  },

  onLayoutChanging: function (e) {
    var key = e.currentTarget.dataset.key
    var val = Math.round(Number(e.detail.value))
    if (!isFinite(val)) return
    if (key === 'topOffset') val = Math.max(10, Math.min(38, val))
    else if (key === 'bottomOffset') val = Math.max(0, Math.min(25, val))
    else if (key === 'sideOffset') val = Math.max(0, Math.min(15, val))
    else if (key === 'fontScale') val = Math.max(70, Math.min(135, val))
    else return
    if (this.data[key] === val) return
    var patch = {}
    patch[key] = val
    this.setData(patch)
    this.queuePreview()
  },

  onLayoutChange: function (e) {
    this.onLayoutChanging(e)
    theme.saveAppearance({
      wallpaperTop: this.data.topOffset,
      wallpaperBottom: this.data.bottomOffset,
      wallpaperSide: this.data.sideOffset,
      wallpaperFont: this.data.fontScale,
    })
  },

  onToggleLockMock: function (e) {
    this.setData({ showLockMock: !!e.detail.value })
  },

  onResetLayout: function () {
    var def = theme.DEFAULT_APPEARANCE || {}
    var topOffset = def.wallpaperTop != null ? def.wallpaperTop : 24
    var bottomOffset = def.wallpaperBottom != null ? def.wallpaperBottom : 12
    var sideOffset = def.wallpaperSide != null ? def.wallpaperSide : 3
    var fontScale = def.wallpaperFont != null ? def.wallpaperFont : 100
    this._weekendTouched = false
    var showWeekend = this.hasWeekendCourses(this.data.activeWeek, this._courses)
    theme.saveAppearance({
      wallpaperTop: topOffset,
      wallpaperBottom: bottomOffset,
      wallpaperSide: sideOffset,
      wallpaperFont: fontScale,
    })
    this.setData({
      topOffset: topOffset,
      bottomOffset: bottomOffset,
      sideOffset: sideOffset,
      fontScale: fontScale,
      cardOpacity: 92,
      glassMode: 'header',
      bgMode: 'theme',
      showWeekend: showWeekend,
      showNonCurrentWeek: false,
      showTeacher: false,
      showLockMock: true,
    })
    this.updateBgStyle()
    this.buildPreviewGrid()
    if (typeof wx !== 'undefined' && wx.showToast) {
      wx.showToast({ title: '已恢复默认排版', icon: 'success' })
    }
  },

  onGoAppearance: function () {
    wx.navigateTo({
      url: '/pages/appearance/appearance',
      fail: function () {
        wx.showToast({ title: '跳转失败', icon: 'none' })
      },
    })
  },

  // ── Canvas 2D 高清壁纸生成与保存 ──
  onExportWallpaper: function () {
    if (this.data.exporting) return
    var that = this
    var startExport = function () {
      that.doExportWallpaper()
    }
    if (!this._rewardedAd) {
      startExport()
      return
    }
    this._rewardedAd.requestUnlock({
      featureKey: 'wallpaper_export',
      modalTitle: '导出高清课表壁纸',
      modalContent: '观看一段简短激励视频即可解锁本次高清壁纸导出。无开屏及弹窗广告，用于支持小程序服务器与持续维护。',
      confirmText: '观看广告',
      cancelText: '暂不',
      notEndedText: '完整观看广告后即可导出壁纸',
      fallbackToast: '暂无可用广告，本次已临时放行',
      onProceed: startExport,
    })
  },

  doExportWallpaper: function () {
    if (this.data.exporting) return
    var that = this
    this._sampleToken = (this._sampleToken || 0) + 1
    this._sampling = null
    this.setData({ exporting: true })
    wx.showLoading({ title: '正在生成...', mask: true })

    var query = wx.createSelectorQuery().in(this)
    query.select('#wallpaperCanvas').fields({ node: true, size: true }).exec(function (res) {
      var canvas = res && res[0] && res[0].node
      if (!canvas) {
        that.finishExportError('画布初始化失败')
        return
      }
      that._exportCanvas = canvas
      var cw = that.data.canvasW
      var ch = that.data.canvasH
      canvas.width = cw
      canvas.height = ch
      var ctx = canvas.getContext('2d')
      that.renderWallpaperCanvas(canvas, ctx, cw, ch, function (err) {
        if (err) {
          that.finishExportError(err.message || '绘制失败')
          return
        }
        wx.canvasToTempFilePath({
          canvas: canvas,
          x: 0,
          y: 0,
          width: cw,
          height: ch,
          destWidth: cw,
          destHeight: ch,
          fileType: 'png',
          quality: 1,
          success: function (imgRes) {
            canvas.width = canvas.height = 1
            that._exportCanvas = null
            that.saveToPhotosAlbum(imgRes.tempFilePath)
          },
          fail: function () {
            that.finishExportError('导出图片失败')
          },
        })
      })
    })
  },

  finishExportError: function (msg) {
    if (this._exportCanvas) this._exportCanvas.width = this._exportCanvas.height = 1
    this._exportCanvas = null
    wx.hideLoading()
    this.setData({ exporting: false })
    wx.showToast({ title: msg || '导出失败', icon: 'none' })
  },

  renderWallpaperCanvas: function (canvas, ctx, cw, ch, done) {
    var that = this
    var bgMode = this.data.bgMode
    var ap = this._appearance || theme.getAppearance()
    var t = this._activeTheme || theme.getThemeById('ocean-blue')
    var preset = this._bgPreset

    function drawForeground() {
      that.drawScheduleContent(ctx, cw, ch)
      done(null)
    }

    ctx.clearRect(0, 0, cw, ch)

    if (bgMode === 'dark') {
      ctx.fillStyle = '#12161F'
      ctx.fillRect(0, 0, cw, ch)
      drawForeground()
      return
    }

    if (bgMode === 'white') {
      ctx.fillStyle = '#FFFFFF'
      ctx.fillRect(0, 0, cw, ch)
      drawForeground()
      return
    }

    // 跟随当前主题
    if (this.data.wpBgImage) {
      ctx.fillStyle = '#FFFFFF'
      ctx.fillRect(0, 0, cw, ch)
      var img = canvas.createImage()
      img.onload = function () {
        var iw = img.width || cw
        var ih = img.height || ch
        var scale = Math.max(cw / iw, ch / ih)
        var dw = iw * scale
        var dh = ih * scale
        var dx = (cw - dw) / 2
        var dy = (ch - dh) / 2
        ctx.save()
        ctx.globalAlpha = ap.bgOpacity / 100
        ctx.drawImage(img, dx, dy, dw, dh)
        ctx.restore()

        if (that.data.wpScrimOpacity > 0) {
          ctx.save()
          ctx.fillStyle = '#FFFFFF'
          ctx.globalAlpha = that.data.wpScrimOpacity
          ctx.fillRect(0, 0, cw, ch)
          ctx.restore()
        }
        drawForeground()
      }
      img.onerror = function () {
        ctx.fillStyle = t.pageBg || '#F5F7FB'
        ctx.fillRect(0, 0, cw, ch)
        drawForeground()
      }
      img.src = this.data.wpBgImage
      return
    }

    if (this.data.wpBgGradient && preset) {
      ctx.fillStyle = '#FFFFFF'
      ctx.fillRect(0, 0, cw, ch)
      var stops = parseGradientHexes(preset.gradient)
      var grad = ctx.createLinearGradient(0, 0, cw * 0.4, ch)
      grad.addColorStop(0, stops[0])
      if (stops.length >= 3) {
        grad.addColorStop(0.5, stops[1])
        grad.addColorStop(1, stops[2])
      } else {
        grad.addColorStop(1, stops[1])
      }
      ctx.save()
      ctx.globalAlpha = ap.bgOpacity / 100
      ctx.fillStyle = grad
      ctx.fillRect(0, 0, cw, ch)
      ctx.restore()
      if (that.data.wpScrimOpacity > 0) {
        ctx.save()
        ctx.fillStyle = '#FFFFFF'
        ctx.globalAlpha = that.data.wpScrimOpacity
        ctx.fillRect(0, 0, cw, ch)
        ctx.restore()
      }
      drawForeground()
      return
    }

    ctx.fillStyle = t.pageBg || '#F5F7FB'
    ctx.fillRect(0, 0, cw, ch)
    drawForeground()
  },

  drawScheduleContent: function (ctx, cw, ch) {
    var isDark = !!this.data.isLightText
    var isFullGlass = this.data.glassMode === 'full'
    // 两侧使用相同的屏宽百分比，表头、底板和网格一起收窄。
    var headerX = Math.max(2, Math.round(cw * this.data.sideOffset / 100))
    var headerY = Math.round(ch * (this.data.topOffset / 100))
    var headerW = cw - headerX * 2
    var padX = headerX + 20
    var topY = headerY + 20
    var headY = topY + 62
    var headH = 62
    var headerH = (headY + headH) - headerY + 14
    var bottom = Math.round(ch * (this.data.bottomOffset / 100))
    var padBottom = bottom + (isFullGlass ? 22 : 8)
    var fontScale = this.data.fontScale / 100

    // 0. 亚克力半透明浮窗底板（支持「仅表头」与「整周底板」两种模式）
    ctx.save()
    ctx.fillStyle = isDark ? 'rgba(18, 22, 31, 0.46)' : 'rgba(255, 255, 255, 0.66)'
    if (isFullGlass) {
      var fullH = ch - bottom - 2 - headerY
      fillRoundRect(ctx, headerX, headerY, headerW, fullH, 36)
    } else {
      fillRoundRect(ctx, headerX, headerY, headerW, headerH, 28)
    }
    ctx.strokeStyle = isDark ? 'rgba(255, 255, 255, 0.22)' : 'rgba(255, 255, 255, 0.85)'
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.restore()

    // 1. 顶部标题行：第 X 周 + 学期名
    ctx.fillStyle = isDark ? '#F9FAFB' : '#1A1F29'
    ctx.font = 'bold 42px sans-serif'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'
    ctx.fillText('第 ' + this.data.activeWeek + ' 周', padX, topY)

    if (this.data.semesterName) {
      ctx.fillStyle = isDark ? 'rgba(255,255,255,0.82)' : '#6B7280'
      ctx.font = '24px sans-serif'
      ctx.textAlign = 'right'
      var termText = wrapTextLines(ctx, this.data.semesterName, cw - 2 * padX - 245, 1)
      if (termText.length) ctx.fillText(termText[0], cw - padX, topY + 14)
    }

    // 2. 星期表头
    var days = this.data.days || []
    var dayCount = days.length || 5
    var secColW = 46
    var gridX = padX + secColW
    var gridW = cw - padX - gridX
    var colW = gridW / dayCount

    var d
    for (d = 0; d < days.length; d++) {
      var cx = gridX + d * colW + colW / 2
      ctx.fillStyle = isDark ? '#F3F4F6' : '#374151'
      ctx.font = 'bold 28px sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'top'
      ctx.fillText(days[d].label, cx, headY)

      if (days[d].date) {
        ctx.fillStyle = isDark ? 'rgba(255,255,255,0.72)' : '#9CA3AF'
        ctx.font = '20px sans-serif'
        ctx.fillText(days[d].date, cx, headY + 34)
      }
    }

    // 3. 节次网格与横线
    var gridY = headerY + headerH + 14
    var gridH = ch - padBottom - gridY
    var rowH = gridH / MAX_SECTION
    var r
    for (r = 0; r < MAX_SECTION; r++) {
      var ry = gridY + r * rowH
      ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.14)' : 'rgba(148,163,184,0.22)'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(gridX, ry)
      ctx.lineTo(gridX + gridW, ry)
      ctx.stroke()

      ctx.fillStyle = isDark ? 'rgba(255,255,255,0.68)' : '#9CA3AF'
      ctx.font = '22px sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(String(r + 1), padX + secColW / 2, ry + rowH / 2)
    }

    // 4. 课程卡片
    var cols = this.data.dayColumns || []
    var cardAlpha = this.data.cardOpacity / 100
    var showTeacher = this.data.showTeacher
    var cardGap = 5
    var nameSize = Math.round((dayCount <= 5 ? 26 : 22) * fontScale * cw / 1080)

    for (d = 0; d < dayCount; d++) {
      var list = cols[d] || []
      var i
      for (i = 0; i < list.length; i++) {
        var item = list[i]
        var x = gridX + d * colW + cardGap
        var y = gridY + (item.sectionStart - 1) * rowH + 4
        var w = colW - cardGap * 2
        var h = (item.sectionEnd - item.sectionStart + 1) * rowH - 8
        if (h <= 0) continue

        ctx.save()
        ctx.globalAlpha = item.active ? cardAlpha : 0.45
        ctx.fillStyle = item.active ? item.bgColor : '#9CA3AF'
        fillRoundRect(ctx, x, y, w, h, 16)
        ctx.restore()

        drawCourseText(ctx, item, x, y, w, h, nameSize, showTeacher)
      }
    }
  },

  saveToPhotosAlbum: function (tempFilePath) {
    var that = this
    wx.saveImageToPhotosAlbum({
      filePath: tempFilePath,
      success: function () {
        ad.consumePendingCredit('wallpaper_export')
        wx.hideLoading()
        that.setData({ exporting: false })
        wx.showToast({ title: '已保存到相册', icon: 'success' })
      },
      fail: function (err) {
        wx.hideLoading()
        that.setData({ exporting: false })
        var msg = (err && err.errMsg) || ''
        if (msg.indexOf('auth deny') >= 0 || msg.indexOf('authorize') >= 0) {
          wx.showModal({
            title: '需要相册权限',
            content: '请在设置中开启「添加到相册」权限，以便保存课表壁纸',
            confirmText: '去设置',
            cancelText: '取消',
            success: function (res) {
              if (res && res.confirm) wx.openSetting()
            },
            fail: function () { wx.showToast({ title: '请在设置中开启相册权限', icon: 'none' }) },
          })
          return
        }
        if (msg.indexOf('cancel') >= 0) return
        wx.showToast({ title: '保存失败，请重试', icon: 'none' })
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
