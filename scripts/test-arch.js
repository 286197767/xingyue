/* 架构自检：起一个干净的后端实例（临时端口 + 临时数据目录），
 * 跑一遍播放状态机的关键路径，然后退出。
 *
 * 完全不碰正在运行的星月知音：
 *   - 端口 17799 / 17789，不是 7788 / 7789
 *   - MB_DATA_DIR 指向系统临时目录，不会写真实 cookies/liked
 *
 *   node scripts/test-arch.js
 */
const os = require('os');
const path = require('path');

const PORT = 17799;
const SHARE_PORT = 17789;
const DATA = path.join(os.tmpdir(), 'xy-arch-test-' + Date.now());

process.env.PORT = String(PORT);
process.env.MB_HOST = '127.0.0.1';
process.env.MB_DATA_DIR = DATA;
process.env.MB_SHARE_PORT = String(SHARE_PORT);

let failed = 0;
function ok(name, cond, extra) {
  if (cond) {
    console.log('  PASS  ' + name);
  } else {
    failed += 1;
    console.log('  FAIL  ' + name + (extra ? '  → ' + extra : ''));
  }
}

async function get(p) {
  const r = await fetch(`http://127.0.0.1:${PORT}${p}`);
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function post(p, body) {
  const r = await fetch(`http://127.0.0.1:${PORT}${p}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

(async () => {
  console.log('=== 1. 路由表启动自检 ===');
  const { build } = require('../routes');
  try {
    const routes = build();
    const n = Object.keys(routes).length;
    ok(`路由表校验通过（${n} 个端点）`, n >= 30);
  } catch (e) {
    ok('路由表校验通过', false, e.message);
  }

  require('../server.js');
  await new Promise((r) => setTimeout(r, 900));

  console.log('\n=== 2. 初始状态 ===');
  let s = await get('/api/nowplaying');
  ok('GET /api/nowplaying 200', s.status === 200);
  ok('初始未播放', s.body && s.body.playing === false, JSON.stringify(s.body));

  console.log('\n=== 3. 新接口：play 事件带曲目 ===');
  let p = await post('/api/player/event', {
    type: 'play',
    pos: 10,
    track: {
      src: 'netease',
      id: '123',
      name: '测试曲',
      artists: '测试歌手',
      album: '专辑',
      cover: 'http://x/y.jpg',
      duration: 200,
    },
  });
  ok('play 事件 200', p.status === 200);
  ok('playing=true', p.body && p.body.playing === true);
  ok('位置≈10', p.body && Math.abs(p.body.position - 10) < 1.5, String(p.body && p.body.position));
  ok('曲目已写入', p.body && p.body.title === '测试曲');

  console.log('\n=== 4. 服务端自己推算进度（关键：不靠前端每秒上报）===');
  await new Promise((r) => setTimeout(r, 2100));
  s = await get('/api/nowplaying');
  ok(
    '2 秒后位置≈12',
    s.body && s.body.position > 11 && s.body.position < 14,
    String(s.body && s.body.position)
  );

  console.log('\n=== 5. pause 后位置冻结 ===');
  p = await post('/api/player/event', { type: 'pause', pos: 12 });
  ok('pause 后 playing=false', p.body && p.body.playing === false);
  const posAtPause = p.body.position;
  await new Promise((r) => setTimeout(r, 1200));
  s = await get('/api/nowplaying');
  ok(
    '暂停后位置不动',
    Math.abs(s.body.position - posAtPause) < 0.5,
    `${posAtPause} → ${s.body.position}`
  );

  console.log('\n=== 6. 旧格式兼容（没重启的安装版前端仍能用）===');
  p = await post('/api/nowplaying', {
    playing: true,
    title: '老前端',
    artists: '旧接口',
    src: 'qq',
    id: '999',
    duration: 100,
    position: 5,
    volume: 55,
    muted: true,
  });
  ok('POST /api/nowplaying 返回 200', p.status === 200);
  s = await get('/api/nowplaying');
  ok('旧格式切歌生效', s.body.title === '老前端', s.body.title);
  ok('旧格式音量生效', s.body.volume === 55, String(s.body.volume));
  ok('旧格式静音生效', s.body.muted === true);

  console.log('\n=== 7. seq 递增（前端可据此判断要不要刷新）===');
  const a = (await get('/api/player')).body.seq;
  await post('/api/player/event', { type: 'seek', pos: 50 });
  const b = (await get('/api/player')).body.seq;
  ok('seq 递增', b > a, `${a} → ${b}`);

  console.log('\n=== 7.5 会员状态判定（lib/vip.js）===');
  const vip = require('../lib/vip');
  vip.reset();
  const v1 = vip.decorate('qq', { logged: true, vip: true, uin: '10001' });
  ok('有效会员 → ok', v1.vipReason === 'ok' && v1.vipExpired === false);
  const v2 = vip.decorate('qq', { logged: true, vip: false, uin: '10001', vipReason: 'no-vip' });
  ok('原本有会员、现在没了 → expired', v2.vipReason === 'expired' && v2.vipExpired === true);
  ok('过期时给出提示文案', !!v2.vipHint, String(v2.vipHint));
  const v3 = vip.decorate('qq', { logged: true, vip: false, uin: '10001', vipReason: 'key-expired' });
  ok('登录凭据失效优先于过期 → key-expired', v3.vipReason === 'key-expired');
  vip.reset();
  const v4 = vip.decorate('qq', { logged: true, vip: false, uin: '20002' });
  ok('从未有会员 → never', v4.vipReason === 'never');
  vip.reset();
  vip.decorate('qq', { logged: true, vip: true, uin: '10001' });
  const v5 = vip.decorate('qq', { logged: true, vip: false, uin: '99999' });
  ok('换账号不误判为过期', v5.vipReason === 'never', v5.vipReason);
  vip.reset();
  const v6 = vip.decorate('netease', { logged: false });
  ok('未登录不发过期提示', v6.vipExpired === false && v6.vipReason === 'not-logged');

  const st2 = await get('/api/status');
  ok(
    '/api/status 带会员判定字段',
    st2.body && 'vipExpired' in st2.body.netease && 'vipReason' in st2.body.qq
  );
  const badVip = await post('/api/vip/check', { src: 'xxx' });
  ok('/api/vip/check 拒绝未知 src', badVip.body && badVip.body.ok === false);

  console.log('\n=== 7.6 duration 补齐（play 早于 loadedmetadata）===');
  await post('/api/player/event', {
    type: 'play',
    pos: 0,
    track: { src: 'qq', id: 'meta-1', name: '元数据测试', duration: 0 },
  });
  let sm = await get('/api/nowplaying');
  ok('play 时 duration=0 也能播', sm.body && sm.body.playing === true);
  ok('此时 duration 是 0', sm.body && sm.body.duration === 0, String(sm.body && sm.body.duration));
  await new Promise((r) => setTimeout(r, 400));
  await post('/api/player/event', { type: 'meta', duration: 255.5 });
  sm = await get('/api/nowplaying');
  ok('meta 事件补齐 duration', sm.body && Math.abs(sm.body.duration - 255.5) < 0.1, String(sm.body && sm.body.duration));
  ok('补齐时位置没被重置', sm.body && sm.body.position >= 0.3, String(sm.body && sm.body.position));
  ok('曲目没被改掉', sm.body && sm.body.title === '元数据测试');

  console.log('\n=== 7.7 歌词清洗（lib/lrc.js）===');
  const { cleanLrcText } = require('../lib/lrc');
  const rawLrc = [
    '[ti:测试]',
    '[00:00.00]歌名 - 歌手',
    '[00:00.15]词：某某',
    '[00:00.30]曲：某某',
    '[00:00.45]制作人：某某',
    '[00:01.00]第一句真正的歌词',
    '[00:04.00]第二句真正的歌词',
  ].join('\n');
  const cleanedLrc = cleanLrcText(rawLrc);
  ok('洗掉了开头的署名', !cleanedLrc.includes('词：某某') && !cleanedLrc.includes('制作人'));
  ok('保留了首句真歌词', cleanedLrc.includes('第一句真正的歌词'));
  ok('中段歌词完整', cleanedLrc.includes('第二句真正的歌词'));
  const plain = '[00:01.00]第一句\n[00:04.00]第二句';
  ok('没有署名时原样返回', cleanLrcText(plain) === plain);

  console.log('\n=== 8. 路由表防错 ===');
  const nf = await get('/api/nope');
  ok('未知 /api 端点返回 404', nf.status === 404, String(nf.status));

  console.log('\n=== 9. 静态页与分享服务 ===');
  const home = await fetch(`http://127.0.0.1:${PORT}/`);
  ok('首页 200', home.status === 200, String(home.status));
  const sh = await fetch(`http://127.0.0.1:${SHARE_PORT}/s/abcdef`);
  ok('分享服务在监听（未知 token → 410）', sh.status === 410, String(sh.status));

  console.log('');
  if (failed) {
    console.log(`结果：${failed} 项失败`);
    process.exit(1);
  }
  console.log('结果：全部通过');
  process.exit(0);
})().catch((e) => {
  console.error('测试脚本异常：', e);
  process.exit(2);
});

setTimeout(() => {
  console.log('超时退出');
  process.exit(3);
}, 25000).unref();
