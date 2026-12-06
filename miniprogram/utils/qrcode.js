// utils/qrcode.js —— 纯 ES5 本地 Canvas 二维码生成器（Byte 模式 UTF-8，Versions 1..25，ECC L/M）
var GF_EXP = []
var GF_LOG = []

;(function initGalois() {
  var x = 1
  var i
  for (i = 0; i < 256; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11D
  }
  for (i = 256; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]
  }
  GF_LOG[0] = 0
})()

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function buildRsPoly(ecCount) {
  var poly = [1]
  var i, j
  for (i = 0; i < ecCount; i++) {
    var factor = [1, GF_EXP[i]]
    var next = []
    for (j = 0; j < poly.length + 1; j++) next[j] = 0
    for (j = 0; j < poly.length; j++) {
      next[j] ^= gfMul(poly[j], factor[0])
      next[j + 1] ^= gfMul(poly[j], factor[1])
    }
    poly = next
  }
  return poly
}

function computeRsEc(data, ecCount) {
  var gen = buildRsPoly(ecCount)
  var res = []
  var i, j
  for (i = 0; i < data.length + ecCount; i++) {
    res[i] = i < data.length ? (data[i] & 0xFF) : 0
  }
  for (i = 0; i < data.length; i++) {
    var coef = res[i]
    if (coef !== 0) {
      for (j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef)
      }
    }
  }
  return res.slice(data.length)
}

// [totalDataCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data]
var RS_TABLE_L = [
  null,
  [19, 7, 1, 19, 0, 0],
  [34, 10, 1, 34, 0, 0],
  [55, 15, 1, 55, 0, 0],
  [80, 20, 1, 80, 0, 0],
  [108, 26, 1, 108, 0, 0],
  [136, 18, 2, 68, 0, 0],
  [156, 20, 2, 78, 0, 0],
  [194, 24, 2, 97, 0, 0],
  [232, 30, 2, 116, 0, 0],
  [274, 18, 2, 68, 2, 69],
  [324, 20, 4, 81, 0, 0],
  [370, 24, 2, 92, 2, 93],
  [428, 26, 4, 107, 0, 0],
  [461, 30, 3, 115, 1, 116],
  [523, 22, 5, 87, 1, 88],
  [589, 24, 5, 98, 1, 99],
  [647, 28, 1, 107, 5, 108],
  [721, 30, 5, 120, 1, 121],
  [795, 28, 3, 113, 4, 114],
  [861, 28, 3, 107, 5, 108],
  [932, 28, 4, 116, 4, 117],
  [1006, 28, 2, 111, 7, 112],
  [1094, 30, 4, 121, 5, 122],
  [1174, 30, 6, 117, 4, 118],
  [1276, 26, 8, 106, 4, 107],
]

var RS_TABLE_M = [
  null,
  [16, 10, 1, 16, 0, 0],
  [28, 16, 1, 28, 0, 0],
  [44, 26, 1, 44, 0, 0],
  [64, 18, 2, 32, 0, 0],
  [86, 24, 2, 43, 0, 0],
  [108, 16, 4, 27, 0, 0],
  [124, 18, 4, 31, 0, 0],
  [154, 22, 2, 38, 2, 39],
  [182, 22, 3, 36, 2, 37],
  [216, 26, 4, 43, 1, 44],
  [254, 30, 1, 50, 4, 51],
  [290, 22, 6, 36, 2, 37],
  [334, 22, 8, 37, 1, 38],
  [365, 24, 4, 40, 5, 41],
  [415, 24, 5, 41, 5, 42],
  [453, 28, 7, 45, 3, 46],
  [507, 28, 10, 46, 1, 47],
  [563, 26, 9, 43, 4, 44],
  [627, 26, 3, 44, 11, 45],
  [669, 26, 3, 41, 13, 42],
  [714, 26, 17, 42, 0, 0],
  [782, 28, 17, 46, 0, 0],
  [860, 28, 4, 47, 14, 48],
  [914, 28, 6, 45, 14, 46],
  [1000, 28, 8, 47, 13, 48],
]

