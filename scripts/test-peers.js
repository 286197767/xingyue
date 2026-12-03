/* 多设备流转的端到端测试。
 *
 *   node scripts/test-peers.js
 *
 * 起两个独立实例（不同端口、不同数据目录 → 不同 device_id），
 * 模拟「两台机器」：A 把正在播的歌交给 B，B 应该从那一秒接着播，A 应该停下。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const NODE = process.execPath;

const A_PORT = 7801;
const B_PORT = 7802;
const A_DIR = path.join(os.tmpdir(), 'xy-peer-a-' + Date.now());
const B_DIR = path.join(os.tmpdir(), 'xy-peer-b-' + Date.now());

let failed = 0;
function ok(name, cond, extra) {
  if (cond) console.log('  PASS  ' + name);
  else {
    failed += 1;
    console.log('  FAIL  ' + name + (extra !== undefined ? '  → ' + extra : ''));
  }
}

function start(port, sharePort, dir) {
  fs.mkdirSync(dir, { recursive: true });
  return spawn(NODE, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      MB_HOST: '127.0.0.1',
      MB_DATA_DIR: dir,
      MB_SHARE_PORT: String(sharePort),
    },
    stdio: 'ignore',
  });
}

async function waitFor(port) {
  for (let i = 0; i < 60; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/device`, { signal: AbortSignal.timeout(500) });
      if (r.ok) return await r.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`实例 ${port} 没起来`);
}

async function get(port, p) {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { signal: AbortSignal.timeout(8000) });
  return r.json();
}
async function post(port, p, body) {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(15000),
  });
  return r.json();
}

(async () => {
  console.log('=== 0. 起两台实例 ===');
  const a = start(A_PORT, 7811, A_DIR);
  const b = start(B_PORT, 7812, B_DIR);

  const cleanup = () => {
    try { a.kill(); } catch {}
    try { b.kill(); } catch {}
  };

  try {
    const ia = await waitFor(A_PORT);
    const ib = await waitFor(B_PORT);
    ok('A 起来了', !!ia.id);
    ok('B 起来了', !!ib.id);
    ok('两台的 device_id 不同', ia.id !== ib.id, ia.id + ' vs ' + ib.id);

    console.log('\n=== 1. A 认识 B（手动添加，走 probe）===');
    const add = await post(A_PORT, '/api/peers', { host: '127.0.0.1', port: B_PORT });
    ok('添加成功', add.ok === true, JSON.stringify(add));
    ok('返回的是 B 的身份', add.peer && add.peer.id === ib.id, add.peer && add.peer.id);

    console.log('\n=== 2. A 有了设备列表 ===');
    const list = await get(A_PORT, '/api/peers');
    const row = (list.peers || []).find((p) => p.id === ib.id);
    ok('列表里有 B', !!row);
    ok('B 显示在线', row && row.online === true);

    console.log('\n=== 3. A 正在播一首歌（第 42 秒）===');
    await post(A_PORT, '/api/player/event', {
      type: 'play',
      pos: 42,
      track: {
        src: 'qq',
        id: 'test-song-1',
        name: '流转测试',
        artists: '测试歌手',
        album: '测试专辑',
        duration: 200, // player 内部是秒
      },
    });
    const sa = await get(A_PORT, '/api/nowplaying');
    ok('A 在播', sa.playing === true && sa.title === '流转测试');
    ok('A 的位置 ≈42', Math.abs(sa.position - 42) < 3, sa.position);

    console.log('\n=== 4. 流转：A 把歌交给 B ===');
    const h = await post(A_PORT, '/api/handoff', { to: ib.id });
    ok('流转返回成功', h.ok === true, JSON.stringify(h));

    console.log('\n=== 5. B 应该接着播 ===');
    const sb = await get(B_PORT, '/api/nowplaying');
    ok('B 拿到了歌名', sb.title === '流转测试', sb.title);
    ok('B 拿到了歌手', sb.artists === '测试歌手', sb.artists);
    ok('B 的位置 ≈ 42~50 秒', sb.position > 40 && sb.position < 56, sb.position);
    ok('B 的时长是秒不是毫秒', sb.duration > 190 && sb.duration < 210, sb.duration);

    console.log('\n=== 6. A 应该停下来 ===');
    const sa2 = await get(A_PORT, '/api/nowplaying');
    ok('A 已暂停', sa2.playing === false, sa2.playing);

    console.log('\n=== 7. 跟随接口 ===');
    const f1 = await post(A_PORT, '/api/follow', { peerId: ib.id, on: true });
    ok('开始跟随', f1.following === true && f1.peerId === ib.id, JSON.stringify(f1));
    const f2 = await post(A_PORT, '/api/follow', { on: false });
    ok('取消跟随', f2.following === false);

    console.log('\n=== 8. 不认识的设备 ===');
    const bad = await post(A_PORT, '/api/handoff', { to: 'nope' });
    ok('拒绝未知设备', bad.ok === false, JSON.stringify(bad));

    console.log('\n=== 9. 自扫描不应把自己当成设备 ===');
    const scan = await post(A_PORT, '/api/peers/scan', {});
    const self = (scan.peers || []).find((p) => p.id === ia.id);
    ok('结果里没有自己', !self);
  } finally {
    cleanup();
  }

  console.log('');
  if (failed) {
    console.log(`结果：${failed} 项失败`);
    process.exit(1);
  }
  console.log('结果：全部通过');
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
