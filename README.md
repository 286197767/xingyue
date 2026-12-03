# 星月知音

把**网易云音乐、QQ 音乐、B 站**合成一个播放器。用你自己的账号登录，各平台 VIP 权益各自生效；一首歌在这个平台没版权或没会员时，自动去另一个平台找同名歌接着播。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.5-brightgreen)](https://nodejs.org)
[![Electron](https://img.shields.io/badge/electron-45-47848F)](https://www.electronjs.org)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)]()

> **免责声明**：本项目仅供个人学习与技术研究，**不提供任何破解、绕过付费或共享账号的功能**。
> 所有音频都来自你自己账号的合法会话。使用前请阅读 [DISCLAIMER.md](DISCLAIMER.md)。

---

## 功能

- **三平台统一搜索**：全部 / 网易云 / QQ 音乐 / B 站；某平台放不了就跨平台兜底
- **点歌手名**看 TA 的其他作品；歌单、B 站收藏夹全量加载
- **歌词**：滚动 + 翻译 + 居中模式，自动清掉开头那堆「词/曲/编曲/出品」署名
- **收藏（我喜欢）**：三平台统一收进本地库，B 站登录后还会同步进账号收藏夹
- **分享**：生成一条链接，朋友不用登录、不用 VIP 就能听（音频由本机账号取流转发）
- **一起听**：房主放什么朋友就听什么，切歌自动跟
- **系统媒体控制**：Windows SMTC 会话，音量浮窗 / 锁屏 / 蓝牙耳机按键全都能用
- **树莓派 / Home Assistant**：HTTP 接口读当前曲目和进度，可远程切歌拖进度
- **快捷键**：窗口内 + 系统全局（带修饰键的组合），媒体键始终可用
- **关闭窗口 = 最小化到托盘**，音乐继续播

---

## 快速开始

### 方式一：下载安装包（Windows）

到 [Releases](../../releases) 下载 `星月知音-Setup-<版本>.exe`，双击安装。
安装包自带 SMTC 发布器，装完直接能用。

### 方式二：源码运行（需要 Node ≥ 22.5）

```bash
git clone <this-repo>
cd music-bridge
npm install
npm start
```

`npm start` 会拉起 Electron 窗口。只想跑网页版的话：

```bash
node server.js          # 打开 http://127.0.0.1:7788
```

> Node 版本必须 **≥ 22.5**：存储层用了内置的 `node:sqlite`，低于这个版本会在启动时报错。
> 用 Electron 跑则要求 **≥ 30**（内置 Node 24）。

### 方式三：自己打包

```bash
npm run build:smtc        # 编译 SMTC 发布器（需要 .NET SDK 10）
npm run build:win         # 免安装版 → dist/星月知音-win32-x64/
npm run build:installer   # NSIS 安装包 → setup/星月知音-Setup-<版本>.exe
```

构建坑（都是踩过的，写在这免得再踩一次）：

- 本机挂着代理（Clash 等）时要**去掉代理变量**跑 installer，否则下载 winCodeSign/NSIS 会 502：
  `env -u HTTP_PROXY -u HTTPS_PROXY npm run build:installer`
- electron 压缩包可走本地镜像：`ELECTRON_MIRROR=http://127.0.0.1:7801/`
- 图标 ICO 必须是**传统 BMP 帧**（PIL 重建时传 `bitmap_format='bmp'`）；
  全 PNG 帧的 ICO electron-builder 不认，会静默退回 Electron 默认图标

---

## 登录

三个平台都在侧栏点「扫码登录」，失败时可「用 Cookie」兜底：

| 平台 | 扫码 | Cookie 兜底需要 |
|---|---|---|
| 网易云 | 网易云 App 扫码 | `MUSIC_U` |
| QQ 音乐 | 手机 QQ 扫码 | `qm_keyst` + `uin` |
| B 站 | 哔哩哔哩 App 扫码 | `SESSDATA` |

登录态只存本机（`data/music.db`），不上传任何服务器。

---

## 使用

### 快捷键

默认：`Space` 播放/暂停、`Ctrl+→/←` 切歌、`Ctrl+Shift+→/←` 快进倒退、
`Ctrl+↑/↓` 音量、`M` 静音；媒体专用键（播放/暂停/切歌）始终可用。

侧栏「设置」里可以自定义：点按键框按下新组合即可（冲突自动腾位），
可开关「在系统全局生效」——带 Ctrl/Alt/Shift 的组合或 F1~F12 注册成系统级快捷键，
应用在后台也能按；纯按键（空格、字母）只在窗口内生效，避免抢系统输入。

### 音量

喇叭按钮点一下静音（图标随音量变三档），滚轮微调 ±5，右侧数字显示当前音量，
点数字在 100% / 50% 之间切。音量和静音状态会记住，重启不丢。

### 分享与一起听

- **分享单曲**：播放栏的分享按钮 → 生成链接。朋友打开就能听，不用登录也不用 VIP
  （音频由本机用你的账号取流后转发）
- **一起听**：设置里可以关掉这个功能；开着时房主放什么、朋友就听什么，切歌自动跟。

---

## 系统媒体控制（SMTC）与树莓派

### 为什么需要额外的进程

Windows 只给**本进程有活跃音频流**的程序建 SMTC 会话。Spotify、网易云、QQ 音乐
本身就是音频程序，播放时天然满足；而星月知音的音频跑在 Electron 的网页层
（Chromium 的 audio service 进程），辅助进程只写元数据、没有音频流，系统就不给会话。

微软官方文档的说法是：从 Win10 1607 起推荐用 **MediaPlayer** 类播放媒体，
因为它提供与 SMTC 的自动集成。所以 `MusicBridgeSmtc.exe` 用一个 MediaPlayer
播放**内存里的静音音轨**（8kHz 单声道 1 秒，约 16KB，不落地文件）来承载会话，
静音只是为了不发出声音；没歌时会自动暂停，不占音频。

它做两件事：

1. 轮询 `/api/nowplaying`，把歌名 / 歌手 / 专辑 / 封面 / **总时长 / 当前进度**
   写进 AUMID 为 `com.xingyue.zhiyin` 的 SMTC 会话
2. 把面板上的按钮转发回 `/api/control`（播放/暂停/上下首/快进倒退/拖进度）

> 切歌和拖进度按钮曾经是灰的：`MediaPlayer` 的 `CommandManager` 每轮都会按
> 「媒体源里有没有下一项」重算按钮状态，我们只有一条静音音源，它就把「下一首」
> 算成不可用、覆盖掉手工设的 `IsNextEnabled`。解法是把 `NextBehavior` /
> `PreviousBehavior` / `FastForwardBehavior` / `RewindBehavior` 的 `EnablingRule`
> 设成 `Always`，并在 `NextReceived` / `PreviousReceived` 里把 `Handled` 置 true。

不想用可以删掉 `resources/smtc` 目录，播放功能不受影响，只是外部读不到播放信息。

### 不用 SMTC 也能直接读 HTTP

```
GET  http://<电脑IP>:<端口>/api/nowplaying
  → { playing, title, artists, album, src, cover, duration, position, volume, muted, updatedAt }

GET  http://<电脑IP>:<端口>/api/volume
  → { volume: 80, muted: false }                 # 音量单独读，没在放歌也能读到

POST http://<电脑IP>:<端口>/api/volume
  body: { "value": 70, "muted": false }          # 两个字段都可选

POST http://<电脑IP>:<端口>/api/control          # GET 也行
  body: { "action": "next" }
  # play / pause / toggle / next / prev / volume / mute / seek / forward / rewind
  #   volume   value 为 0-100（会顺手解除静音）
  #   mute     不带 value 就切换；带 true/false 指定状态
  #   seek     value 为绝对秒数
  #   forward / rewind   value 为步长秒数，缺省 10
```

树莓派上示例：

```bash
curl -X POST http://192.168.31.249:7788/api/control \
  -H 'Content-Type: application/json' -d '{"action":"next"}'

curl -X POST http://192.168.31.249:7788/api/control \
  -H 'Content-Type: application/json' -d '{"action":"seek","value":90}'
```

Home Assistant 的 HASS.Agent 媒体播放器实体可直接用（走 SMTC）；
自制屏用 RESTful sensor 每 5 秒轮询 `/api/nowplaying` 即可。

---

## 开发

```bash
npm run typecheck   # tsc --noEmit（JSDoc + @ts-check，无构建步骤）
npm test            # Player 37 项 + 后端 35 项 + 存储 29 项
npm run check       # 两个一起跑
```

- 架构与各模块职责见 [ARCHITECTURE.md](ARCHITECTURE.md)
- 提交前请跑 `npm run check`；CI 也会跑（见 `.github/workflows/ci.yml`）
- 加新文件时，第一行写 `// @ts-check`，然后跑一次 typecheck
- 界面自检：先启动应用，再 `node ui-check.js [关键词]`——用本机 Edge 打开页面，
  抓控制台错误并截图到 `data/ui.png`（需要 `playwright-core`，已含在 devDependencies）

---

## 项目结构

```
server.js           HTTP 组装层（路由分发 + 静态文件 + 异常兜底）
share-server.js     分享服务（:7789，只放 /s/* 与 /room/*）
config.js           端口 / 路径 / UA / 缓存时长
routes/             路由表：auth / media / library / player / share
  index.js          汇总 + 启动自检（键名写错直接抛错）
lib/
  player.js         ★ 播放状态机（唯一真相源）
  db.js             SQLite（node:sqlite，零依赖）
  track.js          统一曲目结构 + 单位约定
  sources.js        取流 / 歌词 / 歌单缓存 / 跨平台兜底
  proxy.js          音频与图片反代（绕防盗链 + CORS）
  room.js           一起听房间
  lrc.js            歌词清洗（去掉开头制作信息）
  netease.js        ┐
  qq.js             ├ 三平台适配器（都归一成 Track）
  bilibili.js       ┘
  qqsign.js         QQ musicu.fcg 签名算法（移植自网页）
  qqlogin.js        QQ 扫码登录
  store.js          登录态（SQLite）
  liked.js          我喜欢（SQLite）
  share.js          分享记录（SQLite）
  tunnel.js         cloudflared 公网隧道
  pool.js           固定并发池
public/             前端（原生 HTML/CSS/JS，无框架）
  player.js         播放器内核（音频事件 → 语义事件）
electron/           桌面壳（主进程 / 托盘 / 快捷键）
smtc/               C# SMTC 发布器
scripts/            打包与测试脚本
data/               运行时数据（已 gitignore）
```

---

## 已知限制

- **平台接口随时会变**：QQ 的签名/风控、网易云的加密参数都是逆向来的，失效时表现为
  搜索为空或取流报错，重新登录常能解决。适配器设计成可独立替换，改一个不影响其它。
- **灰色歌曲**（如网易云部分周杰伦曲目）属于平台版权下架，任何账号都放不出来，
  此时会自动切到 QQ 音乐。
- **B 站音源是视频音轨**，没有平台级音质分级，热门 MV 通常 128k–192k；且没有歌词。
- **SMTC 发布器依赖 .NET 10 运行时**；没有的话它静默不启动，软件本身照常能用。
- **网易云会员到期时间拿不到**：接口只给 `vipType`（等级），不给有效期。
  所以只能报「已失效」，报不了「还有几天到期」。

---

## 贡献

欢迎提 Issue 和 PR，但请先看 [CONTRIBUTING.md](CONTRIBUTING.md)。
提交 bug 时请附上「设置 → 导出诊断信息」里的内容（脱敏后的版本、日志摘要）。

---

## License

[MIT](LICENSE)
