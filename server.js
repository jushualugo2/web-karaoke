// Web Karaoke local server.
// Serves the app and relays messages between the main screen (TV/laptop)
// and phone remotes on the same Wi-Fi. No external dependencies.
//
// It can also serve the song folder itself (for example from an Android phone
// running Termux), so any browser on the Wi-Fi can play the songs:
//   node server.js /path/to/WebKaraoke
// Without a path it looks for a WebKaraoke folder in the usual phone/PC places.
"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const zlib = require("node:zlib");

const PORT = Number(process.env.PORT) || 8080;
const ROOT = path.join(__dirname, "public");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".mov": "video/quicktime",
  ".avi": "video/x-msvideo",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".wma": "audio/x-ms-wma",
  ".mid": "audio/midi",
  ".midi": "audio/midi",
  ".kar": "audio/midi",
  ".lrc": "text/plain; charset=utf-8",
};

// ---- song folder served from this machine ---------------------------------
const SONG_DIRS = ["songs", "sound", "videos", "mp3s", "bgv", "bgphoto", "assets"];

function findSongDir() {
  const given = process.argv[2] || process.env.KARAOKE_DIR;
  const home = os.homedir();
  const candidates = given
    ? [given]
    : [
        path.join(home, "storage", "shared", "WebKaraoke"), // Termux on Android
        "/storage/emulated/0/WebKaraoke",
        "/sdcard/WebKaraoke",
        path.join(__dirname, "WebKaraoke"),
        path.join(home, "WebKaraoke"),
        path.join(home, "Music", "WebKaraoke"),
      ];
  for (const dir of candidates) {
    try {
      if (fs.statSync(dir).isDirectory()) return path.resolve(dir);
    } catch {
      /* not here */
    }
  }
  if (given) console.warn(`  Song folder not found: ${given}`);
  return null;
}

const songDir = findSongDir();
let fileList = null; // cached [{ path, size }]

// Optional folder of additional songs (3rd argument or KARAOKE_EXTRA), listed as extra/…
const extraDir = (() => {
  const d = process.argv[3] || process.env.KARAOKE_EXTRA;
  try {
    return d && fs.statSync(d).isDirectory() ? path.resolve(d) : null;
  } catch {
    return null;
  }
})();

// Base song pack made by pack-songs.mjs: <song folder>/base/songs.idx + songs.pack
const packFile = (name) => (songDir ? path.join(songDir, "base", name) : null);

function scanSongDir() {
  const out = [];
  const walk = (dir, rel, depth) => {
    if (depth > 6) return;
    let items;
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      if (it.name.startsWith(".")) continue;
      const r = rel ? `${rel}/${it.name}` : it.name;
      const full = path.join(dir, it.name);
      if (it.isDirectory()) {
        if (depth > 0 || SONG_DIRS.includes(it.name.toLowerCase())) walk(full, r, depth + 1);
      } else if (depth > 0) {
        try {
          out.push({ path: r, size: fs.statSync(full).size });
        } catch {
          /* unreadable */
        }
      }
    }
  };
  walk(songDir, "", 0);
  // An extra folder inside the song folder is already listed: do not list it twice.
  const inside = extraDir && (extraDir.toLowerCase() + path.sep).startsWith(songDir.toLowerCase() + path.sep);
  if (extraDir && !inside) walk(extraDir, "extra", 1);
  fileList = out;
  return out;
}

// ---- YouTube search --------------------------------------------------------
// The browser asks this server, and the server asks Google with the owner's key. The key is kept
// in the user's home folder (never in this project) and is never sent to a browser.
const ytKeyFile = path.join(os.homedir(), ".web-karaoke-youtube-key");
let ytKey = "";
try {
  ytKey = fs.readFileSync(ytKeyFile, "utf8").trim();
} catch {
  /* not set yet */
}
const ytCache = new Map(); // same question again within a few hours: no need to ask Google twice

function setYtKey(key) {
  if (key && !/^[\w.-]{20,200}$/.test(key)) return false;
  ytKey = key;
  ytCache.clear();
  if (key) fs.writeFileSync(ytKeyFile, key, { mode: 0o600 });
  else fs.rmSync(ytKeyFile, { force: true });
  return true;
}

