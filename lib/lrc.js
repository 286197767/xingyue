// @ts-check
/* LRC 文本清洗：去掉开头那段制作信息。
 *
 * 为什么放在后端而不是各自的前端：
 *   - PC 前端要干净
 *   - 树莓派 screen_server.py 的 pc_lyrics() 是直接 parse 后端返回的 LRC，
 *     它不会二次过滤 —— 后端给什么它就画什么
 *   - 所以一处清洗，两端受益
 *
 * 规则与前端 public/app.js 的 stripCredits 保持一致：
 * 只清理**开头连续**的署名块，遇到第一句真歌词立刻停，绝不碰中段。
 */

const CREDIT_PREFIX =
  /^(作词|作曲|编曲|制作人|配唱制作人|配唱|吉他|贝斯|鼓|键盘|弦乐|和声|合声|人声|录音师|录音|混音|母带|监制|歌曲监制|歌曲企划|歌曲统筹|歌曲宣传|统筹|发行|出品|出品人|音乐出品|联合出品|出品公司|制作公司|发行公司|版权所有|企划|策划|总监|导演|原唱|翻唱|演唱|推广|宣发|营销|经纪|顾问|词|曲|OP|SP|制作统筹|音乐制作|项目总制片人|Project\s*Chief|封面设计|视觉|插画|摄影|美术|设计|特别鸣谢|鸣谢|版权|未经|许可|授权|Produced|Composed|Composer|Lyrics|Arranged|Arrangement|Written|Mixed|Mixing|Mastered|Mastering|Mix|Master|Executive|Conductor|Orchestra|Choir|Guitar|Bass|Drums|Strings|Backing|Recorded|Recording|Studio)/i;

const SHAPE = /^[^：:]{1,14}[：:].{1,40}$/;

function looksLikeCredit(text, idx, t) {
  // 时间窗只是粗筛；真正防误伤的是「连续块」——遇到第一句正常歌词就停
  if (t > 60000) return false;
  const s = String(text || '').trim();
  if (!s) return true;
  // 「词：张三」「出品：某某工作室」这类署名
  if (CREDIT_PREFIX.test(s) && /[：:]/.test(s)) return true;
  // 首行「歌名 (xxx主题曲) - 歌手」，0.5 秒内的重复信息
  if (idx === 0 && t < 500 && /\s-\s/.test(s) && s.length > 6) return true;
  // 「肖舒沁@TiMi Audio」这种纯 @ 署名
  if (t < 3000 && s.length <= 40 && /^[^\s]{1,20}@[\w\u4e00-\u9fa5]/.test(s)) return true;
  // 版权声明
  if (/^[（(].*(未经|许可|授权|版权|翻唱|翻录).*[）)]/.test(s)) return true;
  if (/^未经.*(许可|授权)/.test(s)) return true;
  return false;
}

function parseLine(raw) {
  const ms = [...String(raw).matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g)];
  if (!ms.length) return { timed: false, t: 0, content: '' };
  const m = ms[0];
  return {
    timed: true,
    t: Number(m[1]) * 60000 + Number(m[2]) * 1000 + Number((m[3] || '0').padEnd(3, '0').slice(0, 3)),
    content: String(raw).replace(/\[[^\]]*\]/g, '').trim(),
  };
}

/**
 * 返回清洗后的 LRC 文本。没有可删的就原样返回，避免无谓改动。
 */
function cleanLrcText(text) {
  const raw = String(text || '');
  if (!raw) return raw;

  const lines = raw.split('\n');
  const info = lines.map(parseLine);
  const timedIdx = [];
  info.forEach((x, i) => {
    if (x.timed) timedIdx.push(i);
  });
  if (!timedIdx.length) return raw;

  const drop = new Set();
  let seq = 0;
  for (let k = 0; k < timedIdx.length; k += 1) {
    const i = timedIdx[k];
    const cur = info[i];
    if (!cur.content) {
      drop.add(i);
      continue;
    }
    if (looksLikeCredit(cur.content, seq, cur.t)) {
      drop.add(i);
      seq += 1;
      continue;
    }
    // 形态兜底：开头 30 秒内连续两条都是「短标签：内容」
    const nextIdx = timedIdx[k + 1];
    const nxt = nextIdx !== undefined ? info[nextIdx] : null;
    if (cur.t < 30000 && SHAPE.test(cur.content) && nxt && nxt.t - cur.t < 5000 && SHAPE.test(nxt.content)) {
      drop.add(i);
      seq += 1;
      continue;
    }
    break;
  }

  if (!drop.size) return raw;
  // 极端情况：整首都被判成署名，至少留最后一行
  if (drop.size >= timedIdx.length) drop.delete(timedIdx[timedIdx.length - 1]);

  return lines.filter((_, i) => !drop.has(i)).join('\n');
}

module.exports = { cleanLrcText, CREDIT_PREFIX };
