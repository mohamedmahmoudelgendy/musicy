package app.musicy.player;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import org.json.JSONObject;

import java.io.InputStream;
import java.net.URI;
import java.net.URLConnection;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class PlaybackNotification implements AutoCloseable {
    private static final String CHANNEL = "musicy.playback";
    private static final int ID = 17;
    private static final String ACTION = "app.musicy.player.TRANSPORT";
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Activity activity;
    private final WebView web;
    private final MediaSession session;
    private final NotificationManager notifications;
    private final ExecutorService artworkWorker = Executors.newSingleThreadExecutor();
    private final PendingIntent contentIntent;
    private final BroadcastReceiver buttons;
    private JSONObject current;
    private boolean started;
    private boolean closed;
    private boolean dismissed;
    private String artworkUrl = "";
    private Bitmap artwork;

    PlaybackNotification(Activity activity, WebView web) {
        this.activity = activity;
        this.web = web;
        notifications = activity.getSystemService(NotificationManager.class);
        session = new MediaSession(activity, "Musicy");
        Intent open = new Intent(activity, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        contentIntent = PendingIntent.getActivity(activity, 0, open, PendingIntent.FLAG_IMMUTABLE);
        session.setSessionActivity(contentIntent);
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { dispatch("play", 0); }
            @Override public void onPause() { dispatch("pause", 0); }
            @Override public void onSkipToNext() { dispatch("next", 0); }
            @Override public void onSkipToPrevious() { dispatch("previous", 0); }
            @Override public void onSeekTo(long position) { dispatch("seek", Math.max(0, position)); }
            @Override public void onStop() { dismiss(); }
        }, main);

        if (Build.VERSION.SDK_INT >= 26) {
            notifications.createNotificationChannel(new NotificationChannel(CHANNEL,
                "Music playback", NotificationManager.IMPORTANCE_LOW));
        }
        buttons = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                String command = intent.getStringExtra("command");
                if ("dismiss".equals(command)) dismiss();
                else if ("play".equals(command) || "pause".equals(command)
                        || "next".equals(command) || "previous".equals(command)) {
                    dispatch(command, 0);
                }
            }
        };
        IntentFilter filter = new IntentFilter(ACTION);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            activity.registerReceiver(buttons, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            // Older Android versions enforce the signature permission on broadcast senders.
            //noinspection UnspecifiedRegisterReceiverFlag
            activity.registerReceiver(buttons, filter, "app.musicy.player.permission.TRANSPORT", null);
        }
    }

    private void dispatch(String command, long position) {
        if (!closed) web.evaluateJavascript("window.musicyMediaCommand?.(" +
                JSONObject.quote(command) + "," + position + ")", null);
    }

    private void dismiss() {
        if (isPlaybackActive()) dispatch("pause", 0);
        dismissed = true;
        session.setActive(false);
        notifications.cancel(ID);
    }

    void suspendForNativePlayback() {
        started = false;
        dismissed = true;
        session.setActive(false);
        notifications.cancel(ID);
    }

    boolean isPlaybackActive() {
        return !closed && started && !dismissed && current != null
            && (current.optBoolean("playing") || current.optBoolean("buffering"));
    }

    @JavascriptInterface public void update(String json) {
        if (json == null || json.length() > 16_384) return;
        main.post(() -> {
            if (closed || PlaybackService.isActive()) return;
            try {
                current = new JSONObject(json);
                if (current.optString("title").isEmpty()) {
                    started = false;
                    updateArtwork("");
                    session.setActive(false);
                    session.setPlaybackState(null);
                    session.setMetadata(null);
                    notifications.cancel(ID);
                    return;
                }
                if (current.optBoolean("playing")) {
                    started = true;
                    dismissed = false;
                }
                updateArtwork(current.optString("artwork"));
                publish();
            } catch (org.json.JSONException ignored) {}
        });
    }

    private void updateArtwork(String url) {
        if (url.equals(artworkUrl)) return;
        artworkUrl = url;
        artwork = null;
        if (url.isEmpty()) return;
        // Web player handles artwork. Never duplicate a remote image transfer in the notification.
        // Only decode packaged local assets (no API/proxy requests), with a bounded payload.
        artworkWorker.execute(() -> {
            Bitmap cover = null;
            try {
                URI address = URI.create(url);
                if ("http".equals(address.getScheme()) && "127.0.0.1".equals(address.getHost())
                        && address.getPort() == 41735 && address.getPath() != null
                        && !address.getPath().startsWith("/api/")) {
                    URLConnection connection = address.toURL().openConnection();
                    connection.setConnectTimeout(2000);
                    connection.setReadTimeout(2000);
                    try (InputStream input = connection.getInputStream(); java.io.ByteArrayOutputStream output = new java.io.ByteArrayOutputStream()) {
                        byte[] buffer = new byte[4096]; int count;
                        while ((count = input.read(buffer)) != -1) {
                            if (output.size() + count > 524288) return;
                            output.write(buffer, 0, count);
                        }
                        byte[] bytes = output.toByteArray();
                        BitmapFactory.Options limits = new BitmapFactory.Options(); limits.inJustDecodeBounds = true;
                        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, limits);
                        if (limits.outWidth <= 0 || limits.outHeight <= 0) return;
                        limits.inSampleSize = Math.max(1, (Math.max(limits.outWidth, limits.outHeight) + 511) / 512);
                        limits.inJustDecodeBounds = false;
                        cover = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, limits);
                    }
                }
            } catch (Exception ignored) {}
            Bitmap result = cover;
            main.post(() -> {
                if (!closed && artworkUrl.equals(url)) {
                    artwork = result;
                    publish();
                }
            });
        });
    }

    private void publish() {
        if (!started || dismissed || current == null || current.optString("title").isEmpty()) return;
        String title = current.optString("title");
        String artist = current.optString("artist");
        boolean playing = current.optBoolean("playing");
        boolean buffering = current.optBoolean("buffering");
        boolean canPause = playing || buffering;
        boolean next = current.optBoolean("next");
        long duration = Math.max(0, current.optLong("duration"));
        long position = Math.max(0, current.optLong("position"));
        if (duration > 0) position = Math.min(position, duration);
        MediaMetadata.Builder metadata = new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
            .putLong(MediaMetadata.METADATA_KEY_DURATION, duration);
        if (artwork != null) metadata.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, artwork);
        session.setMetadata(metadata.build());
        long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
            | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_STOP;
        if (next) actions |= PlaybackState.ACTION_SKIP_TO_NEXT;
        if (current.optBoolean("seekable", duration > 0)) actions |= PlaybackState.ACTION_SEEK_TO;
        int state = buffering ? PlaybackState.STATE_BUFFERING
            : playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED;
        session.setPlaybackState(new PlaybackState.Builder().setActions(actions).setState(
            state, position, state == PlaybackState.STATE_PLAYING ? 1f : 0f).build());
        session.setActive(true);

        Notification.Builder notification = Build.VERSION.SDK_INT >= 26
            ? new Notification.Builder(activity, CHANNEL) : new Notification.Builder(activity);
        notification.setSmallIcon(android.R.drawable.ic_media_play).setContentTitle(title).setContentText(artist)
            .setContentIntent(contentIntent).setDeleteIntent(intent("dismiss", 4))
            .setVisibility(Notification.VISIBILITY_PUBLIC).setOnlyAlertOnce(true).setOngoing(canPause)
            .addAction(new Notification.Action.Builder(android.R.drawable.ic_media_previous, "Previous", intent("previous", 1)).build())
            .addAction(new Notification.Action.Builder(canPause ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
                    canPause ? "Pause" : "Play", canPause ? intent("pause", 2) : intent("play", 5)).build());
        if (next) notification.addAction(new Notification.Action.Builder(android.R.drawable.ic_media_next, "Next", intent("next", 3)).build());
        if (artwork != null) notification.setLargeIcon(artwork);
        notification.setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken())
            .setShowActionsInCompactView(next ? new int[] {0, 1, 2} : new int[] {0, 1}));
        // Android exempts media-session notifications from POST_NOTIFICATIONS.
        //noinspection NotificationPermission
        notifications.notify(ID, notification.build());
    }

    private PendingIntent intent(String command, int request) {
        Intent intent = new Intent(ACTION).setPackage(activity.getPackageName()).putExtra("command", command);
        return PendingIntent.getBroadcast(activity, request, intent, PendingIntent.FLAG_IMMUTABLE);
    }

    @Override public void close() {
        closed = true;
        activity.unregisterReceiver(buttons);
        artworkWorker.shutdownNow();
        notifications.cancel(ID);
        session.release();
    }
}
