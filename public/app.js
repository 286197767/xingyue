/* ---------------- 基础工具 ---------------- */
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
// 安全绑定：元素不存在就跳过，绝不让一个 null 把后面所有绑定带崩
const on = (sel, ev, fn) => {
  const el = typeof sel === 'string' ? $(sel) : sel;
  if (el) el.addEventListener(ev, fn);
  else console.warn('[bind] 缺少元素：' + sel);
};

const esc = (s = '') =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmt = (ms) => {
  if (!ms || ms < 0) return '0:00';
  const s = Math.floor(ms / 1000);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};

// 三个音源的展示信息（徽标 / 名字）
const SRC_META = {
  netease: { cls: 'ne', label: '网易云', full: '网易云音乐' },
  qq: { cls: 'qq', label: 'QQ', full: 'QQ音乐' },
  bilibili: { cls: 'bi', label: 'B站', full: 'B站' },
};
const srcMeta = (src) => SRC_META[src] || { cls: 'ne', label: src || '?', full: src || '?' };
const badgeHtml = (src, style = '') =>
  `<span class="src-badge ${srcMeta(src).cls}"${style ? ` style="${style}"` : ''}>${srcMeta(src).label}</span>`;

const api = (p, opt) =>
  fetch(p, opt).then((r) => r.json()).then((j) => {
    // 轮询类响应带 status，错误走状态分支而不是抛异常
    if (j && j.error && !('netease' in j) && !j.status) throw new Error(j.error);
    return j;
  });

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

/* ---------------- 状态 ---------------- */
const state = {
  status: { netease: { logged: false }, qq: { logged: false } },
  src: 'all',
  results: [],
  queue: [],
  index: -1,
  loop: 'list', // list | one | shuffle
  quality: 'auto',
  lyric: [],
  lyricTimer: null,
  qrTimer: null,
  cookieSrc: null,
  qrSrc: 'netease',
  qrKey: '',
  playingKey: null,
  current: null,
  likedKeys: new Set(),
};

/* ---------------- 登录态 ---------------- */
async function loadStatus(quiet = false) {
  try {
    const st = await api('/api/status');
    state.status = st;
    renderAccounts();
    if (!quiet && (st.netease.logged || st.qq.logged)) loadPlaylists();
    warnVip(st);
  } catch (e) {
    console.warn('status', e);
  }
}

/* 会员失效只在「原因发生变化」时提醒一次，避免每次刷新都弹。
 * 恢复成有会员后清掉记录，这样下次再失效还能再提醒。 */
function warnVip(st) {
  const KEY = 'xy.vipWarned';
  let warned = {};
  try {
    warned = JSON.parse(localStorage.getItem(KEY) || '{}') || {};
  } catch {}
  let changed = false;
  for (const src of ['netease', 'qq', 'bilibili']) {
    const s = st[src] || {};
    if (s.vip) {
      if (warned[src]) {
        delete warned[src];
        changed = true;
      }
    } else if (s.vipExpired && s.vipHint && warned[src] !== s.vipReason) {
      warned[src] = s.vipReason;
      changed = true;
      toast(s.vipHint);
    }
  }
  if (changed) {
    try {
      localStorage.setItem(KEY, JSON.stringify(warned));
    } catch {}
  }
}

/* 会员标签三态：有效（静态） / 已失效（可点，直接重新登录） / 无（不显示） */
function vipTagHtml(st, src, label = 'VIP') {
  if (st.vip) return `<span class="vip-tag">${esc(label)}</span>`;
  if (st.vipExpired) {
    return `<button class="vip-tag expired" data-relogin="${esc(src)}" title="${esc(
      st.vipHint || '会员已失效'
    )}">${esc(label)} 已失效</button>`;
  }
  return '';
}

function renderAccounts() {
  const ne = state.status.netease || {};
  const qq = state.status.qq || {};

  const neState = $('#st-netease');
  const neBody = $('#body-netease');
  if (ne.logged) {
    neState.textContent = ne.vipExpired ? '会员失效' : '已登录';
    neState.classList.add('on');
    neBody.innerHTML = `<div class="acc-user">
        ${ne.avatar ? `<img src="${esc(ne.avatar)}" alt="">` : ''}
        <span>${esc(ne.nickname || '')}</span>
        ${vipTagHtml(ne, 'netease')}
        ${ne.vipExpired ? `<button class="btn-text" data-vipcheck="netease">重新检测</button>` : ''}
        <button class="btn-text" data-logout="netease">退出</button>
      </div>`;
  } else {
    neState.textContent = '未登录';
    neState.classList.remove('on');
    neBody.innerHTML = `<button class="btn-mini" data-login="netease">扫码登录</button>
      <button class="btn-text" data-cookie="netease">用 Cookie</button>`;
  }

  const bi = state.status.bilibili || {};
  const biState = $('#st-bilibili');
  const biBody = $('#body-bilibili');
  if (bi.logged) {
    biState.textContent = '已登录';
    biState.classList.add('on');
    biBody.innerHTML = `<div class="acc-user">
        ${bi.avatar ? `<img src="${esc(bi.avatar)}" alt="">` : ''}
        <span>${esc(bi.nickname || '')}</span>
        ${vipTagHtml(bi, 'bilibili', '大会员')}
        <button class="btn-text" data-logout="bilibili">退出</button>
      </div>`;
  } else {
    biState.textContent = '未登录';
    biState.classList.remove('on');
    biBody.innerHTML = `<button class="btn-mini" data-login="bilibili">扫码登录</button>
      <button class="btn-text" data-cookie="bilibili">用 Cookie</button>`;
  }

  const qqState = $('#st-qq');
  const qqBody = $('#body-qq');
  if (qq.logged) {
    qqState.textContent = qq.vipExpired ? '会员失效' : '已登录';
    qqState.classList.add('on');
    qqBody.innerHTML = `<div class="acc-user">
        <span>${esc(qq.nickname || '')}${qq.uin ? ` <span style="color:#9ca3af">(${esc(qq.uin)})</span>` : ''}</span>
        ${vipTagHtml(qq, 'qq')}
        ${qq.vipExpired ? `<button class="btn-text" data-vipcheck="qq">重新检测</button>` : ''}
        <button class="btn-text" data-logout="qq">退出</button>
      </div>`;
  } else {
    qqState.textContent = '未登录';
    qqState.classList.remove('on');
    qqBody.innerHTML = `<button class="btn-mini" data-login="qq">扫码登录</button>
      <button class="btn-text" data-cookie="qq">用 Cookie</button>`;
  }
}

/* ---------------- 搜索 ---------------- */
let searchSeq = 0;
async function doSearch() {
  const kw = $('#kw').value.trim();
  if (!kw) return;
  const seq = ++searchSeq;
  $('#list').innerHTML = `<div class="empty-tip big">搜索中…</div>`;
  try {
    const r = await api(`/api/search?kw=${encodeURIComponent(kw)}&src=${state.src}`);
    if (seq !== searchSeq) return;
    const arr = (x) => (Array.isArray(x) ? x : []); // 平台报错时后端返回 {error}
    if (r[state.src] && r[state.src].error) throw new Error(r[state.src].error);
    let list = [];
    if (state.src === 'bilibili') list = arr(r.bilibili);
    else if (state.src === 'netease') list = arr(r.netease);
    else if (state.src === 'qq') list = arr(r.qq);
    else {
      // 交替合并，视觉上两个平台并排
      const a = arr(r.netease);
      const b = arr(r.qq);
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (a[i]) list.push(a[i]);
        if (b[i]) list.push(b[i]);
      }
    }
    state.results = list;
    renderList(list);
    setQueue(list);
  } catch (e) {
    $('#list').innerHTML = `<div class="empty-tip big">搜索失败：${esc(e.message)}</div>`;
  }
}

function renderList(list) {
  const el = $('#list');
  if (!list.length) {
    el.innerHTML = `<div class="empty-tip big">没有找到结果</div>`;
    return;
  }
  el.innerHTML = list
    .map((t, i) => {
      const key = t.src + ':' + t.id;
      const cover = t.cover
        ? `<img class="t-cover" src="${esc(t.cover)}" loading="lazy" onerror="this.style.display='none'">`
        : `<div class="t-cover"></div>`;
      const artistHtml = (t.artists || '未知歌手')
        .split(' / ')
        .map(
          (a) =>
            `<span class="a-link" data-artist="${esc(a)}" data-src="${t.src}" data-aid="${
              t.artistId || ''
            }">${esc(a)}</span>`
        )
        .join('<span class="a-sep"> / </span>');
      return `<div class="track ${state.playingKey === key ? 'playing' : ''}" data-idx="${i}">
        <div class="t-idx">${i + 1}</div>
        <div class="t-main">
          ${cover}
          <div class="t-text">
            <div class="t-name">${esc(t.name)}${t.vip ? '<span class="vip-mark">VIP</span>' : ''}</div>
            <div class="t-artist">${artistHtml}</div>
          </div>
        </div>
        <div class="t-album">${esc(t.album || '')}</div>
        <div>${badgeHtml(t.src)}</div>
        <div class="t-dur">${fmt(t.duration)}</div>
        <div><button class="t-like ${state.likedKeys.has(key) ? 'liked' : ''}" data-like="${i}" title="收藏到我喜欢">♥</button></div>
      </div>`;
    })
    .join('');

  $$('#list .track').forEach((n) => {
    n.addEventListener('dblclick', () => playIndex(Number(n.dataset.idx)));
    n.addEventListener('click', () => playIndex(Number(n.dataset.idx)));
  });
  // 点歌手名 -> 看这个歌手的歌（别触发播放）
  $$('#list .t-artist .a-link').forEach((n) =>
    n.addEventListener('click', (e) => {
      e.stopPropagation();
      openArtist(n.dataset.artist, n.dataset.src, n.dataset.aid);
    })
  );
  // 点 ♥ 收藏（别触发播放）
  $$('#list .t-like').forEach((n) =>
    n.addEventListener('click', (e) => {
      e.stopPropagation();
      const t = state.results[Number(n.dataset.like)];
      if (t) toggleLike(t);
    })
  );
}

/* ---------------- 收藏（我喜欢） ---------------- */
async function loadLikedKeys() {
  try {
    const r = await api('/api/liked/ids');
    state.likedKeys = new Set(r.keys || []);
  } catch {
    state.likedKeys = new Set();
  }
  updateLikedCount();
}

function updateLikedCount() {
  const el = $('#liked-count');
  if (el) el.textContent = state.likedKeys.size + ' 首';
}

function refreshLikeButtons() {
  $$('#list .t-like').forEach((b) => {
    const t = state.results[Number(b.dataset.like)];
    if (!t) return;
    b.classList.toggle('liked', state.likedKeys.has(t.src + ':' + t.id));
  });
  // 播放栏上的收藏按钮跟当前歌走
  const lb = $('#btn-like');
  if (lb) {
    const cur = state.current;
    lb.classList.toggle('liked', !!(cur && state.likedKeys.has(cur.src + ':' + cur.id)));
  }
}

async function toggleLike(t) {
  const key = t.src + ':' + t.id;
  const wantLike = !state.likedKeys.has(key);
  // 先乐观更新，失败再回滚
  if (wantLike) state.likedKeys.add(key);
  else state.likedKeys.delete(key);
  refreshLikeButtons();
  updateLikedCount();

  try {
    const r = await api('/api/like', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ track: t, like: wantLike }),
    });
    if (r.note) toast(r.note);
    if (r.synced && !r.synced.ok && wantLike) {
      setTimeout(() => toast('已收进「我喜欢」（B站收藏夹同步失败：' + r.synced.error + '）'), 1800);
    }
  } catch (e) {
    if (wantLike) state.likedKeys.delete(key);
    else state.likedKeys.add(key);
    refreshLikeButtons();
    updateLikedCount();
    toast('收藏失败：' + e.message);
  }
}

