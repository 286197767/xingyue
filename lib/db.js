// @ts-check
/* SQLite 存储层。
 *
 * 为什么不再用散装 JSON：
 *   - PC 前端、树莓派、手机可能同时触发写，JSON 全量覆盖会互相吃掉
 *   - 进程被强杀时可能留下半截文件，整个库作废
 *   - 收藏多了以后每次全量读写 + 没有索引，O(n)
 *
 * 为什么用 node:sqlite 而不是 better-sqlite3：
 *   内置、零依赖、跨平台。开源项目里这点很关键 —— Windows 用户没装
 *   MSVC / Python 也能 npm install，不会卡在 node-gyp 编译。
 *   （已实测：Node 22.22 与 Electron 45 内置的 Node 24 都可用）
 *
 * 首次启动会把旧的 data/*.json 导入，导入完成后重命名为 *.imported，
 * 原文件保留但不再读写，随时可以人工核对。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.MB_DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'music.db');
const SCHEMA_VERSION = 1;

let db = null;

function getDb() {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });

  try {
    db = new DatabaseSync(DB_FILE);
  } catch (e) {
    throw new Error(
      `打不开数据库 ${DB_FILE}：${e.message}\n` +
        '本项目需要 Node >= 22.5 或 Electron >= 30（内置 node:sqlite）。'
    );
  }

  // WAL：读写不互相阻塞，进程崩了也能自动恢复到最后一次提交
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA foreign_keys = ON');

  schema(db);
  migrateFromJson(db);
  return db;
}

function schema(d) {
  d.exec(`
    CREATE TABLE IF NOT EXISTS kv (
      k          TEXT PRIMARY KEY,
      v          TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cookies (
      src        TEXT PRIMARY KEY,
      cookie     TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS liked (
      src        TEXT NOT NULL,
      id         TEXT NOT NULL,
      name       TEXT NOT NULL DEFAULT '',
      artists    TEXT NOT NULL DEFAULT '',
      artist_id  TEXT NOT NULL DEFAULT '',
      album      TEXT NOT NULL DEFAULT '',
      cover      TEXT NOT NULL DEFAULT '',
      duration   INTEGER NOT NULL DEFAULT 0,
      vip        INTEGER NOT NULL DEFAULT 0,
      liked_at   INTEGER NOT NULL,
      PRIMARY KEY (src, id)
    );
    CREATE INDEX IF NOT EXISTS idx_liked_at ON liked(liked_at DESC);

    CREATE TABLE IF NOT EXISTS shares (
      token      TEXT PRIMARY KEY,
      src        TEXT NOT NULL,
      id         TEXT NOT NULL,
      name       TEXT NOT NULL DEFAULT '',
      artists    TEXT NOT NULL DEFAULT '',
      album      TEXT NOT NULL DEFAULT '',
      cover      TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      plays      INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_shares_expires ON shares(expires_at);
    CREATE INDEX IF NOT EXISTS idx_shares_song ON shares(src, id);
  `);

  const cur = d.prepare('PRAGMA user_version').get();
  const ver = (cur && (cur.user_version ?? Object.values(cur)[0])) || 0;
  if (ver < SCHEMA_VERSION) {
    // 以后加字段/加表在这里写增量迁移
    d.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }
}

/* ---------------- 通用 KV ---------------- */
const kv = {
  get(k, fallback = null) {
    const row = getDb().prepare('SELECT v FROM kv WHERE k = ?').get(String(k));
    if (!row) return fallback;
    try {
      return JSON.parse(row.v);
    } catch {
      return fallback;
    }
  },
  set(k, value) {
    getDb()
      .prepare('INSERT INTO kv (k, v, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at')
      .run(String(k), JSON.stringify(value), Date.now());
    return value;
  },
  del(k) {
    getDb().prepare('DELETE FROM kv WHERE k = ?').run(String(k));
  },
};

