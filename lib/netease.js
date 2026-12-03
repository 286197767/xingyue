const store = require('./store');
const { poolMap } = require('./pool');
const { normalize } = require('./track');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function headers(cookie, extra = {}) {
  return {
    'User-Agent': UA,
    Referer: 'https://music.163.com/',
    Origin: 'https://music.163.com',
    ...(cookie ? { Cookie: cookie + '; os=pc; appver=8.9.75; channel=netease' } : { Cookie: 'os=pc; appver=8.9.75; channel=netease' }),
    ...extra,
  };
}

async function getJSON(url, cookie, extra) {
  const res = await fetch(url, { headers: headers(cookie, extra) });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('网易云返回非 JSON: ' + text.slice(0, 120));
  }
}

// ---------- 账号 ----------
/* 网易云没有稳定的「会员到期时间」字段：不同账号/版本可能出现在
 * vipRights.associator.expires / vipRights.musicPackage.expires，也可能根本没有。
 * 读不到就返回 null，上层用「上次有会员、现在没有」来判断是否过期。
 * 时间戳统一成毫秒。 */
function readVipExpire(p) {
  const r = (p && p.vipRights) || {};
  const cands = [
    r.associator && r.associator.expires,
    r.musicPackage && r.musicPackage.expires,
    p && p.vipExpire,
    p && p.expireTime,
  ];
  const ms = cands
    .map((v) => {
      const n = Number(v);
      if (!isFinite(n) || n <= 0) return 0;
      return n > 1e12 ? n : n > 1e9 ? n * 1000 : 0;
    })
    .filter(Boolean);
  return ms.length ? Math.max(...ms) : null;
}

async function status() {
  const cookie = store.get('netease');
  if (!cookie) return { logged: false };
  try {
    const j = await getJSON('https://music.163.com/api/nuser/account/get', cookie);
    if (!j.profile) return { logged: false };
    const p = j.profile;
    return {
      logged: true,
      uid: p.userId,
      nickname: p.nickname,
      avatar: p.avatarUrl,
      vip: p.vipType > 0,
      vipType: p.vipType || 0,
      vipExpire: readVipExpire(p),
    };
  } catch (e) {
    // 网络失败和「cookie 失效」要分开：前者不该让用户白重登一次
    return { logged: false, error: e.message, networkError: true };
  }
}

// ---------- 扫码登录 ----------
async function qrNew() {
  const res = await fetch('https://music.163.com/api/login/qrcode/unikey', {
    method: 'POST',
    headers: headers('', { 'Content-Type': 'application/x-www-form-urlencoded' }),
    body: 'type=1',
  });
  const j = await res.json();
  if (!j.unikey) throw new Error('生成二维码失败: ' + JSON.stringify(j));
  return { key: j.unikey, url: 'https://music.163.com/login?codekey=' + j.unikey };
}

