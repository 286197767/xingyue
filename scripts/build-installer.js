// 构建安装包（Windows NSIS）。
//
// 1) 输出目录每次都必须是全新的：WorkBuddy 文件代理 / 杀毒实时扫描会长期占用
//    win-unpacked 里的大文件，复用目录会出现 EBUSY / EPERM。
//    默认在项目根下自动挑 setup / setup2 / setup3 …；
//    设置 XY_BUILD_OUT 可把产物放到别的盘（例如 F:\WorkBuddy\xingyue-installer）。
// 2) electron-builder 的 editWindowsResources 会把 ~250MB 的 星月知音.exe
//    读出、改图标与版本资源、再整体写回。刚落地的 exe 若正被独占扫描，会报
//    EPERM: operation not permitted, open '...星月知音.exe'。
//    出现这种情况时自动回退：加 -c.win.signAndEditExecutable=false 重新构建，
//    跳过 exe 资源编辑与签名（exe 图标/版本信息沿用 Electron 默认值，功能不受影响）。
// 3) 成功与否以「真正的安装包文件」为准。管道 exit code 和 electron-builder
//    日志里的 ⨯ 都可能骗人（例如 `| tee` 让 shell 返回 0）。
//
// 用法: node scripts/build-installer.js
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const outRoot = process.env.XY_BUILD_OUT
  ? path.resolve(process.env.XY_BUILD_OUT)
  : root;

function nextDir() {
  let n = 1;
  let dir = 'setup';
  while (fs.existsSync(path.join(outRoot, dir))) {
    n += 1;
    dir = 'setup' + n;
  }
  return dir;
}

// 本机 node_modules/electron/dist 已是完整 Electron 发行版，直接复用，
// 省掉联网下 zip（国内网络经常下到一半 socket hang up）。
const electronDist = path.join(root, 'node_modules', 'electron', 'dist');
const useLocalElectron = fs.existsSync(path.join(electronDist, 'electron.exe'));

function findInstaller(out) {
  let files = [];
  try {
    files = fs.readdirSync(out);
  } catch {
    return null;
  }
  const hit = files.find(
    (f) => /^星月知音-Setup-.*\.exe$/.test(f) && !f.includes('__uninstaller')
  );
  return hit ? path.join(out, hit) : null;
}

function run(dir, extra) {
  const out = path.join(outRoot, dir);
  const args = [
    'electron-builder', '--win', 'nsis',
    '-c.directories.output=' + out,
    ...(useLocalElectron ? ['-c.electronDist=' + electronDist] : []),
    ...extra,
  ];
  console.log('输出目录: ' + out);
  if (useLocalElectron) console.log('复用本地 Electron: ' + electronDist);
  else console.log('本地没有 Electron dist，将联网下载（建议先 npm i electron）');

  const res = spawnSync('npx', args, {
    cwd: root,
    shell: true,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  const text = (res.stdout || '') + (res.stderr || '');
  process.stdout.write(text);
  if (res.error) console.error('spawn error: ' + res.error.message);

  const exe = findInstaller(out);
  let size = 0;
  try { size = fs.statSync(exe).size; } catch {}
  const ok = res.status === 0 && !res.error && !text.includes('⨯') && size > 50 * 1024 * 1024;
  return { ok, text, exe, size };
}

let r = run(nextDir(), []);

if (!r.ok && (/EPERM/.test(r.text) || /editWindowsResources/.test(r.text))) {
  console.log(
    '\n[自动回退] exe 资源编辑被占用，改用 signAndEditExecutable=false 重新构建。' +
    '\n           exe 图标/版本信息将沿用 Electron 默认值，功能与安装流程不受影响。'
  );
  r = run(nextDir(), ['-c.win.signAndEditExecutable=false']);
}

if (r.ok) {
  console.log('\n构建成功: ' + r.exe + '  (' + r.size + ' bytes)');
  process.exit(0);
}
console.error('\n构建失败，未生成可用安装包。请查看上面的 electron-builder 日志。');
process.exit(1);
