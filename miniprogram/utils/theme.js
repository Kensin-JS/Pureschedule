// utils/theme.js —— 全局主题配色与自定义背景状态管理（严格 ES5）
var APPEARANCE_KEY = 'appAppearance'

var THEME_PRESETS = [
  {
    id: 'ocean-blue',
    name: '海大蔚蓝',
    primary: '#1A64B8',
    primaryDark: '#0A366A',
    primaryContainer: '#D8E7FF',
    onPrimaryContainer: '#0A366A',
    accent: '#3B7DDD',
    pageBg: '#F5F7FB',
    tintBg: '#EFF3F9',
    border: '#E8EDF5',
    todayBg: '#EEF4FC',
    palette: ['#3B7DDD', '#1F9D7A', '#E06C4A', '#7E57C2', '#D9822B', '#2E8BC0', '#C85A82', '#4F8A4B', '#5C6BC0', '#00897B'],
  },
  {
    id: 'forest-mint',
    name: '薄荷森绿',
    primary: '#157A5E',
    primaryDark: '#084735',
    primaryContainer: '#D2F3E7',
    onPrimaryContainer: '#084735',
    accent: '#1F8E6F',
    pageBg: '#F4F9F7',
    tintBg: '#EBF4F0',
    border: '#DFECE6',
    todayBg: '#E8F6F0',
    palette: ['#1F8E6F', '#2E7D9B', '#D97B48', '#5E7CE2', '#9F6B43', '#3E9A74', '#B85D7A', '#4B8B5A', '#3D7A80', '#7C6FB0'],
  },
  {
    id: 'iris-violet',
    name: '鸢尾淡紫',
    primary: '#5B4BC4',
    primaryDark: '#2D1F7A',
    primaryContainer: '#E6E0FF',
    onPrimaryContainer: '#2D1F7A',
    accent: '#6858D6',
    pageBg: '#F7F6FC',
    tintBg: '#F0EEFA',
    border: '#E6E2F5',
    todayBg: '#EFEBFB',
    palette: ['#6858D6', '#2F9599', '#D66B6B', '#8E5EA2', '#C77D3E', '#4F77D4', '#B55B89', '#4A9171', '#7A68C8', '#3F86A6'],
  },
  {
    id: 'warm-amber',
    name: '琥珀暖橘',
    primary: '#C25E1A',
    primaryDark: '#6B2D05',
    primaryContainer: '#FFE4D1',
    onPrimaryContainer: '#6B2D05',
    accent: '#D46B27',
    pageBg: '#FCF8F4',
    tintBg: '#F7EFE7',
    border: '#EFE2D6',
    todayBg: '#FDF1E6',
    palette: ['#D46B27', '#2E8B7D', '#B8524A', '#7862B8', '#BA8B2C', '#3A7CA5', '#C25978', '#5A8F4E', '#A86442', '#4E8285'],
  },
  {
    id: 'sakura-rose',
    name: '绯樱莓粉',
    primary: '#BD446B',
    primaryDark: '#681834',
    primaryContainer: '#FFDCE6',
    onPrimaryContainer: '#681834',
    accent: '#C95279',
    pageBg: '#FCF6F8',
    tintBg: '#F7EDF1',
    border: '#EFE0E6',
    todayBg: '#FCEBF0',
    palette: ['#C95279', '#3D8C83', '#D97A54', '#7C62B8', '#B87A46', '#4A7BB8', '#A64D79', '#5A9268', '#8C5E8A', '#3B8A9C'],
  },
  {
    id: 'graphite-ink',
    name: '极简石墨',
    primary: '#2F3640',
    primaryDark: '#161A20',
    primaryContainer: '#E3E7EE',
    onPrimaryContainer: '#161A20',
    accent: '#4A6B82',
    pageBg: '#F6F7F8',
    tintBg: '#EDEFF2',
    border: '#E2E5EA',
    todayBg: '#ECEFF3',
    palette: ['#4A6B82', '#557A6E', '#8F6A56', '#675F80', '#8A7652', '#497B8C', '#8C5B6E', '#5D7D59', '#5B677D', '#6D7A72'],
  },
  {
    id: 'teal-lagoon',
    name: '碧海青岚',
    primary: '#0F766E',
    primaryDark: '#064E3B',
    primaryContainer: '#CCFBF1',
    onPrimaryContainer: '#064E3B',
    accent: '#14B8A6',
    pageBg: '#F3FAF9',
    tintBg: '#E7F5F3',
    border: '#D5ECE8',
    todayBg: '#E4F7F4',
    palette: ['#0D9488', '#2563EB', '#D97706', '#7C3AED', '#059669', '#0284C7', '#DB2777', '#65A30D', '#4F46E5', '#EA580C'],
  },
  {
    id: 'crimson-coral',
    name: '绯霞丹红',
    primary: '#C0392B',
    primaryDark: '#6E1810',
    primaryContainer: '#FFDAD6',
    onPrimaryContainer: '#6E1810',
    accent: '#E15241',
    pageBg: '#FCF6F5',
    tintBg: '#F8ECEA',
    border: '#EFE0DD',
    todayBg: '#FDECE9',
    palette: ['#D6453A', '#1E88E5', '#00897B', '#8E24AA', '#F4511E', '#3949AB', '#C2185B', '#43A047', '#6D4C41', '#039BE5'],
  },
  {
    id: 'indigo-dusk',
    name: '暮色靛青',
    primary: '#3949AB',
    primaryDark: '#1A237E',
    primaryContainer: '#DCE1FF',
    onPrimaryContainer: '#1A237E',
    accent: '#5C6BC0',
    pageBg: '#F5F6FC',
    tintBg: '#ECEFF9',
    border: '#DFE3F4',
    todayBg: '#E8ECFA',
    palette: ['#3F51B5', '#009688', '#E65100', '#7B1FA2', '#0277BD', '#2E7D32', '#C2185B', '#F9A825', '#5D4037', '#00838F'],
  },
  {
    id: 'olive-matcha',
    name: '抹茶青柠',
    primary: '#557A2E',
    primaryDark: '#2D4415',
    primaryContainer: '#E3F3CC',
    onPrimaryContainer: '#2D4415',
    accent: '#689F38',
    pageBg: '#F7FAF3',
    tintBg: '#EFF5E7',
    border: '#E1ECD4',
    todayBg: '#ECF4E1',
    palette: ['#689F38', '#00897B', '#D84315', '#5E35B1', '#1E88E5', '#8D6E63', '#C0CA33', '#AD1457', '#039BE5', '#546E7A'],
  },
]

