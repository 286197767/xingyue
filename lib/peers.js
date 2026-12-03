// @ts-check
/* 局域网设备发现与身份识别。
 *
 * 设计前提：每台设备都跑一份完整的星月知音（同样的 server.js），
 * 互相通过 HTTP 认识，不引入 mDNS/bonjour 之类的额外依赖。
 *
 * 识别方式：任何一台机器访问 /api/device 都会返回一段带 app 标识的 JSON。
 * 扫描时只看这个标识，不看端口猜测，避免把别的服务当成同类。
 */
const os = require('os');
const crypto = require('crypto');
const db = require('./db');

const APP_TAG = 'xingyue';
const DEFAULT_PORT = Number(process.env.PORT || 7788);

/* ---------------- 本机身份 ---------------- */

function deviceId() {
  let id = db.kv.get('device_id');
  if (!id) {
    id = crypto.randomBytes(8).toString('hex');
    db.kv.set('device_id', id);
  }
  return String(id);
}

function deviceName() {
  const saved = db.kv.get('device_name');
  if (saved) return String(saved);
  // 默认用主机名，用户可以在界面上改
  try {
    return os.hostname() || '未命名设备';
  } catch {
    return '未命名设备';
  }
}

function setDeviceName(name) {
  const n = String(name || '').trim().slice(0, 32);
  if (!n) return deviceName();
  db.kv.set('device_name', n);
  return n;
}

/** 给别人看的身份卡 */
function identity() {
  let version = '';
  try {
    version = require('../package.json').version || '';
  } catch {}
  return {
    app: APP_TAG,
    id: deviceId(),
    name: deviceName(),
    platform: process.platform,
    version,
    port: DEFAULT_PORT,
  };
}

/* ---------------- 网段 ---------------- */

/** 虚拟网卡会拖慢扫描而且扫出来都是死地址，直接跳过 */
const SKIP_IF = /vmware|virtualbox|hyper-v|vethernet|loopback|tailscale|zerotier|docker|wsl|npcap|tap|tun|clash/i;

/** 返回形如 ['192.168.31'] 的前缀列表 */
function localSubnets() {
  const out = new Set();
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    if (SKIP_IF.test(name)) continue;
    for (const n of nets[name] || []) {
      if (n.family !== 'IPv4' || n.internal) continue;
      const p = String(n.address).split('.');
      if (p.length === 4) out.add(p.slice(0, 3).join('.'));
    }
  }
  return [...out];
}

/* ---------------- 探测 ---------------- */

/**
 * 问一台机器「你是谁」。
 * @param {string} host
 * @param {number} port
 * @param {number} timeoutMs
 * @returns {Promise<{id:string,name:string,platform:string,version:string}|null>}
 */
async function probe(host, port, timeoutMs = 400) {
  const url = `http://${host}:${port}/api/device`;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return null;
    const j = await r.json();
    if (!j || j.app !== APP_TAG || !j.id) return null;
    // 自己不算"别的设备"
    if (j.id === deviceId()) return null;
    return {
      id: String(j.id),
      name: String(j.name || ''),
      platform: String(j.platform || ''),
      version: String(j.version || ''),
    };
  } catch {
    return null;
  }
}

/**
 * 扫本机所在网段。并发 48，单点 400ms 超时，一个 C 段约 2 秒。
 * @param {{port?: number, timeout?: number, concurrency?: number}} [opts]
 */
async function scan(opts = {}) {
  const port = opts.port || DEFAULT_PORT;
  const timeout = opts.timeout || 400;
  const limit = opts.concurrency || 48;

  const targets = [];
  for (const prefix of localSubnets()) {
    for (let i = 1; i <= 254; i += 1) targets.push(`${prefix}.${i}`);
  }
  if (!targets.length) return [];

  const found = [];
  let cursor = 0;

  async function worker() {
    for (;;) {
      const i = cursor++;
      if (i >= targets.length) return;
      const host = targets[i];
      const info = await probe(host, port, timeout);
      if (info) found.push({ ...info, host, port });
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, targets.length) }, worker));

  // 记到「已知设备」里，下次启动先显示它们再后台刷新
  const peers = db.kv.get('peers', []) || [];
  const now = Date.now();
  for (const f of found) {
    const i = peers.findIndex((p) => p.id === f.id);
    const rec = { id: f.id, name: f.name, host: f.host, port: f.port, lastSeen: now };
    if (i >= 0) peers[i] = { ...peers[i], ...rec };
    else peers.push(rec);
  }
  db.kv.set('peers', peers);

  return found;
}

/** 已知设备（不含在线状态，在线状态要现探） */
function known() {
  return db.kv.get('peers', []) || [];
}

function addPeer(p) {
  if (!p || !p.id) return known();
  const peers = known();
  const i = peers.findIndex((x) => x.id === p.id);
  const rec = { id: String(p.id), name: String(p.name || ''), host: String(p.host), port: Number(p.port) || DEFAULT_PORT };
  if (i >= 0) peers[i] = { ...peers[i], ...rec };
  else peers.push(rec);
  db.kv.set('peers', peers);
  return peers;
}

function removePeer(id) {
  const peers = known().filter((p) => p.id !== id);
  db.kv.set('peers', peers);
  return peers;
}

/**
 * 已知设备 + 实时状态。
 * @param {{timeout?: number}} [opts]
 */
async function listPeers(opts = {}) {
  const timeout = opts.timeout || 600;
  const peers = known();
  return Promise.all(
    peers.map(async (p) => {
      const info = await probe(p.host, p.port, timeout);
      let now = null;
      if (info) {
        try {
          const r = await fetch(`http://${p.host}:${p.port}/api/nowplaying`, {
            signal: AbortSignal.timeout(timeout),
          });
          if (r.ok) now = await r.json();
        } catch {}
      }
      return { ...p, online: !!info, name: (info && info.name) || p.name, now };
    })
  );
}

module.exports = {
  APP_TAG,
  DEFAULT_PORT,
  identity,
  deviceId,
  deviceName,
  setDeviceName,
  localSubnets,
  probe,
  scan,
  known,
  addPeer,
  removePeer,
  listPeers,
};