var ALIGN_POS = [
  null,
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
  [6, 28, 50, 72, 94],
  [6, 26, 50, 74, 98],
  [6, 30, 54, 78, 102],
  [6, 28, 54, 80, 106],
  [6, 32, 58, 84, 110],
]

function utf8Encode(str) {
  var s = String(str)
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
      bytes.push(0xC0 | (cp >> 6), 0x80 | (cp & 0x3F))
    } else if (cp <= 0xFFFF) {
      bytes.push(0xE0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F))
    } else {
      bytes.push(
        0xF0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3F),
        0x80 | ((cp >> 6) & 0x3F),
        0x80 | (cp & 0x3F)
      )
    }
  }
  return bytes
}

function selectVersion(byteLen, ecc) {
  var table = ecc === 'M' ? RS_TABLE_M : RS_TABLE_L
  var v
  for (v = 1; v <= 25; v++) {
    var countBits = v <= 9 ? 8 : 16
    var totalBits = 4 + countBits + byteLen * 8
    var capBits = table[v][0] * 8
    if (totalBits <= capBits) return v
  }
  return 0
}

function buildCodewords(bytes, version, ecc) {
  var table = ecc === 'M' ? RS_TABLE_M : RS_TABLE_L
  var spec = table[version]
  var totalDataCw = spec[0]
  var ecPerBlock = spec[1]
  var g1Blocks = spec[2]
  var g1Data = spec[3]
  var g2Blocks = spec[4]
  var g2Data = spec[5]

  var bits = []
  function pushBits(val, len) {
    var i
    for (i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1)
    }
  }

  // Byte mode indicator (0100) + char count
  pushBits(0x04, 4)
  pushBits(bytes.length, version <= 9 ? 8 : 16)
  var i
  for (i = 0; i < bytes.length; i++) {
    pushBits(bytes[i], 8)
  }

  var maxDataBits = totalDataCw * 8
  var termLen = maxDataBits - bits.length
  if (termLen > 4) termLen = 4
  for (i = 0; i < termLen; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  var dataCw = []
  for (i = 0; i < bits.length; i += 8) {
    dataCw.push(
      (bits[i] << 7) | (bits[i + 1] << 6) | (bits[i + 2] << 5) | (bits[i + 3] << 4)
      | (bits[i + 4] << 3) | (bits[i + 5] << 2) | (bits[i + 6] << 1) | bits[i + 7]
    )
  }

  var padToggle = 0
  while (dataCw.length < totalDataCw) {
    dataCw.push(padToggle === 0 ? 0xEC : 0x11)
    padToggle ^= 1
  }

  // 分块与 RS 纠错码生成
  var dataBlocks = []
  var ecBlocks = []
  var offset = 0
  var b
  for (b = 0; b < g1Blocks; b++) {
    var blk1 = dataCw.slice(offset, offset + g1Data)
    offset += g1Data
    dataBlocks.push(blk1)
    ecBlocks.push(computeRsEc(blk1, ecPerBlock))
  }
  for (b = 0; b < g2Blocks; b++) {
    var blk2 = dataCw.slice(offset, offset + g2Data)
    offset += g2Data
    dataBlocks.push(blk2)
    ecBlocks.push(computeRsEc(blk2, ecPerBlock))
  }

  // 交织：先交织全部数据码字，再交织全部 ECC 码字
  var out = []
  var maxDataLen = g2Data > g1Data ? g2Data : g1Data
  var col
  for (col = 0; col < maxDataLen; col++) {
    for (b = 0; b < dataBlocks.length; b++) {
      if (col < dataBlocks[b].length) out.push(dataBlocks[b][col])
    }
  }
  for (col = 0; col < ecPerBlock; col++) {
    for (b = 0; b < ecBlocks.length; b++) {
      out.push(ecBlocks[b][col])
    }
  }
  return out
}

function bchDigit(data) {
  var d = 0
  while (data !== 0) {
    d++
    data >>>= 1
  }
  return d
}