async function qrPoll(key) {
  const res = await fetch('https://music.163.com/api/login/qrcode/client/login', {
    method: 'POST',
    headers: headers('', { 'Content-Type': 'application/x-www-form-urlencoded' }),
    body: new URLSearchParams({ key, type: '1' }).toString(),
  });
  const j = await res.json();
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const jar = store.parse(j.cookie || '');
  setCookies.forEach((c) => {
    const kv = c.split(';')[0];
    const i = kv.indexOf('=');
    if (i > 0) jar[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
  });
  const cookie = Object.entries(jar)
    .filter(([k]) => k && k !== 'Max-Age' && k !== 'Path' && k !== 'Domain')
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

  // 800 过期 801 等待扫码 802 待确认 803 成功
  if (j.code === 803 && jar.MUSIC_U) {
    store.set('netease', cookie);
    return { status: 'ok' };
  }
  if (j.code === 802) return { status: 'scanned' };
  if (j.code === 800) return { status: 'expired' };
  return { status: 'wait' };
}

// ---------- 搜索 ----------
function pickCover(al) {
  if (!al) return '';
  if (al.picUrl) return al.picUrl.replace('http://', 'https://');
  return '';
}

async function search(kw, limit = 30) {
  const cookie = store.get('netease');
  const url =
    'https://music.163.com/api/cloudsearch/pc?type=1&offset=0&limit=' +
    limit +
    '&s=' +
    encodeURIComponent(kw);
  const j = await getJSON(url, cookie);
  const songs = (j.result && j.result.songs) || [];
  return songs.map((s) => {
    const pv = s.privilege || {};
    return {
      src: 'netease',
      id: String(s.id),
      name: s.name,
      artists: (s.ar || []).map((a) => a.name).join(' / '),
      artistId: (s.ar && s.ar[0] && s.ar[0].id) || '',
      album: (s.al && s.al.name) || '',
      cover: pickCover(s.al),
      duration: s.dt || 0,
      fee: s.fee,
      // plLevel: none / standard / higher / exhigh / lossless
      level: pv.plLevel || 'none',
      maxLevel: pv.playMaxBrLevel || pv.maxBrLevel || 'none',
      vip: s.fee === 1 || pv.fee === 1,
    };
  });
}

// ---------- 播放链接 ----------
const NE_LEVELS = ['lossless', 'exhigh', 'higher', 'standard'];

async function getUrl(id, wantQuality = 'auto') {
  const cookie = store.get('netease');
  const levels = wantQuality === 'auto' ? NE_LEVELS : [wantQuality, ...NE_LEVELS];
  let last = null;
  for (const level of levels) {
    const url =
      'https://music.163.com/api/song/enhance/player/url/v1?ids=%5B' +
      id +
      '%5D&level=' +
      level +
      '&encodeType=mp3';
    const j = await getJSON(url, cookie);
    const d = (j.data || [])[0] || {};
    if (d.url) {
      return {
        url: d.url.replace('http://', 'https://'),
        br: d.br,
        size: d.size,
        level,
        type: d.type,
        freeTrial: !!d.freeTrialInfo,
        trialSeconds: d.freeTrialInfo ? d.freeTrialInfo.end / 1000 : 0,
      };
    }
    last = d;
  }
  if (cookie && last && last.code === -110) {
    return { error: '网易云登录态已失效，请重新登录', reason: 'key-expired' };
  }
  if (last && last.code === 404) {
    return { error: '该歌曲在网易云无版权或已下架', reason: 'no-copyright' };
  }
  if (!cookie) {
    return { error: '需要登录网易云账号才能播放（VIP 歌曲需会员）', reason: 'need-login' };
  }
  return { error: '当前账号无权播放该音质（可能需要 VIP）', reason: 'no-vip' };
}

// ---------- 歌词 ----------
async function lyric(id) {
  const cookie = store.get('netease');
  const j = await getJSON('https://music.163.com/api/song/lyric?id=' + id + '&lv=-1&kv=-1&tv=-1', cookie);
  return {
    lrc: (j.lrc && j.lrc.lyric) || '',
    tlyric: (j.tlyric && j.tlyric.lyric) || '',
  };
}

// ---------- 歌单 ----------
async function playlists() {
  const st = await status();
  if (!st.logged) return [];
  const cookie = store.get('netease');
  const j = await getJSON(
    'https://music.163.com/api/user/playlist?uid=' + st.uid + '&limit=100&offset=0',
    cookie
  );
  return (j.playlist || [])
    .filter((p) => p.id)
    .map((p) => ({
      src: 'netease',
      id: String(p.id),
      name: p.name,
      cover: p.coverImgUrl,
      count: p.trackCount,
      creator: (p.creator && p.creator.nickname) || '',
    }));
}

// 歌单条目统一映射（歌单 / 歌手页 / 搜索 共用）
// 注意 v6 接口用 ar/al/dt，song/detail 批量接口用老字段 artists/album/duration，两者都要兼容
function mapTrack(t) {
  const ar = t.ar || t.artists || [];
  const al = t.al || t.album || {};
  return normalize('netease', {
    id: t.id,
    name: t.name,
    artists: ar.map((a) => a.name).join(' / '),
    artistId: (ar[0] && ar[0].id) || '',
    album: al.name || '',
    cover: pickCover(al),
    duration: t.dt || t.duration || 0, // 毫秒
    fee: t.fee,
    level: (t.privilege && t.privilege.plLevel) || 'none',
  });
}

// song/detail 会把 privilege 单独放在顶层 privileges 数组里，按 id 合并回去
function mergePrivileges(list, privileges) {
  if (!Array.isArray(privileges) || !privileges.length) return list;
  const byId = new Map(privileges.map((p) => [String(p.id), p]));
  return list.map((t) => {
    const p = byId.get(t.id);
    if (!p) return t;
    return {
      ...t,
      level: p.plLevel || t.level,
      maxLevel: p.playMaxBrLevel || p.maxBrLevel || t.maxLevel,
      vip: t.fee === 1 || p.fee === 1 || t.vip,
    };
  });
}

async function playlistTracks(id) {
  const cookie = store.get('netease');
  const j = await getJSON('https://music.163.com/api/v6/playlist/detail?id=' + id, cookie);
  const pl = j.playlist || {};
  // 注意：playlist/detail 的 tracks 只给前 10 首，全量在 trackIds 里，得再按 id 批量取详情
  const ids = (pl.trackIds || []).map((x) => x.id);
  const brief = pl.tracks || [];
  if (!ids.length || ids.length <= brief.length) return brief.map(mapTrack);

  const CHUNK = 200;
  const chunks = [];
  for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));

  // 各分块并行取详情（以前串行，几百首要等两三秒）
  const groups = await poolMap(chunks, 4, async (chunk) => {
    const url =
      'https://music.163.com/api/song/detail?ids=' +
      encodeURIComponent('[' + chunk.join(',') + ']');
    try {
      const r = await getJSON(url, cookie);
      return (r.songs || []).map((s) => mergePrivileges([s], r.privileges)[0]);
    } catch {
      return [];
    }
  });

  const all = groups.flat();
  const byId = new Map(all.map((s) => [String(s.id), s]));
  return ids.map((x) => byId.get(String(x))).filter(Boolean).map(mapTrack);
}

