// @ts-check
/* 播放状态机 —— 全应用唯一的「现在在放什么」。
 *
 * 为什么要它：
 *   以前是「浏览器每秒 POST 一份全量快照，Node 原样存下来」。两边各存一份，
 *   各自长出记忆位（封面的 lastCover、歌词的 LY.key），任何一边判断错了就
 *   再也不会自我纠正 —— 11/10 封面不刷新、11/24 歌词挂错歌，根子都在这里。
 *
 * 现在的规则：
 *   - 前端只发「事件」（play / pause / seek / load / ended），不发全量快照
 *   - position 由服务端用 base + elapsed 推算，不依赖前端每秒推
 *   - 对外 snapshot() 保持旧字段名（title/artists/album/cover/duration/position/
 *     volume/muted/updatedAt），树莓派 screen_server、pc_bridge、SMTC 都不用改
 */
const { EventEmitter } = require('events');

const bus = new EventEmitter();
bus.setMaxListeners(20);

const emptyTrack = () => ({
  src: '',
  id: '',
  name: '',
  artists: '',
  album: '',
  cover: '',
  duration: 0,
});

let st = {
  track: emptyTrack(),
  playing: false,
  base: 0, // 秒。本段播放的起始位置
  startedAt: 0, // ms。本段播放开始的时间戳；0 表示未在计时
  volume: 80,
  muted: false,
  updatedAt: 0,
  seq: 0,
};

function clampPos(v, dur) {
  const n = Number(v);
  if (!isFinite(n) || n < 0) return 0;
  return dur > 0 ? Math.min(n, dur) : n;
}

function position(now = Date.now()) {
  const dur = st.track.duration || 0;
  if (!st.playing || !st.startedAt) return clampPos(st.base, dur);
  return clampPos(st.base + (now - st.startedAt) / 1000, dur);
}

function snapshot(now = Date.now()) {
  return {
    playing: st.playing,
    title: st.track.name,
    artists: st.track.artists,
    album: st.track.album,
    src: st.track.src,
    id: st.track.id,
    cover: st.track.cover,
    duration: st.track.duration,
    position: position(now),
    volume: st.volume,
    muted: st.muted,
    updatedAt: st.updatedAt,
    seq: st.seq,
  };
}

function bump(reason, silent = false) {
  st.updatedAt = Date.now();
  st.seq += 1;
  if (silent) return;
  try {
    bus.emit('change', reason, snapshot());
  } catch {
    /* 订阅者出错不能影响播放状态 */
  }
}

/* 换歌但不发事件。给 play 用：先换成新歌，再一次性 bump('play')，
 * 避免「load + play」两个事件让订阅者（预取）跑两遍。 */
function adopt(track = {}) {
  const src = String(track.src || '');
  const id = String(track.id || '');
  const dur = Number(track.duration) || 0;
  if (src !== st.track.src || id !== st.track.id) {
    st.track = {
      src,
      id,
      name: String(track.name || ''),
      artists: String(track.artists || ''),
      album: String(track.album || ''),
      cover: String(track.cover || ''),
      duration: dur,
    };
    st.base = 0;
  } else if (dur) {
    st.track.duration = dur;
  }
}

function load(track = {}) {
  st.track = {
    src: String(track.src || ''),
    id: String(track.id || ''),
    name: String(track.name || ''),
    artists: String(track.artists || ''),
    album: String(track.album || ''),
    cover: String(track.cover || ''),
    duration: Number(track.duration) || 0,
  };
  st.base = 0;
  st.startedAt = st.playing ? Date.now() : 0;
  bump('load');
  return snapshot();
}

function play(pos) {
  if (pos !== undefined && pos !== null && !isNaN(Number(pos))) {
    st.base = clampPos(pos, st.track.duration);
  }
  st.playing = true;
  st.startedAt = Date.now();
  bump('play');
  return snapshot();
}

function pause(pos) {
  if (pos !== undefined && pos !== null && !isNaN(Number(pos))) {
    st.base = clampPos(pos, st.track.duration);
  } else {
    st.base = position();
  }
  st.playing = false;
  st.startedAt = 0;
  bump('pause');
  return snapshot();
}

function seek(pos) {
  st.base = clampPos(pos, st.track.duration);
  if (st.playing) st.startedAt = Date.now();
  bump('seek');
  return snapshot();
}

function ended() {
  st.base = st.track.duration || st.base;
  st.playing = false;
  st.startedAt = 0;
  bump('ended');
  return snapshot();
}

function setVolume(v) {
  const raw = Number(v);
  if (!isFinite(raw)) return snapshot();
  const n = Math.max(0, Math.min(100, Math.round(raw)));
  if (n === st.volume) return snapshot();
  st.volume = n;
  bump('volume');
  return snapshot();
}

