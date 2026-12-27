package com.webkaraoke.app;

import android.content.res.AssetManager;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.Charset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.GZIPOutputStream;

/**
 * Java port of server.js: serves the karaoke web app from the APK's assets,
 * streams the song folder, and relays messages between the screen and phone remotes.
 */
public class KaraokeServer {
    private static final Charset UTF8 = Charset.forName("UTF-8");
    private static final Charset LATIN1 = Charset.forName("ISO-8859-1");
    private static final List<String> SONG_DIRS =
            Arrays.asList("songs", "sound", "videos", "mp3s", "bgv", "bgphoto", "assets");
    private static final Pattern RANGE = Pattern.compile("^bytes=(\\d*)-(\\d*)$");
    private static final Map<String, String> MIME = new HashMap<>();

    static {
        String[][] m = {
                {"html", "text/html; charset=utf-8"}, {"js", "text/javascript; charset=utf-8"},
                {"mjs", "text/javascript; charset=utf-8"}, {"css", "text/css; charset=utf-8"},
                {"json", "application/json; charset=utf-8"}, {"svg", "image/svg+xml"}, {"woff2", "font/woff2"},
                {"png", "image/png"}, {"jpg", "image/jpeg"}, {"jpeg", "image/jpeg"},
                {"webp", "image/webp"}, {"gif", "image/gif"}, {"bmp", "image/bmp"},
                {"ico", "image/x-icon"}, {"mp4", "video/mp4"}, {"m4v", "video/mp4"},
                {"webm", "video/webm"}, {"mkv", "video/x-matroska"}, {"mov", "video/quicktime"},
                {"avi", "video/x-msvideo"}, {"mp3", "audio/mpeg"}, {"m4a", "audio/mp4"},
                {"aac", "audio/aac"}, {"ogg", "audio/ogg"}, {"wav", "audio/wav"},
                {"flac", "audio/flac"}, {"wma", "audio/x-ms-wma"}, {"mid", "audio/midi"},
                {"midi", "audio/midi"}, {"kar", "audio/midi"}, {"lrc", "text/plain; charset=utf-8"},
        };
        for (String[] e : m) MIME.put(e[0], e[1]);
    }

    /** A connected server-sent-events client. */
    private static final class Client {
        private static final int MOST_WAITING = 2 * 1024 * 1024; // bytes

        final Socket socket;
        final boolean onlyMic; // the start page of this app, which only listens for the score: not a remote
        private final OutputStream out;
        private final java.util.ArrayDeque<byte[]> waiting = new java.util.ArrayDeque<>();
        private int size;
        private boolean gone;

        Client(Socket socket, OutputStream out, boolean onlyMic) {
            this.socket = socket;
            this.out = out;
            this.onlyMic = onlyMic;
        }

        private int scoresSeen;

        /** Two lists can be on their way at the same time: the older one must not come last. */
        synchronized boolean sendScores(int version, String list) {
            if (version <= scoresSeen) return true;
            scoresSeen = version;
            return send("event: scores\ndata: " + list + "\n\n");
        }

        /** Never waits: a phone that left the Wi-Fi must not hold up the news for all the others. */
        synchronized boolean send(String s) {
            byte[] b = s.getBytes(UTF8);
            if (gone || (size > 0 && size + b.length > MOST_WAITING)) return false;
            waiting.add(b);
            size += b.length;
            notifyAll();
            return true;
        }

        /** Writes what is waiting, in a thread of its own, until the browser is gone. */
        void write() {
            try {
                while (true) {
                    byte[] b;
                    synchronized (this) {
                        while (waiting.isEmpty() && !gone) wait();
                        if (gone) return;
                        b = waiting.poll();
                        size -= b.length;
                    }
                    out.write(b);
                    out.flush();
                }
            } catch (IOException | InterruptedException ignored) {
            } finally {
                close();
            }
        }

        synchronized void close() {
            gone = true;
            notifyAll();
            closeQuietly(socket);
        }
    }

    private final AssetManager assets;
    private final YouTube youtube;
    private volatile File songDir;
    private volatile String filesJson;
    private volatile File extraDir; // optional folder of additional songs, listed as extra/…
    private volatile byte[] libraryGz;
    private volatile int libraryGzVersion = -1;
    private ServerSocket serverSocket;
    private ExecutorService pool;
    private ScheduledExecutorService pinger;
    private final List<Client> screens = new CopyOnWriteArrayList<>();
    private final List<Client> remotes = new CopyOnWriteArrayList<>();
    private volatile String libraryBody = "{\"songs\":[]}";
    private volatile int libraryVersion = 0;
    private volatile String liveSong = "{}"; // words of the song that is on, for the Live view
    private volatile String state = "{}";
    private volatile int port;