/** what: "search" or "videos". Returns { status, body } with Google's own answer. */
async function askYouTube(what, query) {
  if (!ytKey) return { status: 404, body: '{"code":"nokey"}' };
  const url = `https://www.googleapis.com/youtube/v3/${what}?${query}`;
  const hit = ytCache.get(url);
  if (hit && Date.now() - hit.at < 6 * 3600e3) return { status: 200, body: hit.body };
  let status, body;
  try {
    const r = await fetch(url, { headers: { "X-Goog-Api-Key": ytKey }, signal: AbortSignal.timeout(15000) });
    status = r.status;
    body = await r.text();
  } catch {
    return { status: 502, body: '{"code":"offline"}' };
  }
  if (status === 200) {
    if (ytCache.size >= 100) ytCache.delete(ytCache.keys().next().value);
    ytCache.set(url, { at: Date.now(), body });
  }
  return { status, body };
}

// ---- shared state ----------------------------------------------------------
let library = []; // [[number, title, artist], ...] posted by the main screen
let libraryVersion = 0;
let libraryGz = null;
let libraryDigits = 0;
let playerState = {}; // now playing, queue, key, volume ... posted by the main screen
let liveSong = {}; // words of the song that is on, for the Live view

// The karaoke screen's settings, kept here so that every screen looks the same.
const settingsFile = path.join(os.homedir(), ".web-karaoke-settings.json");
let screenSettings = {};
try {
  screenSettings = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
} catch {
  /* nothing saved yet */
}
// The top scores, kept here so that every screen has the same list: [{ singer, score, title, by, at }], best first.
const scoresFile = path.join(os.homedir(), ".web-karaoke-scores.json");
let topScores = null; // null = never had one: a screen that still has a list hands it over
try {
  const s = JSON.parse(fs.readFileSync(scoresFile, "utf8"));
  if (Array.isArray(s)) topScores = bestScores(s);
} catch {
  /* nothing saved yet */
}
/** The same singer with the same song is one entry. */
function scoreKey(e) {
  const singer = String(e?.singer || "").trim().slice(0, 60) || "Guest";
  return JSON.stringify([singer, String(e?.title || "").trim().slice(0, 200), String(e?.by || "").trim().slice(0, 100)]).toLowerCase();
}
/** Every song of every singer with its best score, at most 50 (like bestScores in public/js/party.js). */
function bestScores(list) {
  const best = new Map(), now = Date.now();
  for (const e of list) {
    const score = Math.round(Number(e?.score)), singer = String(e?.singer || "").trim().slice(0, 60) || "Guest";
    const title = String(e?.title || "").trim().slice(0, 200), by = String(e?.by || "").trim().slice(0, 100);
    const key = scoreKey(e);
    if (!(score >= 1 && score <= 100) || best.get(key)?.score >= score) continue;
    best.set(key, { singer, score, title, by, at: Math.min(Number(e.at) || now, now) });
  }
  return [...best.values()].sort((a, b) => b.score - a.score || a.at - b.at).slice(0, 50);
}
function setScores(list) {
  topScores = list;
  try {
    fs.writeFileSync(scoresFile + ".new", JSON.stringify(list)); // never half a file
    fs.renameSync(scoresFile + ".new", scoresFile);
  } catch (e) {
    console.warn("Could not save the top scores:", e.message);
  }
  send(screens, "scores", topScores);
  send(remotes, "scores", topScores);
}

/** A request from this computer itself. */
const isLocal = (req) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
const screens = new Set(); // SSE clients: main screens
const remotes = new Set(); // SSE clients: phone remotes
const remoteCount = () => [...remotes].filter((r) => !r.onlyMic).length;

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === "IPv4" && !a.internal) out.push(a.address);
    }
  }
  return out;
}

function send(set, event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) res.write(payload);
}

