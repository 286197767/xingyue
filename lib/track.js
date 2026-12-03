// @ts-check
/* 统一的曲目结构（Track）。
 *
 * 所有对外返回"歌"的地方——搜索、歌单、收藏、分享、一起听——都必须经过
 * normalize()，这样字段名和单位只有一处定义。
 *
 * ⚠️ 单位约定（历史上出过事，别改）：
 *   Track.duration          → 毫秒  （列表展示、入库、分享卡）
 *   PlaybackState.duration  → 秒    （/api/nowplaying，C# SMTC 发布器按秒消费）
 *
 * 两者同名不同单位，是因为播放态的字段名已经被 C#、树莓派、朋友端共用，
 * 改名要同步改三个仓库外的东西。所以这里用 toPlayback() 做显式转换，
 * 禁止在别处手写「秒 / 毫秒」的换算。
 */

const SRCS = new Set(['netease', 'qq', 'bilibili']);

/**
 * @typedef {Object} Track
 * @property {'netease'|'qq'|'bilibili'} src  音源
 * @property {string} id        平台内 ID（网易云 songId / QQ songmid / B站 bvid）
 * @property {string} name      歌名
 * @property {string} artists   歌手，多人用 " / " 连接
 * @property {string} album     专辑名
 * @property {string} cover     可直接访问的图片 URL（B站已转成 /api/img 代理）
 * @property {number} duration  时长，**毫秒**
 * @property {boolean} vip      播放是否需要会员
 * @property {string} artistId  歌手 ID（点歌手名用）
 * @property {string} level     当前音质档位
 * @property {string} maxLevel  平台支持的最高档位
 * @property {number} plays     播放量（B站用）
 * @property {number} [fee]     网易云的付费标记
 */

const msToSec = (ms) => Math.round((Number(ms) || 0) / 100) / 10;
const secToMs = (s) => Math.round((Number(s) || 0) * 1000);

/**
 * 把任意平台的原始条目归一成 Track。
 * @param {'netease'|'qq'|'bilibili'} src
 * @param {Record<string, any>} [raw]
 * @returns {Track}
 */
function normalize(src, raw = {}) {
  if (!SRCS.has(src)) throw new TypeError(`未知音源: ${src}`);
  const dur = Number(raw.duration);
  return {
    src,
    id: raw.id == null ? '' : String(raw.id),
    name: String(raw.name || '').trim(),
    artists: String(raw.artists || '').trim(),
    album: String(raw.album || '').trim(),
    cover: String(raw.cover || ''),
    duration: Number.isFinite(dur) && dur > 0 ? Math.round(dur) : 0,
    vip: !!raw.vip,
    artistId: raw.artistId == null ? '' : String(raw.artistId),
    level: raw.level || '',
    maxLevel: raw.maxLevel || '',
    plays: Number(raw.plays) || 0,
    ...(raw.fee !== undefined ? { fee: raw.fee } : {}),
  };
}

/** 能不能拿来播放 / 展示
 * @param {any} t
 * @returns {boolean}
 */
function isTrack(t) {
  return (
    !!t &&
    SRCS.has(t.src) &&
    typeof t.id === 'string' &&
    t.id !== '' &&
    typeof t.name === 'string' &&
    t.name !== ''
  );
}

/** 开发期断言：不该出现的情况立刻炸，别让坏数据流到前端
 * @param {any} t
 * @param {string} [where]
 * @returns {Track}
 */
function assertTrack(t, where = '') {
  if (!isTrack(t)) {
    throw new TypeError(`不是合法 Track${where ? '（' + where + '）' : ''}: ${JSON.stringify(t).slice(0, 120)}`);
  }
  return t;
}

/**
 * Track（毫秒）→ 播放态（秒）。这是**唯一**允许做这个换算的地方。
 * @param {Track} t
 */
function toPlayback(t) {
  return {
    title: t.name,
    artists: t.artists,
    album: t.album,
    src: t.src,
    id: t.id,
    cover: t.cover,
    duration: msToSec(t.duration),
  };
}

/** 同一个歌的唯一键，收藏 / 去重 / 缓存都用它 */
const keyOf = (t) => `${t.src}:${t.id}`;

module.exports = {
  SRCS,
  normalize,
  isTrack,
  assertTrack,
  toPlayback,
  keyOf,
  msToSec,
  secToMs,
};
