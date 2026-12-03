# 贡献指南

感谢愿意帮忙。这个项目是单人维护的小工具，所以流程尽量轻，但有几条底线。

## 先读这个

- [DISCLAIMER.md](DISCLAIMER.md) —— **不接受**任何破解、绕过付费、共享账号相关的贡献
- [ARCHITECTURE.md](ARCHITECTURE.md) —— 各模块职责、状态机规则、已知的坑

## 报告 Bug

开 Issue 前先搜一下有没有重复。提交时请带上：

1. **版本**：应用「设置」里能看到，或 `package.json` 的 `version`
2. **平台**：Windows / macOS / Linux，以及系统版本
3. **复现步骤**：越具体越好，比如「搜索『晴天』→ 点第三首 → 播放到 1:20 时卡住」
4. **期望行为 / 实际行为**
5. **日志**：`%TEMP%\xingyue-error.log` 和 `%TEMP%\xingyue-main.log` 的最后几十行
   （Windows；macOS/Linux 在 `$TMPDIR`）

> 日志里可能含歌曲名，但**不含 cookie**。贴之前扫一眼有没有不想公开的内容。

## 提功能建议

说明「你想解决什么问题」比「你想要什么功能」有用得多。
比如「我想在锁屏时也能切歌」比「加一个锁屏控制」更好，因为前者能引出多种实现方案。

## 提交代码

### 环境

Node **≥ 22.5**（存储层用了内置 `node:sqlite`）。
Electron 跑则需 **≥ 30**。

```bash
npm install
npm run check     # 提交前必须通过
```

### 代码约定

| 约定 | 说明 |
|---|---|
| **零运行时依赖** | 除了 `qrcode`，后端不引入第三方包。新依赖需要充分理由 |
| **不上 TypeScript** | 用 JSDoc + `// @ts-check`，保持「克隆下来就能跑」 |
| **新文件第一行** | 写 `// @ts-check`，然后跑一次 `npm run typecheck` |
| **中文注释** | 解释「为什么这么做」，而不是「这行在做什么」 |
| **错误处理** | 后端所有异步入口都要有 `.catch()`，别让异常带走主进程 |
| **不加 emoji 到代码里** | 日志和注释用文字描述 |

### 必须通过

```bash
npm run check
```

它等于 `tsc --noEmit` + 三套测试（Player 37 / 后端 35 / 存储 29）。
CI 也会跑同样的东西，红了不会合。

### 改了这些地方要特别小心

- `lib/player.js` —— 播放状态机的唯一真相源，改之前先看 ARCHITECTURE.md 第 4 节
- `lib/db.js` —— 动了 schema 就要写增量迁移，并且保证旧库能升上来
- `routes/index.js` —— 路由键名必须严格是 `"GET /api/xxx"`，写错会启动失败
- `lib/sources.js` 的 `getLyric()` —— 它同时服务 PC 和树莓派，改返回格式要两边都验证

## 不要提交

`.gitignore` 已经挡住了，但还是提醒一下：

- `data/` 目录（里面有 `music.db` 和登录凭据）
- `node_modules/`、`dist/`、`setup*/`、`.pack/`
- 任何 `.env`、密钥、抓包得到的 cookie

如果不小心提交了凭据，**立刻**改密码并在 Issue 里说明，别只 revert——
git 历史里还在。

## 提交信息

不用严格遵循 Conventional Commits，但请说清楚「改了什么、为什么」：

```
播放：修复切歌后进度条停在上一首的问题

player.setSrc() 没有重置 position，导致 /api/nowplaying 上报旧值。
现在 setSrc 会把 position 归零。
```

## PR

- 一个 PR 只做一件事，别把重构和功能混在一起
- 说明你的测试方式（手动点了哪些、加了哪些断言）
- 界面改动请附截图或录屏
- 我会尽量在几天内回复，如果两周没动静可以 @ 我
