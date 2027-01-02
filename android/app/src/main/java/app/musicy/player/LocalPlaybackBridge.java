package app.musicy.player;

import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.UUID;
import java.util.function.BooleanSupplier;

public final class LocalPlaybackBridge implements AutoCloseable {
    private static final int CHUNK_BYTES = 192 * 1024;
    private static final long MAX_BYTES = 60L * 1024 * 1024;
    private final Activity activity;
    private final WebView web;
    private final PlaybackNotification notification;
    private final BooleanSupplier trustedPage;
    private final BooleanSupplier foreground;
    private Transfer transfer;
    private final ArrayList<Bundle> staged = new ArrayList<>();
    private long stagedBytes;
    private boolean closed;
    private boolean checkedCache;
    private boolean launchMayBePending;
    private long generation;

    private static final class Transfer {
        final String token = UUID.randomUUID().toString();
        final File file;
        final FileOutputStream stream;
        final MessageDigest digest;
        final long size;
        long written;

        Transfer(File directory, long size) throws IOException, NoSuchAlgorithmException {
            this.size = size;
            digest = MessageDigest.getInstance("SHA-256");
            file = new File(directory, token + ".audio");
            stream = new FileOutputStream(file);
        }
    }

    LocalPlaybackBridge(Activity activity, WebView web, PlaybackNotification notification,
                        BooleanSupplier trustedPage, BooleanSupplier foreground) {
        this.activity = activity;
        this.web = web;
        this.notification = notification;
        this.trustedPage = trustedPage;
        this.foreground = foreground;
    }

    private boolean mayStartPlayback() {
        return trustedPage.getAsBoolean() && foreground.getAsBoolean();
    }

    @JavascriptInterface
    public synchronized String begin(long size) {
        if (closed || size <= 0 || size > MAX_BYTES - stagedBytes || staged.size() >= 6 || !mayStartPlayback()) return "";
        discard();
        try {
            File directory = new File(activity.getCacheDir(), "local-playback");
            if (!directory.isDirectory() && !directory.mkdir()) return "";
            if (!checkedCache) {
                checkedCache = true;
                File[] oldFiles = directory.listFiles();
                if (oldFiles != null) for (File file : oldFiles) {
                    if (file.isFile() && file.getName().matches("[a-f0-9-]{36}[.]audio")
                            && !PlaybackService.isActive() && System.currentTimeMillis() - file.lastModified() > 24L * 60 * 60 * 1000) {
                        file.delete();
                    }
                }
            }
            if (directory.getUsableSpace() < size) return "";
            transfer = new Transfer(directory, size);
            return transfer.token;
        } catch (IOException | NoSuchAlgorithmException failure) {
            return "";
        }
    }

    @JavascriptInterface
    public synchronized boolean append(String token, long offset, String encoded) {
        if (!matches(token) || transfer.written != offset || encoded == null || encoded.isEmpty()
                || encoded.length() > 4 * ((CHUNK_BYTES + 2) / 3)) return false;
        try {
            byte[] bytes = Base64.decode(encoded, Base64.NO_WRAP);
            if (bytes.length == 0 || bytes.length > CHUNK_BYTES || transfer.written + bytes.length > transfer.size) return false;
            transfer.stream.write(bytes);
            transfer.digest.update(bytes);
            transfer.written += bytes.length;
            return true;
        } catch (IOException | IllegalArgumentException failure) {
            discard();
            return false;
        }
    }

    @JavascriptInterface
    public synchronized boolean stage(String token, String fingerprint, String title, String artist, String id, String uid, String artwork) {
        if (!matches(token) || title == null || artist == null || title.length() > 240 || artist.length() > 240
                || id == null || !id.matches("device-[A-Za-z0-9_-]{1,128}") || uid == null || !uid.matches("[A-Za-z0-9_-]{0,128}")
                || transfer.written != transfer.size || !mayStartPlayback()) return false;
        Transfer completed = transfer;
        try {
            if (fingerprint == null || !fingerprint.equals(hex(completed.digest.digest()))) return false;
            completed.stream.close();
        } catch (IOException failure) {
            return false;
        }
        Bundle entry = new Bundle();
        entry.putString("file", completed.file.getName());
        entry.putString("title", title);
        entry.putString("artist", artist);
        entry.putString("id", id);
        entry.putString("uid", uid);
        if (artwork != null && artwork.length() <= 2048) entry.putString("artwork", artwork);
        staged.add(entry);
        stagedBytes += completed.size;
        transfer = null;
        return true;
    }

