package cn.xingyue.zhiyin;

import android.app.Activity;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.view.KeyEvent;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.AdapterView;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ListView;
import android.widget.SeekBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.util.List;
import java.util.Locale;

/**
 * 安卓原生客户端（无 Gradle / 无 AndroidX，只用 android.jar）。
 *
 * 两个状态共用这一个 Activity：
 *   连接页  第一次打开，填电脑地址（存 SharedPreferences）
 *   主界面  搜索 → 列表 → 播放
 *
 * 切界面用 setContentView 换布局，比开两个 Activity 少一堆状态同步的坑。
 * 朋友发来的「一起听」链接仍由 RoomActivity（WebView）处理。
 */
public class MainActivity extends Activity {

    private static final String PREF = "xingyue";
    private static final String KEY_BASE = "base";

    private Api api;
    private MediaPlayer mp;
    private Track current;
    private TrackAdapter adapter;

    private EditText kwInput;
    private ListView listView;
    private TextView titleView, artistView, curView, durView, emptyView;
    private SeekBar seekBar;
    private Button playBtn;

    private final Handler ui = new Handler(Looper.getMainLooper());
    private boolean dragging = false;
    private boolean prepared = false;
    private int pendingSeekMs = 0;

    /* ---------------- 生命周期 ---------------- */

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        SharedPreferences sp = getSharedPreferences(PREF, MODE_PRIVATE);
        String saved = sp.getString(KEY_BASE, "");
        if (!TextUtils.isEmpty(saved)) {
            enterPlayer(saved);
        } else {
            showConnect();
        }
    }

    @Override
    protected void onDestroy() {
        ui.removeCallbacksAndMessages(null);
        stopAudio();
        super.onDestroy();
    }

    /* ---------------- 连接页 ---------------- */

    private void showConnect() {
        setContentView(R.layout.activity_connect);

        final EditText addr = findViewById(R.id.addr);
        final TextView err = findViewById(R.id.err);
        final Button go = findViewById(R.id.go);

        SharedPreferences sp = getSharedPreferences(PREF, MODE_PRIVATE);
        String saved = sp.getString(KEY_BASE, "");
        if (!TextUtils.isEmpty(saved)) addr.setText(saved);

        go.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                final String text = addr.getText().toString().trim();
                if (text.isEmpty()) {
                    err.setText("先填地址，比如 192.168.31.249:7788");
                    err.setVisibility(View.VISIBLE);
                    return;
                }
                err.setVisibility(View.GONE);
                go.setEnabled(false);
                go.setText("连接中…");

                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            final Api probe = new Api(text);
                            JSONObject d = probe.device();
                            if (!"xingyue".equals(d.optString("app"))) {
                                throw new Exception("这个地址不是星月知音");
                            }
                            final String base = probe.base();
                            ui.post(new Runnable() {
                                @Override
                                public void run() {
                                    getSharedPreferences(PREF, MODE_PRIVATE)
                                            .edit().putString(KEY_BASE, base).apply();
                                    enterPlayer(base);
                                }
                            });
                        } catch (final Exception e) {
                            ui.post(new Runnable() {
                                @Override
                                public void run() {
                                    go.setEnabled(true);
                                    go.setText(R.string.connect_go);
                                    err.setText("连不上：" + e.getMessage());
                                    err.setVisibility(View.VISIBLE);
                                }
                            });
                        }
                    }
                }).start();
            }
        });
    }

    /* ---------------- 主界面 ---------------- */

    private void enterPlayer(String base) {
        api = new Api(base);
        setContentView(R.layout.activity_player);

        kwInput = findViewById(R.id.kw);
        listView = findViewById(R.id.list);
        titleView = findViewById(R.id.title);
        artistView = findViewById(R.id.artist);
        curView = findViewById(R.id.cur);
        durView = findViewById(R.id.dur);
        emptyView = findViewById(R.id.empty);
        seekBar = findViewById(R.id.seek);
        playBtn = findViewById(R.id.play);

        adapter = new TrackAdapter(this);
        listView.setAdapter(adapter);

        findViewById(R.id.search).setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                doSearch();
            }
        });

        kwInput.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            @Override
            public boolean onEditorAction(TextView v, int actionId, KeyEvent event) {
                if (actionId == EditorInfo.IME_ACTION_SEARCH) {
                    doSearch();
                    return true;
                }
                return false;
            }
        });

        listView.setOnItemClickListener(new AdapterView.OnItemClickListener() {
            @Override
            public void onItemClick(AdapterView<?> parent, View view, int position, long id) {
                Track t = adapter.get(position);
                if (t != null) playTrack(t, 0);
            }
        });

        playBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                toggle();
            }
        });

        findViewById(R.id.next).setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                step(1);
            }
        });
        findViewById(R.id.prev).setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                step(-1);
            }
        });

        seekBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar sb, int progress, boolean fromUser) {
                if (fromUser) curView.setText(mmss(progress));
            }

            @Override
            public void onStartTrackingTouch(SeekBar sb) {
                dragging = true;
            }

            @Override
            public void onStopTrackingTouch(SeekBar sb) {
                dragging = false;
                if (mp != null && prepared) {
                    try {
                        mp.seekTo(sb.getProgress());
                    } catch (Exception ignored) {
                    }
                }
            }
        });
    }

    /* ---------------- 搜索 ---------------- */

    private void doSearch() {
        final String kw = kwInput.getText().toString().trim();
        if (kw.isEmpty()) return;
        setEmpty("搜索中…");

        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    final List<Track> found = api.search(kw, "all");
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            adapter.setData(found);
                            setEmpty(found.isEmpty() ? "没找到，换个关键词试试" : null);
                        }
                    });
                } catch (final Exception e) {
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            setEmpty("搜索失败：" + e.getMessage());
                        }
                    });
                }
            }
        }).start();
    }

    private void setEmpty(String text) {
        if (emptyView == null) return;
        if (text == null) {
            emptyView.setVisibility(View.GONE);
        } else {
            emptyView.setText(text);
            emptyView.setVisibility(View.VISIBLE);
        }
    }

    /* ---------------- 播放 ---------------- */

    private void playTrack(final Track t, final int startMs) {
        current = t;
        titleView.setText(t.name);
        artistView.setText(t.artists + (t.album.isEmpty() ? "" : " · " + t.album));
        playBtn.setText("加载中…");
        adapter.markPlaying(t.key());
        setEmpty(null);

        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject r = api.resolve(t);
                    final String url = api.streamUrl(r);
                    if (url.isEmpty()) {
                        throw new Exception(r.optString("error", "取不到播放地址"));
                    }
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            startAudio(url, startMs);
                        }
                    });
                } catch (final Exception e) {
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            playBtn.setText("播放");
                            toast("播放失败：" + e.getMessage());
                        }
                    });
                }
            }
        }).start();
    }

    private void startAudio(String url, int startMs) {
        stopAudio();
        pendingSeekMs = startMs;
        try {
            final MediaPlayer p = new MediaPlayer();
            p.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build());
            p.setDataSource(url);
            p.setOnPreparedListener(new MediaPlayer.OnPreparedListener() {
                @Override
                public void onPrepared(MediaPlayer m) {
                    prepared = true;
                    if (pendingSeekMs > 0) m.seekTo(pendingSeekMs);
                    m.start();
                    playBtn.setText("暂停");
                    if (current != null) {
                        api.reportPlay(current, m.getCurrentPosition() / 1000.0);
                    }
                    tick();
                }
            });
            p.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                @Override
                public void onCompletion(MediaPlayer m) {
                    step(1);
                }
            });
            p.setOnErrorListener(new MediaPlayer.OnErrorListener() {
                @Override
                public boolean onError(MediaPlayer m, int what, int extra) {
                    prepared = false;
                    playBtn.setText("播放");
                    toast("播放中断，换一首试试");
                    return true;
                }
            });
            mp = p;
            p.prepareAsync();
        } catch (Exception e) {
            prepared = false;
            playBtn.setText("播放");
            toast("播放失败：" + e.getMessage());
        }
    }

    private void toggle() {
        if (mp == null || !prepared) {
            if (current != null) playTrack(current, 0);
            return;
        }
        try {
            if (mp.isPlaying()) {
                mp.pause();
                playBtn.setText("播放");
                if (current != null) api.reportPause(mp.getCurrentPosition() / 1000.0);
            } else {
                mp.start();
                playBtn.setText("暂停");
                if (current != null) api.reportPlay(current, mp.getCurrentPosition() / 1000.0);
            }
        } catch (Exception ignored) {
        }
    }

    private void step(int delta) {
        if (adapter == null || adapter.getCount() == 0) return;
        int idx = 0;
        if (current != null) {
            for (int i = 0; i < adapter.getCount(); i++) {
                Track t = adapter.get(i);
                if (t != null && t.key().equals(current.key())) {
                    idx = i;
                    break;
                }
            }
            idx = (idx + delta + adapter.getCount()) % adapter.getCount();
        }
        Track t = adapter.get(idx);
        if (t != null) playTrack(t, 0);
    }

    /** 每 500ms 刷一次进度条 */
    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            if (mp != null && prepared) {
                try {
                    int pos = mp.getCurrentPosition();
                    int dur = mp.getDuration();
                    if (!dragging && dur > 0) {
                        seekBar.setMax(dur);
                        seekBar.setProgress(pos);
                        curView.setText(mmss(pos));
                        durView.setText(mmss(dur));
                    }
                } catch (Exception ignored) {
                }
                ui.postDelayed(this, 500);
            }
        }
    };

    private void tick() {
        ui.removeCallbacks(ticker);
        ui.post(ticker);
    }

    private void stopAudio() {
        prepared = false;
        if (mp != null) {
            try {
                mp.stop();
            } catch (Exception ignored) {
            }
            try {
                mp.release();
            } catch (Exception ignored) {
            }
            mp = null;
        }
    }

    /* ---------------- 工具 ---------------- */

    private String mmss(int ms) {
        int s = Math.max(0, ms) / 1000;
        return String.format(Locale.US, "%d:%02d", s / 60, s % 60);
    }

    private void toast(String s) {
        Toast.makeText(this, s, Toast.LENGTH_SHORT).show();
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        // 返回键：先退回连接页（方便换地址），再按才退出
        if (keyCode == KeyEvent.KEYCODE_BACK && api != null) {
            stopAudio();
            api = null;
            showConnect();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }
}
