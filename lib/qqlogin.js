// QQ 音乐扫码登录（ptlogin2 + QQ互联 授权协议）
// 流程: xlogin(pt_login_sig) -> ptqrshow(qrsig) -> 轮询 ptqrlogin -> check_sig
//       -> graph.qq.com/oauth2.0/authorize(拿code) -> y.qq.com 回调(种下 qm_keyst/uin)

const QRCode = require('qrcode');
const store = require('./store');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

// 简易 cookie jar：{ name: { value, domain } }
class Jar {
  constructor() {
    this.map = {};
  }
  absorb(url, setCookies) {
    const host = new URL(url).hostname;
    setCookies.forEach((c) => {
      const first = c.split(';')[0];
      const i = first.indexOf('=');
      if (i <= 0) return;
      const name = first.slice(0, i).trim();
      const value = first.slice(i + 1).trim();
      // 空值不覆盖已有的有效值：部分响应会下发 p_skey= 之类空占位，会把登录态冲掉
      if (!value && this.map[name] && this.map[name].value) return;
      let domain = '';
      const dm = c.match(/domain=([^\s;]+)/i);
      if (dm) domain = dm[1].replace(/^\./, '');
      else domain = host;
      this.map[name] = { value, domain };
    });
  }
  headerFor(url) {
    const host = new URL(url).hostname;
    return Object.entries(this.map)
      .filter(([k, v]) => host === v.domain || host.endsWith('.' + v.domain) || v.domain === 'qq.com')
      .map(([k, v]) => `${k}=${v.value}`)
      .join('; ');
  }
  toFlatCookie() {
    return Object.entries(this.map)
      .map(([k, v]) => `${k}=${v.value}`)
      .join('; ');
  }
}

function hash33(str) {
  let e = 0;
  for (let i = 0; i < str.length; i++) {
    e += (e << 5) + str.charCodeAt(i);
    e &= 0x7fffffff;
  }
  return e;
}

// 手动逐跳跟随重定向：自动跟随会丢掉中间响应的 Set-Cookie，
// 而 check_sig 正是靠 302 才种下 p_skey/uin 的。
async function rawReq(url, jar, { maxHops = 10, referer, method = 'GET', body } = {}) {
  let current = url;
  let ref = referer || 'https://y.qq.com/';
  let methodNow = method;
  let bodyNow = body;
  for (let hop = 0; hop <= maxHops; hop++) {
    const res = await fetch(current, {
      method: methodNow,
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
      headers: {
        'User-Agent': UA,
        Referer: ref,
        ...(bodyNow ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        ...(jar ? { Cookie: jar.headerFor(current) } : {}),
      },
      ...(bodyNow ? { body: bodyNow } : {}),
    });
    if (jar) {
      const sc = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
      if (sc.length) jar.absorb(current, sc);
    }
    const loc = res.headers.get('location');
    const isRedirect = res.status >= 300 && res.status < 400;
    if (isRedirect && loc) {
      await res.arrayBuffer().catch(() => {}); // 释放连接
      current = new URL(loc, current).href;
      ref = new URL(current).origin + '/';
      methodNow = 'GET'; // 302 后按规范转 GET
      bodyNow = undefined;
      continue;
    }
    return {
      status: res.status,
      url: current,
      headers: res.headers,
      text: () => res.text(),
      arrayBuffer: () => res.arrayBuffer(),
    };
  }
  throw new Error('重定向次数过多: ' + url.slice(0, 80));
}

// 网络层偶发超时/连接失败自动重试：Node 的 fetch 直连腾讯，偶尔会 Connect Timeout，
// 扫码登录这种多步流程里一步挂掉整个就失败，用户体感就是「扫了没反应」。
const NET_RETRY_RE = /fetch failed|timeout|timed out|abort|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|socket hang up|other side closed/i;

async function req(url, jar, opts = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await rawReq(url, jar, opts);
    } catch (e) {
      lastErr = e;
      const code = String((e && e.cause && e.cause.code) || (e && e.code) || '');
      if (!NET_RETRY_RE.test(code + ' ' + (e && e.message) + ' ' + ((e && e.cause && e.cause.message) || ''))) throw e;
      if (attempt < 3) await new Promise((r) => setTimeout(r, 600 * attempt));
    }
  }
  throw new Error('网络连接失败（QQ 登录服务器连接超时），请重试；反复失败时检查一下代理/VPN 是否干扰了直连');
}

