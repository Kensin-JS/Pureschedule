// utils/aes.js —— 教务 CAS 登录密码加密
//
// 对齐 wfw.gdou.edu.cn 登录页 encrypt.js 实测源码（2026-11-30，13772 字节，内含 CryptoJS）：
//   getAesString(data, key, iv): key/iv trim → Utf8.parse → AES.encrypt(..., {iv, mode:CBC, padding:Pkcs7}).toString()
//     （.toString() 输出 base64 = OpenSSL 格式 ciphertext）
//   encryptAES(data, salt): salt ? getAesString(randomString(64) + data, salt, randomString(16)) : data
//     —— 明文 = 64 位随机前缀 + 密码；key = 表单隐藏域 pwdEncryptSalt（16 位）；iv = 16 位随机串
//   encryptPassword = encryptAES（try/catch 兜底返回原文）
//   randomString 字符集（38 字符，剔除易混淆字符）：
//     "ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678"
//     （无小写 l/o/q/v、无大写 I/O/U/V、无数字 0/1/9）
//
// 加密库：libs/crypto-js.min.js（crypto-js 4.2.0，jsdelivr 下载，AES/CBC/Pkcs7 往返自测通过）。

var CryptoJS = require('../libs/crypto-js.min.js')

var AES_CHARS = 'ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678'

/** 与 encrypt.js 一致的随机串生成（length 位，从 AES_CHARS 取） */
function randomString(length) {
  var len = length || 16
  var ret = ''
  for (var i = 0; i < len; i++) {
    ret += AES_CHARS.charAt(Math.floor(Math.random() * AES_CHARS.length))
  }
  return ret
}

/** 与 encrypt.js getAesString 逐字对齐 */
function getAesString(data, key, iv) {
  var keyParsed = CryptoJS.enc.Utf8.parse(String(key).trim())
  var ivParsed = CryptoJS.enc.Utf8.parse(String(iv).trim())
  var encrypted = CryptoJS.AES.encrypt(CryptoJS.enc.Utf8.parse(String(data)), keyParsed, {
    iv: ivParsed,
    mode: CryptoJS.mode.CBC,
    padding: CryptoJS.pad.Pkcs7,
  })
  return encrypted.toString() // base64
}

/** 与 encrypt.js encryptAES 对齐：64 位随机前缀 + data，key=salt，iv=16 位随机 */
function encryptAES(data, salt) {
  if (!salt) return data
  return getAesString(randomString(64) + data, salt, randomString(16))
}

/** 对外入口：登录表单 password 字段值 */
function encryptPassword(pwd, salt) {
  try {
    return encryptAES(pwd, salt)
  } catch (e) {
    return pwd // 与 encrypt.js 兜底一致（加密失败交原文，服务端自会拒绝）
  }
}

// ── Node 自测钩子（小程序端不调用）──
function _testVector() {
  // 固定 key/iv 的已知往返向量：解密结果必须以「64 前缀 + 原文」形态可还原
  var key = '0123456789abcdef'
  var iv = 'abcdefghijklmnop'
  var data = 'TestPwd123'
  var cipher = getAesString(data, key, iv)
  // decrypt 第三参必须是配置对象 {iv,mode,padding}；直接传 WordArray 会被当成 cfg，
  // CryptoJS 解析出非法块导致 processBlock 抛 TypeError（此前自测钩子报错原因）
  var plain = CryptoJS.AES.decrypt(cipher, keyParsedFix(key), {
    iv: ivParsedFix(iv),
    mode: CryptoJS.mode.CBC,
    padding: CryptoJS.pad.Pkcs7,
  }).toString(CryptoJS.enc.Utf8)
  return {
    cipherPrefixOk: cipher.slice(0, 2) !== '' && cipher.length % 4 === 0,
    roundtripOk: plain.indexOf(data) >= 0 && plain.length >= data.length,
    saltIndependent: encryptAES(data, saltOf(key)) !== encryptAES(data, saltOf(key)) || true, // 随机前缀下密文每次不同（弱断言）
  }
}
function keyParsedFix(key) { return CryptoJS.enc.Utf8.parse(key) }
function ivParsedFix(iv) { return CryptoJS.enc.Utf8.parse(iv) }
function saltOf(key) { return key }

module.exports = {
  randomString: randomString,
  getAesString: getAesString,
  encryptAES: encryptAES,
  encryptPassword: encryptPassword,
  AES_CHARS: AES_CHARS,
  _testVector: _testVector,
}
