package app.musicy.player;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

import java.io.File;
import java.util.Arrays;
import java.util.HashSet;
import java.util.function.Consumer;
import java.util.function.LongConsumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class UpdateDownloads {
    private static final String MIME = "application/vnd.android.package-archive";
    private static final Pattern ASSET = Pattern.compile(
        "^https://github[.]com/mohamedmahmoudelgendy/musicy-releases/releases/download/android-v([1-9][0-9]{0,8})/Musicy-android[.]apk$");
    private static final Pattern FILE = Pattern.compile("^Musicy-[0-9]+-[0-9]+[.]apk$");
    private static final long MAX_APK_BYTES = 512L * 1024 * 1024;

    private final Activity activity;
    private final DownloadManager downloads;
    private final SharedPreferences pending;
    private final Consumer<String> feedback;
    private final LongConsumer usage;
    private long sampledDownload = -1;
    private long sampledBytes;
    private long receivedInActivity;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable poll = this::check;
    private boolean foreground;
    private boolean validating;
    private boolean returningFromSettings;
    private boolean openedSettings;
    private String message = "";

    UpdateDownloads(Activity activity, Consumer<String> feedback, LongConsumer usage) {
        this.activity = activity;
        this.feedback = feedback;
        this.usage = usage;
        downloads = (DownloadManager) activity.getSystemService(Context.DOWNLOAD_SERVICE);
        pending = activity.getSharedPreferences("musicy-update", Context.MODE_PRIVATE);
    }

    void resume() {
        foreground = true;
        handler.removeCallbacks(poll);
        // Let the Activity reach the foreground before opening another Activity.
        handler.postDelayed(poll, 350);
    }

    void pause() {
        foreground = false;
        handler.removeCallbacks(poll);
    }

    void refreshStatus() {
        if (!message.isEmpty()) feedback.accept(message);
        if (sampledDownload > 0) usage.accept(receivedInActivity);
    }

    boolean start(Uri uri) {
        Matcher matcher = ASSET.matcher(uri.toString());
        if (!matcher.matches()) return false;
        int version = Integer.parseInt(matcher.group(1));
        if (version <= BuildConfig.VERSION_CODE) return false;
        if (downloads == null) {
            report("Android's download service is unavailable.");
            return true;
        }
        long previous = pending.getLong("id", -1);
        int previousVersion = pending.getInt("version", 0);
        if (ownsDownload(previous, previousVersion) && previousVersion == version) {
            openedSettings = false;
            returningFromSettings = false;
            pending.edit().putBoolean("offered", false).apply();
            check();
            return true;
        }
        try {
            File folder = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (folder == null || folder.getUsableSpace() < 32L * 1024 * 1024) {
                report("Not enough space to start this update.");
                return true;
            }
            String filename = "Musicy-" + version + "-" + System.currentTimeMillis() + ".apk";
            DownloadManager.Request request = new DownloadManager.Request(uri)
                .setTitle("Musicy update " + version)
                .setMimeType(MIME)
                .setAllowedNetworkTypes(DownloadManager.Request.NETWORK_WIFI)
                .setAllowedOverMetered(false)
                .setAllowedOverRoaming(false)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
                .setDestinationInExternalFilesDir(activity, Environment.DIRECTORY_DOWNLOADS, "updates/" + filename);
            long id = downloads.enqueue(request);
            sampledDownload = id;
            sampledBytes = 0;
            usage.accept(receivedInActivity);
            pending.edit().putLong("id", id).putInt("version", version)
                .putString("file", filename).putBoolean("offered", false).apply();
            if (ownsDownload(previous, previousVersion)) downloads.remove(previous);
            report("Update queued for unmetered Wi-Fi. Keep Musicy open to see the installer.");
            schedule();
        } catch (RuntimeException unavailable) {
            report("Could not start the download. Try again.");
        }
        return true;
    }

    void cancel() {
        long id = pending.getLong("id", -1);
        int version = pending.getInt("version", 0);
        if (!ownsDownload(id, version)) { report("No update download to cancel."); return; }
        pending.edit().clear().apply();
        handler.removeCallbacks(poll);
        downloads.remove(id);
        report("Update download cancelled. Your library was not changed.");
    }

    private boolean ownsDownload(long id, int version) {
        if (id <= 0 || version <= 0 || downloads == null) return false;
        try (Cursor row = downloads.query(new DownloadManager.Query().setFilterById(id))) {
            return row != null && row.moveToFirst() && matchesSource(row, version);
        } catch (RuntimeException unavailable) { return false; }
    }

    private static boolean matchesSource(Cursor row, int version) {
        String original = row.getString(row.getColumnIndexOrThrow(DownloadManager.COLUMN_URI));
        if (original == null) return false;
        Matcher uri = ASSET.matcher(original);
        return uri.matches() && Integer.parseInt(uri.group(1)) == version;
    }

    private void schedule() {
        handler.removeCallbacks(poll);
        if (foreground) handler.postDelayed(poll, 1000);
    }

    private void check() {
        if (!foreground || downloads == null || validating) return;
        long id = pending.getLong("id", -1);
        int version = pending.getInt("version", 0);
        if (id <= 0) return;
        if (version <= BuildConfig.VERSION_CODE) {
            pending.edit().clear().apply();
            if (ownsDownload(id, version)) downloads.remove(id);
            return;
        }
        try (Cursor row = downloads.query(new DownloadManager.Query().setFilterById(id))) {
            if (row == null || !row.moveToFirst() || !matchesSource(row, version)) {
                pending.edit().clear().apply();
                report("Update download failed. Tap Update to retry.");
                return;
            }
            long received = row.getLong(row.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
            collectDownloadBytes(id, received);
            int downloadStatus = row.getInt(row.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
            if (downloadStatus == DownloadManager.STATUS_FAILED) {
                int reason = row.getInt(row.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON));
                pending.edit().clear().apply();
                downloads.remove(id);
                report(reason == DownloadManager.ERROR_INSUFFICIENT_SPACE
                    ? "Not enough space for this update. Free space and retry." : "Update download failed. Tap Update to retry.");
                return;
            }
            if (downloadStatus != DownloadManager.STATUS_SUCCESSFUL) {
                long total = row.getLong(row.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
                String progress = total > 0 ? " " + (received * 100 / total) + "%" : "";
                report(downloadStatus == DownloadManager.STATUS_PAUSED || downloadStatus == DownloadManager.STATUS_PENDING
                    ? "Waiting for unmetered Wi-Fi or download service." + progress
                    : "Downloading update." + progress + " The installer opens when ready.");
                schedule();
                return;
            }
            if (pending.getBoolean("offered", false)) return;
            String name = pending.getString("file", "");
            File folder = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (folder == null || !FILE.matcher(name).matches()) {
                report("The downloaded APK is missing. Tap Update to retry.");
                pending.edit().clear().apply();
                return;
            }
            File apk = new File(new File(folder, "updates"), name);
            if (!apk.isFile() || apk.length() <= 0 || apk.length() > MAX_APK_BYTES ||
                    apk.length() != row.getLong(row.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES))) {
                pending.edit().clear().apply();
                downloads.remove(id);
                report("The downloaded APK has an unexpected size. Tap Update to retry.");
                return;
            }
            validating = true;
            report("Verifying the downloaded update...");
            new Thread(() -> {
                boolean verified = matchesInstalledApp(apk, version);
                handler.post(() -> {
                    validating = false;
                    if (pending.getLong("id", -1) != id) { schedule(); return; }
                    if (!verified) {
                        pending.edit().clear().apply();
                        downloads.remove(id);
                        report("Update rejected: its app ID, version, or signing certificate did not match.");
                        return;
                    }
                    if (foreground) openInstaller(apk);
                });
            }, "Musicy APK verification").start();
        } catch (RuntimeException unavailable) {
            report("Could not read the download. Reopen Musicy and try again.");
        }
    }

    private void collectDownloadBytes(long id, long received) {
        if (received < 0 || received > MAX_APK_BYTES) return;
        // Resumed downloads may contain bytes received before this Activity began.
        if (sampledDownload != id) {
            sampledDownload = id;
            sampledBytes = received;
        } else if (received > sampledBytes) {
            receivedInActivity += received - sampledBytes;
            sampledBytes = received;
        }
        usage.accept(receivedInActivity);
    }

    private boolean matchesInstalledApp(File apk, int version) {
        try {
            PackageManager manager = activity.getPackageManager();
            int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
            PackageInfo archive = manager.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
            if (archive == null || !activity.getPackageName().equals(archive.packageName)) return false;
            long actual = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? archive.getLongVersionCode() : archive.versionCode;
            if (actual != version || actual <= BuildConfig.VERSION_CODE) return false;
            Signature[] current = certificates(manager.getPackageInfo(activity.getPackageName(), flags));
            Signature[] target = certificates(archive);
            return current != null && target != null && current.length > 0 &&
                new HashSet<>(Arrays.asList(current)).equals(new HashSet<>(Arrays.asList(target)));
        } catch (PackageManager.NameNotFoundException | RuntimeException unavailable) {
            return false;
        }
    }

    private static Signature[] certificates(PackageInfo info) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && info.signingInfo != null)
            return info.signingInfo.getApkContentsSigners();
        return info.signatures;
    }

    private void openInstaller(File apk) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                    !activity.getPackageManager().canRequestPackageInstalls()) {
                report("Allow installs from Musicy in Android settings, then go back to continue.");
                if (returningFromSettings) {
                    returningFromSettings = false;
                    pending.edit().putBoolean("offered", true).apply();
                    return;
                }
                if (!openedSettings) {
                    openedSettings = true;
                    returningFromSettings = true;
                    activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + activity.getPackageName())));
                }
                return;
            }
            returningFromSettings = false;
            openedSettings = false;
            Uri uri = UpdateApkProvider.uri(activity, apk);
            Intent install = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, MIME);
            install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            pending.edit().putBoolean("offered", true).apply();
            report("Android will ask you to confirm Install. Your existing app data stays in place.");
            activity.startActivity(install);
        } catch (ActivityNotFoundException | SecurityException | IllegalArgumentException unsupported) {
            pending.edit().putBoolean("offered", true).apply();
            report("Android could not open the installer. Review this device's install settings.");
        }
    }

    private void report(String value) {
        if (value.equals(message)) return;
        message = value;
        if (foreground) refreshStatus();
    }
}
