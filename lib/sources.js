// @ts-check
/* 音源解析层：播放地址 / 歌词 / 歌单缓存 / 跨平台兜底。
 *
 * 三个平台的适配器（netease / qq / bilibili）各自返回同一种结构，
 * 调用方不需要知道歌来自哪儿。
 */
const netease = require('./netease');
const qq = require('./qq');
const bilibili = require('./bilibili');
const { CACHE_TTL, PL_TTL, PL_LIST_TTL, LYRIC_TTL } = require('../config');
const { norm } = require('./util');
const { cleanLrcText } = require('./lrc');

/* ---- 播放地址缓存 ---- */
const urlCache = new Map();

/* ---- 歌单缓存 ---- */
const playlistCache = new Map();
let plListCache = { ts: 0, data: null };

/* ---- 歌词缓存 ---- */
const lyricCache = new Map();

async function getLyric(src, id) {
  const key = (src || 'netease') + ':' + (id || '');
  const hit = lyricCache.get(key);
  if (hit && Date.now() - hit.at < LYRIC_TTL) return hit.data;
  let lastErr;
  for (let i = 0; i < 3; i++) {
    try {
      const r =
        src === 'netease'
          ? await netease.lyric(id)
          : src === 'bilibili'
            ? await bilibili.lyric(id)
            : await qq.lyric(id);
      if (r && r.lrc) {
        // 在这里清洗一次：PC 前端和树莓派 screen_server 都直接吃这个 LRC，
        // 后端洗干净两端都不用各自再处理（树莓派那边是直接 parse，不会过滤）。
        const cleaned = { ...r, lrc: cleanLrcText(r.lrc) };
        lyricCache.set(key, { data: cleaned, at: Date.now() });
        // 简单防膨胀：超 400 首就清最旧的
        if (lyricCache.size > 400) {
          const oldest = lyricCache.keys().next().value;
          lyricCache.delete(oldest);
        }
        return cleaned;
      }
    } catch (e) {
      lastErr = e;
      await new Promise((s) => setTimeout(s, 500 * (i + 1)));
    }
  }
  throw lastErr || new Error('歌词获取失败');
}

function clearPlaylistCache() {
  playlistCache.clear();
  plListCache = { ts: 0, data: null };
}

function cacheGet(k) {
  const v = urlCache.get(k);
  if (!v) return null;
  if (Date.now() - v.ts > CACHE_TTL) {
    urlCache.delete(k);
    return null;
  }
  return v;
}

async function resolveUrl(src, id, quality) {
  const key = `${src}:${id}:${quality}`;
  const hit = cacheGet(key);
  if (hit) return hit.data;
  let data;
  if (src === 'bilibili') data = await bilibili.getUrl(id, quality);
  else if (src === 'qq') data = await qq.getUrl(id, quality);
  else data = await netease.getUrl(id, quality);
  // B站地址里带 deadline，也会过期，同样只缓存 4 分钟
  if (data && data.url) urlCache.set(key, { ts: Date.now(), data });
  return data;
}

/* ---- 跨平台兜底：主平台没版权 / 没 VIP 权限时，去另一边找同名歌 ---- */
async function crossSearch(src, name, artists, limit = 8) {
  const prov = src === 'netease' ? qq : netease;
  const kw = [name, (artists || '').split('/')[0].trim()].filter(Boolean).join(' ');
  const list = await prov.search(kw, limit);
  const targetName = norm(name);
  const firstArtist = norm((artists || '').split('/')[0]);
  const scored = list
    .map((s) => {
      let score = 0;
      if (norm(s.name) === targetName) score += 10;
      else if (norm(s.name).includes(targetName) || targetName.includes(norm(s.name))) score += 4;
      if (firstArtist && norm(s.artists).includes(firstArtist)) score += 6;
      return { s, score };
    })
    .filter((x) => x.score >= 10)
    .sort((a, b) => b.score - a.score);
  return scored.length ? scored[0].s : null;
}

/* ---- 歌单缓存的读写（封装，避免路由层直接碰内部变量） ---- */
function cachedPlaylists() {
  if (plListCache.data && Date.now() - plListCache.ts < PL_LIST_TTL) return plListCache.data;
  return null;
}
function savePlaylists(data) {
  if (Array.isArray(data) && data.length) plListCache = { ts: Date.now(), data };
}
function cachedPlaylist(key) {
  const hit = playlistCache.get(key);
  if (hit && Date.now() - hit.ts < PL_TTL) return hit.data;
  return null;
}
function savePlaylist(key, data) {
  if (Array.isArray(data) && data.length) playlistCache.set(key, { ts: Date.now(), data });
}

module.exports = {
  netease,
  qq,
  bilibili,
  getLyric,
  clearPlaylistCache,
  resolveUrl,
  crossSearch,
  cachedPlaylists,
  savePlaylists,
  cachedPlaylist,
  savePlaylist,
  LYRIC_TTL,
};
