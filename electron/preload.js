// 渲染进程和主进程之间唯一的桥：只暴露明确需要的几个方法
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('xingyue', {
  // 把自定义快捷键交给主进程注册成「系统全局快捷键」：
  // list: [{ key, ctrl, shift, alt, action }]，返回 { ok: [...], failed: [...], skipped: [...] }
  setGlobalHotkeys: (list) => ipcRenderer.invoke('hotkeys:set-global', list),
});
