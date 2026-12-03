# 星月知音 · 代码结构与维护手册

> 2026-12-03 架构重构后的版本。改动前完整备份在
> `F:\WorkBuddy\backup\music-bridge-20261203-2058`。

## 1. 一句话架构

Electron 主进程 → `require('./server.js')` → 查路由表 → 路由调 `lib/` → 三平台 + 本地 JSON 文件。

没有框架、没有数据库、没有构建步骤。改完重启就生效。

## 2. 目录与职责

```
music-bridge/
├── electron/main.js     窗口 / 托盘 / 全局快捷键 / SMTC 子进程（不含业务）
├── server.js            组装层：HTTP 分发 + 静态文件（约 180 行，不该再变大）
├── share-server.js      分享服务 :7789（只放 /s/* 和 /room/*）
├── config.js            端口 / 路径 / UA / MIME / 缓存时长
│
├── routes/              路由表。只做「收参数 → 调 lib → 返回 JSON」
│   ├── index.js         汇总各模块 + 启动自检（键写错直接抛错）
│   ├── auth.js          登录态 / 三平台扫码 / cookie 导入 / 登出
│   ├── media.js         搜索 / 取播放地址 / 歌词 / 歌手
│   ├── library.js       歌单列表 / 歌单曲目 / 我喜欢
│   ├── player.js        播放状态（读写唯一真相源的入口）
│   └── share.js         单曲分享 / 一起听房间 / 总开关
│
├── lib/
│   ├── player.js        ★ 播放状态机（全应用唯一的「现在在放什么」）
│   ├── room.js          一起听房间 + 开关（listen.json）
│   ├── sources.js       取流 / 歌词 / 歌单缓存 / 跨平台兜底
│   ├── proxy.js         音频与图片反向代理（绕防盗链 + CORS）
│   ├── audio-cache.js   分享音频预取（切歌卡顿的解药）
│   ├── sse.js           远程控制广播（树莓派发 next / pause）
│   ├── auth.js          cookie 校验后写入登录态
│   ├── util.js          sendJSON / readBody / extractCookie / 静态文件 / 网卡
│   ├── log.js           logFatal → %TEMP%\xingyue-error.log
│   ├── netease.js       网易云适配器
│   ├── qq.js             QQ 音乐适配器
│   ├── qqsign.js         QQ 签名算法（移植的 JS 版）
│   ├── qqlogin.js        QQ 扫码登录（ptlogin2 + oauth）
│   ├── bilibili.js       B 站适配器（视频当音源）
│   ├── store.js          cookie 落盘 data/cookies.json
│   ├── liked.js          「我喜欢」本地库 data/liked.json
│   ├── share.js          分享 token → 歌，data/shares.json，7 天过期
│   ├── sharepage.js      朋友端落地页（自带样式脚本，不依赖主应用）
│   ├── tunnel.js         cloudflared 公网隧道
│   └── pool.js           并发池（歌单加载快 3-5 倍）
│
├── public/               index.html / app.js / style.css
├── scripts/              build-installer.js（打包）/ test-arch.js（自检）
└── data/                 cookies.json / liked.json / shares.json / listen.json
```

## 3. 一次播放的数据流

```
搜索  /api/search  → 对应平台 API → 统一 track 结构
取流  /api/play    → 平台取地址（带 cookie / Referer）→ 直链 + 备用镜像
代理  /api/stream  → 本机转发音频（前端不直连 CDN）
上报  /api/player/event  → 只发事件（play/pause/seek/ended）
分发  /api/nowplaying   → 树莓派 8094、pc_bridge 8770、SMTC 都读这里
```

控制是另一条线：媒体键 → `globalShortcut` → 页面 `__runHotkey` → `audio`。
**不走 SMTC**，因为 `MusicBridgeSmtc.exe` 只是状态发布器，`try_toggle_play_pause_async()`
返回 True 但音频元素根本没动。

