'use strict'
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

// 仅豁免 mock 套件内原有的六个合成号码。新增号码和定制规则始终检查。
const mockTokens = new Set([
  "43357fcae8b3b55d83114f28",
  "359ea74a80a57accd42a7311",
  "1bd2b169a9e74a32133550e7",
  "a6942f9771d67f34034d2f19",
  "f1d8142cbb59c0a2f93f91fb",
  "3b6abc6794e36e70cc9e923b"
])
function rules(root) {
  const local = path.join(root, '.privacy-patterns')
  const values = []
  for (const input of [process.env.KB_PRIVACY_PATTERNS, fs.existsSync(local) && fs.readFileSync(local,'utf8')]) {
    if (!input || !input.trim()) continue
    try {
      const list = input.trim().startsWith('[') ? JSON.parse(input) : input.split(/\r?\n/)
      for (const v of list) if (typeof v === 'string' && v.trim()) values.push(new RegExp(v.trim(),'i'))
    } catch (_) { throw new Error('隐私规则格式错误，已中止扫描') }
  }
  return values
}
function scan(root, options = {}) {
  const extra = rules(options.patternRoot || root)
  const hits = []
  let files = 0
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, {withFileTypes:true})) {
      const file = path.join(dir,entry.name)
      const rel = path.relative(root,file).split(path.sep).join('/')
      if (rel === '.git') continue
      if (entry.isSymbolicLink()) { hits.push(rel + ' (链接)'); continue }
      const fixture = rel.startsWith('tests/mock-e2e/')
      if (entry.isDirectory()) {
        if (!options.publicTree && (['.cloudbase','server/data','server/public','tests/mock-e2e/out'].includes(rel) ||
          (entry.name === 'node_modules' && !fixture))) continue
        if ((rel === 'tests/mock-e2e/out' || rel === 'node_modules') && !options.strictArtifacts) continue
        visit(file)
        continue
      }
      if (!options.publicTree && ['.privacy-patterns','project.private.config.json','debug.log'].includes(rel)) continue
      if (options.publicTree && /^(?:server\/(data|public)\/|\.privacy-patterns$|\.cloudbase\/|project\.private\.config\.json$|\.private-project$|tests\/mock-e2e\/out\/)|\.(?:pem|key|env|log|exe|apk)$/i.test(rel)) {
        hits.push(rel + ' (私有文件)'); continue
      }
      if (/\.(png|jpe?g|gif|webp|ico|woff2?)$/i.test(rel)) continue
      files++
      const privateConfig = !options.publicTree && ['project.config.json','miniprogram/config.local.js'].includes(rel)
      const lines = fs.readFileSync(file,'utf8').split(/\r?\n/)
      lines.forEach((line,index) => {
        const numeric = line.match(/\b(?:\d{11,12}|\d{17}[\dXx])\b/g) || []
        const unexpectedNumber = numeric.some(v => !fixture || !mockTokens.has(crypto.createHash('sha256').update(v).digest('hex').slice(0,24)))
        const id = !privateConfig && /\b(?:wx[0-9a-f]{16}|cloud1-[a-z0-9]{10,}|adunit-[0-9a-f]{12,})\b/i.test(line)
        const secret = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|["']?KB_MFA_KEY["']?\s*[:=]\s*['"][^'"]{16,}/.test(line)
        if (id || unexpectedNumber || secret || extra.some(re=>re.test(line))) hits.push(rel + ':' + (index+1))
      })
    }
  }
  visit(root)
  return { files, hits }
}
module.exports = { scan, rules }
