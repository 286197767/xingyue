// @ts-check
/* HTTP / 网络 / 文本 小工具。无业务状态。 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PUBLIC, MIME } = require('../config');

function sendJSON(res, obj, code = 200) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        // 非 JSON（如控制台投递的原始文本）也保留
        resolve({ raw: data });
      }
    });
  });
}

// 从任意粘贴文本里尽量提取出 cookie 串
function extractCookie(text = '') {
  const t = String(text || '').trim();
  if (!t) return '';
  const lines = t.split(/\r?\n/);
  // 1) 请求头整段：找 "cookie: xxx" 行（取最长的那条）
  const cookieLines = lines
    .filter((l) => /^cookie\s*:/i.test(l))
    .map((l) => l.replace(/^cookie\s*:/i, '').trim())
    .sort((a, b) => b.length - a.length);
  if (cookieLines.length) return cookieLines[0];
  // 2) 直接就是 cookie 串：含关键键名就直接用
  if (/(qm_keyst|MUSIC_U|qqmusic_key|uin)\s*=/.test(t)) {
    const pairs = [];
    lines.forEach((l) => {
      const kv = l.split(';');
      kv.forEach((p) => {
        const i = p.indexOf('=');
        if (i > 0 && /^[\w-]+$/.test(p.slice(0, i).trim())) pairs.push(p.trim());
      });
    });
    return pairs.join('; ') || t;
  }
  // 3) 带了 "Cookie: xxx" 前缀的单行
  return t.replace(/^cookie\s*:\s*/i, '');
}

const norm = (s = '') =>
  String(s)
    .toLowerCase()
    .replace(/[\s\-_·•.,，。!！?？'"“”‘’()（）\[\]【】]/g, '')
    .replace(/\(live\)|（live）|live版|伴奏|remix|feat.*$/g, '');

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  let file;
  try {
    file = path.join(PUBLIC, decodeURIComponent(rel));
  } catch {
    res.writeHead(400);
    return res.end('bad path');
  }
  if (!file.startsWith(PUBLIC)) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404');
    }
    const ext = path.extname(file);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      // HTML 不缓存，避免改了页面浏览器还拿旧版；JS/CSS 靠 URL 上的 ?v= 做版本控制
      'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache',
    });
    res.end(buf);
  });
}

function lanAddresses() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const n of nets[name] || []) {
      if (n.family === 'IPv4' && !n.internal) out.push(n.address);
    }
  }
  return out;
}

/* 局域网里最像「家里 WiFi」的那个地址：
 * 排除 VMware / Hyper-V / 虚拟网卡 / 热点转发网卡，优先 192.168.* */
function bestLanIP() {
  const skip = /vmware|virtualbox|hyper-v|vethernet|loopback|tailscale|zerotier|docker|wsl|npcap|tap|tun/i;
  const cands = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    if (skip.test(name)) continue;
    for (const n of nets[name] || []) {
      if (n.family === 'IPv4' && !n.internal) cands.push(n.address);
    }
  }
  const all = cands.length ? cands : lanAddresses();
  return (
    all.find((ip) => ip.startsWith('192.168.')) ||
    all.find((ip) => /^10\.(?!255\.)/.test(ip)) ||
    all.find((ip) => /^172\.(1[6-9]|2\d|3[01])\./.test(ip)) ||
    all[0] ||
    '127.0.0.1'
  );
}

module.exports = {
  sendJSON,
  readBody,
  extractCookie,
  norm,
  serveStatic,
  lanAddresses,
  bestLanIP,
};
