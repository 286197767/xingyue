const getSign = require('./qqsign');
const { poolMap } = require('./pool');
const { normalize } = require('./track');
const store = require('./store');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
// 设备指纹 guid：必须是像样的 10 位数字。
// 用 '1234567890' 这类固定序列会被服务端判成 invalidq -> req_0.code 104009、purl 为空。
const GUID = String(Math.floor(Math.random() * 9e9 + 1e9));

// 不少 y.qq.com 老 CGI 会包一层 JSONP：callback(...) / jsonCallback(...) / MusicJsonCallback(...)
function stripJsonp(text) {
  return String(text)
    .replace(/^\s*[A-Za-z_$][\w$]*\s*\(/, '')
    .replace(/\)\s*;?\s*$/, '');
}

function parseUin(cookie) {
  const jar = store.parse(cookie || '');
  let uin = jar.uin || jar.wxuin || jar.p_uin || jar.luin || '';
  uin = String(uin).replace(/^o/, '');
  return /^\d+$/.test(uin) ? uin : '';
}

function baseHeaders(cookie) {
  return {
    'User-Agent': UA,
    Referer: 'https://y.qq.com/',
    ...(cookie ? { Cookie: cookie } : {}),
  };
}

async function musicu(payload, cookie) {
  const sign = getSign(payload);
  const uin = parseUin(cookie) || '0';
  // vkey 接口必须带 getplaysongvkey 这套查询参数，否则返回 104009。
  // 注意：vkey 的 sign 只认查询串里的 data，POST 表单会失效，所以这里必须 GET
  const qs = new URLSearchParams({
    '-': 'getplaysongvkey',
    'g_tk': '5381',
    loginUin: uin,
    hostUin: '0',
    format: 'json',
    inCharset: 'utf8',
    outCharset: 'utf-8',
    notice: '0',
    platform: 'yqq.json',
    needNewCode: '0',
    sign,
    data: JSON.stringify(payload),
  });
  const url = 'https://u.y.qq.com/cgi-bin/musicu.fcg?' + qs.toString();
  const res = await fetch(url, { headers: baseHeaders(cookie) });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('QQ音乐返回异常: ' + text.slice(0, 120));
  }
}

