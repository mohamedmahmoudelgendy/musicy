package app.musicy.player;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.MediaPlayer;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.IBinder;

import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import org.json.JSONObject;

public final class PlaybackService extends Service {
    private static final int ID = 18;
    private static final String CHANNEL = "musicy.local-playback";
    private static final String PAUSE = "app.musicy.player.LOCAL_PAUSE";
    private static final String PLAY = "app.musicy.player.LOCAL_PLAY";
    private static final String NEXT = "app.musicy.player.LOCAL_NEXT";
    private static final String PREVIOUS = "app.musicy.player.LOCAL_PREVIOUS";
    private static final String STOP = "app.musicy.player.LOCAL_STOP";
    private static final AudioAttributes ATTRIBUTES = new AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build();
    private static volatile boolean active;
    private static volatile boolean yieldingToWeb;
    private static PlaybackService running;

    private AudioManager audioManager;
    private AudioFocusRequest audioFocusRequest;
    private MediaSession session;
    private MediaPlayer player;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ArrayList<Bundle> queue = new ArrayList<>();
    private int index;
    private String repeat = "off";
    private long sleepAt;
    private String sleepUid = "";
    private final Runnable checkpoint = new Runnable() {
        @Override public void run() {
            saveCheckpoint();
            if (player != null && prepared && player.isPlaying()) main.postDelayed(this, 1500);
        }
    };
    private final Runnable sleep = () -> {
        sleepAt = 0;
        pause(false);
    };
    private android.graphics.Bitmap artwork;
    private String title = "";
    private String artist = "";
    private float volume = 0.85f;
    private boolean prepared;
    private boolean playWhenReady;
    private boolean hasFocus;
    private boolean mayResume;

    private final AudioManager.OnAudioFocusChangeListener focusListener = focus -> {
        if (focus == AudioManager.AUDIOFOCUS_LOSS) {
            pause(false);
        } else if (focus == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT ||
                   focus == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) {
            boolean wasPlaying = player != null && prepared && player.isPlaying();
            pause(true);
            mayResume |= wasPlaying;
        } else if (focus == AudioManager.AUDIOFOCUS_GAIN && mayResume) {
            if (player != null && prepared) {
                mayResume = false;
                playWhenReady = true;
                player.start();
                main.removeCallbacks(checkpoint);
                main.post(checkpoint);
                publish(PlaybackState.STATE_PLAYING);
            }
        }
    };