// ---------- 歌手 ----------
// 点歌手名看他的歌：有 id 用 artist/top/song（热门 50），没有就按名字搜索再过滤
async function artistSongs(name, artistId) {
  const cookie = store.get('netease');
  let id = artistId ? String(artistId) : '';
  if (!id && name) {
    try {
      const j = await getJSON(
        'https://music.163.com/api/search/get?s=' +
          encodeURIComponent(name) +
          '&type=100&limit=5',
        cookie
      );
      const a = ((j.result || {}).artists || [])[0];
      if (a && a.id) id = String(a.id);
    } catch {}
  }
  if (id) {
    try {
      const j = await getJSON('https://music.163.com/api/artist/top/song?id=' + id, cookie);
      const songs = (j.songs || []).map((s) => {
        const pv = s.privilege || {};
        return {
          src: 'netease',
          id: String(s.id),
          name: s.name,
          artists: (s.ar || []).map((x) => x.name).join(' / '),
          artistId: id,
          album: (s.al && s.al.name) || '',
          cover: pickCover(s.al),
          duration: s.dt || 0,
          fee: s.fee,
          level: pv.plLevel || 'none',
          maxLevel: pv.playMaxBrLevel || pv.maxBrLevel || 'none',
          vip: s.fee === 1 || pv.fee === 1,
        };
      });
      if (songs.length) return songs;
    } catch {}
  }
  const list = await search(name, 50);
  return list.filter((t) => (t.artists || '').includes(name));
}

module.exports = { status, qrNew, qrPoll, search, getUrl, lyric, playlists, playlistTracks, artistSongs };
