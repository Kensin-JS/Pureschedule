// utils/transfer.js —— 纯离线课表转递码 PSKB1:... 编解码（字典去重 + 周次位掩码 + 纯 ES5 LZ77 + CRC-16 + Base64Url）
var scheduleUtil = require('../../utils/schedule_util.js')

var PREFIX = 'PSKB1:'
var FORMAT_VERSION = 1
var LZ_WINDOW = 2048
var LZ_MIN_MATCH = 3
var LZ_MAX_MATCH = 34
var MAX_DECOMPRESSED_BYTES = 65536
var B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

var B64_REV = (function () {
  var map = Object.create(null)
  var i
  for (i = 0; i < B64_ALPHABET.length; i++) {
    map[B64_ALPHABET.charAt(i)] = i
  }
  return map
})()

function trimStr(v) {
  return String(v == null ? '' : v).replace(/^\s+|\s+$/g, '')
}

// ── 纯 ES5 UTF-8 编解码（纯 JS 字节流实现）──

function utf8Encode(str) {
  var s = String(str == null ? '' : str)
  var bytes = []
  var i = 0
  while (i < s.length) {
    var cp = s.charCodeAt(i++)
    if (cp >= 0xD800 && cp <= 0xDBFF) {
      if (i < s.length) {
        var lo = s.charCodeAt(i)
        if (lo >= 0xDC00 && lo <= 0xDFFF) {
          i++
          cp = 0x10000 + (((cp - 0xD800) << 10) | (lo - 0xDC00))
        } else {
          cp = 0xFFFD
        }
      } else {
        cp = 0xFFFD
      }
    } else if (cp >= 0xDC00 && cp <= 0xDFFF) {
      cp = 0xFFFD
    }

    if (cp <= 0x7F) {
      bytes.push(cp)
    } else if (cp <= 0x7FF) {
      bytes.push(0xC0 | (cp >> 6))
      bytes.push(0x80 | (cp & 0x3F))
    } else if (cp <= 0xFFFF) {
      bytes.push(0xE0 | (cp >> 12))
      bytes.push(0x80 | ((cp >> 6) & 0x3F))
      bytes.push(0x80 | (cp & 0x3F))
    } else {
      bytes.push(0xF0 | (cp >> 18))
      bytes.push(0x80 | ((cp >> 12) & 0x3F))
      bytes.push(0x80 | ((cp >> 6) & 0x3F))
      bytes.push(0x80 | (cp & 0x3F))
    }
  }
  return bytes
}

