package cn.xingyue.zhiyin;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.KeyEvent;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public class RoomActivity extends Activity {

    private WebView web;
    private static final String HOME = "file:///android_asset/index.html";

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        web = new WebView(this);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);               // localStorage 记住最近连接
        s.setMediaPlaybackRequiresUserGesture(false); // 一起听自动跟歌
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW); // 局域网 http 音频
        s.setCacheMode(WebSettings.LOAD_DEFAULT);

        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                view.loadUrl(req.getUrl().toString());
                return true;
            }
        });

        // 冷启动 / 从外部链接拉起
        Uri data = getIntent() != null ? getIntent().getData() : null;
        if (data != null && data.getScheme() != null && data.getScheme().startsWith("xingyue")) {
            String room = data.getQueryParameter("room");
            if (room != null && !room.isEmpty()) {
                web.loadUrl(room.startsWith("http") ? room : HOME);
            } else {
                web.loadUrl(HOME);
            }
        } else {
            web.loadUrl(HOME);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        Uri data = intent != null ? intent.getData() : null;
        if (data != null && data.getScheme() != null && data.getScheme().startsWith("xingyue")) {
            String room = data.getQueryParameter("room");
            if (room != null && room.startsWith("http")) {
                web.loadUrl(room);
            }
        }
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        // 在房间页按返回 → 回到 App 首页；首页再按返回才退出
        if (keyCode == KeyEvent.KEYCODE_BACK && web.canGoBack()) {
            String url = web.getUrl();
            web.goBack();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onPause() {
        super.onPause();
        // 音频继续放：不在前台也别停 WebView 播放
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