function getFormatInfoBits(ecc, maskId) {
  var ecBits = ecc === 'M' ? 0 : 1
  var data = (ecBits << 3) | (maskId & 7)
  var d = data << 10
  while (bchDigit(d) - bchDigit(0x537) >= 0) {
    d ^= (0x537 << (bchDigit(d) - bchDigit(0x537)))
  }
  return ((data << 10) | d) ^ 0x5412
}

function getVersionInfoBits(version) {
  var d = version << 12
  while (bchDigit(d) - bchDigit(0x1F25) >= 0) {
    d ^= (0x1F25 << (bchDigit(d) - bchDigit(0x1F25)))
  }
  return (version << 12) | d
}

function createMatrix(size) {
  var m = []
  var r, c
  for (r = 0; r < size; r++) {
    var row = []
    for (c = 0; c < size; c++) row.push(-1)
    m.push(row)
  }
  return m
}

function cloneMatrix(src) {
  var out = []
  var r
  for (r = 0; r < src.length; r++) out.push(src[r].slice())
  return out
}

function placeFinder(modules, isFunc, row, col) {
  var size = modules.length
  var r, c
  for (r = -1; r <= 7; r++) {
    for (c = -1; c <= 7; c++) {
      var rr = row + r
      var cc = col + c
      if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue
      var dark = false
      if (r >= 0 && r <= 6 && c >= 0 && c <= 6) {
        if (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)) {
          dark = true
        }
      }
      modules[rr][cc] = dark ? 1 : 0
      isFunc[rr][cc] = 1
    }
  }
}

function placeAlignment(modules, isFunc, centerR, centerC) {
  var r, c
  for (r = -2; r <= 2; r++) {
    for (c = -2; c <= 2; c++) {
      var dark = (r === -2 || r === 2 || c === -2 || c === 2 || (r === 0 && c === 0))
      modules[centerR + r][centerC + c] = dark ? 1 : 0
      isFunc[centerR + r][centerC + c] = 1
    }
  }
}

function setupFunctionPatterns(modules, isFunc, version) {
  var size = modules.length
  var i, j

  placeFinder(modules, isFunc, 0, 0)
  placeFinder(modules, isFunc, 0, size - 7)
  placeFinder(modules, isFunc, size - 7, 0)

  // Timing patterns
  for (i = 8; i < size - 8; i++) {
    var bit = (i % 2 === 0) ? 1 : 0
    modules[6][i] = bit
    isFunc[6][i] = 1
    modules[i][6] = bit
    isFunc[i][6] = 1
  }

  // Dark module
  modules[size - 8][8] = 1
  isFunc[size - 8][8] = 1

  // Alignment patterns (skip only the 3 finder-corner overlaps)
  var pos = ALIGN_POS[version]
  for (i = 0; i < pos.length; i++) {
    for (j = 0; j < pos.length; j++) {
      if ((i === 0 && j === 0)
        || (i === 0 && j === pos.length - 1)
        || (i === pos.length - 1 && j === 0)) {
        continue
      }
      placeAlignment(modules, isFunc, pos[i], pos[j])
    }
  }

  // Reserve format info cells (values populated after mask selection)
  for (i = 0; i < 9; i++) {
    if (i !== 6) {
      isFunc[8][i] = 1
      isFunc[i][8] = 1
    }
  }
  for (i = size - 8; i < size; i++) {
    isFunc[8][i] = 1
    isFunc[i][8] = 1
  }

  // Version info (>= 7)
  if (version >= 7) {
    var vBits = getVersionInfoBits(version)
    for (i = 0; i < 18; i++) {
      var vb = (vBits >>> i) & 1
      var r = Math.floor(i / 3)
      var c = (size - 11) + (i % 3)
      modules[r][c] = vb
      isFunc[r][c] = 1
      modules[c][r] = vb
      isFunc[c][r] = 1
    }
  }
}

function placeDataBits(modules, isFunc, codewords) {
  var size = modules.length
  var bitIdx = 0
  var totalBits = codewords.length * 8
  var dir = -1
  var col = size - 1
  var row, c

  while (col > 0) {
    if (col === 6) col--
    row = dir === -1 ? (size - 1) : 0
    while (row >= 0 && row < size) {
      for (c = 0; c < 2; c++) {
        var cc = col - c
        if (isFunc[row][cc] === 1) continue
        var bit = 0
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1
          bitIdx++
        }
        modules[row][cc] = bit
      }
      row += dir
    }
    dir = -dir
    col -= 2
  }
}

