// @ts-check
/* 异常落盘。
 *
 * GUI 模式下 stdout/stderr 不可见，异常必须写文件，否则「应用突然消失」
 * 永远查不到原因。日志固定写到 %TEMP%\xingyue-error.log。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ERROR_LOG = path.join(os.tmpdir(), 'xingyue-error.log');

function logFatal(tag, detail) {
  const line = `${new Date().toISOString()} [${tag}] ${detail}\n`;
  try {
    fs.appendFileSync(ERROR_LOG, line);
  } catch {}
  try {
    console.error('[xingyue]', tag, detail);
  } catch {}
}

module.exports = { logFatal, ERROR_LOG };
