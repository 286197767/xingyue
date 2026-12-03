// @ts-check
/* 一起听房间 + 全局开关。
 *
 * 房间只存房间号，真正的内容永远是「房主现在在放什么」（读 player 快照）。
 * 所以房主一切歌，朋友端自动跟着变，不需要推送。
 */
const crypto = require('crypto');
const player = require('./player');
const db = require('./db');

/* 房主 20 秒没有心跳就当作关了页面（见 player.heartbeat） */
const LIVE_WINDOW = 40;

const rooms = new Map(); // code -> { code, host, createdAt }

function hostName() {
  try {
    return require('os').userInfo().username || '房主';
  } catch {
    return '房主';
  }
}

function pruneRooms() {
  const now = Date.now();
  for (const [k, v] of rooms) if (now - v.createdAt > 24 * 3600 * 1000) rooms.delete(k);
}

/* ---- 一起听总开关（设置里控制，状态存 SQLite 的 kv 表）---- */
function readListenOn() {
  const v = db.kv.get('listen', null);
  return v ? v.on !== false : true; // 默认开
}
let listenOn = readListenOn();

function getListenOn() {
  return listenOn;
}
function setListenOn(v) {
  listenOn = v === undefined ? !listenOn : !!v;
  saveListenOn();
  if (!listenOn) {
    // 关掉就把所有房间作废，朋友端立刻打不开。
    // 隧道不动：单曲分享（/s/…）和一起听共用它，别误伤分享链接。
    rooms.clear();
  }
  return listenOn;
}
function saveListenOn() {
  try {
    db.kv.set('listen', { on: listenOn });
  } catch {}
}

/* 当前房间内容：位置直接用 player 算好的实时值，不再靠「上次上报 + 经过时间」 */
function roomPayload(room) {
  const np = player.snapshot();
  const age = np.updatedAt ? (Date.now() - np.updatedAt) / 1000 : 1e9;
  const live = age < LIVE_WINDOW;
  const dur = Number(np.duration) || 0;
  const pos = Number(np.position) || 0;
  return {
    code: room.code,
    host: room.host,
    title: np.title || '',
    artists: np.artists || '',
    album: np.album || '',
    src: np.src || '',
    id: np.id || '',
    cover: np.cover || '',
    pos,
    dur,
    playing: !!(np.playing && live),
    ts: Date.now(),
    live,
  };
}

/* 建房间：默认复用当前房间，点一次拿到的链接是稳定的。
 * fresh=true 时把本机之前的房间全部作废（界面上的「换个新链接」）。 */
function createRoom(fresh = false) {
  pruneRooms();
  if (fresh) {
    for (const [k, r] of [...rooms]) if (r.host === hostName()) rooms.delete(k);
  }
  let room = null;
  if (!fresh) {
    for (const r of rooms.values()) {
      if (r.host === hostName() && Date.now() - r.createdAt < 24 * 3600 * 1000) {
        if (!room || r.createdAt > room.createdAt) room = r;
      }
    }
  }
  let reused = true;
  if (!room) {
    const code = crypto.randomBytes(3).toString('hex'); // 6 位，好念也好输
    room = { code, host: hostName(), createdAt: Date.now() };
    rooms.set(code, room);
    reused = false;
  }
  return { room, reused: reused && !fresh };
}

function currentRoom() {
  let newest = null;
  for (const r of rooms.values()) {
    if (r.host === hostName() && (!newest || r.createdAt > newest.createdAt)) newest = r;
  }
  return newest;
}

function getRoom(code) {
  return rooms.get(code) || null;
}

module.exports = {
  LIVE_WINDOW,
  hostName,
  pruneRooms,
  getListenOn,
  setListenOn,
  roomPayload,
  createRoom,
  currentRoom,
  getRoom,
  rooms,
};