function utf8Decode(bytes, start, end) {
  var i = start || 0
  var limit = (end !== undefined) ? end : bytes.length
  var chars = []
  while (i < limit) {
    var b0 = bytes[i++] & 0xFF
    if (b0 <= 0x7F) {
      chars.push(String.fromCharCode(b0))
    } else if (b0 >= 0xC2 && b0 <= 0xDF) {
      if (i >= limit) return { ok: false, msg: '转递码字符编码损坏' }
      var b1 = bytes[i++] & 0xFF
      if ((b1 & 0xC0) !== 0x80) return { ok: false, msg: '转递码字符编码损坏' }
      chars.push(String.fromCharCode(((b0 & 0x1F) << 6) | (b1 & 0x3F)))
    } else if (b0 >= 0xE0 && b0 <= 0xEF) {
      if (i + 1 >= limit) return { ok: false, msg: '转递码字符编码损坏' }
      var c1 = bytes[i++] & 0xFF
      var c2 = bytes[i++] & 0xFF
      if ((c1 & 0xC0) !== 0x80 || (c2 & 0xC0) !== 0x80) {
        return { ok: false, msg: '转递码字符编码损坏' }
      }
      if (b0 === 0xE0 && c1 < 0xA0) return { ok: false, msg: '转递码字符编码损坏' }
      if (b0 === 0xED && c1 > 0x9F) return { ok: false, msg: '转递码字符编码损坏' }
      var cp3 = ((b0 & 0x0F) << 12) | ((c1 & 0x3F) << 6) | (c2 & 0x3F)
      chars.push(String.fromCharCode(cp3))
    } else if (b0 >= 0xF0 && b0 <= 0xF4) {
      if (i + 2 >= limit) return { ok: false, msg: '转递码字符编码损坏' }
      var d1 = bytes[i++] & 0xFF
      var d2 = bytes[i++] & 0xFF
      var d3 = bytes[i++] & 0xFF
      if ((d1 & 0xC0) !== 0x80 || (d2 & 0xC0) !== 0x80 || (d3 & 0xC0) !== 0x80) {
        return { ok: false, msg: '转递码字符编码损坏' }
      }
      if (b0 === 0xF0 && d1 < 0x90) return { ok: false, msg: '转递码字符编码损坏' }
      if (b0 === 0xF4 && d1 > 0x8F) return { ok: false, msg: '转递码字符编码损坏' }
      var cp4 = ((b0 & 0x07) << 18) | ((d1 & 0x3F) << 12) | ((d2 & 0x3F) << 6) | (d3 & 0x3F)
      if (cp4 > 0x10FFFF) return { ok: false, msg: '转递码字符编码损坏' }
      cp4 -= 0x10000
      chars.push(String.fromCharCode(0xD800 | (cp4 >> 10), 0xDC00 | (cp4 & 0x3FF)))
    } else {
      return { ok: false, msg: '转递码字符编码损坏' }
    }
  }
  return { ok: true, text: chars.join('') }
}

// ── 变长无符号整数 (uvarint) & 字符串读写 ──

function writeUvarint(out, n) {
  var v = n >>> 0
  while (v >= 0x80) {
    out.push((v & 0x7F) | 0x80)
    v >>>= 7
  }
  out.push(v & 0x7F)
}

function writeUtf8Str(out, str) {
  var bytes = utf8Encode(str)
  writeUvarint(out, bytes.length)
  var i
  for (i = 0; i < bytes.length; i++) {
    out.push(bytes[i])
  }
}

function readUvarint(bytes, state) {
  var val = 0
  var shift = 0
  while (state.pos < bytes.length) {
    var b = bytes[state.pos++] & 0xFF
    if (shift > 28) return -1
    val += (b & 0x7F) * Math.pow(2, shift)
    if ((b & 0x80) === 0) return Math.floor(val)
    shift += 7
  }
  return -1
}

function readUtf8Str(bytes, state) {
  var len = readUvarint(bytes, state)
  if (len < 0 || state.pos + len > bytes.length) {
    return { ok: false, msg: '转递码数据长度异常' }
  }
  var res = utf8Decode(bytes, state.pos, state.pos + len)
  state.pos += len
  return res
}

// ── 纯 ES5 LZ77 压缩与解压（window=2048, minMatch=3, maxMatch=34）──

function lzCompress(src) {
  var out = []
  var pos = 0
  var len = src.length
  while (pos < len) {
    var flagPos = out.length
    out.push(0)
    var flags = 0
    var bit
    for (bit = 0; bit < 8 && pos < len; bit++) {
      var bestLen = 0
      var bestDist = 0
      var maxDist = pos < LZ_WINDOW ? pos : LZ_WINDOW
      var dist
      var maxCand = len - pos
      if (maxCand > LZ_MAX_MATCH) maxCand = LZ_MAX_MATCH
      if (maxCand >= LZ_MIN_MATCH) {
        for (dist = 1; dist <= maxDist; dist++) {
          var start = pos - dist
          if (src[start] !== src[pos] || src[start + 1] !== src[pos + 1] || src[start + 2] !== src[pos + 2]) {
            continue
          }
          var mLen = 3
          while (mLen < maxCand && src[start + mLen] === src[pos + mLen]) {
            mLen++
          }
          if (mLen > bestLen) {
            bestLen = mLen
            bestDist = dist
            if (bestLen === maxCand) break
          }
        }
      }
      if (bestLen >= LZ_MIN_MATCH) {
        flags |= (1 << bit)
        var packed = (((bestDist - 1) & 0x7FF) << 5) | ((bestLen - LZ_MIN_MATCH) & 0x1F)
        out.push((packed >>> 8) & 0xFF)
        out.push(packed & 0xFF)
        pos += bestLen
      } else {
        out.push(src[pos++] & 0xFF)
      }
    }
    out[flagPos] = flags & 0xFF
  }
  return out
}