var BG_PRESETS = [
  {
    id: 'sea-breeze',
    name: '海风微光',
    gradient: 'linear-gradient(160deg, #E8F3FF 0%, #F5FAFF 52%, #E3F6F5 100%)',
    darkGradient: 'linear-gradient(160deg, #0D1B2E 0%, #101A29 52%, #0C2329 100%)',
  },
  {
    id: 'aurora-mist',
    name: '极光柔雾',
    gradient: 'linear-gradient(155deg, #ECE8FF 0%, #F7F5FF 48%, #E4F5F2 100%)',
    darkGradient: 'linear-gradient(155deg, #1B1633 0%, #141626 48%, #0E2424 100%)',
  },
  {
    id: 'warm-paper',
    name: '暖阳米纸',
    gradient: 'linear-gradient(160deg, #FFF3E4 0%, #FFFBF5 55%, #FDECE2 100%)',
    darkGradient: 'linear-gradient(160deg, #241A14 0%, #1A1512 55%, #261816 100%)',
  },
  {
    id: 'sakura-dusk',
    name: '樱落微醺',
    gradient: 'linear-gradient(155deg, #FFE8F0 0%, #FFF7FA 50%, #F0EAFF 100%)',
    darkGradient: 'linear-gradient(155deg, #2A1622 0%, #1A1420 50%, #1C162B 100%)',
  },
]

var CUSTOM_QUICK_COLORS = [
  '#2B6CB0', '#0EA5E9', '#0D9488', '#16A34A',
  '#65A30D', '#D97706', '#EA580C', '#DC2626',
  '#DB2777', '#9333EA', '#4F46E5', '#334155',
]

var DEFAULT_APPEARANCE = {
  themeId: 'ocean-blue',
  customPrimary: '#2B6CB0',
  bgType: 'none',
  bgPresetId: '',
  bgImage: '',
  bgBlur: 2,
  bgScrim: 45,
  bgOpacity: 100,
  bgScope: 'all',
  weekAnim: 'light',
  emptyDayEncouragement: true,
  wallpaperTop: 24,
  wallpaperBottom: 12,
  wallpaperSide: 3,
  wallpaperFont: 100,
  darkMode: 'light',
}

