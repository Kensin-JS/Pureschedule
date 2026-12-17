'use strict'
/**
 * 测试：v1.1.0 离线课表转递码（pages/compare/transfer.js）、本地 Canvas 二维码（pages/compare/qrcode.js）与单好友存储
 */
const path = require('path')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')
const createWxStub = require('./lib/wxstub.js').createWxStub

const MINI_DIR = path.join(paths.PROJECT_ROOT, 'miniprogram')
const TRANSFER_FILE = path.join(MINI_DIR, 'pages', 'compare', 'transfer.js')
const QRCODE_FILE = path.join(MINI_DIR, 'pages', 'compare', 'qrcode.js')
const LOCAL_STORE_FILE = path.join(MINI_DIR, 'utils', 'local_store.js')

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

function b64UrlEncodeBytes(bytes) {
  const out = []
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] & 0xFF
    const has1 = (i + 1) < bytes.length
    const has2 = (i + 2) < bytes.length
    const b1 = has1 ? (bytes[i + 1] & 0xFF) : 0
    const b2 = has2 ? (bytes[i + 2] & 0xFF) : 0
    const trip = (b0 << 16) | (b1 << 8) | b2
    out.push(B64_ALPHABET.charAt((trip >>> 18) & 0x3F))
    out.push(B64_ALPHABET.charAt((trip >>> 12) & 0x3F))
    if (has1) out.push(B64_ALPHABET.charAt((trip >>> 6) & 0x3F))
    if (has2) out.push(B64_ALPHABET.charAt(trip & 0x3F))
  }
  return out.join('')
}

function buildManualFrame(transferMod, rawBodyBytes) {
  const frame = [1, 0].concat(rawBodyBytes)
  const crc = transferMod.crc16Ccitt(frame, 0, frame.length)
  frame.push((crc >>> 8) & 0xFF)
  frame.push(crc & 0xFF)
  return 'PSKB1:' + b64UrlEncodeBytes(frame)
}

function verifyFinder(modules, r0, c0) {
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 7; c++) {
      const isBorder = (r === 0 || r === 6 || c === 0 || c === 6)
      const isCore = (r >= 2 && r <= 4 && c >= 2 && c <= 4)
      const expect = (isBorder || isCore) ? 1 : 0
      if (modules[r0 + r][c0 + c] !== expect) return false
    }
  }
  return true
}

function verifyAlignment(modules, cr, cc) {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dark = (dr === -2 || dr === 2 || dc === -2 || dc === 2 || (dr === 0 && dc === 0)) ? 1 : 0
      if (modules[cr + dr][cc + dc] !== dark) return false
    }
  }
  return true
}