/* ---------------- 登录态 ---------------- */
const cookies = {
  get(src) {
    const row = getDb().prepare('SELECT cookie FROM cookies WHERE src = ?').get(String(src));
    return row ? row.cookie : '';
  },
  set(src, cookie) {
    getDb()
      .prepare('INSERT INTO cookies (src, cookie, updated_at) VALUES (?, ?, ?) ON CONFLICT(src) DO UPDATE SET cookie = excluded.cookie, updated_at = excluded.updated_at')
      .run(String(src), String(cookie), Date.now());
  },
  clear(src) {
    getDb().prepare('DELETE FROM cookies WHERE src = ?').run(String(src));
  },
  all() {
    const out = {};
    for (const r of getDb().prepare('SELECT src, cookie FROM cookies').all()) out[r.src] = r.cookie;
    return out;
  },
};

/* ---------------- 我喜欢 ---------------- */
const liked = {
  list() {
    return getDb()
      .prepare('SELECT * FROM liked ORDER BY liked_at DESC')
      .all()
      .map(rowToTrack);
  },
  has(src, id) {
    const row = getDb().prepare('SELECT 1 AS x FROM liked WHERE src = ? AND id = ?').get(String(src), String(id));
    return !!row;
  },
  /** @returns {boolean} 是否真的新增了（已存在返回 false） */
  add(t) {
    if (!t || !t.src || t.id == null) return false;
    const src = String(t.src);
    const id = String(t.id);
    if (this.has(src, id)) return false;
    // likedAt 允许外部指定：从旧 JSON 迁移时必须保留原始收藏时间，
    // 否则「我喜欢」会按迁移那一刻重新排序，用户好不容易攒的顺序就毁了。
    const likedAt = Number(t.likedAt) > 0 ? Number(t.likedAt) : Date.now();
    getDb()
      .prepare(
        `INSERT INTO liked (src, id, name, artists, artist_id, album, cover, duration, vip, liked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        src,
        id,
        String(t.name || ''),
        String(t.artists || ''),
        String(t.artistId || ''),
        String(t.album || ''),
        String(t.cover || ''),
        Number(t.duration) || 0,
        t.vip ? 1 : 0,
        likedAt
      );
    return true;
  },
  remove(src, id) {
    const r = getDb().prepare('DELETE FROM liked WHERE src = ? AND id = ?').run(String(src), String(id));
    return r.changes > 0;
  },
  count() {
    const row = getDb().prepare('SELECT COUNT(*) AS c FROM liked').get();
    return (row && row.c) || 0;
  },
};

function rowToTrack(r) {
  return {
    src: r.src,
    id: r.id,
    name: r.name,
    artists: r.artists,
    artistId: r.artist_id,
    album: r.album,
    cover: r.cover,
    duration: r.duration,
    vip: !!r.vip,
    likedAt: r.liked_at,
  };
}

/* ---------------- 分享 ---------------- */
const SHARE_TTL = 7 * 24 * 3600 * 1000;

const shares = {
  create(track) {
    const src = String(track.src || '');
    const id = String(track.id || '');
    const d = getDb();
    const now = Date.now();
    // 同一首歌还有效的分享就复用，避免列表全是重复项
    const hit = d
      .prepare('SELECT * FROM shares WHERE src = ? AND id = ? AND expires_at > ? ORDER BY created_at DESC LIMIT 1')
      .get(src, id, now);
    if (hit) {
      d.prepare('UPDATE shares SET name = ?, artists = ?, album = ?, cover = ? WHERE token = ?').run(
        String(track.name || hit.name || ''),
        String(track.artists || hit.artists || ''),
        String(track.album || hit.album || ''),
        String(track.cover || hit.cover || ''),
        hit.token
      );
      return rowToShare(d.prepare('SELECT * FROM shares WHERE token = ?').get(hit.token));
    }
    const item = {
      token: crypto.randomBytes(9).toString('hex'),
      src,
      id,
      name: String(track.name || ''),
      artists: String(track.artists || ''),
      album: String(track.album || ''),
      cover: String(track.cover || ''),
      createdAt: now,
      expiresAt: now + SHARE_TTL,
      plays: 0,
    };
    d.prepare(
      `INSERT INTO shares (token, src, id, name, artists, album, cover, created_at, expires_at, plays)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
    ).run(
      item.token,
      item.src,
      item.id,
      item.name,
      item.artists,
      item.album,
      item.cover,
      item.createdAt,
      item.expiresAt
    );
    return item;
  },

  get(token) {
    if (!/^[a-f0-9]{6,40}$/.test(String(token || ''))) return null;
    const row = getDb().prepare('SELECT * FROM shares WHERE token = ?').get(String(token));
    if (!row) return null;
    if (row.expires_at && row.expires_at < Date.now()) return null;
    return rowToShare(row);
  },

  list() {
    return getDb()
      .prepare('SELECT * FROM shares WHERE expires_at > ? ORDER BY created_at DESC')
      .all(Date.now())
      .map(rowToShare);
  },

  remove(token) {
    const r = getDb().prepare('DELETE FROM shares WHERE token = ?').run(String(token));
    return r.changes > 0;
  },

  bumpPlay(token) {
    getDb().prepare('UPDATE shares SET plays = plays + 1 WHERE token = ?').run(String(token));
  },

  /** 清掉过期项，启动时和定时跑一次 */
  prune() {
    return getDb().prepare('DELETE FROM shares WHERE expires_at <= ?').run(Date.now()).changes;
  },
};

