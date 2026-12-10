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
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class UpdateDownloads {
    private static final String MIME = "application/vnd.android.package-archive";
    private static final Pattern ASSET = Pattern.compile(
        "^https://github[.]com/mohamedmahmoudelgendy/musicy/releases/download/android-v([1-9][0-9]{0,8})/Musicy-android[.]apk$");
    private static final Pattern FILE = Pattern.compile("^Musicy-[0-9]+-[0-9]+[.]apk$");

    private final Activity activity;
    private final DownloadManager downloads;
    private final SharedPreferences pending;
    private final Consumer<String> feedback;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable poll = this::check;
    private boolean foreground;
    private boolean validating;
    private boolean returningFromSettings;
    private boolean openedSettings;
    private String message = "";

    UpdateDownloads(Activity activity, Consumer<String> feedback) {
        this.activity = activity;
        this.feedback = feedback;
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
        if (previous > 0 && pending.getInt("version", 0) == version) {
            openedSettings = false;
            returningFromSettings = false;
            pending.edit().putBoolean("offered", false).apply();
            check();
            return true;
        }
        try {
            String filename = "Musicy-" + version + "-" + System.currentTimeMillis() + ".apk";
            DownloadManager.Request request = new DownloadManager.Request(uri)
                .setTitle("Musicy update " + version)
                .setMimeType(MIME)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
                .setDestinationInExternalFilesDir(activity, Environment.DIRECTORY_DOWNLOADS, "updates/" + filename);
            long id = downloads.enqueue(request);
            pending.edit().putLong("id", id).putInt("version", version)
                .putString("file", filename).putBoolean("offered", false).apply();
            if (previous > 0) downloads.remove(previous); // Only an older updater-owned APK.
            report("Downloading update. Keep Musicy open to see the installer.");
            schedule();
        } catch (RuntimeException unavailable) {
            report("Could not start the download. Try again.");
        }
        return true;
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
            downloads.remove(id); // Removes the completed installation package, never the app cache.
            return;
        }
        try (Cursor row = downloads.query(new DownloadManager.Query().setFilterById(id))) {
            if (row == null || !row.moveToFirst() ||
                    row.getInt(row.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)) == DownloadManager.STATUS_FAILED) {
                pending.edit().clear().apply();
                report("Update download failed. Tap Update to retry.");
                return;
            }
            if (row.getInt(row.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)) != DownloadManager.STATUS_SUCCESSFUL) {
                report("Downloading update. The installer opens when it is ready.");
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
