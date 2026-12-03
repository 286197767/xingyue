/* 并发小工具：按固定并发数跑一批异步任务，结果按原始顺序返回。
 * 用来把「一堆串行请求」压成几波并发，歌单加载能快 3-5 倍。
 */
async function poolMap(items, limit, fn) {
  const list = Array.from(items || []);
  const out = new Array(list.length);
  if (!list.length) return out;
  let cursor = 0;
  const workers = Math.min(Math.max(1, limit), list.length);
  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (;;) {
        const i = cursor++;
        if (i >= list.length) return;
        out[i] = await fn(list[i], i);
      }
    })
  );
  return out;
}

module.exports = { poolMap };