function getSystemTheme() {
  try {
    if (typeof wx !== 'undefined') {
      if (typeof wx.getAppBaseInfo === 'function') {
        var base = wx.getAppBaseInfo()
        if (base && base.theme === 'dark') return 'dark'
        if (base && base.theme === 'light') return 'light'
      }
      if (typeof wx.getSystemInfoSync === 'function') {
        var sys = wx.getSystemInfoSync()
        if (sys && sys.theme === 'dark') return 'dark'
      }
    }
  } catch (e) { /* 忽略不支持系统主题的运行环境 */ }
  return 'light'
}

function resolveIsDark(ap) {
  var mode = (ap && ap.darkMode) ? ap.darkMode : 'light'
  if (mode === 'dark') return true
  if (mode === 'system') return getSystemTheme() === 'dark'
  return false
}

function buildDarkTheme(lightTheme) {
  var base = lightTheme || THEME_PRESETS[0]
  var primary = mixHex(base.primary || '#1A64B8', '#FFFFFF', 0.34)
  var primaryDark = mixHex(base.primary || '#1A64B8', '#FFFFFF', 0.68)
  var primaryContainer = mixHex(base.primary || '#1A64B8', '#0F172A', 0.66)
  var onPrimaryContainer = mixHex(base.primary || '#1A64B8', '#FFFFFF', 0.80)
  var accent = mixHex(base.accent || base.primary || '#3B7DDD', '#FFFFFF', 0.24)
  var pageBg = mixHex('#0E131B', base.primary || '#1A64B8', 0.05)
  var tintBg = mixHex('#18212E', base.primary || '#1A64B8', 0.08)
  var todayBg = mixHex('#182233', base.primary || '#1A64B8', 0.18)
  var srcPal = Array.isArray(base.palette) ? base.palette : THEME_PRESETS[0].palette
  var palette = []
  var i
  for (i = 0; i < srcPal.length; i++) {
    var hsl = hexToHsl(srcPal[i])
    var nextL = hsl.l > 50 ? 48 : hsl.l
    palette.push(hslToHex(hsl.h, hsl.s, nextL))
  }
  return {
    id: base.id,
    name: base.name,
    primary: primary,
    primaryDark: primaryDark,
    primaryContainer: primaryContainer,
    onPrimaryContainer: onPrimaryContainer,
    accent: accent,
    pageBg: pageBg,
    tintBg: tintBg,
    border: '#263143',
    todayBg: todayBg,
    palette: palette,
  }
}

function cloneObj(obj) {
  var out = {}
  if (!obj || typeof obj !== 'object') return out
  var keys = Object.keys(obj)
  var i
  for (i = 0; i < keys.length; i++) {
    var k = keys[i]
    out[k] = Array.isArray(obj[k]) ? obj[k].slice() : obj[k]
  }
  return out
}

function clampInt(val, min, max, fallback) {
  var n = parseInt(val, 10)
  if (isNaN(n)) return fallback
  if (n < min) return min
  if (n > max) return max
  return n
}

function clampNum(val, min, max, fallback) {
  var n = Number(val)
  if (isNaN(n)) return fallback
  if (n < min) return min
  if (n > max) return max
  return n
}

function toHex2(n) {
  var c = clampInt(Math.round(n), 0, 255, 0)
  var s = c.toString(16).toUpperCase()
  return s.length < 2 ? ('0' + s) : s
}

