/**
 * 本地开发代理服务器（零依赖，使用 Node 内置 http/https 模块）
 *
 * 用途：作为「课表微信小程序」开发的本地前置代理。
 *  - GET  /health          健康检查，返回服务状态
 *  - GET  /api/schedule    返回本地课表数据（JSON，来自教务系统个人课表查询页提取）
 *  - ALL  /proxy?url=...   正向代理：把请求转发到指定目标 URL（用于开发时调试教务系统接口）
 *  - GET  /                返回服务说明
 *
 * 启动：node proxy.js [端口]   默认端口 8787
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const url = require('url');

const PORT = parseInt(process.argv[2] || process.env.KB_PROXY_PORT || '8787', 10);
const PUBLIC_DIR = path.join(__dirname, 'public');
const SCHEDULE_FILE = path.join(PUBLIC_DIR, 'schedule.json');
const sync = require('./sync');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Access-Control-Allow-Origin': '*',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

function serveStatic(req, res, pathname) {
  // 防目录穿越
  const safe = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, safe);
  if (!filePath.startsWith(PUBLIC_DIR)) return sendText(res, 403, 'Forbidden');
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return sendText(res, 404, 'Not Found');
  }
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const data = fs.readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': type,
    'Access-Control-Allow-Origin': '*',
    'Content-Length': data.length,
  });
  res.end(data);
}

/**
 * 正向代理：把当前请求转发到目标 URL。
 * 保留 method / query / body / 大部分请求头，转发并原样返回响应。
 */
function proxyTo(req, res, targetUrl) {
  let parsed;
  try {
    parsed = new url.URL(targetUrl);
  } catch (e) {
    return sendJSON(res, 400, { error: '无效的目标 URL', detail: e.message });
  }
  const isHttps = parsed.protocol === 'https:';
  const lib = isHttps ? https : http;

  const options = {
    hostname: parsed.hostname,
    port: parsed.port || (isHttps ? 443 : 80),
    path: parsed.pathname + parsed.search,
    method: req.method,
    headers: { ...req.headers, host: parsed.hostname },
  };
  // 代理时去掉逐跳首部，避免污染
  delete options.headers['proxy-connection'];
  delete options.headers['connection'];

  const proxyReq = lib.request(options, (proxyRes) => {
    res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
    proxyRes.pipe(res);
  });

  proxyReq.on('error', (err) => {
    sendJSON(res, 502, { error: '代理请求失败', detail: err.message });
  });

  req.pipe(proxyReq);
}

const server = http.createServer((req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname || '/';

  // CORS 预检
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    });
    return res.end();
  }

  if (pathname === '/health') {
    return sendJSON(res, 200, {
      status: 'ok',
      service: 'kb-miniprogram-dev-proxy',
      time: new Date().toISOString(),
      port: PORT,
    });
  }

  // 通用静态数据端点：/api/<name> -> public/<name>.json（grades / exams / gxk）
  const apiMatch = /^\/api\/([a-z][a-z0-9_-]*)$/.exec(pathname);
  if (apiMatch) {
    const name = apiMatch[1];
    if (name === 'schedule') {
      if (!fs.existsSync(SCHEDULE_FILE)) {
        return sendJSON(res, 404, { error: 'schedule.json 尚未生成' });
      }
      return sendJSON(res, 200, { data: JSON.parse(fs.readFileSync(SCHEDULE_FILE, 'utf8')) });
    }
    const file = path.join(PUBLIC_DIR, name + '.json');
    if (!fs.existsSync(file)) {
      return sendJSON(res, 404, { error: name + '.json 尚未生成' });
    }
    return sendJSON(res, 200, { data: JSON.parse(fs.readFileSync(file, 'utf8')) });
  }

  if (pathname === '/sync/ingest' && req.method === 'POST') {
    let raw = '';
    req.on('data', function (chunk) {
      raw += chunk;
      if (raw.length > 20 * 1024 * 1024) {
        sendJSON(res, 413, { error: '请求体超过 20MB 限制' });
        req.destroy();
      }
    });
    req.on('end', function () {
      let body;
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch (e) {
        return sendJSON(res, 400, { error: '请求体不是合法 JSON', detail: e.message });
      }
      try {
        const result = sync.handleIngest(body);
        console.log('[sync] ingest OK:', JSON.stringify(result.saved), new Date().toLocaleString('zh-CN', { hour12: false }));
        return sendJSON(res, 200, result);
      } catch (e) {
        console.error('[sync] ingest 失败:', e.message);
        return sendJSON(res, 400, { ok: false, error: e.message });
      }
    });
    return;
  }

  if (pathname === '/proxy') {
    const target = parsed.query.url;
    if (!target) return sendJSON(res, 400, { error: '缺少 url 参数，例如 /proxy?url=https://example.com' });
    return proxyTo(req, res, target);
  }

  if (pathname === '/' || pathname === '/index.html') {
    return sendText(
      res,
      200,
      '<!doctype html><meta charset="utf-8"><title>课表小程序开发代理</title>' +
        '<body style="font-family:sans-serif;margin:2em;line-height:1.7">' +
        '<h1>课表小程序开发代理</h1>' +
        '<p>本地开发前置代理已启动。</p>' +
        '<ul>' +
        '<li><code>GET /health</code> — 健康检查</li>' +
        '<li><code>GET /api/schedule</code> — 本地课表数据（JSON）</li>' +
        '<li><code>GET /api/grades</code> — 历年成绩（JSON）</li>' +
        '<li><code>GET /api/exams</code> — 考试安排（JSON）</li>' +
        '<li><code>GET /api/gxk</code> — 公选课（通识选修课成绩，JSON）</li>' +
        '<li><code>POST /sync/ingest</code> — 教务数据入库（body: {schedule, grades, exams}，null 跳过）</li>' +
        '<li><code>GET /proxy?url=目标地址</code> — 正向代理转发</li>' +
        '</ul>' +
        '<p>端口：<b>' + PORT + '</b></p></body>',
      'text/html; charset=utf-8'
    );
  }

  // 其余路径按静态文件处理
  return serveStatic(req, res, pathname);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[kb-proxy] 已启动: http://127.0.0.1:${PORT}`);
  console.log(`[kb-proxy] 健康检查: http://127.0.0.1:${PORT}/health`);
  console.log(`[kb-proxy] 课表数据: http://127.0.0.1:${PORT}/api/schedule`);
  console.log(`[kb-proxy] 正向代理: http://127.0.0.1:${PORT}/proxy?url=<目标>`);
});

server.on('error', (err) => {
  console.error('[kb-proxy] 启动失败:', err.message);
  process.exit(1);
});
