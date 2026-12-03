// @ts-check
/* 分享服务（独立端口 :7789）。
 *
 * 为什么单独开端口：隧道只指向这个服务，主应用的 /api/control（能遥控播放/音量）
 * 一律不出网，朋友最多只能听这一首分享歌，或跟房主一起听。
 */
const http = require('http');
const share = require('./lib/share');
const sharepage = require('./lib/sharepage');
const tunnel = require('./lib/tunnel');
const room = require('./lib/room');
const audioCache = require('./lib/audio-cache');
const { proxyStream, proxyImage } = require('./lib/proxy');
const { getLyric, resolveUrl } = require('./lib/sources');
const { ROOM_QUALITY } = require('./config');

const SHARE_PORT = tunnel.SHARE_PORT;

/* 单曲分享的音频：本机账号取流后转发，朋友不用登录也不用 VIP */
async function shareAudio(item) {
  const key = 'share:' + item.token;
  const hit = audioCache.get(key);
  if (hit) return hit;
  const r = await resolveUrl(item.src, item.id, ROOM_QUALITY);
  if (!r || !r.url) throw new Error((r && r.error) || '取流失败');
  audioCache.set(key, { url: r.url, referer: r.referer, backups: r.backups || [] });
  return audioCache.get(key);
}

async function handleRoom(req, res, u, code, sub) {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,OPTIONS',
    'Cache-Control': 'no-store',
  };
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors);
    return res.end();
  }
  if (!room.getListenOn()) {
    res.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(
      '<meta charset="utf-8"><body style="font:15px/1.8 -apple-system,sans-serif;padding:48px;color:#555">' +
        '一起听功能已被房主关闭。<br>让 TA 在星月知音的「设置」里重新打开。</body>'
    );
  }
  const r = room.getRoom(code);
  if (!r) {
    if (sub === 'state') {
      res.writeHead(404, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: '房间不存在或已结束', live: false }));
    }
    res.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(
      '<meta charset="utf-8"><body style="font:15px/1.8 -apple-system,sans-serif;padding:48px;color:#555">' +
        '这个一起听房间已经结束了。<br>让 TA 重新开一个吧。</body>'
    );
  }

  if (!sub) {
    res.writeHead(200, { ...cors, 'Content-Type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noindex' });
    return res.end(sharepage.renderRoomPage(code, r.host));
  }

  const st = room.roomPayload(r);

  if (sub === 'state') {
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(st));
  }

  if (sub === 'cover') {
    if (!st.cover) {
      res.writeHead(404, cors);
      return res.end();
    }
    return proxyImage(req, res, st.cover);
  }

  if (sub === 'lyric') {
    let data = {};
    try {
      if (st.src && st.id) data = await getLyric(st.src, st.id);
    } catch {
      /* 没歌词就算了 */
    }
    res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ lrc: (data && data.lrc) || '' }));
  }

  if (sub === 'audio') {
    if (!st.src || !st.id) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('房主还没在放歌');
    }
    try {
      const a = await audioCache.ensure(st.src, st.id);
      return proxyStream(req, res, a.url, a.referer, a.backups);
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('取流失败：' + e.message);
    }
  }
}

const shareServer = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/favicon.ico') {
      res.writeHead(204);
      return res.end();
    }
    const m = /^\/s\/([a-f0-9]{6,40})(?:\/(audio|cover|lyric))?$/.exec(u.pathname);
    // 一起听房间：/room/<code> 与 /room/<code>/(state|audio|cover|lyric)
    const rm = /^\/room\/([a-f0-9]{4,12})(?:\/(state|audio|cover|lyric))?$/.exec(u.pathname);
    if (rm) return handleRoom(req, res, u, rm[1], rm[2]);
    if (!m) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404');
    }
    const item = share.get(m[1]);
    if (!item) {
      res.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(
        '<meta charset="utf-8"><body style="font:15px/1.8 -apple-system,sans-serif;padding:48px;color:#555">' +
          '这个分享链接不存在或已经过期了。<br>让 TA 重新分享一次吧。</body>'
      );
    }
    const sub = m[2];
    if (!sub) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex',
      });
      return res.end(sharepage.renderPage(item));
    }
    if (sub === 'audio') {
      let a;
      try {
        a = await shareAudio(item);
      } catch (e) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('取流失败：' + e.message);
      }
      share.bumpPlay(item.token);
      return proxyStream(req, res, a.url, a.referer, a.backups);
    }
    if (sub === 'cover') {
      if (!item.cover) {
        res.writeHead(404);
        return res.end();
      }
      return proxyImage(req, res, item.cover);
    }
    if (sub === 'lyric') {
      let data = {};
      try {
        data = await getLyric(item.src, item.id);
      } catch {
        /* 没歌词就空着 */
      }
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'max-age=600',
      });
      return res.end(JSON.stringify({ lrc: (data && data.lrc) || '' }));
    }
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('err: ' + e.message);
  }
});

shareServer.on('error', (e) => console.error('[share] 分享服务起不来:', e.message));
// 绑 0.0.0.0：局域网链接也能用；隧道连的是 127.0.0.1 这一侧
shareServer.listen(SHARE_PORT, '0.0.0.0', () => {
  console.log('  → 分享服务 http://127.0.0.1:' + SHARE_PORT + '  （只开 /s/* 与 /room/*）');
});

module.exports = shareServer;