// 左侧「我喜欢」入口
$('#liked-entry').addEventListener('click', async () => {
  $('#liked-entry').classList.add('active');
  $('#list').innerHTML = `<div class="empty-tip big">加载我喜欢…</div>`;
  try {
    const r = await api('/api/liked');
    const list = r.tracks || [];
    state.results = list;
    renderList(list);
    setQueue(list);
    if (!list.length) toast('还没有收藏，点列表右边的 ♥ 试试');
  } catch (e) {
    $('#list').innerHTML = `<div class="empty-tip big">加载失败：${esc(e.message)}</div>`;
  }
});

/* ---------------- 歌手 ---------------- */
async function openArtist(name, src, artistId) {
  if (!name) return;
  const prev = state.results.slice();
  $('#list').innerHTML = `<div class="empty-tip big">正在加载「${esc(name)}」的歌曲…</div>`;
  try {
    const q = new URLSearchParams({ src, name, artistId: artistId || '' });
    const r = await api('/api/artist?' + q.toString());
    const list = r.tracks || [];
    state.results = list;
    renderList(list);
    setQueue(list);
    if (!list.length) {
      toast('没找到这位歌手的歌');
      return;
    }
    const bar = document.createElement('div');
    bar.className = 'artist-bar';
    bar.innerHTML = `<span>${src === 'bilibili' ? 'UP主' : '歌手'} · <b>${esc(name)}</b> · ${
      list.length
    } 首</span>
      <button class="btn-text" id="artist-back">返回</button>`;
    $('#list').prepend(bar);
    const back = $('#artist-back');
    if (back)
      back.addEventListener('click', () => {
        state.results = prev;
        renderList(prev);
        setQueue(prev);
      });
  } catch (e) {
    $('#list').innerHTML = `<div class="empty-tip big">加载失败：${esc(e.message)}</div>`;
  }
}

/* ---------------- 播放 ---------------- */
const audio = $('#audio');
/* Player 只接管「音频元素事件 → 语义事件」这一层。
 * 下面的监听函数体没动，只是绑定方式从 audio.addEventListener 换成 player.on，
 * 这样事件入口集中在一处，以后加 durationchange / buffering 不用改这里。 */
const player = createPlayer(audio);
// 自动续播容错：连续坏链最多自动跳 3 首，成功开始播放即清零
let autoSkipStreak = 0;
let lastAutoSkip = 0;

async function playIndex(i) {
  const t = state.results[i];
  if (!t) return;
  state.queue = state.results.slice();
  state.index = i;
  await playTrack(t);
}

async function playTrack(t, opts = {}) {
  const auto = !!opts.auto;       // 由 ended 触发的自动续播
  const hop = opts.hop || 0;      // 同一首的重试次数
  const chain = opts.chain || 0;  // 这次续播已经跳过的歌数
  const startAt = Number(opts.startAt) || 0; // 从第几秒开始（多设备流转用）
  // 自己主动点歌 = 退出一起听，别两边打架
  if (state.room) exitRoom(true);
  state.playingKey = t.src + ':' + t.id;
  state.current = t;
  renderPlaying();
  setNp(t);
  saveQueue();
  $('#lyric').innerHTML = `<div class="lyric-empty">加载歌词…</div>`;
  state.lyric = [];

  try {
    const q = new URLSearchParams({
      src: t.src,
      id: t.id,
      quality: state.quality,
      name: t.name,
      artists: t.artists || '',
    });
    const r = await api('/api/play?' + q.toString());
    if (!r.url) {
      const softErr = r.error || '无法播放';
      $('#lyric').innerHTML = `<div class="lyric-empty">${esc(softErr)}</div>`;
      // 接口返回 error（而不是抛异常）属于软失败，也必须走下面的续播重试，
      // 否则自动切歌同样会卡死在歌尾。
      // 带上 reason：上面要据此区分「会员失效 / 登录失效 / 需购买」并给出可操作提示。
      const err = new Error(softErr);
      err.reason = r.reason || '';
      err.playSrc = t.src;
      throw err;
    }
    // B站的 CDN 要带视频页 Referer；备选镜像一起传，主节点 403 时后端自动换
    audio.src =
      '/api/stream?u=' +
      encodeURIComponent(r.url) +
      (r.referer ? '&ref=' + encodeURIComponent(r.referer) : '') +
      (Array.isArray(r.backups) ? r.backups.map((b) => '&bk=' + encodeURIComponent(b)).join('') : '');
    // 流转过来的歌要从对方那一秒接着播，等元数据就绪再 seek
    if (startAt > 0) {
      const jump = () => {
        try {
          audio.currentTime = startAt;
        } catch {}
      };
      if (audio.readyState >= 1) jump();
      else audio.addEventListener('loadedmetadata', jump, { once: true });
    }
    try {
      await audio.play();
      autoSkipStreak = 0;
    } catch (e) {
      if (auto) throw e;   // 自动续播不能静默吞掉，交给下面的重试 / 跳歌
    }
    if (r.fallbackFrom) {
      toast(`「${t.name}」在${srcMeta(r.fallbackFrom).full}不可用，已自动切到${srcMeta(r.src).full}播放`);
      state.playingKey = r.src + ':' + r.id;
      renderPlaying();
    }
    if (r.level) $('#quality').dataset.actual = r.level;
    if (r.freeTrial) {
      toast('当前是试听片段，完整播放需要该平台的 VIP（登录会员账号后自动生效）');
    }
    loadLyric(r.src, r.id, t);
  } catch (e) {
    // 会员相关的失败：重试没有意义，直接告诉用户点哪里能恢复。
    if (isVipFailure(e.reason)) {
      showVipHint(e.playSrc || (t && t.src) || '', e.message, e.reason);
      if (!auto) return; // 手动播放：停在提示上，等用户处理
      // 自动续播不能卡死，跳过这首继续
      if (chain < 3) {
        const list = activeQueue();
        if (list.length > 1) {
          state.index = (state.index + 1) % list.length;
          return playTrack(list[state.index], { auto: true, hop: 0, chain: chain + 1 });
        }
      }
      return;
    }
    // 自动续播：一次瞬时取流失败（DNS/代理抖动、平台 API 超时）不该让整个
    // 队列卡死在歌尾。先退避重试 2 次，仍失败就跳到下一首，最多连跳 3 首。
    if (auto && hop < 2) {
      toast(`续播取流失败，${(hop + 1) * 1.2} 秒后重试…`);
      await new Promise((res) => setTimeout(res, 1200 * (hop + 1)));
      return playTrack(t, { auto: true, hop: hop + 1, chain });
    }
    if (auto && chain < 3) {
      const list = activeQueue();
      if (list.length > 1) {
        state.index = (state.index + 1) % list.length;
        toast('这首暂时取不到，自动跳到下一首');
        return playTrack(list[state.index], { auto: true, hop: 0, chain: chain + 1 });
      }
    }
    toast('播放失败：' + (e.message || '未知错误'));
  }
}

/* ---------------- 会员失效提示 ----------------
 * 这类失败重试没有意义，用户需要的是「点哪里能恢复」。所以把提示做成卡片，
 * 而不是一句 toast。
 */
const VIP_FAIL_REASONS = ['no-vip', 'key-expired', 'need-login', 'need-buy'];
const isVipFailure = (reason) => VIP_FAIL_REASONS.includes(reason);
let lastVipHintKey = '';

function showVipHint(src, msg, reason) {
  const full = srcMeta(src).full;
  const key = src + '|' + reason;
  // 同一首歌同一种失败只渲染一次，避免自动切歌时反复重绘歌词区
  if (key === lastVipHintKey) return;
  lastVipHintKey = key;

  let tip = '';
  let actions = '';
  if (reason === 'key-expired' || reason === 'need-login') {
    tip = `${full}的登录凭据已失效，重新扫码登录就能恢复`;
    actions = `<button class="btn-mini" data-relogin="${esc(src)}">重新登录</button>
      <button class="btn-text" data-cookie="${esc(src)}">用 Cookie 导入</button>`;
  } else if (reason === 'need-buy') {
    tip = '这首是数字专辑，需要在对应平台里单独购买后才有播放权限';
  } else {
    // no-vip：区分「本来就没有会员」和「会员掉了」
    const st = (state.status && state.status[src]) || {};
    if (st.vipExpired) {
      tip = `${full}会员已失效。续费后请点「重新登录」刷新凭据（只续费不重登，旧的会员快照不会更新）`;
      actions = `<button class="btn-mini" data-relogin="${esc(src)}">重新登录</button>`;
    } else {
      tip = `这首是 ${full} 的会员歌曲，当前账号没有有效会员`;
      actions = `<button class="btn-mini" data-login="${esc(src)}">登录会员账号</button>`;
    }
  }

  $('#lyric').innerHTML = `<div class="lyric-empty vip-hint">
      <div class="vip-hint-title">${esc(msg)}</div>
      <div class="vip-hint-sub">${esc(tip)}</div>
      ${actions ? `<div class="vip-hint-actions">${actions}</div>` : ''}
    </div>`;
}

function setNp(t) {
  $('#np-title').textContent = t.name;
  $('#np-artist').textContent = t.artists || '未知歌手';
  const badge = $('#np-src');
  badge.classList.remove('hidden', 'ne', 'qq', 'bi');
  badge.classList.add(srcMeta(t.src).cls);
  badge.textContent = srcMeta(t.src).full;
  const cover = $('#np-cover');
  cover.innerHTML = t.cover ? `<img src="${esc(t.cover)}" alt="">` : '<span>♪</span>';
  syncMediaSession(t);
  refreshLikeButtons(); // 收藏按钮跟着当前歌走
}

/* ---------------- 系统媒体信息 ----------------
 * Windows 的"媒体控制中心"以及读它的程序（HASS.Agent、树莓派自制屏等）
 * 都从 MediaSession 拿数据。不设置的话对方只能看到"有个播放器在放"，
 * 拿不到歌名/歌手/封面。
 */
function absUrl(u) {
  try {
    return new URL(u, location.href).href;
  } catch {
    return u;
  }
}

function syncMediaSession(t) {
  if (!('mediaSession' in navigator) || !t) return;
  try {
    const artwork = t.cover
      ? [{ src: absUrl(t.cover), sizes: '512x512', type: 'image/jpeg' }]
      : [];
    navigator.mediaSession.metadata = new window.MediaMetadata({
      title: t.name || '',
      artist: t.artists || '',
      album: t.album || '',
      artwork,
    });
  } catch (e) {
    /* 老内核没有 MediaMetadata，忽略 */
  }
  syncPlaybackState();
}

function syncPlaybackState() {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';
  } catch {}
}

function syncPositionState() {
  if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
  if (!audio.duration || !isFinite(audio.duration)) return;
  try {
    navigator.mediaSession.setPositionState({
      duration: audio.duration,
      position: Math.min(audio.currentTime, audio.duration),
      playbackRate: audio.playbackRate || 1,
    });
  } catch {}
}

