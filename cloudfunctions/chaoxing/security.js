'use strict'
const crypto = require('crypto')
const { AsyncLocalStorage } = require('async_hooks')
const storage = new AsyncLocalStorage()
function state() { return storage.getStore() }
function key() {
  const value = process.env.KB_MFA_KEY
  if (!value || Buffer.byteLength(value) < 32) throw new Error('KB_MFA_KEY must contain at least 32 bytes')
  return crypto.createHash('sha256').update(value).digest()
}
function identity() { const s = state(); if (!s || !s.id) throw new Error('Trusted identity required'); return s }
function run(id, fn) { key(); return storage.run({ id: id, deadline: Date.now() + 50000 }, fn) }
function encrypt(value) {
  const s = identity(), now = Date.now()
  const payload = Object.assign({}, value, { kind: value.kind || 'mfa', originIssuedAt: s.originIssuedAt || value.originIssuedAt || value.issuedAt || now })
  const iv = crypto.randomBytes(12), kind = payload.kind
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv)
  cipher.setAAD(Buffer.from('v2|' + kind + '|' + s.id))
  const body = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()])
  return ['v2', kind, iv.toString('base64'), cipher.getAuthTag().toString('base64'), body.toString('base64')].join('.')
}
function decrypt(ticket, ttl, expected, maxAbsoluteTtl) {
  try {
    const s = identity(), parts = String(ticket).split('.')
    if (parts.length !== 5 || parts[0] !== 'v2' || (expected && parts[1] !== expected)) return null
    const iv = Buffer.from(parts[2], 'base64')
    const tag = Buffer.from(parts[3], 'base64')
    if (iv.length !== 12 || tag.length !== 16) return null
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), iv, {authTagLength: 16})
    decipher.setAAD(Buffer.from('v2|' + parts[1] + '|' + s.id)); decipher.setAuthTag(tag)
    const p = JSON.parse(Buffer.concat([decipher.update(Buffer.from(parts[4], 'base64')), decipher.final()]).toString())
    const now = Date.now()
    const absTtl = (typeof maxAbsoluteTtl === 'number' && maxAbsoluteTtl > 0) ? maxAbsoluteTtl : ttl
    if (p.kind !== parts[1] || !Number.isFinite(p.issuedAt) || !Number.isFinite(p.originIssuedAt) || p.issuedAt > now + 60000 || p.originIssuedAt > p.issuedAt || now - p.issuedAt > ttl || now - p.originIssuedAt > absTtl) return null
    if (p.kind === 'jwSession') s.originIssuedAt = p.originIssuedAt
    return p
  } catch (_) { return null }
}
function validateUrl(value) {
  const u = new URL(value)
  const allowed = [
    'authserver.gdou.edu.cn', 'wfw.gdou.edu.cn', 'jw.gdou.edu.cn',
    'cv-p.chaoxing.com', 'v1.chaoxing.com', 'auth.chaoxing.com',
    'passport2.chaoxing.com', 'passport2-api.chaoxing.com', 'sso.chaoxing.com',
    'office.chaoxing.com', 'reserve.chaoxing.com',
  ]
  if (u.protocol !== 'https:' || !allowed.includes(u.hostname) || (u.port && u.port !== '443') || u.username || u.password) {
    throw new Error('Untrusted upstream URL')
  }
}
module.exports = { run, state, encrypt, decrypt, validateUrl }
