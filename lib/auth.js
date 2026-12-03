// @ts-check
/* 登录态写入：校验 cookie 里有没有关键键，再让对应平台自检一次。 */
const store = require('./store');
const netease = require('./netease');
const qq = require('./qq');
const bilibili = require('./bilibili');

async function saveCookie(src, cookie) {
  if (!['netease', 'qq', 'bilibili'].includes(src)) return { ok: false, error: '未知来源' };
  if (!cookie) return { ok: false, error: 'cookie 为空' };
  if (src === 'qq' && !/(qm_keyst|qqmusic_key)/.test(cookie)) {
    const keys = cookie
      .split(';')
      .map((p) => p.split('=')[0].trim())
      .filter(Boolean)
      .slice(0, 12)
      .join(', ');
    return {
      ok: false,
      error: `cookie 里没有 qm_keyst（只看到: ${keys || '无'}）。请在已登录的 y.qq.com 页面取请求头里的完整 Cookie`,
    };
  }
  if (src === 'netease' && !/MUSIC_U/.test(cookie)) {
    return { ok: false, error: '网易云 cookie 里没有 MUSIC_U，请确认从已登录的 music.163.com 复制' };
  }
  if (src === 'bilibili' && !/SESSDATA/.test(cookie)) {
    return { ok: false, error: 'B站 cookie 里没有 SESSDATA，请确认从已登录的 bilibili.com 复制' };
  }
  store.set(src, cookie);
  const st =
    src === 'netease'
      ? await netease.status()
      : src === 'bilibili'
        ? await bilibili.status()
        : await qq.status();
  if (!st.logged) {
    store.clear(src);
    return { ok: false, error: st.error || '登录态校验失败，cookie 可能已过期' };
  }
  return { ok: true, account: st };
}

module.exports = { saveCookie };