function normalizeHex(hex, fallback) {
  var fb = (typeof fallback === 'string' && /^#[0-9A-Fa-f]{6}$/.test(fallback))
    ? fallback.toUpperCase()
    : '#2B6CB0'
  if (typeof hex !== 'string') return fb
  var trimmed = hex.replace(/^\s+|\s+$/g, '')
  if (trimmed.charAt(0) === '#') trimmed = trimmed.slice(1)
  if (/^[0-9A-Fa-f]{3}$/.test(trimmed)) {
    var u3 = trimmed.toUpperCase()
    return '#'
      + u3.charAt(0) + u3.charAt(0)
      + u3.charAt(1) + u3.charAt(1)
      + u3.charAt(2) + u3.charAt(2)
  }
  if (/^[0-9A-Fa-f]{6}$/.test(trimmed)) {
    return '#' + trimmed.toUpperCase()
  }
  return fb
}

function hexToRgb(hex) {
  var norm = normalizeHex(hex, '#2B6CB0')
  return {
    r: parseInt(norm.slice(1, 3), 16),
    g: parseInt(norm.slice(3, 5), 16),
    b: parseInt(norm.slice(5, 7), 16),
  }
}

function rgbToHex(r, g, b) {
  return '#' + toHex2(r) + toHex2(g) + toHex2(b)
}

function mixHex(hexA, hexB, weightB) {
  var a = hexToRgb(hexA)
  var b = hexToRgb(hexB)
  var w = clampNum(weightB, 0, 1, 0.5)
  var wA = 1 - w
  return rgbToHex(
    a.r * wA + b.r * w,
    a.g * wA + b.g * w,
    a.b * wA + b.b * w
  )
}

function rgbToHsl(r, g, b) {
  var rn = clampNum(r, 0, 255, 0) / 255
  var gn = clampNum(g, 0, 255, 0) / 255
  var bn = clampNum(b, 0, 255, 0) / 255
  var max = Math.max(rn, gn, bn)
  var min = Math.min(rn, gn, bn)
  var d = max - min
  var l = (max + min) / 2
  var h = 0
  var s = 0
  if (d !== 0) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === rn) {
      h = (gn - bn) / d + (gn < bn ? 6 : 0)
    } else if (max === gn) {
      h = (bn - rn) / d + 2
    } else {
      h = (rn - gn) / d + 4
    }
    h = h / 6
  }
  return {
    h: Math.round(h * 360) % 360,
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  }
}

function hue2rgb(p, q, t) {
  var tt = t
  if (tt < 0) tt += 1
  if (tt > 1) tt -= 1
  if (tt < 1 / 6) return p + (q - p) * 6 * tt
  if (tt < 1 / 2) return q
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6
  return p
}

function hslToRgb(h, s, l) {
  var hv = h
  var sv = s
  var lv = l
  if (typeof h === 'object' && h !== null) {
    hv = h.h
    sv = h.s
    lv = h.l
  }
  var hn = (((Number(hv) || 0) % 360) + 360) % 360 / 360
  var sn = clampNum(sv, 0, 100, 50) / 100
  var ln = clampNum(lv, 0, 100, 50) / 100
  var r, g, b
  if (sn === 0) {
    r = ln
    g = ln
    b = ln
  } else {
    var q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn
    var p = 2 * ln - q
    r = hue2rgb(p, q, hn + 1 / 3)
    g = hue2rgb(p, q, hn)
    b = hue2rgb(p, q, hn - 1 / 3)
  }
  return {
    r: Math.round(r * 255),
    g: Math.round(g * 255),
    b: Math.round(b * 255),
  }
}

function hexToHsl(hex) {
  var rgb = hexToRgb(hex)
  return rgbToHsl(rgb.r, rgb.g, rgb.b)
}

function hslToHex(h, s, l) {
  var rgb = hslToRgb(h, s, l)
  return rgbToHex(rgb.r, rgb.g, rgb.b)
}

function buildCustomTheme(primaryHex) {
  var primary = normalizeHex(primaryHex, DEFAULT_APPEARANCE.customPrimary)
  var hsl = hexToHsl(primary)
  var primaryDark = mixHex(primary, '#08101C', 0.52)
  var primaryContainer = mixHex(primary, '#FFFFFF', 0.84)
  var accent = mixHex(primary, '#FFFFFF', 0.14)
  var pageBg = mixHex(primary, '#F8FAFC', 0.94)
  var tintBg = mixHex(primary, '#F4F6FA', 0.89)
  var border = mixHex(primary, '#ECF0F5', 0.84)
  var todayBg = mixHex(primary, '#FFFFFF', 0.90)

  var offsets = [0, 145, 25, 260, 42, 188, 325, 108, 222, 168]
  var satBase = hsl.s < 25 ? 40 : clampInt(hsl.s, 52, 74, 64)
  var palette = []
  var i
  for (i = 0; i < offsets.length; i++) {
    var hi = (hsl.h + offsets[i]) % 360
    var si = i === 0
      ? clampInt(hsl.s < 25 ? 36 : hsl.s, 36, 76, 62)
      : clampInt(satBase + ((i % 3) - 1) * 5, 42, 74, 60)
    var isWarmBrightHue = hi >= 45 && hi <= 175
    var li = isWarmBrightHue
      ? (38 + (i % 3) * 2)
      : (45 + (i % 3) * 2)
    if (i === 0 && hsl.s < 25) {
      li = clampInt(hsl.l, 34, 46, 40)
    }
    palette.push(hslToHex(hi, si, li))
  }

  return {
    id: 'custom',
    name: '自定义配色',
    primary: primary,
    primaryDark: primaryDark,
    primaryContainer: primaryContainer,
    onPrimaryContainer: primaryDark,
    accent: accent,
    pageBg: pageBg,
    tintBg: tintBg,
    border: border,
    todayBg: todayBg,
    palette: palette,
  }
}

