// @ts-check
/* 组装层：只做 HTTP 分发，不含业务逻辑。
 *
 * 职责：
 *   1. 建 http server，把请求交给 handleRequest
 *   2. 特殊路径（stream / img / events）走代理和 SSE
 *   3. 其余 `/api/xxx` 查路由表
 *   4. 静态文件
 *   5. 全局异常兜底（GUI 模式下异常会静默带走进程，必须落盘）
 *
 * 业务在 routes/ 和 lib/ 里，改功能不用动本文件。
 */
const http = require('http');
const { PORT, HOST } = require('./config');
const { logFatal } = require('./lib/log');
const { sendJSON, readBody, serveStatic } = require('./lib/util');
const { proxyStream, proxyImage } = require('./lib/proxy');
const sse = require('./lib/sse');

// 启动即校验路由表：键写错直接抛错，不留到运行时 404
const routes = require('./routes').build();

// 分享服务（:7789）。require 即启动，失败会打日志但不影响主服务。
require('./share-server');

// 桌面版把本文件 require 进 Electron 主进程。http 模块不会接管 async 回调返回的
// Promise，任何漏出 try/catch 的异常都会变成 unhandledRejection；Node 22 默认
// 直接终止进程 —— 现象就是整个界面无声消失，日志和 WER 里什么都查不到。
// 所以改成「非 async 外壳 + .catch() 兜底」，异步处理统一放 handleRequest。
const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((e) => {
    logFatal('unhandled', (e && e.stack) || e);
    try {
      if (res.headersSent || res.writableEnded) res.destroy();
      else {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('internal error');
      }
    } catch {}
  });
});

async function handleRequest(req, res) {
  let p = req.url || '/';
  try {
    const u = new URL(req.url, `http://127.0.0.1:${PORT}`);
    p = u.pathname;
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Allow-Private-Network': 'true',
      });
      return res.end();
    }
    if (p === '/api/stream') {
      const target = u.searchParams.get('u');
      if (!target) {
        res.writeHead(400);
        return res.end('missing u');
      }
      return await proxyStream(req, res, target, u.searchParams.get('ref'), u.searchParams.getAll('bk'));
    }
    if (p === '/api/img') {
      const target = u.searchParams.get('u');
      if (!target) {
        res.writeHead(400);
        return res.end('missing u');
      }
      return await proxyImage(req, res, target);
    }
    // SSE：前端订阅远程控制指令
    if (p === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      res.write(': connected\n\n');
      res.write('data: ' + JSON.stringify({ type: 'hello' }) + '\n\n');
      sse.add(res);
      const ping = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          /* 连接已断，close 事件会清理 */
        }
      }, 25000);
      req.on('close', () => {
        clearInterval(ping);
        sse.remove(res);
      });
      return;
    }

    const key = `${req.method} ${p}`;
    const handler = routes[key];
    if (handler) {
      const query = Object.fromEntries(u.searchParams.entries());
      const body = req.method === 'POST' ? await readBody(req) : {};
      const result = await handler(query, body);
      return sendJSON(res, result);
    }

    if (p.startsWith('/api/')) {
      return sendJSON(res, { error: 'not found: ' + key }, 404);
    }

    serveStatic(req, res, p);
  } catch (e) {
    console.error('[error]', p, (e && e.message) || e);
    logFatal('request ' + p, (e && e.stack) || e);
    try {
      // 流式接口可能已经写过响应头，再 writeHead 会抛 ERR_HTTP_HEADERS_SENT；
      // 这个异常发生在 catch 内部，旧写法会直接把主进程带走。
      if (res.headersSent || res.writableEnded) {
        res.destroy();
        return;
      }
      sendJSON(res, { error: (e && e.message) || String(e) }, 500);
    } catch {}
  }
}

server.on('error', (/** @type {any} */ e) => logFatal('server error', (e && e.stack) || e));

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  🎵 星月知音 已启动');
  console.log('  → http://127.0.0.1:' + PORT);
  if (HOST === '0.0.0.0') {
    const os = require('os');
    const nets = os.networkInterfaces();
    const ips = [];
    for (const name of Object.keys(nets)) {
      for (const n of nets[name] || []) {
        if (n.family === 'IPv4' && !n.internal) ips.push(n.address);
      }
    }
    ips.forEach((ip) => console.log('  → http://' + ip + ':' + PORT + '  （局域网）'));
  }
  console.log('');
});

// 最后一道防线：即使还有漏网的 Promise / 定时回调异常，也只记录、不结束 GUI 进程。
// 异常统一写到 %TEMP%\xingyue-error.log，方便定位「无声退出」。
process.on('unhandledRejection', (/** @type {any} */ r) =>
  logFatal('unhandledRejection', (r && (r.stack || r.message)) || String(r)));
process.on('uncaughtException', (/** @type {any} */ e) =>
  logFatal('uncaughtException', (e && e.stack) || e));
