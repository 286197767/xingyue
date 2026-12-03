// 临时排查脚本：打开页面 -> 点 QQ 账号卡的「扫码登录」-> 截图
// 用法: node scripts/check-qq-qr.js [baseUrl]
const { chromium } = require('playwright-core');
const path = require('path');

const BASE = process.argv[2] || 'http://127.0.0.1:7799';

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const logs = [];
  page.on('console', (m) => logs.push(m.type() + ': ' + m.text()));
  page.on('pageerror', (e) => logs.push('pageerror: ' + e.message));

  await page.goto(BASE, { waitUntil: 'networkidle' });

  // 直接调用 openQr('qq')（前端函数在全局作用域）
  await page.evaluate(() => (typeof openQr === 'function' ? openQr('qq') : null));
  await page.waitForTimeout(2500);

  const info = await page.evaluate(() => {
    const img = document.querySelector('#qr-box img');
    const box = document.querySelector('#qr-box');
    return {
      hasImg: !!img,
      imgSrcPrefix: img ? String(img.src).slice(0, 60) : '',
      imgSrcLen: img ? String(img.src).length : 0,
      naturalWidth: img ? img.naturalWidth : 0,
      naturalHeight: img ? img.naturalHeight : 0,
      complete: img ? img.complete : null,
      boxText: box ? box.textContent.trim().slice(0, 80) : '',
      state: (document.querySelector('#qr-state') || {}).textContent || '',
    };
  });

  console.log(JSON.stringify(info, null, 2));
  console.log('--- console ---');
  console.log(logs.slice(-8).join('\n') || '(none)');

  const out = path.join(__dirname, '..', 'data', 'qq-qr-check.png');
  await page.screenshot({ path: out });
  console.log('shot -> ' + out);

  await browser.close();
})().catch((e) => {
  console.error('FAIL', e.message);
  process.exit(1);
});
