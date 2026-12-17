'use strict'
/**
 * 测试：cookie 罐对「被逗号合并的多条 Set-Cookie」的解析
 * 回归重点：带 '.' 与 '-' 的 cookie 名（ADCCookie-47873-sg_210.38.137.108）
 *         不能被旧的 `[A-Za-z0-9_$-]+` token 正则切坏（整条会被吞进上一条的 value）；
 *         空值 cookie（"urlss_jw=; Path=/"）要存为 ''，has()===false 但 names() 仍列出。
 */
const path = require('path')
const kit = require('./lib/kit.js')
const paths = require('./lib/paths.js')

const cf = require(path.join(paths.CF_DIR, 'index.js'))
const createJar = cf._internal.createJar

async function run() {
  kit.out('=== 测试：cookie 罐（合并 Set-Cookie 解析）===')

  // 场景 1：一条被网关用逗号合并的 Set-Cookie 字符串
  const merged = "ADCCookie-47873-sg_210.38.137.108=abc123; Path=/, urlss=xyz; Path=/, urlss_jw=; Path=/"
  const jar = createJar()
  const applied = jar.update(merged)

  const names = jar.names()
  kit.ok('C1.1 三条 cookie 全部入罐',
    names.indexOf('ADCCookie-47873-sg_210.38.137.108') >= 0 && names.indexOf('urlss') >= 0 && names.indexOf('urlss_jw') >= 0,
    'names=' + JSON.stringify(names))
  kit.ok('C1.2 带点带横线的 ADCCookie 值正确',
    jar.toObject()['ADCCookie-47873-sg_210.38.137.108'] === 'abc123',
    '实际=' + JSON.stringify(jar.toObject()['ADCCookie-47873-sg_210.38.137.108']))
  kit.ok('C1.3 urlss 值正确', jar.toObject().urlss === 'xyz', '实际=' + JSON.stringify(jar.toObject().urlss))
  kit.ok('C1.4 空值 urlss_jw 存为空串', jar.toObject().urlss_jw === '', '实际=' + JSON.stringify(jar.toObject().urlss_jw))
  kit.ok('C1.5 has(urlss_jw)===false（空值不算「有」）', jar.has('urlss_jw') === false, '实际=' + jar.has('urlss_jw'))
  kit.ok('C1.6 names() 仍包含空值 urlss_jw', names.indexOf('urlss_jw') >= 0, 'names=' + JSON.stringify(names))
  kit.ok('C1.7 update 返回本次新增/更新的 name 列表',
    applied.indexOf('ADCCookie-47873-sg_210.38.137.108') >= 0 && applied.indexOf('urlss') >= 0 && applied.indexOf('urlss_jw') >= 0,
    'applied=' + JSON.stringify(applied))

  // 场景 2：数组形式（运行时正常形态）也要解析正确
  const jar2 = createJar()
  jar2.update(['JSESSIONID=MOCKJSESSION123; Path=/; HttpOnly', 'WFWSESSID=MOCKWFWSESS456; Path=/; HttpOnly'])
  kit.ok('C2.1 数组形式 Set-Cookie 正常解析', jar2.has('JSESSIONID') && jar2.has('WFWSESSID'),
    'names=' + JSON.stringify(jar2.names()))

  // 场景 3：单条字符串
  const jar3 = createJar()
  jar3.update('WFWSESSID=abc; Path=/; HttpOnly')
  kit.ok('C2.2 单条字符串 Set-Cookie 正常解析', jar3.has('WFWSESSID'), 'names=' + JSON.stringify(jar3.names()))

  // 场景 4：Expires 里的逗号不能被误切
  const jar4 = createJar()
  jar4.update('sid=1; Expires=' + new Date(Date.now() + 86400000).toUTCString() + '; Path=/')
  kit.ok('C2.3 Expires 日期里的逗号不触发误切', jar4.toObject().sid === '1',
    '实际=' + JSON.stringify(jar4.toObject().sid))

  // 场景 5：重复调用同值不重复计入 changed
  const jar5 = createJar()
  jar5.update('sid=1; Path=/')
  const first = jar5.update('sid=1; Path=/')
  kit.ok('C3.1 同值重复更新不重复上报 name', first.length === 0, 'applied=' + JSON.stringify(first))

  // 场景 6：RFC 6265 Path 隔离（/authserver、/personalInfo 与 / 互不覆盖、互不串发）
  const jar6 = createJar()
  jar6.update([
    'WFWSESSID=ROOT_WFW; Path=/; HttpOnly',
    'JSESSIONID=AUTH_JSESS; Path=/authserver; HttpOnly',
    'route=AUTH_ROUTE; Path=/authserver',
    'JSESSIONID=PI_JSESS; Path=/personalInfo; HttpOnly',
    'route=PI_ROUTE; Path=/personalInfo',
  ])
  const entries6 = jar6.toEntries()
  const hasAuthEntry = entries6.some(function (e) { return e.name === 'JSESSIONID' && e.path === '/authserver' && e.value === 'AUTH_JSESS' })
  const hasPiEntry = entries6.some(function (e) { return e.name === 'JSESSIONID' && e.path === '/personalInfo' && e.value === 'PI_JSESS' })
  const hasRootEntry = entries6.some(function (e) { return e.name === 'WFWSESSID' && e.path === '/' && e.value === 'ROOT_WFW' })
  kit.ok('C4.1 toEntries 保留 /authserver、/personalInfo 与 / 三组隔离条目',
    hasAuthEntry && hasPiEntry && hasRootEntry, 'entries=' + JSON.stringify(entries6.map(function (e) { return e.name + '@' + e.path })))

  const hdrAuth = jar6.header('https://wfw.gdou.edu.cn/authserver/login')
  kit.ok('C4.2 发往 /authserver/login 带 AUTH_JSESS 与 ROOT_WFW 且不含 PI_JSESS',
    hdrAuth.indexOf('JSESSIONID=AUTH_JSESS') >= 0
      && hdrAuth.indexOf('WFWSESSID=ROOT_WFW') >= 0
      && hdrAuth.indexOf('PI_JSESS') < 0
      && hdrAuth.indexOf('PI_ROUTE') < 0,
    'header=' + hdrAuth)

  const hdrJw = jar6.header('https://wfw.gdou.edu.cn/https://jw.gdou.edu.cn/xkcx/xkmdcx_cxXkmdcxIndex.html')
  kit.ok('C4.3 发往教务端点只含 WFWSESSID，不含 /authserver 或 /personalInfo 的 JSESSIONID/route',
    hdrJw === 'WFWSESSID=ROOT_WFW',
    'header=' + hdrJw)

  kit.ok('C4.4 namesFor 教务端点仅返回 ["WFWSESSID"]',
    JSON.stringify(jar6.namesFor('https://wfw.gdou.edu.cn/https://jw.gdou.edu.cn/')) === JSON.stringify(['WFWSESSID']),
    'namesFor=' + JSON.stringify(jar6.namesFor('https://wfw.gdou.edu.cn/https://jw.gdou.edu.cn/')))

  const scoped = createJar()
  scoped.update('sid=one; Path=/; Secure', 'https://wfw.gdou.edu.cn/login')
  kit.ok('C5.1 host-only Cookie 不跨域', scoped.header('https://jw.gdou.edu.cn/') === '')
  kit.ok('C5.2 Secure Cookie 不通过 HTTP 发送', scoped.header('http://wfw.gdou.edu.cn/') === '')
  scoped.update('evil=value; Domain=evil.example; Path=/', 'https://wfw.gdou.edu.cn/')
  kit.ok('C5.3 拒绝来源之外 Domain', !scoped.has('evil'))
  scoped.update('sid=one; Path=/; Max-Age=0', 'https://wfw.gdou.edu.cn/')
  kit.ok('C5.4 Max-Age=0 删除 Cookie', !scoped.has('sid'))
  scoped.update('past=value; Path=/; Expires=Thu, 01 Jan 1970 00:00:01 GMT', 'https://wfw.gdou.edu.cn/')
  kit.ok('C5.5 过期 Cookie 不保存', !scoped.has('past'))
  scoped.update('sid=one; Path=/; Secure', 'https://wfw.gdou.edu.cn/')
  scoped.update('sid=one; Path=/', 'https://wfw.gdou.edu.cn/')
  kit.ok('C5.6 同值更新仍刷新属性', scoped.header('http://wfw.gdou.edu.cn/') === 'sid=one')
  kit.finish('测试 cookie-jar')
}

run().catch(function (e) {
  kit.out('TEST HARNESS ERROR: ' + (e && e.stack ? e.stack : e))
  process.exitCode = 1
})