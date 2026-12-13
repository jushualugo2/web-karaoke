package com.webkaraoke.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.DocumentsContract;
import android.provider.Settings;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;

/** Hosts the karaoke web app in a WebView pointed at the built-in server. */
public class MainActivity extends Activity {
    private WebView web;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean loaded;
    private static final int PICK_FOLDER = 41;
    private static final int PICK_EXTRA = 42;
    private static final int PICK_ZIP = 43;

    /** Folder picker result (a document tree) to a real path the server can read with file access. */
    static String treeToPath(Uri tree) {
        String id = DocumentsContract.getTreeDocumentId(tree); // "primary:Music/WebKaraoke" or "1A2B-3C4D:Songs"
        int c = id.indexOf(':');
        String vol = c >= 0 ? id.substring(0, c) : id;
        String rel = c >= 0 ? id.substring(c + 1) : "";
        File root = "primary".equalsIgnoreCase(vol) ? Environment.getExternalStorageDirectory() : new File("/storage", vol);
        return rel.isEmpty() ? root.getAbsolutePath() : new File(root, rel).getAbsolutePath();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == PICK_ZIP) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null) startImport(data.getData());
            return;
        }
        if ((requestCode != PICK_FOLDER && requestCode != PICK_EXTRA) || resultCode != RESULT_OK || data == null || data.getData() == null) return;
        String path;
        try {
            path = treeToPath(data.getData());
        } catch (Exception e) {
            return;
        }
        getSharedPreferences("settings", MODE_PRIVATE).edit()
                .putString(requestCode == PICK_FOLDER ? "folder" : "extraFolder", path).apply();
        KaraokeService.rescan(this);
        if (loaded) web.evaluateJavascript("window.onAndroidResume && onAndroidResume()", null);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().getDecorView().setBackgroundColor(Color.parseColor("#070a14"));
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 2);
        }
        KaraokeService.start(this);

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#070a14"));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        web.addJavascriptInterface(new Bridge(), "Android");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if ("localhost".equals(u.getHost()) || "127.0.0.1".equals(u.getHost())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (Exception ignored) {
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                // Camera background on this device: allow if the app has camera permission.
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(request.getResources());
                } else {
                    requestPermissions(new String[]{Manifest.permission.CAMERA}, 3);
                    request.deny();
                }
            }
        });
        setContentView(web);
        waitForServer();
        handleInstallStatus(getIntent());
    }

    private String phoneUrl() {
        return "http://localhost:" + KaraokeService.server.getPort() + "/phone.html";
    }

    /** Loads the control page as soon as the server is listening. */
    private void waitForServer() {
        if (loaded) return;
        if (KaraokeService.isRunning()) {
            loaded = true;
            web.loadUrl(phoneUrl());
        } else if (KaraokeService.error != null) {
            web.loadData("<body style='background:#070a14;color:#fff;font:18px sans-serif;padding:24px'>"
                    + "Could not start the server: " + KaraokeService.error + "</body>", "text/html", "utf-8");
        } else {
            handler.postDelayed(new Runnable() {
                @Override
                public void run() {
                    waitForServer();
                }
            }, 150);
        }
    }

    private long stoppedAt;

    @Override
    protected void onStop() {
        super.onStop();
        stoppedAt = System.currentTimeMillis();
    }

    @Override
    protected void onResume() {
        super.onResume();
        // Away for more than 30 s locks the app (short trips to a file picker or settings don't).
        if (stoppedAt > 0 && System.currentTimeMillis() - stoppedAt > 30000) PinLock.locked = true;
        stoppedAt = 0;
        if (loaded && PinLock.isLocked(this)) {
            String url = web.getUrl();
            if (url == null || !url.contains("/phone.html")) web.loadUrl(phoneUrl());
            else web.evaluateJavascript("window.onLock && onLock()", null);
        }
        autoSetup();
        if (loaded) web.evaluateJavascript("window.onAndroidResume && onAndroidResume()", null);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleInstallStatus(intent);
        if (!loaded) waitForServer();
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        // Locked: Back must not step back into the pages behind the lock screen.
        if (keyCode == KeyEvent.KEYCODE_BACK && PinLock.isLocked(this)) {
            moveTaskToBack(true);
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_BACK && web.canGoBack()) {
            setFullscreen(false);
            web.goBack();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    public void onBackPressed() {
        // Leave the server running; just send the app to the background.
        moveTaskToBack(true);
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }

    @SuppressWarnings("deprecation")
    private void setFullscreen(boolean on) {
        View d = getWindow().getDecorView();
        d.setSystemUiVisibility(on
                ? View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                : View.SYSTEM_UI_FLAG_VISIBLE);
    }

    /** Android's installer reports back here: show its confirm screen, or pass on the result. */
    private void handleInstallStatus(Intent intent) {
        if (intent == null || !Updater.ACTION_STATUS.equals(intent.getAction())) return;
        int status = intent.getIntExtra(android.content.pm.PackageInstaller.EXTRA_STATUS, -999);
        if (status == android.content.pm.PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) {
                try {
                    startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } catch (Exception e) {
                    Updater.installResult(-1, "could not open the installer");
                }
            }
        } else {
            Updater.installResult(status, intent.getStringExtra(android.content.pm.PackageInstaller.EXTRA_STATUS_MESSAGE));
        }
        setIntent(new Intent(this, MainActivity.class));
    }

    private String appVersion() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "0";
        }
    }

    /** Unpacks the picked zip into the WebKaraoke folder (Downloader shows the progress). */
    private void startImport(final Uri uri) {
        String name = "zip";
        long size = -1;
        try (android.database.Cursor c = getContentResolver().query(uri, null, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int n = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
                int s = c.getColumnIndex(android.provider.OpenableColumns.SIZE);
                if (n >= 0 && !c.isNull(n)) name = c.getString(n);
                if (s >= 0 && !c.isNull(s)) size = c.getLong(s);
            }
        } catch (Exception ignored) {
        }
        KaraokeServer srv = KaraokeService.server;
        File root = srv != null && srv.getSongDir() != null ? srv.getSongDir() : KaraokeService.findSongDir(this);
        final android.content.Context app = getApplicationContext();
        Downloader.importZip(new Downloader.Source() {
            @Override
            public java.io.InputStream open() throws java.io.IOException {
                return app.getContentResolver().openInputStream(uri);
            }
        }, name, size, root, new Runnable() {
            @Override
            public void run() {
                KaraokeService.rescan(app);
            }
        });
        if (loaded) web.evaluateJavascript("window.onImportStarted && onImportStarted()", null);
    }

    /** Creates the WebKaraoke folder with its sub-folders. Returns the path or "error". */
    String createFolders() {
        File root = KaraokeService.findSongDir(this);
        String[] subs = {"base", "songs", "sound", "videos", "mp3s", "bgv", "bgphoto", "assets"};
        boolean ok = root.isDirectory() || root.mkdirs();
        for (String s : subs) {
            File f = new File(root, s);
            ok &= f.isDirectory() || f.mkdirs();
        }
        KaraokeService.rescan(this);
        return ok ? root.getAbsolutePath() : "error";
    }

    /** First launch: ask for file access. The WebKaraoke folder itself comes from WebKaraoke.zip (Import zip). */
    private void autoSetup() {
        SharedPreferences p = getSharedPreferences("settings", MODE_PRIVATE);
        if (!hasStorageAccess() && !p.getBoolean("askedStorage", false)) {
            p.edit().putBoolean("askedStorage", true).apply();
            new Bridge().requestStorage();
        }
    }

    private boolean hasStorageAccess() {
        if (Build.VERSION.SDK_INT >= 30) return Environment.isExternalStorageManager();
        return checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        autoSetup();
        KaraokeService.rescan(this);
        if (loaded) web.evaluateJavascript("window.onAndroidResume && onAndroidResume()", null);
    }

    /** Methods the control page (phone.html) can call as window.Android.*. */
    private class Bridge {
        @JavascriptInterface
        public String info() {
            JSONObject o = new JSONObject();
            try {
                KaraokeServer s = KaraokeService.server;
                File dir = s != null ? s.getSongDir() : KaraokeService.findSongDir(MainActivity.this);
                o.put("running", KaraokeService.isRunning());
                o.put("port", s != null ? s.getPort() : 0);
                o.put("addresses", new JSONArray(KaraokeServer.lanAddresses()));
                o.put("remotes", s != null ? s.remoteCount() : 0);
                o.put("folder", dir != null ? dir.getAbsolutePath() : "");
                o.put("folderFound", dir != null && dir.isDirectory());
                File extra = KaraokeService.findExtraDir(MainActivity.this);
                o.put("extraFolder", extra != null ? extra.getAbsolutePath() : "");
                o.put("extraFound", extra != null && extra.isDirectory());
                o.put("storage", hasStorageAccess());
                o.put("sdk", Build.VERSION.SDK_INT);
                o.put("tv", getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK));
                o.put("version", getPackageManager().getPackageInfo(getPackageName(), 0).versionName);
            } catch (Exception ignored) {
            }
            return o.toString();
        }

        @JavascriptInterface
        public void requestStorage() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (Build.VERSION.SDK_INT >= 30) {
                        try {
                            startActivity(new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                                    Uri.parse("package:" + getPackageName())));
                        } catch (Exception e) {
                            startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
                        }
                    } else {
                        requestPermissions(new String[]{
                                Manifest.permission.READ_EXTERNAL_STORAGE,
                                Manifest.permission.WRITE_EXTERNAL_STORAGE}, 1);
                    }
                }
            });
        }

        @JavascriptInterface
        public void setFolder(String path) {
            SharedPreferences.Editor e = getSharedPreferences("settings", MODE_PRIVATE).edit();
            e.putString("folder", path == null ? "" : path.trim());
            e.apply();
            KaraokeService.rescan(MainActivity.this);
        }

        /** Opens Android's folder picker; kind is "main" or "extra". */
        @JavascriptInterface
        public void pickFolder(final String kind) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                    try {
                        startActivityForResult(i, "extra".equals(kind) ? PICK_EXTRA : PICK_FOLDER);
                    } catch (Exception e) {
                        web.evaluateJavascript("alert('This device has no folder picker. Type the folder path instead.')", null);
                    }
                }
            });
        }

        @JavascriptInterface
        public void setExtraFolder(String path) {
            SharedPreferences.Editor e = getSharedPreferences("settings", MODE_PRIVATE).edit();
            e.putString("extraFolder", path == null ? "" : path.trim());
            e.apply();
            KaraokeService.rescan(MainActivity.this);
        }

        /** The saved download link, or the one built into the app (res/values/strings.xml). */
        @JavascriptInterface
        public String getDownloadUrl() {
            String saved = getSharedPreferences("settings", MODE_PRIVATE).getString("downloadUrl", "");
            return !saved.isEmpty() ? saved : getString(R.string.download_source);
        }

        /** Downloads the files listed at url into the WebKaraoke folder, in the background. */
        @JavascriptInterface
        public String startDownload(String url) {
            if (!hasStorageAccess()) return "Allow file access first";
            url = url == null ? "" : url.trim();
            getSharedPreferences("settings", MODE_PRIVATE).edit().putString("downloadUrl", url).apply();
            KaraokeServer s = KaraokeService.server;
            File root = s != null && s.getSongDir() != null ? s.getSongDir() : KaraokeService.findSongDir(MainActivity.this);
            final android.content.Context app = getApplicationContext();
            Downloader.start(url, root, new Runnable() {
                @Override
                public void run() {
                    KaraokeService.rescan(app);
                }
            });
            return "ok";
        }

        /** Lets the user pick a zip (e.g. WebKaraoke.zip) to unpack into the WebKaraoke folder. */
        @JavascriptInterface
        public String importZip() {
            if (!hasStorageAccess()) return "Allow file access first";
            if (Downloader.isRunning()) return "Wait for the current download to finish";
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    i.setType("*/*");
                    i.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/zip", "application/x-zip-compressed", "application/octet-stream"});
                    try {
                        startActivityForResult(i, PICK_ZIP);
                    } catch (Exception e) {
                        web.evaluateJavascript("alert('This device has no file picker.')", null);
                    }
                }
            });
            return "ok";
        }

        // ---- PIN lock
        @JavascriptInterface
        public boolean hasPin() {
            return PinLock.hasPin(MainActivity.this);
        }

        @JavascriptInterface
        public boolean isLocked() {
            return PinLock.isLocked(MainActivity.this);
        }

        @JavascriptInterface
        public String unlock(String pin) {
            return PinLock.unlock(MainActivity.this, pin);
        }

        @JavascriptInterface
        public String setPin(String current, String next) {
            return PinLock.setPin(MainActivity.this, current, next);
        }

        @JavascriptInterface
        public String removePin(String current) {
            return PinLock.removePin(MainActivity.this, current);
        }

        @JavascriptInterface
        public void checkUpdate() {
            Updater.check(appVersion());
        }

        @JavascriptInterface
        public String updateStatus() {
            return Updater.statusJson();
        }

        /** Downloads and installs the update; first asks to allow installing apps if needed. */
        @JavascriptInterface
        public String startUpdate() {
            if (!getPackageManager().canRequestPackageInstalls()) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:" + getPackageName())));
                        } catch (Exception ignored) {
                        }
                    }
                });
                return "allow";
            }
            Updater.download(MainActivity.this);
            return "ok";
        }

        @JavascriptInterface
        public String downloadStatus() {
            return Downloader.statusJson();
        }

        @JavascriptInterface
        public void cancelDownload() {
            Downloader.cancel();
        }

        @JavascriptInterface
        public void rescan() {
            KaraokeService.rescan(MainActivity.this);
        }

        /** Creates the WebKaraoke folder with its sub-folders. Returns the path or an error. */
        @JavascriptInterface
        public String createFolders() {
            return MainActivity.this.createFolders();
        }


        @JavascriptInterface
        public void lockNow() {
            PinLock.locked = true;
        }

        @JavascriptInterface
        public void setFullscreen(final boolean on) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    MainActivity.this.setFullscreen(on);
                }
            });
        }

        @JavascriptInterface
        public void stopAndExit() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    KaraokeService.stop(MainActivity.this);
                    finishAndRemoveTask();
                }
            });
        }
    }
}
