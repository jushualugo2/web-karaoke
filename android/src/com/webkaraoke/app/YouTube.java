package com.webkaraoke.app;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * YouTube search for the web pages (same as in server.js): the page asks this app, and the app asks
 * Google with the owner's key. The key stays in the app's private settings and is never sent to a page.
 */
class YouTube {
    /** Where the key is kept. */
    interface Store {
        String get();

        void set(String key);
    }

    static final class Answer {
        final int status;
        final String body;

        Answer(int status, String body) {
            this.status = status;
            this.body = body;
        }
    }

    private static final class Saved {
        final long at = System.currentTimeMillis();
        final String body;

        Saved(String body) {
            this.body = body;
        }
    }

    private static final String GOOGLE = "https://www.googleapis.com/youtube/v3/";
    private static final long KEEP_MS = 6 * 3600 * 1000L;

    private final Store store;
    // The same question again within a few hours: no need to ask Google twice.
    private final Map<String, Saved> cache = new LinkedHashMap<String, Saved>() {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, Saved> e) {
            return size() > 100;
        }
    };

    YouTube(Store store) {
        this.store = store;
    }

    boolean hasKey() {
        return !store.get().isEmpty();
    }

    /** Saves the key ("" removes it). False if it can't be a key. */
    boolean setKey(String key) {
        if (!key.isEmpty() && !key.matches("[\\w.-]{20,200}")) return false;
        store.set(key);
        synchronized (cache) {
            cache.clear();
        }
        return true;
    }

    /** what: "search" or "videos". Google's own answer, or a short code when there is none. */
    Answer ask(String what, String query) {
        String key = store.get();
        if (key.isEmpty()) return new Answer(404, "{\"code\":\"nokey\"}");
        String url = GOOGLE + what + "?" + query;
        synchronized (cache) {
            Saved s = cache.get(url);
            if (s != null && System.currentTimeMillis() - s.at < KEEP_MS) return new Answer(200, s.body);
        }
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(10000);
            c.setReadTimeout(15000);
            c.setRequestProperty("X-Goog-Api-Key", key);
            int status = c.getResponseCode();
            String body = read(status < 400 ? c.getInputStream() : c.getErrorStream());
            if (status == 200) {
                synchronized (cache) {
                    cache.put(url, new Saved(body));
                }
            }
            return new Answer(status, body.isEmpty() ? "{}" : body);
        } catch (IOException e) {
            return new Answer(502, "{\"code\":\"offline\"}");
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static String read(InputStream in) throws IOException {
        if (in == null) return "";
        try {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int r;
            while ((r = in.read(buf)) != -1) b.write(buf, 0, r);
            return b.toString("UTF-8");
        } finally {
            in.close();
        }
    }
}