function get(url, jar, opts = {}) {
  return req(url, jar, opts);
}

const APPID = '716027609';
const DAID = '383';
const THIRD_AID = '100497308';
// QQ音乐网页版 QQ 登录的回跳地址（login_type=2 = QQ，1 = 微信）
const YQQ_REDIRECT =
  'https://y.qq.com/portal/wx_redirect.html?login_type=2&surl=' +
  encodeURIComponent('https://y.qq.com/');

// 登录会话：每次生成二维码一个，用 sid 隔离，避免多标签/重复生成互相覆盖
const sessions = new Map();

async function start() {
  const jar = new Jar();

  // 1) 登录框 -> pt_login_sig
  await get(
    'https://xui.ptlogin2.qq.com/cgi-bin/xlogin?' +
      new URLSearchParams({
        appid: APPID,
        daid: DAID,
        style: '33',
        login_text: '授权并登录',
        hide_title_bar: '1',
        hide_border: '1',
        target: 'self',
        s_url: YQQ_REDIRECT,
        pt_3rd_aid: THIRD_AID,
        pt_feedback_link: 'https://support.qq.com/products/77942?customInfo=.appid100497308',
      }),
    jar
  );

  // 2) 二维码 -> qrsig
  const qrRes = await get(
    'https://ssl.ptlogin2.qq.com/ptqrshow?' +
      new URLSearchParams({
        appid: APPID,
        e: '2',
        l: 'M',
        s: '3',
        d: '72',
        v: '4',
        t: String(Math.random()),
        daid: DAID,
        pt_3rd_aid: THIRD_AID,
      }),
    jar
  );
  const buf = Buffer.from(await qrRes.arrayBuffer());
  if (!jar.map.qrsig) throw new Error('未获取到 qrsig，QQ 登录协议可能已变更');

  // ptqrshow 返回二维码图片本体，按响应头给真实 MIME（腾讯现在返回的是 PNG，
  // 早期是 JPEG；写死成 jpeg 会让部分环境渲染失败）
  const mime = ((qrRes.headers.get('content-type') || 'image/png').split(';')[0] || 'image/png').trim();
  const img = `data:${mime};base64,` + buf.toString('base64');
  const sid = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  // 只保留最近 5 个会话
  if (sessions.size > 5) sessions.delete(sessions.keys().next().value);
  sessions.set(sid, { jar, qrsig: jar.map.qrsig.value, createdAt: Date.now() });
  return { sid, qr: img };
}

