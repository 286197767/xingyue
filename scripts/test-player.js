/* public/player.js 的单元测试。
 *
 * 用一个假的 audio 元素在 vm 里跑，不需要浏览器、不需要服务端。
 *   node scripts/test-player.js
 *
 * 覆盖的是「事件转发」这一层 —— 它最容易在重构时悄悄坏掉，
 * 而且坏了之后表现是「进度不动」「播完不切歌」，很难从界面看出来。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let failed = 0;
function ok(name, cond, extra) {
  if (cond) console.log('  PASS  ' + name);
  else {
    failed += 1;
    console.log('  FAIL  ' + name + (extra !== undefined ? '  → ' + extra : ''));
  }
}

/* ---- 假的 <audio> ---- */
function makeAudio() {
  const handlers = new Map();
  return {
    volume: 0.8,
    muted: false,
    paused: true,
    ended: false,
    currentTime: 0,
    duration: NaN,
    src: '',
    error: null,
    addEventListener(type, fn) {
      if (!handlers.has(type)) handlers.set(type, []);
      handlers.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const a = handlers.get(type);
      if (!a) return;
      const i = a.indexOf(fn);
      if (i >= 0) a.splice(i, 1);
    },
    fire(type) {
      for (const fn of (handlers.get(type) || []).slice()) fn();
    },
    play() {
      this.paused = false;
      this.fire('play');
      return Promise.resolve();
    },
    pause() {
      this.paused = true;
      this.fire('pause');
    },
  };
}

/* ---- 加载 player.js ---- */
const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'player.js'), 'utf8');
const sandbox = { window: {}, console: { warn() {}, log() {} }, isFinite, Number, Math };
vm.createContext(sandbox);
vm.runInContext(code, sandbox);
const createPlayer = sandbox.window.createPlayer;

console.log('=== 1. 构造与 API ===');
ok('createPlayer 存在', typeof createPlayer === 'function');
try {
  createPlayer(null);
  ok('不传元素应抛错', false);
} catch {
  ok('不传元素应抛错', true);
}

const el = makeAudio();
const p = createPlayer(el);
for (const k of ['on', 'off', 'setSrc', 'play', 'pause', 'toggle', 'seek', 'setVolume', 'state', 'dispose']) {
  ok(`API 有 ${k}`, typeof p[k] === 'function');
}

console.log('\n=== 2. 事件转发 ===');
const got = [];
for (const t of ['play', 'pause', 'seek', 'ended', 'meta', 'error', 'volume', 'buffering', 'time']) {
  p.on(t, (payload) => got.push({ t, payload }));
}

el.play();
ok('play 被转发', got.some((x) => x.t === 'play'), JSON.stringify(got.map((x) => x.t)));

el.currentTime = 12.5;
el.fire('seeked');
const seekEv = got.filter((x) => x.t === 'seek').pop();
ok('seeked → seek 且带位置', seekEv && seekEv.payload.pos === 12.5, seekEv && seekEv.payload.pos);

el.duration = 240;
el.fire('loadedmetadata');
const metaEv = got.filter((x) => x.t === 'meta').pop();
ok('loadedmetadata → meta 带时长', metaEv && Math.abs(metaEv.payload.duration - 240) < 0.01, metaEv && metaEv.payload.duration);

console.log('\n=== 3. 播放结束的语义 ===');
const before = got.length;
el.ended = true;
el.pause();
const pauseEv = got.slice(before).find((x) => x.t === 'pause');
ok('播完的 pause 仍会发（界面要复位图标）', !!pauseEv);
ok('并带 ended=true 标记', pauseEv && pauseEv.payload.ended === true, pauseEv && pauseEv.payload.ended);
el.fire('ended');
ok('ended 被转发', got.some((x) => x.t === 'ended'));

console.log('\n=== 4. durationchange 去重 ===');
el.ended = false;
const metaCount = () => got.filter((x) => x.t === 'meta').length;
const c0 = metaCount();
el.duration = 240.2;
el.fire('durationchange');
ok('变化 <0.5 秒不发', metaCount() === c0, `${c0} → ${metaCount()}`);
el.duration = 200;
el.fire('durationchange');
ok('变化明显才发', metaCount() === c0 + 1, `${c0} → ${metaCount()}`);

console.log('\n=== 5. error 噪音过滤 ===');
const errCount = () => got.filter((x) => x.t === 'error').length;
const e0 = errCount();
el.src = '';
el.fire('error');
ok('没有 src 的 error 不发', errCount() === e0);
el.src = '/api/stream?u=x';
el.error = { code: 4, message: 'MEDIA_ELEMENT_ERROR' };
el.fire('error');
ok('有 src 才发', errCount() === e0 + 1);

console.log('\n=== 6. setSrc 重置状态 ===');
el.duration = 240;
el.currentTime = 100;
p.setSrc('/api/stream?u=new');
const st = p.state();
ok('duration 归零', st.duration === 0, st.duration);
ok('position 归零', st.position === 0, st.position);
ok('ready 归 false', st.ready === false);

console.log('\n=== 7. seek 边界 ===');
el.duration = 200;
ok('负数夹到 0', p.seek(-5) === 0, p.seek(-5));
ok('超过时长夹到时长', p.seek(9999) === 200, p.seek(9999));
ok('NaN 当 0', p.seek('abc') === 0, p.seek('abc'));

console.log('\n=== 8. setVolume 夹紧 ===');
ok('超过 1 夹到 1', p.setVolume(1.8).volume === 1);
ok('负数夹到 0', p.setVolume(-0.3).volume === 0);
ok('正常值透传', Math.abs(p.setVolume(0.42).volume - 0.42) < 1e-6);
ok('muted 可一起设', p.setVolume(0.5, true).muted === true);

console.log('\n=== 9. 监听器隔离 ===');
let after = 0;
p.on('play', () => {
  throw new Error('故意炸');
});
p.on('play', () => {
  after += 1;
});
el.paused = true;
el.play();
ok('一个监听器抛异常不影响其它', after === 1, after);

console.log('\n=== 10. off / dispose ===');
let n = 0;
const fn = () => {
  n += 1;
};
const un = p.on('play', fn);
el.play();
const n1 = n;
un();
el.play();
ok('off 之后不再触发', n === n1, `${n1} → ${n}`);
p.dispose();
ok('dispose 后不抛错', true);

console.log('');
if (failed) {
  console.log(`结果：${failed} 项失败`);
  process.exit(1);
}
console.log('结果：全部通过');
process.exit(0);
