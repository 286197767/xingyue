// @ts-check
/* 分享链接。
 *
 * 每个链接就是一个随机 token，绑定一首歌（src + id）。
 * 朋友打开 /s/<token> 就能听 —— 音频由本机服务端用自己的账号取流再转发，
 * 所以他不需要登录，也不需要 VIP。
 *
 * 底层是 lib/db.js 的 SQLite（表 shares），默认 7 天过期。
 * 同一首歌还有效的分享会复用旧 token，避免列表里全是重复项。
 */
const db = require('./db');

const TTL = 7 * 24 * 3600 * 1000;

function create(track) {
  return db.shares.create(track);
}

function get(token) {
  return db.shares.get(token);
}

function list() {
  return db.shares.list();
}

function remove(token) {
  return db.shares.remove(token);
}

function bumpPlay(token) {
  db.shares.bumpPlay(token);
}

/** 清掉过期项；启动时和定时各跑一次 */
function prune() {
  return db.shares.prune();
}

module.exports = { create, get, list, remove, bumpPlay, prune, TTL };
