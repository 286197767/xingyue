/* 播放器内核（浏览器端）。
 *
 * 为什么单独拆出来：
 *   app.js 里原本有 7 个 `audio.addEventListener` 散在一百多行范围内，
 *   每个都自己调 playerEvent 上报。加一种事件（durationchange / buffering）
 *   要改好几处，漏一处就出现「树莓派进度不动」「切歌时长 0」这类问题。
 *
 * 职责边界：
 *   Player 只负责「听音频元素发生了什么」，然后 emit 语义事件。
 *   它不碰 DOM、不弹 toast、不发网络请求 —— 界面怎么画、要不要报给服务端，
 *   全由 app.js 决定。
 *
 * 用法：
 *   const audio = document.querySelector('#audio');
 *   const player = createPlayer(audio);
 *   player.on('play', () => { ... });
 *   player.setSrc('/api/stream?u=...');
 *   await player.play();
 */
(function (global) {
  'use strict';

  function clamp01(v) {
    const n = Number(v);
    if (!isFinite(n)) return 0;
    return Math.max(0, Math.min(1, n));
  }

  /**
   * @param {HTMLAudioElement} el
   * @returns {{
   *   el: HTMLAudioElement,
   *   on: (type: string, fn: (payload?: any) => void) => () => void,
   *   off: (type: string, fn: Function) => void,
   *   setSrc: (url: string) => void,
   *   play: () => Promise<void>,
   *   pause: () => void,
   *   toggle: () => Promise<void>,
   *   seek: (sec: number) => number,
   *   setVolume: (v: number, muted?: boolean) => { volume: number, muted: boolean },
   *   state: () => object,
   *   dispose: () => void
   * }}
   */
  function createPlayer(el) {
    if (!el) throw new Error('createPlayer: 需要一个 <audio> 元素');

    const handlers = new Map(); // type -> Set<fn>

    /** 内部状态快照（只读用，外部通过 state() 拿副本） */
    const st = {
      playing: false,
      ready: false,
      duration: 0,
      position: 0,
      volume: clamp01(el.volume),
      muted: !!el.muted,
    };

    function emit(type, payload) {
      const set = handlers.get(type);
      if (!set || !set.size) return;
      for (const fn of set) {
        try {
          fn(payload);
        } catch (e) {
          // 一个监听器炸了不能影响其它监听器，更不能中断音频
          console.warn(`[player] "${type}" 监听器抛异常：`, e);
        }
      }
    }

    function on(type, fn) {
      if (typeof fn !== 'function') return () => {};
      if (!handlers.has(type)) handlers.set(type, new Set());
      handlers.get(type).add(fn);
      return () => off(type, fn);
    }

    function off(type, fn) {
      const set = handlers.get(type);
      if (set) set.delete(fn);
    }

    /* ---------------- 绑定音频事件 ---------------- */

    const onPlay = () => {
      st.playing = true;
      emit('play', { pos: el.currentTime || 0 });
    };

    const onPause = () => {
      st.playing = false;
      // 播完自然停下也会触发 pause。这里不能直接吞掉 —— 界面还要把图标切回
      // 「播放」。所以照常 emit，用 ended 标记让调用方决定要不要上报。
      emit('pause', { pos: el.currentTime || 0, ended: !!el.ended });
    };

    const onEnded = () => {
      st.playing = false;
      st.position = st.duration || el.currentTime || 0;
      emit('ended', {});
    };

    const onSeeked = () => {
      st.position = el.currentTime || 0;
      emit('seek', { pos: st.position });
    };

    const onLoaded = () => {
      st.ready = true;
      st.duration = isFinite(el.duration) ? el.duration : 0;
      emit('meta', { duration: st.duration });
    };

    // 有些流媒体 duration 会晚一步才正确（先 Infinity 再变具体值），
    // 只靠 loadedmetadata 会漏掉这种情况
    const onDurationChange = () => {
      if (!isFinite(el.duration)) return;
      if (Math.abs(el.duration - st.duration) < 0.5) return;
      st.duration = el.duration;
      emit('meta', { duration: st.duration });
    };

    const onTimeUpdate = () => {
      st.position = el.currentTime || 0;
      emit('time', { pos: st.position, duration: st.duration });
    };

    const onError = () => {
      // 清空 src 时浏览器也会触发 error，那是噪音
      if (!el.src) return;
      emit('error', {
        code: (el.error && el.error.code) || 0,
        message: (el.error && el.error.message) || '',
      });
    };

    const onVolumeChange = () => {
      st.volume = clamp01(el.volume);
      st.muted = !!el.muted;
      emit('volume', { volume: st.volume, muted: st.muted });
    };

    const onWaiting = () => emit('buffering', { on: true });
    const onPlaying = () => emit('buffering', { on: false });

    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('ended', onEnded);
    el.addEventListener('seeked', onSeeked);
    el.addEventListener('loadedmetadata', onLoaded);
    el.addEventListener('durationchange', onDurationChange);
    el.addEventListener('timeupdate', onTimeUpdate);
    el.addEventListener('error', onError);
    el.addEventListener('volumechange', onVolumeChange);
    el.addEventListener('waiting', onWaiting);
    el.addEventListener('playing', onPlaying);

    /* ---------------- 对外控制 ---------------- */

    function setSrc(url) {
      st.ready = false;
      st.duration = 0;
      st.position = 0;
      el.src = url;
    }

    function seek(sec) {
      const d = isFinite(el.duration) ? el.duration : 0;
      const n = Number(sec);
      const t = Math.max(0, Math.min(d > 0 ? d : 1e9, isFinite(n) ? n : 0));
      el.currentTime = t;
      st.position = t;
      return t;
    }

    function setVolume(v, muted) {
      const n = clamp01(v);
      el.volume = n;
      st.volume = n;
      if (muted !== undefined) {
        el.muted = !!muted;
        st.muted = !!muted;
      }
      return { volume: st.volume, muted: st.muted };
    }

    function dispose() {
      handlers.clear();
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('ended', onEnded);
      el.removeEventListener('seeked', onSeeked);
      el.removeEventListener('loadedmetadata', onLoaded);
      el.removeEventListener('durationchange', onDurationChange);
      el.removeEventListener('timeupdate', onTimeUpdate);
      el.removeEventListener('error', onError);
      el.removeEventListener('volumechange', onVolumeChange);
      el.removeEventListener('waiting', onWaiting);
      el.removeEventListener('playing', onPlaying);
    }

    return {
      el,
      on,
      off,
      setSrc,
      play: () => el.play(),
      pause: () => el.pause(),
      toggle: () => (el.paused ? el.play() : (el.pause(), Promise.resolve())),
      seek,
      setVolume,
      state: () => ({
        ...st,
        paused: el.paused,
        ended: el.ended,
        hasSrc: !!el.src,
      }),
      dispose,
    };
  }

  global.createPlayer = createPlayer;
})(typeof window !== 'undefined' ? window : globalThis);