## 4. 状态机规则（最重要）

**只有 `lib/player.js` 能改播放状态。** 路由层不许自己存 position。

- 前端只发事件，不发全量快照
- `position` 由服务端算：`base + (now - startedAt) / 1000`
- 暂停时 `startedAt = 0`，位置冻结
- `GET /api/nowplaying` 返回的字段名**必须保持**：`title / artists / album / src / id /
  cover / duration / position / playing / volume / muted / updatedAt`
  （树莓派、pc_bridge、SMTC 全靠这些名字）
- `POST /api/nowplaying` 是兼容层：字段没变就不动状态，只在切歌 / 播放态变化 / 偏差 >2 秒时纠正
- 前端每 20 秒发一次 `heartbeat`，只刷新 `updatedAt`。一起听的 `live` 判断（40 秒窗口）靠它

## 5. 常见维护任务

### 加一个 API

```js
// routes/media.js 里加一行
'GET /api/foo': async (q, body) => { return { ok: true, kw: q.kw }; },
```

重启即可。键名写成 `GET /api/foo`（方法 + 空格 + 路径），写错会在启动时抛错并弹窗，
不会静默 404。

### 改播放逻辑

只改 `lib/player.js`。路由里不要写 `nowPlaying.position = ...` 这种。

### 加一个音源

1. `lib/新平台.js` 导出 `search / getUrl / lyric / status`
2. `lib/sources.js` 的 `resolveUrl()` 加一个分支
3. `routes/media.js` 的 `/api/search` 加一个分支

### 改界面

`public/index.html` + `public/app.js`。改完把 `index.html` 里的
`app.js?v=YYYYMMDDx` 版本号改一下，否则浏览器用缓存。

### 排查「树莓派不显示播放内容」

按这个顺序，一层层确认，别跳：

```bash
curl -H "X-Token: <pc_token>" http://127.0.0.1:8770/media_now   # PC 桥有没有读到 SMTC
curl http://127.0.0.1:7788/api/nowplaying                        # 星月知音有没有状态
curl http://<pi>:8094/api/state                                  # 树莓派聚合结果
```
最后看实屏截图。`E:\pi\_pi_shot.py` 要用来带 paramiko 的解释器跑：
`C:\Users\长安\.workbuddy\binaries\python\envs\default\Scripts\python.exe`

## 6. 发布流程

```bash
# 1. 自检（独立端口 17799/17789 + 临时数据目录，不碰正在运行的实例）
node scripts/test-arch.js

# 2. 打包（输出到 F 盘，避免 C 盘 EPERM）
XY_BUILD_OUT="F:/WorkBuddy/xingyue-installer" npm run build:installer

# 3. 或只同步到安装版（不重启，下次启动生效）
#    见 scripts/ 里没有现成脚本，用 PowerShell 复制：
#    server.js / config.js / share-server.js / package.json / routes\ / lib\ / public\
```

