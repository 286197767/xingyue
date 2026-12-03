// @ts-check
/* SSE 广播：前端订阅 /api/events 接收远程控制指令（树莓派发 next/pause 等）。
 *
 * 注意：这里只广播「控制指令」，不广播播放状态。
 * 状态由前端轮询 /api/nowplaying 或读 player 快照，避免两套推送互相打架。
 */
const clients = new Set();

const CONTROL_ACTIONS = [
  'play',
  'pause',
  'toggle',
  'next',
  'prev',
  'volume',
  'mute',
  'seek',
  'forward',
  'rewind',
  // 多设备用：让页面直接切到某一首并从指定位置开始
  'play-track',
];

function add(res) {
  clients.add(res);
}

function remove(res) {
  clients.delete(res);
}

function broadcast(obj) {
  const line = 'data: ' + JSON.stringify(obj) + '\n\n';
  for (const res of clients) {
    try {
      res.write(line);
    } catch {
      clients.delete(res);
    }
  }
}

function runControl(action, value) {
  if (!CONTROL_ACTIONS.includes(action)) {
    return { ok: false, error: 'action 只支持: ' + CONTROL_ACTIONS.join(' / ') };
  }
  broadcast({ type: 'control', action, value });
  return { ok: true, action, ...(value !== undefined ? { value } : {}) };
}

module.exports = { clients, add, remove, broadcast, runControl, CONTROL_ACTIONS };