// 系统媒体键/媒体控制中心的按钮 -> 播放器
try {
  if ('mediaSession' in navigator) {
    const handlers = {
      play: () => audio.play().catch(() => {}),
      pause: () => audio.pause(),
      stop: () => audio.pause(),
      previoustrack: () => prevTrack(),
      nexttrack: () => nextTrack(false),
      seekto: (d) => {
        if (d && typeof d.seekTime === 'number') audio.currentTime = d.seekTime;
      },
      seekbackward: (d) => {
        audio.currentTime = Math.max(0, audio.currentTime - ((d && d.seekOffset) || 10));
      },
      seekforward: (d) => {
        audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + ((d && d.seekOffset) || 10));
      },
    };
    Object.entries(handlers).forEach(([k, fn]) => {
      try {
        navigator.mediaSession.setActionHandler(k, fn);
      } catch {}
    });
  }
} catch {}

function renderPlaying() {
  $$('#list .track').forEach((n) => {
    const t = state.results[Number(n.dataset.idx)];
    if (!t) return;
    n.classList.toggle('playing', t.src + ':' + t.id === state.playingKey);
  });
  renderQueue();
}

/**
 * 拿当前可播队列。有些入口（搜索结果直点、歌手页「返回」）不会维护 queue，
 * 这时用 results 兜底并重新定位 index——否则「下一首」会静默什么都不做，
 * 远端面板上按切歌看起来就是「按钮坏了」。
 */
function activeQueue() {
  if (state.queue.length) return state.queue;
  if (state.results.length) {
    state.queue = state.results.slice();
    state.index = state.queue.findIndex((t) => t.src + ':' + t.id === state.playingKey);
    return state.queue;
  }
  return [];
}

function nextTrack(auto = false) {
  const list = activeQueue();
  if (!list.length) return;
  let i;
  if (state.loop === 'shuffle') i = Math.floor(Math.random() * list.length);
  else if (auto && state.loop === 'one') i = state.index >= 0 ? state.index : 0;
  else i = (state.index + 1) % list.length;
  state.index = i;
  playTrack(list[i], auto ? { auto: true, hop: 0, chain: 0 } : {});
}

function prevTrack() {
  const list = activeQueue();
  if (!list.length) return;
  // index 可能为 -1（当前播放的不在新列表里），此时"上一首"取最后一首
  state.index = state.index <= 0 ? list.length - 1 : state.index - 1;
  playTrack(list[state.index]);
}

/* ---------------- 歌词 ---------------- */
function parseLrc(text) {
  const out = [];
  String(text || '')
    .split('\n')
    .forEach((line) => {
      const m = [...line.matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g)];
      if (!m.length) return;
      const content = line.replace(/\[[^\]]*\]/g, '').trim();
      m.forEach((x) => {
        const ms = Number(x[1]) * 60000 + Number(x[2]) * 1000 + Number((x[3] || '0').padEnd(3, '0').slice(0, 3));
        out.push({ t: ms, text: content });
      });
    });
  return out.sort((a, b) => a.t - b.t).filter((x) => x.text);
}

/* QQ 音乐会把制作信息（词/曲/编曲/制作人…出品）直接写进 LRC，还带 [00:00.xx]
 * 时间轴，所以一开播就是满屏「词：xxx / 曲：xxx」。这里只清理**开头连续**的
 * 那一段，遇到第一句像歌词的就停 —— 绝不碰中段，宁可少删不可错删。 */
const CREDIT_PREFIX =
  /^(作词|作曲|编曲|制作人|配唱制作人|配唱|吉他|贝斯|鼓|键盘|弦乐|和声|合声|人声|录音师|录音|混音|母带|监制|歌曲监制|歌曲企划|歌曲统筹|歌曲宣传|统筹|发行|出品|出品人|音乐出品|联合出品|出品公司|制作公司|发行公司|版权所有|企划|策划|总监|导演|原唱|翻唱|演唱|推广|宣发|营销|经纪|顾问|词|曲|OP|SP|制作统筹|音乐制作|项目总制片人|Project\s*Chief|封面设计|视觉|插画|摄影|美术|设计|特别鸣谢|鸣谢|版权|未经|许可|授权|Produced|Composed|Composer|Lyrics|Arranged|Arrangement|Written|Mixed|Mixing|Mastered|Mastering|Mix|Master|Executive|Conductor|Orchestra|Choir|Guitar|Bass|Drums|Strings|Backing|Recorded|Recording|Studio)/i;

function isCreditLine(text, idx, t) {
  // 时间窗只是粗筛；真正防误伤的是 stripCredits 的「连续块」——
  // 一旦遇到第一句正常歌词就停，所以窗口可以放宽。
  if (t > 60000) return false;
  const s = String(text || '').trim();
  if (!s) return true;
  // 「词：张三」「出品：某某工作室」「封面设计：某某」这类署名
  if (CREDIT_PREFIX.test(s) && /[：:]/.test(s)) return true;
  // 首行「歌名 (xxx主题曲) - 歌手」，0.5 秒内的重复信息
  if (idx === 0 && t < 500 && /\s-\s/.test(s) && s.length > 6) return true;
  // 「肖舒沁@TiMi Audio」这种纯 @ 署名，只在最开头 3 秒内认
  if (t < 3000 && s.length <= 40 && /^[^\s]{1,20}@[\w\u4e00-\u9fa5]/.test(s)) return true;
  // 版权声明：「（未经著作人许可，不得翻唱、翻录或使用）」
  if (/^[（(].*(未经|许可|授权|版权|翻唱|翻录).*[）)]/.test(s)) return true;
  if (/^未经.*(许可|授权)/.test(s)) return true;
  return false;
}

function stripCredits(lines) {
  // 「短标签：内容」——QQ 音乐的署名几乎都是这个形态。
  // 关键词列表不可能穷举（Vocal edite、Mandolin曼陀林、推广…），
  // 所以加一条形态兜底：开头 30 秒内连续两行都长这样，也按署名处理。
  const shape = (s) => /^[^：:]{1,14}[：:].{1,40}$/.test(String(s || '').trim());
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i];
    if (isCreditLine(cur.text, i, cur.t)) {
      i += 1;
      continue;
    }
    const nxt = lines[i + 1];
    if (cur.t < 30000 && shape(cur.text) && nxt && nxt.t - cur.t < 5000 && shape(nxt.text)) {
      i += 1;
      continue;
    }
    break;
  }
  // 极端情况：整首都像署名，至少留一行，别把歌词清空
  if (i >= lines.length) return lines.slice(-1);
  return lines.slice(i);
}

async function loadLyric(src, id, t, retry = 0) {
  try {
    const r = await api(`/api/lyric?src=${src}&id=${encodeURIComponent(id)}`);
    let lrc = stripCredits(parseLrc(r.lrc));
    if (!lrc.length) {
      $('#lyric').innerHTML = `<div class="lyric-empty">${
        src === 'bilibili' ? 'B站视频没有歌词' : '暂无歌词'
      }</div>`;
      state.lyric = [];
      return;
    }
    state.lyric = lrc;
    $('#lyric').innerHTML = lrc.map((l, i) => `<div class="l-line" data-i="${i}">${esc(l.text)}</div>`).join('');
    // 换歌：恢复跟随，别让上一首的手动浏览状态带过来
    lyricFollow = true;
    const backBtn = $('#lyric-back');
    if (backBtn) backBtn.classList.remove('show');
    highlightLyric();
  } catch (e) {
    // 网络偶发抖动自动重试；还是失败就给个能点的「重试」
    const sameSong = state.current && state.current.src === src && String(state.current.id) === String(id);
    if (sameSong && retry < 2) {
      $('#lyric').innerHTML = `<div class="lyric-empty">歌词加载中…</div>`;
      setTimeout(() => loadLyric(src, id, t, retry + 1), 1200);
      return;
    }
    const box = $('#lyric');
    box.innerHTML = `<div class="lyric-empty lyric-retry">歌词加载失败，点击重试</div>`;
    box.firstElementChild.addEventListener('click', () => {
      box.innerHTML = `<div class="lyric-empty">加载歌词…</div>`;
      loadLyric(src, id, t, 0);
    });
  }
}

/* 歌词跟随 / 自由浏览
 * - 跟随中：只在当前行快滑出「舒适区」时才滚一下，不再每句都强行拉到中间
 * - 用户自己滚动（滚轮 / 拖滚动条 / 触摸）就停止跟随，浮出「回到当前歌词」
 * - 切歌自动恢复跟随
 */
let lyricFollow = true;
let lyricAutoAt = 0; // 上一次程序滚动的时刻，用来忽略它触发的 scroll 事件

function lyricDetach() {
  if (!lyricFollow) return;
  lyricFollow = false;
  const b = $('#lyric-back');
  if (b) b.classList.add('show');
}

function lyricReattach() {
  lyricFollow = true;
  const b = $('#lyric-back');
  if (b) b.classList.remove('show');
  highlightLyric();
}

function highlightLyric() {
  const lines = $$('#lyric .l-line');
  if (!lines.length || !state.lyric.length) return;
  const cur = audio.currentTime * 1000;
  let idx = -1;
  for (let i = 0; i < state.lyric.length; i++) {
    if (state.lyric[i].t <= cur) idx = i;
    else break;
  }
  lines.forEach((n, i) => n.classList.toggle('cur', i === idx));
  if (!lyricFollow || idx < 0 || !lines[idx]) return;

  const box = $('#lyric');
  const line = lines[idx];
  const viewH = box.clientHeight;
  const top = line.offsetTop;
  const h = line.clientHeight;
  // 舒适区：视口中段 30%~70%。当前行还在带内就不动，免得每句都跳
  const bandTop = box.scrollTop + viewH * 0.3;
  const bandBottom = box.scrollTop + viewH * 0.7;
  if (top + h >= bandTop && top <= bandBottom) return;

  const target = Math.max(0, top - viewH / 2 + h / 2);
  lyricAutoAt = Date.now();
  box.scrollTo({ top: target, behavior: 'smooth' });
}

/* 用户主动操作歌词区 -> 停止跟随（程序滚动的 scroll 事件不算） */
(function bindLyricScroll() {
  const box = $('#lyric');
  const back = $('#lyric-back');
  const detach = () => lyricDetach();
  box.addEventListener('wheel', detach, { passive: true });
  box.addEventListener('pointerdown', detach);
  box.addEventListener('touchstart', detach, { passive: true });
  box.addEventListener(
    'scroll',
    () => {
      if (Date.now() - lyricAutoAt > 600) lyricDetach();
    },
    { passive: true }
  );
  if (back) back.addEventListener('click', () => lyricReattach());
})();

/* ---------------- 队列 ---------------- */
// 列表换了（切歌单 / 歌手页 / 搜索），右侧队列跟着换。
// 当前正在播放的歌如果不在新列表里，index 置 -1，上一首/下一首按边界处理
/* 播放队列原本只在内存里：每次重开星月知音都要重新搜一次歌单，
 * 「重启后 /api/nowplaying 是空的、按切歌没反应」就是这个原因。
 * 只存必要字段，最多 200 首，避免撑爆 localStorage。
 * 恢复时只填队列和当前歌，不自动播放，免得一开机就出声。 */
const QUEUE_KEY = 'mbQueue';

function saveQueue() {
  try {
    if (!state.queue.length) return;
    localStorage.setItem(
      QUEUE_KEY,
      JSON.stringify({
        queue: state.queue.slice(0, 200).map((t) => ({
          src: t.src,
          id: t.id,
          name: t.name,
          artists: t.artists || '',
          cover: t.cover || '',
          duration: t.duration || 0,
        })),
        index: state.index,
        playingKey: state.playingKey,
      })
    );
  } catch {}
}