function getThemePresets() {
  var list = []
  var i
  for (i = 0; i < THEME_PRESETS.length; i++) {
    list.push(cloneObj(THEME_PRESETS[i]))
  }
  return list
}

function getBgPresets() {
  var list = []
  var i
  for (i = 0; i < BG_PRESETS.length; i++) {
    list.push(cloneObj(BG_PRESETS[i]))
  }
  return list
}

function getThemeById(id, appearance) {
  if (id === 'custom') {
    var hex = (appearance && appearance.customPrimary)
      ? appearance.customPrimary
      : getAppearance().customPrimary
    return buildCustomTheme(hex)
  }
  var i
  for (i = 0; i < THEME_PRESETS.length; i++) {
    if (THEME_PRESETS[i].id === id) return cloneObj(THEME_PRESETS[i])
  }
  return cloneObj(THEME_PRESETS[0])
}

function getActiveTheme(appearance) {
  var ap = (appearance && typeof appearance === 'object')
    ? normalizeAppearance(appearance)
    : getAppearance()
  return getThemeById(ap.themeId, ap)
}

function getBgPresetById(id) {
  if (!id) return null
  var i
  for (i = 0; i < BG_PRESETS.length; i++) {
    if (BG_PRESETS[i].id === id) return cloneObj(BG_PRESETS[i])
  }
  return null
}

function normalizeAppearance(raw) {
  var base = cloneObj(DEFAULT_APPEARANCE)
  if (!raw || typeof raw !== 'object') return base

  base.customPrimary = normalizeHex(raw.customPrimary, DEFAULT_APPEARANCE.customPrimary)

  if (raw.themeId === 'custom') {
    base.themeId = 'custom'
  } else {
    var theme = getThemeById(raw.themeId)
    base.themeId = theme.id
  }

  var bgType = raw.bgType
  if (bgType === 'gradient') {
    var preset = getBgPresetById(raw.bgPresetId)
    if (preset) {
      base.bgType = 'gradient'
      base.bgPresetId = preset.id
      base.bgImage = typeof raw.bgImage === 'string' ? raw.bgImage : ''
    }
  } else if (bgType === 'image') {
    var img = typeof raw.bgImage === 'string' ? raw.bgImage : ''
    if (img) {
      base.bgType = 'image'
      base.bgImage = img
      base.bgPresetId = typeof raw.bgPresetId === 'string' ? raw.bgPresetId : ''
    }
  } else {
    base.bgType = 'none'
    base.bgPresetId = ''
    base.bgImage = ''
  }

  base.bgBlur = clampInt(raw.bgBlur, 0, 12, DEFAULT_APPEARANCE.bgBlur)
  base.bgScrim = clampInt(raw.bgScrim, 0, 85, DEFAULT_APPEARANCE.bgScrim)
  base.bgOpacity = clampInt(raw.bgOpacity, 20, 100, DEFAULT_APPEARANCE.bgOpacity)
  base.bgScope = raw.bgScope === 'index' ? 'index' : 'all'
  base.emptyDayEncouragement = raw.emptyDayEncouragement !== false
  base.wallpaperTop = clampInt(raw.wallpaperTop, 10, 38, DEFAULT_APPEARANCE.wallpaperTop)
  base.wallpaperBottom = clampInt(raw.wallpaperBottom, 0, 25, DEFAULT_APPEARANCE.wallpaperBottom)
  base.wallpaperSide = clampInt(raw.wallpaperSide, 0, 15, DEFAULT_APPEARANCE.wallpaperSide)
  base.wallpaperFont = clampInt(raw.wallpaperFont, 70, 135, DEFAULT_APPEARANCE.wallpaperFont)
  base.weekAnim = (raw.weekAnim === 'off' || raw.weekAnim === 'light' || raw.weekAnim === 'vivid')
    ? raw.weekAnim
    : DEFAULT_APPEARANCE.weekAnim
  base.darkMode = (raw.darkMode === 'light' || raw.darkMode === 'dark' || raw.darkMode === 'system')
    ? raw.darkMode
    : DEFAULT_APPEARANCE.darkMode
  return base
}

var appearanceCache = null

function invalidateAppearanceCache() { appearanceCache = null }