function lzDecompress(src) {
  var out = []
  var pos = 0
  var len = src.length
  while (pos < len) {
    var flags = src[pos++] & 0xFF
    var bit
    for (bit = 0; bit < 8 && pos < len; bit++) {
      if ((flags & (1 << bit)) === 0) {
        if (out.length >= MAX_DECOMPRESSED_BYTES) {
          return { ok: false, msg: '转递码解压体积超限' }
        }
        out.push(src[pos++] & 0xFF)
      } else {
        if (pos + 1 >= len) {
          return { ok: false, msg: '转递码压缩流损坏' }
        }
        var hi = src[pos++] & 0xFF
        var lo = src[pos++] & 0xFF
        var packed = (hi << 8) | lo
        var dist = ((packed >>> 5) & 0x7FF) + 1
        var mLen = (packed & 0x1F) + LZ_MIN_MATCH
        if (dist <= 0 || dist > out.length) {
          return { ok: false, msg: '转递码压缩偏移非法' }
        }
        if (out.length + mLen > MAX_DECOMPRESSED_BYTES) {
          return { ok: false, msg: '转递码解压体积超限' }
        }
        var k
        for (k = 0; k < mLen; k++) {
          out.push(out[out.length - dist])
        }
      }
    }
  }
  return { ok: true, bytes: out }
}

// ── CRC-16-CCITT (poly 0x1021, init 0xFFFF) ──

function crc16Ccitt(bytes, start, end) {
  var crc = 0xFFFF
  var i, j
  var s = start || 0
  var e = (end !== undefined) ? end : bytes.length
  for (i = s; i < e; i++) {
    crc ^= (bytes[i] & 0xFF) << 8
    for (j = 0; j < 8; j++) {
      if (crc & 0x8000) {
        crc = ((crc << 1) ^ 0x1021) & 0xFFFF
      } else {
        crc = (crc << 1) & 0xFFFF
      }
    }
  }
  return crc & 0xFFFF
}

// ── URL-safe Base64（无 '=' 填充）──

function base64UrlEncode(bytes) {
  var out = []
  var i
  for (i = 0; i < bytes.length; i += 3) {
    var b0 = bytes[i] & 0xFF
    var has1 = (i + 1) < bytes.length
    var has2 = (i + 2) < bytes.length
    var b1 = has1 ? (bytes[i + 1] & 0xFF) : 0
    var b2 = has2 ? (bytes[i + 2] & 0xFF) : 0
    var trip = (b0 << 16) | (b1 << 8) | b2
    out.push(B64_ALPHABET.charAt((trip >>> 18) & 0x3F))
    out.push(B64_ALPHABET.charAt((trip >>> 12) & 0x3F))
    if (has1) out.push(B64_ALPHABET.charAt((trip >>> 6) & 0x3F))
    if (has2) out.push(B64_ALPHABET.charAt(trip & 0x3F))
  }
  return out.join('')
}

