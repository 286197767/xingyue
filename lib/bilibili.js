/* B 站音源：把视频当"歌"来放
 * 搜索 -> x/web-interface/search/type（老接口，不需要 wbi 签名）
 * 取流 -> x/web-interface/view 拿 cid -> x/player/playurl?fnval=16 拿 dash.audio
 * 注意：CDN 对 Referer 有校验，必须带 https://www.bilibili.com/video/<bvid>
 */
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const API = 'https://api.bilibili.com';
const store = require('./store');
const { poolMap } = require('./pool');
const { normalize } = require('./track');

/* buvid3 是 B 站的风控指纹，没有它搜索接口容易返回 -412。
   用 /x/frontend/finger/spi 领一对，缓存 6 小时。 */
let sess = { cookie: '', ts: 0 };
async function getCookie() {
  if (sess.cookie && Date.now() - sess.ts < 6 * 3600e3) return sess.cookie;
  try {
    const r = await fetch(API + '/x/frontend/finger/spi', {
      headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' },
    });
    const j = await r.json();
    const b3 = j && j.data && j.data.b_3;
    const b4 = j && j.data && j.data.b_4;
    if (b3) {
      sess = { cookie: 'buvid3=' + b3 + (b4 ? '; buvid4=' + b4 : ''), ts: Date.now() };
    }
  } catch {
    /* 拿不到就匿名请求，多数情况下也能用 */
  }
  return sess.cookie;
}

async function apiGet(pathname, params = {}, cookieOverride) {
  const cookie = cookieOverride !== undefined ? cookieOverride : await getCookie();
  const qs = new URLSearchParams(
    Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')
  ).toString();
  const url = pathname.startsWith('http') ? pathname : API + pathname + (qs ? '?' + qs : '');
  const headers = {
    'User-Agent': UA,
    Referer: 'https://www.bilibili.com/',
    Origin: 'https://www.bilibili.com',
    Accept: 'application/json, text/plain, */*',
  };
  if (cookie) headers.Cookie = cookie;
  const r = await fetch(url, { headers });
  const text = await r.text();
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error('B站返回异常: ' + text.slice(0, 120));
  }
  if (j.code !== 0) throw new Error(`B站接口错误 ${j.code}${j.message ? '：' + j.message : ''}`);
  return j.data;
}

/* 标题里带 <em class="keyword"> 高亮标签，需要剥掉并还原实体 */
function cleanTitle(s = '') {
  return String(s)
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* "4:32" / "1:02:03" -> 毫秒 */
function parseDur(s) {
  const p = String(s || '')
    .split(':')
    .map((x) => Number(x));
  if (!p.length || p.some((n) => !Number.isFinite(n))) return 0;
  if (p.length === 2) return (p[0] * 60 + p[1]) * 1000;
  if (p.length === 3) return (p[0] * 3600 + p[1] * 60 + p[2]) * 1000;
  return 0;
}

/* B 站的封面有防盗链，<img> 直接引用会 403，统一走本地图片代理 */
function proxiedCover(u) {
  if (!u) return '';
  const abs = u.startsWith('//') ? 'https:' + u : u;
  return '/api/img?u=' + encodeURIComponent(abs);
}

function mapVideo(v) {
  // view 接口（直接解析 BV 号）与搜索接口字段不同，这里都兼容
  const dur =
    typeof v.duration === 'number' ? v.duration * 1000 : parseDur(v.duration);
  const owner = v.owner || {};
  return normalize('bilibili', {
    id: v.bvid,
    name: cleanTitle(v.title),
    artists: v.author || owner.name || 'B站UP主',
    artistId: String(v.mid || owner.mid || ''),
    album: 'B站',
    cover: proxiedCover(v.pic),
    duration: dur, // 毫秒
    vip: false,
    plays: v.stat ? v.stat.view : v.play || 0,
  });
}

/* 用户直接粘贴 BV 号 / av 号 / B站链接时，精确定位视频 */
function pickBvid(s) {
  const m = String(s || '').match(/BV[0-9A-Za-z]{10}/);
  return m ? m[0] : '';
}
function pickAid(s) {
  const m = String(s || '').match(/av(\d{4,})/i);
  return m ? m[1] : '';
}

async function viewToTrack(bvid, kw) {
  try {
    const view = await apiGet('/x/web-interface/view', { bvid });
    const first = mapVideo({ ...view, author: (view.owner && view.owner.name) || '' });
    // 注意：这里必须用 plainSearch，用 search 会把同一条链接再解析一遍 -> 无限递归
    const rest = await plainSearch(kw, 20).catch(() => []);
    return [first, ...rest.filter((t) => t.id !== first.id)];
  } catch {
    // BV 号解析不了：把链接 / BV 号从关键词里剔掉再当普通词搜，别拿整条 URL 去搜
    const clean = String(kw)
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/BV[0-9A-Za-z]{10}/g, ' ')
      .replace(/av\d{4,}/gi, ' ')
      .trim();
    return clean ? plainSearch(clean, 20) : [];
  }
}