function getAppearance() {
  if (appearanceCache) return cloneObj(appearanceCache)
  try {
    if (typeof wx !== 'undefined' && typeof wx.getStorageSync === 'function') {
      var stored = wx.getStorageSync(APPEARANCE_KEY)
      if (stored && typeof stored === 'object') {
        appearanceCache = normalizeAppearance(stored)
        return cloneObj(appearanceCache)
      }
    }
  } catch (e) {
    /* 容错回退默认配置 */
  }
  appearanceCache = cloneObj(DEFAULT_APPEARANCE)
  return cloneObj(appearanceCache)
}

function saveAppearance(patch) {
  var current = getAppearance()
  var merged = cloneObj(current)
  if (patch && typeof patch === 'object') {
    var keys = Object.keys(patch)
    var i
    for (i = 0; i < keys.length; i++) {
      var k = keys[i]
      merged[k] = patch[k]
    }
  }
  var next = normalizeAppearance(merged)
  try {
    wx.setStorageSync(APPEARANCE_KEY, next)
  } catch (e) {
    if (typeof wx !== 'undefined' && wx.showToast) wx.showToast({ title: '外观未保存，请检查存储空间', icon: 'none' })
    return null
  }
  appearanceCache = cloneObj(next)
  if (current.bgImage && current.bgImage !== next.bgImage) removeCustomBgFile(current.bgImage)
  return next
}

function isManagedBgFile(filePath) {
  if (!filePath || typeof filePath !== 'string') return false
  if (typeof wx === 'undefined' || !wx.env || !wx.env.USER_DATA_PATH) return false
  var root = String(wx.env.USER_DATA_PATH)
  if (filePath.indexOf(root) !== 0) return false
  var tail = filePath.slice(root.length)
  if (!tail || (tail.charAt(0) !== '/' && tail.charAt(0) !== '\\')) return false
  var name = tail.slice(1)
  return name.indexOf('custom_bg_') === 0
}

function removeCustomBgFile(filePath) {
  if (!isManagedBgFile(filePath)) return false
  try {
    if (typeof wx !== 'undefined' && typeof wx.getFileSystemManager === 'function') {
      var fs = wx.getFileSystemManager()
      if (fs && typeof fs.unlink === 'function') {
        fs.unlink({
          filePath: filePath,
          success: function () {},
          fail: function () {},
        })
        return true
      }
    }
  } catch (e) {
    /* 忽略删除失败 */
  }
  return false
}

function resetAppearance() {
  return saveAppearance(cloneObj(DEFAULT_APPEARANCE))
}

function extractExt(filePath) {
  var s = String(filePath || '')
  var q = s.indexOf('?')
  if (q >= 0) s = s.slice(0, q)
  var dot = s.lastIndexOf('.')
  if (dot < 0) return '.jpg'
  var ext = s.slice(dot)
  return /^\.[a-zA-Z0-9]{1,8}$/.test(ext) ? ext.toLowerCase() : '.jpg'
}

function saveCustomBgTempFile(tempPath, callback) {
  return new Promise(function (resolve, reject) {
    function done(err, savedPath) {
      if (typeof callback === 'function') {
        try { callback(err, savedPath) } catch (cbErr) { /* 忽略 */ }
      }
      if (err) reject(err)
      else resolve(savedPath)
    }

    if (!tempPath || typeof tempPath !== 'string') {
      done(new Error('无效的图片路径'))
      return
    }
    if (typeof wx === 'undefined' || !wx.env || !wx.env.USER_DATA_PATH || typeof wx.getFileSystemManager !== 'function') {
      done(new Error('当前环境不支持持久化背景图片'))
      return
    }
    var fs
    try {
      fs = wx.getFileSystemManager()
    } catch (e) {
      done(e)
      return
    }
    if (!fs) {
      done(new Error('文件系统不可用'))
      return
    }

    var prev = getAppearance()
    var prevImage = prev && prev.bgImage ? prev.bgImage : ''
    var destPath = wx.env.USER_DATA_PATH + '/custom_bg_' + Date.now() + extractExt(tempPath)

    function onSaved(finalPath) {
      var outPath = finalPath || destPath
      var saved = saveAppearance({
        bgType: 'image',
        bgImage: outPath,
        bgPresetId: '',
      })
      if (!saved) {
        if (outPath !== prevImage) removeCustomBgFile(outPath)
        return done(new Error('外观保存失败'))
      }
      done(null, outPath)
    }

    if (typeof fs.copyFile === 'function') {
      fs.copyFile({
        srcPath: tempPath,
        destPath: destPath,
        success: function () {
          onSaved(destPath)
        },
        fail: function (err) {
          if (typeof fs.saveFile === 'function') {
            fs.saveFile({
              tempFilePath: tempPath,
              filePath: destPath,
              success: function (res) {
                onSaved((res && res.savedFilePath) || destPath)
              },
              fail: function (err2) {
                done(new Error((err2 && err2.errMsg) || (err && err.errMsg) || '保存背景图片失败'))
              },
            })
            return
          }
          done(new Error((err && err.errMsg) || '保存背景图片失败'))
        },
      })
      return
    }

    if (typeof fs.saveFile === 'function') {
      fs.saveFile({
        tempFilePath: tempPath,
        filePath: destPath,
        success: function (res) {
          onSaved((res && res.savedFilePath) || destPath)
        },
        fail: function (err) {
          done(new Error((err && err.errMsg) || '保存背景图片失败'))
        },
      })
      return
    }

    done(new Error('不支持的文件保存接口'))
  })
}