function restoreQueue() {
  try {
    const d = JSON.parse(localStorage.getItem(QUEUE_KEY) || 'null');
    if (!d || !Array.isArray(d.queue)) return;
    const list = d.queue.filter((t) => t && t.src && t.id);
    if (!list.length) return;
    state.queue = list;
    state.index = Math.min(Math.max(Number(d.index) || 0, 0), list.length - 1);
    state.current = list[state.index];
    state.playingKey = d.playingKey || state.current.src + ':' + state.current.id;
    setNp(state.current);
    renderQueue();
    toast('已恢复上次的播放队列，点播放继续');
  } catch {}
}

function setQueue(list) {
  state.queue = (list || []).slice();
  state.index = state.queue.findIndex((t) => t.src + ':' + t.id === state.playingKey);
  renderQueue();
  saveQueue();
}

function renderQueue() {
  const el = $('#queue');
  $('#queue-count').textContent = state.queue.length;
  if (!state.queue.length) {
    el.innerHTML = `<div class="empty-tip">队列是空的</div>`;
    return;
  }
  el.innerHTML = state.queue
    .map((t, i) => {
      const cur = t.src + ':' + t.id === state.playingKey;
      return `<div class="q-item ${cur ? 'cur' : ''}" data-qi="${i}">
        <div class="q-text">
          <div class="q-name">${esc(t.name)}</div>
          <div class="q-artist">${esc(t.artists || '')}</div>
        </div>
        <span class="src-badge ${srcMeta(t.src).cls}" style="font-size:9.5px">${srcMeta(t.src).label}</span>
      </div>`;
    })
    .join('');
  $$('#queue .q-item').forEach((n) =>
    n.addEventListener('click', () => {
      state.index = Number(n.dataset.qi);
      playTrack(state.queue[state.index]);
    })
  );
}

/* ---------------- 歌单 ---------------- */
/* ---------------- 歌单：加载 + 拖动排序 ---------------- */
let sortMode = false;
let dragPl = null;

function persistPlOrder() {
  const keys = $$('#playlists .pl-item').map((n) => n.dataset.key).filter(Boolean);
  localStorage.setItem('plOrder', JSON.stringify(keys));
}

$('#btn-sort').addEventListener('click', () => {
  sortMode = !sortMode;
  $('#btn-sort').classList.toggle('active', sortMode);
  $('#playlists').classList.toggle('sort-mode', sortMode);
  $$('#playlists .pl-item').forEach((n) => (n.draggable = sortMode));
  toast(sortMode ? '排序模式：按住歌单拖动调整顺序' : '顺序已保存');
});

function applySavedPlOrder(list) {
  let saved = [];
  try {
    saved = JSON.parse(localStorage.getItem('plOrder') || '[]');
  } catch {}
  if (!Array.isArray(saved) || !saved.length) return list;
  return list.slice().sort((a, b) => {
    const ia = saved.indexOf(a.src + ':' + a.id);
    const ib = saved.indexOf(b.src + ':' + b.id);
    if (ia === -1 && ib === -1) return 0;
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
}

async function loadPlaylists() {
  const el = $('#playlists');
  try {
    let list = await api('/api/playlists');
    list = applySavedPlOrder(list || []);
    if (!list || !list.length) {
      el.innerHTML = `<div class="empty-tip">没有读到歌单（登录后会自动出现）</div>`;
      return;
    }
    el.innerHTML = list
      .map(
        (p, i) => `<div class="pl-item" data-pl="${i}" data-key="${esc(p.src)}:${esc(p.id)}">
        ${p.cover ? `<img class="pl-cover" src="${esc(p.cover)}" loading="lazy" onerror="this.style.visibility='hidden'">` : '<div class="pl-cover"></div>'}
        <div style="min-width:0">
          <div class="pl-name">${esc(p.name)}</div>
          <div class="pl-count">${p.count || 0} 首 · ${srcMeta(p.src).label}${p.isDefault ? ' · 默认' : ''}</div>
        </div>
      </div>`
      )
      .join('');
    $$('#playlists .pl-item').forEach((n) => {
      n.draggable = sortMode;
      n.addEventListener('click', async () => {
        // 拖动排序后 DOM 顺序会变，用 key 找歌单而不是位置索引
        const p = list.find((x) => x.src + ':' + x.id === n.dataset.key);
        if (!p) return;
        $('#liked-entry').classList.remove('active');
        $('#list').innerHTML = `<div class="empty-tip big">加载歌单…</div>`;
        try {
          const tracks = await api(`/api/playlist?src=${p.src}&id=${encodeURIComponent(p.id)}`);
          state.results = !tracks.length ? [] : tracks;
          renderList(state.results);
          setQueue(state.results);
        } catch (e) {
          $('#list').innerHTML = `<div class="empty-tip big">歌单加载失败：${esc(e.message)}</div>`;
        }
      });
      n.addEventListener('dragstart', (e) => {
        if (!sortMode) return;
        dragPl = n;
        n.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        try {
          e.dataTransfer.setData('text/plain', n.dataset.key);
        } catch {}
      });
      n.addEventListener('dragend', () => {
        n.classList.remove('dragging');
        if (sortMode) persistPlOrder();
      });
      n.addEventListener('dragover', (e) => {
        if (!sortMode || !dragPl || dragPl === n) return;
        e.preventDefault();
        const r = n.getBoundingClientRect();
        const after = e.clientY > r.top + r.height / 2;
        n.parentNode.insertBefore(dragPl, after ? n.nextSibling : n);
      });
    });
  } catch (e) {
    el.innerHTML = `<div class="empty-tip">歌单读取失败</div>`;
  }
}

/* ---------------- 播放状态上报 ----------------
 * 服务端 lib/player.js 是唯一真相源：它用 base + elapsed 自己算进度，
 * 树莓派 / 手机 / SMTC 都读 GET /api/nowplaying。
 *
 * 前端只发「发生了什么」（play / pause / seek / ended），不再每秒推一份
 * 全量快照 —— 两边各存一份状态、各自维护记忆位，正是以前封面不刷新、
 * 歌词挂错歌的根源。
 */
function currentTrackPayload() {
  const t = state.current;
  if (!t) return null;
  return {
    src: t.src,
    id: t.id,
    name: t.name || '',
    artists: t.artists || '',
    album: t.album || '',
    cover: t.cover ? absUrl(t.cover) : '',
    duration: audio.duration || 0,
  };
}

function playerEvent(type, extra = {}) {
  const body = { type, ...extra };
  // play 事件顺手带上当前曲目，服务端一次就把「换歌 + 开始播」处理完
  if (type === 'play') {
    const tr = currentTrackPayload();
    if (tr) body.track = tr;
  }
  // 注意：这里绝对不能加 keepalive——Electron 里 keepalive 的 POST 会直接
  // "Failed to fetch"（实测），上报静默断掉，树莓派面板就冻结/闪烁了
  fetch('/api/player/event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch((e) => console.debug('player event 失败', e));
}

/* 心跳：让服务端知道房主还在线。一起听的 live 判断靠 updatedAt 的新鲜度，
 * 而事件驱动的状态下「一直在播」不会产生事件，所以必须有这个兜底。 */
setInterval(() => playerEvent('heartbeat'), 20000);

/* 播放恢复：音源链接过期后 audio 会进入 error，旧的 src 再 play() 也不会成功
 * （之前点播放完全没反应就是卡在这里）。这时必须重新取一次 /api/play 链接。 */
async function resumePlay() {
  const list = activeQueue();
  const i = state.index >= 0 ? state.index : 0;
  const t = list[i];
  const reload = async () => {
    if (t) await playTrack(t);
    else if (state.results.length) await playIndex(0);
  };
  if (!audio.src || audio.error) { await reload(); return; }
  try { await audio.play(); }
  catch { await reload(); }
}

/* 订阅远程控制指令（树莓派/手机 POST /api/control 就能切歌） */
function connectEvents() {
  let es;
  try {
    es = new EventSource('/api/events');
  } catch {
    return;
  }
  es.onmessage = (ev) => {
    let m;
    try {
      m = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (!m || m.type !== 'control') return;
    // 多设备：别的机器把歌递过来了（流转 / 跟随切歌）
    if (m.action === 'play-track' && m.value && m.value.track) {
      playRemote(m.value.track, m.value.pos);
      return;
    }
    if (m.action === 'play') resumePlay();
    else if (m.action === 'pause') audio.pause();
    else if (m.action === 'toggle') $('#btn-play').click();
    else if (m.action === 'next') $('#btn-next').click();
    else if (m.action === 'prev') $('#btn-prev').click();
    else if (m.action === 'volume' && m.value !== undefined) {
      // 远端指定绝对音量（0-100），顺手解除静音
      applyVolume(Number(m.value) / 100, { muted: false });
    } else if (m.action === 'mute') {
      toggleMute(typeof m.value === 'boolean' ? m.value : undefined);
    } else if (m.action === 'seek' && m.value !== undefined) {
      // 拖动进度条 / 指定位置（树莓派、系统媒体面板都走这里）
      seekTo(Number(m.value));
    } else if (m.action === 'forward' || m.action === 'rewind') {
      const step = Number(m.value) || 10;
      seekTo(audio.currentTime + (m.action === 'forward' ? step : -step));
    }
  };
  es.onerror = () => {
    try {
      es.close();
    } catch {}
    setTimeout(connectEvents, 5000);
  };
}
connectEvents();

/* 会员状态会不定时失效（QQ 尤其明显），10 分钟自查一次。
 * quiet=true 表示只刷新账号区，不重载歌单。 */
setInterval(() => loadStatus(true), 10 * 60 * 1000);

/* 从后台切回来时也查一次，但 60 秒内不重复（窗口切换很频繁） */
let lastStatusAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  const now = Date.now();
  if (now - lastStatusAt < 60000) return;
  lastStatusAt = now;
  loadStatus(true);
});

/* ---------------- 局域网多设备 ----------------
 * 三个能力：
 *   流转  把当前歌 + 进度交给另一台，本地真停
 *   跟随  本地照常播，但每 5 秒对齐一次对方的进度（服务端调度）
 *   发现  扫当前网段里同样跑着星月知音的机器
 */

/** 处理别的设备递过来的歌：切过去，并从对方那一秒接着播 */
async function playRemote(tr, pos) {
  if (!tr || !tr.src || !tr.id) return;
  await playTrack(
    {
      src: tr.src,
      id: tr.id,
      name: tr.name || '',
      artists: tr.artists || '',
      album: tr.album || '',
      cover: tr.cover || '',
      duration: Number(tr.duration) || 0,
    },
    { startAt: Number(pos) || 0 }
  );
}

const PEER_STATE = { list: [], following: '' };

function peerRowHtml(p) {
  const on = !!p.online;
  const now = p.now || {};
  const sub = on ? (now.title ? now.title + ' — ' + (now.artists || '') : '空闲') : '离线';
  const following = PEER_STATE.following === p.id;
  return `<div class="peer-row" data-peer="${esc(p.id)}">
      <i class="peer-dot${on ? ' on' : ''}"></i>
      <div class="peer-main">
        <div class="peer-name">${esc(p.name || p.host)}${following ? ' · 跟随中' : ''}</div>
        <div class="peer-sub">${esc(sub)}</div>
      </div>
      <div class="peer-acts">
        <button class="btn-mini" data-act="handoff"${on && now.title ? '' : ' disabled'}>把歌给它</button>
        <button class="btn-text" data-act="follow">${following ? '取消跟随' : '跟随'}</button>
      </div>
    </div>`;
}

function renderPeers() {
  const box = $('#peer-list');
  if (!box) return;
  if (!PEER_STATE.list.length) {
    box.innerHTML = `<div class="empty-tip">还没有发现设备，点右下角「扫描局域网」试试</div>`;
    return;
  }
  box.innerHTML = PEER_STATE.list.map(peerRowHtml).join('');
}

async function loadPeers() {
  try {
    const [me, r, f] = await Promise.all([
      api('/api/device'),
      api('/api/peers'),
      api('/api/follow'),
    ]);
    const nameInput = $('#peer-name');
    if (nameInput && !nameInput.value) nameInput.value = me.name || '';
    PEER_STATE.list = r.peers || [];
    PEER_STATE.following = (f && f.peerId) || '';
    renderPeers();
  } catch (e) {
    console.warn('peers', e);
  }
}

async function scanPeers() {
  const btn = $('#peer-scan');
  const msg = $('#peer-msg');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '扫描中…';
  }
  if (msg) msg.textContent = '';
  try {
    const r = await api('/api/peers/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    PEER_STATE.list = r.peers || [];
    renderPeers();
    if (msg) msg.textContent = r.found ? '找到 ' + r.found + ' 台' : '没找到别的设备';
  } catch (e) {
    if (msg) msg.textContent = '扫描失败：' + e.message;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '扫描局域网';
    }
  }
}

async function handoffTo(id) {
  try {
    const r = await api('/api/handoff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: id }),
    });
    if (r.ok) {
      toast('已交给「' + (r.to || '对方') + '」，这边先停了');
      audio.pause();
    } else {
      toast('流转失败：' + (r.error || '未知原因'));
    }
  } catch (e) {
    toast('流转失败：' + e.message);
  }
}

