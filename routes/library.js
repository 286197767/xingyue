// @ts-check
/* 曲库路由：歌单列表 / 歌单曲目 / 收藏（我喜欢）。 */
const liked = require('../lib/liked');
const {
  netease,
  qq,
  bilibili,
  cachedPlaylists,
  savePlaylists,
  cachedPlaylist,
  savePlaylist,
  clearPlaylistCache,
} = require('../lib/sources');

module.exports = {
  'GET /api/playlists': async (q) => {
    const fresh = q.refresh === '1';
    const cached = cachedPlaylists();
    if (!fresh && cached) {
      // 单独取某个平台时，从合并结果里筛一下，避免再发一次网络请求
      if (q.src) return cached.filter((p) => p.src === q.src);
      return cached;
    }
    let data;
    if (q.src === 'netease') data = await netease.playlists();
    else if (q.src === 'qq') data = await qq.playlists();
    else if (q.src === 'bilibili') data = await bilibili.favFolders();
    else {
      const [a, b, c] = await Promise.all([
        netease.playlists().catch(() => []),
        qq.playlists().catch(() => []),
        bilibili.favFolders().catch(() => []),
      ]);
      data = [...a, ...b, ...c];
    }
    savePlaylists(data);
    return data;
  },

  'GET /api/playlist': async (q) => {
    const key = `${q.src}:${q.id}`;
    if (q.refresh !== '1') {
      const hit = cachedPlaylist(key);
      if (hit) return hit;
    }
    let data;
    if (q.src === 'netease') data = await netease.playlistTracks(q.id);
    else if (q.src === 'bilibili') data = await bilibili.favTracks(q.id);
    else data = await qq.playlistTracks(q.id);
    savePlaylist(key, data);
    return data;
  },

  /* 本地库三平台通用；B 站登录后还会同步进账号的默认收藏夹 */
  'POST /api/like': async (q, body) => {
    const track = body.track || body;
    if (!track || !track.src || !track.id) return { ok: false, error: '缺少歌曲信息' };
    const like = body.like !== false && track.like !== false;
    const src = track.src;
    const id = String(track.id);

    let localChanged = false;
    if (like) localChanged = liked.add(track);
    else localChanged = liked.remove(src, id);

    // B 站：顺手同步到账号收藏夹
    let synced = null;
    if (src === 'bilibili') {
      try {
        const r = await bilibili.setFav(id, like);
        synced = r.ok ? { ok: true, where: r.folder } : { ok: false, error: r.error };
      } catch (e) {
        synced = { ok: false, error: e.message };
      }
    }

    if (synced && synced.ok) clearPlaylistCache();

    return {
      ok: true,
      liked: like,
      changed: localChanged,
      // 网易云 / QQ 的写接口有风控（要加密签名），这里只落到本地库
      synced,
      note:
        synced && synced.ok
          ? `已${like ? '收藏' : '取消收藏'}（B站收藏夹：${synced.where}）`
          : like
            ? '已收藏到「我喜欢」'
            : '已取消收藏',
    };
  },
  'GET /api/liked': async () => ({ tracks: liked.list() }),
  'GET /api/liked/ids': async () => ({
    keys: liked.list().map((t) => `${t.src}:${t.id}`),
  }),
  'GET /api/liked/has': async (q) => ({ liked: liked.has(q.src, q.id) }),
};
