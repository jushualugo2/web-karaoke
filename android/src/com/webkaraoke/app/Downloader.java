package com.webkaraoke.app;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.UnsupportedEncodingException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Fills the WebKaraoke folder from download links, e.g. Google Drive files shared with
 * "Anyone with the link".
 *
 * The input is one or more links (any separator), or one link to a .txt file holding links.
 * Where each file goes is worked out from its name, as the host reports it:
 *   songs.pack, songs.idx       → base/
 *   .sf2 .sf3 .dls              → sound/
 *   .mid .midi .kar             → songs/
 *   .zip                        → unpacked into WebKaraoke (entries like bgv/clip.mp4)
 *
 * A .txt may also use the older list format: size TAB path [TAB link].
 *
 * Files already present with the same size are skipped, zips already unpacked are
 * skipped, and a stopped download resumes (.part file + HTTP Range). Plain Java.
 */
public final class Downloader {
    /** Only these folders can be written to. */
    private static final Set<String> FOLDERS = new HashSet<>(Arrays.asList(
            "base", "songs", "sound", "videos", "mp3s", "bgv", "bgphoto", "assets"));
    private static final String WORK = ".download"; // zips in progress + record of unpacked zips

    static final class Item {
        String url;
        String name;   // file name as the host reports it
        String path;   // where it goes, relative to the WebKaraoke folder ("" for a zip)
        long size = -1;
        boolean zip;