function rowToShare(r) {
  return {
    token: r.token,
    src: r.src,
    id: r.id,
    name: r.name,
    artists: r.artists,
    album: r.album,
    cover: r.cover,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    plays: r.plays,
  };
}

/* ---------------- 从旧 JSON 迁移（一次性、幂等） ---------------- */
function migrateFromJson(d) {
  const done = d.prepare('SELECT v FROM kv WHERE k = ?').get('json_migrated');
  if (done) return;

  const readJson = (name, fallback) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
    } catch {
      return fallback;
    }
  };
  const rename = (name) => {
    try {
      fs.renameSync(path.join(DATA_DIR, name), path.join(DATA_DIR, name + '.imported'));
    } catch {}
  };

  let nCookie = 0;
  let nLiked = 0;
  let nShare = 0;

  const ck = readJson('cookies.json', null);
  if (ck && typeof ck === 'object' && !Array.isArray(ck)) {
    for (const [src, cookie] of Object.entries(ck)) {
      if (typeof cookie === 'string' && cookie) {
        cookies.set(src, cookie);
        nCookie += 1;
      }
    }
    rename('cookies.json');
  }

  const lk = readJson('liked.json', null);
  if (Array.isArray(lk)) {
    for (const t of lk) if (liked.add(t)) nLiked += 1;
    rename('liked.json');
  }

  const sh = readJson('shares.json', null);
  if (Array.isArray(sh)) {
    for (const s of sh) {
      if (!s || !s.token || !s.src || s.id == null) continue;
      try {
        getDb()
          .prepare(
            `INSERT OR IGNORE INTO shares (token, src, id, name, artists, album, cover, created_at, expires_at, plays)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            String(s.token),
            String(s.src),
            String(s.id),
            String(s.name || ''),
            String(s.artists || ''),
            String(s.album || ''),
            String(s.cover || ''),
            Number(s.createdAt) || Date.now(),
            Number(s.expiresAt) || Date.now() + SHARE_TTL,
            Number(s.plays) || 0
          );
        nShare += 1;
      } catch {}
    }
    rename('shares.json');
  }

  const listen = readJson('listen.json', null);
  if (listen && typeof listen === 'object') {
    kv.set('listen', { on: listen.on !== false });
    rename('listen.json');
  }

  const vipState = readJson('vip-state.json', null);
  if (vipState && typeof vipState === 'object') {
    kv.set('vip_state', vipState);
    rename('vip-state.json');
  }

  kv.set('json_migrated', {
    at: Date.now(),
    cookies: nCookie,
    liked: nLiked,
    shares: nShare,
  });

  if (nCookie || nLiked || nShare) {
    console.log(
      `[db] 已从旧 JSON 迁移：登录态 ${nCookie}、收藏 ${nLiked}、分享 ${nShare}（原文件重命名为 *.imported）`
    );
  }
}

function close() {
  if (db) {
    try {
      db.close();
    } catch {}
    db = null;
  }
}

module.exports = {
  DATA_DIR,
  DB_FILE,
  SCHEMA_VERSION,
  getDb,
  kv,
  cookies,
  liked,
  shares,
  close,
};
