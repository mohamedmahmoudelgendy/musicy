package app.musicy.player;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;

import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

public final class MainActivity extends Activity {
    private static final String HOST = "127.0.0.1";
    private static final int PORT = 41735;
    private static final int IMPORT_AUDIO = 1;
    private static final Object START_LOCK = new Object();
    private WebView web;
    private UpdateDownloads updates;
    private PlaybackNotification playbackNotification;
    private ValueCallback<Uri[]> filePicker;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        updates = new UpdateDownloads(this, status -> {
            if (web == null || !isLocalPlayer(Uri.parse(web.getUrl() == null ? "" : web.getUrl()))) return;
            web.evaluateJavascript("window.dispatchEvent(new CustomEvent('musicy-update-status',{detail:"
                + org.json.JSONObject.quote(status) + "}))", null);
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
                    Python.getInstance().getModule("android_entry").callAttr("start", assets.getAbsolutePath());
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

    private void openWeb() {
        web = new WebView(this);
        web.setBackgroundColor(0xff111d37);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setUserAgentString(web.getSettings().getUserAgentString() + " MusicyAndroid");
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!request.isForMainFrame() || isLocalPlayer(uri)) return false;
                String current = view.getUrl();
                if (request.hasGesture() && current != null && isLocalPlayer(Uri.parse(current))) {
                    updates.start(uri);
                }
                return true;
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (isLocalPlayer(Uri.parse(url))) updates.refreshStatus();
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
        setContentView(web);
        web.loadUrl("http://" + HOST + ":" + PORT + "/?androidVersionCode=" + BuildConfig.VERSION_CODE);
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode,resultCode,data);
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
            if (!"true".equals(result)) super.onBackPressed();
        });
    }

    @Override protected void onResume() {
        super.onResume();
        updates.resume();
    }

    @Override protected void onPause() {
        updates.pause();
        super.onPause();
    }

    @Override protected void onDestroy() {
        if (filePicker != null) filePicker.onReceiveValue(null);
        if (playbackNotification != null) playbackNotification.close();
        if (web != null) web.destroy();
        super.onDestroy();
    }

}
