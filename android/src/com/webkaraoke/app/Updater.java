package com.webkaraoke.app;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Updates the app from the project's GitHub releases: checks the latest release, downloads
 * its WebKaraoke.apk and hands it to Android's installer (the user confirms on screen).
 */
public final class Updater {
    static final String LATEST = "https://api.github.com/repos/jushualugo2/web-karaoke/releases/latest";
    static final String ASSET = "WebKaraoke.apk";
    static final String ACTION_STATUS = "com.webkaraoke.app.INSTALL_STATUS";

    // idle | checking | none | available | downloading | installing | error
    private static volatile String state = "idle";
    private static volatile String message = "";
    private static volatile String latest = "", notes = "", apkUrl = "";
    private static volatile long size, done;
    private static Thread thread;

    private Updater() {
    }

    public static String statusJson() {
        try {
            JSONObject o = new JSONObject();
            o.put("state", state);
            o.put("message", message);
            o.put("latest", latest);
            o.put("notes", notes);
            o.put("size", size);
            o.put("done", done);
            return o.toString();
        } catch (Exception e) {
            return "{\"state\":\"error\"}";
        }
    }

    private static synchronized boolean busy() {
        return thread != null && thread.isAlive();
    }

    /** Looks for a newer release than current (e.g. "1.4.0"). */
    public static synchronized void check(final String current) {
        if (busy()) return;
        state = "checking";
        message = "";
        thread = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject r = new JSONObject(new String(get(LATEST), StandardCharsets.UTF_8));
                    String tag = r.optString("tag_name", "").replaceFirst("^[vV]", "");
                    JSONArray assets = r.optJSONArray("assets");
                    String url = "";
                    long len = 0;
                    for (int i = 0; assets != null && i < assets.length(); i++) {
                        JSONObject a = assets.getJSONObject(i);
                        if (ASSET.equals(a.optString("name"))) {
                            url = a.optString("browser_download_url");
                            len = a.optLong("size");
                        }
                    }
                    latest = tag;
                    notes = r.optString("body", "");
                    apkUrl = url;
                    size = len;
                    done = 0;
                    if (url.isEmpty() || compare(tag, current) <= 0) {
                        state = "none";
                        message = "You have the latest version";
                    } else {
                        state = "available";
                        message = "Version " + tag + " is available";
                    }
                } catch (Throwable e) {
                    state = "error";
                    message = "Could not check for updates. Are you online?";
                }
            }
        }, "karaoke-update-check");
        thread.setDaemon(true);
        thread.start();
    }

    /** Downloads the new APK and starts the install (Android then asks the user to confirm). */
    public static synchronized void download(final Context ctx) {
        if (busy() || !"available".equals(state)) return;
        state = "downloading";
        done = 0;
        message = "Downloading version " + latest + "…";
        final Context app = ctx.getApplicationContext();
        thread = new Thread(new Runnable() {
            @Override
            public void run() {
                File apk = new File(app.getCacheDir(), "update.apk");
                try {
                    fetch(apkUrl, apk);
                    if (size > 0 && apk.length() != size) throw new IOException("Download incomplete, try again");
                    state = "installing";
                    message = "Confirm the update on screen…";
                    install(app, apk);
                } catch (Throwable e) {
                    state = "error";
                    message = "Update failed: " + (e.getMessage() != null ? e.getMessage() : e);
                    apk.delete();
                }
            }
        }, "karaoke-update");
        thread.setDaemon(true);
        thread.start();
    }

    /** Result from the installer (MainActivity passes it on). */
    static void installResult(int status, String msg) {
        if (status == PackageInstaller.STATUS_SUCCESS) {
            state = "none";
            message = "Updated";
        } else if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
            state = "available";
            message = "Update cancelled";
        } else {
            state = "error";
            message = "Update failed" + (msg != null && !msg.isEmpty() ? ": " + msg : "");
        }
    }

    private static void install(Context ctx, File apk) throws IOException {
        PackageInstaller pi = ctx.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams p = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        p.setAppPackageName(ctx.getPackageName());
        int id = pi.createSession(p);
        try (PackageInstaller.Session s = pi.openSession(id)) {
            try (InputStream in = new FileInputStream(apk); OutputStream out = s.openWrite(ASSET, 0, apk.length())) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                s.fsync(out);
            }
            Intent i = new Intent(ctx, MainActivity.class).setAction(ACTION_STATUS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            PendingIntent pending = PendingIntent.getActivity(ctx, id, i, flags);
            s.commit(pending.getIntentSender());
        }
    }

    /** -1, 0 or 1, comparing "1.10.0" style versions number by number. */
    static int compare(String a, String b) {
        String[] x = a.split("[^0-9]+"), y = b.split("[^0-9]+");
        for (int i = 0; i < Math.max(x.length, y.length); i++) {
            int p = i < x.length && !x[i].isEmpty() ? Integer.parseInt(x[i]) : 0;
            int q = i < y.length && !y[i].isEmpty() ? Integer.parseInt(y[i]) : 0;
            if (p != q) return p < q ? -1 : 1;
        }
        return 0;
    }

    private static HttpURLConnection open(String url) throws IOException {
        for (int hops = 0; hops < 8; hops++) {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(15000);
            c.setReadTimeout(60000);
            c.setRequestProperty("User-Agent", "WebKaraoke");
            c.setRequestProperty("Accept", "application/vnd.github+json, */*");
            int code = c.getResponseCode();
            String loc = c.getHeaderField("Location");
            if (code >= 300 && code < 400 && loc != null) {
                url = new URL(new URL(url), loc).toString();
                c.disconnect();
                continue;
            }
            if (code >= 400) {
                c.disconnect();
                throw new IOException("server said " + code);
            }
            return c;
        }
        throw new IOException("too many redirects");
    }

    private static byte[] get(String url) throws IOException {
        HttpURLConnection c = open(url);
        try (InputStream in = c.getInputStream()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        } finally {
            c.disconnect();
        }
    }

    private static void fetch(String url, File dest) throws IOException {
        HttpURLConnection c = open(url);
        try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(dest)) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                done += n;
            }
        } finally {
            c.disconnect();
        }
    }
}