安装版路径：`E:\Users\长安\AppData\Local\Programs\xingyue-zhiyin\resources\app\`

## 7. 已知的坑（别再踩）

| 坑 | 说明 |
|---|---|
| `keepalive` | Electron 里 `fetch(..., {keepalive:true})` 的 POST 必失败，上报会静默断掉 |
| 路由字符串键 | 已加启动自检，但加路由时仍要注意「方法 + 空格 + 路径」 |
| 后端在主进程里 | `require('./server.js')` 进 Electron 主进程，异常会带走 GUI。所有异步入口都有 `.catch()`，别破坏 |
| `unregisterAll()` | 全局快捷键重新注册会把媒体键一起清掉（11/19 的问题，尚未根治） |
| kiosk 没装 xdotool | 树莓派页面无法只发 F5，要刷新只能重启 kiosk |
| `psutil` | `pycaw.utils` 顶层 `import psutil`，缺了会让「绝对音量」整体失效——表现是树莓派拖音量条没反应、`/media_now` 的 `vol` 为 `null`，但播放状态和媒体键调节都正常。2026-12-03 已 `pip install psutil`（7.2.2）修好。换机器/重装 Python 后要重装，桥启动时会打警告 |
| `typing_extensions` | 桥的 Python 环境缺它，已放 `E:\pi\typing_extensions.py` 兜底 |
| `listen.json` 路径 | 已修正为 `MB_DATA_DIR`，否则打包后 asar 只读，开关存不住 |

## 8. 备份与回滚

改动前的完整源码在 `F:\WorkBuddy\backup\music-bridge-20261203-2058`（62 个文件，54.5 MB）。
回滚：把该目录下的 `server.js`、`lib\`、`public\`、`package.json` 拷回去，
再删掉 `config.js`、`share-server.js`、`routes\`，重启应用即可。

## 9. 会员（VIP）状态判定

2026-12-03 新增。解决两件事：QQ 绿钻不定时失效、且续费后必须重新登录才生效；
网易云会员过期没有任何提示。

### 怎么判定

平台接口给不出稳定的「到期时间」，所以用**状态翻转**判断：

| 情况 | vipReason | 界面表现 |
|---|---|---|
| 现在有会员 | `ok` | 金色 VIP 标签 |
| 曾经有、现在没有 | `expired` | 红色「VIP 已失效」，可点重登 |
| 现在没有、也从没有过 | `never` | 不显示标签 |
| 登录凭据失效（QQ 104009 / 网易云 -110） | `key-expired` | 红色「VIP 已失效」，必须重登 |
| 未登录 | `not-logged` | 不显示 |

历史落盘 `data/vip-state.json`，记录 `everVip` / `at` / `id`（uid 或 uin）。
`id` 变了会作废旧历史，避免换账号后误判。

### 两个平台的差别

- **QQ**：`probeVip()` 拿「稻香」这首 VIP 专享歌去要链接，能拿到就算有会员，结果缓存 10 分钟。
  `POST /api/vip/check` 会 `clearVipCache()` 强制重测。
  续费后**必须重新扫码**——cookie 里存的是登录那一刻的会员快照，不会自动刷新。
- **网易云**：直接读 `account/get` 的 `vipType`，过期后变 0，立刻能发现。
  `vipExpire` 字段尽力解析（`vipRights.associator.expires` 等），读不到就是 `null`——
  这是接口限制，不是 bug。

### 前端行为

- 侧栏账号卡片的标签变红，点它直接开扫码
- 播放失败且 `reason` 属于 `no-vip / key-expired / need-login / need-buy` 时，
  歌词区显示**带按钮的提示卡片**，不再只弹一句 toast
- 每 10 分钟、以及窗口重新可见时 `loadStatus(true)` 自查（quiet 模式不重载歌单）
- 失效提醒按「原因」去重，只会弹一次；恢复成有会员后清掉记录，下次再失效还能提醒

### 接口

- `GET /api/status` → 每个平台多了 `vipExpired / vipSince / vipReason / vipHint`
- `POST /api/vip/check {src}` → 强制重测，返回装饰后的状态

## 10. 歌词制作信息过滤

QQ 音乐会把词/曲/编曲/制作人/出品等署名**直接写进 LRC**，还带 `[00:00.xx]` 时间轴。
一首歌的开头经常有 15–20 行这种东西，一开播就是满屏「词：xxx / 曲：xxx」。

`public/app.js` 里的处理：

```
parseLrc(text) → stripCredits(lines) → 渲染
```

`stripCredits()` 只清理**开头连续的那一段**，遇到第一句像歌词的立刻停，
所以不会碰中段。判断依据三层：

1. **关键词 + 冒号**：`CREDIT_PREFIX` 列表（词/曲/编曲/制作人/…/出品/推广/混音/Studio…）
2. **形态兜底**：开头 30 秒内连续两行都是「短标签：内容」，也按署名处理
   （为了覆盖 `Vocal edite：`、`Mandolin曼陀林：` 这种列表列不完的）
3. **特殊行**：首行「歌名 - 歌手」、`xxx@公司`、`（未经许可，不得翻唱…）`

实测 16 首（魔女大冒险 / 晴天 / 孤勇者 / 这世界那么多人 / 稻香 / 青花瓷 / 起风了 /
夜空中最亮的星 / 旧火重燃 / 平凡之路 / 小幸运 / 演员 / 刚刚好 / 漠河舞厅 / 光年之外 /
生活不止眼前的苟且），首行全部是真歌词，无误删。

改这个规则后，用真实接口回归一遍再发：

```bash
# 拉一首歌的歌词，跑同样的 parseLrc + stripCredits，看首行是不是真歌词
curl "http://127.0.0.1:7788/api/lyric?src=qq&id=<songmid>"
```

### 相关：duration 可能为 0

`play` 事件有可能比 `loadedmetadata` 更早触发，那时 `audio.duration` 是 `NaN`，
上报给服务端就成了 0，树莓派和朋友端的进度条会没有总长。
现在加了 `loadedmetadata` 监听，补发一次 `playerEvent('meta', { duration })`，
服务端只更新时长、不动播放位置。

**这条对树莓派特别重要**：SMTC 发布器（`MusicBridgeSmtc.exe`）轮询
`/api/nowplaying` 拿时长，`duration=0` 时它会退化成一条 1 秒静音音轨占位，
于是 SMTC 时间轴变成 `0:01 / 0:01`，`pc_bridge` 读到 `dur:1.0`，树莓派屏上
就是进度条几乎为空。

### 清洗放在后端，不放前端

`lib/lrc.js` 的 `cleanLrcText()` 在 `lib/sources.js` 的 `getLyric()` 里调用，
返回给调用方之前就洗干净了。原因：

- 树莓派 `screen_server.py` 的 `pc_lyrics()` 是**直接 parse** 后端返回的 LRC，
  它不会二次过滤，PC 给什么它画什么
- 所以一处清洗，PC 和树莓派同时受益，树莓派那侧不用改代码

前端 `stripCredits()` 保留，作为旧缓存/异常数据的兜底，规则与后端一致。

## 11. 类型检查与 CI

没有上 TypeScript，用的是 **JSDoc + `@ts-check` + `tsc --noEmit`**：
不引入编译步骤，但改错字段名会在 `npm run typecheck` 时立刻红。

```bash
npm run typecheck   # tsc --noEmit
npm test            # test-arch + test-db
npm run check       # 两个都跑
```

### 覆盖范围是渐进的

`tsconfig.json` 里 `checkJs: false`，靠文件头部的 `// @ts-check` 逐个开启。
目前覆盖 `lib/**`、`routes/**`、`server.js`、`share-server.js`、`config.js`
（25 个文件），`public/` 还没开。

