// @ts-check
/* 分享 / 一起听路由。 */
const share = require('../lib/share');
const tunnel = require('../lib/tunnel');
const room = require('../lib/room');
const { bestLanIP } = require('../lib/util');

module.exports = {
  /* 生成单曲分享链接 */
  'POST /api/share': async (q, body) => {
    const t = body.track || body;
    if (!t || !t.src || !t.id) return { ok: false, error: '缺少歌曲信息' };
    const item = share.create({
      src: t.src,
      id: String(t.id),
      name: t.name || '',
      artists: t.artists || '',
      album: t.album || '',
      cover: t.cover || '',
    });
    // 局域网地址：同一个 WiFi 直接用，不走隧道也不卡
    const lan = bestLanIP();
    const lanUrl = lan
      ? `http://${lan}:${tunnel.SHARE_PORT}/s/${item.token}`
      : `http://127.0.0.1:${tunnel.SHARE_PORT}/s/${item.token}`;
    let url = '';
    let tunnelErr = '';
    try {
      const base = await tunnel.ensure();
      if (base) url = base + '/s/' + item.token;
      else tunnelErr = tunnel.current().err || '隧道未就绪';
    } catch (e) {
      tunnelErr = e.message;
    }
    return { ok: true, token: item.token, url, lanUrl, tunnelErr, expiresAt: item.expiresAt };
  },
  'GET /api/share/status': async () => tunnel.current(),
  'GET /api/share/list': async () => ({ items: share.list() }),

  /* 一起听：建房间（默认复用当前房间，点一次拿到的链接是稳定的） */
  'POST /api/room': async (q, body) => {
    if (!room.getListenOn()) return { ok: false, error: '一起听已关闭：右上角「设置」里可以打开' };
    const fresh = !!(body && body.fresh);
    const { room: r, reused } = room.createRoom(fresh);
    const lan = bestLanIP();
    const lanUrl = `http://${lan}:${tunnel.SHARE_PORT}/room/${r.code}`;
    let url = '';
    let tunnelErr = '';
    try {
      const base = await tunnel.ensure();
      if (base) url = base + '/room/' + r.code;
      else tunnelErr = tunnel.current().err || '隧道未就绪';
    } catch (e) {
      tunnelErr = e.message;
    }
    return { ok: true, code: r.code, url, lanUrl, tunnelErr, reused };
  },
  'GET /api/room/current': async () => {
    const r = room.currentRoom();
    return r ? { ok: true, code: r.code } : { ok: false };
  },

  // 一起听总开关
  'GET /api/listen': async () => ({ on: room.getListenOn() }),
  'POST /api/listen': async (q, body) => {
    const on = body && body.on !== undefined ? !!body.on : !room.getListenOn();
    room.setListenOn(on);
    return { ok: true, on };
  },
};
