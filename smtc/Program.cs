// MusicBridgeSmtc — 把「星月知音」的播放状态发布到 Windows 系统媒体控制（SMTC）。
//
// 为什么是 MediaPlayer？
//   Windows 只给「本进程有活跃音频流」的程序建 SMTC 会话。Spotify / 网易云 / QQ音乐
//   这些播放器本身就是音频程序，播放时天然满足；而星月知音的音频跑在 Electron 的
//   网页层（Chromium），本进程只写元数据、没有音频流，系统就不会给它会话。
//   微软官方文档的原话是：从 Win10 1607 起，推荐用 MediaPlayer 类播放媒体，因为它
//   提供与 SMTC 的自动集成。所以这里用一个 MediaPlayer 播放**内存里的静音音轨**
//   来承载媒体会话，再手动改写 DisplayUpdater 的元数据——
//   会话是官方机制建立的，静音只是为了让这个辅助进程不出声。
//
// 另外两件必须做的事（缺一个会话就不出现在系统列表里）：
//   · 进程设 AppUserModelID，并在开始菜单维护一个带该 AUMID 的快捷方式
//   · HTTP 请求禁用系统代理，否则连 127.0.0.1 都会被 Clash 之类的代理劫持
//
// 用法: MusicBridgeSmtc.exe [port]，默认 7788。

using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using MusicBridgeSmtc;
using Windows.Media;
using Windows.Media.Core;
using Windows.Media.Playback;
using Windows.Storage.Streams;