function buildThemeStyle(theme, hasCustomBg, isDark) {
  var surface
  var surfaceElevated
  var textMain
  var textSub
  var textMuted
  var scrimColor
  var inputBg
  if (isDark) {
    surface = hasCustomBg ? 'rgba(23,30,42,0.88)' : '#171E29'
    surfaceElevated = '#1E2736'
    textMain = '#EEF2F7'
    textSub = '#A7B3C4'
    textMuted = '#7E8B9E'
    scrimColor = '#0A0E15'
    inputBg = '#1E2736'
  } else {
    surface = hasCustomBg ? 'rgba(255,255,255,0.86)' : '#FFFFFF'
    surfaceElevated = '#FFFFFF'
    textMain = '#1A1F29'
    textSub = '#5B6678'
    textMuted = '#8A94A6'
    scrimColor = '#FFFFFF'
    inputBg = '#F4F7FC'
  }
  return '--theme-primary:' + theme.primary
    + ';--theme-primary-dark:' + theme.primaryDark
    + ';--theme-primary-container:' + theme.primaryContainer
    + ';--theme-on-primary-container:' + theme.onPrimaryContainer
    + ';--theme-accent:' + theme.accent
    + ';--theme-bg:' + theme.pageBg
    + ';--theme-tint:' + theme.tintBg
    + ';--theme-border:' + theme.border
    + ';--theme-today-bg:' + theme.todayBg
    + ';--theme-surface:' + surface
    + ';--theme-surface-elevated:' + surfaceElevated
    + ';--theme-text:' + textMain
    + ';--theme-text-sub:' + textSub
    + ';--theme-text-muted:' + textMuted
    + ';--theme-scrim:' + scrimColor
    + ';--theme-input-bg:' + inputBg
    + ';'
}

function buildThemeData(pageName, appearance, result) {
  var ap = appearance || getAppearance()
  var baseTheme = getThemeById(ap.themeId, ap)
  var isDark = resolveIsDark(ap)
  var theme = isDark ? buildDarkTheme(baseTheme) : baseTheme
  if (result) result.theme = theme
  var preset = ap.bgType === 'gradient' ? getBgPresetById(ap.bgPresetId) : null
  var validImage = ap.bgType === 'image' && !!ap.bgImage
  var validGradient = ap.bgType === 'gradient' && !!preset
  var scopeMatch = ap.bgScope === 'all' || pageName === 'index'
  var hasCustomBg = !!(scopeMatch && (validImage || validGradient))

  var themeStyle = buildThemeStyle(theme, hasCustomBg, isDark)

  var bgImage = ''
  var bgGradient = ''
  var bgImgStyle = ''
  var bgGradStyle = ''
  var bgMediaOpacity = '0'
  var bgScrimOpacity = '0'

  if (hasCustomBg) {
    bgMediaOpacity = (ap.bgOpacity / 100).toFixed(2)
    if (validImage) {
      bgImage = ap.bgImage
      var imgFilter = 'blur(' + ap.bgBlur + 'px)' + (isDark ? ' brightness(0.58)' : '')
      bgImgStyle = 'filter:' + imgFilter + ';transform:scale(' + (ap.bgBlur > 0 ? '1.06' : '1') + ');opacity:' + bgMediaOpacity + ';'
      bgScrimOpacity = (isDark ? Math.max(ap.bgScrim, 40) / 100 : ap.bgScrim / 100).toFixed(2)
    } else if (validGradient) {
      var activeGrad = (isDark && preset.darkGradient) ? preset.darkGradient : preset.gradient
      bgGradient = activeGrad
      bgGradStyle = 'background:' + activeGrad + ';opacity:' + bgMediaOpacity + ';'
      bgScrimOpacity = (isDark ? (Math.max(ap.bgScrim, 25) * 0.45) / 100 : (ap.bgScrim * 0.35) / 100).toFixed(2)
    }
  }

  return {
    themeId: theme.id,
    themeStyle: themeStyle,
    isDark: isDark,
    darkMode: ap.darkMode,
    hasCustomBg: hasCustomBg,
    bgImage: bgImage,
    bgGradient: bgGradient,
    bgImgStyle: bgImgStyle,
    bgGradStyle: bgGradStyle,
    bgMediaOpacity: bgMediaOpacity,
    bgScrimOpacity: bgScrimOpacity,
    weekAnim: ap.weekAnim,
  }
}