function maskCondition(maskId, r, c) {
  switch (maskId) {
    case 0: return (r + c) % 2 === 0
    case 1: return r % 2 === 0
    case 2: return c % 3 === 0
    case 3: return (r + c) % 3 === 0
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
    default: return false
  }
}

function writeFormatInfo(modules, ecc, maskId) {
  var size = modules.length
  var fmt = getFormatInfoBits(ecc, maskId)
  var i
  for (i = 0; i < 15; i++) {
    var bit = (fmt >>> i) & 1
    // Vertical copy (MSB bit 14 at bottom-left, LSB bit 0 at top-left)
    if (i < 6) {
      modules[i][8] = bit
    } else if (i < 8) {
      modules[i + 1][8] = bit
    } else {
      modules[size - 15 + i][8] = bit
    }

    // Horizontal copy
    if (i < 8) {
      modules[8][size - 1 - i] = bit
    } else if (i < 9) {
      modules[8][7] = bit
    } else {
      modules[8][14 - i] = bit
    }
  }
}

function applyMask(baseModules, isFunc, ecc, maskId) {
  var size = baseModules.length
  var out = cloneMatrix(baseModules)
  var r, c
  for (r = 0; r < size; r++) {
    for (c = 0; c < size; c++) {
      if (isFunc[r][c] === 0 && maskCondition(maskId, r, c)) {
        out[r][c] ^= 1
      }
    }
  }
  writeFormatInfo(out, ecc, maskId)
  return out
}

function calcPenalty(modules) {
  var size = modules.length
  var penalty = 0
  var r, c

  // Rule 1 & Rule 3 (rows & cols)
  for (r = 0; r < size; r++) {
    var rowRunColor = modules[r][0]
    var rowRunLen = 1
    var colRunColor = modules[0][r]
    var colRunLen = 1
    for (c = 1; c < size; c++) {
      if (modules[r][c] === rowRunColor) {
        rowRunLen++
      } else {
        if (rowRunLen >= 5) penalty += 3 + (rowRunLen - 5)
        rowRunColor = modules[r][c]
        rowRunLen = 1
      }
      if (modules[c][r] === colRunColor) {
        colRunLen++
      } else {
        if (colRunLen >= 5) penalty += 3 + (colRunLen - 5)
        colRunColor = modules[c][r]
        colRunLen = 1
      }
    }
    if (rowRunLen >= 5) penalty += 3 + (rowRunLen - 5)
    if (colRunLen >= 5) penalty += 3 + (colRunLen - 5)

    for (c = 0; c <= size - 11; c++) {
      if (modules[r][c] === 1 && modules[r][c + 1] === 0 && modules[r][c + 2] === 1
        && modules[r][c + 3] === 1 && modules[r][c + 4] === 1 && modules[r][c + 5] === 0
        && modules[r][c + 6] === 1 && modules[r][c + 7] === 0 && modules[r][c + 8] === 0
        && modules[r][c + 9] === 0 && modules[r][c + 10] === 0) {
        penalty += 40
      }
      if (modules[r][c] === 0 && modules[r][c + 1] === 0 && modules[r][c + 2] === 0
        && modules[r][c + 3] === 0 && modules[r][c + 4] === 1 && modules[r][c + 5] === 0
        && modules[r][c + 6] === 1 && modules[r][c + 7] === 1 && modules[r][c + 8] === 1
        && modules[r][c + 9] === 0 && modules[r][c + 10] === 1) {
        penalty += 40
      }
      if (modules[c][r] === 1 && modules[c + 1][r] === 0 && modules[c + 2][r] === 1
        && modules[c + 3][r] === 1 && modules[c + 4][r] === 1 && modules[c + 5][r] === 0
        && modules[c + 6][r] === 1 && modules[c + 7][r] === 0 && modules[c + 8][r] === 0
        && modules[c + 9][r] === 0 && modules[c + 10][r] === 0) {
        penalty += 40
      }
      if (modules[c][r] === 0 && modules[c + 1][r] === 0 && modules[c + 2][r] === 0
        && modules[c + 3][r] === 0 && modules[c + 4][r] === 1 && modules[c + 5][r] === 0
        && modules[c + 6][r] === 1 && modules[c + 7][r] === 1 && modules[c + 8][r] === 1
        && modules[c + 9][r] === 0 && modules[c + 10][r] === 1) {
        penalty += 40
      }
    }
  }

  // Rule 2: 2x2 same-color blocks
  for (r = 0; r < size - 1; r++) {
    for (c = 0; c < size - 1; c++) {
      var v = modules[r][c]
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3
      }
    }
  }

  // Rule 4: dark ratio
  var darkCount = 0
  for (r = 0; r < size; r++) {
    for (c = 0; c < size; c++) {
      if (modules[r][c] === 1) darkCount++
    }
  }
  var pct = (darkCount * 100) / (size * size)
  var k = Math.floor(Math.abs(pct - 50) / 5)
  penalty += k * 10

  return penalty
}

