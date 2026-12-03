// @ts-check
/* 路由汇总 + 启动自检。
 *
 * 为什么要自检：
 *   原来的 routes 是 `'GET /api/xxx'` 字符串键，写错一个字母不会报错，
 *   应用照常启动，只在真正调用时 404 —— 这种错查起来很费劲。
 *   现在启动时把所有键过一遍正则，不合格直接抛错退出，问题暴露在第一秒。
 */
const sheets = [
  require('./auth'),
  require('./media'),
  require('./library'),
  require('./player'),
  require('./share'),
  require('./peers'),
];

const ROUTE_RE = /^(GET|POST) \/api\/[a-z0-9_/-]+$/i;

function build() {
  const routes = {};
  const problems = [];

  for (const sheet of sheets) {
    for (const [key, fn] of Object.entries(sheet)) {
      if (typeof fn !== 'function') {
        problems.push(`${key} → handler 不是函数`);
        continue;
      }
      if (!ROUTE_RE.test(key)) {
        problems.push(`${key} → 写法不合法，应形如 "GET /api/xxx"`);
        continue;
      }
      if (routes[key]) {
        problems.push(`${key} → 与其它模块重复定义`);
        continue;
      }
      routes[key] = fn;
    }
  }

  if (problems.length) {
    throw new Error('路由表校验失败：\n  ' + problems.join('\n  '));
  }
  return routes;
}

module.exports = { build, ROUTE_RE };