function applyNavBarTheme(isDark) {
  if (typeof wx === 'undefined' || typeof wx.setNavigationBarColor !== 'function') return
  try {
    wx.setNavigationBarColor({
      frontColor: isDark ? '#ffffff' : '#000000',
      backgroundColor: isDark ? '#141B26' : '#FFFFFF',
      fail: function () {},
    })
  } catch (e) { /* 忽略低版本或非页面环境异常 */ }
}

function applyTabBarTheme(themeObj, isDark) {
  if (typeof wx === 'undefined' || typeof wx.setTabBarStyle !== 'function') return
  var t = themeObj || getActiveTheme()
  var dark = (isDark === undefined) ? resolveIsDark(getAppearance()) : !!isDark
  try {
    wx.setTabBarStyle({
      color: dark ? '#8B96A8' : '#5B6678',
      selectedColor: t.primary || '#1A64B8',
      backgroundColor: dark ? '#141B26' : '#FFFFFF',
      borderStyle: dark ? 'white' : 'black',
      fail: function () {},
    })
  } catch (e) { /* 忽略非 tabBar 页或低版本异常 */ }
}

function applyPageTheme(page, pageName) {
  var ap = getAppearance()
  var result = {}
  var data = buildThemeData(pageName, ap, result)
  var effectiveTheme = result.theme
  if (page && typeof page.setData === 'function') {
    var patch = {}
    Object.keys(data).forEach(function (key) {
      if (!page.data || page.data[key] !== data[key]) patch[key] = data[key]
    })
    if (Object.keys(patch).length) page.setData(patch)
  }
  applyNavBarTheme(data.isDark)
  if (pageName === 'today' || pageName === 'index' || pageName === 'settings') {
    applyTabBarTheme(effectiveTheme, data.isDark)
  }
  return effectiveTheme
}

module.exports = {
  APPEARANCE_KEY: APPEARANCE_KEY,
  THEME_PRESETS: THEME_PRESETS,
  BG_PRESETS: BG_PRESETS,
  CUSTOM_QUICK_COLORS: CUSTOM_QUICK_COLORS,
  DEFAULT_APPEARANCE: DEFAULT_APPEARANCE,
  getThemePresets: getThemePresets,
  getBgPresets: getBgPresets,
  getThemeById: getThemeById,
  getActiveTheme: getActiveTheme,
  getBgPresetById: getBgPresetById,
  getAppearance: getAppearance,
  invalidateAppearanceCache: invalidateAppearanceCache,
  saveAppearance: saveAppearance,
  resetAppearance: resetAppearance,
  saveCustomBgTempFile: saveCustomBgTempFile,
  removeCustomBgFile: removeCustomBgFile,
  buildThemeStyle: buildThemeStyle,
  buildThemeData: buildThemeData,
  applyPageTheme: applyPageTheme,
  applyTabBarTheme: applyTabBarTheme,
  applyNavBarTheme: applyNavBarTheme,
  getSystemTheme: getSystemTheme,
  resolveIsDark: resolveIsDark,
  buildDarkTheme: buildDarkTheme,
  normalizeHex: normalizeHex,
  hexToRgb: hexToRgb,
  rgbToHex: rgbToHex,
  mixHex: mixHex,
  rgbToHsl: rgbToHsl,
  hslToRgb: hslToRgb,
  hexToHsl: hexToHsl,
  hslToHex: hslToHex,
  buildCustomTheme: buildCustomTheme,
}
