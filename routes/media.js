// @ts-check
/* 音源路由：搜索 / 取播放地址 / 歌词 / 歌手。 */
const { netease, qq, bilibili, resolveUrl, crossSearch, getLyric } = require('../lib/sources');

module.exports = {
  'GET /api/search': async (q) => {
    const kw = (q.kw || '').trim();
    const src = q.src || 'all';
    if (!kw) return { netease: [], qq: [], bilibili: [] };
    // 「全部」只合并网易云 + QQ（B站的翻唱/视频混进来噪音太大，需要时切到 B站 标签）
    const want = src === 'all' ? ['netease', 'qq'] : [src];
    const out = {};
    await Promise.all(
      want.map(async (s) => {
        try {
          if (s === 'netease') out.netease = await netease.search(kw);
          else if (s === 'qq') out.qq = await qq.search(kw);
          else if (s === 'bilibili') out.bilibili = await bilibili.search(kw);
          else out[s] = [];
        } catch (e) {
          out[s] = { error: e.message };
        }
      })
    );
    return out;
  },

  'GET /api/play': async (q) => {
    const { src, id, quality = 'auto', name = '', artists = '' } = q;
    // 平台 API / DNS / 代理偶发 fetch failed。以前一次抖动就让歌尾的自动续播
    // 直接断掉（前端只 toast「播放失败」），这里先退避重试 2 次。
    let r = null;
    let lastErr = null;
    for (let i = 0; i < 3; i++) {
      try {
        r = await resolveUrl(src, id, quality);
        break;
      } catch (e) {
        lastErr = e;
        if (i < 2) await new Promise((res) => setTimeout(res, 500 * (i + 1)));
      }
    }
    if (!r) throw lastErr || new Error('取流失败');
    if (r.url) return { ...r, src, id };
    // B站是视频源，跨平台按歌名搜过去会搜错，直接如实报错
    if (src === 'bilibili') {
      return { error: r.error || 'B站取流失败', reason: r.reason || 'unknown' };
    }
    // 主平台不可用 → 去另一边找同名歌
    let alt = null;
    try {
      alt = await crossSearch(src, name, artists);
    } catch {
      alt = null;
    }
    if (alt) {
      const r2 = await resolveUrl(alt.src, alt.id, quality);
      if (r2.url) {
        return {
          ...r2,
          src: alt.src,
          id: alt.id,
          fallbackFrom: src,
          fallbackSong: alt,
          note: `原平台不可用，已切到${alt.src === 'netease' ? '网易云' : 'QQ音乐'}`,
        };
      }
    }
    return { error: r.error || '无法播放', reason: r.reason || 'unknown' };
  },

  // 歌词（带缓存 + 重试：网络偶发抖动不该让树莓派显示「歌词加载失败」）
  'GET /api/lyric': async (q) => getLyric(q.src || 'netease', q.id || ''),

  // 点歌手名：取该歌手的歌
  'GET /api/artist': async (q) => {
    const name = q.name || '';
    const src = q.src || 'netease';
    let tracks = [];
    if (src === 'qq') tracks = await qq.artistSongs(name);
    else if (src === 'bilibili') tracks = await bilibili.artistSongs(name);
    else tracks = await netease.artistSongs(name, q.artistId || '');
    return { name, src, tracks };
  },
};
