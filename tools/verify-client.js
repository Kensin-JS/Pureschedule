'use strict'
const fs = require('node:fs')
const path = require('node:path')
const root = path.join(__dirname,'../miniprogram')
const config = require('../miniprogram/app.json')
const routes = require('../tests/mock-e2e/lib/routes')(config)
const modern = new Set(['app.js','pages/exams/exams.js','pages/grades/grades.js','pages/gxk/gxk.js','pages/index/index.js'])
let acorn
try { acorn = require('acorn') } catch (_) {
  if (process.env.CI || process.argv.includes('--require-parser')) throw Error('请先执行 npm ci')
}
const files = fs.readdirSync(root,{recursive:true,withFileTypes:true}).filter(e=>e.isFile())
const sources = files.map(e=>path.relative(root,path.join(e.parentPath,e.name)).split(path.sep).join('/'))
const main = config.pages
if (new Set(routes).size!==routes.length || config.tabBar.list.some(tab=>!main.includes(tab.pagePath))) throw Error('路由重复或 tabBar 页面被分包')
const packages=config.subpackages.map(pkg=>pkg.root+'/')
const owner=f=>packages.find(p=>f.startsWith(p))
let checked=0
for (const file of sources) {
  if (!file.endsWith('.js')) continue
  const s=fs.readFileSync(path.join(root,file),'utf8')
  if (acorn && !modern.has(file)) { acorn.parse(s,{ecmaVersion:5}); checked++ }
  for(const [,rel] of s.matchAll(/require\(['"](\.[^'"]+)['"]\)/g)) {
    let target=path.posix.join(path.posix.dirname(file),rel)
    if (!path.extname(target)) target+='.js'
    if (!sources.includes(target) || (owner(target) && owner(target)!==owner(file))) throw Error('跨包或无效引用 '+file+' -> '+target)
  }
  for(const [,route] of s.matchAll(/['"]\/(pages\/[\w/]+)(?:\?|['"])/g)) {
    if (!routes.includes(route)) throw Error('目标路由不存在 '+route)
  }
}
for (const route of routes) {
  for(const ext of ['.js','.wxml','.wxss','.json']) if(!sources.includes(route+ext)) throw Error('页面缺文件 '+route+ext)
  const wxml=fs.readFileSync(path.join(root,route+'.wxml'),'utf8')
  const js=fs.readFileSync(path.join(root,route+'.js'),'utf8')
  for (const [,handler] of wxml.matchAll(/\b(?:bind|catch):?\w+="(\w+)"/g)) {
    if (!new RegExp('\\b'+handler+'\\s*(?::\\s*function\\s*)?\\(').test(js)) throw Error(route+' 缺事件 '+handler)
  }
}
console.log(routes.length+' pages, '+packages.length+' subpackages, '+(acorn ? checked+' ES5 files':'parser skipped, use npm ci'))
