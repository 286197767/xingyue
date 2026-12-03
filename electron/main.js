// 星月知音桌面版主进程：启动内置服务 + 开一个原生窗口（Chromium 内核，不用浏览器）
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { app, BrowserWindow, Menu, shell, dialog, globalShortcut, ipcMain, Tray, nativeImage } = require('electron');

// Windows 的系统"媒体控制中心"、以及读它的程序（HASS.Agent / 树莓派自制屏等）
// 都靠 AppUserModelID 认人，必须和 SMTC 发布器（smtc/Shortcut.cs）保持一致。
const APP_ID = 'com.xingyue.zhiyin';
const APP_NAME = '星月知音';

// 数据目录固定用英文路径，不跟随应用名（改中文名后 Electron 默认会落到
// %APPDATA%\星月知音，中文路径容易出问题，改名也会丢数据）。
// 注意：必须在 requestSingleInstanceLock 之前设置。
const DATA_ROOT = path.join(app.getPath('appData'), 'xingyue-zhiyin');
fs.mkdirSync(DATA_ROOT, { recursive: true });
app.setPath('userData', DATA_ROOT);

if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

// Chromium 内置的 SMTC 集成（Chrome 播视频/音乐时系统媒体面板能控制就是它）。
// Electron 默认不开，打开后页面里的 navigator.mediaSession 会桥到 Windows 的
// 系统媒体控制，会话直接挂在 app.setAppUserModelId 设置的 AUMID 名下。
app.commandLine.appendSwitch('enable-features', 'MediaSessionService');

let win = null;
let server = null;
let smtcProc = null;
let tray = null;
let quitting = false;   // 托盘「退出」或系统关机置 true，此时关闭窗口才是真关闭
let hasLock = false;    // 是否拿到单实例锁；没拿到就不许再初始化服务
let mediaKeyRetryTimer = null;
let hideTipShown = false;

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ---- 系统托盘 ----
// 关闭窗口 = 隐藏到托盘，音乐继续播；真正退出走托盘右键菜单。
function createTray() {
  if (tray || process.platform !== 'win32') return;
  try {
    tray = new Tray(path.join(__dirname, 'icon.ico'));
    tray.setToolTip(APP_NAME + '（关闭窗口后仍在播放）');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示主界面', click: () => showWindow() },
        { type: 'separator' },
        {
          label: '退出',
          click: () => {
            quitting = true;
            app.quit();
          },
        },
      ])
    );
    tray.on('click', () => showWindow());
    tray.on('double-click', () => showWindow());
  } catch (e) {
    logToFile('tray: create failed ' + ((e && e.message) || e));
  }
}

function notifyHiddenOnce() {
  if (hideTipShown || !tray) return;
  hideTipShown = true;
  try {
    // Win10/11 上 balloon 会显示成右下角通知
    tray.displayBalloon({
      icon: nativeImage.createFromPath(path.join(__dirname, 'icon.ico')),
      title: APP_NAME,
      content: '已最小化到托盘，音乐继续播放。点托盘图标可回到主界面。',
    });
  } catch {}
}

// 桌面进程的 stdout 在 Windows GUI 模式下拿不到，排查问题时看这个文件
function logToFile(msg) {
  try {
    const line = `${new Date().toISOString()} ${msg}\n`;
    fs.appendFileSync(path.join(require('os').tmpdir(), 'xingyue-main.log'), line);
  } catch {}
}

// 主进程异常必须落盘：GUI 模式下 stdout 不可见，否则「突然消失」无从查起
process.on('unhandledRejection', (r) =>
  logToFile('unhandledRejection ' + ((r && (r.stack || r.message)) || r)));
process.on('uncaughtException', (e) =>
  logToFile('uncaughtException ' + ((e && e.stack) || e)));