internal static class Native
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    internal static extern IntPtr GetModuleHandleW(string lpModuleName);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    internal static extern int SetCurrentProcessExplicitAppUserModelID(string appID);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    internal static extern ushort RegisterClassW(in WNDCLASS lpWndClass);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    internal static extern IntPtr CreateWindowExW(
        int dwExStyle, string lpClassName, string lpWindowName, int dwStyle,
        int x, int y, int nWidth, int nHeight, IntPtr hWndParent, IntPtr hMenu,
        IntPtr hInstance, IntPtr lpParam);

    [DllImport("user32.dll")]
    internal static extern IntPtr DefWindowProcW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    internal static extern int GetMessageW(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    [DllImport("user32.dll")]
    internal static extern bool TranslateMessage(ref MSG lpMsg);

    [DllImport("user32.dll")]
    internal static extern IntPtr DispatchMessageW(ref MSG lpMsg);

    [StructLayout(LayoutKind.Sequential)]
    internal struct MSG
    {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam, lParam;
        public uint time;
        public int ptX, ptY;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    internal struct WNDCLASS
    {
        public uint style;
        public IntPtr lpfnWndProc;
        public int cbClsExtra, cbWndExtra;
        public IntPtr hInstance, hIcon, hCursor, hbrBackground;
        [MarshalAs(UnmanagedType.LPWStr)] public string lpszMenuName;
        [MarshalAs(UnmanagedType.LPWStr)] public string lpszClassName;
    }
}

internal sealed class Program
{
    // 必须显式关掉代理：机器上挂着 Clash 之类的全局代理时，HttpClient 默认走系统
    // 代理，连 127.0.0.1 也会被劫持，返回「upstream connect failed」这种明文
    private static readonly HttpClient Http = new(new HttpClientHandler
    {
        UseProxy = false,
        Proxy = null,
    })
    { Timeout = TimeSpan.FromSeconds(3) };

    private static int _port = 7788;
    private static string _lastKey = "";
    private static MediaPlayer _player;
    private static SystemMediaTransportControls _smtc;
    private static bool _hostPlaying;
    private static bool _timelineCleared;
    private static string _lastAction = "";
    private static DateTime _lastActionAt = DateTime.MinValue;

    private static IntPtr WndProc(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam)
        => Native.DefWindowProcW(hwnd, msg, wParam, lParam);

    private static void Log(string msg)
    {
        try
        {
            var f = Path.Combine(Path.GetTempPath(), "musicbridge-smtc.log");
            File.AppendAllText(f, $"{DateTime.Now:HH:mm:ss} {msg}\n");
        }
        catch { }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try { return Run(args); }
        catch (Exception ex) { Log("FATAL " + ex); return 1; }
    }

    private static int Run(string[] args)
    {
        // 参数：<port> [--app <主程序exe>] [--no-aumid]
        // --app 用来让 AUMID 快捷方式指向主程序：Windows 任务栏的图标和名称
        // 都是从「AUMID -> 开始菜单快捷方式 -> 它指向的 exe」这条链上取的，
        // 指向这个没有界面的辅助进程会显示成默认图标。
        string appExe = null;
        for (int i = 0; i < args.Length; i++)
        {
            if (args[i] == "--app" && i + 1 < args.Length) { appExe = args[++i]; }
            else if (int.TryParse(args[i], out var p) && p > 0) { _port = p; }
        }
        Log("start port=" + _port);

        if (!args.Contains("--no-aumid"))
        {
            // 顺序很重要：快捷方式要先于 AUMID 存在，否则首次会话会被丢弃
            var exePath = Environment.ProcessPath ?? "";
            var target = appExe ?? exePath;
            var ok = Shortcut.Ensure(target, _port.ToString(), target, Log);
            Log("shortcut=" + (ok ? "ok " : "FAIL ") + Shortcut.LinkPath + " target=" + target);
            var hrc = Native.SetCurrentProcessExplicitAppUserModelID(Shortcut.AppId);
            Log("setAppUserModelId rc=" + hrc);
        }

        // 隐藏窗口 + 消息泵：WinRT 的事件回调（媒体键）需要 STA 消息循环
        var proc = new WndProcDelegate(WndProc);
        var cls = new Native.WNDCLASS
        {
            lpfnWndProc = Marshal.GetFunctionPointerForDelegate(proc),
            hInstance = Native.GetModuleHandleW(null),
            lpszClassName = "MusicBridgeSmtcWnd",
        };
        Native.RegisterClassW(in cls);
        const int WS_POPUP = unchecked((int)0x80000000);
        const int WS_EX_TOOLWINDOW = 0x00000080;   // 不进 Alt+Tab / 任务栏
        var hwnd = Native.CreateWindowExW(WS_EX_TOOLWINDOW, "MusicBridgeSmtcWnd", "星月知音",
            WS_POPUP, 0, 0, 1, 1, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
        Log("hwnd=" + hwnd + " err=" + Marshal.GetLastWin32Error());

        // 内存里的静音音轨（8kHz 单声道 1 秒，约 16KB），循环播放只为撑住媒体会话
        _player = new MediaPlayer
        {
            IsMuted = true,
            IsLoopingEnabled = true,
        };
        _player.CommandManager.IsEnabled = true;   // 关掉它会让会话根本不注册
        try
        {
            var stream = new InMemoryRandomAccessStream();
            var writer = new DataWriter(stream.GetOutputStreamAt(0));
            writer.WriteBytes(BuildSilentWav());
            writer.StoreAsync().AsTask().GetAwaiter().GetResult();
            writer.FlushAsync().AsTask().GetAwaiter().GetResult();
            stream.Seek(0);
            _player.Source = MediaSource.CreateFromStream(stream, "audio/wav");
            Log("silent source ready");
        }
        catch (Exception ex) { Log("silent source failed: " + ex.Message); }

        _smtc = _player.SystemMediaTransportControls;
        _smtc.IsEnabled = true;
        _smtc.DisplayUpdater.Type = MediaPlaybackType.Music;

        // 按钮能力位默认全是 false。MediaPlayer 只会按自己的播放状态自动打开
        // play/pause/stop；切歌、拖进度、快进这些不会自动开，所以远端（树莓派面板、
        // HASS.Agent、系统媒体浮层）看到「暂停能按、切歌按不动」。
        // 逐项 try：个别能力在不支持的设备上赋值会抛，不能因为一项失败全盘放弃。
        void Cap(string name, Action<bool> setter)
        {
            try { setter(true); }
            catch (Exception ex) { Log("cap fail " + name + ": " + ex.GetType().Name); }
        }
        Cap("Play", v => _smtc.IsPlayEnabled = v);
        Cap("Pause", v => _smtc.IsPauseEnabled = v);
        Cap("Stop", v => _smtc.IsStopEnabled = v);
        Cap("Next", v => _smtc.IsNextEnabled = v);
        Cap("Previous", v => _smtc.IsPreviousEnabled = v);
        Cap("FastForward", v => _smtc.IsFastForwardEnabled = v);
        Cap("Rewind", v => _smtc.IsRewindEnabled = v);
        _smtc.ShuffleEnabled = false;
        // 进度条能不能拖不靠开关：只要 UpdateTimelineProperties 给了 MinSeekTime /
        // MaxSeekTime，系统就会把进度条画成可拖动，并把拖动结果发到
        // PlaybackPositionChangeRequested。

        // 光设 IsNextEnabled 没用：CommandManager 每轮都会按「媒体源里有没有下一项」
        // 重算按钮状态，单个 MediaSource 永远算成「没有下一首」，把我们的设置覆盖掉。
        // EnablingRule=Always 才是覆盖它的开关。另外按钮按下时由 CommandManager 先
        // 接管，所以切歌/拖进度要在这里接，Handled=true 阻止它去动那个静音音源。
        var cm = _player.CommandManager;
        void Always(MediaPlaybackCommandManagerCommandBehavior b, string name)
        {
            if (b == null) { Log("behavior null " + name); return; }
            try { b.EnablingRule = MediaCommandEnablingRule.Always; }
            catch (Exception ex) { Log("rule fail " + name + ": " + ex.GetType().Name); }
        }
        Always(cm.PlayBehavior, "play");
        Always(cm.PauseBehavior, "pause");
        Always(cm.NextBehavior, "next");
        Always(cm.PreviousBehavior, "prev");
        Always(cm.FastForwardBehavior, "ff");
        Always(cm.RewindBehavior, "rw");
        // 拖进度条在 CommandManager 上没有单独的 Behavior/事件，它仍然走
        // _smtc.PlaybackPositionChangeRequested（见下面）。

        cm.NextReceived += (_, e) => { e.Handled = true; PostControl("next"); };
        cm.PreviousReceived += (_, e) => { e.Handled = true; PostControl("prev"); };
        cm.FastForwardReceived += (_, e) => { e.Handled = true; PostControl("forward", 10); };
        cm.RewindReceived += (_, e) => { e.Handled = true; PostControl("rewind", 10); };

        Log($"caps play={_smtc.IsPlayEnabled} pause={_smtc.IsPauseEnabled} " +
            $"next={_smtc.IsNextEnabled} prev={_smtc.IsPreviousEnabled} " +
            $"ff={_smtc.IsFastForwardEnabled} rw={_smtc.IsRewindEnabled}");

        _smtc.ButtonPressed += (_, e) =>
        {
            var action = e.Button switch
            {
                SystemMediaTransportControlsButton.Play => "play",
                SystemMediaTransportControlsButton.Pause => "pause",
                SystemMediaTransportControlsButton.Stop => "pause",
                SystemMediaTransportControlsButton.Next => "next",
                SystemMediaTransportControlsButton.Previous => "prev",
                SystemMediaTransportControlsButton.FastForward => "forward",
                SystemMediaTransportControlsButton.Rewind => "rewind",
                _ => null,
            };
            Log("button " + e.Button + " -> " + (action ?? "null"));
            if (action != null) PostControl(action);
        };

        // 拖进度条：系统把拖动结果作为绝对秒数发过来。快进/倒退则是
        // ButtonPressed 里的 FastForward/Rewind 按钮（这个 API 没有独立事件）。
        _smtc.PlaybackPositionChangeRequested += (_, e) =>
        {
            var sec = e.RequestedPlaybackPosition.TotalSeconds;
            Log("seekRequest -> " + sec.ToString("F1"));
            PostControl("seek", sec);
        };

        _player.MediaFailed += (_, e) => Log("mediaFailed " + e.Error);

        // 先播起来：音频流一活，系统才会给这个 AUMID 建会话
        _player.Play();
        _hostPlaying = true;
        Log("host playing");

        var errCount = 0;
        var poller = new Thread(() =>
        {
            while (true)
            {
                try
                {
                    Update().GetAwaiter().GetResult();
                    if (errCount > 0) { Log("poll recovered after " + errCount + " errors"); errCount = 0; }
                }
                catch (Exception ex)
                {
                    if (errCount++ < 3) Log("poll error: " + ex.GetType().Name + " " + ex.Message);
                }
                Thread.Sleep(700);
            }
        })
        { IsBackground = true };
        poller.Start();

        Thread.Sleep(1000);
        try
        {
            var mgr = Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager.RequestAsync()
                .AsTask().GetAwaiter().GetResult();
            var ss = mgr.GetSessions();
            var ids = new List<string>();
            foreach (var s in ss) ids.Add(s.SourceAppUserModelId);
            Log("selfcheck sessions=" + ss.Count + " ids=[" + string.Join(", ", ids) + "]");
        }
        catch (Exception ex) { Log("selfcheck err " + ex.GetType().Name + " " + ex.Message); }

        Log("entering message loop");
        while (Native.GetMessageW(out var msg, IntPtr.Zero, 0, 0) > 0)
        {
            Native.TranslateMessage(ref msg);
            Native.DispatchMessageW(ref msg);
        }
        return 0;
    }

    private delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    private static async Task Update()
    {
        using var resp = await Http.GetAsync($"http://127.0.0.1:{_port}/api/nowplaying");
        var text = await resp.Content.ReadAsStringAsync();
        // 服务还没起、或被别的东西（代理 / 端口占用）接管时，返回的可能是明文
        if (text.Length == 0 || text[0] != '{') return;
        using var doc = JsonDocument.Parse(text);
        var root = doc.RootElement;

        string title = GetString(root, "title");
        string artist = GetString(root, "artists");
        string album = GetString(root, "album");
        string cover = GetString(root, "cover");
        bool playing = root.TryGetProperty("playing", out var pl) && pl.ValueKind == JsonValueKind.True;
        bool hasTrack = !string.IsNullOrWhiteSpace(title) || !string.IsNullOrWhiteSpace(artist);

        // 有歌才让宿主播（撑住会话），没歌就暂停，别一直占着音频
        if (hasTrack != _hostPlaying)
        {
            _hostPlaying = hasTrack;
            if (hasTrack) _player.Play(); else _player.Pause();
            Log("host -> " + (hasTrack ? "Play" : "Pause"));
        }
        if (!hasTrack)
        {
            // 没歌时系统会拿宿主那条 1 秒静音音源的时长去画进度条，面板上会显示
            // 「0:00 / 0:01」。推一条全零时间轴盖掉它，只在切换的那一次推。
            if (!_timelineCleared)
            {
                _timelineCleared = true;
                try { _smtc.UpdateTimelineProperties(new SystemMediaTransportControlsTimelineProperties()); }
                catch { }
            }
            return;
        }

        var want = playing ? MediaPlaybackStatus.Playing : MediaPlaybackStatus.Paused;
        if (_smtc.PlaybackStatus != want)
        {
            _smtc.PlaybackStatus = want;
            Log("status -> " + want);
        }

        // 时间轴：树莓派 / 系统媒体面板要显示「已播 / 总时长」和进度条就靠它。
        // 必须每轮都推，position 才会随播放走动。用浮点，取整会让进度来回抖。
        double dur = GetDouble(root, "duration");
        double pos = GetDouble(root, "position");
        // 页面上报有节流，position 是 ≤1 秒前的快照；用 updatedAt 外推补上，
        // 否则系统媒体面板 / 树莓派上的进度和歌词会拖 1~3 秒
        long updatedAt = root.TryGetProperty("updatedAt", out var upEl) && upEl.ValueKind == JsonValueKind.Number
            ? upEl.GetInt64() : 0;
        if (playing && updatedAt > 0 && dur > 0)
        {
            // 上报间隔约 1 秒；超过 3 秒没新数据说明页面掉线了（曾因 keepalive
            // POST 全挂导致 updatedAt 冻结，外推把面板进度顶得来回跳）——别再外推
            double ageSec = (DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - updatedAt) / 1000.0;
            if (ageSec > 0 && ageSec < 3) pos += ageSec;
        }
        if (dur > 0)
        {
            if (pos < 0) pos = 0;
            if (pos > dur) pos = dur;
            _smtc.UpdateTimelineProperties(new SystemMediaTransportControlsTimelineProperties
            {
                StartTime = TimeSpan.Zero,
                MinSeekTime = TimeSpan.Zero,
                MaxSeekTime = TimeSpan.FromSeconds(dur),
                EndTime = TimeSpan.FromSeconds(dur),
                Position = TimeSpan.FromSeconds(pos),
            });
            _timelineCleared = false;
        }

        string key = $"{title}|{artist}|{album}|{cover}";
        if (key == _lastKey) return;
        _lastKey = key;

        var du = _smtc.DisplayUpdater;
        du.Type = MediaPlaybackType.Music;
        var music = du.MusicProperties;
        music.Title = string.IsNullOrWhiteSpace(title) ? "星月知音" : title;
        music.Artist = artist;
        music.AlbumTitle = album;
        du.Thumbnail = null;   // 清掉上一首的封面，别让旧图残留
        du.Update();           // 先把歌名/歌手推出去，封面随后补——千万别等它

        // 封面原图可能好几 MB（网易云原图 6.8MB），下载要是卡在推送循环里，
        // SMTC 时间轴就会回落到 1 秒静音音轨——面板时间直接跳回 0 秒、封面闪烁。
        // 所以放到后台线程，下完再补推一次。
        if (Uri.TryCreate(cover, UriKind.Absolute, out var uri) && uri.Scheme.StartsWith("http"))
        {
            var captured = uri;
            _ = Task.Run(async () =>
            {
                try
                {
                    var bytes = await TryDownloadCover(captured);
                    if (bytes != null) du.Thumbnail = BytesToStreamRef(bytes);
                    else du.Thumbnail = RandomAccessStreamReference.CreateFromUri(captured);
                    du.Update();
                    Log("cover applied " + (bytes != null ? bytes.Length + "B" : "uri"));
                }
                catch (Exception ex) { Log("cover apply fail: " + ex.GetType().Name + " " + ex.Message); }
            });
        }
        else
        {
            Log($"updated title={music.Title} artist={artist} album={album} cover=none");
        }
    }

    /// <summary>构造 1 秒静音 WAV（8kHz / 16bit / 单声道），约 16KB。</summary>
    private static byte[] BuildSilentWav(int rate = 8000)
    {
        int dataLen = rate * 2;              // 1 秒
        var wav = new byte[44 + dataLen];
        void W(int pos, string s) { Encoding.ASCII.GetBytes(s).CopyTo(wav, pos); }
        void I32(int pos, int v) => BitConverter.GetBytes(v).CopyTo(wav, pos);
        void I16(int pos, short v) => BitConverter.GetBytes(v).CopyTo(wav, pos);
        W(0, "RIFF"); I32(4, 36 + dataLen); W(8, "WAVE");
        W(12, "fmt "); I32(16, 16); I16(20, 1); I16(22, 1);
        I32(24, rate); I32(28, rate * 2); I16(32, 2); I16(34, 16);
        W(36, "data"); I32(40, dataLen);
        return wav;   // 采样区全 0 = 静音
    }

    private static string GetString(JsonElement e, string name)
        => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";

    private static int GetInt(JsonElement e, string name)
        => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetDouble(out var d)
            ? (int)Math.Round(d) : 0;

    private static double GetDouble(JsonElement e, string name)
        => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetDouble(out var d)
            ? d : 0;

    private static readonly Dictionary<string, byte[]> CoverCache = new();

    // WinRT 没有 CreateFromBytes：把字节写进内存流再包成缩略图引用
    private static RandomAccessStreamReference BytesToStreamRef(byte[] data)
    {
        var stream = new InMemoryRandomAccessStream();
        var writer = new DataWriter(stream.GetOutputStreamAt(0));
        writer.WriteBytes(data);
        writer.StoreAsync().AsTask().GetAwaiter().GetResult();
        writer.FlushAsync().AsTask().GetAwaiter().GetResult();
        writer.DetachStream();
        stream.Seek(0);
        return RandomAccessStreamReference.CreateFromStream(stream);
    }

    private static async Task<byte[]> TryDownloadCover(Uri uri)
    {
        // 网易云原图可能是好几 MB，加尺寸参数缩到 500px（QQ 的 URL 自带规格）
        var urlStr = uri.ToString();
        if (urlStr.Contains("126.net") && !urlStr.Contains("param=")) urlStr += "?param=500y500";
        lock (CoverCache)
        {
            if (CoverCache.TryGetValue(urlStr, out var hit)) return hit;
        }
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, new Uri(urlStr));
            var host = uri.Host;
            // 网易云 / QQ 图片 CDN 有防盗链，带上各自的 Referer
            req.Headers.Referrer = new Uri(host.Contains("126.net") || host.Contains("163.com")
                ? "https://music.163.com/" : "https://y.qq.com/");
            req.Headers.UserAgent.ParseAdd("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36");
            using var resp = await Http.SendAsync(req);
            resp.EnsureSuccessStatusCode();
            var data = await resp.Content.ReadAsByteArrayAsync();
            if (data.Length > 0)
            {
                lock (CoverCache)
                {
                    if (CoverCache.Count > 30) CoverCache.Clear();
                    CoverCache[urlStr] = data;
                }
                Log("cover downloaded " + data.Length + "B " + host);
                return data;
            }
        }
        catch (Exception ex)
        {
            Log("cover download fail: " + ex.GetType().Name + " " + ex.Message);
        }
        return null;
    }

    private static void PostControl(string action, double? value = null)
    {
        try
        {
            // 同一个按钮可能同时从 ButtonPressed 和 CommandManager 的 Received 事件
            // 进来，250ms 内同名的第二次丢掉，否则按一下切歌会跳两首
            var now = DateTime.UtcNow;
            if (action == _lastAction && (now - _lastActionAt).TotalMilliseconds < 250) return;
            _lastAction = action;
            _lastActionAt = now;

            object payload = value.HasValue ? new { action, value = (object)value.Value } : new { action };
            using var content = new StringContent(
                JsonSerializer.Serialize(payload),
                System.Text.Encoding.UTF8, "application/json");
            _ = Http.PostAsync($"http://127.0.0.1:{_port}/api/control", content);
        }
        catch { }
    }
}
