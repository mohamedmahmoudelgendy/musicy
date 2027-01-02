package app.musicy.player;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.util.Base64;
import java.io.File;
import java.io.FileOutputStream;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Comparator;

/** Bounded thumbnails copied from already displayed artwork. Never accesses the network. */
final class ArtworkStore {
    private static File file(Context context, String key) throws Exception {
        if (key == null || key.isEmpty() || key.length() > 2048) throw new IllegalArgumentException();
        byte[] hash = MessageDigest.getInstance("SHA-256").digest(key.getBytes("UTF-8"));
        StringBuilder name = new StringBuilder();
        for (byte b : hash) name.append(String.format(java.util.Locale.ROOT, "%02x", b & 255));
        File directory = new File(context.getCacheDir(), "media-artwork");
        if (!directory.isDirectory()) directory.mkdirs();
        return new File(directory, name + ".jpg");
    }

    static synchronized void save(Context context, String key, String encoded) {
        if (encoded == null || encoded.length() > 160000) return;
        try {
            File target = file(context, key);
            if (target.isFile()) return;
            byte[] bytes = Base64.decode(encoded, Base64.DEFAULT);
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
            if (bounds.outWidth < 1 || bounds.outHeight < 1 || bounds.outWidth > 512 || bounds.outHeight > 512) return;
            try (FileOutputStream out = new FileOutputStream(target)) { out.write(bytes); }
            File[] files = target.getParentFile().listFiles();
            if (files != null && files.length > 64) {
                Arrays.sort(files, Comparator.comparingLong(File::lastModified));
                for (int i = 0; i < files.length - 64; i++) files[i].delete();
            }
        } catch (Exception ignored) {}
    }

    static synchronized Bitmap load(Context context, String key) {
        try {
            File source = file(context, key);
            return source.isFile() ? BitmapFactory.decodeFile(source.getAbsolutePath()) : null;
        } catch (Exception ignored) { return null; }
    }

    static boolean externalEnabled(Context context) {
        return context.getSharedPreferences("musicy-media-controls", Context.MODE_PRIVATE)
            .getBoolean("external", true);
    }

    static boolean externalButton(android.content.Intent intent) {
        android.view.KeyEvent key = intent.getParcelableExtra(android.content.Intent.EXTRA_KEY_EVENT);
        if (key == null) return false;
        int code = key.getKeyCode();
        return code == android.view.KeyEvent.KEYCODE_MEDIA_PLAY || code == android.view.KeyEvent.KEYCODE_MEDIA_PAUSE
            || code == android.view.KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE || code == android.view.KeyEvent.KEYCODE_MEDIA_NEXT
            || code == android.view.KeyEvent.KEYCODE_MEDIA_PREVIOUS;
    }
}