        Item(String url) {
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

    /** Starts in the background. onDone runs after it ends (e.g. to rescan). */
    public static synchronized void start(final String input, final File root, final Runnable onDone) {
        if (isRunning()) return;
        cancel = false;
        state = "running";
        message = "Checking the links…";
        current = "";
        filesDone = filesTotal = filesSkipped = 0;
        bytesDone = bytesTotal = 0;
        thread = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    runAll(input == null ? "" : input, root);
                } catch (Throwable e) {
                    state = cancel ? "cancelled" : "error";
                    message = cancel ? "Stopped. Tap Download to resume." : String.valueOf(e.getMessage() != null ? e.getMessage() : e);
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

    /** Opens the zip to import (called on the worker thread). */
    public interface Source {
        InputStream open() throws IOException;
    }

    /** Unpacks a zip the user picked (e.g. WebKaraoke.zip) into the WebKaraoke folder, in the background. */
    public static synchronized void importZip(final Source source, final String name, final long size, final File root, final Runnable onDone) {
        if (isRunning()) return;
        cancel = false;
        state = "running";
        message = "Unpacking " + name + "…";
        current = name;
        filesDone = filesSkipped = 0;
        filesTotal = 1;
        bytesDone = 0;
        bytesTotal = Math.max(0, size);
        thread = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    if (!root.isDirectory() && !root.mkdirs()) throw new IOException("Cannot create " + root);
                    try (InputStream in = source.open()) {
                        if (in == null) throw new IOException("Cannot open " + name);
                        int n = unzip(in, root, root.getCanonicalPath(), true);
                        if (n == 0) throw new IOException(name + " has no WebKaraoke folders inside (like base/, songs/, bgv/).");
                        filesDone = 1;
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

    public static void cancel() {
        cancel = true;
    }

    /** Progress as JSON for the phone page. */
    public static String statusJson() {
        return "{\"state\":\"" + state + "\",\"message\":" + quote(message) + ",\"current\":" + quote(current)
                + ",\"filesDone\":" + filesDone + ",\"filesTotal\":" + filesTotal + ",\"filesSkipped\":" + filesSkipped
                + ",\"bytesDone\":" + bytesDone + ",\"bytesTotal\":" + bytesTotal + "}";
    }

    // ------------------------------------------------------------------ main flow

    private static void runAll(String input, File root) throws IOException {
        List<String> links = links(input);
        if (links.isEmpty()) throw new IOException("Paste a link that starts with https://");
        if (!root.isDirectory() && !root.mkdirs()) throw new IOException("Cannot create " + root);
        String rootPath = root.getCanonicalPath();
        File work = new File(root, WORK);
        Set<String> unpacked = readUnpacked(work);

        // 1. Find out each file's name and size (a .txt of links is opened and expanded).
        List<Item> items = new ArrayList<>();
        for (int i = 0; i < links.size(); i++) {
            check();
            String url = links.get(i);
            message = "Checking link " + (i + 1) + " of " + links.size() + "…";
            HttpURLConnection c = open(fixLink(url), 0);
            String name = fileName(c, url);
            long len = c.getContentLengthLong();
            String type = String.valueOf(c.getContentType()).toLowerCase(Locale.ROOT);
            boolean list = name.toLowerCase(Locale.ROOT).endsWith(".txt") || (name.isEmpty() && type.startsWith("text/plain"));
            if (list) {
                String text = new String(readAll(c), StandardCharsets.UTF_8);
                if (text.contains("\t")) items.addAll(parseTsv(text, url));
                else for (String l : links(text)) if (!links.contains(l)) links.add(l);
                continue;
            }
            c.disconnect();
            Item it = new Item(url);
            it.name = name;
            it.size = len;
            if (!place(it)) throw new IOException("Don't know where \"" + (name.isEmpty() ? url : name) + "\" goes. Put such files in a .zip with their folders (see the README).");
            items.add(it);
        }

        // 2. Skip what is already here.
        List<Item> todo = new ArrayList<>();
        for (Item it : items) {
            if (it.zip) {
                if (unpacked.contains(it.name + "\t" + it.size)) {
                    filesSkipped++;
                    continue;
                }
            } else {
                File f = new File(root, it.path);
                if (!f.getCanonicalPath().startsWith(rootPath + File.separator)) continue;
                if (f.isFile() && (it.size < 0 || f.length() == it.size)) {
                    filesSkipped++;
                    continue;
                }
            }
            todo.add(it);
            bytesTotal += Math.max(0, it.size);
        }
        filesTotal = todo.size();
        if (todo.isEmpty()) {
            state = "done";
            message = "Everything is already on this phone";
            return;
        }

        // 3. Download (and unpack zips).
        for (Item it : todo) {
            check();
            current = it.name;
            message = "Downloading " + it.name;
            if (it.zip) {
                if (!work.isDirectory() && !work.mkdirs()) throw new IOException("Cannot create " + work);
                File z = new File(work, it.name);
                fetch(fixLink(it.url), z, it.size);
                message = "Unpacking " + it.name + "…";
                unzip(z, root, rootPath);
                z.delete();
                unpacked.add(it.name + "\t" + it.size);
                writeUnpacked(work, unpacked);
            } else {
                fetch(fixLink(it.url), new File(root, it.path), it.size);
            }
            filesDone++;
        }
        state = "done";
        message = "Downloaded " + filesDone + " file" + (filesDone == 1 ? "" : "s");
    }

    private static void check() throws IOException {
        if (cancel) throw new IOException("Stopped");
    }

    // ------------------------------------------------------------------ links & names

    private static final Pattern URL_RE = Pattern.compile("https?://[^\\s\"'<>,]+", Pattern.CASE_INSENSITIVE);

    /** Every http(s) link in the text, in order, without repeats. */
    static List<String> links(String text) {
        Set<String> out = new LinkedHashSet<>();
        Matcher m = URL_RE.matcher(text);
        while (m.find()) out.add(m.group());
        return new ArrayList<>(out);
    }

    /** Decides where a file goes from its name. False if it is not a known kind. */
    static boolean place(Item it) {
        String n = it.name.toLowerCase(Locale.ROOT);
        if (n.isEmpty() || n.contains("/") || n.contains("\\") || n.startsWith(".")) return false;
        if (n.endsWith(".zip")) {
            it.zip = true;
            it.path = "";
            return true;
        }
        String dir = n.equals("songs.pack") || n.equals("songs.idx") ? "base"
                : n.matches(".*\\.(sf2|sf3|dls)$") ? "sound"
                : n.matches(".*\\.(mid|midi|kar|rmi)$") ? "songs" : null;
        if (dir == null) return false;
        it.path = dir + "/" + it.name;
        return true;
    }

    /** Older list format: size TAB path [TAB link]; without a link, the path sits next to the list. */
    static List<Item> parseTsv(String text, String listUrl) throws IOException {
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
            boolean zip = !path.contains("/") && path.toLowerCase(Locale.ROOT).endsWith(".zip");
            if (!zip && !safePath(path)) continue;
            String url = p.length > 2 && p[2].trim().matches("(?i)https?://.+") ? p[2].trim() : resolve(listUrl, path);
            Item it = new Item(url);
            it.size = size;
            it.name = path.substring(path.lastIndexOf('/') + 1);
            it.zip = zip;
            it.path = zip ? "" : path;
            out.add(it);
        }
        return out;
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
    static String fixLink(String url) throws IOException {
        if (url.contains("drive.google.com/drive/folders/") || url.contains("drive.google.com/drive/u/")) {
            throw new IOException("That is a Drive folder link. Share each file and paste the file links (or the link to your links.txt).");
        }
        Matcher m = DRIVE.matcher(url);
        if (m.find()) return "https://drive.usercontent.google.com/download?id=" + m.group(1) + "&export=download&confirm=t";
        if (url.contains("dropbox.com/")) {
            String u = url.replaceAll("([?&])dl=0", "$1dl=1");
            if (!u.matches(".*[?&]dl=1.*")) u += (u.contains("?") ? "&" : "?") + "dl=1";
            return u;
        }
        return url;
    }

    private static final Pattern CD_STAR = Pattern.compile("filename\\*\\s*=\\s*(?:UTF-8|utf-8)''([^;]+)");
    private static final Pattern CD = Pattern.compile("filename\\s*=\\s*\"?([^\";]+)\"?");

    /** The file's name: from Content-Disposition, else the end of the link. */
    static String fileName(HttpURLConnection c, String url) {
        String cd = c.getHeaderField("Content-Disposition");
        String name = null;
        if (cd != null) {
            Matcher m = CD_STAR.matcher(cd);
            if (m.find()) {
                try {
                    name = URLDecoder.decode(m.group(1).trim(), "UTF-8");
                } catch (UnsupportedEncodingException | IllegalArgumentException ignored) {
                }
            }
            if (name == null) {
                m = CD.matcher(cd);
                if (m.find()) name = m.group(1).trim();
            }
        }
        if (name == null) {
            String p = c.getURL().getPath();
            if (p.contains("/download") && c.getURL().getHost().contains("google")) return "";
            name = p.substring(p.lastIndexOf('/') + 1);
            try {
                name = URLDecoder.decode(name, "UTF-8");
            } catch (UnsupportedEncodingException | IllegalArgumentException ignored) {
            }
        }
        name = name.replace('\\', '/');
        return name.substring(name.lastIndexOf('/') + 1).trim();
    }

    // ------------------------------------------------------------------ download & unzip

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
                check();
                out.write(buf, 0, n);
                have += n;
                bytesDone += n;
            }
        } finally {
            c.disconnect();
        }
        if (size >= 0 && have != size) {
            throw new IOException(file.getName() + ": got " + have + " of " + size + " bytes. Tap Download to resume.");
        }
        if (file.exists() && !file.delete()) throw new IOException("Cannot replace " + file);
        if (!part.renameTo(file)) throw new IOException("Cannot save " + file);
    }

    /** Unpacks a zip into the WebKaraoke folder; only entries inside the known sub-folders. */
    private static void unzip(File zip, File root, String rootPath) throws IOException {
        int count;
        try (InputStream raw = new java.io.FileInputStream(zip)) {
            count = unzip(raw, root, rootPath, false);
        }
        if (count == 0) throw new IOException(zip.getName() + " has no files in WebKaraoke folders (like bgv/ or songs/).");
    }

    /**
     * Unpacks from a stream. With progress, bytes read count towards bytesDone. Files already
     * present with the same size are kept (so a stopped import continues quickly).
     */
    static int unzip(InputStream raw, File root, String rootPath, final boolean progress) throws IOException {
        byte[] buf = new byte[256 * 1024];
        int count = 0;
        InputStream counted = new java.io.FilterInputStream(new java.io.BufferedInputStream(raw, 1 << 16)) {
            @Override
            public int read() throws IOException {
                int b = super.read();
                if (b >= 0 && progress) bytesDone++;
                return b;
            }

            @Override
            public int read(byte[] b, int off, int len) throws IOException {
                int n = super.read(b, off, len);
                if (n > 0 && progress) bytesDone += n;
                return n;
            }
        };
        try (ZipInputStream in = new ZipInputStream(counted)) {
            ZipEntry e;
            while ((e = in.getNextEntry()) != null) {
                check();
                String path = stripTop(e.getName().replace('\\', '/'));
                if (e.isDirectory() || !safePath(path)) continue;
                File f = new File(root, path);
                if (!f.getCanonicalPath().startsWith(rootPath + File.separator)) continue;
                File dir = f.getParentFile();
                if (dir != null && !dir.isDirectory() && !dir.mkdirs()) throw new IOException("Cannot create " + dir);
                count++;
                if (e.getSize() >= 0 && f.isFile() && f.length() == e.getSize()) {
                    if (progress) current = path;
                    continue; // already here
                }
                if (progress) current = path;
                File part = new File(f.getPath() + ".part");
                try (OutputStream out = new FileOutputStream(part)) {
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        check();
                        out.write(buf, 0, n);
                    }
                }
                if (f.exists()) f.delete();
                if (!part.renameTo(f)) throw new IOException("Cannot save " + f);
            }
        }
        return count;
    }

