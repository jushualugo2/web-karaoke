package com.webkaraoke.app;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Downloads the files listed in a hosted list file (webkaraoke.txt) into the WebKaraoke folder.
 *
 * List format, one file per line (made by "npm run filelist" on the PC):
 *   size TAB path [TAB url]
 * The url is optional: without it, the path is resolved next to the list file.
 * Lines starting with # are comments.
 *
 * Files already present with the right size are skipped; a stopped download resumes
 * where it left off (.part file + HTTP Range). Plain Java, no Android classes.
 */
public final class Downloader {
    /** Only these folders can be written to. */
    private static final Set<String> FOLDERS = new HashSet<>(Arrays.asList(
            "base", "songs", "sound", "videos", "mp3s", "bgv", "bgphoto", "assets"));

    static final class Item {
        final String path;
        final long size;
        final String url;

        Item(String path, long size, String url) {
            this.path = path;
            this.size = size;
            this.url = url;
        }
    }

    private static Thread thread;
    private static volatile boolean cancel;
    private static volatile String state = "idle"; // idle | running | done | error | cancelled
    private static volatile String message = "";
    private static volatile String current = "";
    private static volatile int filesDone, filesTotal, filesSkipped;
    private static volatile long bytesDone, bytesTotal;

    private Downloader() {
    }

    public static synchronized boolean isRunning() {
        return thread != null && thread.isAlive();
    }

