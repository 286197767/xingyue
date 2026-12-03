/* 分享落地页
 *
 * 朋友打开 /s/<token> 看到的页面：封面 + 歌名 + 进度条 + 歌词。
 * 音频走 /s/<token>/audio（本机服务用自己的账号取流转发），所以他不用登录。
 * 整页自带样式和脚本，不依赖主应用任何资源。
 */
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderPage(share) {
  const t = share.token;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<title>${esc(share.name)} - ${esc(share.artists)}</title>
<style>
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body { margin: 0; height: 100%; }
  body {
    font-family: -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif;
    color: #eef1f7;
    background: radial-gradient(120% 90% at 50% 0%, #2b3350 0%, #151a2b 45%, #0c0f18 100%);
    display: flex; flex-direction: column; align-items: center;
    min-height: 100%; padding: 28px 18px 34px;
  }
  .card { width: 100%; max-width: 420px; display: flex; flex-direction: column; align-items: center; }
  .cover {
    width: 78vw; max-width: 320px; aspect-ratio: 1/1; border-radius: 22px; overflow: hidden;
    background: linear-gradient(160deg, #39406b, #1b2135);
    box-shadow: 0 24px 60px rgba(0,0,0,.45), 0 2px 0 rgba(255,255,255,.06) inset;
    display: flex; align-items: center; justify-content: center;
    animation: rise .5s ease both;
  }
  .cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .cover .ph { font-size: 64px; opacity: .35; }
  .meta { text-align: center; margin: 22px 0 6px; width: 100%; }
  .name { font-size: 21px; font-weight: 650; letter-spacing: .3px; line-height: 1.35; }
  .artist { margin-top: 6px; font-size: 13px; color: #93a0b8; }
  .bar-wrap { width: 100%; margin-top: 22px; }
  .bar { position: relative; height: 4px; border-radius: 4px; background: rgba(255,255,255,.14); cursor: pointer; }
  .bar .fill { position: absolute; inset: 0 auto 0 0; width: 0; border-radius: 4px; background: linear-gradient(90deg,#7aa2ff,#b98cff); }
  .bar .dot { position: absolute; top: 50%; width: 11px; height: 11px; margin: -5.5px 0 0 -5.5px; border-radius: 50%; background: #fff; box-shadow: 0 0 12px rgba(140,160,255,.9); left: 0; }
  .times { display: flex; justify-content: space-between; font-size: 11.5px; color: #8e9bb2; margin-top: 8px; }
  .controls { display: flex; align-items: center; gap: 26px; margin-top: 18px; }
  .btn {
    border: none; cursor: pointer; color: #eef1f7; background: rgba(255,255,255,.08);
    width: 46px; height: 46px; border-radius: 50%; display: flex; align-items: center; justify-content: center;
    transition: .18s;
  }
  .btn:hover { background: rgba(255,255,255,.14); }
  .btn.play { width: 64px; height: 64px; background: linear-gradient(135deg,#7aa2ff,#b98cff); color: #0f1220; box-shadow: 0 12px 30px rgba(122,162,255,.35); }
  .btn.play:hover { filter: brightness(1.06); }
  .btn svg { width: 22px; height: 22px; fill: currentColor; }
  .btn.play svg { width: 28px; height: 28px; }
  .lyric {
    position: relative; /* 关键：让行元素的 offsetTop 相对这里算，滚动定位才准 */
    width: 100%; margin-top: 26px; max-height: 34vh; overflow-y: auto; text-align: center;
    mask-image: linear-gradient(180deg, transparent, #000 12%, #000 88%, transparent);
    -webkit-mask-image: linear-gradient(180deg, transparent, #000 12%, #000 88%, transparent);
    scroll-behavior: smooth;
    -webkit-overflow-scrolling: touch;
  }
  .lyric .l { font-size: 14px; line-height: 2; color: #5d677d; transition: .2s; padding: 2px 8px; word-break: break-word; }
  .lyric .l.cur { color: #fff; font-weight: 600; font-size: 15px; text-shadow: 0 0 18px rgba(150,170,255,.55); background: linear-gradient(90deg, rgba(120,140,255,.16), rgba(120,140,255,0)); border-radius: 6px; }
  .foot { margin-top: 26px; font-size: 11px; color: #5c6880; text-align: center; line-height: 1.7; }
  .foot b { color: #8ea0c4; font-weight: 600; }
  .err { color: #ff9a9a; font-size: 13px; margin-top: 14px; display: none; }
  @keyframes rise { from { opacity: 0; transform: translateY(10px) scale(.98); } to { opacity: 1; transform: none; } }
</style>
</head>
<body>
<div class="card">
  <div class="cover" id="cover">
    ${share.cover ? `<img src="/s/${t}/cover" alt="">` : '<span class="ph">♪</span>'}
  </div>
  <div class="meta">
    <div class="name">${esc(share.name || '未知歌曲')}</div>
    <div class="artist">${esc(share.artists || '')}${share.album ? ' · ' + esc(share.album) : ''}</div>
  </div>
  <div class="bar-wrap">
    <div class="bar" id="bar"><div class="fill" id="fill"></div><div class="dot" id="dot"></div></div>
    <div class="times"><span id="tcur">0:00</span><span id="tdur">0:00</span></div>
  </div>
  <div class="controls">
    <button class="btn" id="back" title="后退 10 秒">
      <svg viewBox="0 0 24 24"><path d="M11 5V2L6 6l5 4V7a5 5 0 1 1-5 5H4a7 7 0 1 0 7-7z"/></svg>
    </button>
    <button class="btn play" id="play" title="播放/暂停">
      <svg id="icoPlay" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
    </button>
    <button class="btn" id="fwd" title="前进 10 秒">
      <svg viewBox="0 0 24 24"><path d="M13 5V2l5 4-5 4V7a5 5 0 1 0 5 5h2a7 7 0 1 1-7-7z"/></svg>
    </button>
  </div>
  <div class="lyric" id="lyric"></div>
  <div class="err" id="err"></div>
  <div class="foot">由 <b>星月知音</b> 分享 · 链接 7 天内有效<br>朋友点开就能听，不用登录</div>
</div>
<audio id="audio" preload="metadata" src="/s/${t}/audio"></audio>
<script>
(function () {
  var audio = document.getElementById('audio');
  var bar = document.getElementById('bar'), fill = document.getElementById('fill'), dot = document.getElementById('dot');
  var tcur = document.getElementById('tcur'), tdur = document.getElementById('tdur');
  var playBtn = document.getElementById('play');
  var lyricBox = document.getElementById('lyric');
  var err = document.getElementById('err');
  var lines = [];

  function fmt(s) {
    if (!isFinite(s)) s = 0;
    var m = Math.floor(s / 60), x = Math.floor(s % 60);
    return m + ':' + (x < 10 ? '0' : '') + x;
  }
  function setPlayIcon(playing) {
    playBtn.innerHTML = playing
      ? '<svg viewBox="0 0 24 24"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>'
      : '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
  }
  playBtn.onclick = function () {
    if (audio.paused) audio.play().catch(function (e) { showErr('播放失败：' + e.message); });
    else audio.pause();
  };
  document.getElementById('back').onclick = function () { audio.currentTime = Math.max(0, audio.currentTime - 10); };
  document.getElementById('fwd').onclick = function () { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 10); };
  bar.onclick = function (e) {
    var r = bar.getBoundingClientRect();
    var p = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    if (audio.duration) audio.currentTime = p * audio.duration;
  };
  audio.addEventListener('play', function () { setPlayIcon(true); });
  audio.addEventListener('pause', function () { setPlayIcon(false); });
  audio.addEventListener('loadedmetadata', function () { tdur.textContent = fmt(audio.duration); });
  audio.addEventListener('metadatavloadede', function () {});
  audio.addEventListener('error', function () {
    setTimeout(function () {
      if (audio.error) showErr('音频加载失败（' + (audio.error.code || '?') + '），可能是链接过期或音源失效');
    }, 800);
  });
  function showErr(msg) { err.style.display = 'block'; err.textContent = msg; }

  function tick() {
    if (audio.duration) {
      var p = audio.currentTime / audio.duration;
      fill.style.width = (p * 100) + '%';
      dot.style.left = (p * 100) + '%';
      tcur.textContent = fmt(audio.currentTime);
    }
    if (lines.length) {
      var cur = -1;
      for (var i = 0; i < lines.length; i++) {
        if (lines[i].t <= audio.currentTime * 1000) cur = i; else break;
      }
      if (cur !== tick.last) {
        tick.last = cur;
        for (var j = 0; j < lines.length; j++) lines[j].el.classList.toggle('cur', j === cur);
        if (cur >= 0) {
          var el = lines[cur].el;
          lyricBox.scrollTo({ top: el.offsetTop - lyricBox.clientHeight / 2 + el.clientHeight / 2, behavior: 'smooth' });
        }
      }
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  fetch('/s/${t}/lyric').then(function (r) { return r.json(); }).then(function (d) {
    if (!d || !d.lrc) return;
    var out = [];
    d.lrc.split('\\n').forEach(function (raw) {
      var m = raw.match(/\\[(\\d+):(\\d+(?:\\.\\d+)?)\\](.*)/);
      if (!m) return;
      var text = m[3].trim();
      if (!text || text === '//') return;
      out.push({ t: (parseInt(m[1], 10) * 60 + parseFloat(m[2])) * 1000, text: text });
    });
    out.sort(function (a, b) { return a.t - b.t; });
    lines = out.map(function (l) {
      var el = document.createElement('div');
      el.className = 'l';
      el.textContent = l.text;
      lyricBox.appendChild(el);
      return { t: l.t, el: el };
    });
  }).catch(function () {});
})();
</script>
</body>
</html>`;
}

module.exports = { renderPage };

/* 一起听房间页
 * 朋友打开 /room/<code>：
 * - 房主切歌 → 自动跟着切到新歌，但从头开始听，能完整听完；
 * - 进度/暂停都归朋友自己，房主暂停不影响朋友；
 * - 想跟房主同一秒时点 ⟲ 对齐（一次性，之后继续自己听）。
 */
function renderRoomPage(code, hostName) {
  const who = esc(hostName || '房主');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<title>一起听 · ${who}</title>
<style>
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body { margin: 0; height: 100%; }
  body {
    font-family: -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif;
    color: #eef1f7; background: radial-gradient(120% 90% at 50% 0%, #23324f 0%, #141b2c 45%, #0b0e16 100%);
    display: flex; flex-direction: column; align-items: center; min-height: 100%; padding: 26px 18px 30px;
  }
  .card { width: 100%; max-width: 420px; display: flex; flex-direction: column; align-items: center; }
  .live { display: flex; align-items: center; gap: 7px; font-size: 12px; color: #8ea0c4; text-align: center; max-width: 100%; }
  .live .dot { width: 7px; height: 7px; border-radius: 50%; background: #4ade80; box-shadow: 0 0 10px #4ade80; animation: pulse 1.6s infinite; flex: none; }
  .live.off .dot { background: #f87171; box-shadow: 0 0 10px #f87171; animation: none; }
  @keyframes pulse { 50% { opacity: .35; } }
  .cover {
    width: 76vw; max-width: 300px; aspect-ratio: 1/1; border-radius: 22px; overflow: hidden; margin-top: 22px;
    background: linear-gradient(160deg, #2b3555, #171d30); box-shadow: 0 24px 60px rgba(0,0,0,.5);
    display: flex; align-items: center; justify-content: center;
  }
  .cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .cover .ph { font-size: 60px; opacity: .3; }
  .name { margin-top: 20px; font-size: 20px; font-weight: 650; text-align: center; line-height: 1.35; }
  .artist { margin-top: 6px; font-size: 13px; color: #93a0b8; text-align: center; }
  .bar { position: relative; width: 100%; height: 4px; border-radius: 4px; background: rgba(255,255,255,.13); margin-top: 22px; cursor: pointer; }
  .bar .fill { position: absolute; inset: 0 auto 0 0; width: 0; border-radius: 4px; background: linear-gradient(90deg,#7aa2ff,#b98cff); }
  .bar .dot { position: absolute; top: 50%; width: 11px; height: 11px; margin: -5.5px 0 0 -5.5px; border-radius: 50%; background: #fff; box-shadow: 0 0 12px rgba(140,160,255,.9); }
  .times { display: flex; justify-content: space-between; width: 100%; font-size: 11.5px; color: #8e9bb2; margin-top: 8px; }
  .controls { display: flex; gap: 26px; margin-top: 18px; }
  .offer {
    display: none; align-items: center; gap: 10px; margin-top: 18px; max-width: 100%;
    background: rgba(122,162,255,.14); border: 1px solid rgba(122,162,255,.35); border-radius: 12px;
    padding: 9px 12px; font-size: 12.5px; color: #c4d2f2;
  }
  .offer.show { display: flex; }
  .offer .txt { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .offer button {
    flex: none; border: none; cursor: pointer; border-radius: 8px; padding: 6px 12px;
    background: linear-gradient(135deg,#7aa2ff,#b98cff); color: #10131f; font-size: 12.5px; font-weight: 600;
  }
  .btn { border: none; cursor: pointer; color: #eef1f7; background: rgba(255,255,255,.08); width: 46px; height: 46px; border-radius: 50%; display: flex; align-items: center; justify-content: center; }
  .btn.play { width: 64px; height: 64px; background: linear-gradient(135deg,#7aa2ff,#b98cff); color: #0f1220; }
  .btn svg { width: 22px; height: 22px; fill: currentColor; }
  .btn.play svg { width: 28px; height: 28px; }
  .lyric {
    position: relative;
    width: 100%; margin-top: 24px; max-height: 32vh; overflow-y: auto; text-align: center;
    mask-image: linear-gradient(180deg, transparent, #000 12%, #000 88%, transparent);
    -webkit-mask-image: linear-gradient(180deg, transparent, #000 12%, #000 88%, transparent); scroll-behavior: smooth;
    -webkit-overflow-scrolling: touch;
  }
  .lyric .l { font-size: 14px; line-height: 2; color: #5d677d; transition: .2s; padding: 2px 8px; word-break: break-word; }
  .lyric .l.cur { color: #fff; font-weight: 600; font-size: 15px; text-shadow: 0 0 18px rgba(150,170,255,.55); background: linear-gradient(90deg, rgba(120,140,255,.16), rgba(120,140,255,0)); border-radius: 6px; }
  .hint { margin-top: 20px; font-size: 11px; color: #5c6880; text-align: center; line-height: 1.7; }
  .hint b { color: #8ea0c4; }
</style>
</head>
<body>
<div class="card">
  <div class="live" id="live"><span class="dot"></span><span id="livetxt">正在连接…</span></div>
  <div class="cover" id="cover"><span class="ph">♪</span></div>
  <div class="name" id="name">等待房主播放…</div>
  <div class="artist" id="artist"></div>
  <div class="bar" id="bar"><div class="fill" id="fill"></div><div class="dot" id="dot"></div></div>
  <div class="times"><span id="tcur">0:00</span><span id="tdur">0:00</span></div>
  <div class="controls">
    <button class="btn" id="align" title="对齐到房主进度">
      <svg viewBox="0 0 24 24"><path d="M12 5V1L7 6l5 5V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7z"/></svg>
    </button>
    <button class="btn play" id="play" title="播放/暂停">
      <svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
    </button>
    <button class="btn" id="vol" title="静音/取消">
      <svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9H4zm12.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4z"/></svg>
    </button>
  </div>
  <div class="offer" id="offer"><span class="txt" id="offer-txt"></span><button id="offer-go" type="button">切过去听</button></div>
  <div class="lyric" id="lyric"></div>
  <div class="hint">这首歌你可以<b>完整听完</b>：进度、暂停都归你，<b>${who}</b>切歌不会打断你<br>想跟 TA 听新歌时点上面的提示；想同一秒时点 ⟲ 对齐</div>
</div>
<audio id="audio" preload="metadata"></audio>
<script>
(function () {
  var CODE = '${code}';
  var audio = document.getElementById('audio');
  var el = {
    live: document.getElementById('live'), livetxt: document.getElementById('livetxt'),
    cover: document.getElementById('cover'), name: document.getElementById('name'), artist: document.getElementById('artist'),
    fill: document.getElementById('fill'), dot: document.getElementById('dot'), bar: document.getElementById('bar'),
    tcur: document.getElementById('tcur'), tdur: document.getElementById('tdur'),
    play: document.getElementById('play'), lyric: document.getElementById('lyric'), align: document.getElementById('align'),
    offer: document.getElementById('offer'), offerTxt: document.getElementById('offer-txt'), offerGo: document.getElementById('offer-go')
  };
  var curKey = '', last = null, pendingAlign = false, gestureHinted = false, lines = [];

  function fmt(s) { if (!isFinite(s)) s = 0; var m = Math.floor(s / 60), x = Math.floor(s % 60); return m + ':' + (x < 10 ? '0' : '') + x; }
  function keyOf(st) { return (st.src || '') + ':' + (st.id || ''); }
  function icon(playing) {
    el.play.innerHTML = playing
      ? '<svg viewBox="0 0 24 24"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>'
      : '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
  }

  // iOS/部分手机浏览器禁止无手势自动播：提示先点一下播放键
  function hintGesture() {
    if (gestureHinted) return;
    gestureHinted = true;
    el.livetxt.textContent = '点一下 ⏵ 开始听（手机浏览器的规定）';
  }

  el.play.onclick = function () { if (audio.paused) audio.play().catch(function(){}); else audio.pause(); };
  document.getElementById('vol').onclick = function () { audio.muted = !audio.muted; };
  el.bar.onclick = function (e) {
    if (!audio.duration) return;
    var r = el.bar.getBoundingClientRect();
    audio.currentTime = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * audio.duration;
  };
  // 对齐：一次性，跳到房主此刻的进度，之后继续自己听
  el.align.onclick = function () { alignOnce(); };

  function alignOnce() {
    if (!last) return;
    var want = (last.pos || 0) + (last.playing ? (Date.now() - last.ts) / 1000 : 0);
    if (audio.readyState < 1) { pendingAlign = true; return; }
    try { audio.currentTime = Math.max(0, want); } catch (e) {}
  }
  audio.addEventListener('loadedmetadata', function () {
    el.tdur.textContent = fmt(audio.duration);
    if (pendingAlign) { pendingAlign = false; alignOnce(); }
  });

  function renderSong(st) {
    el.name.textContent = st.title || '…';
    el.artist.textContent = (st.artists || '') + (st.album ? ' · ' + st.album : '');
    var want = st.cover ? '<img src="/room/' + CODE + '/cover?k=' + encodeURIComponent(st.id) + '" alt="">' : '<span class="ph">♪</span>';
    if (el.cover.dataset.key !== (st.cover || '')) { el.cover.dataset.key = st.cover || ''; el.cover.innerHTML = want; }
  }

  function switchSong(st) {
    curKey = keyOf(st);
    renderSong(st);
    audio.src = '/room/' + CODE + '/audio?k=' + encodeURIComponent(st.id);
    audio.load();
    loadLyric();
    var p = audio.play();
    if (p && p.catch) p.catch(function () { hintGesture(); });
  }

  function renderHost(st) {
    var txt = st.live
      ? ('已连接 · ' + (st.host || '房主') + ' 正在听《' + (st.title || '…') + '》')
      : ((st.host || '房主') + ' 暂时离线，不影响你继续听');
    if (el.livetxt.textContent !== txt) el.livetxt.textContent = txt;
    el.live.className = 'live' + (st.live ? '' : ' off');
  }

  function applyState(st) {
    if (!st) return;
    last = st;
    renderHost(st);
    if (!st.title || !st.id) return;
    if (!curKey) {
      // 第一次进房间：把正在放的这首从头完整放给朋友
      switchSong(st);
    } else if (keyOf(st) !== curKey) {
      // 房主切歌了：不打断！只挂一条提示，听完这首再说
      el.offerTxt.textContent = (st.host || '房主') + '切到了《' + (st.title || '新歌') + '》';
      el.offer.classList.add('show');
    } else {
      // 房主又切回朋友正在听的这首：提示可以撤了
      el.offer.classList.remove('show');
    }
  }

  // 点「切过去听」：立刻换到房主现在的歌（从头放）
  el.offerGo.onclick = function () {
    el.offer.classList.remove('show');
    if (last && last.id) switchSong(last);
  };

  // 这首听完：自动接着放房主此刻在听的那首（一样从头开始）
  audio.addEventListener('ended', function () {
    if (last && last.id) switchSong(last);
  });

  function loadLyric() {
    lines.forEach(function (l) { l.el.remove(); });
    lines = [];
    fetch('/room/' + CODE + '/lyric?k=' + encodeURIComponent(curKey)).then(function (r) { return r.json(); }).then(function (d) {
      if (!d || !d.lrc) return;
      d.lrc.split('\\n').forEach(function (raw) {
        var m = raw.match(/\\[(\\d+):(\\d+(?:\\.\\d+)?)\\](.*)/);
        if (!m) return;
        var text = m[3].trim();
        if (!text) return;
        var node = document.createElement('div');
        node.className = 'l';
        node.textContent = text;
        el.lyric.appendChild(node);
        lines.push({ t: (parseInt(m[1], 10) * 60 + parseFloat(m[2])) * 1000, el: node });
      });
      lines.sort(function (a, b) { return a.t - b.t; });
    }).catch(function(){});
  }

  function poll() {
    fetch('/room/' + CODE + '/state', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (st) { applyState(st); })
      .catch(function () {
        if (el.livetxt.textContent.indexOf('连接断了') < 0) el.livetxt.textContent = '连接断了，正在重试…（不影响你继续听）';
        el.live.className = 'live off';
      });
  }
  poll();
  setInterval(poll, 3000);

  function tick() {
    if (audio.duration) {
      var p = audio.currentTime / audio.duration;
      el.fill.style.width = (p * 100) + '%';
      el.dot.style.left = (p * 100) + '%';
      el.tcur.textContent = fmt(audio.currentTime);
    }
    if (lines.length) {
      var cur = -1;
      for (var i = 0; i < lines.length; i++) { if (lines[i].t <= audio.currentTime * 1000) cur = i; else break; }
      if (cur !== tick.last) {
        tick.last = cur;
        for (var j = 0; j < lines.length; j++) lines[j].el.classList.toggle('cur', j === cur);
        if (cur >= 0) {
          var node = lines[cur].el;
          el.lyric.scrollTo({ top: node.offsetTop - el.lyric.clientHeight / 2 + node.clientHeight / 2, behavior: 'smooth' });
        }
      }
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  audio.addEventListener('play', function () { icon(true); });
  audio.addEventListener('pause', function () { icon(false); });
})();
</script>
</body>
</html>`;
}

module.exports = { renderPage, renderRoomPage };
