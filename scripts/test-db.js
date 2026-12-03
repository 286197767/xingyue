/* 存储层自检：旧 JSON → SQLite 迁移 + CRUD。
 *
 *   node scripts/test-db.js
 *
 * 全程在系统临时目录里跑，不碰真实 data/。
 */
const os = require('os');
const fs = require('fs');
const path = require('path');

const DATA = path.join(os.tmpdir(), 'xy-db-test-' + Date.now());
process.env.MB_DATA_DIR = DATA;
fs.mkdirSync(DATA, { recursive: true });

let failed = 0;
function ok(name, cond, extra) {
  if (cond) console.log('  PASS  ' + name);
  else {
    failed += 1;
    console.log('  FAIL  ' + name + (extra !== undefined ? '  → ' + extra : ''));
  }
}

/* ---- 1. 造一份"旧版"数据，字段与真实 JSON 一致 ---- */
const now = Date.now();
fs.writeFileSync(
  path.join(DATA, 'cookies.json'),
  JSON.stringify({ qq: 'qm_keyst=abc; uin=123', netease: 'MUSIC_U=xyz' })
);
fs.writeFileSync(
  path.join(DATA, 'liked.json'),
  JSON.stringify([
    {
      src: 'qq',
      id: '001',
      name: '歌一',
      artists: '歌手一',
      artistId: '9',
      album: '专辑一',
      cover: 'http://x/1.jpg',
      duration: 200000,
      vip: true,
      likedAt: now - 5000,
    },
    {
      src: 'netease',
      id: '002',
      name: '歌二',
      artists: '歌手二',
      album: '专辑二',
      cover: '',
      duration: 180000,
      vip: false,
      likedAt: now,
    },
  ])
);
fs.writeFileSync(
  path.join(DATA, 'shares.json'),
  JSON.stringify([
    {
      token: 'abcdef123456',
      src: 'qq',
      id: '001',
      name: '歌一',
      artists: '歌手一',
      album: '专辑一',
      cover: '',
      createdAt: now,
      expiresAt: now + 86400000,
      plays: 3,
    },
  ])
);
fs.writeFileSync(path.join(DATA, 'listen.json'), JSON.stringify({ on: false }));
fs.writeFileSync(
  path.join(DATA, 'vip-state.json'),
  JSON.stringify({ qq: { id: 'u1', everVip: true, lastVip: false, at: 123 } })
);

/* ---- 2. 首次访问触发建库 + 迁移 ---- */
const db = require('../lib/db');

console.log('=== 1. 迁移：登录态 ===');
ok('qq cookie 迁移成功', db.cookies.get('qq') === 'qm_keyst=abc; uin=123', db.cookies.get('qq'));
ok('netease cookie 迁移成功', db.cookies.get('netease') === 'MUSIC_U=xyz');
ok('不存在的平台返回空串', db.cookies.get('bilibili') === '');

console.log('\n=== 2. 迁移：收藏 ===');
const lk = db.liked.list();
ok('收藏条数 = 2', lk.length === 2, lk.length);
ok('按收藏时间倒序（歌二在前）', lk[0] && lk[0].id === '002', lk[0] && lk[0].id);
ok('字段完整（name/artists/duration/vip）',
  lk.some((t) => t.name === '歌一' && t.artists === '歌手一' && t.duration === 200000 && t.vip === true));
ok('has 命中', db.liked.has('qq', '001') === true);
ok('has 未命中', db.liked.has('qq', 'nope') === false);

console.log('\n=== 3. 迁移：分享 ===');
const sh = db.shares.get('abcdef123456');
ok('分享能取到', !!sh);
ok('播放次数保留', sh && sh.plays === 3, sh && sh.plays);
ok('非法 token 返回 null', db.shares.get('../etc/passwd') === null);

console.log('\n=== 4. 迁移：KV（开关 / 会员历史）===');
ok('listen.on 迁移为 false', db.kv.get('listen').on === false);
ok('vip_state 迁移成功', db.kv.get('vip_state').qq.everVip === true);
ok('迁移标记已写入', !!db.kv.get('json_migrated'));

console.log('\n=== 5. 旧文件已改名，不再被读写 ===');
for (const f of ['cookies.json', 'liked.json', 'shares.json', 'listen.json', 'vip-state.json']) {
  ok(`${f} → *.imported`, fs.existsSync(path.join(DATA, f + '.imported')) && !fs.existsSync(path.join(DATA, f)));
}

console.log('\n=== 6. 迁移是幂等的（重复执行不重复插入）===');
const before = db.liked.list().length;
db.kv.del('json_migrated'); // 强行去掉标记，模拟"误删后再启动"
const db2 = require('../lib/db'); // 同一实例
ok('再次触发不报错', !!db2.getDb());
ok('收藏没有被重复插入', db2.liked.list().length === before, `${before} → ${db2.liked.list().length}`);

console.log('\n=== 7. CRUD ===');
ok('新增收藏返回 true', db.liked.add({ src: 'bilibili', id: 'BV1', name: '新歌', artists: 'UP', duration: 100000 }) === true);
ok('重复收藏返回 false', db.liked.add({ src: 'bilibili', id: 'BV1', name: '新歌' }) === false);
ok('删除收藏返回 true', db.liked.remove('bilibili', 'BV1') === true);
ok('删除不存在的返回 false', db.liked.remove('bilibili', 'BV1') === false);

const s1 = db.shares.create({ src: 'netease', id: '777', name: '分享测试', artists: 'X' });
ok('分享 token 长度 18', s1.token.length === 18, s1.token);
const s2 = db.shares.create({ src: 'netease', id: '777', name: '分享测试', artists: 'X' });
ok('同一首歌复用 token', s1.token === s2.token, `${s1.token} vs ${s2.token}`);
db.shares.bumpPlay(s1.token);
ok('播放次数自增', db.shares.get(s1.token).plays === 1, db.shares.get(s1.token).plays);

console.log('\n=== 8. SQL 注入防护（参数化查询）===');
db.liked.add({ src: "x'; DROP TABLE liked; --", id: 'evil', name: '注入测试' });
ok('表还在，恶意 src 只是普通数据', db.liked.list().length > 0);
db.liked.remove("x'; DROP TABLE liked; --", 'evil');

console.log('');
if (failed) {
  console.log(`结果：${failed} 项失败`);
  process.exit(1);
}
console.log('结果：全部通过');
db.close();
process.exit(0);