function run() {
  kit.out('=== 测试：v1.1.0 离线转递码与本地二维码 ===')

  const prevWx = global.wx
  const wxStub = createWxStub()
  global.wx = wxStub

  delete require.cache[require.resolve(TRANSFER_FILE)]
  delete require.cache[require.resolve(QRCODE_FILE)]
  delete require.cache[require.resolve(LOCAL_STORE_FILE)]
  const transfer = require(TRANSFER_FILE)
  const qrcode = require(QRCODE_FILE)
  const localStore = require(LOCAL_STORE_FILE)

  // ── 1. 完整往返（含中文、emoji、多类型、单双周、>30 周次与隐私字段剥离）──
  const sampleCourses = [
    {
      name: '高等数学Ⅰ（上）',
      day: 1,
      sectionStart: 1,
      sectionEnd: 2,
      weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
      location: '主楼A-302',
      teacher: '张教授',
      type: '理论',
      credit: 5,
      category: '必修',
    },
    {
      name: '大学物理实验🧪',
      day: 3,
      sectionStart: 5,
      sectionEnd: 6,
      weeks: [1, 3, 5, 7, 9, 11, 13],
      location: '实验楼C-201',
      teacher: '李老师',
      type: '实验',
      credit: 1.5,
    },
    {
      name: '工程实训与长周期',
      day: 5,
      sectionStart: 7,
      sectionEnd: 8,
      weeks: [2, 3, 4, 7, 31, 35],
      location: '实训中心',
      teacher: '王老师',
      type: '实践',
    },
  ]

  const encRes = transfer.encodeTransferCode({
    nickname: '小明🎓',
    semester: {
      yearText: '2026-2027',
      term: 1,
      name: '2026-2027学年第1学期',
      startDate: '2026-08-31',
      totalWeeks: 19,
    },
    courses: sampleCourses,
    grades: [{ score: 95 }],
    exams: [{ courseName: '高数期末' }],
    dailyTempEvents: { '2026-09-07': [{ title: '私密安排' }] },
    student: { name: '禁止带入' },
  })
  const decRes = encRes.ok ? transfer.decodeTransferCode(encRes.code) : null

  kit.ok('Q1 encodeTransferCode -> decodeTransferCode 往返保留昵称/学期/中文emoji/溢出周次并剥离成绩考试私密字段',
    encRes.ok === true
      && encRes.code.indexOf('PSKB1:') === 0
      && !!decRes && decRes.ok === true
      && decRes.data.nickname === '小明🎓'
      && decRes.data.semester.yearText === '2026-2027'
      && decRes.data.semester.term === 1
      && decRes.data.semester.startDate === '2026-08-31'
      && decRes.data.semester.totalWeeks === 19
      && decRes.data.courses.length === 3
      && decRes.data.courses[0].name === '高等数学Ⅰ（上）'
      && decRes.data.courses[0].weeksText === '1-16周'
      && decRes.data.courses[1].type === '实验'
      && decRes.data.courses[1].weeksText === '1-13周(单)'
      && decRes.data.courses[2].type === '实践'
      && JSON.stringify(decRes.data.courses[2].weeks) === '[2,3,4,7,31,35]'
      && decRes.data.courses[2].weeksText === '2-4周,7周,31周,35周'
      && decRes.data.grades === undefined
      && decRes.data.exams === undefined
      && decRes.data.dailyTempEvents === undefined
      && decRes.data.student === undefined
      && decRes.data.courses[0].credit === undefined
      && decRes.data.courses[0].category === undefined,
    'len=' + (encRes.code ? encRes.code.length : 0))

  // ── 2. 历史学期 startDate 为空串仍合法 + 混杂前后文本可提取 ──
  const histEnc = transfer.encodeTransferCode({
    nickname: '小李',
    semester: { yearText: '2025-2026', term: 2, name: '2025-2026学年第2学期', startDate: '', totalWeeks: 18 },
    courses: [sampleCourses[0]],
  })
  const noisyShare = '这是我的课表，快导入比对：\n  ' + histEnc.code + '  \n（来自无印简化课表）'
  const histDec = transfer.decodeTransferCode(noisyShare)
  kit.ok('Q2 历史学期 startDate="" 合法且能从分享文案前后空白中提取转递码',
    histEnc.ok && histDec.ok
      && histDec.data.semester.startDate === ''
      && histDec.data.semester.totalWeeks === 18
      && histDec.data.nickname === '小李',
    '')

  // ── 3. 字典去重 + 位掩码 + LZ77 体积压缩验证 ──
  const denseCourses = []
  const coursePool = ['数据结构与算法', '计算机组成原理', '操作系统原理', '计算机网络', '软件工程导论', '数据库系统']
  const locPool = ['主楼A-301', '主楼A-302', '实验楼B-405']
  const teacherPool = ['陈老师', '林老师', '黄老师']
  for (let i = 0; i < 16; i++) {
    denseCourses.push({
      name: coursePool[i % coursePool.length],
      day: (i % 5) + 1,
      sectionStart: ((i % 4) * 2) + 1,
      sectionEnd: ((i % 4) * 2) + 2,
      weeks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
      location: locPool[i % locPool.length],
      teacher: teacherPool[i % teacherPool.length],
      type: i % 3 === 0 ? '实验' : '理论',
    })
  }
  const denseJsonLen = JSON.stringify(denseCourses).length
  const denseEnc = transfer.encodeTransferCode({
    nickname: '测试同学',
    semester: { yearText: '2026-2027', term: 1, name: '2026-2027学年第1学期', startDate: '2026-08-31', totalWeeks: 19 },
    courses: denseCourses,
  })
  const denseDec = transfer.decodeTransferCode(denseEnc.code)
  kit.ok('Q3 16门课压缩后 PSKB1 长度显著小于原始 JSON（< 55%）且无损还原',
    denseEnc.ok && denseDec.ok
      && denseDec.data.courses.length === 16
      && denseEnc.code.length < Math.floor(denseJsonLen * 0.55)
      && denseEnc.code.length >= 200 && denseEnc.code.length <= 800,
    'pskbLen=' + denseEnc.code.length + ' rawJsonLen=' + denseJsonLen)

  // ── 4. 异常输入与损坏转递码安全返回 { ok: false, msg } ──
  const flippedChar = denseEnc.code.slice(0, 15)
    + (denseEnc.code.charAt(15) === 'A' ? 'B' : 'A')
    + denseEnc.code.slice(16)
  const truncatedCode = denseEnc.code.slice(0, Math.floor(denseEnc.code.length / 2))
  const badUtf8Code = buildManualFrame(transfer, [2, 0xC3, 0x28])
  const emptyNickFrameCode = buildManualFrame(transfer, [0, 0, 1, 0, 0, 19, 0, 0, 0, 0])

  const badWeekOver100 = transfer.encodeTransferCode({
    nickname: '超周测试',
    semester: { yearText: '2026-2027', term: 1, name: '2026-2027学年第1学期', startDate: '2026-08-31', totalWeeks: 19 },
    courses: [
      { name: '超周课程', day: 1, sectionStart: 1, sectionEnd: 2, weeks: [1, 101], location: '主楼', teacher: '王老师', type: '理论' },
    ],
  })

  const badCases = [
    transfer.encodeTransferCode({ nickname: '   ', semester: { startDate: '2026-08-31', totalWeeks: 19 }, courses: sampleCourses }),
    badWeekOver100,
    transfer.decodeTransferCode(''),
    transfer.decodeTransferCode('HELLO:ABCD'),
    transfer.decodeTransferCode('PSKB1:@@@'),
    transfer.decodeTransferCode('PSKB1:A'),
    transfer.decodeTransferCode(flippedChar),
    transfer.decodeTransferCode(truncatedCode),
    transfer.decodeTransferCode(badUtf8Code),
    transfer.decodeTransferCode(emptyNickFrameCode),
  ]
  const allRejectedCleanly = badCases.every(function (r) {
    return r && r.ok === false && typeof r.msg === 'string' && r.msg.length > 0
  })
  kit.ok('Q4 空昵称/周次>100/错前缀/非法Base64/CRC位翻转/截断/损坏UTF-8 均返回 { ok:false, msg } 不抛异常',
    allRejectedCleanly,
    'msgs=' + badCases.map(function (r) { return r.msg }).join(' | '))

  // ── 5. qrcode.js encodeMatrix & drawToCanvas ──
  const qr1 = qrcode.encodeMatrix(denseEnc.code, 'L')
  const qr2 = qrcode.encodeMatrix(denseEnc.code, 'L')
  const expectedSize = qr1 ? (qr1.version * 4 + 17) : 0
  let matrixValid = !!(qr1 && qr2
    && qr1.version >= 1 && qr1.version <= 25
    && qr1.size === expectedSize
    && Array.isArray(qr1.modules) && qr1.modules.length === expectedSize
    && JSON.stringify(qr1) === JSON.stringify(qr2))

  if (matrixValid) {
    for (let r = 0; r < expectedSize; r++) {
      if (!Array.isArray(qr1.modules[r]) || qr1.modules[r].length !== expectedSize) { matrixValid = false; break }
      for (let c = 0; c < expectedSize; c++) {
        if (qr1.modules[r][c] !== 0 && qr1.modules[r][c] !== 1) { matrixValid = false; break }
      }
    }
    if (!verifyFinder(qr1.modules, 0, 0)
      || !verifyFinder(qr1.modules, 0, expectedSize - 7)
      || !verifyFinder(qr1.modules, expectedSize - 7, 0)) {
      matrixValid = false
    }
    for (let i = 8; i < expectedSize - 8; i++) {
      // 跳过行6/列6上与校正图形重叠的区间（保留定时图形与校正图形互不覆盖）
      const inAlignCol = (qr1.version >= 7) && (
        (qr1.version === 14 && (Math.abs(i - 26) <= 2 || Math.abs(i - 46) <= 2))
        || (qr1.version !== 14 && Math.abs(i - 6) <= 2)
      )
      if (inAlignCol) continue
      const bit = (i % 2 === 0) ? 1 : 0
      if (qr1.modules[6][i] !== bit || qr1.modules[i][6] !== bit) {
        matrixValid = false
        break
      }
    }
  }
  kit.ok('Q5 qrcode.encodeMatrix 对真实 PSKB1 串生成确定性合法矩阵（含寻像与时序图形）',
    matrixValid,
    qr1 ? ('version=' + qr1.version + ' size=' + qr1.size + ' codeLen=' + denseEnc.code.length) : 'null')

  // 回归：V7 / V15 / V21 / V25 第 6 行与第 6 列的 5x5 校正图形必须完整写入，不能被定时图形跳过
  const alignSpecs = [
    { ver: 7, len: 145, pos: [6, 22, 38] },
    { ver: 15, len: 490, pos: [6, 26, 48, 70] },
    { ver: 21, len: 900, pos: [6, 28, 50, 72, 94] },
    { ver: 25, len: 1220, pos: [6, 32, 58, 84, 110] },
  ]
  const alignFails = []
  alignSpecs.forEach(function (sp) {
    const m = qrcode.encodeMatrix('A'.repeat(sp.len), 'L')
    if (!m || m.version !== sp.ver) {
      alignFails.push('V' + sp.ver + ':ver=' + (m && m.version))
      return
    }
    const sz = m.size
    for (let ai = 0; ai < sp.pos.length; ai++) {
      for (let aj = 0; aj < sp.pos.length; aj++) {
        const cr = sp.pos[ai]
        const cc = sp.pos[aj]
        const inTopLeft = (cr <= 8 && cc <= 8)
        const inTopRight = (cr <= 8 && cc >= sz - 9)
        const inBotLeft = (cr >= sz - 9 && cc <= 8)
        if (inTopLeft || inTopRight || inBotLeft) continue
        if (!verifyAlignment(m.modules, cr, cc)) {
          alignFails.push('V' + sp.ver + '@(' + cr + ',' + cc + ')')
        }
      }
    }
  })
  kit.ok('Q5b qrcode.js V7/V15/V21/V25 行6/列6与全部校正图形 5x5 完整无缺失',
    alignFails.length === 0,
    'fails=' + JSON.stringify(alignFails))

  // drawToCanvas 模拟 2D Canvas 上下文
  const rectCalls = []
  const mockCanvas = { width: 280, height: 280 }
  const mockCtx = {
    fillStyle: '',
    fillRect: function (x, y, w, h) {
      rectCalls.push({ style: this.fillStyle, x: x, y: y, w: w, h: h })
    },
  }
  const drawRes = qrcode.drawToCanvas(mockCanvas, mockCtx, denseEnc.code, { sizePx: 280, marginModules: 4 })
  let darkModulesCount = 0
  if (qr1) {
    for (let r = 0; r < qr1.size; r++) {
      for (let c = 0; c < qr1.size; c++) {
        if (qr1.modules[r][c] === 1) darkModulesCount++
      }
    }
  }
  const darkCalls = rectCalls.slice(1)
  const drawBoundsOk = rectCalls.length === darkModulesCount + 1
    && rectCalls[0].x === 0 && rectCalls[0].y === 0 && rectCalls[0].w === 280 && rectCalls[0].h === 280
    && darkCalls.every(function (rc) {
      return Number.isInteger(rc.x) && Number.isInteger(rc.y)
        && rc.w > 0 && rc.w === rc.h
        && rc.x >= 0 && rc.y >= 0
        && rc.x + rc.w <= 280 && rc.y + rc.h <= 280
    })
  kit.ok('Q6 qrcode.drawToCanvas 正确绘制留白底与整数像素模块',
    !!drawRes && drawRes.ok === true && drawRes.size === qr1.size && drawBoundsOk,
    'rects=' + rectCalls.length + ' darkModules=' + darkModulesCount)

  // 超出 V25 容量干净返回 null
  const tooLong = 'A'.repeat(1500)
  const overMatrix = qrcode.encodeMatrix(tooLong, 'L')
  const overDraw = qrcode.drawToCanvas(mockCanvas, mockCtx, tooLong, { sizePx: 280 })
  kit.ok('Q7 超出 V25 容量时 encodeMatrix 与 drawToCanvas 干净返回 null',
    overMatrix === null && overDraw === null,
    '')

  // ── 6. 单好友覆盖与清空 ──
  const savedA = localStore.savePartnerSchedule({
    nickname: '好友A',
    semester: decRes.data.semester,
    courses: [decRes.data.courses[0]],
  })
  const savedB = localStore.savePartnerSchedule({
    nickname: '好友B',
    semester: decRes.data.semester,
    courses: [decRes.data.courses[1]],
  })
  const curPartner = localStore.getPartnerSchedule()
  localStore.clearPartnerSchedule()
  const clearedPartner = localStore.getPartnerSchedule()
  kit.ok('Q8 savePartnerSchedule 单好友覆盖旧记录且 clearPartnerSchedule 彻底清空',
    !!savedA && !!savedB
      && !!curPartner && curPartner.nickname === '好友B'
      && curPartner.courses.length === 1 && curPartner.courses[0].name === '大学物理实验🧪'
      && clearedPartner === null,
    '')

  if (prevWx === undefined) delete global.wx
  else global.wx = prevWx

  kit.finish('v1.1.0 离线转递码与本地二维码')
}

try {
  run()
} catch (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
}
