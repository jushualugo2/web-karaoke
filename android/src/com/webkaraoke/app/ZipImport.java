package com.webkaraoke.app;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Import zip: unpacks a picked WebKaraoke.zip into the WebKaraoke folder, in the background,
 * with progress. The zip may hold the WebKaraoke folder itself or just its sub-folders.
 * Only the known sub-folders are written; files already present with the same size are kept.
 * Plain Java (no Android classes), so it can be tested on a PC.
 */
public final class ZipImport {
    /** Only these folders can be written to. */
    private static final Set<String> FOLDERS = new HashSet<>(Arrays.asList(
            "base", "songs", "sound", "videos", "mp3s", "bgv", "bgphoto", "assets"));

    /** Opens the zip to import (called on the worker thread). */
    public interface Source {
        InputStream open() throws IOException;
    }

    private static Thread thread;
    private static volatile boolean cancel;
    private static volatile String state = "idle"; // idle | running | done | error | cancelled
    private static volatile String message = "";
    private static volatile String current = "";
    private static volatile long bytesDone, bytesTotal;

    private ZipImport() {
    }

    public static synchronized boolean isRunning() {
        return thread != null && thread.isAlive();
    }

    public static void cancel() {
        cancel = true;
    }

    public static synchronized void start(final Source source, final String name, final long size, final File root, final Runnable onDone) {
        if (isRunning()) return;
        cancel = false;
        state = "running";
        message = "Unpacking " + name + "…";
        current = "";
        bytesDone = 0;
        bytesTotal = Math.max(0, size);
        thread = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    if (!root.isDirectory() && !root.mkdirs()) throw new IOException("Cannot create " + root);
                    try (InputStream in = source.open()) {
                        if (in == null) throw new IOException("Cannot open " + name);
                        int n = unzip(in, root);
                        if (n == 0) throw new IOException(name + " has no WebKaraoke folders inside (like base/, songs/, bgv/).");
                        state = "done";
                        message = "Imported " + n + " file" + (n == 1 ? "" : "s") + " from " + name;
                    }
                } catch (Throwable e) {
                    state = cancel ? "cancelled" : "error";
                    message = cancel ? "Stopped. Import again to finish." : String.valueOf(e.getMessage() != null ? e.getMessage() : e);
                } finally {
                    current = "";
                    if (onDone != null) {
                        try {
                            onDone.run();
                        } catch (Throwable ignored) {
                        }
                    }
                }
            }
        }, "karaoke-import");
        thread.setDaemon(true);
        thread.start();
    }

    /** Progress as JSON for the phone page. */
    public static String statusJson() {
        return "{\"state\":\"" + state + "\",\"message\":" + quote(message) + ",\"current\":" + quote(current)
                + ",\"bytesDone\":" + bytesDone + ",\"bytesTotal\":" + bytesTotal + "}";
    }

    /** Unpacks; returns how many WebKaraoke files the zip holds. */
    static int unzip(InputStream raw, File root) throws IOException {
        String rootPath = root.getCanonicalPath();
        byte[] buf = new byte[256 * 1024];
        int count = 0;
        InputStream counted = new FilterInputStream(new BufferedInputStream(raw, 1 << 16)) {
            @Override
            public int read() throws IOException {
                int b = super.read();
                if (b >= 0) bytesDone++;
                return b;
            }

            @Override
            public int read(byte[] b, int off, int len) throws IOException {
                int n = super.read(b, off, len);
                if (n > 0) bytesDone += n;
                return n;
            }
        };
        try (ZipInputStream in = new ZipInputStream(counted)) {
            ZipEntry e;
            while ((e = in.getNextEntry()) != null) {
                if (cancel) throw new IOException("Stopped");
                String path = stripTop(e.getName().replace('\\', '/'));
                if (e.isDirectory() || !safePath(path)) continue;
                File f = new File(root, path);
                if (!f.getCanonicalPath().startsWith(rootPath + File.separator)) continue;
                count++;
                current = path;
                if (e.getSize() >= 0 && f.isFile() && f.length() == e.getSize()) continue; // already here
                File dir = f.getParentFile();
                if (dir != null && !dir.isDirectory() && !dir.mkdirs()) throw new IOException("Cannot create " + dir);
                File part = new File(f.getPath() + ".part");
                try (OutputStream out = new FileOutputStream(part)) {
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        if (cancel) throw new IOException("Stopped");
                        out.write(buf, 0, n);
                    }
                }
                if (f.exists()) f.delete();
                if (!part.renameTo(f)) throw new IOException("Cannot save " + f);
            }
        }
        return count;
    }

    /** "WebKaraoke/bgv/x.mp4" → "bgv/x.mp4": the zip may hold the folder itself. */
    static String stripTop(String path) {
        int i = path.indexOf('/');
        if (i > 0 && path.substring(0, i).equalsIgnoreCase("WebKaraoke")) return path.substring(i + 1);
        return path;
    }

    static boolean safePath(String path) {
        if (path.isEmpty() || path.startsWith("/") || path.contains(":") || path.contains("\\")) return false;
        String[] parts = path.split("/");
        if (parts.length < 2 || !FOLDERS.contains(parts[0].toLowerCase(Locale.ROOT))) return false;
        for (String s : parts) if (s.isEmpty() || s.equals(".") || s.equals("..")) return false;
        return true;
    }

    private static String quote(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (char ch : (s == null ? "" : s).toCharArray()) {
            if (ch == '"' || ch == '\\') b.append('\\').append(ch);
            else if (ch < 0x20) b.append(String.format("\\u%04x", (int) ch));
            else b.append(ch);
        }
        return b.append('"').toString();
    }
}
