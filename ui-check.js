// 界面自检脚本：用本机 Edge 打开页面，抓控制台错误并截图
// 用法: node ui-check.js [关键词] [源 all|netease|qq|bilibili]   （可用 MB_URL 指定服务地址）
const { chromium } = require('playwright-core');
const path = require('path');

const KW = process.argv[2] || '平凡之路';
const SRC = process.argv[3] || 'all';
const BASE = process.env.MB_URL || 'http://127.0.0.1:7788';

(async () => {
  const out = path.join(__dirname, 'data', 'ui.png');
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push('console: ' + m.text()));
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

  await page.goto(BASE, { waitUntil: 'networkidle' });

  // 切到指定音源
  await page.click(`#src-tabs button[data-src="${SRC}"]`);

  // 搜一首歌，验证渲染与接口
  await page.fill('#kw', KW);
  await page.click('#btn-search');
  await page.waitForSelector('.track', { timeout: 20000 });
  const rows = await page.$$eval('.track', (ns) => ns.length);
  await page
    .waitForFunction(() => [...document.querySelectorAll('.t-cover')].every((i) => i.complete), { timeout: 10000 })
    .catch(() => {});
  const firstTitle = await page.$eval('.track .t-name', (n) => n.textContent);
  const badges = await page.$$eval('.track .src-badge', (ns) => [...new Set(ns.map((n) => n.textContent))]);

  await page.screenshot({ path: out, fullPage: false });

  // 点第一首播放，等音频真跑起来
  await page.click('.track');
  await page.waitForTimeout(5000);
  const np = await page.$eval('#np-title', (n) => n.textContent);
  const npSrc = await page.$eval('#np-src', (n) => n.textContent);
  const audioSrc = await page.$eval('#audio', (a) => a.currentSrc || a.src);
  const dur = await page.$eval('#audio', (a) => a.duration);
  const cur = await page.$eval('#audio', (a) => a.currentTime);
  const paused = await page.$eval('#audio', (a) => a.paused);
  const lyricLines = await page.$$eval('#lyric .l-line', (ns) => ns.length);

  console.log(
    JSON.stringify(
      {
        rows,
        firstTitle,
        badges,
        np,
        npSrc,
        audioSrc: audioSrc.slice(0, 80),
        dur,
        cur,
        paused,
        lyricLines,
        errors,
      },
      null,
      2
    )
  );
  await browser.close();
})();