function base64UrlDecode(str) {
  var s = String(str || '')
  if (!s || s.length % 4 === 1) return null
  var out = []
  var i
  for (i = 0; i < s.length; i += 4) {
    var c0 = B64_REV[s.charAt(i)]
    var c1 = B64_REV[s.charAt(i + 1)]
    if (c0 === undefined || c1 === undefined) return null
    var c2ch = s.charAt(i + 2)
    var c3ch = s.charAt(i + 3)
    var has2 = c2ch !== ''
    var has3 = c3ch !== ''
    var c2 = has2 ? B64_REV[c2ch] : 0
    var c3 = has3 ? B64_REV[c3ch] : 0
    if ((has2 && c2 === undefined) || (has3 && c3 === undefined)) return null
    var trip = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3
    out.push((trip >>> 16) & 0xFF)
    if (has2) out.push((trip >>> 8) & 0xFF)
    if (has3) out.push(trip & 0xFF)
  }
  return out
}

// ── 课程字段映射与 weeksText 重建 ──

function encodeCourseType(typeStr) {
  var t = trimStr(typeStr)
  if (t === '实验') return 1
  if (t === '理论' || !t) return 0
  return 2
}

function decodeCourseType(code) {
  if (code === 1) return '实验'
  if (code === 2) return '实践'
  return '理论'
}

function formatRangeCompact(weeks) {
  if (!Array.isArray(weeks) || weeks.length === 0) return ''
  var uniq = []
  var seen = Object.create(null)
  var i
  for (i = 0; i < weeks.length; i++) {
    var w = parseInt(weeks[i], 10)
    if (!isNaN(w) && w >= 1 && !seen[w]) {
      seen[w] = true
      uniq.push(w)
    }
  }
  uniq.sort(function (a, b) { return a - b })
  if (uniq.length === 0) return ''

  var parts = []
  i = 0
  while (i < uniq.length) {
    var j = i
    while (j + 1 < uniq.length && uniq[j + 1] === uniq[j] + 1) {
      j++
    }
    if (j > i) {
      parts.push(uniq[i] + '-' + uniq[j] + '周')
      i = j + 1
      continue
    }
    var k = i
    while (k + 1 < uniq.length && uniq[k + 1] === uniq[k] + 2) {
      k++
    }
    if (k - i >= 2) {
      var parity = (uniq[i] % 2 === 1) ? '(单)' : '(双)'
      parts.push(uniq[i] + '-' + uniq[k] + '周' + parity)
      i = k + 1
      continue
    }
    parts.push(uniq[i] + '周')
    i++
  }
  return parts.join(',')
}

// ── 编码：encodeTransferCode(payload) ──

