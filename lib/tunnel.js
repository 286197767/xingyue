/* cloudflared 快速隧道
 *
 * 目的：让朋友在公网打开分享链接。
 * - 只暴露分享服务（127.0.0.1:7789），主应用接口不出网
 * - 二进制放 data/cloudflared.exe，没有就自动下载（走系统代理 / Clash 常见端口）
 * - 隧道断了会在下次用到时自动重开；URL 每次不一样，所以现用现取
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA = process.env.MB_DATA_DIR || path.join(ROOT, 'data');
const BIN = path.join(DATA, 'cloudflared.exe');
const LOG = path.join(DATA, 'tunnel.log');
const SHARE_PORT = Number(process.env.MB_SHARE_PORT || 7789);
const DL_URL = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe';

let proc = null;
let url = '';
let starting = null;
let lastErr = '';

function log(msg) {
  const line = `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${msg}\n`;
  try {
    fs.appendFileSync(LOG, line);
  } catch {
    /* 写不了日志不影响功能 */
  }
  console.log('[tunnel]', msg);
}

function hasBin() {
  try {
    return fs.statSync(BIN).size > 1024 * 1024;
  } catch {
    return false;
  }
}

function curlDownload(proxy) {
  return new Promise((resolve) => {
    const args = ['-L', '--max-time', '300', '-sS', '-o', BIN, DL_URL];
    if (proxy) args.splice(1, 0, '-x', proxy);
    const p = spawn('curl.exe', args, { windowsHide: true });
    p.on('error', () => resolve(false));
    p.on('exit', (code) => resolve(code === 0 && hasBin()));
  });
}

async function ensureBin() {
  if (hasBin()) return true;
  try {
    fs.mkdirSync(DATA, { recursive: true });
  } catch {}
  const proxies = [];
  for (const v of [process.env.HTTPS_PROXY, process.env.HTTP_PROXY, process.env.https_proxy]) {
    if (v && !proxies.includes(v)) proxies.push(v);
  }
  // Clash 常见端口兜底
  for (const p of ['http://127.0.0.1:7897', 'http://127.0.0.1:7890']) {
    if (!proxies.includes(p)) proxies.push(p);
  }
  proxies.push(''); // 最后再试直连
  for (const p of proxies) {
    log('下载 cloudflared' + (p ? '（代理 ' + p + '）' : '（直连）'));
    if (await curlDownload(p)) {
      log('cloudflared 就绪');
      return true;
    }
  }
  lastErr = 'cloudflared 下载失败（检查网络/代理）';
  log(lastErr);
  return false;
}

function start() {
  if (proc && url) return Promise.resolve(url);
  if (starting) return starting;
  starting = (async () => {
    if (!(await ensureBin())) return '';
    return new Promise((resolve) => {
      const args = [
        'tunnel',
        '--url',
        'http://127.0.0.1:' + SHARE_PORT,
        '--protocol',
        'http2', // 走 443，比 QUIC 更容易过代理/防火墙
        '--no-autoupdate',
      ];
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        starting = null;
        resolve(v);
      };
      const p = spawn(BIN, args, { windowsHide: true });
      proc = p;
      let buf = '';
      const onData = (d) => {
        const s = d.toString();
        buf += s;
        if (buf.length > 8000) buf = buf.slice(-8000);
        const m = buf.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
        if (m && !url) {
          url = m[0];
          log('隧道就绪 ' + url);
          finish(url);
        }
      };
      p.stdout.on('data', onData);
      p.stderr.on('data', onData);
      p.on('error', (e) => {
        lastErr = e.message;
        log('拉起失败 ' + e.message);
        finish('');
      });
      p.on('exit', (code) => {
        log('cloudflared 退出 code=' + code);
        if (proc === p) {
          proc = null;
          url = '';
        }
      });
      // 首次要连边缘节点，给 25 秒
      const timer = setTimeout(() => {
        if (!url) {
          lastErr = '隧道建立超时';
          log(lastErr);
          finish('');
        }
      }, 25000);
    });
  })();
  return starting;
}

/* 已经拿到 URL 就直接用；进程死了会重开 */
async function ensure() {
  if (url && proc && !proc.killed) return url;
  return start();
}

function current() {
  return { url, running: !!(proc && !proc.killed), err: lastErr };
}

function stop() {
  try {
    if (proc) proc.kill();
  } catch {}
  proc = null;
  url = '';
}

module.exports = { ensure, current, stop, BIN, SHARE_PORT };

// 应用退出时顺手把隧道进程收掉，别留孤儿
process.on("exit", () => { try { if (proc) proc.kill(); } catch {} });
