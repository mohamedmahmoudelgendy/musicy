package app.musicy.player;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.IntentFilter;
import android.content.Intent;
import android.net.Uri;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Handler;
import android.os.Looper;
import android.os.Bundle;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private static final String HOST = "127.0.0.1";
    private static final int PORT = 41735;
    private static final int IMPORT_AUDIO = 1;
    private static final int EXPORT_LIBRARY = 2;
    private static final int MAX_BACKUP_BYTES = 5 * 1024 * 1024;
    private static final Object START_LOCK = new Object();
    private WebView web;
    private UpdateDownloads updates;
    private PlaybackNotification playbackNotification;
    private LocalPlaybackBridge localPlayback;
    private volatile boolean activityForeground;
    private volatile boolean trustedPlayerPage;

    private ValueCallback<Uri[]> filePicker;
    private byte[] pendingBackup;
    private boolean readingBackup;
    private final Handler statsHandler = new Handler(Looper.getMainLooper());
    private NetworkUsageReader usageReader;
    private final ExecutorService usageWorker = Executors.newSingleThreadExecutor();
    private long statsRx = -1;
    private long statsTx = -1;
    private long nextUsageRead;
    private ConnectivityManager connections;
    private boolean watchingNetwork;
    private boolean watchingDataSaver;
    private final BroadcastReceiver dataSaverChanges = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) { sendNetworkState(); }
    };
    private final String statsSession = java.util.UUID.randomUUID().toString();
    private final ConnectivityManager.NetworkCallback networkChanges = new ConnectivityManager.NetworkCallback() {
        @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities capabilities) {
            statsHandler.post(MainActivity.this::sendNetworkState);
        }
        @Override public void onLost(Network network) {
            statsHandler.post(MainActivity.this::sendNetworkState);
        }
    };

    private void sendNetworkState() {
        if (!isPlayerPage()) return;
        Network active = connections == null ? null : connections.getActiveNetwork();
        NetworkCapabilities capabilities = active == null ? null : connections.getNetworkCapabilities(active);
        boolean connected = capabilities != null && capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
        String transport = !connected ? "unknown"
            : capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN) ? "vpn"
            : capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ? "wifi"
            : capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ? "mobile" : "other";
        String metered = !connected ? "null"
            : Boolean.toString(!capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED));
        String saveData = connections == null ? "null" : Boolean.toString(
            connections.getRestrictBackgroundStatus() != ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED);
        web.evaluateJavascript("window.dispatchEvent(new CustomEvent('musicy-native-network',{detail:{transport:"
            + JSONObject.quote(transport) + ",metered:" + metered + ",saveData:" + saveData + "}}))", null);
    }

    private void sendUsageHistory() {
        long now = android.os.SystemClock.elapsedRealtime();
        if (now < nextUsageRead) return;
        nextUsageRead = now + 60_000;
        usageWorker.execute(() -> {
            JSONObject history = usageReader.month();
            statsHandler.post(() -> {
                if (isPlayerPage()) web.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('musicy-native-usage',{detail:" + history + "}))", null);
            });
        });
    }
    private final Runnable sampleStats = new Runnable() {
        @Override public void run() {
            if (web == null || isDestroyed()) return;
            if (isPlayerPage()) {
                long rx = usageReader.received(), tx = usageReader.sent();
                long received = statsRx < 0 || rx < statsRx ? -1 : rx - statsRx;
                long sent = statsTx < 0 || tx < statsTx ? -1 : tx - statsTx;
                long total = received < 0 || sent < 0 ? -1 : received + sent;
                web.evaluateJavascript("window.dispatchEvent(new CustomEvent('musicy-native-traffic',{detail:{session:"
                    + JSONObject.quote(statsSession) + ",bytes:" + total + ",rx:" + received + ",tx:" + sent + "}}))", null);
                sendUsageHistory();
            }
            statsHandler.postDelayed(this, 10000);
        }
    };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        usageReader = new NetworkUsageReader(this);
        statsRx = usageReader.received();
        statsTx = usageReader.sent();
        connections = getSystemService(ConnectivityManager.class);
        if (connections != null) {
            try {
                connections.registerDefaultNetworkCallback(networkChanges);
                watchingNetwork = true;
            } catch (RuntimeException unavailable) {}
            try {
                IntentFilter filter = new IntentFilter(ConnectivityManager.ACTION_RESTRICT_BACKGROUND_CHANGED);
                if (android.os.Build.VERSION.SDK_INT >= 33) {
                    registerReceiver(dataSaverChanges, filter, Context.RECEIVER_NOT_EXPORTED);
                } else {
                    registerReceiver(dataSaverChanges, filter);
                }
                watchingDataSaver = true;
            } catch (RuntimeException unavailable) {}
        }
        updates = new UpdateDownloads(this, status -> {
            if (web == null || !isLocalPlayer(Uri.parse(web.getUrl() == null ? "" : web.getUrl()))) return;
            web.evaluateJavascript("window.dispatchEvent(new CustomEvent('musicy-update-status',{detail:"
                + org.json.JSONObject.quote(status) + "}))", null);
        }, bytes -> {
            if (!isPlayerPage()) return;
            web.evaluateJavascript("window.dispatchEvent(new CustomEvent('musicy-update-usage',{detail:{session:"
                + JSONObject.quote(statsSession) + ",bytes:" + bytes + "}}))", null);
        });
        TextView status = new TextView(this);
        status.setText("Opening Musicy…");
        status.setGravity(android.view.Gravity.CENTER);
        setContentView(status);

        new Thread(() -> {
            try {
                synchronized (START_LOCK) {
                    long installed = getPackageManager().getPackageInfo(getPackageName(), 0).lastUpdateTime;
                    File cache = new File(getCodeCacheDir(), "musicy-web-" + installed);
                    File assets = new File(cache, "web");
                    File ready = new File(cache, ".ready");
                    if (!ready.isFile()) {
                        copyAssets("web", assets);
                        if (!ready.createNewFile() && !ready.isFile()) throw new IOException("Asset marker");
                    }
                    if (!Python.isStarted()) Python.start(new AndroidPlatform(getApplicationContext()));
                    Python.getInstance().getModule("android_entry").callAttr("start", assets.getAbsolutePath(), getFilesDir().getAbsolutePath());
                }
                runOnUiThread(() -> {
                    if (!isDestroyed()) openWeb();
                });
            } catch (Exception error) {
                android.util.Log.e("Musicy", "Cannot start local player", error);
                runOnUiThread(() -> status.setText("Musicy couldn’t start. Close and reopen the app."));
            }
        },"Musicy startup").start();
    }

    private void copyAssets(String path, File dest) throws IOException {
        String[] names = getAssets().list(path);
        if (names != null && names.length > 0) {
            if (!dest.isDirectory() && !dest.mkdirs()) throw new IOException("Cannot create asset directory");
            for (String name : names) copyAssets(path + "/" + name, new File(dest, name));
            return;
        }
        try (InputStream in = getAssets().open(path); OutputStream out = new FileOutputStream(dest)) {
            byte[] buffer = new byte[32768];
            for (int count; (count = in.read(buffer)) != -1;) out.write(buffer, 0, count);
        }
    }

    private static boolean isLocalPlayer(Uri uri) {
        return "http".equals(uri.getScheme()) && HOST.equals(uri.getHost()) && uri.getPort() == PORT;
    }

    private boolean isPlayerPage() {
        if (web == null || isDestroyed() || web.getUrl() == null) return false;
        Uri page = Uri.parse(web.getUrl());
        return isLocalPlayer(page) && ("/".equals(page.getPath()) || "/index.html".equals(page.getPath()));
    }

    private void backupStatus(String status) {
        if (!isPlayerPage()) return;
        web.evaluateJavascript("window.dispatchEvent(new CustomEvent('musicy-backup-status',{detail:"
            + JSONObject.quote(status) + "}))", null);
    }

    private void startBackupExport() {
        if (readingBackup || pendingBackup != null) return;
        readingBackup = true;
        web.evaluateJavascript("window.musicyTakeLibraryBackup?.()", encoded -> {
            readingBackup = false;
            if (!isPlayerPage()) return;
            try {
                if (encoded == null || encoded.length() > MAX_BACKUP_BYTES * 6L + 2) throw new JSONException("Backup length");
                Object value = new JSONTokener(encoded).nextValue();
                if (!(value instanceof String)) throw new JSONException("Backup type");
                String json = (String) value;
                if (json.length() > MAX_BACKUP_BYTES) throw new JSONException("Backup length");
                byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
                JSONObject document = new JSONObject(json);
                if (bytes.length > MAX_BACKUP_BYTES || !"musicy-library-v2".equals(document.optString("format"))
                        || document.optJSONArray("likes") == null || document.optJSONArray("playlists") == null
                        || document.optJSONObject("settings") == null) throw new JSONException("Backup shape");
                Intent picker = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                picker.addCategory(Intent.CATEGORY_OPENABLE);
                picker.setType("application/json");
                picker.putExtra(Intent.EXTRA_TITLE, "Musicy-library.json");
                pendingBackup = bytes;
                startActivityForResult(picker, EXPORT_LIBRARY);
            } catch (JSONException | ActivityNotFoundException | SecurityException error) {
                pendingBackup = null;
                backupStatus("Could not open the backup file picker.");
            }
        });
    }

    private void writeBackup(Intent data, int resultCode) {
        byte[] bytes = pendingBackup;
        pendingBackup = null;
        if (bytes == null) return;
        Uri dest = data == null ? null : data.getData();
        if (resultCode != RESULT_OK || dest == null || !"content".equals(dest.getScheme())) {
            backupStatus("Backup export cancelled.");
            return;
        }
        new Thread(() -> {
            String status;
            try (OutputStream output = getContentResolver().openOutputStream(dest, "wt")) {
                if (output == null) throw new IOException("Document output unavailable");
                output.write(bytes);
                status = "Backup file saved.";
            } catch (IOException | SecurityException error) {
                status = "Could not write the backup file.";
            }
            String result = status;
            runOnUiThread(() -> backupStatus(result));
        }, "Musicy backup export").start();
    }

    private void openWeb() {
        web = new WebView(this);
        if (android.os.Build.VERSION.SDK_INT >= 26) web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        web.setBackgroundColor(0xff160f14);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setUserAgentString(web.getSettings().getUserAgentString() + " MusicyAndroid");
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (isLocalPlayer(uri) && "/musicy-native/export-library".equals(uri.getPath())) {
                    if (request.isForMainFrame() && request.hasGesture() && isPlayerPage()) startBackupExport();
                    return true;
                }
                if (request.isForMainFrame() && request.hasGesture() && isLocalPlayer(uri)
                        && "/musicy-native/cancel-update".equals(uri.getPath()) && view.getUrl() != null
                        && isLocalPlayer(Uri.parse(view.getUrl()))) { updates.cancel(); return true; }
                if (!request.isForMainFrame()) return true;
                if (isLocalPlayer(uri) && ("/".equals(uri.getPath()) || "/index.html".equals(uri.getPath()))) return false;
                if (request.hasGesture() && isPlayerPage()) {
                    updates.start(uri);
                }
                return true;
            }
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                trustedPlayerPage = false;
            }

            @Override public void onPageFinished(WebView view, String url) {
                trustedPlayerPage = isPlayerPage() && isLocalPlayer(Uri.parse(url));
                if (trustedPlayerPage) {
                    view.evaluateJavascript("window.musicyNativeBackupAvailable = true", null);
                    sendNetworkState();
                    nextUsageRead = 0;
                    updates.refreshStatus();
                    statsHandler.removeCallbacks(sampleStats);
                    statsHandler.post(sampleStats);
                }
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePicker != null) filePicker.onReceiveValue(null);
                filePicker = callback;
                try {
                    startActivityForResult(params.createIntent(), IMPORT_AUDIO);
                } catch (ActivityNotFoundException error) {
                    filePicker.onReceiveValue(null);
                    filePicker = null;
                }
                return true;
            }
        });
        playbackNotification = new PlaybackNotification(this, web);
        web.addJavascriptInterface(playbackNotification, "MusicyPlayback");
        localPlayback = new LocalPlaybackBridge(this, web, playbackNotification,
            () -> trustedPlayerPage, () -> activityForeground);
        web.addJavascriptInterface(localPlayback, "MusicyLocalPlayback");
        setContentView(web);
        web.loadUrl("http://" + HOST + ":" + PORT + "/?androidVersionCode=" + BuildConfig.VERSION_CODE);
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode,resultCode,data);
        if (requestCode == EXPORT_LIBRARY) {
            writeBackup(data, resultCode);
            return;
        }
        if (requestCode == IMPORT_AUDIO && filePicker != null) {
            ValueCallback<Uri[]> callback = filePicker;
            filePicker = null;
            if (resultCode == RESULT_OK && data != null && data.getClipData() != null) {
                android.content.ClipData selected = data.getClipData();
                Uri[] files = new Uri[selected.getItemCount()];
                for (int i = 0; i < files.length; i++) files[i] = selected.getItemAt(i).getUri();
                callback.onReceiveValue(files);
            } else {
                callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode,data));
            }
        }
    }

    @Override public void onBackPressed() {
        if (web == null) super.onBackPressed();
        else web.evaluateJavascript("(()=>{const d=document.querySelector('dialog[open]');if(d){d.close();return true;}const b=document.querySelector('.app-shell[data-view]:not([data-view=home]) #brandHomeBtn');if(b){b.click();return true;}return false;})()", result -> {
            if ("true".equals(result) || isFinishing() || isDestroyed()) return;
            if ((PlaybackService.isActive() || (playbackNotification != null && playbackNotification.isPlaybackActive())) && moveTaskToBack(true)) return;
            super.onBackPressed();
        });
    }

    @Override protected void onResume() {
        super.onResume();
        activityForeground = true;
        updates.resume();
    }

    @Override protected void onPause() {
        activityForeground = false;
        updates.pause();
        super.onPause();
    }

    @Override protected void onDestroy() {
        statsHandler.removeCallbacks(sampleStats);
        if (watchingNetwork) connections.unregisterNetworkCallback(networkChanges);
        if (watchingDataSaver) unregisterReceiver(dataSaverChanges);
        usageWorker.shutdownNow();
        if (filePicker != null) filePicker.onReceiveValue(null);
        if (localPlayback != null) localPlayback.close();
        if (playbackNotification != null) playbackNotification.close();
        if (web != null) web.destroy();
        super.onDestroy();
    }

}