**加新文件时照做**：第一行写 `// @ts-check`，然后跑一次 `npm run typecheck`。

### 两个坑

**坑 1：`lib/qqsign.js` 解析不了。**
那是从 y.qq.com 抠出来的混淆代码，TypeScript 的解析器会报 `TS1005`。
`exclude` 没用——`lib/qq.js` 里 `require('./qqsign')`，TS 会顺着依赖去解析。
解法是加一个 `lib/qqsign.d.ts` 声明文件，只声明 `getSign(payload): string`，
让 TS 拿声明而不去读实现。

**坑 2：TypeScript 7 移除了 `moduleResolution: "node"`。**
会直接报 `TS5108`。CommonJS 项目要用：

```json
"module": "node16",
"moduleResolution": "node16"
```

### CI

`.github/workflows/ci.yml`：push / PR 时跑「语法检查 → 类型检查 → 自检」。
`npm ci --ignore-scripts` 跳过 electron 二进制下载（CI 用不到），省一两分钟。

### 为什么不上 TypeScript

这个项目的卖点是「克隆下来 `npm i && npm start` 就能跑」。
引入 TS 就要加构建步骤、sourcemap、打包时要带产物，收益被 JSDoc 拿到 80%。
等哪天要发 npm 包或者多人协作，再迁也不迟——到时候 JSDoc 就是现成的类型来源。