    /** Starts downloading in the background. onDone runs after it ends (e.g. to rescan). */
    public static synchronized void start(final String listUrl, final File root, final Runnable onDone) {
        if (isRunning()) return;
        cancel = false;
        state = "running";
        message = "Reading the file list…";
        current = "";
        filesDone = filesTotal = filesSkipped = 0;
        bytesDone = bytesTotal = 0;
        thread = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    runAll(listUrl.trim(), root);
                } catch (Throwable e) {
                    state = cancel ? "cancelled" : "error";
                    message = cancel ? "Stopped" : String.valueOf(e.getMessage() != null ? e.getMessage() : e);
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
        }, "karaoke-download");
        thread.setDaemon(true);
        thread.start();
    }

    public static void cancel() {
        cancel = true;
    }

    /** Progress as JSON for the phone page. */
    public static String statusJson() {
        return "{\"state\":\"" + state + "\",\"message\":" + quote(message) + ",\"current\":" + quote(current)
                + ",\"filesDone\":" + filesDone + ",\"filesTotal\":" + filesTotal + ",\"filesSkipped\":" + filesSkipped
                + ",\"bytesDone\":" + bytesDone + ",\"bytesTotal\":" + bytesTotal + "}";
    }

    private static void runAll(String listUrl, File root) throws IOException {
        if (!listUrl.matches("(?i)https?://.+")) throw new IOException("The link must start with http:// or https://");
        String text = new String(readAll(open(fixLink(listUrl), 0)), StandardCharsets.UTF_8);
        List<Item> items = parse(text);
        if (items.isEmpty()) throw new IOException("No files in the list. Is the link to webkaraoke.txt?");
        if (!root.isDirectory() && !root.mkdirs()) throw new IOException("Cannot create " + root);
        String rootPath = root.getCanonicalPath();

        // Work out what is missing first, so the progress total is right.
        List<Item> todo = new ArrayList<>();
        List<File> dest = new ArrayList<>();
        for (Item it : items) {
            File f = new File(root, it.path);
            if (!f.getCanonicalPath().startsWith(rootPath + File.separator)) continue;
            if (f.isFile() && (it.size < 0 || f.length() == it.size)) {
                filesSkipped++;
                continue;
            }
            todo.add(it);
            dest.add(f);
            bytesTotal += Math.max(0, it.size);
        }
        filesTotal = todo.size();
        if (todo.isEmpty()) {
            state = "done";
            message = "Everything is already on this phone";
            return;
        }
        for (int i = 0; i < todo.size(); i++) {
            if (cancel) throw new IOException("Stopped");
            Item it = todo.get(i);
            current = it.path;
            message = "Downloading " + it.path;
            String url = it.url != null ? it.url : resolve(listUrl, it.path);
            fetch(fixLink(url), dest.get(i), it.size);
            filesDone++;
        }
        state = "done";
        message = "Downloaded " + filesDone + " file" + (filesDone == 1 ? "" : "s");
    }

    /** Parses the list; skips bad or unsafe lines. */
    static List<Item> parse(String text) {
        List<Item> out = new ArrayList<>();
        for (String line : text.split("\r?\n")) {
            if (line.isEmpty() || line.startsWith("#")) continue;
            String[] p = line.split("\t");
            if (p.length < 2) continue;
            long size;
            try {
                size = Long.parseLong(p[0].trim());
            } catch (NumberFormatException e) {
                continue;
            }
            String path = p[1].trim().replace('\\', '/');
            if (!safePath(path)) continue;
            String url = p.length > 2 && p[2].trim().matches("(?i)https?://.+") ? p[2].trim() : null;
            out.add(new Item(path, size, url));
        }
        return out;
    }

    static boolean safePath(String path) {
        if (path.isEmpty() || path.startsWith("/") || path.contains(":")) return false;
        String[] parts = path.split("/");
        if (parts.length < 2 || !FOLDERS.contains(parts[0].toLowerCase(Locale.ROOT))) return false;
        for (String s : parts) if (s.isEmpty() || s.equals(".") || s.equals("..")) return false;
        return true;
    }

    /** Resolves a path next to the list file, encoding each part. */
    static String resolve(String listUrl, String path) throws IOException {
        StringBuilder enc = new StringBuilder();
        for (String s : path.split("/")) {
            if (enc.length() > 0) enc.append('/');
            enc.append(java.net.URLEncoder.encode(s, "UTF-8").replace("+", "%20"));
        }
        return new URL(new URL(listUrl), enc.toString()).toString();
    }

    private static final Pattern DRIVE = Pattern.compile("drive\\.google\\.com/(?:file/d/|open\\?id=|uc\\?(?:.*&)?id=)([\\w-]+)");

    /** Google Drive and Dropbox share links → direct download links. */
    static String fixLink(String url) {
        Matcher m = DRIVE.matcher(url);
        if (m.find()) return "https://drive.usercontent.google.com/download?id=" + m.group(1) + "&export=download&confirm=t";
        if (url.contains("dropbox.com/")) {
            String u = url.replaceAll("([?&])dl=0", "$1dl=1");
            if (!u.matches(".*[?&]dl=1.*")) u += (u.contains("?") ? "&" : "?") + "dl=1";
            return u;
        }
        return url;
    }

    /** Downloads into file.part (resuming), then renames to file. */
    private static void fetch(String url, File file, long size) throws IOException {
        File dir = file.getParentFile();
        if (dir != null && !dir.isDirectory() && !dir.mkdirs()) throw new IOException("Cannot create " + dir);
        File part = new File(file.getPath() + ".part");
        long have = part.isFile() ? part.length() : 0;
        if (size >= 0 && have > size) {
            part.delete();
            have = 0;
        }
        HttpURLConnection c = open(url, have);
        boolean resumed = have > 0 && c.getResponseCode() == 206;
        if (!resumed) have = 0;
        bytesDone += have;
        byte[] buf = new byte[256 * 1024];
        try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(part, resumed)) {
            int n;
            while ((n = in.read(buf)) > 0) {
                if (cancel) throw new IOException("Stopped");
                out.write(buf, 0, n);
                have += n;
                bytesDone += n;
            }
        } finally {
            c.disconnect();
        }
        if (size >= 0 && have != size) {
            throw new IOException(file.getName() + ": got " + have + " of " + size + " bytes. Try again to resume.");
        }
        if (file.exists() && !file.delete()) throw new IOException("Cannot replace " + file);
        if (!part.renameTo(file)) throw new IOException("Cannot save " + file);
    }

    /** Opens a URL, following redirects (also http→https), with an optional resume offset. */
    private static HttpURLConnection open(String url, long from) throws IOException {
        for (int hops = 0; hops < 8; hops++) {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(20000);
            c.setReadTimeout(60000);
            c.setRequestProperty("User-Agent", "WebKaraoke");
            c.setRequestProperty("Accept-Encoding", "identity");
            if (from > 0) c.setRequestProperty("Range", "bytes=" + from + "-");
            int code = c.getResponseCode();
            if (code >= 300 && code < 400 && c.getHeaderField("Location") != null) {
                url = new URL(new URL(url), c.getHeaderField("Location")).toString();
                c.disconnect();
                continue;
            }
            if (code == 416 && from > 0) { // .part is already complete or stale: start over
                c.disconnect();
                return open(url, 0);
            }
            if (code >= 400) {
                c.disconnect();
                throw new IOException("Server said " + code + " for " + shorten(url));
            }
            String type = c.getContentType();
            if (type != null && type.toLowerCase(Locale.ROOT).startsWith("text/html")) {
                c.disconnect();
                throw new IOException("Got a web page instead of a file. Is the link shared publicly? " + shorten(url));
            }
            return c;
        }
        throw new IOException("Too many redirects: " + shorten(url));
    }

    private static byte[] readAll(HttpURLConnection c) throws IOException {
        try (InputStream in = c.getInputStream()) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                if (out.size() > 32 * 1024 * 1024) throw new IOException("File list too big");
            }
            return out.toByteArray();
        } finally {
            c.disconnect();
        }
    }

    private static String shorten(String url) {
        return url.length() > 80 ? url.substring(0, 77) + "…" : url;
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