// 支持命令行创建桌面快捷方式：星月知音.exe --create-shortcut
if (process.argv.includes('--create-shortcut')) {
  app.whenReady().then(() => {
    const lnk = path.join(app.getPath('desktop'), APP_NAME + '.lnk');
    const ok = shell.writeShortcutLink(lnk, 'create', {
      target: process.execPath,
      cwd: path.dirname(process.execPath),
      icon: process.execPath,
      iconIndex: 0,
      description: APP_NAME + ' - 网易云 / QQ音乐 / B站 三平台播放器',
      appUserModelId: APP_ID,
    });
    console.log(ok ? '快捷方式已创建: ' + lnk : '创建失败');
    app.exit(ok ? 0 : 1);
  });
} else if (!app.requestSingleInstanceLock()) {
  // 已有实例在托盘里：立刻退出，绝不能再跑下面的 whenReady 初始化。
  // 否则第二个实例也会去 listen 端口、拉 SMTC、抢全局快捷键，然后被 quit，
  // 日志里就多出一条「启动后无声消失」的假记录，还和第一个实例抢资源。
  app.quit();
} else {
  hasLock = true;
  app.on('second-instance', () => {
    // 已在托盘里时，再次启动 = 把主界面拉回来
    showWindow();
  });
}

function findFreePort(start) {
  return new Promise((resolve) => {
    const net = require('net');
    const srv = net.createServer();
    srv.listen(start, () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', () => resolve(findFreePort(start + 1)));
  });
}

async function startServer() {
  // 登录态存到用户数据目录（打包后 asar 只读）
  const dataDir = path.join(app.getPath('userData'), 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  process.env.MB_DATA_DIR = dataDir;

  const port = await findFreePort(7788);
  process.env.PORT = String(port);
  // 桌面版监听局域网：树莓派 / 手机可以直接访问播放页和 /api/nowplaying
  process.env.MB_HOST = process.env.MB_HOST || '0.0.0.0';
  server = require(path.join(__dirname, '..', 'server.js'));
  // 等 server 起来
  await new Promise((resolve) => {
    const check = () => {
      const net = require('net');
      const s = net.connect(port, '127.0.0.1', () => {
        s.destroy();
        resolve();
      });
      s.on('error', () => setTimeout(check, 200));
    };
    check();
  });
  return port;
}

// ---- 系统媒体控制（SMTC）发布器 ----
// Electron 自己没法把播放状态上报给 Windows 的 SMTC（MediaSessionService 开关无效），
// 树莓派 / HASS.Agent 读的偏偏就是 SMTC。所以随应用拉起一个小的 C# 进程：
// 它轮询 /api/nowplaying，把歌名/歌手/封面写进一个真正的 SMTC 会话，
// 同时把系统媒体键（播放/暂停/切歌）转发回 /api/control。
function resolveSmtcExe() {
  const candidates = [
    // 打包后：resources/smtc/MusicBridgeSmtc.exe
    process.resourcesPath && path.join(process.resourcesPath, 'smtc', 'MusicBridgeSmtc.exe'),
    // 开发时：smtc/bin/Release/net10.0-windows10.0.19041.0/MusicBridgeSmtc.exe
    path.join(__dirname, '..', 'smtc', 'bin', 'Release', 'net10.0-windows10.0.19041.0', 'MusicBridgeSmtc.exe'),
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

function startSmtc(port) {
  if (process.platform !== 'win32') return;
  const exe = resolveSmtcExe();
  if (!exe) {
    logToFile('smtc: exe not found, resourcesPath=' + process.resourcesPath);
    return;
  }
  try {
    smtcProc = spawn(exe, [String(port), '--app', process.execPath], {
      cwd: path.dirname(exe),
      stdio: 'ignore',
      windowsHide: true,
    });
    logToFile(`smtc: spawned pid=${smtcProc.pid} exe=${exe} port=${port}`);
    smtcProc.on('error', (e) => {
      logToFile('smtc: error ' + (e && e.message));
      smtcProc = null;
    });
    smtcProc.on('exit', (code) => {
      logToFile('smtc: exited code=' + code);
      smtcProc = null;
    });
  } catch (e) {
    logToFile('smtc: spawn threw ' + (e && e.message));
    smtcProc = null;
  }
}

function stopSmtc() {
  const p = smtcProc;
  smtcProc = null;
  if (!p) return;
  try { p.kill(); } catch {}
}

function createWindow(port) {
  win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 1024,
    minHeight: 700,
    title: APP_NAME,
    backgroundColor: '#f6f7f9',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  Menu.setApplicationMenu(null);
  win.loadURL(`http://127.0.0.1:${port}`);

  // 外部链接（比如头像、封面原图）交给系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http')) shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('render-process-gone', (e, details) => {
    logToFile('render-process-gone ' + JSON.stringify(details));
    // 旧写法只弹一个错误框，窗口随后被销毁会触发 window-all-closed，
    // 整个应用（连同正在播放的音乐）就没了。这里直接自动重载页面。
    try {
      if (win && !win.isDestroyed()) setTimeout(() => win.reload(), 300);
    } catch (err) {
      logToFile('render reload failed ' + ((err && err.message) || err));
    }
  });

  // 关闭按钮 → 隐藏到托盘（音乐继续），只有托盘「退出」才真关
  win.on('close', (e) => {
    logToFile(`close event: quitting=${quitting} visible=${win.isVisible()}`);
    if (!quitting) {
      e.preventDefault();
      win.hide();
      notifyHiddenOnce();
    }
  });

  createTray();

  // 窗口起来之后再拉 SMTC，避免和服务启动抢时间
  startSmtc(port);

  registerMediaKeys();
}

// 键盘上的多媒体键：切歌 / 播放暂停（应用不在前台也能用）
function registerMediaKeys() {
  const press = (id) =>
    win &&
    win.webContents
      .executeJavaScript(`(()=>{const b=document.getElementById('${id}'); if(b) b.click();})()`)
      .catch(() => {});
  const keys = [
    ['MediaPlayPause', 'btn-play'],
    ['MediaNextTrack', 'btn-next'],
    ['MediaPreviousTrack', 'btn-prev'],
  ];
  const ok = [];
  const failed = [];
  keys.forEach(([key, id]) => {
    try {
      if (globalShortcut.register(key, () => press(id))) ok.push(key);
      else failed.push(key);
    } catch {
      failed.push(key);
    }
  });
  logToFile(`media keys: ok=[${ok.join(',')}] failed=[${failed.join(',')}]`);
  // 媒体键常被系统 SMTC 会话 / 别的播放器临时占住（日志出现过三个全 failed）。
  // 启动那一刻抢不到不代表永远抢不到，隔几秒只补还缺的那几个。
  if (failed.length && !mediaKeyRetryTimer) {
    let tries = 0;
    mediaKeyRetryTimer = setInterval(() => {
      tries += 1;
      let got = 0;
      let remain = 0;
      keys.forEach(([key, id]) => {
        try {
          if (globalShortcut.isRegistered(key)) return;
          if (globalShortcut.register(key, () => press(id))) got += 1;
          else remain += 1;
        } catch { remain += 1; }
      });
      logToFile(`media keys retry#${tries}: newly=${got} remain=${remain}`);
      if (remain === 0 || tries >= 5) {
        clearInterval(mediaKeyRetryTimer);
        mediaKeyRetryTimer = null;
      }
    }, 3000);
  }
}

// ---- 自定义快捷键的全局注册 ----
// 设置页里改的快捷键，除了在窗口内生效，还可以注册成系统级：
// 应用最小化 / 失焦时按键照样触发。纯按键（空格、字母）不能全局注册，
// 否则会抢掉系统里所有打字输入，只允许带修饰键的组合或 F1~F12。
function toAccelerator(h) {
  if (!h || !h.key) return null;
  const key = String(h.key);
  const map = {
    space: 'Space',
    arrowleft: 'Left',
    arrowright: 'Right',
    arrowup: 'Up',
    arrowdown: 'Down',
    enter: 'Enter',
    backspace: 'Backspace',
    delete: 'Delete',
    home: 'Home',
    end: 'End',
    pageup: 'PageUp',
    pagedown: 'PageDown',
    insert: 'Insert',
    plus: 'Plus',
    minus: 'Minus',
  };
  let k = null;
  if (/^f([1-9]|1[0-2])$/.test(key)) k = key.toUpperCase();
  else if (key.length === 1) k = key.toUpperCase();
  else if (map[key]) k = map[key];
  if (!k) return null;
  const parts = [];
  if (h.ctrl) parts.push('CommandOrControl');
  if (h.alt) parts.push('Alt');
  if (h.shift) parts.push('Shift');
  parts.push(k);
  return parts.join('+');
}

// 有些组合（本机实测 CommandOrControl+Alt+方向键）Electron 的
// globalShortcut.register 会返回 false，尽管 Win32 RegisterHotKey 自己能注册
// 成功。以前这种情况只 toast「只在窗口内生效」，后台快捷键就彻底废了。
// 这里按键字母不动，只换修饰键逐组重试，保证后台一定有一组能用的。
function altBindings(item) {
  const out = [];
  const variants = [
    { ...item, alt: false, shift: true },     // Ctrl+Alt+X  ->  Ctrl+Shift+X
    { ...item, shift: true },                 // Ctrl+Alt+Shift+X
    { ...item, ctrl: true, alt: false, shift: true },
  ];
  for (const v of variants) {
    const acc = toAccelerator(v);
    if (!acc || out.some((x) => x.acc === acc)) continue;
    out.push({ acc, binding: {
      key: v.key, ctrl: !!v.ctrl, shift: !!v.shift, alt: !!v.alt,
    } });
  }
  return out;
}

function applyGlobalHotkeys(list) {
  // unregisterAll 会连媒体键一起清掉，所以最后补回 registerMediaKeys()
  try {
    globalShortcut.unregisterAll();
  } catch {}
  const ok = [];
  const failed = [];
  const skipped = [];
  const fallback = [];
  for (const item of list || []) {
    const acc = toAccelerator(item);
    if (!acc) {
      skipped.push(item && item.key);
      continue;
    }
    try {
      if (globalShortcut.isRegistered(acc)) {
        skipped.push(acc);
        continue;
      }
      let bound = acc;
      let binding = null;
      if (!globalShortcut.register(acc, () => fireHotkey(item.action))) {
        for (const alt of altBindings(item)) {
          if (globalShortcut.isRegistered(alt.acc)) continue;
          if (globalShortcut.register(alt.acc, () => fireHotkey(item.action))) {
            bound = alt.acc;
            binding = alt.binding;
            break;
          }
        }
      }
      if (!binding && !globalShortcut.isRegistered(bound)) {
        failed.push(acc);
        continue;
      }
      ok.push(bound);
      if (binding) fallback.push({ action: item.action, from: acc, to: bound, binding });
    } catch {
      failed.push(acc);
    }
  }
  registerMediaKeys();
  logToFile(`global hotkeys: ok=[${ok.join(',')}] failed=[${failed.join(',')}] skipped=[${skipped.join(',')}] fallback=[${fallback.map((f) => f.from + '->' + f.to).join(',')}]`);
  return { ok, failed, skipped, fallback };
}

// 全局快捷键触发时把动作转交给页面里统一的 runHotkey
function fireHotkey(action) {
  if (!win || win.isDestroyed()) {
    logToFile('fireHotkey: no window, action=' + action);
    return;
  }
  win.webContents
    .executeJavaScript(
      `(()=>{const f=window.__runHotkey; if(typeof f!=='function') return false; f(${JSON.stringify(action)}); return true;})()`
    )
    .then((done) => {
      // 页面脚本没跑完 / 正在 reload 时，全局快捷键会「按了没反应」。
      // 以前异常被直接吞掉，现在留一条证据方便定位。
      if (!done) logToFile('fireHotkey: page not ready, action=' + action);
    })
    .catch((e) => logToFile('fireHotkey failed action=' + action + ' ' + ((e && e.message) || e)));
}

ipcMain.handle('hotkeys:set-global', (e, list) => applyGlobalHotkeys(list));

app.on('before-quit', () => {
  // 真退出：允许窗口关闭、清掉托盘图标
  quitting = true;
  if (tray) {
    try { tray.destroy(); } catch {}
    tray = null;
  }
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  stopSmtc();
});

app.whenReady().then(async () => {
  if (!hasLock) return;   // 单实例锁没拿到，别再启动服务
  logToFile('ready, argv=' + process.argv.join(' '));
  try {
    const port = await startServer();
    logToFile('server on ' + port);
    createWindow(port);
  } catch (e) {
    logToFile('startup failed ' + ((e && e.stack) || e));
    dialog.showErrorBox(APP_NAME + ' 启动失败', String((e && e.stack) || e));
    app.quit();
  }
});

app.on('window-all-closed', () => {
  // 只有用户明确从托盘退出 / 系统关机时才结束进程。
  // 渲染层异常导致窗口被销毁时，不能顺带把整个应用和音乐一起关掉。
  if (quitting) app.quit();
});