/* 去掉引号、书名号这类标点：B站搜索带这些符号经常一条都匹配不上 */
function stripPunct(s) {
  return String(s || '')
    .replace(/[“”"'‘’`《》〈〉【】\[\]()（）{}!！?？,，。.、;；:：~～\-_|/\\*#@]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* 合并两组搜索结果：标题里命中关键词更多的排前面 */
function mergeRanked(lists) {
  const seen = new Map();
  lists.forEach((list, li) =>
    (list || []).forEach((t, i) => {
      if (!t || !t.id) return;
      if (!seen.has(t.id)) seen.set(t.id, { t, score: 0 });
      seen.get(t.id).score += 100 - li * 10 - i;
    })
  );
  return [...seen.values()].sort((a, b) => b.score - a.score).map((x) => x.t);
}

/* ---------- 搜索 ---------- */
async function search(kw, limit = 20) {
  const kwStr = String(kw || '').trim();
  // 直接粘贴了 BV 号 / av 号 / B站链接 -> 精确定位，把视频放在结果最上面
  const bv = pickBvid(kwStr);
  if (bv) return viewToTrack(bv, kwStr);
  if (/b23\.tv\//i.test(kwStr)) {
    // b23.tv 短链要跟一次重定向才能拿到 BV 号
    const mUrl = kwStr.match(/https?:\/\/b23\.tv\/[\w/-]+/i);
    if (mUrl) {
      try {
        const r = await fetch(mUrl[0], { redirect: 'follow', headers: { 'User-Agent': UA } });
        const bv2 = pickBvid(r.url);
        if (bv2) return viewToTrack(bv2, kwStr);
      } catch {}
    }
  }
  const aid = pickAid(kwStr);
  if (aid) {
    try {
      const view = await apiGet('/x/web-interface/view', { aid });
      return viewToTrack(view.bvid, kwStr);
    } catch {}
  }

  const clean = stripPunct(kwStr);
  // 标题里常带 “ ” 《 》 这类符号，原样搜经常搜不到；去标点版本一起搜再合并
  const [a, b] = await Promise.all([
    plainSearch(kwStr, limit).catch(() => []),
    clean && clean !== kwStr ? plainSearch(clean, limit).catch(() => []) : Promise.resolve([]),
  ]);
  return mergeRanked([a, b]).slice(0, Math.max(limit, a.length));
}

/* 纯关键词搜索（不带链接解析，供 viewToTrack 复用） */
async function plainSearch(kwStr, limit = 20) {
  const data = await apiGet('/x/web-interface/search/type', {
    search_type: 'video',
    keyword: kwStr,
    page: 1,
    page_size: Math.min(50, Math.max(10, limit)),
  });
  const list = (data && data.result) || [];
  return list.filter((x) => x && x.bvid && (!x.type || x.type === 'video')).map(mapVideo);
}


/* ---------- 取播放地址 ---------- */
async function getUrl(bvid, quality) {
  if (!bvid) return { error: '缺少视频 ID', reason: 'bad-id' };

  let view;
  try {
    view = await apiGet('/x/web-interface/view', { bvid });
  } catch (e) {
    return { error: 'B站视频信息读取失败：' + e.message, reason: 'view-failed' };
  }
  const cid = (view && view.cid) || (view && view.pages && view.pages[0] && view.pages[0].cid);
  if (!cid) return { error: '这个视频没有可播放分P', reason: 'no-cid' };

  let pu = null;
  try {
    pu = await apiGet('/x/player/playurl', { bvid, cid, fnval: 16, fnver: 0, fourk: 1 });
  } catch (e) {
    return { error: 'B站取流失败：' + e.message, reason: 'playurl-failed' };
  }

  const referer = 'https://www.bilibili.com/video/' + bvid;
  const audios = (pu && pu.dash && pu.dash.audio) || [];

  if (audios.length) {
    // ec-3/eac3 部分浏览器不支持，优先挑 aac
    const aac = audios.filter((a) => !/ec-3|eac3|ac-3/i.test(a.codecs || ''));
    const pool = (aac.length ? aac : audios).slice().sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));
    const best = pool[0];
    const fix = (x) => String(x || '').replace(/^http:\/\//, 'https://');
    // B站会给一堆镜像：upos-* 是标准 CDN 最稳，mcdn/mountaintoys 是 P2P 网络，容易拉不动，排最后
    const rank = (x) => (/upos-/.test(x) ? 0 : /mcdn|mountaintoys/.test(x) ? 2 : 1);
    const cands = [best.baseUrl || best.base_url, ...(best.backupUrl || best.backup_url || [])]
      .map(fix)
      .filter(Boolean)
      .sort((a, b) => rank(a) - rank(b));
    const url = cands[0];
    if (url) {
      return {
        url,
        backups: cands.slice(1, 3),
        referer,
        level: 'bili' + (best.id || ''),
        br: best.bandwidth || 0,
        duration: ((view && view.duration) || 0) * 1000,
        title: cleanTitle((view && view.title) || ''),
      };
    }
  }

  // 极少数情况没有 dash（老视频 / 番剧），退回 durl 的 mp4 音轨
  try {
    const plain = await apiGet('/x/player/playurl', { bvid, cid, fnval: 1, fnver: 0 });
    const d = plain && plain.durl && plain.durl[0];
    if (d && d.url) {
      return {
        url: d.url.replace(/^http:\/\//, 'https://'),
        backups: (d.backup_url || []).map((x) => x.replace(/^http:\/\//, 'https://')).slice(0, 2),
        referer,
        level: 'bilimix',
        br: 0,
        duration: ((view && view.duration) || 0) * 1000,
      };
    }
  } catch {
    /* 落到下面的统一报错 */
  }

  return { error: 'B站没有返回可用的音频流（可能是付费番剧或地区限制）', reason: 'no-stream' };
}

/* ---------- 歌词：B站没有，返回空 ----------
 * 保留一个占位参数，只为和三平台统一的 lyric(src, id) 签名对齐 ——
 * sources.js 那边是不分平台一律传 id 的。 */
async function lyric(_bvid) {
  return { lrc: '', tlyric: '' };
}

/* ---------- 点 UP 主看他的其他视频 ---------- */
async function artistSongs(name, limit = 30) {
  if (!name) return [];
  const list = await search(name, 30);
  const target = String(name).trim();
  const hit = list.filter((t) => String(t.artists).trim() === target);
  return (hit.length ? hit : list).slice(0, limit);
}

/* ================= 账号 ================= */
const jarOf = (cookie) => store.parse(cookie || '');
const csrfOf = (cookie) => jarOf(cookie).bili_jct || '';
const midOf = (cookie) => jarOf(cookie).DedeUserID || '';

/* 扫码登录：生成二维码（返回的 url 就是二维码内容，前端渲染成图） */
async function qrGenerate() {
  const d = await apiGet('https://passport.bilibili.com/x/passport-login/web/qrcode/generate', {}, '');
  return { key: d.qrcode_key, url: d.url };
}

/* 轮询扫码状态；成功后把 SESSDATA/bili_jct 等存起来（和 buvid3 合并） */
async function qrPoll(key) {
  if (!key) return { status: 'wait' };
  const r = await fetch(
    'https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=' + encodeURIComponent(key),
    { headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/' } }
  );
  const j = await r.json();
  const d = j.data || {};
  if (d.code === 0) {
    const got = {};
    // 1) 成功响应里的 url 带一套参数
    try {
      const q = new URL(d.url).searchParams;
      ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid'].forEach((k) => {
        if (q.get(k)) got[k] = q.get(k);
      });
    } catch {}
    // 2) Set-Cookie 兜底
    const sc = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
    sc.forEach((c) => {
      const kv = String(c).split(';')[0];
      const i = kv.indexOf('=');
      if (i > 0) {
        const k = kv.slice(0, i).trim();
        const v = kv.slice(i + 1).trim();
        if (v && !got[k]) got[k] = v;
      }
    });
    if (!got.SESSDATA) return { status: 'error', error: '登录成功但没拿到 SESSDATA' };
    const merged = { ...jarOf(await getCookie()), ...got };
    store.set(
      'bilibili',
      Object.entries(merged)
        .map(([k, v]) => `${k}=${v}`)
        .join('; ')
    );
    return { status: 'ok' };
  }
  if (d.code === 86101) return { status: 'wait' }; // 未扫码
  if (d.code === 86090) return { status: 'scanned' }; // 已扫码待确认
  if (d.code === 86038) return { status: 'expired' }; // 二维码失效
  return { status: 'error', error: j.message || 'code ' + d.code };
}

async function status() {
  const cookie = store.get('bilibili');
  if (!cookie) return { logged: false };
  try {
    const d = await apiGet('/x/web-interface/nav', {}, cookie);
    if (!d || !d.isLogin) return { logged: false };
    return {
      logged: true,
      mid: String(d.mid || ''),
      nickname: d.uname || 'B站用户',
      avatar: d.face ? proxiedCover(String(d.face).replace(/^http:/, 'https:')) : '',
      vip: !!(d.vipStatus === 1 || (d.vip && d.vip.status === 1)),
      level: d.level || 0,
    };
  } catch (e) {
    return { logged: false, error: e.message };
  }
}

/* ================= 收藏夹（B站歌单） ================= */
async function favFolders() {
  const cookie = store.get('bilibili');
  if (!cookie) return [];
  // 直接读 cookie 里的 DedeUserID，省掉一次 nav 请求（少 ~300ms）
  let mid = midOf(cookie);
  if (!mid) {
    const st = await status();
    if (!st.logged) return [];
    mid = st.mid;
  }
  let d = null;
  try {
    d = await apiGet('/x/v3/fav/folder/created/list-all', { up_mid: mid }, cookie);
  } catch {
    return [];
  }
  const list = (d && d.list) || [];
  return list
    .slice()
    .sort((a, b) => (b.attr === 1 ? 1 : 0) - (a.attr === 1 ? 1 : 0)) // 默认收藏夹排最前
    .map((f) => ({
      src: 'bilibili',
      id: String(f.id),
      name: f.title,
      count: f.media_count,
      cover: proxiedCover(f.cover),
      isDefault: f.attr === 1,
    }));
}

function mapFavMedia(m) {
  return {
    src: 'bilibili',
    id: m.bvid,
    name: cleanTitle(m.title || ''),
    artists: (m.upper && m.upper.name) || 'B站UP主',
    artistId: (m.upper && String(m.upper.mid || '')) || '',
    album: 'B站',
    cover: proxiedCover(m.cover),
    duration: (m.duration || 0) * 1000,
    vip: false,
  };
}

async function favTracks(mediaId) {
  const cookie = store.get('bilibili');
  if (!cookie) return [];
  const PAGE = 40;

  // 先取第一页，顺便拿到总条数，再决定要翻多少页（并行取，比串行快几倍）
  let first;
  try {
    first = await apiGet(
      '/x/v3/fav/resource/list',
      { media_id: mediaId, pn: 1, ps: PAGE, platform: 'web', order: 'mtime', type: 0, tid: 0 },
      cookie
    );
  } catch {
    return [];
  }
  const out = [];
  const collect = (d) => {
    ((d && d.medias) || []).forEach((m) => {
      if (m && m.bvid) out.push(mapFavMedia(m));
    });
  };
  collect(first);

  const total = (first.info && first.info.media_count) || 0;
  if (first.has_more && total) {
    const maxPage = Math.min(40, Math.ceil(total / PAGE));
    const pages = [];
    for (let pn = 2; pn <= maxPage; pn++) pages.push(pn);
    const rest = await poolMap(pages, 4, async (pn) => {
      try {
        return await apiGet(
          '/x/v3/fav/resource/list',
          { media_id: mediaId, pn, ps: PAGE, platform: 'web', order: 'mtime', type: 0, tid: 0 },
          cookie
        );
      } catch {
        return null;
      }
    });
    rest.forEach(collect);
  }
  return out;
}

/* 收藏 / 取消收藏到默认收藏夹（点♥时调用） */
async function setFav(bvid, add = true) {
  const cookie = store.get('bilibili');
  if (!cookie) return { ok: false, error: '需要先登录 B 站账号' };
  const csrf = csrfOf(cookie);
  if (!csrf) return { ok: false, error: '登录信息缺少 bili_jct，请重新扫码登录' };

  let view;
  try {
    view = await apiGet('/x/web-interface/view', { bvid }, cookie);
  } catch (e) {
    return { ok: false, error: '读取视频失败：' + e.message };
  }
  const folders = await favFolders();
  if (!folders.length) return { ok: false, error: '账号里没有可用的收藏夹' };
  const fid = folders[0].id;

  const body = new URLSearchParams({
    rid: String(view.aid),
    type: '2',
    add_media_ids: add ? fid : '',
    del_media_ids: add ? '' : fid,
    csrf,
  });
  const r = await fetch(API + '/x/v3/fav/resource/deal', {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      Referer: 'https://www.bilibili.com/video/' + bvid,
      Origin: 'https://www.bilibili.com',
      Cookie: cookie,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });
  let j = {};
  try {
    j = await r.json();
  } catch {
    return { ok: false, error: 'B站返回异常' };
  }
  if (j.code !== 0) return { ok: false, error: j.message || 'code ' + j.code };
  return { ok: true, folder: folders[0].name };
}

module.exports = {
  search,
  getUrl,
  lyric,
  artistSongs,
  qrGenerate,
  qrPoll,
  status,
  favFolders,
  favTracks,
  setFav,
};
