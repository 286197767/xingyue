// @ts-check
/* 登录态（cookie）存取。
 *
 * 底层是 lib/db.js 的 SQLite。对外接口保持原样，调用方不用改：
 *   get(src) / set(src, cookie) / clear(src) / load() / parse(cookie)
 */
const db = require('./db');

function get(src) {
  return db.cookies.get(src);
}

function set(src, cookie) {
  db.cookies.set(src, cookie);
}

function clear(src) {
  db.cookies.clear(src);
}

/** 返回 { netease?, qq?, bilibili? } 全量 */
function load() {
  return db.cookies.all();
}

// 把 "a=1; b=2" 解析成对象
function parse(cookie = '') {
  const out = {};
  String(cookie)
    .split(';')
    .forEach((kv) => {
      const i = kv.indexOf('=');
      if (i > 0) out[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
    });
  return out;
}

module.exports = { get, set, clear, parse, load };
