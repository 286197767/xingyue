// @ts-check
/* 「我喜欢」本地库。
 *
 * 三个平台的歌都能收进来；平台原生收藏成功与否都先记在本地，
 * 这样即使用户没登录 / 接口受限，也不会丢掉收藏动作。
 *
 * 底层是 lib/db.js 的 SQLite（表 liked），按 liked_at 倒序。
 */
const db = require('./db');

const keyOf = (t) => `${t.src}:${t.id}`;

/** 最近收藏的排前面 */
function list() {
  return db.liked.list();
}

function has(src, id) {
  return db.liked.has(src, id);
}

/** @returns {boolean} 真的新增了才返回 true（已收藏返回 false） */
function add(track) {
  return db.liked.add(track);
}

function remove(src, id) {
  return db.liked.remove(src, id);
}

function count() {
  return db.liked.count();
}

module.exports = { list, has, add, remove, keyOf, count };