function encodeTransferCode(payload) {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, msg: '无效的导出参数' }
  }
  var nickname = trimStr(payload.nickname)
  if (!nickname) {
    return { ok: false, msg: '请输入展示给好友的昵称' }
  }
  if (nickname.length > 24) {
    return { ok: false, msg: '昵称不能超过24个字' }
  }

  var sem = (payload.semester && typeof payload.semester === 'object') ? payload.semester : {}
  var yearText = trimStr(sem.yearText)
  var term = parseInt(sem.term, 10)
  if (isNaN(term) || term < 0) term = 1
  var semName = trimStr(sem.name) || (yearText ? (yearText + '学年第' + term + '学期') : '')
  var startDate = trimStr(sem.startDate)
  if (startDate !== '' && !scheduleUtil.parseLocalDate(startDate)) {
    return { ok: false, msg: '开学日期格式无效' }
  }
  var totalWeeks = parseInt(sem.totalWeeks, 10)
  if (isNaN(totalWeeks) || totalWeeks < 1) totalWeeks = 19
  if (totalWeeks > 60) totalWeeks = 60

  var courses = Array.isArray(payload.courses) ? payload.courses : []
  if (courses.length === 0) {
    return { ok: false, msg: '当前学期暂无固定课程可导出' }
  }

  var courseNames = []
  var nameMap = Object.create(null)
  var locations = []
  var locMap = Object.create(null)
  var teachers = []
  var teacherMap = Object.create(null)

  function intern(arr, map, s) {
    var key = trimStr(s)
    if (map[key] === undefined) {
      map[key] = arr.length
      arr.push(key)
    }
    return map[key]
  }

  var encodedCourses = []
  var i, wi
  for (i = 0; i < courses.length; i++) {
    var c = courses[i]
    if (!c || typeof c !== 'object') continue
    var cName = trimStr(c.name)
    if (!cName) continue
    var day = parseInt(c.day, 10) || 1
    if (day < 1) day = 1
    if (day > 7) day = 7
    var secStart = parseInt(c.sectionStart, 10) || 1
    if (secStart < 1) secStart = 1
    if (secStart > 12) secStart = 12
    var secEnd = parseInt(c.sectionEnd, 10) || secStart
    if (secEnd < secStart) secEnd = secStart
    if (secEnd > 12) secEnd = 12

    var mask = 0
    var overflow = []
    var rawWeeks = Array.isArray(c.weeks) ? c.weeks : []
    for (wi = 0; wi < rawWeeks.length; wi++) {
      var w = parseInt(rawWeeks[wi], 10)
      if (isNaN(w) || w < 1) continue
      if (w > 100) {
        return { ok: false, msg: '课程周次超出支持范围' }
      }
      if (w <= 30) {
        mask = (mask | (1 << (w - 1))) >>> 0
      } else if (overflow.indexOf(w) < 0) {
        overflow.push(w)
      }
    }
    if (overflow.length > 0) {
      overflow.sort(function (a, b) { return a - b })
      mask = (mask | 0x80000000) >>> 0
    }

    encodedCourses.push({
      nameIdx: intern(courseNames, nameMap, cName),
      locIdx: intern(locations, locMap, c.location || ''),
      teacherIdx: intern(teachers, teacherMap, c.teacher || ''),
      day: day,
      sectionStart: secStart,
      sectionEnd: secEnd,
      typeCode: encodeCourseType(c.type),
      mask: mask,
      overflow: overflow,
    })
  }

  if (encodedCourses.length === 0) {
    return { ok: false, msg: '当前学期暂无有效课程可导出' }
  }

  var body = []
  writeUtf8Str(body, nickname)
  writeUtf8Str(body, yearText)
  writeUvarint(body, term)
  writeUtf8Str(body, semName)
  writeUtf8Str(body, startDate)
  writeUvarint(body, totalWeeks)

  writeUvarint(body, courseNames.length)
  for (i = 0; i < courseNames.length; i++) writeUtf8Str(body, courseNames[i])
  writeUvarint(body, locations.length)
  for (i = 0; i < locations.length; i++) writeUtf8Str(body, locations[i])
  writeUvarint(body, teachers.length)
  for (i = 0; i < teachers.length; i++) writeUtf8Str(body, teachers[i])

  writeUvarint(body, encodedCourses.length)
  for (i = 0; i < encodedCourses.length; i++) {
    var ec = encodedCourses[i]
    writeUvarint(body, ec.nameIdx)
    writeUvarint(body, ec.locIdx)
    writeUvarint(body, ec.teacherIdx)
    body.push(((ec.day & 0x07) << 4) | (ec.sectionStart & 0x0F))
    body.push(((ec.sectionEnd & 0x0F) << 2) | (ec.typeCode & 0x03))
    body.push((ec.mask >>> 24) & 0xFF)
    body.push((ec.mask >>> 16) & 0xFF)
    body.push((ec.mask >>> 8) & 0xFF)
    body.push(ec.mask & 0xFF)
    if (ec.overflow.length > 0) {
      writeUvarint(body, ec.overflow.length)
      for (wi = 0; wi < ec.overflow.length; wi++) {
        writeUvarint(body, ec.overflow[wi])
      }
    }
  }

  var compBytes = lzCompress(body)
  var useComp = compBytes.length < body.length
  var payloadBytes = useComp ? compBytes : body
  var flags = useComp ? 1 : 0

  var frame = [FORMAT_VERSION, flags]
  for (i = 0; i < payloadBytes.length; i++) {
    frame.push(payloadBytes[i])
  }
  var crc = crc16Ccitt(frame, 0, frame.length)
  frame.push((crc >>> 8) & 0xFF)
  frame.push(crc & 0xFF)

  var code = PREFIX + base64UrlEncode(frame)
  return {
    ok: true,
    code: code,
    rawLength: body.length,
    frameLength: frame.length,
    compressed: useComp,
  }
}