    private static Set<String> readUnpacked(File work) {
        Set<String> out = new HashSet<>();
        File f = new File(work, "unpacked.txt");
        if (!f.isFile()) return out;
        try {
            for (String l : new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8).split("\n")) {
                if (!l.isEmpty()) out.add(l);
            }
        } catch (IOException ignored) {
        }
        return out;
    }

    private static void writeUnpacked(File work, Set<String> set) {
        try {
            Files.write(new File(work, "unpacked.txt").toPath(), String.join("\n", set).getBytes(StandardCharsets.UTF_8));
        } catch (IOException ignored) {
        }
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
            if (code == 416 && from > 0) {
                c.disconnect();
                return open(url, 0);
            }
            if (code == 403 || code == 401) {
                c.disconnect();
                throw new IOException("Not allowed (" + code + "). In Drive, share the file with \"Anyone with the link\". " + shorten(url));
            }
            if (code == 429) {
                c.disconnect();
                throw new IOException("The host says too many downloads right now (Drive limit). Try again later.");
            }
            if (code >= 400) {
                c.disconnect();
                throw new IOException("Server said " + code + " for " + shorten(url));
            }
            String type = c.getContentType();
            if (type != null && type.toLowerCase(Locale.ROOT).startsWith("text/html")) {
                c.disconnect();
                throw new IOException("Got a web page instead of a file. Is it shared with \"Anyone with the link\"? " + shorten(url));
            }
            return c;
        }
        throw new IOException("Too many redirects: " + shorten(url));
    }

    private static byte[] readAll(HttpURLConnection c) throws IOException {
        try (InputStream in = c.getInputStream()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                if (out.size() > 32 * 1024 * 1024) throw new IOException("List file too big");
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