    @JavascriptInterface
    public synchronized boolean play(int selected, String repeat, long position, long sleepAt, String sleepUid, double volume) {
        if (closed || selected < 0 || selected >= staged.size() || !mayStartPlayback()) return false;
        discard();
        ArrayList<Bundle> queue = new ArrayList<>(staged);
        staged.clear();
        stagedBytes = 0;
        long request = ++generation;
        launchMayBePending = true;
        long deadline = sleepAt > 0 && sleepAt <= System.currentTimeMillis() + 90L * 60 * 1000 ? sleepAt : 0;
        activity.runOnUiThread(() -> {
            synchronized (this) {
                if (closed || generation != request || !mayStartPlayback()) {
                    if (generation == request) launchMayBePending = false;
                    delete(queue);
                    return;
                }
            }
            try {
                Intent launch = new Intent(activity, PlaybackService.class).putParcelableArrayListExtra("queue", queue)
                    .putExtra("selected", selected).putExtra("repeat", repeat).putExtra("position", Math.max(0, position))
                    .putExtra("volume", Double.isFinite(volume) ? (float) Math.min(1, Math.max(0, volume)) : 0.85f)
                    .putExtra("sleepAt", deadline).putExtra("sleepUid", sleepUid == null || sleepUid.length() > 128 ? "" : sleepUid);
                notification.suspendForNativePlayback();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) activity.startForegroundService(launch);
                else activity.startService(launch);
            } catch (RuntimeException failure) {
                synchronized (this) { if (generation == request) launchMayBePending = false; }
                delete(queue);
                if (trustedPage.getAsBoolean()) {
                    web.evaluateJavascript("window.dispatchEvent(new Event('musicy-local-playback-error'))", null);
                }
            }
        });
        return true;
    }

    @JavascriptInterface
    public synchronized void setVolume(double value) {
        if (closed || !trustedPage.getAsBoolean() || !Double.isFinite(value) || !PlaybackService.isActive()) return;
        float gain = (float) Math.min(1, Math.max(0, value));
        activity.runOnUiThread(() -> PlaybackService.setPlaybackVolume(gain));
    }

    @JavascriptInterface
    public synchronized void clearPending() {
        discard();
        delete(staged);
        staged.clear();
        stagedBytes = 0;
    }

    @JavascriptInterface
    public synchronized String takeCheckpoint() {
        return closed || !trustedPage.getAsBoolean() ? "null" : PlaybackService.takeCheckpoint(activity);
    }

    @JavascriptInterface
    public synchronized int stopForWeb(int request) {
        if (closed || !trustedPage.getAsBoolean()) return 0;
        generation++;
        clearPending();
        boolean waitForRelease = launchMayBePending || PlaybackService.isActive();
        launchMayBePending = false;
        if (!waitForRelease) {
            PlaybackService.takeCheckpoint(activity);
            return 1;
        }
        activity.runOnUiThread(() -> {
            PlaybackService.yieldToWeb(activity);
            activity.stopService(new Intent(activity, PlaybackService.class));
            if (trustedPage.getAsBoolean()) {
                web.evaluateJavascript("window.dispatchEvent(new CustomEvent('musicy-local-playback-yielded',{detail:"
                    + request + "}))", null);
            }
        });
        return 2;
    }

    private void delete(ArrayList<Bundle> files) {
        File directory = new File(activity.getCacheDir(), "local-playback");
        for (Bundle entry : files) {
            String filename = entry.getString("file", "");
            if (filename.matches("[a-f0-9-]{36}[.]audio")) new File(directory, filename).delete();
        }
    }

    private boolean matches(String token) {
        return transfer != null && transfer.token.equals(token);
    }

    private static String hex(byte[] bytes) {
        final String digits = "0123456789abcdef";
        StringBuilder result = new StringBuilder(2 * bytes.length);
        for (byte value : bytes) {
            result.append(digits.charAt((value & 0xff) >>> 4));
            result.append(digits.charAt(value & 0x0f));
        }
        return result.toString();
    }

    private void discard() {
        if (transfer == null) return;
        try { transfer.stream.close(); } catch (IOException ignored) {}
        transfer.file.delete();
        transfer = null;
    }

    @Override public synchronized void close() {
        closed = true;
        generation++;
        clearPending();
    }
}
