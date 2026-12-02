'use strict'
// tests/mock-e2e 极简断言/比对工具（不依赖任何外部包）
const results = []

function out(s) { process.stdout.write(s + '\n') }

function ok(name, cond, detail) {
  const pass = !!cond
  results.push({ name: name, pass: pass, detail: detail === undefined ? '' : String(detail) })
  out((pass ? 'PASS' : 'FAIL') + ' | ' + name + (detail !== undefined ? ' | ' + detail : ''))
  return pass
}

function info(s) { out('     - ' + s) }

function finish(title) {
  const fails = results.filter(function (r) { return !r.pass })
  out('')
  out('==== ' + title + ': ' + (results.length - fails.length) + '/' + results.length + ' passed, ' + fails.length + ' failed ====')
  fails.forEach(function (f) { out('FAILED >> ' + f.name + ' | ' + f.detail) })
  process.exitCode = fails.length ? 1 : 0
  return fails.length === 0
}

function typeOf(v) {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  return typeof v
}

function brief(v) {
  if (v === undefined) return 'undefined'
  if (v === null) return 'null'
  if (typeof v === 'object') return JSON.stringify(v).slice(0, 140)
  return JSON.stringify(v)
}

/** 深比对（忽略对象键顺序）；opts.ignoreGeneratedAt 忽略所有 *.generatedAt 时间戳 */
function deepDiff(a, b, p, opts) {
  opts = opts || {}
  const diffs = []
  const path = p || ''
  if (opts.ignoreGeneratedAt && /\.generatedAt$/.test(path)) return diffs
  const ta = typeOf(a), tb = typeOf(b)
  if (ta !== tb) { diffs.push(path + ': type ' + ta + ' != ' + tb + ' (' + brief(a) + ' vs ' + brief(b) + ')'); return diffs }
  if (ta === 'array') {
    if (a.length !== b.length) diffs.push(path + '.length: ' + a.length + ' != ' + b.length)
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      diffs.push.apply(diffs, deepDiff(a[i], b[i], path + '[' + i + ']', opts))
    }
    return diffs
  }
  if (ta === 'object') {
    const keys = Object.keys(a).concat(Object.keys(b)).filter(function (k, i, arr) { return arr.indexOf(k) === i })
    keys.forEach(function (k) {
      const kp = path ? path + '.' + k : k
      if (opts.ignoreGeneratedAt && /\.generatedAt$/.test(kp)) return
      if (!(k in a)) { diffs.push(kp + ': only in B -> ' + brief(b[k])); return }
      if (!(k in b)) { diffs.push(kp + ': only in A -> ' + brief(a[k])); return }
      diffs.push.apply(diffs, deepDiff(a[k], b[k], kp, opts))
    })
    return diffs
  }
  if (a !== b) diffs.push(path + ': ' + brief(a) + ' != ' + brief(b))
  return diffs
}

/** 递归收集所有出现过的对象键名 -> 出现路径数组 */
function collectKeys(v, set, p) {
  set = set || {}
  p = p || ''
  if (!v || typeof v !== 'object') return set
  if (Array.isArray(v)) {
    v.forEach(function (x, i) { collectKeys(x, set, p + '[' + i + ']') })
    return set
  }
  Object.keys(v).forEach(function (k) {
    const kp = p ? p + '.' + k : k
    set[k] = (set[k] || []).concat([kp])
    collectKeys(v[k], set, kp)
  })
  return set
}

module.exports = { ok: ok, info: info, out: out, finish: finish, deepDiff: deepDiff, collectKeys: collectKeys, results: results }
