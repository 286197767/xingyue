// @ts-check
/* 会员（VIP）状态判定。
 *
 * 要解决的问题：
 *   - QQ 音乐的绿钻会不定时失效，而且续费后 cookie 里的会员快照不会刷新，
 *     必须重新扫码才生效 —— 用户经常是「放着放着就播不了了」，却不知道为什么。
 *   - 网易云会员过期没有任何提示，只有等到播 VIP 歌失败时才发现。
 *
 * 平台接口本身给不了稳定的「到期时间」，所以这里用**状态变化**来判断：
 *   上次确认有会员（everVip=true）→ 现在没了 → 判定「已过期」，
 *   并且记住上次确认的时间，用户可以据此判断是不是刚过期。
 *
 * 历史状态落盘到 data/vip-state.json，重启不丢。
 */
const db = require('./db');

let hist = db.kv.get('vip_state', {}) || {};
let dirty = false;

function save() {
  if (!dirty) return;
  try {
    db.kv.set('vip_state', hist);
    dirty = false;
  } catch {
    /* 写不了不影响播放，下次再试 */
  }
}

/**
 * 给某个平台的 status 补上会员判定字段。
 *
 * 返回里新增：
 *   vipExpired  true = 曾经有会员、现在没了（或登录凭据失效）
 *   vipSince    上次确认有会员的时间（ms），0 表示从未确认过
 *   vipReason   'ok' | 'expired' | 'never' | 'key-expired' | 'not-logged' | 'unknown'
 *   vipHint     给前端直接展示的一句话（没有问题时为空串）
 */
function decorate(src, st) {
  if (!st || !st.logged) {
    return { ...(st || {}), vipExpired: false, vipSince: 0, vipReason: 'not-logged', vipHint: '' };
  }

  let prev = hist[src] || { everVip: false, at: 0, lastVip: false };
  const nowVip = !!st.vip;
  const keyExpired = st.vipReason === 'key-expired';
  const who = String(st.uid || st.uin || '');

  // 换了账号（uid/uin 变了）历史就作废，否则会拿别人的会员状态来判「过期」。
  // 注意要让 prev 指向新对象，不然下面读到的还是旧账号的 everVip。
  if (who && prev.id && prev.id !== who) {
    prev = { id: who, everVip: nowVip, lastVip: nowVip, at: nowVip ? Date.now() : 0 };
    hist[src] = prev;
    dirty = true;
  } else if (who && !prev.id) {
    prev.id = who;
    hist[src] = prev;
    dirty = true;
  }

  let reason = nowVip ? 'ok' : prev.everVip ? 'expired' : 'never';
  // 登录凭据失效优先于「过期」：这种情况只能重登，续费也没用
  if (!nowVip && keyExpired) reason = 'key-expired';

  // 只在状态发生翻转时写盘，避免每 5 分钟刷一次文件
  if (nowVip && !prev.lastVip) {
    hist[src] = { ...hist[src], everVip: true, lastVip: true, at: Date.now() };
    dirty = true;
  } else if (!nowVip && prev.lastVip) {
    hist[src] = { ...hist[src], lastVip: false, lastLostAt: Date.now() };
    dirty = true;
  } else if (!hist[src]) {
    hist[src] = { id: who, everVip: nowVip, lastVip: nowVip, at: nowVip ? Date.now() : 0 };
    dirty = true;
  }
  save();

  const label = { netease: '网易云', qq: 'QQ 音乐', bilibili: 'B 站' }[src] || src;
  let hint = '';
  if (reason === 'expired') hint = `${label}会员已失效，重新登录可恢复`;
  else if (reason === 'key-expired') hint = `${label}登录凭据已失效，需要重新扫码登录`;

  return {
    ...st,
    vipExpired: reason === 'expired' || reason === 'key-expired',
    vipSince: (hist[src] && hist[src].at) || 0,
    vipReason: reason,
    vipHint: hint,
  };
}

/* 调试/排查用：清空历史，下次判定会从「从未有会员」重新开始 */
function reset(src) {
  if (src) delete hist[src];
  else hist = {};
  dirty = true;
  save();
}

module.exports = { decorate, reset };
