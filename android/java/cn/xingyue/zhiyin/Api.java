package cn.xingyue.zhiyin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.List;

/**
 * 桌面端 HTTP 接口的极简客户端。
 *
 * 不用 OkHttp/Retrofit：这个工程没有 Gradle，拉不到第三方依赖，
 * 只能用 java.net 里的东西。HttpURLConnection 够用了。
 */
public class Api {

    private final String base; // 形如 http://192.168.31.249:7788

    public Api(String base) {
        String b = base == null ? "" : base.trim();
        if (!b.startsWith("http")) b = "http://" + b;
        while (b.endsWith("/")) b = b.substring(0, b.length() - 1);
        this.base = b;
    }

    public String base() {
        return base;
    }

    /* ---------------- 底层 ---------------- */

    private String read(InputStream in) throws Exception {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        int n;
        while ((n = in.read(chunk)) > 0) buf.write(chunk, 0, n);
        return new String(buf.toByteArray(), "UTF-8");
    }

    private JSONObject request(String method, String path, JSONObject body, int timeoutMs) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(base + path).openConnection();
        conn.setRequestMethod(method);
        conn.setConnectTimeout(timeoutMs);
        conn.setReadTimeout(timeoutMs);
        conn.setRequestProperty("Accept", "application/json");
        if (body != null) {
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            OutputStream os = conn.getOutputStream();
            os.write(body.toString().getBytes("UTF-8"));
            os.close();
        }
        int code = conn.getResponseCode();
        InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
        String text = in == null ? "" : read(in);
        if (in != null) in.close();
        conn.disconnect();
        if (text.isEmpty()) text = "{}";
        return new JSONObject(text);
    }

    private JSONObject get(String path) throws Exception {
        return request("GET", path, null, 8000);
    }

    private JSONObject post(String path, JSONObject body) throws Exception {
        return request("POST", path, body == null ? new JSONObject() : body, 15000);
    }

    /* ---------------- 业务 ---------------- */

    /** 探一下这个地址是不是星月知音 */
    public JSONObject device() throws Exception {
        return get("/api/device");
    }

    /** 搜索。src=all 会合并网易云和 QQ。 */
    public List<Track> search(String kw, String src) throws Exception {
        String q = "/api/search?kw=" + URLEncoder.encode(kw, "UTF-8") + "&src=" + (src == null ? "all" : src);
        JSONObject j = get(q);
        List<Track> out = new ArrayList<>();
        collect(j.optJSONArray("netease"), out);
        collect(j.optJSONArray("qq"), out);
        collect(j.optJSONArray("bilibili"), out);
        return out;
    }

    private void collect(JSONArray arr, List<Track> out) {
        if (arr == null) return;
        for (int i = 0; i < arr.length(); i++) {
            Track t = Track.from(arr.optJSONObject(i));
            if (t != null) out.add(t);
        }
    }

    /** 解析播放地址。返回 { url, referer, backups[] }，失败时带 error。 */
    public JSONObject resolve(Track t) throws Exception {
        String q = "/api/play?src=" + URLEncoder.encode(t.src, "UTF-8")
                + "&id=" + URLEncoder.encode(t.id, "UTF-8")
                + "&quality=auto"
                + "&name=" + URLEncoder.encode(t.name, "UTF-8")
                + "&artists=" + URLEncoder.encode(t.artists, "UTF-8");
        return get(q);
    }

    /** 把直链包成可播放的流地址（走桌面端代理，绕开防盗链） */
    public String streamUrl(JSONObject resolved) {
        String u = resolved == null ? "" : resolved.optString("url", "");
        if (u.isEmpty()) return "";
        StringBuilder sb = new StringBuilder(base).append("/api/stream?u=").append(enc(u));
        String ref = resolved.optString("referer", "");
        if (!ref.isEmpty()) sb.append("&ref=").append(enc(ref));
        JSONArray backups = resolved.optJSONArray("backups");
        if (backups != null) {
            for (int i = 0; i < backups.length(); i++) {
                sb.append("&bk=").append(enc(backups.optString(i, "")));
            }
        }
        return sb.toString();
    }

    private String enc(String s) {
        try {
            return URLEncoder.encode(s, "UTF-8");
        } catch (Exception e) {
            return s;
        }
    }

    /** 告诉桌面端「手机在放什么」，这样树莓派/其他设备也能看到 */
    public void reportPlay(Track t, double pos) {
        try {
            JSONObject track = new JSONObject();
            track.put("src", t.src);
            track.put("id", t.id);
            track.put("name", t.name);
            track.put("artists", t.artists);
            track.put("album", t.album);
            track.put("cover", t.cover);
            track.put("duration", t.duration / 1000.0); // 播放态用秒

            JSONObject body = new JSONObject();
            body.put("type", "play");
            body.put("pos", pos);
            body.put("track", track);
            post("/api/player/event", body);
        } catch (Exception ignored) {
        }
    }

    public void reportPause(double pos) {
        try {
            JSONObject body = new JSONObject();
            body.put("type", "pause");
            body.put("pos", pos);
            post("/api/player/event", body);
        } catch (Exception ignored) {
        }
    }
}
