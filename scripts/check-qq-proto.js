// 临时排查：直接走一遍 ptqrshow + ptqrlogin，看腾讯协议的原始返回格式
// （未扫码时应为 ptuiCB('66',...)；如果返回别的格式说明协议变了）
const { _internals } = require('../lib/qqlogin');
const { Jar, req } = _internals;

// 和 qqlogin.js 里的实现保持一致（hash33 with seed 0）
function hash33(str) {
  let e = 0;
  for (let i = 0; i < str.length; i++) {
    e += (e << 5) + str.charCodeAt(i);
    e &= 0x7fffffff;
  }
  return e;
}

const APPID = '716027609';
const DAID = '383';
const THIRD_AID = '100497308';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

(async () => {
  const jar = new Jar();
  await req(
    'https://xui.ptlogin2.qq.com/cgi-bin/xlogin?' +
      new URLSearchParams({
        appid: APPID, daid: DAID, style: '33', login_text: '授权并登录',
        hide_title_bar: '1', hide_border: '1', target: 'self',
        s_url: 'https://y.qq.com/portal/wx_redirect.html?login_type=2&surl=' + encodeURIComponent('https://y.qq.com/'),
        pt_3rd_aid: THIRD_AID,
      }),
    jar
  );
  console.log('xlogin cookies:', Object.keys(jar.map).join(','));

  const qrRes = await req(
    'https://ssl.ptlogin2.qq.com/ptqrshow?' +
      new URLSearchParams({
        appid: APPID, e: '2', l: 'M', s: '3', d: '72', v: '4',
        t: String(Math.random()), daid: DAID, pt_3rd_aid: THIRD_AID,
      }),
    jar
  );
  console.log('ptqrshow status:', qrRes.status, '| content-type:', qrRes.headers.get('content-type'));
  const img = Buffer.from(await qrRes.arrayBuffer());
  console.log('qr image bytes:', img.length, '| signature:', img.slice(0, 4).toString('hex'));
  console.log('qrsig present:', !!jar.map.qrsig);

  // 未扫码轮询一次
  const ts = Date.now();
  const url =
    'https://ssl.ptlogin2.qq.com/ptqrlogin?' +
    new URLSearchParams({
      u1: 'https://graph.qq.com/oauth2.0/login_jump',
      ptqrtoken: String(hash33(jar.map.qrsig.value)),
      ptredirect: '0', h: '1', t: '1', g: '1', from_ui: '1', ptlang: '2052',
      action: `0-0-${ts}`, js_ver: '20102616', js_type: '1',
      login_sig: jar.map.pt_login_sig ? jar.map.pt_login_sig.value : '',
      pt_uistyle: '40', aid: APPID, daid: DAID, pt_3rd_aid: THIRD_AID,
      has_onekey: '1',
    });
  const res = await req(url, jar, { referer: 'https://xui.ptlogin2.qq.com/' });
  const text = await res.text();
  console.log('ptqrlogin status:', res.status);
  console.log('raw:', text.slice(0, 400));
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
