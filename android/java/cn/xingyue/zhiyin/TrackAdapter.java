package cn.xingyue.zhiyin;

import android.content.Context;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.BaseAdapter;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;

/** 搜索结果列表。用 ListView + BaseAdapter，够用且不依赖 AndroidX。 */
public class TrackAdapter extends BaseAdapter {

    private final List<Track> data = new ArrayList<>();
    private final LayoutInflater inflater;
    private String playingKey = "";

    public TrackAdapter(Context ctx) {
        this.inflater = LayoutInflater.from(ctx);
    }

    public void setData(List<Track> list) {
        data.clear();
        if (list != null) data.addAll(list);
        notifyDataSetChanged();
    }

    public Track get(int i) {
        return i >= 0 && i < data.size() ? data.get(i) : null;
    }

    public void markPlaying(String key) {
        playingKey = key == null ? "" : key;
        notifyDataSetChanged();
    }

    @Override
    public int getCount() {
        return data.size();
    }

    @Override
    public Object getItem(int position) {
        return data.get(position);
    }

    @Override
    public long getItemId(int position) {
        return position;
    }

    @Override
    public View getView(int position, View convertView, ViewGroup parent) {
        View v = convertView;
        if (v == null) v = inflater.inflate(R.layout.item_track, parent, false);

        Track t = data.get(position);
        TextView idx = v.findViewById(R.id.idx);
        TextView name = v.findViewById(R.id.name);
        TextView sub = v.findViewById(R.id.sub);
        TextView badge = v.findViewById(R.id.badge);

        boolean playing = t.key().equals(playingKey);
        idx.setText(playing ? "▶" : String.valueOf(position + 1));
        name.setText(t.name);
        name.setTextColor(playing ? 0xFF5EEAD4 : 0xFFF8FAFC);

        String s = t.artists;
        if (!t.album.isEmpty() && !t.album.equals("B站")) s = s + " · " + t.album;
        sub.setText(s);

        String tag;
        if (t.vip) tag = "VIP";
        else if ("bilibili".equals(t.src)) tag = "B站";
        else if ("qq".equals(t.src)) tag = "QQ";
        else tag = "网易云";
        badge.setText(tag);
        badge.setTextColor(t.vip ? 0xFFF0A020 : 0xFF5F6A80);

        return v;
    }
}