    private final YouTube.Store settings; // the karaoke screen's settings, so that every screen looks the same

    private final YouTube.Store scores; // the top scores, so that every screen has the same list
    private final Object scoresLock = new Object();
    private int scoresVersion = 1; // guarded by scoresLock

    KaraokeServer(AssetManager assets, File songDir, YouTube youtube, YouTube.Store settings, YouTube.Store scores) {
        this.assets = assets;
        this.youtube = youtube;
        this.settings = settings;
        this.scores = scores;
        this.songDir = songDir;
    }

    public int getPort() {
        return port;
    }

    public File getSongDir() {
        return songDir;
    }

    /** Karaoke screens that are open now, here or on a TV or computer. */
    public int screenCount() {
        return screens.size();
    }

    public int remoteCount() {
        int n = 0;
        for (Client c : remotes) if (!c.onlyMic) n++;
        return n;
    }

    public void setExtraDir(File dir) {
        boolean changed = dir == null ? extraDir != null : !dir.equals(extraDir);
        extraDir = dir;
        if (!changed) return;
        filesJson = null;
        filesChanged();
    }

    private volatile String filesSig;

    /** Every few seconds while a screen is open: rescan, and tell screens when files changed. */
    private void watchFiles() {
        File dir = songDir;
        if (dir == null || !dir.isDirectory() || screens.isEmpty()) return;
        String json = scanSongDir(dir, extraDir);
        File idx = packFile("songs.idx");
        String sig = json + "|" + (idx != null && idx.isFile() ? idx.length() + "-" + idx.lastModified() : "");
        String old = filesSig;
        filesSig = sig;
        filesJson = json;
        if (old != null && !old.equals(sig)) broadcast(screens, "files", "{}");
    }

    private void filesChanged() {
        filesSig = null;
        broadcast(screens, "files", "{}");
    }

    public File getExtraDir() {
        return extraDir;
    }

    public void setSongDir(File dir) {
        boolean changed = dir == null ? songDir != null : !dir.equals(songDir);
        songDir = dir;
        filesJson = null;
        if (changed) filesChanged();
    }

    /** Starts on the preferred port, or the next free one. */
    public synchronized void start(int preferred) throws IOException {
        IOException last = null;
        for (int p = preferred; p < preferred + 20; p++) {
            try {
                ServerSocket s = new ServerSocket();
                s.setReuseAddress(true);
                s.bind(new InetSocketAddress(p));
                serverSocket = s;
                port = p;
                break;
            } catch (IOException e) {
                last = e;
            }
        }
        if (serverSocket == null) throw last != null ? last : new IOException("No free port");
        pool = Executors.newCachedThreadPool();
        pinger = Executors.newSingleThreadScheduledExecutor();
        pinger.scheduleAtFixedRate(new Runnable() {
            @Override
            public void run() {
                ping(screens);
                ping(remotes);
            }
        }, 10, 10, TimeUnit.SECONDS); // the pages notice when it stays away
        pinger.scheduleWithFixedDelay(new Runnable() {
            @Override
            public void run() {
                try {
                    watchFiles();
                } catch (Throwable ignored) {
                }
            }
        }, 10, 10, TimeUnit.SECONDS);
        Thread accept = new Thread(new Runnable() {
            @Override
            public void run() {
                acceptLoop();
            }
        }, "karaoke-accept");
        accept.setDaemon(true);
        accept.start();
    }

    public synchronized void stop() {
        try {
            if (serverSocket != null) serverSocket.close();
        } catch (IOException ignored) {
        }
        for (Client c : screens) c.close();
        for (Client c : remotes) c.close();
        screens.clear();
        remotes.clear();
        if (pool != null) pool.shutdownNow();
        if (pinger != null) pinger.shutdownNow();
        port = 0;
    }