function readBody(req, limit = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("Body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function json(res, code, obj) {
  res.writeHead(code, { "Content-Type": MIME[".json"], "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}

/** Sends a file, with HTTP Range support so videos and songs can seek. */
function sendFile(req, res, file, cache = "no-cache") {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return json(res, 404, { error: "Not found" });
    const headers = {
      "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
      "Cache-Control": cache,
      "Accept-Ranges": "bytes",
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
    if (range && st.size > 0) {
      let start = range[1] === "" ? st.size - Number(range[2]) : Number(range[1]);
      let end = range[1] !== "" && range[2] !== "" ? Number(range[2]) : st.size - 1;
      start = Math.max(0, start);
      end = Math.min(end, st.size - 1);
      if (start > end) {
        res.writeHead(416, { "Content-Range": `bytes */${st.size}` });
        return res.end();
      }
      res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Content-Length": end - start + 1 });
      if (req.method === "HEAD") return res.end();
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, "Content-Length": st.size });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

function safeJoin(base, rel) {
  const file = path.normalize(path.join(base, rel));
  return file === base || file.startsWith(base + path.sep) ? file : null;
}

/** The page meant by an address with a small typing mistake ("/Remote", "/remote/", "//"), or null. */
function meantPage(pathname) {
  const name = pathname.toLowerCase().replace(/\.html?$/, "").replace(/[\s/\\.,:;_-]/g, "");
  return name === "remote" ? "/remote" : name === "" || name === "index" ? "/" : null;
}

function serveStatic(req, res, pathname) {
  pathname = decodeURIComponent(pathname);
  const file = safeJoin(ROOT, pathname === "/" ? "/index.html" : pathname === "/remote" ? "/remote.html" : pathname);
  if (!file) return json(res, 403, { error: "Forbidden" });
  fs.stat(file, (err, st) => {
    if (!err && st.isFile()) return sendFile(req, res, file);
    const page = meantPage(pathname);
    if (page) {
      res.writeHead(302, { Location: page, "Cache-Control": "no-store" });
      return res.end();
    }
    // Somebody typed this: show where to go. Missing files and unknown api calls get a plain answer.
    if (pathname.startsWith("/api/") || /\.(?!html?$)\w+$/i.test(pathname)) return json(res, 404, { error: "Not found" });
    fs.readFile(path.join(ROOT, "notfound.html"), (e, html) => {
      if (e) return json(res, 404, { error: "Not found" });
      res.writeHead(404, { "Content-Type": MIME[".html"], "Content-Length": html.length, "Cache-Control": "no-store" });
      res.end(req.method === "HEAD" ? undefined : html);
    });
  });
}

const server = http.createServer(async (req, res) => {
  try {
    // Not new URL(req.url, …) for a path: "//" would be read as an empty host name.
    const url = new URL(req.url.startsWith("/") ? "http://localhost" + req.url : req.url, "http://localhost");
    const p = url.pathname;

    // Server-sent event stream. role=screen for the main screen, role=remote for phones.
    if (p === "/api/events" && req.method === "GET") {
      // role=mic: the start page of the phone app, which only listens for the score. It doesn't count as a remote.
      const role = url.searchParams.get("role") === "screen" ? "screen" : "remote";
      res.onlyMic = url.searchParams.get("role") === "mic";
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        Connection: "keep-alive",
      });
      res.write(": connected\n\n");
      const set = role === "screen" ? screens : remotes;
      set.add(res);
      if (role === "remote") {
        res.write(`event: state\ndata: ${JSON.stringify(playerState)}\n\n`);
        res.write(`event: library\ndata: ${JSON.stringify({ version: libraryVersion })}\n\n`);
      }
      res.write(`event: scores\ndata: ${JSON.stringify(topScores)}\n\n`);
      send(screens, "remotes", { count: remoteCount() });
      const ping = setInterval(() => res.write("event: ping\ndata: 1\n\n"), 10000); // the pages notice when it stays away
      req.on("close", () => {
        clearInterval(ping);
        set.delete(res);
        send(screens, "remotes", { count: remoteCount() });
      });
      return;
    }

    // Phone remote -> main screen command.
    if (p === "/api/command" && req.method === "POST") {
      const cmd = await readBody(req, 64 * 1024);
      if (!screens.size) return json(res, 503, { error: "The main screen is not open." });
      send(screens, "command", cmd);
      return json(res, 200, { ok: true });
    }

    // Main screen -> remotes: current state.
    if (p === "/api/state" && req.method === "POST") {
      playerState = await readBody(req, 1024 * 1024);
      send(remotes, "state", playerState);
      return json(res, 200, { ok: true });
    }

    // Main screen -> remotes: the words of the song for the Live view (asked for when it is open)…
    if (p === "/api/live") {
      if (req.method === "POST") {
        liveSong = await readBody(req, 1024 * 1024);
        send(remotes, "live", {});
        return json(res, 200, { ok: true });
      }
      return json(res, 200, liveSong);
    }
    // …and where the song is now, every 2 seconds.
    if (p === "/api/time" && req.method === "POST") {
      send(remotes, "time", await readBody(req, 4096));
      return json(res, 200, { ok: true });
    }

    // The device that runs the server listens for the score; nobody else's microphone counts.
    if (p === "/api/mic" && req.method === "POST") {
      if (!isLocal(req)) return json(res, 403, { error: "Only the device that runs the app listens." });
      send(screens, "mic", await readBody(req, 64 * 1024));
      return json(res, 200, { ok: true });
    }

    if (p === "/api/settings") {
      if (req.method === "POST") {
        const s = await readBody(req, 64 * 1024);
        if (!s || typeof s !== "object" || Array.isArray(s)) return json(res, 400, { error: "Bad settings" });
        screenSettings = s;
        fs.writeFile(settingsFile, JSON.stringify(s), () => {});
        return json(res, 200, { ok: true });
      }
      return json(res, 200, screenSettings);
    }

    // Screens hand over new scores here, or take some out; all screens and phones get the new list as a "scores" event.
    if (p === "/api/scores") {
      if (req.method === "POST") {
        // JSON only: other web sites can't send that here without permission.
        const s = /^application\/json/i.test(req.headers["content-type"] || "") && (await readBody(req, 64 * 1024));
        if (s && s.clear === true) setScores([]);
        else if (s && s.remove && typeof s.remove === "object") setScores((topScores || []).filter((e) => scoreKey(e) !== scoreKey(s.remove)));
        else if (s && Array.isArray(s.add)) setScores(bestScores([...(topScores || []), ...s.add]));
        else return json(res, 400, { error: "Bad scores" });
        return json(res, 200, { ok: true });
      }
      return json(res, 200, topScores);
    }

    if (p === "/api/library") {
      if (req.method === "POST") {
        const body = await readBody(req);
        library = Array.isArray(body.songs) ? body.songs : [];
        libraryDigits = Number(body.digits) || 0;
        libraryVersion++;
        send(remotes, "library", { version: libraryVersion });
        return json(res, 200, { ok: true, count: library.length });
      }
      // Tens of thousands of songs: send it compressed (cached per version).
      if (libraryGz?.version !== libraryVersion) {
        libraryGz = { version: libraryVersion, body: zlib.gzipSync(JSON.stringify({ version: libraryVersion, digits: libraryDigits, songs: library })) };
      }
      if (/\bgzip\b/.test(req.headers["accept-encoding"] || "")) {
        res.writeHead(200, { "Content-Type": MIME[".json"], "Content-Encoding": "gzip", "Cache-Control": "no-store" });
        return res.end(libraryGz.body);
      }
      return json(res, 200, { version: libraryVersion, digits: libraryDigits, songs: library });
    }

    if (p === "/api/info") {
      return json(res, 200, { port: PORT, addresses: lanAddresses(), remotes: remoteCount(), songFolder: !!songDir });
    }

    if (p === "/api/youtube/key") {
      if (req.method === "POST") {
        // JSON only: other web sites can't send that here without permission.
        if (!/^application\/json/i.test(req.headers["content-type"] || "")) return json(res, 400, { error: "Bad request" });
        const body = await readBody(req, 4096);
        if (!setYtKey(String(body.key || "").trim())) return json(res, 400, { error: "Bad key" });
      }
      return json(res, 200, { set: !!ytKey });
    }
    if ((p === "/api/youtube/search" || p === "/api/youtube/videos") && req.method === "GET") {
      const { status, body } = await askYouTube(p.slice("/api/youtube/".length), url.search.slice(1));
      res.writeHead(status, { "Content-Type": MIME[".json"], "Cache-Control": "no-store" });
      return res.end(body);
    }

    // Song folder on this machine.
    if (p === "/api/files") {
      if (!songDir) return json(res, 404, { error: "This server has no song folder." });
      const files = !fileList || url.searchParams.has("rescan") ? scanSongDir() : fileList;
      return json(res, 200, { name: path.basename(songDir), files });
    }
    if (p.startsWith("/media/") && (req.method === "GET" || req.method === "HEAD")) {
      if (!songDir) return json(res, 404, { error: "Not found" });
      let rel;
      try {
        rel = decodeURIComponent(p.slice("/media/".length));
      } catch {
        return json(res, 400, { error: "Bad path" });
      }
      const file = extraDir && rel.startsWith("extra/") ? safeJoin(extraDir, rel.slice(6)) : safeJoin(songDir, rel);
      if (!file) return json(res, 403, { error: "Forbidden" });
      return sendFile(req, res, file, "private, max-age=3600");
    }

    // Base song pack: the list, and single songs, sent still gzip-compressed (the browser unpacks).
    if (p === "/api/pack/index" && req.method === "GET") {
      const f = packFile("songs.idx");
      let st;
      try {
        st = f && fs.statSync(f);
      } catch {}
      if (!st) return json(res, 404, { error: "No song pack" });
      const etag = `"${st.size}-${Math.floor(st.mtimeMs)}"`;
      if (req.headers["if-none-match"] === etag) {
        res.writeHead(304, { ETag: etag });
        return res.end();
      }
      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8", "Content-Encoding": "gzip",
        "Content-Length": st.size, "Cache-Control": "no-cache", ETag: etag,
      });
      return fs.createReadStream(f).pipe(res);
    }
    if (p === "/api/pack/song" && req.method === "GET") {
      const f = packFile("songs.pack");
      const o = Number(url.searchParams.get("o")), l = Number(url.searchParams.get("l"));
      let st;
      try {
        st = f && fs.statSync(f);
      } catch {}
      if (!st) return json(res, 404, { error: "No song pack" });
      if (!Number.isSafeInteger(o) || !Number.isSafeInteger(l) || o < 0 || l <= 0 || l > 16 << 20 || o + l > st.size) {
        return json(res, 400, { error: "Bad range" });
      }
      res.writeHead(200, {
        "Content-Type": "audio/midi", "Content-Encoding": "gzip",
        "Content-Length": l, "Cache-Control": "private, max-age=86400",
      });
      return fs.createReadStream(f, { start: o, end: o + l - 1 }).pipe(res);
    }

    if (req.method === "GET" || req.method === "HEAD") return serveStatic(req, res, p);
    json(res, 405, { error: "Method not allowed" });
  } catch (e) {
    json(res, 400, { error: String(e.message || e) });
  }
});

// Watch the song folder while a screen is open; tell screens when files change.
let filesSig = null;
setInterval(() => {
  if (!songDir || !screens.size) return;
  let idx = "";
  try {
    const st = fs.statSync(packFile("songs.idx"));
    idx = `${st.size}-${st.mtimeMs}`;
  } catch {}
  const sig = JSON.stringify(scanSongDir()) + "|" + idx;
  if (filesSig !== null && filesSig !== sig) send(screens, "files", {});
  filesSig = sig;
}, 10000);

server.listen(PORT, "0.0.0.0", () => {
  console.log("\n  Web Karaoke is running\n");
  if (songDir) {
    const n = scanSongDir().filter((f) => f.path.toLowerCase().startsWith("songs/")).length;
    console.log(`  Song folder:  ${songDir}  (${n} files in songs/)`);
    if (fs.existsSync(packFile("songs.idx"))) console.log("  Base pack:    base/songs.pack");
    if (extraDir) console.log(`  Extra songs:  ${extraDir}`);
    console.log("  Any browser on this Wi-Fi can open the main screen:\n");
  } else {
    console.log("  No song folder on this server: the main screen will ask for one.\n");
  }
  console.log(`  Main screen:  http://localhost:${PORT}`);
  for (const ip of lanAddresses()) {
    if (songDir) console.log(`  Main screen:  http://${ip}:${PORT}`);
    console.log(`  Phone remote: http://${ip}:${PORT}/remote`);
  }
  console.log("\n  Press Ctrl+C to stop.\n");
});