async function followPeer(id, on) {
  try {
    const r = await api('/api/follow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ peerId: id, on }),
    });
    PEER_STATE.following = (r && r.peerId) || '';
    renderPeers();
    toast(on ? '开始跟随它的进度' : '已取消跟随');
  } catch (e) {
    toast('操作失败：' + e.message);
  }
}

(function bindPeerUi() {
  const openBtn = $('#btn-peers');
  if (openBtn) {
    openBtn.addEventListener('click', () => {
      $('#modal-peers').classList.remove('hidden');
      loadPeers();
    });
  }

  const listEl = $('#peer-list');
  if (listEl) {
    listEl.addEventListener('click', (e) => {
      const row = e.target.closest('[data-peer]');
      if (!row) return;
      const act = e.target.closest('[data-act]');
      if (!act) return;
      const id = row.dataset.peer;
      if (act.dataset.act === 'handoff') handoffTo(id);
      else if (act.dataset.act === 'follow') followPeer(id, PEER_STATE.following !== id);
    });
  }

  const scanBtn = $('#peer-scan');
  if (scanBtn) scanBtn.addEventListener('click', scanPeers);

  const nameBtn = $('#peer-name-save');
  if (nameBtn) {
    nameBtn.addEventListener('click', async () => {
      const input = $('#peer-name');
      try {
        const r = await api('/api/device', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: input ? input.value : '' }),
        });
        toast('名字改成「' + r.name + '」了');
      } catch (e) {
        toast('改名失败：' + e.message);
      }
    });
  }
})();

/* ---------------- 手机端侧栏抽屉 ----------------
 * 窄屏下侧栏是滑出的抽屉，需要手动开关和遮罩。
 * 宽屏时这些元素是 display:none，绑了也不会触发。
 */
(function () {
  const toggle = $('#sb-toggle');
  const mask = $('#sb-mask');
  const closeSb = () => document.body.classList.remove('sb-open');

  if (toggle) {
    toggle.addEventListener('click', () => document.body.classList.toggle('sb-open'));
  }
  if (mask) mask.addEventListener('click', closeSb);

  // 选完歌单 / 点完登录之后自动收起，别挡着内容
  const pl = $('#playlists');
  if (pl) pl.addEventListener('click', closeSb);
  const acc = $('#side-acc');
  if (acc) acc.addEventListener('click', closeSb);
})();

/* ---------------- 播放器控件 ---------------- */
$('#btn-play').addEventListener('click', () => {
  if (audio.paused) resumePlay();
  else audio.pause();
});

player.on('play', () => {
  $('#ico-play').classList.add('hidden');
  $('#ico-pause').classList.remove('hidden');
  syncPlaybackState();
  playerEvent('play', { pos: audio.currentTime || 0 });
});
player.on('pause', (p) => {
  $('#ico-play').classList.remove('hidden');
  $('#ico-pause').classList.add('hidden');
  syncPlaybackState();
  // 播完自然停下时位置交给 ended 处理，别再发一次 pause
  if (p && p.ended) return;
  playerEvent('pause', { pos: audio.currentTime || 0 });
});
// 拖进度条 / 远程 seek / 快进快退，最终都会让 currentTime 变，统一在这里上报
player.on('seek', () => {
  playerEvent('seek', { pos: audio.currentTime || 0 });
});
let lastPosSync = 0;
player.on('time', () => {
  const d = audio.duration || 0;
  const pct = d ? (audio.currentTime / d) * 100 : 0;
  $('#bar-fill').style.width = pct + '%';
  $('#bar-dot').style.left = pct + '%';
  $('#cur-time').textContent = fmt(audio.currentTime * 1000);
  $('#dur-time').textContent = fmt(d * 1000);
  highlightLyric();
  // 进度上报给系统媒体控制，1 秒一次就够
  const now = Date.now();
  if (now - lastPosSync > 1000) {
    lastPosSync = now;
    syncPositionState();
  }
  // 位置由服务端自己推算，这里不再上报
});
player.on('ended', () => {
  playerEvent('ended');
  nextTrack(true);
});
/* play 事件有可能比音频元数据更早触发，那时 audio.duration 还是 NaN，
 * 上报给服务端就成了 0 —— 树莓派/朋友端的进度条会没有总长。
 * Player 在 loadedmetadata / durationchange 时都会发 meta，这里只管上报。 */
player.on('meta', (p) => {
  if (state.current && p && p.duration > 0) {
    playerEvent('meta', { duration: p.duration });
  }
});
player.on('error', () => {
  if (!audio.src) return;
  // 直链过期 / 中途断流不会触发 ended，旧逻辑只 toast 就停死在歌尾。
  // 自动切下一首（单曲循环除外），防抖 + 连续次数上限防止坏列表疯狂跳。
  if (state.loop === 'one' || autoSkipStreak >= 3) {
    toast('音频链接失效，点播放会重新获取；仍不行就切下一首');
    return;
  }
  const now = Date.now();
  if (now - lastAutoSkip < 4000) return;
  lastAutoSkip = now;
  autoSkipStreak += 1;
  toast('音频链接失效，正在自动切到下一首…');
  setTimeout(() => {
    if (audio.error && audio.paused) nextTrack(true);
  }, 1500);
});

$('#btn-prev').addEventListener('click', prevTrack);
$('#btn-next').addEventListener('click', () => nextTrack(false));
// 播放栏收藏：把正在播的歌收进「我喜欢」
$('#btn-like').addEventListener('click', () => {
  if (state.current) toggleLike(state.current);
  else toast('还没有在播放的歌');
});

/* ---------------- 分享给朋友 ----------------
 * 服务端生成 /s/<token> 链接（公网走 cloudflared 隧道），
 * 朋友点开就能听——音频是本机用自己的账号取流再转发的，他不用登录、不用 VIP。
 */
function showLinkModal(title, sub, link, note, opts) {
  opts = opts || {};
  $('#modal-title').textContent = title;
  $('#share-song').textContent = sub;
  $('#share-link').value = link;
  $('#share-note').textContent = note;
  // 分享弹窗不给这两个按钮；一起听才有「换个新链接 / 连接房间」
  const regenBtn = $('#share-regen');
  const joinBtn = $('#share-join');
  if (regenBtn) regenBtn.classList.toggle('hidden', !opts.canRegen);
  if (joinBtn) joinBtn.classList.toggle('hidden', !opts.canJoin);
  const joinRow = $('#join-row');
  if (joinRow) joinRow.classList.add('hidden');
  const joinInput = $('#join-input');
  if (joinInput) joinInput.value = '';
  $('#share-modal').classList.remove('hidden');
  $('#share-link').select();
  navigator.clipboard.writeText(link).then(
    () => toast('链接已复制，直接发给朋友'),
    () => toast('链接已生成，点「复制」就行')
  );
}

/* 分享：同一首歌复用同一个链接，点多少次都一样 */
$('#btn-share').addEventListener('click', async () => {
  const cur = state.current;
  if (!cur) return toast('还没有在播放的歌');
  const btn = $('#btn-share');
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    toast('正在生成分享链接…');
    const r = await api('/api/share', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ track: cur }),
    });
    if (!r.ok) return toast(r.error || '分享失败');
    showLinkModal(
      '分享给朋友',
      `${cur.name}${cur.artists ? ' - ' + cur.artists : ''}`,
      r.url || r.lanUrl,
      r.url
        ? '公网链接：朋友在任何网络都能打开，不用登录、不用 VIP。7 天有效。'
        : `公网隧道没起来，先用局域网链接（同一 WiFi 可听）${r.tunnelErr ? '：' + r.tunnelErr : ''}`
    );
  } catch (e) {
    toast('分享失败：' + e.message);
  } finally {
    btn.disabled = false;
  }
});

/* 一起听：房间是常驻的，点多次拿到的是同一个链接；想换新的按弹窗里的按钮 */
async function openRoomModal(fresh) {
  const r = await api('/api/room', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fresh: !!fresh }),
  });
  if (!r.ok) throw new Error(r.error || '创建房间失败');
  const cur = state.current;
  showLinkModal(
    '一起听',
    cur ? `现在放：${cur.name}${cur.artists ? ' - ' + cur.artists : ''}` : '现在还没在放歌',
    r.url || r.lanUrl,
    `${r.url ? '朋友打开这个链接，就会和你听同一首、同一秒（不用登录、不用 VIP）。' : '公网隧道没起来，先用局域网链接。'}` +
      '也可以把这串链接贴到他自己的星月知音里点「连接房间」，直接同步过来。',
    { canRegen: true, canJoin: true }
  );
}

$('#btn-listen').addEventListener('click', async () => {
  const btn = $('#btn-listen');
  if (btn.disabled) return;
  try {
    const ls = await api('/api/listen');
    if (ls && ls.on === false) {
      toast('一起听已关闭：右上角「设置」里可以打开');
      return;
    }
  } catch {}
  btn.disabled = true;
  try {
    toast('正在准备房间…');
    await openRoomModal(false);
  } catch (e) {
    toast('创建房间失败：' + e.message);
  } finally {
    btn.disabled = false;
  }
});

/* 换个新链接：旧的房间作废，朋友要重新拿链接 */
on('#share-regen', 'click', async () => {
  const b = $('#share-regen');
  if (!b || b.disabled) return;
  b.disabled = true;
  try {
    await openRoomModal(true);
    toast('已换成新链接，旧链接失效');
  } catch (e) {
    toast('换链接失败：' + e.message);
  } finally {
    b.disabled = false;
  }
});

