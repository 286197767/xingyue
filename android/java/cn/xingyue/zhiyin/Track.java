package cn.xingyue.zhiyin;

import org.json.JSONObject;

/** 一首歌。字段与桌面端的 Track 契约一致，duration 是毫秒。 */
public class Track {
    public String src = "";
    public String id = "";
    public String name = "";
    public String artists = "";
    public String album = "";
    public String cover = "";
    public long duration = 0;
    public boolean vip = false;

    public static Track from(JSONObject o) {
        if (o == null) return null;
        Track t = new Track();
        t.src = o.optString("src", "");
        t.id = o.optString("id", "");
        t.name = o.optString("name", "");
        t.artists = o.optString("artists", "");
        t.album = o.optString("album", "");
        t.cover = o.optString("cover", "");
        t.duration = o.optLong("duration", 0);
        t.vip = o.optBoolean("vip", false);
        if (t.id.isEmpty() || t.name.isEmpty()) return null;
        return t;
    }

    public String key() {
        return src + ":" + id;
    }
}