// ── 解码与校验：decodeTransferCode(rawText) ──

function extractToken(rawText) {
  var s = trimStr(rawText)
  if (!s) return { ok: false, msg: '请先输入或粘贴转递码' }
  var idx = s.indexOf(PREFIX)
  if (idx < 0) {
    return { ok: false, msg: '未识别到有效转递码（需以 PSKB1: 开头）' }
  }
  var tail = s.slice(idx)
  var sp = /\s/.exec(tail)
  var token = sp ? tail.slice(0, sp.index) : tail
  if (!/^PSKB1:[A-Za-z0-9\-_]+$/.test(token)) {
    return { ok: false, msg: '转递码包含非法字符，请检查是否完整复制' }
  }
  return { ok: true, token: token }
}

function decodeTransferCode(rawText) {
  var tok = extractToken(rawText)
  if (!tok.ok) return tok
  var b64 = tok.token.slice(PREFIX.length)
  var frame = base64UrlDecode(b64)
  if (!frame || frame.length < 5) {
    return { ok: false, msg: '转递码格式损坏或已截断' }
  }

  var version = frame[0] & 0xFF
  if (version !== FORMAT_VERSION) {
    return { ok: false, msg: '不支持的转递码版本（v' + version + '）' }
  }
  var flags = frame[1] & 0xFF
  if ((flags & 0xFE) !== 0) {
    return { ok: false, msg: '转递码标志位异常' }
  }

  var crcIndex = frame.length - 2
  var actualCrc = ((frame[crcIndex] & 0xFF) << 8) | (frame[crcIndex + 1] & 0xFF)
  var expectedCrc = crc16Ccitt(frame, 0, crcIndex)
  if (actualCrc !== expectedCrc) {
    return { ok: false, msg: '转递码校验失败，请确认完整复制' }
  }

  var compressedPayload = frame.slice(2, crcIndex)
  var body
  if ((flags & 1) === 1) {
    var dec = lzDecompress(compressedPayload)
    if (!dec.ok) return dec
    body = dec.bytes
  } else {
    body = compressedPayload
  }

  var state = { pos: 0 }
  var nickRes = readUtf8Str(body, state)
  if (!nickRes.ok) return nickRes
  var nickname = trimStr(nickRes.text)
  if (!nickname || nickname.length > 24) {
    return { ok: false, msg: '转递码中的昵称无效' }
  }

  var yearRes = readUtf8Str(body, state)
  if (!yearRes.ok) return yearRes
  var term = readUvarint(body, state)
  if (term < 0) return { ok: false, msg: '转递码学期信息损坏' }
  var nameRes = readUtf8Str(body, state)
  if (!nameRes.ok) return nameRes
  var startRes = readUtf8Str(body, state)
  if (!startRes.ok) return startRes
  var startDate = trimStr(startRes.text)
  if (startDate !== '' && !scheduleUtil.parseLocalDate(startDate)) {
    return { ok: false, msg: '转递码开学日期格式无效' }
  }
  var totalWeeks = readUvarint(body, state)
  if (totalWeeks < 1 || totalWeeks > 60) {
    return { ok: false, msg: '转递码学期周数无效' }
  }

  function readDict() {
    var count = readUvarint(body, state)
    if (count < 0 || count > 2000) return { ok: false, msg: '转递码字典损坏' }
    var arr = []
    var i
    for (i = 0; i < count; i++) {
      var sr = readUtf8Str(body, state)
      if (!sr.ok) return sr
      arr.push(sr.text)
    }
    return { ok: true, items: arr }
  }

  var namesDict = readDict()
  if (!namesDict.ok) return namesDict
  var locsDict = readDict()
  if (!locsDict.ok) return locsDict
  var teachersDict = readDict()
  if (!teachersDict.ok) return teachersDict

  var courseCount = readUvarint(body, state)
  if (courseCount <= 0 || courseCount > 1000) {
    return { ok: false, msg: '转递码课程数量异常' }
  }

  var courses = []
  var ci, bIdx, oi
  for (ci = 0; ci < courseCount; ci++) {
    var nameIdx = readUvarint(body, state)
    var locIdx = readUvarint(body, state)
    var teacherIdx = readUvarint(body, state)
    if (nameIdx < 0 || nameIdx >= namesDict.items.length
      || locIdx < 0 || locIdx >= locsDict.items.length
      || teacherIdx < 0 || teacherIdx >= teachersDict.items.length) {
      return { ok: false, msg: '转递码课程字典索引越界' }
    }
    if (state.pos + 6 > body.length) {
      return { ok: false, msg: '转递码课程记录已截断' }
    }
    var daySecByte = body[state.pos++] & 0xFF
    var endTypeByte = body[state.pos++] & 0xFF
    var day = (daySecByte >>> 4) & 0x07
    var sectionStart = daySecByte & 0x0F
    var sectionEnd = (endTypeByte >>> 2) & 0x0F
    var typeCode = endTypeByte & 0x03
    if (day < 1 || day > 7 || sectionStart < 1 || sectionStart > 12 || sectionEnd < sectionStart || sectionEnd > 12) {
      return { ok: false, msg: '转递码课程节次或星期非法' }
    }

    var b3 = body[state.pos++] & 0xFF
    var b2 = body[state.pos++] & 0xFF
    var b1 = body[state.pos++] & 0xFF
    var b0 = body[state.pos++] & 0xFF
    var mask = ((b3 << 24) | (b2 << 16) | (b1 << 8) | b0) >>> 0

    var weeks = []
    for (bIdx = 0; bIdx < 30; bIdx++) {
      if ((mask & (1 << bIdx)) !== 0) {
        weeks.push(bIdx + 1)
      }
    }
    if ((mask & 0x80000000) !== 0) {
      var ovCount = readUvarint(body, state)
      if (ovCount < 0 || ovCount > 60) {
        return { ok: false, msg: '转递码周次溢出数据损坏' }
      }
      for (oi = 0; oi < ovCount; oi++) {
        var ow = readUvarint(body, state)
        if (ow < 31 || ow > 100) {
          return { ok: false, msg: '转递码周次数值越界' }
        }
        if (weeks.indexOf(ow) < 0) weeks.push(ow)
      }
    }

    var cName = trimStr(namesDict.items[nameIdx])
    if (!cName) {
      return { ok: false, msg: '转递码存在空课程名称' }
    }

    courses.push({
      name: cName,
      day: day,
      sectionStart: sectionStart,
      sectionEnd: sectionEnd,
      weeks: weeks,
      weeksText: formatRangeCompact(weeks),
      location: locsDict.items[locIdx],
      teacher: teachersDict.items[teacherIdx],
      type: decodeCourseType(typeCode),
    })
  }

  return {
    ok: true,
    data: {
      version: FORMAT_VERSION,
      nickname: nickname,
      semester: {
        yearText: yearRes.text,
        term: term,
        name: nameRes.text,
        startDate: startDate,
        totalWeeks: totalWeeks,
      },
      courses: courses,
    },
  }
}

module.exports = {
  PREFIX: PREFIX,
  encodeTransferCode: encodeTransferCode,
  decodeTransferCode: decodeTransferCode,
  formatRangeCompact: formatRangeCompact,
  utf8Encode: utf8Encode,
  utf8Decode: utf8Decode,
  lzCompress: lzCompress,
  lzDecompress: lzDecompress,
  crc16Ccitt: crc16Ccitt,
}