    private void acceptLoop() {
        ServerSocket ss = serverSocket;
        while (ss != null && !ss.isClosed()) {
            try {
                final Socket s = ss.accept();
                pool.execute(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            handle(s);
                        } catch (Throwable ignored) {
                        } finally {
                            closeQuietly(s);
                        }
                    }
                });
            } catch (IOException e) {
                if (ss.isClosed()) return;
            } catch (Throwable t) {
                return; // pool shut down
            }
        }
    }

    // ------------------------------------------------------------------ HTTP

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream(128);
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') b.write(c);
            if (b.size() > 16384) throw new IOException("Line too long");
        }
        if (c == -1 && b.size() == 0) return null;
        return new String(b.toByteArray(), LATIN1);
    }

    private void handle(Socket s) throws IOException {
        s.setSoTimeout(30000);
        InputStream in = new BufferedInputStream(s.getInputStream());
        OutputStream out = new BufferedOutputStream(s.getOutputStream(), 65536);
        String requestLine = readLine(in);
        if (requestLine == null) return;
        String[] parts = requestLine.split(" ");
        if (parts.length < 2) return;
        String method = parts[0].toUpperCase(Locale.ROOT);
        String target = parts[1];
        if (target.regionMatches(true, 0, "http://", 0, 7)) { // some browsers send the whole address
            int slash = target.indexOf('/', 7);
            target = slash < 0 ? "/" : target.substring(slash);
        }

        Map<String, String> headers = new HashMap<>();
        String h;
        while ((h = readLine(in)) != null && !h.isEmpty()) {
            int i = h.indexOf(':');
            if (i > 0) headers.put(h.substring(0, i).trim().toLowerCase(Locale.ROOT), h.substring(i + 1).trim());
        }

        int q = target.indexOf('?');
        String rawPath = q >= 0 ? target.substring(0, q) : target;
        String query = q >= 0 ? target.substring(q + 1) : "";
        String path;
        try {
            path = URLDecoder.decode(rawPath.replace("+", "%2B"), "UTF-8");
        } catch (IllegalArgumentException e) {
            sendJson(out, 400, "{\"error\":\"Bad path\"}");
            return;
        }

        byte[] body = new byte[0];
        if (headers.containsKey("content-length")) {
            long len = Long.parseLong(headers.get("content-length"));
            if (len > 64L * 1024 * 1024) {
                sendJson(out, 413, "{\"error\":\"Body too large\"}");
                return;
            }
            body = readFully(in, (int) len);
        }

        if (path.equals("/api/events") && method.equals("GET")) {
            events(s, out, query.contains("role=screen"), query.contains("role=mic"));
            return;
        }
        if (path.equals("/api/command") && method.equals("POST")) {
            if (screens.isEmpty()) {
                sendJson(out, 503, "{\"error\":\"The karaoke screen is not open.\"}");
                return;
            }
            broadcast(screens, "command", new String(body, UTF8));
            sendJson(out, 200, "{\"ok\":true}");
            return;
        }
        if (path.equals("/api/state") && method.equals("POST")) {
            state = new String(body, UTF8).trim();
            broadcast(remotes, "state", state);
            sendJson(out, 200, "{\"ok\":true}");
            return;
        }
        // The words of the song for the Live view on the phones, and where the song is now.
        if (path.equals("/api/live")) {
            if (method.equals("POST")) {
                liveSong = new String(body, UTF8).trim();
                broadcast(remotes, "live", "{}");
                sendJson(out, 200, "{\"ok\":true}");
            } else sendJson(out, 200, liveSong);
            return;
        }
        if (path.equals("/api/time") && method.equals("POST")) {
            broadcast(remotes, "time", new String(body, UTF8).trim());
            sendJson(out, 200, "{\"ok\":true}");
            return;
        }
        // The phone that runs the app listens for the score; nobody else's microphone counts.
        if (path.equals("/api/mic") && method.equals("POST")) {
            if (!s.getInetAddress().isLoopbackAddress()) {
                sendJson(out, 403, "{\"error\":\"Only the phone that runs the app listens.\"}");
                return;
            }
            broadcast(screens, "mic", new String(body, UTF8).trim());
            sendJson(out, 200, "{\"ok\":true}");
            return;
        }
        if (path.equals("/api/settings")) {
            if (!method.equals("POST")) {
                String saved = settings.get();
                sendJson(out, 200, saved.isEmpty() ? "{}" : saved);
                return;
            }
            try {
                if (body.length > 64 * 1024) throw new JSONException("too long");
                settings.set(new JSONObject(new String(body, UTF8)).toString());
                sendJson(out, 200, "{\"ok\":true}");
            } catch (JSONException e) {
                sendJson(out, 400, "{\"error\":\"Bad settings\"}");
            }
            return;
        }
        // Screens hand over new scores here, or take some out; all screens and phones get the new list as a "scores" event.
        if (path.equals("/api/scores")) {
            if (!method.equals("POST")) {
                sendJson(out, 200, savedScores());
                return;
            }
            // JSON only: other web sites can't send that here without permission.
            String type = headers.get("content-type");
            try {
                if (type == null || !type.toLowerCase(Locale.ROOT).startsWith("application/json") || body.length > 64 * 1024) {
                    throw new JSONException("not allowed");
                }
                JSONObject o = new JSONObject(new String(body, UTF8));
                boolean clear = o.optBoolean("clear");
                JSONObject remove = clear ? null : o.optJSONObject("remove");
                JSONArray add = clear || remove != null ? new JSONArray() : o.getJSONArray("add");
                int version;
                String list;
                synchronized (scoresLock) { // two screens may finish the same song together
                    String saved = savedScores();
                    JSONArray old = clear || saved.equals("null") ? new JSONArray() : new JSONArray(saved);
                    if (remove != null) {
                        JSONArray stays = new JSONArray();
                        for (int i = 0; i < old.length(); i++) {
                            if (!scoreKey(old.getJSONObject(i)).equals(scoreKey(remove))) stays.put(old.get(i));
                        }
                        old = stays;
                    }
                    list = bestScores(old, add).toString();
                    scores.set(list);
                    version = ++scoresVersion;
                }
                for (List<Client> set : Arrays.asList(screens, remotes)) { // not in the lock: a TV that was switched off may block
                    for (Client c : set) {
                        if (c.sendScores(version, list)) continue;
                        set.remove(c);
                        c.close();
                    }
                }
                sendJson(out, 200, "{\"ok\":true}");
            } catch (JSONException e) {
                sendJson(out, 400, "{\"error\":\"Bad scores\"}");
            }
            return;
        }
        if (path.equals("/api/library")) {
            if (method.equals("POST")) {
                String b = new String(body, UTF8).trim();
                if (!b.startsWith("{")) b = "{\"songs\":[]}";
                libraryBody = b;
                libraryVersion++;
                broadcast(remotes, "library", "{\"version\":" + libraryVersion + "}");
                sendJson(out, 200, "{\"ok\":true}");
            } else {
                String lb = libraryBody;
                String json = "{\"version\":" + libraryVersion + (lb.length() > 2 ? "," + lb.substring(1) : "}");
                String ae = headers.get("accept-encoding");
                if (ae != null && ae.contains("gzip")) {
                    // Tens of thousands of songs: compress once per version.
                    if (libraryGzVersion != libraryVersion || libraryGz == null) {
                        ByteArrayOutputStream bo = new ByteArrayOutputStream();
                        GZIPOutputStream gz = new GZIPOutputStream(bo);
                        gz.write(json.getBytes(UTF8));
                        gz.close();
                        libraryGz = bo.toByteArray();
                        libraryGzVersion = libraryVersion;
                    }
                    byte[] b = libraryGz;
                    writeHead(out, 200, MIME.get("json"), b.length, "Cache-Control: no-store\r\nContent-Encoding: gzip\r\n");
                    out.write(b);
                    out.flush();
                } else {
                    sendJson(out, 200, json);
                }
            }
            return;
        }
        if (path.equals("/api/pack/index") && method.equals("GET")) {
            servePackIndex(out, headers.get("if-none-match"));
            return;
        }
        if (path.equals("/api/pack/song") && method.equals("GET")) {
            servePackSong(out, query);
            return;
        }
        if (path.equals("/api/info")) {
            JSONObject o = new JSONObject();
            try {
                o.put("port", port);
                o.put("addresses", new JSONArray(lanAddresses()));
                o.put("remotes", remoteCount());
                o.put("songFolder", songDir != null && songDir.isDirectory());
            } catch (Exception ignored) {
            }
            sendJson(out, 200, o.toString());
            return;
        }
        if (path.equals("/api/youtube/key")) {
            if (method.equals("POST")) {
                // JSON only: other web sites can't send that here without permission.
                String type = headers.get("content-type");
                String key = null;
                try {
                    if (type != null && type.toLowerCase(Locale.ROOT).startsWith("application/json")) {
                        key = new JSONObject(new String(body, UTF8)).optString("key", "").trim();
                    }
                } catch (Exception ignored) {
                }
                if (key == null || !youtube.setKey(key)) {
                    sendJson(out, 400, "{\"error\":\"Bad key\"}");
                    return;
                }
            }
            sendJson(out, 200, "{\"set\":" + youtube.hasKey() + "}");
            return;
        }
        if ((path.equals("/api/youtube/search") || path.equals("/api/youtube/videos")) && method.equals("GET")) {
            YouTube.Answer a = youtube.ask(path.substring("/api/youtube/".length()), query);
            sendJson(out, a.status, a.body);
            return;
        }
        if (path.equals("/api/files")) {
            File dir = songDir;
            if (dir == null || !dir.isDirectory()) {
                sendJson(out, 404, "{\"error\":\"This server has no song folder.\"}");
                return;
            }
            if (filesJson == null || query.contains("rescan")) filesJson = scanSongDir(dir, extraDir);
            sendJson(out, 200, filesJson);
            return;
        }
        if (path.startsWith("/media/") && (method.equals("GET") || method.equals("HEAD"))) {
            serveMedia(out, method, path.substring("/media/".length()), headers.get("range"));
            return;
        }
        if (method.equals("GET") || method.equals("HEAD")) {
            serveAsset(out, method, path);
            return;
        }
        sendJson(out, 405, "{\"error\":\"Method not allowed\"}");
    }

    private static byte[] readFully(InputStream in, int len) throws IOException {
        byte[] b = new byte[len];
        int off = 0;
        while (off < len) {
            int r = in.read(b, off, len - off);
            if (r < 0) break;
            off += r;
        }
        return b;
    }

    private static String reason(int code) {
        switch (code) {
            case 200: return "OK";
            case 206: return "Partial Content";
            case 302: return "Found";
            case 400: return "Bad Request";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 405: return "Method Not Allowed";
            case 413: return "Payload Too Large";
            case 416: return "Range Not Satisfiable";
            case 503: return "Service Unavailable";
            default: return "Status";
        }
    }

    private static void writeHead(OutputStream out, int code, String type, long length, String extra) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(code).append(' ').append(reason(code)).append("\r\n");
        if (type != null) sb.append("Content-Type: ").append(type).append("\r\n");
        if (length >= 0) sb.append("Content-Length: ").append(length).append("\r\n");
        sb.append("Connection: close\r\n");
        if (extra != null) sb.append(extra);
        sb.append("\r\n");
        out.write(sb.toString().getBytes(LATIN1));
    }

    private static void sendJson(OutputStream out, int code, String json) throws IOException {
        byte[] b = json.getBytes(UTF8);
        writeHead(out, code, MIME.get("json"), b.length, "Cache-Control: no-store\r\n");
        out.write(b);
        out.flush();
    }

    private static String mimeOf(String name) {
        int dot = name.lastIndexOf('.');
        String ext = dot >= 0 ? name.substring(dot + 1).toLowerCase(Locale.ROOT) : "";
        String m = MIME.get(ext);
        return m != null ? m : "application/octet-stream";
    }

    private void serveAsset(OutputStream out, String method, String path) throws IOException {
        if (path.equals("/")) path = "/index.html";
        else if (path.equals("/remote")) path = "/remote.html";
        else if (path.equals("/phone")) path = "/phone.html";
        if (path.contains("..") || path.contains("\\")) {
            sendJson(out, 403, "{\"error\":\"Forbidden\"}");
            return;
        }
        InputStream in;
        try {
            in = assets.open("www" + path);
        } catch (FileNotFoundException e) {
            noSuchPage(out, method, path);
            return;
        }
        try {
            writeHead(out, 200, mimeOf(path), -1, "Cache-Control: no-cache\r\n");
            if (!method.equals("HEAD")) copy(in, out, Long.MAX_VALUE);
            out.flush();
        } finally {
            in.close();
        }
    }

    /** Nothing at this address: goes to the page that was meant, or shows where to go. The same as in server.js. */
    private void noSuchPage(OutputStream out, String method, String path) throws IOException {
        String p = path.toLowerCase(Locale.ROOT);
        boolean html = p.endsWith(".html") || p.endsWith(".htm");
        String name = (html ? p.substring(0, p.lastIndexOf('.')) : p).replaceAll("[\\s/\\\\.,:;_-]", "");
        String meant = name.equals("remote") ? "/remote" : name.isEmpty() || name.equals("index") ? "/" : null;
        if (meant != null) {
            writeHead(out, 302, null, 0, "Location: " + meant + "\r\nCache-Control: no-store\r\n");
            out.flush();
            return;
        }
        // Missing files and unknown api calls get a plain answer.
        if (p.startsWith("/api/") || (!html && p.matches(".*\\.\\w+"))) {
            sendJson(out, 404, "{\"error\":\"Not found\"}");
            return;
        }
        InputStream in = assets.open("www/notfound.html");
        try {
            writeHead(out, 404, MIME.get("html"), -1, "Cache-Control: no-store\r\n");
            if (!method.equals("HEAD")) copy(in, out, Long.MAX_VALUE);
            out.flush();
        } finally {
            in.close();
        }
    }

    private void serveMedia(OutputStream out, String method, String rel, String range) throws IOException {
        File dir = songDir;
        if (dir == null) {
            sendJson(out, 404, "{\"error\":\"Not found\"}");
            return;
        }
        File ex = extraDir;
        if (ex != null && rel.startsWith("extra/")) {
            dir = ex;
            rel = rel.substring(6);
        }
        File base = dir.getCanonicalFile();
        File f = new File(base, rel).getCanonicalFile();
        if (!f.getPath().startsWith(base.getPath() + File.separator)) {
            sendJson(out, 403, "{\"error\":\"Forbidden\"}");
            return;
        }
        if (!f.isFile()) {
            sendJson(out, 404, "{\"error\":\"Not found\"}");
            return;
        }
        long size = f.length();
        String common = "Accept-Ranges: bytes\r\nCache-Control: private, max-age=3600\r\n";
        long start = 0, end = size - 1;
        boolean partial = false;
        if (range != null && size > 0) {
            Matcher m = RANGE.matcher(range.trim());
            if (m.matches()) {
                String a = m.group(1), b = m.group(2);
                if (a.isEmpty()) {
                    if (b.isEmpty()) b = "0";
                    start = Math.max(0, size - Long.parseLong(b));
                } else {
                    start = Long.parseLong(a);
                    if (!b.isEmpty()) end = Math.min(Long.parseLong(b), size - 1);
                }
                if (start > end) {
                    writeHead(out, 416, null, 0, "Content-Range: bytes */" + size + "\r\n");
                    out.flush();
                    return;
                }
                partial = true;
            }
        }
        long len = size == 0 ? 0 : end - start + 1;
        if (partial) writeHead(out, 206, mimeOf(f.getName()), len, common + "Content-Range: bytes " + start + "-" + end + "/" + size + "\r\n");
        else writeHead(out, 200, mimeOf(f.getName()), len, common);
        if (!method.equals("HEAD") && len > 0) {
            RandomAccessFile raf = new RandomAccessFile(f, "r");
            try {
                raf.seek(start);
                byte[] buf = new byte[65536];
                long left = len;
                while (left > 0) {
                    int r = raf.read(buf, 0, (int) Math.min(buf.length, left));
                    if (r < 0) break;
                    out.write(buf, 0, r);
                    left -= r;
                }
            } finally {
                raf.close();
            }
        }
        out.flush();
    }

    // ------------------------------------------------------------------ base song pack
    // Made by pack-songs.mjs: <song folder>/base/songs.idx (gzip text) + songs.pack (gzip members).
    // Both are sent still compressed with Content-Encoding: gzip; the browser unpacks them.

    private File packFile(String name) {
        File d = songDir;
        return d == null ? null : new File(new File(d, "base"), name);
    }

    private void servePackIndex(OutputStream out, String ifNoneMatch) throws IOException {
        File f = packFile("songs.idx");
        if (f == null || !f.isFile()) {
            sendJson(out, 404, "{\"error\":\"No song pack\"}");
            return;
        }
        String etag = "\"" + f.length() + "-" + f.lastModified() + "\"";
        if (etag.equals(ifNoneMatch)) {
            writeHead(out, 304, null, 0, "ETag: " + etag + "\r\n");
            out.flush();
            return;
        }
        writeHead(out, 200, "text/plain; charset=utf-8", f.length(),
                "Content-Encoding: gzip\r\nCache-Control: no-cache\r\nETag: " + etag + "\r\n");
        sendRange(out, f, 0, f.length());
    }

    private void servePackSong(OutputStream out, String query) throws IOException {
        File f = packFile("songs.pack");
        if (f == null || !f.isFile()) {
            sendJson(out, 404, "{\"error\":\"No song pack\"}");
            return;
        }
        long o = -1, l = -1;
        for (String kv : query.split("&")) {
            try {
                if (kv.startsWith("o=")) o = Long.parseLong(kv.substring(2));
                else if (kv.startsWith("l=")) l = Long.parseLong(kv.substring(2));
            } catch (NumberFormatException ignored) {
            }
        }
        if (o < 0 || l <= 0 || l > (16 << 20) || o + l > f.length()) {
            sendJson(out, 400, "{\"error\":\"Bad range\"}");
            return;
        }
        writeHead(out, 200, "audio/midi", l, "Content-Encoding: gzip\r\nCache-Control: private, max-age=86400\r\n");
        sendRange(out, f, o, l);
    }

    private static void sendRange(OutputStream out, File f, long start, long len) throws IOException {
        RandomAccessFile raf = new RandomAccessFile(f, "r");
        try {
            raf.seek(start);
            byte[] buf = new byte[65536];
            long left = len;
            while (left > 0) {
                int r = raf.read(buf, 0, (int) Math.min(buf.length, left));
                if (r < 0) break;
                out.write(buf, 0, r);
                left -= r;
            }
        } finally {
            raf.close();
        }
        out.flush();
    }

    private static void copy(InputStream in, OutputStream out, long max) throws IOException {
        byte[] buf = new byte[65536];
        int r;
        long left = max;
        while (left > 0 && (r = in.read(buf, 0, (int) Math.min(buf.length, left))) != -1) {
            out.write(buf, 0, r);
            left -= r;
        }
    }

    // ------------------------------------------------------------------ events

    /** The list as JSON, or null when there never was one: then a screen that still has a list hands it over. */
    private String savedScores() {
        String s = scores.get();
        return s.isEmpty() ? "null" : s;
    }

    /** The same singer with the same song is one entry. */
    private static String scoreKey(JSONObject e) {
        String singer = shortText(e, "singer", 60);
        return ((singer.isEmpty() ? "Guest" : singer) + '\n' + shortText(e, "title", 200) + '\n' + shortText(e, "by", 100)).toLowerCase(Locale.ROOT);
    }

    /** Every song of every singer with its best score, at most 50 (like bestScores in public/js/party.js). */
    private static JSONArray bestScores(JSONArray... lists) throws JSONException {
        Map<String, JSONObject> best = new LinkedHashMap<>();
        long now = System.currentTimeMillis();
        for (JSONArray list : lists) {
            for (int i = 0; i < list.length(); i++) {
                JSONObject e = list.optJSONObject(i);
                if (e == null) continue;
                long score = Math.round(e.optDouble("score", 0));
                String singer = shortText(e, "singer", 60);
                if (singer.isEmpty()) singer = "Guest";
                String title = shortText(e, "title", 200), by = shortText(e, "by", 100);
                String key = scoreKey(e);
                JSONObject old = best.get(key);
                if (score < 1 || score > 100 || (old != null && old.getLong("score") >= score)) continue;
                long at = e.optLong("at", 0);
                best.put(key, new JSONObject().put("singer", singer).put("score", score)
                        .put("title", title).put("by", by).put("at", at <= 0 || at > now ? now : at));
            }
        }
        List<JSONObject> sorted = new ArrayList<>(best.values());
        Collections.sort(sorted, new Comparator<JSONObject>() {
            @Override
            public int compare(JSONObject a, JSONObject b) {
                int c = Long.compare(b.optLong("score"), a.optLong("score"));
                return c != 0 ? c : Long.compare(a.optLong("at"), b.optLong("at"));
            }
        });
        return new JSONArray(sorted.subList(0, Math.min(50, sorted.size())));
    }

    private static String shortText(JSONObject o, String name, int max) {
        String s = o.isNull(name) ? "" : o.optString(name, "").trim();
        return s.length() > max ? s.substring(0, max) : s;
    }

    private void events(Socket s, OutputStream out, boolean screen, boolean onlyMic) throws IOException {
        s.setSoTimeout(0);
        String head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nConnection: keep-alive\r\n\r\n: connected\n\n";
        out.write(head.getBytes(LATIN1));
        out.flush();
        final Client c = new Client(s, out, onlyMic);
        pool.execute(new Runnable() {
            @Override
            public void run() {
                c.write();
            }
        });
        List<Client> set = screen ? screens : remotes;
        set.add(c);
        int version;
        String list;
        synchronized (scoresLock) {
            version = scoresVersion;
            list = savedScores();
        }
        c.sendScores(version, list);
        if (!screen) {
            c.send("event: state\ndata: " + state + "\n\n");
            c.send("event: library\ndata: {\"version\":" + libraryVersion + "}\n\n");
        }
        broadcast(screens, "remotes", "{\"count\":" + remoteCount() + "}");
        try {
            InputStream in = s.getInputStream();
            //noinspection StatementWithEmptyBody
            while (in.read() != -1) { /* wait until the browser disconnects */ }
        } catch (IOException ignored) {
        } finally {
            set.remove(c);
            c.close();
            broadcast(screens, "remotes", "{\"count\":" + remoteCount() + "}");
        }
    }

    private void broadcast(List<Client> set, String event, String data) {
        String payload = "event: " + event + "\ndata: " + data.replace("\n", " ") + "\n\n";
        for (Client c : set) {
            if (!c.send(payload)) {
                set.remove(c);
                c.close();
            }
        }
    }

    private void ping(List<Client> set) {
        for (Client c : set) {
            if (!c.send("event: ping\ndata: 1\n\n")) {
                set.remove(c);
                c.close();
            }
        }
    }

    private static void closeQuietly(Socket s) {
        try {
            s.close();
        } catch (IOException ignored) {
        }
    }

    // ------------------------------------------------------------------ song folder

    private static String scanSongDir(File root, File extra) {
        JSONArray files = new JSONArray();
        File[] top = root.listFiles();
        if (top != null) {
            for (File f : top) {
                if (f.isDirectory() && SONG_DIRS.contains(f.getName().toLowerCase(Locale.ROOT))) {
                    walk(f, f.getName(), 1, files);
                }
            }
        }
        if (extra != null && extra.isDirectory() && !isInside(extra, root)) walk(extra, "extra", 1, files);
        JSONObject o = new JSONObject();
        try {
            o.put("name", root.getName());
            o.put("files", files);
        } catch (Exception ignored) {
        }
        return o.toString();
    }

    /** True when dir is the song folder itself or inside it (already listed, so not listed twice). */
    private static boolean isInside(File dir, File root) {
        try {
            String d = dir.getCanonicalPath(), r = root.getCanonicalPath();
            return d.equalsIgnoreCase(r) || d.toLowerCase(Locale.ROOT).startsWith(r.toLowerCase(Locale.ROOT) + File.separator);
        } catch (IOException e) {
            return false;
        }
    }

    private static void walk(File dir, String rel, int depth, JSONArray out) {
        if (depth > 6) return;
        File[] items = dir.listFiles();
        if (items == null) return;
        for (File f : items) {
            if (f.getName().startsWith(".")) continue;
            String r = rel + "/" + f.getName();
            if (f.isDirectory()) walk(f, r, depth + 1, out);
            else {
                JSONObject o = new JSONObject();
                try {
                    o.put("path", r);
                    o.put("size", f.length());
                } catch (Exception ignored) {
                }
                out.put(o);
            }
        }
    }

    /** IPv4 addresses other devices can reach, Wi-Fi and hotspot first. */
    public static List<String> lanAddresses() {
        List<String> wifi = new ArrayList<>();
        List<String> other = new ArrayList<>();
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                String name = ni.getName().toLowerCase(Locale.ROOT);
                for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                    if (!(a instanceof Inet4Address) || a.isLoopbackAddress() || a.isLinkLocalAddress()) continue;
                    String ip = a.getHostAddress();
                    if (name.startsWith("wlan") || name.startsWith("ap") || name.startsWith("swlan")
                            || name.startsWith("eth") || name.startsWith("softap")) wifi.add(ip);
                    else if (!name.startsWith("rmnet") && !name.startsWith("ccmni") && !name.startsWith("tun")) other.add(ip);
                }
            }
        } catch (Exception ignored) {
        }
        wifi.addAll(other);
        return wifi;
    }
}
