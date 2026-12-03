// @ts-check
/* 分享 / 一起听的音频地址预取缓存。
 *
 * 房主一切歌就在后台按 192k 解析一次，朋友端来拉 /room/<code>/audio 时直接命中，
 * 省掉一次取流往返（切歌卡顿主要就来自这里）。
 */
const { resolveUrl } = require('./sources');
const { ROOM_QUALITY } = require('../config');

const TTL = 5 * 60 * 1000;
const cache = new Map();

function get(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL) {
    cache.delete(key);
    return null;
  }
  return hit;
}

function set(key, val) {
  cache.set(key, { ...val, at: Date.now() });
}

async function prefetch(src, id) {
  if (!src || !id) return;
  const key = 'room:' + src + ':' + id;
  if (get(key)) return;
  try {
    const r = await resolveUrl(src, id, ROOM_QUALITY);
    if (r && r.url) {
      set(key, { url: r.url, referer: r.referer, backups: r.backups || [] });
    }
  } catch {
    /* 预取失败无所谓，朋友端来拉的时候还会再取一次 */
  }
}

/* 兜底取流：预取没命中就现取 */
async function ensure(src, id) {
  const key = 'room:' + src + ':' + id;
  const hit = get(key);
  if (hit) return hit;
  const r = await resolveUrl(src, id, ROOM_QUALITY);
  if (!r || !r.url) throw new Error((r && r.error) || '取流失败');
  const val = { url: r.url, referer: r.referer, backups: r.backups || [] };
  set(key, val);
  return get(key);
}

module.exports = { get, set, prefetch, ensure };
