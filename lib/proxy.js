// @ts-check
/* 音频 / 图片反向代理。
 *
 * 前端不直连 CDN：三个平台都有 Referer 防盗链，B 站还要视频页 Referer。
 * 顺带解决 CORS，并支持「主地址 403 就换备用镜像」。
 */
const { Readable } = require('stream');
const { UA } = require('../config');

/* 只放行已知的音频 CDN，防止 /api/stream 被当成任意代理 */
const CDN_SUFFIX = [
  'music.126.net',
  'qqmusic.qq.com',
  'stream.qqmusic.qq.com',
  'music.tc.qq.com',
  'gtimg.cn',
  'qq.com',
  // B站：dash 音视频流分散在 upos-*.bilivideo.com / *.mountaintoys.cn 等
  'hdslb.com',
  'bilibili.com',
  'bilivideo.com',
  'bilivideo.cn',
  'mountaintoys.cn',
  'akamaized.net',
];

/* QQ 的 flac 会被 CDN 标成 audio/x-ogg；B站的音轨是 .m4s/.m4，也要按 mp4 给 */
const AUDIO_MIME = {
  '.flac': 'audio/flac',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.m4s': 'audio/mp4',
  '.m4': 'audio/mp4',
  '.ogg': 'audio/ogg',
};

const IMG_OK = /(^|\.)(hdslb\.com|126\.net|gtimg\.cn|qqmusic\.qq\.com)$/;

function hostAllowed(host = '') {
  const h = String(host).toLowerCase();
  return CDN_SUFFIX.some((s) => h === s || h.endsWith('.' + s));
}

function refererFor(host, refParam) {
  const h = String(host || '');
  if (/hdslb|bilivideo|mountaintoys|akamaized|bilibili/.test(h)) {
    // B站 CDN 校验 Referer，视频页最稳；refParam 只接受 bilibili 视频页格式
    return /^https:\/\/www\.bilibili\.com\/video\/BV[\w]+$/.test(refParam || '')
      ? refParam
      : 'https://www.bilibili.com/';
  }
  if (h.includes('qq')) return 'https://y.qq.com/';
  return 'https://music.163.com/';
}

async function proxyStream(req, res, target, refParam, backups = []) {
  // 依次尝试主地址 + 备用镜像（B站不同 CDN 节点经常部分 403）
  const list = [target, ...backups];
  let lastErr = 'no valid url';

  for (const raw of list) {
    let u;
    try {
      u = new URL(String(raw).replace(/^http:\/\//, 'https://'));
    } catch {
      continue;
    }
    if (!hostAllowed(u.hostname)) {
      lastErr = 'host not allowed: ' + u.hostname;
      continue;
    }
    const h = { 'User-Agent': UA, Referer: refererFor(u.hostname, refParam) };
    if (/bilibili|hdslb|bilivideo|mountaintoys/.test(u.hostname)) h.Origin = 'https://www.bilibili.com';
    if (req.headers.range) h.Range = req.headers.range;

    let r;
    try {
      r = await fetch(u.href, { headers: h });
    } catch (e) {
      lastErr = e.message;
      continue;
    }
    if (!r.ok && r.status !== 206) {
      lastErr = 'HTTP ' + r.status;
      continue;
    }

    const ext = (u.pathname.match(/\.[a-z0-9]+$/i) || [''])[0].toLowerCase();
    const out = {
      'Content-Type': AUDIO_MIME[ext] || r.headers.get('content-type') || 'audio/mpeg',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    };
    const cl = r.headers.get('content-length');
    const cr = r.headers.get('content-range');
    if (cl) out['Content-Length'] = cl;
    if (cr) out['Content-Range'] = cr;
    res.writeHead(r.status, out);
    if (!r.body) return res.end();
    const stream = Readable.fromWeb(r.body);
    stream.on('error', () => res.destroy());
    req.on('close', () => stream.destroy());
    return stream.pipe(res);
  }

  res.writeHead(502);
  res.end('fetch failed: ' + lastErr);
}

async function proxyImage(req, res, target) {
  let u;
  try {
    u = new URL(target);
  } catch {
    res.writeHead(400);
    return res.end('bad url');
  }
  if (!IMG_OK.test(u.hostname)) {
    res.writeHead(403);
    return res.end('host not allowed');
  }
  const h = {
    'User-Agent': UA,
    Referer: /hdslb/.test(u.hostname) ? 'https://www.bilibili.com/' : 'https://y.qq.com/',
  };
  try {
    const r = await fetch(u.href, { headers: h });
    res.writeHead(r.status, {
      'Content-Type': r.headers.get('content-type') || 'image/jpeg',
      'Cache-Control': 'public, max-age=86400',
    });
    if (!r.body) return res.end();
    const s = Readable.fromWeb(r.body);
    s.on('error', () => res.destroy());
    s.pipe(res);
  } catch {
    res.writeHead(502);
    res.end('img fetch failed');
  }
}

module.exports = { proxyStream, proxyImage, hostAllowed, refererFor, CDN_SUFFIX, IMG_OK };