/* 连接房间：把朋友的房间链接贴进来，本机跟着同步听 */
on('#share-join', 'click', () => {
  const row = $('#join-row');
  if (row) row.classList.remove('hidden');
  const inp = $('#join-input');
  if (inp) inp.focus();
});
on('#join-go', 'click', async () => {
  const inp = $('#join-input');
  const link = inp ? inp.value.trim() : '';
  if (!link) return toast('先把链接贴进来');
  const ok = await joinRoom(link);
  if (ok) {
    $('#share-modal').classList.add('hidden');
    toast('已加入一起听');
  }
});
on('#join-input', 'keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); $('#join-go').click(); }
});

/* ---------------- 应用内「一起听」客户端 ----------------
 * 直接连朋友房间的 /room/<code>/state，每 2 秒对一次进度。
 * 播放走对方服务器的 /room/<code>/audio（他那边用他的账号取流）。
 */
function exitRoom(silent) {
  if (!state.room) return;
  clearInterval(state.room.timer);
  state.room = null;
  $('#room-bar').classList.add('hidden');
  if (!silent) toast('已退出一同听');
}

async function joinRoom(link) {
  const m = String(link).match(/^(https?:\/\/[^/\s]+)\/room\/([a-f0-9]{4,12})/i);
  if (!m) {
    toast('链接不对，应该长这样：https://xxx/room/ab12cd');
    return false;
  }
  const base = m[1].replace(/\/$/, '');
  const code = m[2].toLowerCase();
  let st;
  try {
    st = await fetch(`${base}/room/${code}/state`, { cache: 'no-store' }).then((r) => r.json());
  } catch (e) {
    toast('连不上这个房间：' + e.message);
    return false;
  }
  if (!st || st.error) {
    toast((st && st.error) || '房间不存在');
    return false;
  }
  exitRoom(true);
  state.room = { base, code, lastKey: '', timer: null };
  $('#room-bar').classList.remove('hidden');
  $('#room-bar-txt').textContent = `一起听中 · 和 ${st.host || '朋友'} 同步`;
  const tick = async () => {
    if (!state.room) return;
    let s2;
    try {
      s2 = await fetch(`${state.room.base}/room/${state.room.code}/state`, { cache: 'no-store' }).then((r) => r.json());
    } catch {
      $('#room-bar-txt').textContent = '一起听 · 连接断了，重试中';
      return;
    }
    if (!s2 || s2.error) return;
    applyRoomState(s2);
  };
  applyRoomState(st);
  state.room.timer = setInterval(tick, 2000);
  return true;
}

function applyRoomState(st) {
  if (!state.room) return;
  $('#room-bar-txt').textContent = st.live
    ? `一起听中 · 和 ${st.host || '朋友'} 同步`
    : `一起听中 · ${st.host || '朋友'} 暂时离线`;
  document.querySelector('#room-bar').classList.toggle('off', !st.live);
  if (!st.title) return;
  const key = st.src + ':' + st.id;
  if (key !== state.room.lastKey) {
    state.room.lastKey = key;
    state.current = {
      src: st.src,
      id: st.id,
      name: st.title,
      artists: st.artists || '',
      album: st.album || '',
      cover: st.cover || '',
      duration: (st.dur || 0) * 1000,
    };
    setNp(state.current);
    loadLyric(st.src, st.id, state.current);
    audio.src = `${state.room.base}/room/${state.room.code}/audio?k=${encodeURIComponent(st.id)}`;
    audio.play().catch(() => {});
    renderPlaying();
  }
  const want = (st.pos || 0) + (st.playing ? (Date.now() - st.ts) / 1000 : 0);
  if (st.playing) {
    if (audio.paused) audio.play().catch(() => {});
    if (Math.abs(audio.currentTime - want) > 2.2) {
      try {
        audio.currentTime = Math.max(0, want);
      } catch {}
    }
  } else if (!audio.paused) {
    audio.pause();
  }
}

const roomExitBtn = $('#room-exit');
if (roomExitBtn) roomExitBtn.addEventListener('click', () => exitRoom(false));

on('#share-copy', 'click', async () => {
  const v = $('#share-link').value;
  try {
    await navigator.clipboard.writeText(v);
    toast('已复制');
  } catch {
    $('#share-link').select();
    toast('选中了，按 Ctrl+C 复制');
  }
});
on('#share-close', 'click', () => $('#share-modal').classList.add('hidden'));
on('#share-modal', 'click', (e) => {
  if (e.target.id === 'share-modal') $('#share-modal').classList.add('hidden');
});
$('#btn-loop').addEventListener('click', () => {
  const order = ['list', 'one', 'shuffle'];
  state.loop = order[(order.indexOf(state.loop) + 1) % 3];
  const names = { list: '列表循环', one: '单曲循环', shuffle: '随机播放' };
  // 图标跟着模式换：列表循环 / 单曲循环 / 随机
  ['list', 'one', 'shuffle'].forEach((m) =>
    $('#ico-loop-' + m).classList.toggle('hidden', m !== state.loop)
  );
  $('#btn-loop').classList.toggle('active', state.loop !== 'list');
  toast(names[state.loop]);
});

const bar = $('#bar');
let dragging = false;

/**
 * 跳到指定秒数。远程（树莓派面板、HASS.Agent、系统媒体浮层）的
 * 拖进度/快进/倒退都落到这里；本地拖进度条也复用。
 */
function seekTo(sec) {
  const d = audio.duration;
  if (!d || !isFinite(d) || d <= 0) return;
  const t = Math.max(0, Math.min(d, Number(sec) || 0));
  audio.currentTime = t;
  paintProgress(t, d);
  syncPositionState();
  playerEvent('seek', { pos: t });
}

function paintProgress(cur, dur) {
  const pct = dur ? (cur / dur) * 100 : 0;
  $('#bar-fill').style.width = pct + '%';
  $('#bar-dot').style.left = pct + '%';
  $('#cur-time').textContent = fmt(cur * 1000);
  $('#dur-time').textContent = fmt(dur * 1000);
}

function seekAt(e) {
  const rect = bar.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  if (audio.duration) seekTo(ratio * audio.duration);
}
bar.addEventListener('pointerdown', (e) => {
  dragging = true;
  bar.setPointerCapture(e.pointerId);
  seekAt(e);
});
bar.addEventListener('pointermove', (e) => dragging && seekAt(e));
bar.addEventListener('pointerup', () => (dragging = false));

/* ---------------- 音量 ---------------- */
const VOL_KEY = 'xy.volume';
const MUTE_KEY = 'xy.muted';
let lastVolume = 0.8; // 取消静音时退回的音量

/** 只更新界面：滑块位置、填充色、百分比、喇叭图标档位 */
function paintVolume(vol, muted) {
  const wrap = $('#vol-wrap');
  const pct = Math.round(vol * 100);
  $('#vol').value = pct;
  $('#vol').style.setProperty('--pct', pct + '%');
  $('#vol-num').textContent = pct;
  wrap.classList.toggle('is-muted', !!muted || pct === 0);
  wrap.classList.toggle('is-low', pct > 0 && pct < 50);
  $('#vol-btn').title = muted ? '取消静音（M）' : '静音（M）';
  $('#vol-btn').setAttribute('aria-label', muted ? '取消静音' : '静音');
}

/**
 * 设音量并同步界面。
 * opts.muted: 顺带设置静音态（不传就保持现状）；opts.save: 是否记忆 + 上报给远端
 */
function applyVolume(vol, opts = {}) {
  const muted = opts.muted === undefined ? audio.muted : !!opts.muted;
  const v = Math.max(0, Math.min(1, Number(vol) || 0));
  audio.volume = v;
  audio.muted = muted;
  if (v > 0) lastVolume = v;
  paintVolume(v, muted);
  if (opts.save !== false) {
    try {
      localStorage.setItem(VOL_KEY, String(Math.round(v * 100)));
      localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
    } catch {}
    // 音量单独同步一份：没在放歌时也要能读，树莓派仍读得到音量
    // 同样不能加 keepalive（Electron 里必失败，见 playerEvent 里的说明）
    fetch('/api/volume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: Math.round(v * 100), muted }),
    }).catch(() => {});
  }
}

/** 静音开关。传 true/false 则指定状态，不传就取反 */
function toggleMute(force) {
  const next = typeof force === 'boolean' ? force : !audio.muted;
  // 音量是 0 时点「取消静音」会没声，退回上次的音量
  if (!next && audio.volume === 0) {
    audio.volume = lastVolume || 0.6;
  }
  applyVolume(audio.volume, { muted: next });
}

/* 启动时恢复上次的音量 / 静音状态；没有记录就用 80% */
(function initVolume() {
  let v = 0.8;
  let m = false;
  try {
    // 注意 Number(null) === 0，不能用 Number(getItem(...)) 直接判，否则首次启动
    // 没有存档会被当成「音量 0」——静音着启动
    const raw = localStorage.getItem(VOL_KEY);
    const saved = raw === null ? NaN : Number(raw);
    if (Number.isFinite(saved) && saved >= 0) v = saved / 100;
    m = localStorage.getItem(MUTE_KEY) === '1';
  } catch {}
  applyVolume(v, { muted: m, save: false });
  // 启动就把音量告诉服务，树莓派一上来读到的就是真实音量
  fetch('/api/volume', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ value: Math.round(v * 100), muted: m }),
  }).catch(() => {});
})();

$('#vol').addEventListener('input', (e) => applyVolume(e.target.value / 100, { muted: false }));
$('#vol-btn').addEventListener('click', () => toggleMute());
// 滚轮微调：坐在音量区上滚就行，±5，和系统播放器习惯一致
$('#vol-wrap').addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    const step = e.deltaY < 0 ? 5 : -5;
    applyVolume(Math.round(audio.volume * 100 + step) / 100, { muted: false });
  },
  { passive: false }
);
// 点百分比数字：一键回到 100%
$('#vol-num').addEventListener('click', () =>
  applyVolume(audio.volume >= 0.99 ? 0.5 : 1, { muted: false })
);

$('#quality').addEventListener('change', (e) => {
  state.quality = e.target.value;
  if (state.queue[state.index]) {
    // 换音质后重新解析当前曲目
    playTrack(state.queue[state.index]);
  }
});

/* ---------------- 搜索交互 ---------------- */
$('#btn-search').addEventListener('click', doSearch);
$('#kw').addEventListener('keydown', (e) => e.key === 'Enter' && doSearch());
$$('#src-tabs button').forEach((b) =>
  b.addEventListener('click', () => {
    $$('#src-tabs button').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    state.src = b.dataset.src;
    $('#liked-entry').classList.remove('active');
    if ($('#kw').value.trim()) doSearch();
  })
);

/* ---------------- 面板切换 ---------------- */
$$('.rp-tabs button[data-panel]').forEach((b) =>
  b.addEventListener('click', () => {
    $$('.rp-tabs button[data-panel]').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    const isLyric = b.dataset.panel === 'lyric';
    $('#lyric').classList.toggle('hidden', !isLyric);
    $('#lyric-back').classList.toggle('hidden', !isLyric);
    $('#queue').classList.toggle('hidden', isLyric);
  })
);