    private final BroadcastReceiver noisy = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) pause(false);
        }
    };

    static boolean isActive() { return active; }

    static void setPlaybackVolume(float gain) {
        if (!active || running == null || yieldingToWeb) return;
        running.volume = gain;
        if (running.prepared && running.player != null) running.player.setVolume(gain, gain);
    }

    static void yieldToWeb(Context context) {
        yieldingToWeb = true;
        takeCheckpoint(context);
        if (running != null) {
            active = false;
            running.releasePlayer();
            running.session.setActive(false);
            running.stopForeground(STOP_FOREGROUND_REMOVE);
        }
    }

    static String takeCheckpoint(Context context) {
        android.content.SharedPreferences state = context.getSharedPreferences("musicy-native-transport", MODE_PRIVATE);
        String result = state.getString("checkpoint", "");
        state.edit().remove("checkpoint").apply();
        return result;
    }

    private void saveCheckpoint() {
        if (yieldingToWeb || !prepared || player == null || index < 0 || index >= queue.size()) return;
        Bundle selected = queue.get(index);
        String uid = selected.getString("uid", "");
        if (uid.isEmpty()) return;
        try {
            JSONObject position = new JSONObject().put("uid", uid).put("id", selected.getString("id", ""))
                .put("position", Math.max(0, player.getCurrentPosition()));
            getSharedPreferences("musicy-native-transport", MODE_PRIVATE).edit().putString("checkpoint", position.toString()).apply();
        } catch (org.json.JSONException ignored) {}
    }

    @Override public void onCreate() {
        super.onCreate();
        running = this;
        audioManager = getSystemService(AudioManager.class);
        session = new MediaSession(this, "Musicy local audio");
        session.setSessionActivity(openApp());
        session.setCallback(new MediaSession.Callback() {
            @Override public boolean onMediaButtonEvent(Intent intent) {
                if (!ArtworkStore.externalEnabled(PlaybackService.this) && ArtworkStore.externalButton(intent)) return true;
                return super.onMediaButtonEvent(intent);
            }
            @Override public void onPlay() { play(); }
            @Override public void onPause() { pause(false); }
            @Override public void onStop() { stopSelf(); }
            @Override public void onSkipToNext() { skip(1); }
            @Override public void onSkipToPrevious() { skip(-1); }
            @Override public void onSeekTo(long position) {
                if (player == null || !prepared) return;
                int bounded = (int) Math.max(0, Math.min(position, player.getDuration()));
                player.seekTo(bounded);
            }
        });
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getSystemService(NotificationManager.class).createNotificationChannel(
                new NotificationChannel(CHANNEL, getString(R.string.local_playback), NotificationManager.IMPORTANCE_LOW));
            audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                .setAudioAttributes(ATTRIBUTES).setOnAudioFocusChangeListener(focusListener)
                .setWillPauseWhenDucked(true).build();
        }
        IntentFilter filter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
        // Android exempts receivers registered only for system broadcasts from export flags.
        //noinspection UnspecifiedRegisterReceiverFlag
        registerReceiver(noisy, filter);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) return START_NOT_STICKY;
        String action = intent.getAction();
        if (STOP.equals(action)) stopSelf();
        else if (PAUSE.equals(action)) pause(false);
        else if (PLAY.equals(action)) play();
        else if (NEXT.equals(action)) skip(1);
        else if (PREVIOUS.equals(action)) skip(-1);
        else startQueue(intent);
        return START_NOT_STICKY;
    }

    private static File checkedFile(Context context, Bundle entry) {
        String filename = entry.getString("file", "");
        if (!filename.matches("[a-f0-9-]{36}[.]audio")) return null;
        File file = new File(new File(context.getCacheDir(), "local-playback"), filename);
        return file.isFile() && file.length() > 0 && file.length() <= 60L * 1024 * 1024 ? file : null;
    }

    private void startQueue(Intent intent) {
        ArrayList<Bundle> incoming = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            ? intent.getParcelableArrayListExtra("queue", Bundle.class) : intent.getParcelableArrayListExtra("queue");
        int selected = intent.getIntExtra("selected", -1);
        if (incoming == null || incoming.size() > 6 || selected < 0 || selected >= incoming.size()) {
            stopSelf();
            return;
        }
        long total = 0;
        for (Bundle entry : incoming) {
            File file = checkedFile(this, entry);
            if (file == null || (total += file.length()) > 60L * 1024 * 1024) {
                deleteQueue(incoming);
                stopSelf();
                return;
            }
        }
        takeCheckpoint(this);
        releasePlayer();
        deleteQueue(queue);
        queue.clear();
        queue.addAll(incoming);
        repeat = intent.getStringExtra("repeat");
        volume = intent.getFloatExtra("volume", 0.85f);
        yieldingToWeb = false;
        sleepAt = intent.getLongExtra("sleepAt", 0);
        sleepUid = intent.getStringExtra("sleepUid");
        active = true;
        session.setActive(true);
        main.removeCallbacks(sleep);
        if (sleepAt > 0) main.postDelayed(sleep, Math.max(0, sleepAt - System.currentTimeMillis()));
        open(selected, intent.getLongExtra("position", 0), true);
    }

    private void open(int selected, long position, boolean autoPlay) {
        if (selected < 0 || selected >= queue.size()) return;
        releasePlayer();
        index = selected;
        Bundle entry = queue.get(index);
        File next = checkedFile(this, entry);
        if (next == null) { stopSelf(); return; }
        title = entry.getString("title", "");
        artist = entry.getString("artist", "");
        artwork = ArtworkStore.load(this, entry.getString("artwork", ""));
        if (!entry.getString("uid", "").equals(sleepUid)) sleepUid = "";
        playWhenReady = autoPlay && (sleepAt == 0 || System.currentTimeMillis() < sleepAt);
        publish(PlaybackState.STATE_BUFFERING);
        MediaPlayer loading = new MediaPlayer();
        player = loading;
        try {
            loading.setAudioAttributes(ATTRIBUTES);
            loading.setVolume(volume, volume);
            loading.setWakeMode(this, android.os.PowerManager.PARTIAL_WAKE_LOCK);
            loading.setDataSource(next.getAbsolutePath());
            loading.setOnPreparedListener(value -> {
                if (player != value) return;
                prepared = true;
                value.setVolume(volume, volume);
                if (position > 0 && position < value.getDuration()) value.seekTo((int) position);
                if (playWhenReady) play();
                else publish(PlaybackState.STATE_PAUSED);
            });
            loading.setOnSeekCompleteListener(value -> {
                if (player != value || !prepared) return;
                saveCheckpoint();
                publish(value.isPlaying() ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED);
            });
            loading.setOnCompletionListener(value -> {
                if (player != value) return;
                if (!sleepUid.isEmpty() || (sleepAt > 0 && sleepAt <= System.currentTimeMillis())) {
                    sleepUid = "";
                    pause(false);
                    return;
                }
                if ("one".equals(repeat)) {
                    value.seekTo(0);
                    play();
                } else if (!advance(1, true)) {
                    releasePlayer();
                    takeCheckpoint(this);
                    stopSelf();
                }
            });
            loading.setOnErrorListener((value, error, extra) -> {
                if (player == value) stopSelf();
                return true;
            });
            loading.prepareAsync();
        } catch (IOException | RuntimeException error) {
            stopSelf();
        }
    }

    private boolean canAdvance(int direction) {
        int target = index + direction;
        return !queue.isEmpty() && (target >= 0 && target < queue.size() || "all".equals(repeat));
    }

    private void skip(int direction) {
        advance(direction, playWhenReady);
    }

    private boolean advance(int direction, boolean autoPlay) {
        if (!canAdvance(direction)) return false;
        open(Math.floorMod(index + direction, queue.size()), 0, autoPlay);
        return true;
    }

    private boolean requestFocus() {
        if (hasFocus) return true;
        if (audioManager == null) return false;
        int result = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? audioManager.requestAudioFocus(audioFocusRequest)
            : audioManager.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
        return hasFocus = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
    }

    private void abandonFocus() {
        if (!hasFocus) return;
        hasFocus = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) audioManager.abandonAudioFocusRequest(audioFocusRequest);
        else audioManager.abandonAudioFocus(focusListener);
    }

    private void play() {
        if (player == null) return;
        playWhenReady = true;
        if (!prepared) return;
        mayResume = false;
        if (!requestFocus()) {
            playWhenReady = false;
            publish(PlaybackState.STATE_PAUSED);
            return;
        }
        player.start();
        main.removeCallbacks(checkpoint);
        main.post(checkpoint);
        publish(PlaybackState.STATE_PLAYING);
    }

    private void pause(boolean transientFocus) {
        if (player == null) return;
        playWhenReady = false;
        if (prepared && player.isPlaying()) player.pause();
        if (!transientFocus) {
            mayResume = false;
            abandonFocus();
        }
        main.removeCallbacks(checkpoint);
        saveCheckpoint();
        publish(PlaybackState.STATE_PAUSED);
    }

    private void publish(int state) {
        if (!active) return;
        boolean playing = state == PlaybackState.STATE_PLAYING;
        boolean buffering = state == PlaybackState.STATE_BUFFERING;
        MediaMetadata.Builder metadata = new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
            .putLong(MediaMetadata.METADATA_KEY_DURATION, prepared ? player.getDuration() : 0);
        if (artwork != null) metadata.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, artwork);
        session.setMetadata(metadata.build());
        long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_STOP;
        boolean previous = canAdvance(-1);
        boolean next = canAdvance(1);
        if (previous) actions |= PlaybackState.ACTION_SKIP_TO_PREVIOUS;
        if (next) actions |= PlaybackState.ACTION_SKIP_TO_NEXT;
        if (prepared) actions |= PlaybackState.ACTION_SEEK_TO;
        session.setPlaybackState(new PlaybackState.Builder().setActions(actions)
            .setState(state, prepared ? player.getCurrentPosition() : 0, playing ? 1f : 0f).build());
        Notification.Builder notification = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        notification.setSmallIcon(android.R.drawable.ic_media_play).setContentTitle(title).setContentText(artist)
            .setOnlyAlertOnce(true).setOngoing(playing || buffering).setContentIntent(openApp())
            .setDeleteIntent(command(STOP, 2))
            .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken())
                .setShowActionsInCompactView(previous && next ? new int[] {0, 1, 2} :
                    previous || next ? new int[] {0, 1} : new int[] {0}));
        if (artwork != null) notification.setLargeIcon(artwork);
        if (previous) notification.addAction(new Notification.Action.Builder(android.R.drawable.ic_media_previous,
            getString(R.string.playback_previous), command(PREVIOUS, 3)).build());
        notification.addAction(new Notification.Action.Builder(
            playing || buffering ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
            getString(playing || buffering ? R.string.playback_pause : R.string.playback_play),
            command(playing || buffering ? PAUSE : PLAY, 1)).build());
        if (next) notification.addAction(new Notification.Action.Builder(android.R.drawable.ic_media_next,
            getString(R.string.playback_next), command(NEXT, 4)).build());
        notification.addAction(new Notification.Action.Builder(android.R.drawable.ic_menu_close_clear_cancel,
            getString(R.string.playback_stop), command(STOP, 2)).build());
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(ID, notification.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(ID, notification.build());
        }
    }

    private PendingIntent openApp() {
        Intent intent = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(this, ID, intent, PendingIntent.FLAG_IMMUTABLE);
    }

    private PendingIntent command(String action, int request) {
        Intent intent = new Intent(this, PlaybackService.class).setAction(action);
        return PendingIntent.getService(this, request, intent, PendingIntent.FLAG_IMMUTABLE);
    }

    private void releasePlayer() {
        main.removeCallbacks(checkpoint);
        prepared = false;
        playWhenReady = false;
        mayResume = false;
        abandonFocus();
        if (player != null) {
            player.release();
            player = null;
        }
    }

    private void deleteQueue(ArrayList<Bundle> entries) {
        for (Bundle entry : entries) {
            File file = checkedFile(this, entry);
            if (file != null) file.delete();
        }
    }

    @Override public void onDestroy() {
        active = false;
        running = null;
        saveCheckpoint();
        main.removeCallbacks(sleep);
        releasePlayer();
        deleteQueue(queue);
        queue.clear();
        unregisterReceiver(noisy);
        session.release();
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
