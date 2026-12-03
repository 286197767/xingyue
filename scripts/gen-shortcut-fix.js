// 生成一个带 BOM 的 PowerShell 脚本：重建桌面快捷方式并刷新图标缓存。
// （PowerShell 5.1 读无 BOM 的 UTF-8 中文会乱码，所以这里显式加 BOM）
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const EXE = path.join(ROOT, 'dist', '星月知音-win32-x64', '星月知音.exe');
const LNK = path.join(process.env.USERPROFILE, 'Desktop', '星月知音.exe - 快捷方式.lnk');

const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";

const lines = [
  '$ErrorActionPreference = "Stop"',
  // PowerShell 单引号字符串里反斜杠是字面量，避免 JSON 转义带来的双反斜杠
  `$exe = ${q(EXE)}`,
  `$lnk = ${q(LNK)}`,
  'Write-Output ("exe exists: " + (Test-Path $exe))',
  '$ws = New-Object -ComObject WScript.Shell',
  '$sc = $ws.CreateShortcut($lnk)',
  '$sc.TargetPath = $exe',
  '$sc.WorkingDirectory = (Split-Path $exe)',
  '$sc.IconLocation = ($exe + ",0")',
  '$sc.Save()',
  'Write-Output ("saved: " + $lnk)',
  'Write-Output ("verify target: " + $ws.CreateShortcut($lnk).TargetPath)',
  'Write-Output ("lnk bytes: " + (Get-Item $lnk).Length)',
  '& ie4uinit.exe -show',
  'Write-Output "icon cache refreshed"',
];

const out = path.join(process.env.TEMP || 'C:/Temp', 'fix-lnk.ps1');
fs.writeFileSync(out, '\ufeff' + lines.join('\r\n') + '\r\n', 'utf8');
console.log('written ' + out);