/* ---------------- 布局：歌词居中（队列移到右侧） ---------------- */
let lyricCenter = localStorage.getItem('mbLyricCenter') === '1';
function applyLayout() {
  const center = $('#lyric-center');
  const lyric = $('#lyric');
  const back = $('#lyric-back');
  const rp = $('.right-panel');
  if (lyricCenter) {
    if (lyric.parentElement !== center) center.appendChild(lyric); // 移动节点，监听器保留
    if (back) center.appendChild(back); // 「回到当前」跟着歌词走
    center.classList.remove('hidden');
    lyric.classList.remove('hidden');
    $('.list-head').classList.add('hidden');
    $('#list').classList.add('hidden');
    document.body.classList.add('layout-centered'); // 隐藏右侧的 歌词/队列 页签，保留布局按钮
    $('#queue').classList.remove('hidden');
    $('#btn-layout').textContent = '还原布局';
  } else {
    if (lyric.parentElement !== rp) rp.insertBefore(lyric, $('#queue'));
    if (back) rp.insertBefore(back, $('#queue'));
    center.classList.add('hidden');
    lyric.classList.remove('hidden');
    $('#queue').classList.add('hidden');
    $('.list-head').classList.remove('hidden');
    $('#list').classList.remove('hidden');
    document.body.classList.remove('layout-centered');
    $$('.rp-tabs button[data-panel]').forEach((x) =>
      x.classList.toggle('active', x.dataset.panel === 'lyric')
    );
    $('#btn-layout').textContent = '歌词居中';
  }
}
$('#btn-layout').addEventListener('click', () => {
  lyricCenter = !lyricCenter;
  localStorage.setItem('mbLyricCenter', lyricCenter ? '1' : '0');
  applyLayout();
});
applyLayout();

/* ---------------- 登录：扫码（网易云 / QQ音乐） ---------------- */
const QR_TEXT = {
  netease: {
    title: '网易云扫码登录',
    sub: '用网易云音乐 App 扫码，登录你自己的账号（会员权益会同步）',
  },
  qq: {
    title: 'QQ 音乐扫码登录',
    sub: '用手机 QQ 扫码并确认（注意：QQ 和微信账号的音乐资产不互通，请扫你充了 VIP 的那个）',
  },
  bilibili: {
    title: 'B 站扫码登录',
    sub: '用哔哩哔哩 App 扫码登录。登录后可以读你的收藏夹（当歌单用），点♥也会同步收藏到 B 站',
  },
};

async function openQr(src = 'netease') {
  state.qrSrc = src;
  const t = QR_TEXT[src];
  $('#qr-title').textContent = t.title;
  $('#qr-sub').textContent = t.sub;
  $('#modal-qr').classList.remove('hidden');
  await refreshQr();
}

async function refreshQr() {
  clearInterval(state.qrTimer);
  $('#qr-box').innerHTML = `<div class="qr-loading">正在生成二维码…</div>`;
  $('#qr-state').textContent = '';
  try {
    const r = await api(`/api/login/${state.qrSrc}/qr`);
    if (r.key) state.qrKey = r.key;
    if (r.sid) state.qrSid = r.sid;
    $('#qr-box').innerHTML = `<img src="${r.qr}" alt="二维码">`;
    $('#qr-state').textContent = '等待扫码…';
    state.qrTimer = setInterval(async () => {
      try {
        const p = await api(
          `/api/login/${state.qrSrc}/qr/poll?key=${encodeURIComponent(state.qrKey || '')}&sid=${encodeURIComponent(state.qrSid || '')}`
        );
        if (p.status === 'ok') {
          clearInterval(state.qrTimer);
          $('#qr-state').textContent = '登录成功 ✓';
          setTimeout(async () => {
            $('#modal-qr').classList.add('hidden');
            await loadStatus();
            toast((srcMeta(state.qrSrc).full || '') + '登录成功');
          }, 600);
        } else if (p.status === 'scanned') {
          $('#qr-state').textContent = '已扫码，请在手机上确认…';
        } else if (p.status === 'expired') {
          clearInterval(state.qrTimer);
          $('#qr-state').textContent = '二维码已过期，请刷新';
        } else if (p.status === 'error') {
          clearInterval(state.qrTimer);
          $('#qr-state').textContent = p.error || '登录失败，请重试或改用 Cookie 导入';
        }
      } catch (e) {
        /* 忽略单次轮询错误 */
      }
    }, 2000);
  } catch (e) {
    $('#qr-box').innerHTML = `<div class="qr-loading">${esc(e.message)}</div>`;
  }
}

$('#qr-refresh').addEventListener('click', refreshQr);

/* ---------------- 登录：Cookie 导入 ---------------- */
const COOKIE_HELP = {
  netease: {
    title: '导入网易云登录态',
    sub: '扫码登录失败时可以用这个兜底。需要拿到 <b>MUSIC_U</b> 这个值。',
    steps: `1. 浏览器打开 <code>music.163.com</code> 并登录<br>
      2. 按 <code>F12</code> → 选 <b>Application / 应用</b> → 左侧 <b>Cookie</b> → <code>https://music.163.com</code><br>
      3. 把整个 Cookie 表复制下来（或者只复制 <code>MUSIC_U=...;</code> 那一段）<br>
      4. 粘贴到下面`,
  },
  qq: {
    title: '导入 QQ 音乐登录态',
    sub: 'QQ 音乐没有开放扫码接口给外部，用浏览器登录后复制 Cookie 最稳。关键是 <b>qm_keyst</b> 和 <b>uin</b> 两个值。',
    steps: `1. 浏览器打开 <code>y.qq.com</code>，点右上角登录（QQ/微信扫码都行）<br>
      2. 按 <code>F12</code> → <b>Network / 网络</b> → 刷新页面<br>
      3. 点任意一条 <code>y.qq.com</code> 的请求 → <b>Headers</b> → 找到 <b>Cookie</b> 一行，整行复制<br>
      4. 粘贴到下面保存`,
  },
  bilibili: {
    title: '导入 B 站登录态',
    sub: '扫码失败时兜底。关键是 <b>SESSDATA</b> 和 <b>bili_jct</b> 两个值（bili_jct 用来收藏视频）。',
    steps: `1. 浏览器打开 <code>bilibili.com</code> 并登录<br>
      2. <code>F12</code> → <b>Application / 应用</b> → 左侧 <b>Cookie</b> → <code>https://www.bilibili.com</code><br>
      3. 复制整张 Cookie 表，或至少包含 <code>SESSDATA</code> 与 <code>bili_jct</code><br>
      4. 粘贴到下面`,
  },
};

function openCookie(src) {
  state.cookieSrc = src;
  const h = COOKIE_HELP[src];
  $('#cookie-title').textContent = h.title;
  $('#cookie-sub').innerHTML = h.sub;
  $('#cookie-steps').innerHTML = h.steps;
  $('#cookie-input').value = '';
  $('#cookie-msg').textContent = '';
  $('#modal-cookie').classList.remove('hidden');
}

$('#cookie-save').addEventListener('click', async () => {
  const cookie = $('#cookie-input').value.trim();
  if (!cookie) return ($('#cookie-msg').textContent = '先粘贴 Cookie');
  const btn = $('#cookie-save');
  btn.disabled = true;
  $('#cookie-msg').textContent = '验证中…';
  try {
    const r = await api('/api/login/cookie', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ src: state.cookieSrc, cookie }),
    });
    if (!r.ok) {
      $('#cookie-msg').textContent = r.error || '验证失败';
    } else {
      $('#modal-cookie').classList.add('hidden');
      toast('登录成功');
      await loadStatus();
    }
  } catch (e) {
    $('#cookie-msg').textContent = e.message;
  } finally {
    btn.disabled = false;
  }
});

/* ---------------- 事件委托：侧栏按钮 ---------------- */
document.addEventListener('click', async (e) => {
  const loginBtn = e.target.closest('[data-login], [data-relogin]');
  if (loginBtn) {
    openQr(loginBtn.dataset.login || loginBtn.dataset.relogin);
    return;
  }
  // 「重新检测」：绕过 QQ 的 10 分钟探测缓存，立刻重要一次 VIP 歌的链接
  const vipBtn = e.target.closest('[data-vipcheck]');
  if (vipBtn) {
    const src = vipBtn.dataset.vipcheck;
    vipBtn.disabled = true;
    vipBtn.textContent = '检测中…';
    try {
      const r = await api('/api/vip/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ src }),
      });
      if (r.ok) {
        state.status[src] = r.status;
        renderAccounts();
        toast(r.status.vip ? '会员状态正常' : r.status.vipHint || '仍没有有效会员');
      } else {
        toast(r.error || '检测失败');
      }
    } catch (err) {
      toast('检测失败：' + err.message);
    }
    return;
  }
  const cookieBtn = e.target.closest('[data-cookie]');
  if (cookieBtn) {
    openCookie(cookieBtn.dataset.cookie);
    return;
  }
  const logoutBtn = e.target.closest('[data-logout]');
  if (logoutBtn) {
    const src = logoutBtn.dataset.logout;
    await api('/api/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ src }),
    });
    toast('已退出');
    await loadStatus();
    $('#playlists').innerHTML = `<div class="empty-tip">登录后显示各平台歌单</div>`;
    return;
  }
  const closeBtn = e.target.closest('[data-close]');
  if (closeBtn) {
    const which = closeBtn.dataset.close;
    if (which === 'qr') {
      clearInterval(state.qrTimer);
      $('#modal-qr').classList.add('hidden');
    } else if (which === 'settings') {
      hkCapturing = null;
      $('#modal-settings').classList.add('hidden');
    } else if (which === 'peers') {
      $('#modal-peers').classList.add('hidden');
    } else {
      $('#modal-cookie').classList.add('hidden');
    }
    return;
  }
  // 点遮罩关闭
  if (e.target.classList.contains('modal')) {
    clearInterval(state.qrTimer);
    e.target.classList.add('hidden');
  }
});

/* ---------------- 快捷键（可在设置里自定义） ---------------- */
const HK_KEY = 'xy.hotkeys';

const HOTKEY_DEFS = [
  { id: 'toggle',   name: '播放 / 暂停' },
  { id: 'next',     name: '下一首' },
  { id: 'prev',     name: '上一首' },
  { id: 'seekFwd',  name: '快进 10 秒' },
  { id: 'seekBack', name: '倒退 10 秒' },
  { id: 'volUp',    name: '音量 +5' },
  { id: 'volDown',  name: '音量 −5' },
  { id: 'mute',     name: '静音 / 取消静音' },
  { id: 'like',     name: '收藏 / 取消收藏当前歌', hint: '默认未绑定，按需设置' },
];

// 绑定结构：{ key: 小写键名, ctrl, shift, alt }，null = 未绑定
const DEFAULT_HOTKEYS = {
  toggle:   { key: 'space', ctrl: false, shift: false, alt: false },
  next:     { key: 'arrowright', ctrl: true, shift: false, alt: false },
  prev:     { key: 'arrowleft', ctrl: true, shift: false, alt: false },
  seekFwd:  { key: 'arrowright', ctrl: true, shift: true, alt: false },
  seekBack: { key: 'arrowleft', ctrl: true, shift: true, alt: false },
  volUp:    { key: 'arrowup', ctrl: true, shift: false, alt: false },
  volDown:  { key: 'arrowdown', ctrl: true, shift: false, alt: false },
  mute:     { key: 'm', ctrl: false, shift: false, alt: false },
  like:     null,
};

const KEY_LABELS = {
  space: 'Space', arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓',
  enter: 'Enter', tab: 'Tab', backspace: 'Backspace', delete: 'Delete',
  home: 'Home', end: 'End', pageup: 'PgUp', pagedown: 'PgDn', insert: 'Ins',
};

function keyLabel(k) {
  if (KEY_LABELS[k]) return KEY_LABELS[k];
  return k.length === 1 ? k.toUpperCase() : k;
}