## 12. 前端播放器（public/player.js）

`app.js` 里原本有 7 个 `audio.addEventListener` 散在一百多行范围内，每个都自己调
`playerEvent()` 上报。加一种事件要改好几处，漏一处就是「进度不动」「切歌时长 0」。

现在音频元素只被 `player.js` 碰，`app.js` 用 `player.on(type, fn)` 订阅。

### 边界

```
Player 只做：音频元素事件 → 语义事件
Player 不做：DOM、toast、网络请求
```

这样它可以被单独测试（`scripts/test-player.js`，用假的 audio 元素，37 项）。

### 事件清单

| 事件 | 触发时机 | payload |
|---|---|---|
| `play` | 开始播放 | `{ pos }` |
| `pause` | 暂停。**播完也会发**，带 `ended:true` | `{ pos, ended }` |
| `seek` | 跳转完成 | `{ pos }` |
| `time` | 播放中持续（~4 次/秒） | `{ pos, duration }` |
| `ended` | 自然播完 | `{}` |
| `meta` | 元数据就绪 / duration 明显变化 | `{ duration }` |
| `error` | 播放出错（无 src 时不发） | `{ code, message }` |
| `volume` | 音量/静音变化 | `{ volume, muted }` |
| `buffering` | 卡顿开始/结束 | `{ on }` |

### 注意 `pause` 的 `ended` 标记

`ended` 会先触发 `pause`（因为 `el.paused` 变成 true）。如果直接吞掉这个 pause，
界面上的播放图标就不会复位。所以照常发，用 `ended` 标记让调用方决定：

```js
player.on('pause', (p) => {
  updateIcon();                 // 图标总要复位
  if (p && p.ended) return;     // 但别上报，位置交给 ended
  playerEvent('pause', { pos });
});
```

### 迁移时的原则

**只换绑定方式，不动函数体。** 7 个监听里的逻辑一行没改，只是
`audio.addEventListener('play', fn)` → `player.on('play', fn)`。
这样行为等价，风险最低；`audio.currentTime` 之类的直接读写也保留着，
等以后有测试覆盖了再逐步收进 Player。

## 13. 开源仓的文件地图

| 文件 | 作用 |
|---|---|
| `README.md` | 面向使用者：功能、安装、登录、API、限制 |
| `ARCHITECTURE.md` | 面向开发者：模块职责、数据流、状态机规则、踩过的坑 |
| `DISCLAIMER.md` | **必读**：项目性质、明确不做什么、数据在哪、版权与风险 |
| `CONTRIBUTING.md` | 提 Issue / PR 的规矩，代码约定，不能提交什么 |
| `LICENSE` | MIT |
| `.gitignore` | 挡住 `data/`（登录凭据）、`node_modules`、`setup*`、构建产物 |
| `.editorconfig` / `.nvmrc` | 缩进与 Node 版本（≥ 22.5） |
| `.github/workflows/ci.yml` | 语法 → 类型 → 测试 |
| `.github/ISSUE_TEMPLATE/*` | Bug / 功能建议表单（YAML form） |
| `.github/pull_request_template.md` | PR 检查清单 |

### 首次开源前必须确认的三件事

1. **`data/` 没进 git**：`git status` 里不该出现 `music.db`、`cookies.json`
2. **仓库历史里没有 cookie**：如果之前误提交过，`revert` 没用，要清历史
   （`git filter-repo` 或重建仓库）
3. **`DISCLAIMER.md` 存在且措辞明确**：尤其是「不提供破解 / 不内置账号 / 数据只存本机」
