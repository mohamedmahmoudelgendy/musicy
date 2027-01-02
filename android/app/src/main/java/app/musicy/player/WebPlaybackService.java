package app.musicy.player;

import android.app.Notification;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;

// All calls run on the main thread. The notification stays owned by the existing MediaSession.
public final class WebPlaybackService extends Service {
    private static final int ID = 17;
    private static WebPlaybackService running;
    private static Notification pending;
    private static boolean requested;
    private static boolean active;
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static final Runnable stop = () -> {
        if (running != null) {
            running.stopForeground(STOP_FOREGROUND_DETACH);
            running.stopSelf();
            running = null;
        }
        active = false;
    };
    private PowerManager.WakeLock cpu;
    private long renewed;

    static void update(Context context, Notification notification, boolean playing) {
        main.removeCallbacks(stop);
        active = playing;
        if (!playing) {
            // A pause event also occurs during decoder handoff.
            main.postDelayed(stop, 3000);
            return;
        }
        if (running != null) {
            running.renew();
            return;
        }
        pending = notification;
        if (requested) return;
        Intent intent = new Intent(context, WebPlaybackService.class);
        try {
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
            else context.startService(intent);
            requested = true;
        } catch (RuntimeException error) {
            Log.w("MusicyPlayback", "Could not start foreground playback", error);
        }
    }

    static void release() {
        main.removeCallbacks(stop);
        stop.run();
    }

    private void renew() {
        long now = SystemClock.elapsedRealtime();
        if (!cpu.isHeld() || now - renewed >= 60000) {
            cpu.acquire(5 * 60 * 1000L);
            renewed = now;
        }
        main.removeCallbacks(expire);
        main.postDelayed(expire, 120000);
    }

    private final Runnable expire = () -> {
        if (running == this) release();
    };

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        requested = false;
        if (pending == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        startForeground(ID, pending);
        pending = null;
        running = this;
        if (!active) {
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            running = null;
            return START_NOT_STICKY;
        }
        if (cpu == null) {
            cpu = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,
                "Musicy:WebPlayback");
            cpu.setReferenceCounted(false);
        }
        renew();
        return START_NOT_STICKY;
    }

    @Override public void onDestroy() {
        main.removeCallbacks(expire);
        if (running == this) running = null;
        if (cpu != null && cpu.isHeld()) cpu.release();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