function encodeMatrix(text, eccLevel) {
  if (typeof text !== 'string' || text.length === 0) return null
  var ecc = (eccLevel === 'M') ? 'M' : 'L'
  var bytes = utf8Encode(text)
  var version = selectVersion(bytes.length, ecc)
  if (!version) return null

  var size = version * 4 + 17
  var codewords = buildCodewords(bytes, version, ecc)

  var baseModules = createMatrix(size)
  var isFunc = createMatrix(size)
  var r, c
  for (r = 0; r < size; r++) {
    for (c = 0; c < size; c++) isFunc[r][c] = 0
  }

  setupFunctionPatterns(baseModules, isFunc, version)
  placeDataBits(baseModules, isFunc, codewords)

  var bestMask = 0
  var bestScore = -1
  var bestModules = null
  var maskId
  for (maskId = 0; maskId < 8; maskId++) {
    var cand = applyMask(baseModules, isFunc, ecc, maskId)
    var score = calcPenalty(cand)
    if (bestScore < 0 || score < bestScore) {
      bestScore = score
      bestMask = maskId
      bestModules = cand
    }
  }

  return {
    version: version,
    size: size,
    mask: bestMask,
    ecc: ecc,
    modules: bestModules,
  }
}

function drawToCanvas(canvas, ctx, text, options) {
  if (!ctx || typeof ctx.fillRect !== 'function') return null
  var opts = (options && typeof options === 'object') ? options : {}
  var qr = encodeMatrix(text, opts.eccLevel || 'L')
  if (!qr) return null

  var margin = (typeof opts.marginModules === 'number' && opts.marginModules >= 0) ? opts.marginModules : 4
  var totalModules = qr.size + margin * 2
  var canvasPx = (typeof opts.sizePx === 'number' && opts.sizePx > 0)
    ? opts.sizePx
    : ((canvas && canvas.width) ? canvas.width : 240)

  var cellSize = Math.floor(canvasPx / totalModules)
  if (cellSize < 1) cellSize = 1
  var qrPx = totalModules * cellSize
  var offset = Math.floor((canvasPx - qrPx) / 2)
  if (offset < 0) offset = 0

  ctx.fillStyle = opts.lightColor || '#FFFFFF'
  ctx.fillRect(0, 0, canvasPx, canvasPx)

  ctx.fillStyle = opts.darkColor || '#111827'
  var r, c
  for (r = 0; r < qr.size; r++) {
    for (c = 0; c < qr.size; c++) {
      if (qr.modules[r][c] === 1) {
        ctx.fillRect(
          offset + (c + margin) * cellSize,
          offset + (r + margin) * cellSize,
          cellSize,
          cellSize
        )
      }
    }
  }

  return {
    ok: true,
    size: qr.size,
    version: qr.version,
    totalPx: qrPx,
  }
}

module.exports = {
  encodeMatrix: encodeMatrix,
  drawToCanvas: drawToCanvas,
}