async function poll(sid) {
  const session = sessions.get(sid);
  if (!session) return { status: 'expired' };
  // 二维码有效期约几分钟，超时提示刷新
  if (Date.now() - session.createdAt > 6 * 60 * 1000) {
    sessions.delete(sid);
    return { status: 'expired' };
  }

  const ts = Date.now();
  const url =
    'https://ssl.ptlogin2.qq.com/ptqrlogin?' +
    new URLSearchParams({
      u1: 'https://graph.qq.com/oauth2.0/login_jump',
      ptqrtoken: String(hash33(session.qrsig)),
      ptredirect: '0',
      h: '1',
      t: '1',
      g: '1',
      from_ui: '1',
      ptlang: '2052',
      action: `0-0-${ts}`,
      js_ver: '20102616',
      js_type: '1',
      login_sig: session.jar.map.pt_login_sig ? session.jar.map.pt_login_sig.value : '',
      pt_uistyle: '40',
      aid: APPID,
      daid: DAID,
      pt_3rd_aid: THIRD_AID,
      has_onekey: '1',
    });

  const res = await get(url, session.jar, { referer: 'https://xui.ptlogin2.qq.com/' });
  const text = await res.text();
  // ptuiCB('0','0','https://...check_sig...','0','登录成功！','昵称')
  // 注意：必须按顺序取「全部」引号参数，不能用宽松正则，否则会把第二个 '0' 当成 URL
  const args = [...text.matchAll(/'([^']*)'/g)].map((x) => x[1]);
  if (!args.length) {
    console.log('[qqlogin] 轮询异常响应:', JSON.stringify(text.slice(0, 200)), '| 长度', text.length);
    return { status: 'wait', raw: text.slice(0, 120) };
  }
  const code = args[0];
  if (code === '0') {
    const checkSigUrl = String(args[2] || '').replace(/\\x([0-9a-f]{2})/gi, (_, h) =>
      String.fromCharCode(parseInt(h, 16))
    );
    if (!/^https?:\/\//.test(checkSigUrl)) {
      sessions.delete(sid);
      return { status: 'error', error: '登录成功但未取到跳转地址，请重试' };
    }
    try {
      await finishLogin(checkSigUrl, session.jar);
      sessions.delete(sid);
      return { status: 'ok' };
    } catch (e) {
      console.error('[qqlogin] finishLogin 失败:', e.message);
      // 把登录态落盘，便于离线重试后续步骤，不必重新扫码
      try {
        const fs = require('fs');
        const path = require('path');
        fs.writeFileSync(
          path.join(__dirname, '..', 'data', 'qq-jar.json'),
          JSON.stringify({ map: session.jar.map, checkSigUrl, time: Date.now() }, null, 2),
          'utf8'
        );
        console.error('[qqlogin] 登录态已存 data/qq-jar.json（可离线重试）');
      } catch {}
      sessions.delete(sid);
      return { status: 'error', error: e.message };
    }
  }
  if (code === '65') return { status: 'expired' };
  if (code === '67') return { status: 'scanned' }; // 二维码认证中（已扫码待确认）
  if (code === '66') return { status: 'wait' }; // 二维码未失效
  return { status: 'wait', code };
}

// 复刻授权页"同意授权"按钮的提交（POST graph.qq.com/oauth2.0/authorize）
// g_tk 算法取自授权页 JS: hash33 with seed 5381 over p_skey
function gtk(str) {
  let hash = 5381;
  for (let i = 0; i < String(str).length; i++) {
    hash += (hash << 5) + String(str).charCodeAt(i);
  }
  return hash & 0x7fffffff;
}

function uuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

async function confirmAuthorize(pageUrl, jar, state) {
  const pSkey = jar.map.p_skey ? jar.map.p_skey.value : jar.map.skey ? jar.map.skey.value : '';
  console.log(
    '[qqlogin] confirmAuthorize 进入 | p_skey len:',
    (jar.map.p_skey && jar.map.p_skey.value || '').length,
    '| skey len:',
    (jar.map.skey && jar.map.skey.value || '').length,
    '| ui cookies:',
    Object.keys(jar.map).length
  );
  if (!pSkey) {
    console.error('[qqlogin] 没有 p_skey，无法计算 g_tk');
    return false;
  }
  const body = new URLSearchParams({
    response_type: 'code',
    client_id: THIRD_AID,
    redirect_uri: YQQ_REDIRECT,
    state: state || '',
    switch: '',
    from_ptlogin: '1',
    src: '1',
    update_auth: '1',
    openapi: '1010_1030',
    g_tk: String(gtk(pSkey)),
    auth_time: String(Date.now()),
    ui: uuid(),
  }).toString();

  const res = await req('https://graph.qq.com/oauth2.0/authorize', jar, {
    method: 'POST',
    body,
    referer: pageUrl,
  });
  const txt = await res.text();
  console.log('[qqlogin] 授权提交返回:', txt.slice(0, 160).replace(/\s+/g, ' '));

  let callback = '';
  try {
    const j = JSON.parse(txt);
    if (j && j.ret === 0 && j.callback) callback = j.callback;
    else if (j && j.msg) console.log('[qqlogin] 授权被拒:', j.msg);
  } catch {}
  if (callback) {
    const r2 = await req(callback, jar, { referer: 'https://graph.qq.com/' });
    await r2.text();
  }
  return /qm_keyst/.test(jar.toFlatCookie());
}

