'use strict'
const crypto = require('crypto')

// 云端默认用内置解析器，避免 Node 16 加载不兼容的可选依赖。
// 仅在明确启用时尝试 cheerio，离线套件会对照验证两条解析路径。
let cheerio = null
try {
  if (process.env.KB_USE_CHEERIO === '1') cheerio = require('cheerio')
} catch (e) {
  console.warn('[getSchedule] cheerio 不可用，降级为正则解析')
}

// 与 miniprogram/utils/aes.js 的 AES_CHARS 完全一致（去掉了 0/o/1/i/l 等易混字符）
const AES_CHARS = 'ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678'

// ────────────────────────────── AES 密码加密 ──────────────────────────────

/** 生成指定长度的随机串（字符集同前端 aes.js；用 crypto.randomBytes 而非 Math.random） */
function randomString(length) {
  const len = length || 16
  const bytes = crypto.randomBytes(len)
  let out = ''
  for (let i = 0; i < len; i++) out += AES_CHARS[bytes[i] % AES_CHARS.length]
  return out
}

/**
 * AES-CBC-PKCS7 加密 → base64。
 * 与 CryptoJS（miniprogram/utils/aes.js 的 getAesString）逐字节等价：
 *   key = Utf8(keyStr) 的字节数决定算法（16→AES-128 / 24→AES-192 / 32→AES-256），iv 必须 16 字节。
 */
function aesEncrypt(plainText, keyStr, ivStr) {
  const key = Buffer.from(String(keyStr), 'utf8')
  const iv = Buffer.from(String(ivStr), 'utf8')
  if (!key.length) throw new Error('密码加密盐为空，无法加密密码')
  if (iv.length !== 16) throw new Error('AES IV 长度异常(' + iv.length + ')，无法加密密码')
  let alg
  if (key.length === 16) alg = 'aes-128-cbc'
  else if (key.length === 24) alg = 'aes-192-cbc'
  else if (key.length === 32) alg = 'aes-256-cbc'
  else throw new Error('密码加密盐长度异常(' + key.length + ')，无法加密密码')
  const cipher = crypto.createCipheriv(alg, key, iv)
  cipher.setAutoPadding(true) // PKCS7
  return Buffer.concat([cipher.update(Buffer.from(String(plainText), 'utf8')), cipher.final()])
    .toString('base64')
}

/** 等价于前端 aes.encryptPassword：64 位随机前缀 + 密码，key=salt，iv=16 位随机 */
function encryptPassword(password, salt) {
  if (!salt) throw new Error('登录页缺少密码加密盐 pwdEncryptSalt，无法加密密码')
  return aesEncrypt(randomString(64) + String(password), salt, randomString(16))
}

// ────────────────────────────── 登录页解析 ──────────────────────────────

/**
 * 解析 CAS 登录页隐藏域。注意 pwdEncryptSalt 只有 id 没有 name（每次随机 16 位），
 * 所以先按 id 取，取不到再走正则兜底（属性顺序两种写法都兼容）。
 */
function parseLoginFields(html) {
  const src = String(html || '')
  const out = { salt: '', execution: '', lt: '' }
  if (cheerio) {
    try {
      const $ = cheerio.load(src)
      out.salt = String($('input#pwdEncryptSalt').attr('value')
        || $('input[name="pwdEncryptSalt"]').attr('value') || '').trim()
      out.execution = String($('input[name="execution"]').attr('value') || '').trim()
      out.lt = String($('input[name="lt"]').attr('value') || '').trim()
    } catch (e) { /* cheerio 解析失败时全部走下面的正则 */ }
  }
  if (!out.salt) {
    const m = /id=["']pwdEncryptSalt["'][^>]*value=["']([^"']*)["']/i.exec(src)
      || /value=["']([^"']*)["'][^>]*id=["']pwdEncryptSalt["']/i.exec(src)
    if (m) out.salt = m[1]
  }
  if (!out.execution) {
    const m = /name=["']execution["'][^>]*value=["']([^"']*)["']/i.exec(src)
      || /value=["']([^"']*)["'][^>]*name=["']execution["']/i.exec(src)
    if (m) out.execution = m[1]
  }
  if (!out.lt) {
    const m = /name=["']lt["'][^>]*value=["']([^"']*)["']/i.exec(src)
      || /value=["']([^"']*)["'][^>]*name=["']lt["']/i.exec(src)
    if (m) out.lt = m[1]
  }
  return out
}

/**
 * 从失败页里抠出 CAS 的错误提示。
 * 真报错容器是 <div id="formErrorTip"><span id="showErrorTip">…；页面上常驻的
 * 「验证码登录」链接（#phoneLoginSpan > #dynamicLogin_a）不是报错，绝不能用整页文本或宽泛选择器，
 * 否则任何登录失败都会被误报成「验证码登录」。
 */
function extractLoginError(html) {
  const src = String(html || '')
  if (!src) return ''
  let text = ''
  if (cheerio) {
    try {
      const $ = cheerio.load(src)
      const tips = ['#showErrorTip', '#showWarnTip', '#formErrorTip', '#msg', '.auth_error']
      for (let i = 0; i < tips.length; i++) {
        const t = String($(tips[i]).first().text() || '').replace(/\s+/g, ' ').trim()
        if (t) { text = t; break }
      }
    } catch (e) { /* 走正则 */ }
  }
  text = String(text || '').replace(/\s+/g, ' ').trim()
  if (text) return text
  const m = /(用户名或者密码有误|用户名或密码错误|账号或密码错误|密码错误|密码已过期|密码错误次数过多|账号已被锁定|账号不存在)/.exec(src)
  return m ? m[1] : ''
}

/** 判定是不是「还在登录表单页」（有 salt 且有 password 输入框） */
function looksLikeLoginForm(html) {
  const src = String(html || '')
  return /pwdEncryptSalt/.test(src) && /name=["']?password/i.test(src)
}

module.exports = { AES_CHARS, randomString, aesEncrypt, encryptPassword, parseLoginFields, extractLoginError, looksLikeLoginForm }
