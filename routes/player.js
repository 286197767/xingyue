// @ts-check
/* 播放状态路由。
 *
 * GET  /api/nowplaying      读（树莓派 / pc_bridge / SMTC / 朋友端都走这里）
 * POST /api/nowplaying      旧格式整包上报（兼容层，字段没变就不动状态）
 * POST /api/player/event    新接口：只发事件（play / pause / seek / load / ended）
 * GET  /api/player          同 nowplaying，但带 seq，前端可据此判断要不要刷新
 */
const player = require('../lib/player');
const sse = require('../lib/sse');
const audioCache = require('../lib/audio-cache');
const { PORT, HOST } = require('../config');
const { lanAddresses } = require('../lib/util');

/* 切歌就后台预取朋友端要用的 192k 音源，等 /room/<code>/audio 来拉时直接命中。
 * 挂在状态机的 change 上，新接口和旧兼容层都能触发，只在这里写一次。 */
let lastPrefetchKey = '';
player.onChange((reason, snap) => {
  const key = String(snap.src || '') + ':' + String(snap.id || '');
  if (key !== ':' && key !== lastPrefetchKey) {
    lastPrefetchKey = key;
    audioCache.prefetch(snap.src, snap.id);
  }
});

module.exports = {
  'GET /api/nowplaying': async () => player.snapshot(),

  // 兼容层：老前端 / 外部脚本还在整包 POST
  'POST /api/nowplaying': async (q, body) => {
    player.applyLegacy(body || {});
    return { ok: true };
  },

  'POST /api/player/event': async (q, body) => {
    const snap = player.applyEvent(body || {});
    return { ok: true, ...snap };
  },

  'GET /api/player': async () => player.snapshot(),

  // 只同步音量：没在放歌时也要能读写，所以不动 title/position 这些字段
  'POST /api/volume': async (q, body) => {
    const raw = body && body.value !== undefined ? body.value : q.value;
    if (raw !== undefined && raw !== '') player.setVolume(raw);
    const m = body && body.muted !== undefined ? body.muted : q.muted;
    if (m !== undefined && m !== '') {
      player.setMuted(m === true || m === 'true' || m === 1 || m === '1');
    }
    const s = player.snapshot();
    return { ok: true, volume: s.volume, muted: s.muted };
  },
  'GET /api/volume': async () => {
    const s = player.snapshot();
    return { volume: s.volume, muted: s.muted };
  },

  // 远程控制（树莓派 curl 一下就能切歌）
  'POST /api/control': async (q, body) => {
    const action = String((body && body.action) || q.action || '').toLowerCase();
    return sse.runControl(action, (body && body.value) !== undefined ? body.value : q.value);
  },
  'GET /api/control': async (q) => sse.runControl(String(q.action || '').toLowerCase(), q.value),

  // 局域网地址（界面上显示，方便手机/树莓派访问）
  'GET /api/info': async () => ({
    port: PORT,
    host: HOST,
    lan: HOST === '0.0.0.0',
    addresses: lanAddresses(),
    nowPlaying: player.snapshot(),
  }),
};
