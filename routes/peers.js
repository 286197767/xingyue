// @ts-check
/* 局域网多设备：身份、发现、流转、跟随。 */
const peers = require('../lib/peers');
const sync = require('../lib/sync');
const player = require('../lib/player');
const sse = require('../lib/sse');

module.exports = {
  /* 本机身份卡。扫描时对端就是读这个接口来认出「同类」。 */
  'GET /api/device': async () => peers.identity(),

  'POST /api/device': async (q, body) => ({
    ok: true,
    name: peers.setDeviceName(body && body.name),
  }),

  /* 已知设备 + 实时在线状态 + 各自在放什么 */
  'GET /api/peers': async () => ({ peers: await peers.listPeers() }),

  /* 扫一遍当前网段 */
  'POST /api/peers/scan': async () => {
    const found = await peers.scan();
    return { ok: true, found: found.length, peers: await peers.listPeers() };
  },

  /* 手动添加（跨网段、或扫描扫不到时用） */
  'POST /api/peers': async (q, body) => {
    const host = String((body && body.host) || '').trim();
    const port = Number((body && body.port) || peers.DEFAULT_PORT) || peers.DEFAULT_PORT;
    if (!host) return { ok: false, error: '缺少 host' };
    const info = await peers.probe(host, port, 1500);
    if (!info) return { ok: false, error: '那台机器上没有星月知音（或端口不对）' };
    peers.addPeer({ ...info, host, port });
    return { ok: true, peer: { ...info, host, port } };
  },

  'POST /api/peers/remove': async (q, body) => ({
    ok: true,
    peers: peers.removePeer(String((body && body.id) || '')),
  }),

  /* ------- 流转 ------- */

  /* 把当前歌交给另一台设备 */
  'POST /api/handoff': async (q, body) => sync.handoff(String((body && body.to) || '')),

  /* 接住别人递过来的歌：服务端先落地状态，再让页面真的播 */
  'POST /api/handoff/receive': async (q, body) => {
    const t = body && body.track;
    if (!t || !t.src || !t.id) return { ok: false, error: '缺少曲目信息' };
    const pos = Math.max(0, Number(body.position) || 0);

    // Track.duration 是毫秒，player 内部是秒 —— 这里必须转，不然进度条会疯掉
    player.load({
      src: t.src,
      id: t.id,
      name: t.name,
      artists: t.artists,
      album: t.album,
      cover: t.cover,
      duration: (Number(t.duration) || 0) / 1000,
    });
    player.seek(pos);

    // 页面收到后自己去 /api/play 取流并从 pos 开始播
    sse.runControl('play-track', {
      track: {
        src: t.src,
        id: t.id,
        name: t.name,
        artists: t.artists,
        album: t.album,
        cover: t.cover,
        duration: Number(t.duration) || 0, // 毫秒，前端 Track 的约定
      },
      pos,
    });

    return { ok: true, from: (body.from && body.from.name) || '' };
  },

  /* ------- 跟随（同步进度）------- */

  'GET /api/follow': async () => sync.status(),

  'POST /api/follow': async (q, body) => {
    const on = !!(body && body.on);
    if (!on) return sync.stopFollow();
    const peerId = String((body && body.peerId) || '');
    if (!peerId) return { ...sync.status(), error: '缺少 peerId' };
    return sync.startFollow(peerId);
  },
};
