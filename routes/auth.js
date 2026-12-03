// @ts-check
/* 登录相关路由：二维码扫码 / cookie 导入 / 登出 / 三平台登录态。 */
const QRCode = require('qrcode');
const { netease, qq, bilibili, clearPlaylistCache } = require('../lib/sources');
const qqlogin = require('../lib/qqlogin');
const store = require('../lib/store');
const { extractCookie } = require('../lib/util');
const { saveCookie } = require('../lib/auth');
const vip = require('../lib/vip');

module.exports = {
  'GET /api/status': async () => {
    const [ne, q, bi] = await Promise.all([
      netease.status().catch((e) => ({ logged: false, error: e.message })),
      qq.status().catch((e) => ({ logged: false, error: e.message })),
      bilibili.status().catch((e) => ({ logged: false, error: e.message })),
    ]);
    return {
      netease: vip.decorate('netease', ne),
      qq: vip.decorate('qq', q),
      bilibili: vip.decorate('bilibili', bi),
    };
  },

  // 强制刷新会员状态：用户续费后 / 重新登录后点「重新检测」走这里。
  // QQ 的探测结果有 10 分钟缓存，必须清掉才会真的重新去要一次链接。
  'POST /api/vip/check': async (q, body) => {
    const src = String((body && body.src) || q.src || '');
    if (!['netease', 'qq', 'bilibili'].includes(src)) {
      return { ok: false, error: 'src 只能是 netease / qq / bilibili' };
    }
    if (src === 'qq') qq.clearVipCache();
    const st =
      src === 'netease'
        ? await netease.status()
        : src === 'qq'
          ? await qq.status()
          : await bilibili.status();
    return { ok: true, status: vip.decorate(src, st) };
  },

  'GET /api/login/netease/qr': async () => {
    const { key, url } = await netease.qrNew();
    const dataUrl = await QRCode.toDataURL(url, {
      margin: 1,
      width: 240,
      color: { dark: '#1a1a1a', light: '#ffffff' },
    });
    return { key, qr: dataUrl };
  },
  'GET /api/login/netease/qr/poll': async (q) => {
    if (!q.key) return { status: 'wait' };
    return netease.qrPoll(q.key);
  },

  'GET /api/login/qq/qr': async () => qqlogin.start(),
  'GET /api/login/qq/qr/poll': async (q) => qqlogin.poll(q.sid),

  'GET /api/login/bilibili/qr': async () => {
    const { key, url } = await bilibili.qrGenerate();
    const dataUrl = await QRCode.toDataURL(url, {
      margin: 1,
      width: 240,
      color: { dark: '#1a1a1a', light: '#ffffff' },
    });
    return { key, qr: dataUrl };
  },
  'GET /api/login/bilibili/qr/poll': async (q) => bilibili.qrPoll(q.key),

  'POST /api/login/cookie': async (q, body) => {
    const src = body.src;
    const cookie = extractCookie(body.cookie);
    return await saveCookie(src, cookie);
  },
  // 控制台/脚本直接投递原始 cookie 文本（支持从别的域 fetch 过来）
  'POST /api/cookie-raw': async (q, body) => {
    const src = ['netease', 'qq', 'bilibili'].includes(q.src) ? q.src : 'qq';
    const cookie = extractCookie(body.raw || body.cookie || '');
    return await saveCookie(src, cookie);
  },
  'POST /api/logout': async (q, body) => {
    store.clear(body.src);
    clearPlaylistCache();
    return { ok: true };
  },
};