function fmtHotkey(h) {
  if (!h || !h.key) return '未设置';
  const parts = [];
  if (h.ctrl) parts.push('Ctrl');
  if (h.alt) parts.push('Alt');
  if (h.shift) parts.push('Shift');
  parts.push(keyLabel(h.key));
  return parts.join(' + ');
}

function loadHotkeys() {
  try {
    const raw = JSON.parse(localStorage.getItem(HK_KEY) || '{}');
    const out = {};
    for (const d of HOTKEY_DEFS) {
      const h = raw[d.id] === undefined ? DEFAULT_HOTKEYS[d.id] : raw[d.id];
      // 结构不对（缺 key）就当未绑定，别让脏数据把按键分发搞挂
      out[d.id] = h && typeof h.key === 'string' && h.key ? h : null;
    }
    return out;
  } catch {
    return { ...DEFAULT_HOTKEYS };
  }
}

let hotkeys = loadHotkeys();

function saveHotkeys() {
  try {
    localStorage.setItem(HK_KEY, JSON.stringify(hotkeys));
  } catch {}
  syncGlobalHotkeys();
}

/* ---- 全局生效（应用在后台也能按） ---- */
// 主进程用 Electron 的 globalShortcut 注册成系统级快捷键。
// 纯按键（空格、字母）绝对不能全局注册——会抢掉整个系统的打字输入——
// 所以只提交带 Ctrl/Alt/Shift 的组合或 F1~F12。
const HK_GLOBAL_KEY = 'xy.hotkeysGlobal';

function globalEnabled() {
  try {
    return localStorage.getItem(HK_GLOBAL_KEY) !== '0';
  } catch {
    return true;
  }
}

function setGlobalEnabled(v) {
  try {
    localStorage.setItem(HK_GLOBAL_KEY, v ? '1' : '0');
  } catch {}
}

function syncGlobalHotkeys() {
  const bridge = window.xingyue;
  if (!bridge || typeof bridge.setGlobalHotkeys !== 'function') return; // 浏览器里没有桥
  const list = globalEnabled()
    ? HOTKEY_DEFS.map((d) => ({ h: hotkeys[d.id], action: d.id }))
        .filter(
          (x) =>
            x.h &&
            (x.h.ctrl || x.h.alt || x.h.shift || /^f([1-9]|1[0-2])$/.test(x.h.key))
        )
        .map((x) => ({ key: x.h.key, ctrl: x.h.ctrl, shift: x.h.shift, alt: x.h.alt, action: x.action }))
    : [];
  bridge
    .setGlobalHotkeys(list)
    .then((r) => {
      if (!r) return;
      // 主进程注册失败时会自动换一组修饰键重试。必须把实际生效的绑定写回设置，
      // 否则界面还显示旧组合、用户按了依旧没反应（后台快捷键"坏了"的根源）。
      // 这里直接写 localStorage，不走 saveHotkeys()，避免再次 sync 造成递归。
      if (r.fallback && r.fallback.length) {
        let changed = false;
        for (const f of r.fallback) {
          if (!f || !f.action || !f.binding) continue;
          hotkeys[f.action] = f.binding;
          changed = true;
        }
        if (changed) {
          try {
            localStorage.setItem(HK_KEY, JSON.stringify(hotkeys));
          } catch {}
          try {
            if (typeof renderSettings === 'function') renderSettings();
          } catch {}
          toast('后台快捷键已自动改用 ' +
            r.fallback.map((f) => fmtHotkey(f.binding)).join('、'));
        }
      }
      if (r.failed && r.failed.length) {
        toast(r.failed.length + ' 个全局快捷键注册失败，只在窗口内生效');
      }
    })
    .catch(() => {});
}

function bindingOfEvent(e) {
  let k = (e.key || '').toLowerCase();
  if (k === ' ') k = 'space';
  if (!k) return null;
  return { key: k, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey };
}

function sameBinding(a, b) {
  return (
    a && b && a.key === b.key &&
    !!a.ctrl === !!b.ctrl && !!a.shift === !!b.shift && !!a.alt === !!b.alt
  );
}

/** 当前按键命中了哪个动作（只在搜索框等输入框外调用） */
function matchHotkey(e) {
  const b = bindingOfEvent(e);
  if (!b) return null;
  for (const def of HOTKEY_DEFS) {
    if (hotkeys[def.id] && sameBinding(hotkeys[def.id], b)) return def.id;
  }
  return null;
}

let lastHotkeyRun = { id: null, t: 0 };

function runHotkey(id) {
  const now = Date.now();
  // 全局注册和窗口内 keydown 会同时命中同一个按键（窗口聚焦时两边都触发），
  // 350ms 内的同名动作只执行一次，否则按一次切歌会跳两首
  if (lastHotkeyRun.id === id && now - lastHotkeyRun.t < 350) {
    lastHotkeyRun.t = now;
    return;
  }
  lastHotkeyRun = { id, t: now };
  switch (id) {
    case 'toggle':
      $('#btn-play').click();
      break;
    case 'next':
      $('#btn-next').click();
      break;
    case 'prev':
      $('#btn-prev').click();
      break;
    case 'volUp':
      applyVolume(Math.round(audio.volume * 100 + 5) / 100, { muted: false });
      break;
    case 'volDown':
      applyVolume(Math.round(audio.volume * 100 - 5) / 100, { muted: false });
      break;
    case 'mute':
      toggleMute();
      break;
    case 'seekFwd':
      if (audio.src) seekTo(audio.currentTime + 10);
      break;
    case 'seekBack':
      if (audio.src) seekTo(audio.currentTime - 10);
      break;
    case 'like':
      if (state.current) toggleLike(state.current);
      else toast('当前没有在播放的歌');
      break;
  }
}

// 主进程的全局快捷键触发时走这里（preload 桥外面拿不到局部函数）
window.__runHotkey = runHotkey;

/* ---- 设置弹窗 ---- */
let hkCapturing = null; // 正在等待新按键的动作 id

function renderSettings() {
  const list = $('#hk-list');
  list.innerHTML = '';
  for (const def of HOTKEY_DEFS) {
    const h = hotkeys[def.id];
    // 同一键绑了多个动作就算冲突（正常流程会抢占，这里是兜底提示）
    const conflict =
      h &&
      HOTKEY_DEFS.some((d) => d.id !== def.id && hotkeys[d.id] && sameBinding(hotkeys[d.id], h));
    const row = document.createElement('div');
    row.className = 'hk-row';
    row.innerHTML = `
      <div class="hk-name">${def.name}${def.hint ? `<small>${def.hint}</small>` : ''}</div>
      <div style="display:flex;align-items:center;gap:6px">
        <button class="hk-key ${hkCapturing === def.id ? 'capturing' : ''} ${!h ? 'unset' : ''} ${
          conflict ? 'conflict' : ''
        }" data-hk="${def.id}" title="点击修改">
          ${hkCapturing === def.id ? '按下新按键…' : fmtHotkey(h)}
        </button>
        <button class="hk-clear" data-hk-clear="${def.id}" title="清除这个绑定">×</button>
      </div>`;
    list.appendChild(row);
  }
}

$('#btn-settings').addEventListener('click', () => {
  hkCapturing = null;
  $('#hk-global').checked = globalEnabled();
  renderSettings();
  // 一起听开关：弹窗打开时读服务端状态
  api('/api/listen')
    .then((r) => { const sw = $('#listen-switch'); if (sw && typeof r.on === 'boolean') sw.checked = r.on; })
    .catch(() => {});
  $('#modal-settings').classList.remove('hidden');
});

// 一起听总开关：关掉房间立即作废，朋友端打不开；开回来后重新建房间
on('#listen-switch', 'change', async (e) => {
  const on_ = e.target.checked;
  try {
    await api('/api/listen', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ on: on_ }),
    });
    toast(on_ ? '一起听已开启：朋友可以加入房间' : '一起听已关闭：房间链接立即失效');
  } catch (err) {
    toast('设置失败：' + err.message);
    e.target.checked = !on_;
  }
});

$('#hk-global').addEventListener('change', (e) => {
  setGlobalEnabled(e.target.checked);
  syncGlobalHotkeys();
  toast(e.target.checked ? '快捷键已在系统全局生效' : '快捷键只在窗口内生效');
});

$('#hk-reset').addEventListener('click', () => {
  hkCapturing = null;
  hotkeys = { ...DEFAULT_HOTKEYS };
  saveHotkeys();
  renderSettings();
  toast('已恢复默认快捷键');
});

$('#hk-list').addEventListener('click', (e) => {
  const cap = e.target.closest('[data-hk]');
  if (cap) {
    // 再点一下同一个就取消等待
    hkCapturing = hkCapturing === cap.dataset.hk ? null : cap.dataset.hk;
    renderSettings();
    return;
  }
  const clr = e.target.closest('[data-hk-clear]');
  if (clr) {
    hotkeys[clr.dataset.hkClear] = null;
    saveHotkeys();
    renderSettings();
  }
});

document.addEventListener('keydown', (e) => {
  const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);

  // 正在录快捷键：吞掉所有按键，Escape 取消，Backspace/Delete 清除绑定
  if (hkCapturing) {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      hkCapturing = null;
      renderSettings();
      return;
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      hotkeys[hkCapturing] = null;
      saveHotkeys();
      hkCapturing = null;
      renderSettings();
      return;
    }
    const b = bindingOfEvent(e);
    // 只按了修饰键（或 CapsLock 等）不算数，继续等主键
    if (!b || ['control', 'shift', 'alt', 'meta', 'capslock', 'tab'].includes(b.key)) return;
    // 新组合键如果已被别的动作占用，把那个动作腾出来
    for (const id of Object.keys(hotkeys)) {
      if (id !== hkCapturing && hotkeys[id] && sameBinding(hotkeys[id], b)) {
        const stolen = HOTKEY_DEFS.find((d) => d.id === id);
        hotkeys[id] = null;
        toast(`「${stolen ? stolen.name : id}」的 ${fmtHotkey(b)} 已让给当前动作`);
      }
    }
    hotkeys[hkCapturing] = b;
    saveHotkeys();
    hkCapturing = null;
    renderSettings();
    return;
  }

  if (e.key === 'Escape') {
    clearInterval(state.qrTimer);
    $$('.modal').forEach((m) => m.classList.add('hidden'));
    return;
  }

  // 媒体专用键不受自定义影响，始终可用
  if (e.key === 'MediaTrackNext') $('#btn-next').click();
  if (e.key === 'MediaTrackPrevious') $('#btn-prev').click();
  if (e.key === 'MediaPlayPause') $('#btn-play').click();

  // 自定义快捷键：输入框里只拦「纯按键」（会干扰打字）。
  // 带 Ctrl/Alt/Meta 的组合不拦 —— 应用启动 300ms 后会自动把焦点放进搜索框，
  // 一刀切 inInput return 会让这些组合在窗口内全部失效（只剩全局注册那条路）。
  if (inInput && !(e.ctrlKey || e.altKey || e.metaKey)) return;
  const act = matchHotkey(e);
  if (act) {
    e.preventDefault();
    runHotkey(act);
  }
});

/* ---------------- 启动 ---------------- */
loadStatus();
loadLikedKeys();
syncGlobalHotkeys(); // 启动就把快捷键注册到系统全局
restoreQueue();      // 重开不丢队列（只恢复，不自动播放）
setTimeout(() => $('#kw').focus(), 300);
