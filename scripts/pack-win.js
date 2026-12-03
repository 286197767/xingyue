// 打包 Windows 桌面版。
//
//   npm run build:smtc   # 先编 SMTC 发布器（需要 .NET SDK）
//   npm run build:win    # 再打包 Electron
//
// 若打包时卡在下载 electron 压缩包（ECONNRESET），先在本机起个镜像：
//   （见 README「打包」一节）然后设 ELECTRON_MIRROR 再跑。

const path = require('path');
const fs = require('fs');
const packager = require('electron-packager');

const root = path.join(__dirname, '..');
const smtcOut = path.join(root, 'smtc', 'bin', 'Release', 'net10.0-windows10.0.19041.0');
const stage = path.join(root, '.pack', 'smtc');
const APP_NAME = '星月知音';

function stageSmtc() {
  const exe = path.join(smtcOut, 'MusicBridgeSmtc.exe');
  if (!fs.existsSync(exe)) {
    console.error('缺少 smtc 产物：' + exe);
    console.error('先跑 npm run build:smtc');
    process.exit(1);
  }
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  for (const name of fs.readdirSync(smtcOut)) {
    // .pdb 是调试符号，交付包不需要
    if (name.endsWith('.pdb')) continue;
    fs.copyFileSync(path.join(smtcOut, name), path.join(stage, name));
  }
  console.log('smtc 已就位：' + stage);
}

async function main() {
  stageSmtc();
  // 输出到新目录：沙箱的 safe-delete 会拦 fs.rm，packager 无法清理旧产物。
  // 换一个不存在的目录，就完全不需要删东西。
  const out = process.env.XY_OUT || path.join(root, 'dist-v140');
  const appPaths = await packager({
    dir: root,
    out,
    name: APP_NAME,
    platform: 'win32',
    arch: 'x64',
    icon: path.join(root, 'electron', 'icon.ico'),
    // 不让 packager 自己删旧目录：沙箱的 safe-delete 会拦 fs.rm，
    // 表现是 tryTrash → tryRm 抛错、整个打包失败。
    // 所以先把 dist/<name>-win32-x64 手动删掉，再以 overwrite:false 打包。
    overwrite: false,
    prune: true,
    asar: false,
    appVersion: require(path.join(root, 'package.json')).version,
    extraResource: [stage],
    ignore: [
      /^\/\.pack($|\/)/,
      /^\/\.tmpmirror($|\/)/,
      /^\/dist($|\/)/,
      /^\/dist-v140($|\/)/,
      /^\/data($|\/)/, // 登录态不能进交付包
      /^\/smtc\/(bin|obj)($|\/)/,
      /^\/\.workbuddy($|\/)/,
      /^\/\.git($|\/)/,
      // 历次打包产物：setup / setup2 / … / setup10，加起来能有好几个 G。
      // 不排除的话 electron-packager 会老老实实全量复制一遍，看起来就是「卡住不动」。
      /^\/setup\d*($|\/)/,
      /^\/release($|\/)/,
      /^\/installer($|\/)/,
      /^\/android($|\/)/,
      /^\/scripts($|\/)/,
      /^\/\.github($|\/)/,
      /^\/tsconfig\.json$/,
      /^\/ui-check\.js$/,
      /^\/.*\.log$/,
      /^\/.*\.md$/,
    ],
  });
  console.log('\n打包完成：');
  for (const p of appPaths) console.log('  ' + p);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