function setMuted(v) {
  const b = !!v;
  if (b === st.muted) return snapshot();
  st.muted = b;
  bump('mute');
  return snapshot();
}

/* 心跳：只刷新 updatedAt，不改任何播放字段。
 * 一起听的「房主还在线吗」靠它判断 —— 20 秒没有心跳就当作房主关了页面。 */
function heartbeat() {
  st.updatedAt = Date.now();
  return snapshot();
}

/* 兼容层：旧前端 / 树莓派 / 外部脚本仍在 POST /api/nowplaying 全量快照。
 * 只在字段真的变了的时候才改状态，避免每秒上报把服务端推算的位置覆盖掉。 */
function applyLegacy(body = {}) {
  const dur = Number(body.duration) || 0;
  const nextKey = String(body.src || '') + ':' + String(body.id || '');
  const curKey = st.track.src + ':' + st.track.id;
  const nextName = String(body.title || '');
  let changed = false;

  if (nextKey !== curKey || (nextName && nextName !== st.track.name)) {
    st.track = {
      src: String(body.src || ''),
      id: String(body.id || ''),
      name: nextName,
      artists: String(body.artists || ''),
      album: String(body.album || ''),
      cover: String(body.cover || ''),
      duration: dur,
    };
    st.base = clampPos(Number(body.position) || 0, dur);
    st.playing = !!body.playing;
    st.startedAt = st.playing ? Date.now() : 0;
    changed = true;
  } else {
    if (dur && Math.abs(dur - st.track.duration) > 0.5) {
      st.track.duration = dur;
      changed = true;
    }
    const wantPlaying = !!body.playing;
    const pos = Number(body.position) || 0;
    if (wantPlaying !== st.playing) {
      if (wantPlaying) {
        st.base = clampPos(pos, st.track.duration);
        st.startedAt = Date.now();
        st.playing = true;
      } else {
        st.base = clampPos(pos || position(), st.track.duration);
        st.startedAt = 0;
        st.playing = false;
      }
      changed = true;
    } else if (wantPlaying && Math.abs(pos - position()) > 2) {
      // 前端位置和服务端推算差太多（拖了进度条 / 网络卡顿）才纠正
      st.base = clampPos(pos, st.track.duration);
      st.startedAt = Date.now();
    }
  }

  if (body.volume !== undefined) {
    const n = Math.max(0, Math.min(100, Math.round(Number(body.volume) || 0)));
    if (n !== st.volume) {
      st.volume = n;
      changed = true;
    }
  }
  if (body.muted !== undefined && !!body.muted !== st.muted) {
    st.muted = !!body.muted;
    changed = true;
  }

  if (changed) bump('legacy');
  return snapshot();
}

/* 新接口：语义化事件 */
function applyEvent(body = {}) {
  const type = String(body.type || '').toLowerCase();
  const hasPos = body.pos !== undefined && body.pos !== null && body.pos !== '';
  const pos = hasPos ? Number(body.pos) : undefined;

  switch (type) {
    case 'load':
    case 'track':
      if (body.track) load(body.track);
      if (hasPos) seek(pos);
      return snapshot();
    case 'play':
      // 前端 play 事件可以直接带上当前曲目，省掉单独一次 load 往返
      if (body.track) adopt(body.track);
      return play(pos);
    case 'pause':
      return pause(pos);
    case 'seek':
      return seek(hasPos ? pos : st.base);
    case 'meta':
    case 'duration':
      // 只补总时长，不动播放位置。
      // 前端 play 事件可能早于 loadedmetadata，那时拿到的是 NaN → 0。
      if (body.duration !== undefined && Number(body.duration) > 0) {
        const d = Number(body.duration);
        if (Math.abs(d - st.track.duration) > 0.5) {
          st.track.duration = d;
          bump('meta');
        }
      }
      return snapshot();
    case 'ended':
      return ended();
    case 'volume':
      return setVolume(body.value !== undefined ? body.value : body.volume);
    case 'mute':
      return setMuted(body.value !== undefined ? body.value : body.muted);
    case 'heartbeat':
    case 'ping':
      return heartbeat();
    case 'sync':
      return applyLegacy(body);
    default:
      // 未知 type 且带了 duration/title，就当旧格式整包同步
      if (body.duration !== undefined || body.title !== undefined) return applyLegacy(body);
      return snapshot();
  }
}

/* 仅给测试用 */
function _reset() {
  st = {
    track: emptyTrack(),
    playing: false,
    base: 0,
    startedAt: 0,
    volume: 80,
    muted: false,
    updatedAt: 0,
    seq: 0,
  };
}

module.exports = {
  load,
  play,
  pause,
  seek,
  ended,
  setVolume,
  setMuted,
  heartbeat,
  applyLegacy,
  applyEvent,
  snapshot,
  position,
  onChange: (fn) => bus.on('change', fn),
  _reset,
};
