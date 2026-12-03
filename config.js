// @ts-check
/* 全局常量。
 *
 * 端口 / HOST 必须在 require 本文件之前写进 process.env：
 * Electron 的 startServer() 会先 findFreePort 再设 env，然后才 require server.js。
 */
const path = require('path');

const PORT = Number(process.env.PORT || 7788);
const HOST = process.env.MB_HOST || '127.0.0.1';
const PUBLIC = path.join(__dirname, 'public');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

/* 各类缓存时长 */
const CACHE_TTL = 4 * 60 * 1000; // 播放地址（B 站直链带 deadline）
const PL_TTL = 3 * 60 * 1000; // 单个歌单曲目
const PL_LIST_TTL = 60 * 1000; // 歌单列表
const LYRIC_TTL = 24 * 60 * 60 * 1000; // 歌词不会变

/* 分享 / 一起听转发给朋友统一用 192k：
 * 文件比无损小 4 倍，走公网隧道起播快得多；房主自己听不受影响。 */
const ROOM_QUALITY = 'higher';

module.exports = {
  PORT,
  HOST,
  PUBLIC,
  UA,
  MIME,
  CACHE_TTL,
  PL_TTL,
  PL_LIST_TTL,
  LYRIC_TTL,
  ROOM_QUALITY,
};
