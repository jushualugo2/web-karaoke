package com.webkaraoke.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Environment;
import android.os.IBinder;
import android.os.PowerManager;

import java.io.File;
import java.util.ArrayList;
import java.util.List;

/** Foreground service that keeps the karaoke server running while the phone screen is off. */
public class KaraokeService extends Service {
    public static final String ACTION_STOP = "com.webkaraoke.app.STOP";
    public static final int PORT = 8080;
    private static final String CHANNEL = "server";
    private static final int NOTIFICATION_ID = 1;

    static volatile KaraokeServer server;
    static volatile String error;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    public static boolean isRunning() {
        KaraokeServer s = server;
        return s != null && s.getPort() > 0;
    }

    public static void start(Context ctx) {
        Intent i = new Intent(ctx, KaraokeService.class);
        if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
        else ctx.startService(i);
    }

    public static void stop(Context ctx) {
        ctx.stopService(new Intent(ctx, KaraokeService.class));
    }

    /** The folder chosen in the app, or a WebKaraoke folder in internal storage / SD card / USB. */
    public static File findSongDir(Context ctx) {
        SharedPreferences p = ctx.getSharedPreferences("settings", MODE_PRIVATE);
        String chosen = p.getString("folder", "");
        if (!chosen.isEmpty()) return new File(chosen);
        for (File f : candidateDirs()) if (f.isDirectory()) return f;
        return new File(Environment.getExternalStorageDirectory(), "WebKaraoke");
    }

    static List<File> candidateDirs() {
        List<File> out = new ArrayList<>();
        File internal = Environment.getExternalStorageDirectory();
        out.add(new File(internal, "WebKaraoke"));
        out.add(new File(internal, "Karaoke"));
        File[] volumes = new File("/storage").listFiles();
        if (volumes != null) {
            for (File v : volumes) {
                String n = v.getName();
                if (n.equals("emulated") || n.equals("self")) continue;
                out.add(new File(v, "WebKaraoke"));
                out.add(new File(v, "Karaoke"));
            }
        }
        return out;
    }

    /** Optional folder of additional songs chosen in the app (empty = none). */
    public static File findExtraDir(Context ctx) {
        String p = ctx.getSharedPreferences("settings", MODE_PRIVATE).getString("extraFolder", "");
        return p.isEmpty() ? null : new File(p);
    }

    public static void rescan(Context ctx) {
        KaraokeServer s = server;
        if (s != null) {
            s.setExtraDir(findExtraDir(ctx));
            s.setSongDir(findSongDir(ctx));
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Karaoke server", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Shown while the karaoke server is running");
            nm.createNotificationChannel(ch);
        }
        startInForeground(buildNotification("Starting…"));

        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "WebKaraoke:server");
        wakeLock.acquire();
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
        if (wm != null) {
            wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "WebKaraoke:wifi");
            wifiLock.acquire();
        }

        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    KaraokeServer s = new KaraokeServer(getAssets(), findSongDir(KaraokeService.this),
                            new YouTube(kept("youtubeKey")), kept("screenSettings"), kept("topScores"));
                    s.setExtraDir(findExtraDir(KaraokeService.this));
                    s.start(PORT);
                    server = s;
                    error = null;
                    updateNotification();
                } catch (Exception e) {
                    error = e.getMessage();
                    nm.notify(NOTIFICATION_ID, buildNotification("Could not start: " + e.getMessage()));
                }
            }
        }, "karaoke-start").start();
    }

    /** One text in the app's private settings: the owner's Google key, the karaoke screen's settings or the top singers. */
    private YouTube.Store kept(final String name) {
        final SharedPreferences p = getSharedPreferences("settings", MODE_PRIVATE);
        return new YouTube.Store() {
            @Override
            public String get() {
                return p.getString(name, "");
            }

            @Override
            public void set(String text) {
                p.edit().putString(name, text).commit(); // written at once: this never runs on the main thread
            }
        };
    }

    private void startInForeground(Notification n) {
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTIFICATION_ID, n);
        }
    }

    void updateNotification() {
        KaraokeServer s = server;
        if (s == null) return;
        List<String> ips = KaraokeServer.lanAddresses();
        String text = ips.isEmpty()
                ? "Running. Connect to Wi-Fi or turn on the hotspot."
                : "Open http://" + ips.get(0) + ":" + s.getPort() + " on the TV";
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(NOTIFICATION_ID, buildNotification(text));
    }

    private Notification buildNotification(String text) {
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent openPi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Intent stop = new Intent(this, KaraokeService.class).setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(this, 1, stop, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        b.setSmallIcon(R.drawable.ic_stat)
                .setContentTitle("Web Karaoke is running")
                .setContentText(text)
                .setContentIntent(openPi)
                .setOngoing(true)
                .setShowWhen(false)
                .addAction(new Notification.Action.Builder(null, "Stop", stopPi).build());
        return b.build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        updateNotification();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        KaraokeServer s = server;
        server = null;
        if (s != null) s.stop();
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
