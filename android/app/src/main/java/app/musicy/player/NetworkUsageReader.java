package app.musicy.player;

import android.app.usage.NetworkStats;
import android.app.usage.NetworkStatsManager;
import android.content.Context;
import android.net.ConnectivityManager;
import android.net.TrafficStats;
import android.os.Build;
import android.os.Process;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.Calendar;

final class NetworkUsageReader {
    private final NetworkStatsManager stats;
    private final int uid = Process.myUid();

    NetworkUsageReader(Context context) {
        stats = context.getSystemService(NetworkStatsManager.class);
    }

    long received() { return TrafficStats.getUidRxBytes(uid); }
    long sent() { return TrafficStats.getUidTxBytes(uid); }

    JSONObject month() {
        Calendar start = Calendar.getInstance();
        long now = start.getTimeInMillis();
        start.set(Calendar.DAY_OF_MONTH, 1);
        start.set(Calendar.HOUR_OF_DAY, 0);
        start.set(Calendar.MINUTE, 0);
        start.set(Calendar.SECOND, 0);
        start.set(Calendar.MILLISECOND, 0);
        long from = start.getTimeInMillis();
        JSONObject sample = new JSONObject();
        try {
            sample.put("from", from);
            sample.put("to", now);
            sample.put("zone", start.getTimeZone().getID());
            JSONObject status = new JSONObject();
            sample.put("wifi", transport(ConnectivityManager.TYPE_WIFI, from, now, status, "wifi"));
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                sample.put("mobile", transport(ConnectivityManager.TYPE_MOBILE, from, now, status, "mobile"));
            } else {
                sample.put("mobile", JSONObject.NULL);
                status.put("mobile", "unsupported");
            }
            sample.put("vpn", JSONObject.NULL);
            status.put("vpn", "unsupported");
            sample.put("availability", status);
        } catch (JSONException ignored) {}
        return sample;
    }

    private Object transport(int networkType, long from, long to, JSONObject status, String key)
            throws JSONException {
        if (stats == null) {
            status.put(key, "unavailable");
            return JSONObject.NULL;
        }
        try (NetworkStats buckets = stats.queryDetailsForUid(networkType, null, from, to, uid)) {
            if (buckets == null) {
                status.put(key, "unavailable");
                return JSONObject.NULL;
            }
            NetworkStats.Bucket bucket = new NetworkStats.Bucket();
            long rx = 0, tx = 0, first = to, last = from;
            int included = 0;
            while (buckets.getNextBucket(bucket)) {
                long start = bucket.getStartTimeStamp();
                long end = bucket.getEndTimeStamp();
                if (bucket.getUid() != uid || start < from || end > to || start >= end
                        || bucket.getRxBytes() < 0 || bucket.getTxBytes() < 0) continue;
                rx = Math.addExact(rx, bucket.getRxBytes());
                tx = Math.addExact(tx, bucket.getTxBytes());
                first = Math.min(first, start);
                last = Math.max(last, end);
                included++;
            }
            if (included == 0) {
                status.put(key, "no-buckets");
                return JSONObject.NULL;
            }
            status.put(key, "sampled");
            return new JSONObject().put("rx", rx).put("tx", tx).put("sampledFrom", first)
                .put("sampledThrough", last).put("bucketCount", included);
        } catch (RuntimeException unavailable) {
            status.put(key, "unavailable");
            return JSONObject.NULL;
        }
    }
}