// 批量歌曲详情：一次请求打包 songinfo0..N 个子请求。
// 这类模块不需要 zzc 签名，且数据量大，走 POST JSON（放查询串会 414）
async function musicuBatch(payload, cookie) {
  const uin = parseUin(cookie) || '0';
  const url = 'https://u.y.qq.com/cgi-bin/musicu.fcg?g_tk=5381&loginUin=' + uin;
  const res = await fetch(url, {
    method: 'POST',
    headers: { ...baseHeaders(cookie), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('QQ音乐返回异常: ' + text.slice(0, 120));
  }
}

// ---------- 账号 ----------
// ptlogin 会把昵称以 hex(utf8) 形式存进 ptnick_<uin> cookie，拿不到接口时用它兜底
function nickFromCookie(cookie) {
  const jar = store.parse(cookie || '');
  const k = Object.keys(jar).find((x) => x.startsWith('ptnick_'));
  if (!k) return '';
  try {
    return Buffer.from(String(jar[k]), 'hex').toString('utf8');
  } catch {
    return '';
  }
}

// 判断账号有没有绿钻：拿一首确定是 VIP 专享的歌去要链接，能拿到就是有。
//
// 为什么要返回 reason：QQ 音乐「会员过期」和「登录凭据失效」表现得很像，
// 但处理方式完全不同 —— 前者续费后仍要重新扫码（cookie 里的会员快照不刷新），
// 后者本来就得重登。只给一个 false，前端没法说清让用户干什么。
let vipCache = { at: 0, vip: false, reason: 'unknown' };

async function probeVip(cookie, force = false) {
  if (!force && Date.now() - vipCache.at < 10 * 60 * 1000) {
    return { vip: vipCache.vip, reason: vipCache.reason };
  }
  let out = { vip: false, reason: 'unknown' };
  try {
    const r = await getUrl('003aAYrm3GE0Ac', 'standard'); // 稻香（周杰伦，VIP 专享）
    if (r && r.url) out = { vip: true, reason: 'ok' };
    else out = { vip: false, reason: (r && r.reason) || 'no-vip' };
  } catch (e) {
    out = { vip: false, reason: 'error:' + ((e && e.name) || 'unknown') };
  }
  vipCache = { at: Date.now(), ...out };
  return out;
}

function clearVipCache() {
  vipCache = { at: 0, vip: false, reason: 'unknown' };
}

async function status() {
  const cookie = store.get('qq');
  if (!cookie) return { logged: false };
  const uin = parseUin(cookie);
  if (!uin) return { logged: false, error: 'cookie 里没有 uin，请确认复制完整' };
  const jar = store.parse(cookie);
  const authst = jar.qqmusic_key || jar.qm_keyst || '';
  let nickname = nickFromCookie(cookie) || 'QQ音乐用户';
  let avatar = '';
  let vip = false;
  let vipReason = '';
  try {
    const j = await musicu(
      {
        comm: { uin, format: 'json', ct: 24, cv: 0, platform: 'yqq.json', authst },
        req: {
          module: 'music.UserInfo.userInfoServer',
          method: 'GetLoginUserInfo',
          param: {},
        },
      },
      cookie
    );
    const d = (j.req && j.req.data) || {};
    const info = d.info || {};
    if (info.nick) nickname = info.nick;
    if (info.logo) avatar = info.logo.replace(/^http:/, 'https:');
  } catch (e) {
    // 忽略，昵称拿不到不影响播放
  }
  try {
    const v = await probeVip(cookie);
    vip = v.vip;
    vipReason = v.reason;
  } catch {}
  return { logged: true, uin, nickname, avatar, vip, vipReason };
}

// ---------- 搜索 ----------
// 统一的 track_info -> 前端条目映射（搜索 / 歌单 / 我喜欢 共用）
function mapSong(t) {
  const pay = t.pay || {};
  const f = t.file || {};
  // 详情接口用 payplay/paydownload，歌单接口（CgiGetDiss）用 pay_play/pay_down
  const payPlay = pay.payplay !== undefined ? pay.payplay : pay.pay_play;
  const payDown = pay.paydownload !== undefined ? pay.paydownload : pay.pay_down;
  const hasFlac = (f.size_flac || 0) > 0 || (f.size_ape || 0) > 0;
  return normalize('qq', {
    id: t.mid,
    name: t.name || t.title || '',
    artists: (t.singer || []).map((x) => x.name).join(' / '),
    artistId: (t.singer && t.singer[0] && t.singer[0].id) || '',
    album: (t.album || {}).name || '',
    cover: t.album && t.album.mid
      ? 'https://y.gtimg.cn/music/photo_new/T002R300x300M000' + t.album.mid + '.jpg'
      : '',
    duration: (t.interval || 0) * 1000, // 毫秒
    vip: payPlay === 1 || payDown === 1,
    maxLevel: hasFlac ? 'lossless' : (f.size_320mp3 || 0) > 0 ? 'exhigh' : 'standard',
    level: payPlay === 1 ? 'vip' : 'free',
  });
}

async function search(kw, limit = 30) {
  const cookie = store.get('qq');
  const url =
    'https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp?w=' +
    encodeURIComponent(kw) +
    '&p=1&n=' +
    limit +
    '&format=json&inCharset=utf-8&outCharset=utf-8';
  const res = await fetch(url, { headers: baseHeaders(cookie) });
  const j = await res.json();
  const list = (((j.data || {}).song || {}).list) || [];
  // search_for_qq_cp 用的是 songmid/songname/albummid 这套老字段，
  // 先归一成 track_info 结构再走统一映射
  return list.map((s) =>
    mapSong({
      mid: s.songmid,
      name: s.songname,
      singer: s.singer || [],
      album: { mid: s.albummid, name: s.albumname },
      interval: s.interval,
      pay: s.pay || {},
      file: { size_flac: s.sizeflac, size_ape: s.sizeape, size_320mp3: s.size320 },
    })
  );
}

// ---------- 播放链接 ----------
// F000 无损 flac / M800 320k / M500 192k / C400 m4a
function filenamesFor(mid, quality) {
  const map = {
    lossless: 'F000' + mid + mid + '.flac',
    exhigh: 'M800' + mid + mid + '.mp3',
    higher: 'M500' + mid + mid + '.mp3',
    standard: 'C400' + mid + '.m4a',
  };
  const order =
    quality && quality !== 'auto'
      ? [quality, 'lossless', 'exhigh', 'higher', 'standard']
      : ['lossless', 'exhigh', 'higher', 'standard'];
  return [...new Set(order)].map((q) => ({ q, f: map[q] })).filter((x) => x.f);
}

async function getUrl(mid, quality = 'auto') {
  const cookie = store.get('qq');
  const jar = store.parse(cookie || '');
  const uin = parseUin(cookie) || '0';
  // 关键：comm.authst 必须是 qqmusic_key（音乐 key），缺了会返回 104009
  const authst = jar.qqmusic_key || jar.qm_keyst || '';
  let lastInfo = null;
  for (const { q, f } of filenamesFor(mid, quality)) {
    const payload = {
      comm: { uin, format: 'json', ct: 24, cv: 0, platform: 'yqq.json', authst },
      req: {
        module: 'CDN.SrfCdnDispatchServer',
        method: 'GetCdnDispatch',
        param: { guid: GUID, calltype: 0, userip: '' },
      },
      req_0: {
        module: 'vkey.GetVkeyServer',
        method: 'CgiGetVkey',
        param: {
          guid: GUID,
          songmid: [mid],
          songtype: [0],
          uin,
          loginflag: 1,
          platform: '20',
          filename: [f],
        },
      },
    };
    const j = await musicu(payload, cookie);
    const sips = (((j.req || {}).data || {}).sip || []);
    // 优先用稳定域名（vkey 与 host 无关，绑的是 guid/uin），避免走裸 IP 被代理拦
    const sip =
      sips.find((s) => /\/\/ws\.stream\.qqmusic\.qq\.com/.test(s)) ||
      sips.find((s) => /qqmusic\.qq\.com|music\.tc\.qq\.com/.test(s)) ||
      sips[0] ||
      '';
    const info = (((j.req_0 || {}).data || {}).midurlinfo || [])[0] || {};
    lastInfo = info;
    if (info.purl) {
      return {
        url: (sip || 'https://ws.stream.qqmusic.qq.com/') + info.purl,
        level: q,
        br: q === 'lossless' ? 999000 : q === 'exhigh' ? 320000 : q === 'higher' ? 192000 : 128000,
      };
    }
    // 取链接的接口本身报错（key 失效等），换质量也没用
    const c0 = (j.req_0 || {}).code;
    if (c0 === 104009 || c0 === 104003) {
      return { error: 'QQ 音乐登录态已失效，请重新扫码登录', reason: 'key-expired' };
    }
    // 无权限就别再往低质量试了，直接看提示
    if (info.errtype === '32' || info.errtype === '33') break;
  }
  if (!cookie) return { error: '需要登录 QQ 音乐才能播放', reason: 'need-login' };
  if (lastInfo && lastInfo.pneedbuy) return { error: '该歌曲需要购买数字专辑', reason: 'need-buy' };
  return { error: '当前 QQ 音乐账号无权播放（VIP 专享 / 版权受限）', reason: 'no-vip' };
}

// ---------- 歌词 ----------
function b64decode(s) {
  try {
    return Buffer.from(s, 'base64').toString('utf8');
  } catch {
    return '';
  }
}

async function lyric(mid) {
  const cookie = store.get('qq');
  const url =
    'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=' +
    mid +
    '&g_tk=5381&format=json&nobase64=0&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0';
  const res = await fetch(url, {
    headers: { ...baseHeaders(cookie), Referer: 'https://y.qq.com/portal/player.html' },
  });
  let text = await res.text();
  // 有些时候返回 JSONP
  text = stripJsonp(text);
  let j = {};
  try {
    j = JSON.parse(text);
  } catch {
    return { lrc: '', tlyric: '' };
  }
  return { lrc: b64decode(j.lyric || ''), tlyric: b64decode(j.trans || '') };
}

// ---------- 歌单 ----------
async function playlists() {
  const cookie = store.get('qq');
  const uin = parseUin(cookie);
  if (!uin) return [];
  const url =
    'https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss?hostuin=' +
    uin +
    '&sin=0&size=100&g_tk=5381&format=json&inCharset=utf8&outCharset=utf-8';
  const res = await fetch(url, { headers: baseHeaders(cookie) });
  const text = await res.text();
  let j = {};
  try {
    j = JSON.parse(stripJsonp(text));
  } catch {
    return [];
  }
  const list = ((j.data || {}).disslist) || [];
  const out = [];
  for (const d of list) {
    const name = d.diss_name || d.dissname || '';
    let id = String(d.tid || d.dissid || '');
    // QZone背景音乐 / 本地上传 等特殊目录没有 tid，点了也没内容，直接跳过
    if (!id) continue;
    // 「我喜欢」是特殊收藏目录，getcdinfo 接口返回空，只能走 getmyfav(dirid=201)
    if (name === '我喜欢') id = '201';
    out.push({
      src: 'qq',
      id,
      name,
      cover: d.diss_cover || d.logo || '',
      count: d.song_cnt || d.songnum || 0,
      creator: 'QQ音乐',
    });
  }
  return out;
}

// 「我喜欢」收藏列表
//
// 以前用 fcg_musiclist_getmyfav（dirid=201）只能拿到一个 mid 哈希表，
// 顺序是接口内部的乱序——用户新收藏的歌会出现在列表中间，非常迷惑。
//
// 现在改用 musicu 的 music.srfDissInfo.DissInfo / CgiGetDiss：
// dirid=201 + orderlist，返回的 songlist 就是 QQ 音乐客户端里看到的顺序
// （按添加时间倒序，最新收藏的在最前面），而且自带分页和完整歌曲信息，
// 不用再逐首去查详情。
const FAV_PER = 100;

async function favPage(cookie, uin, authst, begin) {
  const payload = {
    comm: { uin, format: 'json', ct: 24, cv: 0, platform: 'yqq.json', authst },
    req: {
      module: 'music.srfDissInfo.DissInfo',
      method: 'CgiGetDiss',
      param: {
        disstid: 0,
        dirid: 201,
        tag: true,
        song_begin: begin,
        song_num: FAV_PER,
        userinfo: true,
        orderlist: true,
      },
    },
  };
  const j = await musicuBatch(payload, cookie);
  const r = j.req || {};
  if (r.code !== 0) {
    throw new Error('获取收藏列表失败(code ' + (r.code || j.code) + ')，请重新扫码登录');
  }
  return r.data || {};
}

async function favoritesTracks() {
  const cookie = store.get('qq');
  const jar = store.parse(cookie || '');
  const uin = parseUin(cookie) || '0';
  const authst = jar.qqmusic_key || jar.qm_keyst || '';

  const first = await favPage(cookie, uin, authst, 0);
  const firstList = first.songlist || [];
  const total = Number(first.total_song_num || firstList.length) || firstList.length;
  const pageCount = Math.max(1, Math.ceil(total / FAV_PER));

  // 首页先拿总数，其余页并发拉；结果按页序拼接，顺序不能乱
  const restIdx = [];
  for (let p = 1; p < pageCount; p++) restIdx.push(p);
  const rest = await poolMap(restIdx, 4, (p) => favPage(cookie, uin, authst, p * FAV_PER).catch(() => ({})));

  const seen = new Set();
  const out = [];
  for (const d of [first, ...rest]) {
    for (const s of d.songlist || []) {
      if (!s || !s.mid || !s.name) continue;
      if (seen.has(s.mid)) continue;
      seen.add(s.mid);
      out.push(mapSong(s));
    }
  }
  return out;
}

async function playlistTracks(id) {
  // 「我喜欢」走收藏目录接口
  if (String(id) === '201') return favoritesTracks();
  const cookie = store.get('qq');
  const url =
    'https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&new_format=1&disstid=' +
    id +
    '&g_tk=5381&loginUin=0&hostUin=0&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0';
  const res = await fetch(url, {
    headers: { ...baseHeaders(cookie), Referer: 'https://y.qq.com/n/yqq/playlist/' },
  });
  const text = await res.text();
  let j = {};
  try {
    j = JSON.parse(stripJsonp(text));
  } catch {
    return [];
  }
  const cd = (j.cdlist || [])[0] || {};
  return (cd.songlist || []).map((s) => {
    // fcg_ucc 返回的是 songname/songmid 风格字段，先归一成 track_info 风格
    const t = {
      mid: s.songmid || s.mid,
      name: s.songname || s.name,
      singer: s.singer || [],
      album: s.albummid ? { mid: s.albummid, name: s.albumname } : s.album || {},
      interval: s.interval,
      pay: s.pay || {},
      file: s.file || { size_flac: s.sizeflac, size_ape: s.sizeape, size_320mp3: s.size320 },
    };
    return mapSong(t);
  });
}

// ---------- 歌手 ----------
// QQ 没有公开的「按歌手取歌」接口（v8/fcg_v8_singer_track_cp 已 404），
// 用搜索歌手名 + 按歌手名精确过滤来近似
async function artistSongs(name, limit = 50) {
  const want = String(name || '').trim();
  if (!want) return [];
  const list = await search(want, limit);
  const hit = list.filter((t) =>
    String(t.artists || '')
      .split(' / ')
      .some((a) => a.trim() === want)
  );
  // 搜不到本人的歌（可能是合唱/别名）就退回原始搜索结果
  return hit.length >= 3 ? hit : list;
}

module.exports = {
  status,
  search,
  getUrl,
  lyric,
  playlists,
  playlistTracks,
  artistSongs,
  parseUin,
  clearVipCache,
};