// 没有浏览器执行 JS，就手动模拟页面上的"下一步"：meta 刷新 / JS 跳转 / 表单 / 授权链接
async function emulatePageAction(body, baseUrl, jar, depth = 0) {
  if (!body || depth > 3) return false;
  const abs = (u) => {
    try {
      return new URL(String(u).replace(/&amp;/g, '&').replace(/\\x2f/gi, '/'), baseUrl).href;
    } catch {
      return '';
    }
  };

  // 1) meta refresh
  let target = '';
  let m = body.match(/http-equiv=["']?refresh["']?[^>]*content=["'][^"']*url=([^"'\s]+)/i);
  if (m) target = abs(m[1]);

  // 2) JS 跳转
  if (!target) {
    m =
      body.match(/location\.(?:href|replace)\s*[=(]\s*["']([^"']+)["']/i) ||
      body.match(/location\s*=\s*["']([^"']+)["']/i) ||
      body.match(/window\.open\(\s*["']([^"']+)["']/i);
    if (m) target = abs(m[1]);
  }

  // 3) 页面里的授权/登录链接
  if (!target) {
    const links = [...body.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]{0,40}?)<\/a>/gi)];
    const hit = links.find(
      (l) => /authorize|oauth2|check_sig|login/i.test(l[1]) && /授权|登录|继续|confirm/i.test(l[2])
    );
    if (hit) target = abs(hit[1]);
  }

  if (target && !/javascript:/i.test(target)) {
    const r = await req(target, jar, { referer: baseUrl });
    const nb = await r.text();
    if (/qm_keyst/.test(jar.toFlatCookie())) return true;
    if (await emulatePageAction(nb, r.url, jar, depth + 1)) return true;
  }

  // 4) 表单自动提交
  const forms = [...body.matchAll(/<form[^>]*>([\s\S]*?)<\/form>/gi)];
  for (const f of forms) {
    const tag = f[0];
    const action = (tag.match(/action=["']([^"']*)["']/i) || [])[1] || baseUrl;
    const method = ((tag.match(/method=["']([^"']+)["']/i) || [])[1] || 'get').toLowerCase();
    const inputs = [...f[1].matchAll(/<input[^>]*>/gi)]
      .map((t) => {
        const name = (t[0].match(/name=["']([^"']+)["']/i) || [])[1];
        const value = (t[0].match(/value=["']([^"']*)["']/i) || [])[1] || '';
        return name ? [name, value.replace(/&amp;/g, '&')] : null;
      })
      .filter(Boolean);
    if (!inputs.length) continue;
    const url = abs(action);
    if (!url) continue;
    const qs = new URLSearchParams(inputs).toString();
    const r =
      method === 'post'
        ? await req(url, jar, { method: 'POST', body: qs, referer: baseUrl })
        : await req(url + (url.includes('?') ? '&' : '?') + qs, jar, { referer: baseUrl });
    const nb = await r.text();
    if (/qm_keyst/.test(jar.toFlatCookie())) return true;
    if (await emulatePageAction(nb, r.url, jar, depth + 1)) return true;
  }

  return false;
}

// 用 QQ 互联的授权 code 换 QQ 音乐登录态（qm_keyst / qqmusic_key / uin）
// 这是 y.qq.com 网页端 QQ 登录真正做的事情，比跟着 302 去 wx_redirect 更可靠
async function exchangeCode(code, jar) {
  const key =
    (jar.map.qqmusic_key && jar.map.qqmusic_key.value) ||
    (jar.map.p_skey && jar.map.p_skey.value) ||
    (jar.map.skey && jar.map.skey.value) ||
    '';
  const payload = {
    comm: { g_tk: gtk(key), platform: 'yqq', ct: 24, cv: 0 },
    req: { module: 'QQConnectLogin.LoginServer', method: 'QQLogin', param: { code } },
  };
  const url = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      Referer: 'https://y.qq.com/',
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: jar.headerFor(url),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  const sc = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  if (sc.length) jar.absorb(url, sc);
  const txt = await res.text();
  let j = {};
  try {
    j = JSON.parse(txt);
  } catch {}
  console.log('[qqlogin] exchange code ->', txt.slice(0, 200).replace(/\s+/g, ' '));
  return { j, txt };
}

async function finishLogin(checkSigUrl, jar) {

  // 3) check_sig：种下 p_uin / p_skey 等 .qq.com 域 cookie
  await get(checkSigUrl, jar, { referer: 'https://xui.ptlogin2.qq.com/' });
  console.log(
    '[qqlogin] check_sig 后 cookie 键:',
    Object.keys(jar.map).join(', ') || '(空)'
  );
  if (/qm_keyst/.test(jar.toFlatCookie())) {
    store.set('qq', jar.toFlatCookie());
    return;
  }
  const pSkey = (jar.map.p_skey && jar.map.p_skey.value) || '';
  if (!pSkey && !jar.map.uin) {
    throw new Error('check_sig 后未拿到登录 cookie，请重试');
  }
  if (!pSkey) throw new Error('check_sig 后 p_skey 为空，请重新扫码');

  // 4) QQ 互联授权：POST /oauth2.0/authorize（网页端点"同意授权"走的就是这个），
  //    单跳不跟随，直接从 302 Location 里取 code
  const state = Math.random().toString(36).slice(2, 10);
  const body = new URLSearchParams({
    response_type: 'code',
    client_id: THIRD_AID,
    redirect_uri: 'https://y.qq.com/portal/wx_redirect.html',
    state,
    switch: '',
    from_ptlogin: '1',
    src: '1',
    update_auth: '1',
    openapi: '1010_1030',
    g_tk: String(gtk(pSkey)),
    auth_time: String(Date.now()),
    ui: uuid(),
  }).toString();

  const authRes = await fetch('https://graph.qq.com/oauth2.0/authorize', {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
    headers: {
      'User-Agent': UA,
      Referer: 'https://graph.qq.com/',
      'Content-Type': 'application/x-www-form-urlencoded',
      Cookie: jar.headerFor('https://graph.qq.com/oauth2.0/authorize'),
    },
    body,
  });
  const sc = typeof authRes.headers.getSetCookie === 'function' ? authRes.headers.getSetCookie() : [];
  if (sc.length) jar.absorb('https://graph.qq.com/oauth2.0/authorize', sc);
  const loc = authRes.headers.get('location') || '';
  const authBody = await authRes.text();

  let code = '';
  const pick = (u) => {
    try {
      return new URL(u, 'https://graph.qq.com').searchParams.get('code') || '';
    } catch {
      return '';
    }
  };
  if (/[?&]code=/.test(loc)) code = pick(loc);
  if (!code && /[?&]code=/.test(authBody)) code = pick((authBody.match(/https?:\/\/[^\s"')]+/) || [])[0] || '');

  console.log(
    '[qqlogin] authorize status:', authRes.status,
    '| location:', loc.slice(0, 120),
    '| code:', code || '(空)'
  );

  if (!code) {
    // 授权页没直接放行（首次授权需用户点"同意"），退回页面模拟
    if (/graph\.qq\.com\/oauth2\.0\//.test(loc)) {
      const ok = await confirmAuthorize(loc, jar, state);
      if (ok) {
        store.set('qq', jar.toFlatCookie());
        return;
      }
    }
    throw new Error('QQ 互联未返回授权 code，请重新扫码（status ' + authRes.status + '）');
  }

  // 5) code -> qm_keyst / qqmusic_key / uin
  await exchangeCode(code, jar);
  const cookie = jar.toFlatCookie();
  if (/qm_keyst|qqmusic_key/.test(cookie)) {
    store.set('qq', cookie);
    return;
  }
  throw new Error('授权 code 换取 qm_keyst 失败，请重试');
}

module.exports = { start, poll, _internals: { Jar, req, gtk, uuid, confirmAuthorize, YQQ_REDIRECT } };
