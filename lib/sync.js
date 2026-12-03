// @ts-check
/* 多设备同步：跟随（同步进度）与流转（handoff）。
 *
 * 为什么用「拉」而不是「推」：
 *   推模式要在每台机器上维护一条长连接，断线重连很麻烦；
 *   拉模式每 5 秒问一次，对网络抖动天然容错，代价只是最多 5 秒的滞后。
 *   进度对齐本身也不需要实时——差 2 秒以内人耳听不出来。
 *
 * 时钟偏移的处理：
 *   不比较两台的系统时间。/api/nowplaying 里的 position 是**对方服务端
 *   实时算出来的**（base + elapsed），拉过来就是「此刻它播到哪」，
 *   网络延迟不到 100ms，直接比就行。
 */
const player = require('./player');
const sse = require('./sse');
const peers = require('./peers');

const TICK = 5000;
const MAX_DRIFT = 2.5; // 秒。超过才 seek，否则会一直来回抖

let follow = { peerId: '', timer: null };

function status() {
  return { following: !!follow.peerId, peerId: follow.peerId || '' };
}

/** 读某台设备的当前状态 */
async function fetchPeerState(peerId, timeout = 1500) {
  const p = peers.known().find((x) => x.id === peerId);
  if (!p) return null;
  try {
    const r = await fetch(`http://${p.host}:${p.port}/api/nowplaying`, {
      signal: AbortSignal.timeout(timeout),
    });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

async function tick() {
  if (!follow.peerId) return;
  const r = await fetchPeerState(follow.peerId);
  if (!r || !r.src || !r.id) return;

  const local = player.snapshot();
  const sameSong = r.src === local.src && String(r.id) === String(local.id);

  // 不同歌：直接让页面切过去（playTrack 会自己取流）
  if (!sameSong) {
    sse.runControl('play-track', {
      track: {
        src: r.src,
        id: r.id,
        name: r.title,
        artists: r.artists,
        album: r.album,
        cover: r.cover,
        duration: Math.round((Number(r.duration) || 0) * 1000), // 回来是秒，Track 要毫秒
      },
      pos: Number(r.position) || 0,
    });
    return;
  }

  // 同一首：先对齐播放态，再对齐进度
  if (!!r.playing !== local.playing) {
    sse.runControl(r.playing ? 'play' : 'pause');
  }
  if (r.playing && Math.abs((Number(r.position) || 0) - local.position) > MAX_DRIFT) {
    sse.runControl('seek', Number(r.position));
  }
}

/**
 * 开始跟随某台设备。
 * @param {string} peerId
 */
function startFollow(peerId) {
  stopFollow();
  if (!peerId) return status();
  follow.peerId = peerId;
  follow.timer = setInterval(() => {
    tick().catch(() => {});
  }, TICK);
  // 立刻对齐一次，别等 5 秒
  tick().catch(() => {});
  return status();
}

function stopFollow() {
  if (follow.timer) clearInterval(follow.timer);
  follow = { peerId: '', timer: null };
  return status();
}

/**
 * 流转：把当前歌和进度交给另一台设备，然后本地暂停。
 * @param {string} targetId
 */
async function handoff(targetId) {
  const p = peers.known().find((x) => x.id === targetId);
  if (!p) return { ok: false, error: '不认识这台设备' };

  const snap = player.snapshot();
  if (!snap.src || !snap.id) return { ok: false, error: '本地没有正在播放的歌' };

  const body = {
    track: {
      src: snap.src,
      id: snap.id,
      name: snap.title,
      artists: snap.artists,
      album: snap.album,
      cover: snap.cover,
      duration: Math.round((Number(snap.duration) || 0) * 1000), // 秒 → 毫秒
    },
    position: Math.round((Number(snap.position) || 0) * 10) / 10,
    playing: !!snap.playing,
    from: { id: peers.deviceId(), name: peers.deviceName() },
  };

  try {
    const r = await fetch(`http://${p.host}:${p.port}/api/handoff/receive`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(6000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) return { ok: false, error: j.error || `对方返回 ${r.status}` };

    // 对方接住了，本地真的停（不是静音）
    sse.runControl('pause');
    player.pause();
    return { ok: true, to: p.name || p.host };
  } catch (e) {
    return { ok: false, error: '连不上对方：' + ((e && e.message) || e) };
  }
}

module.exports = { status, startFollow, stopFollow, handoff, fetchPeerState };
