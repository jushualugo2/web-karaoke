// Reads the user's karaoke folder (same layout as the Android app):
//   songs/ sound/ videos/ mp3s/ bgv/<category>/ bgphoto/ assets/
// Uses the File System Access API when available (folder is remembered),
// otherwise a classic <input webkitdirectory> picker.

const SONG_EXT = ["mid", "midi", "kar", "rmi", "mp3", "m4a", "ogg", "wav", "mp4", "webm", "mkv"];
const MIDI_EXT = ["mid", "midi", "kar", "rmi"];
const VIDEO_EXT = ["mp4", "webm", "mkv", "avi", "mov", "m4v"];
const AUDIO_EXT = ["mp3", "wav", "wma", "m4a", "ogg", "flac", "aac"];
const IMAGE_EXT = ["jpg", "jpeg", "png", "webp", "gif", "bmp"];
const KNOWN_DIRS = ["songs", "sound", "videos", "mp3s", "bgv", "bgphoto", "assets"];

export const ext = (name) => (name.match(/\.([^.]+)$/)?.[1] || "").toLowerCase();
export const isMidi = (name) => MIDI_EXT.includes(ext(name));
export const isVideo = (name) => VIDEO_EXT.includes(ext(name));
const baseName = (name) => name.replace(/\.[^.]+$/, "");

// ------------------------------------------------------------ handle storage
const DB = "web-karaoke";
function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore("kv");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      try {
        const tx = open.result.transaction("kv", mode);
        const req = fn(tx.objectStore("kv"));
        tx.oncomplete = () => resolve(req?.result);
        tx.onerror = tx.onabort = () => reject(tx.error); // aborted: the storage is full
      } catch (e) {
        reject(e); // too big for this browser
      }
    };
  });
}
const saveHandle = (h) => idb("readwrite", (s) => s.put(h, "root"));
/** Small key/value store in this browser (IndexedDB works on plain http:// pages too). */
export const kvGet = (key) => idb("readonly", (s) => s.get(key));
export const kvSet = (key, value) => idb("readwrite", (s) => s.put(value, key));
const loadHandle = () => idb("readonly", (s) => s.get("root")).catch(() => null);

export const supportsFolderAccess = "showDirectoryPicker" in window;

/** Returns { handle, needsPermission } for a previously picked folder, or null. */
export async function rememberedFolder() {
  if (!supportsFolderAccess) return null;
  const handle = await loadHandle();
  if (!handle) return null;
  const perm = await handle.queryPermission({ mode: "read" });
  return { handle, needsPermission: perm !== "granted" };
}

export async function requestPermission(handle) {
  return (await handle.requestPermission({ mode: "read" })) === "granted";
}

export const rememberHandle = (h) => saveHandle(h).catch(() => {});

export async function pickFolder() {
  const handle = await window.showDirectoryPicker({ id: "karaoke-root", mode: "read" });
  await saveHandle(handle);
  return handle;
}

// ------------------------------------------------------------ scanning

/** Walks a directory handle; yields { path: "songs/a/b.kar", file: () => Promise<File> }. */
async function walkHandle(dir, prefix, out, depth) {
  if (depth > 6) return;
  for await (const [name, h] of dir.entries()) {
    if (name.startsWith(".")) continue;
    const path = prefix ? `${prefix}/${name}` : name;
    if (h.kind === "directory") await walkHandle(h, path, out, depth + 1);
    else out.push({ path, name, file: () => h.getFile() });
  }
}

/** Finds the karaoke root inside a picked folder (it may be the folder itself or a WebKaraoke child). */
async function findRootHandle(handle) {
  const names = [];
  for await (const [name, h] of handle.entries()) if (h.kind === "directory") names.push(name);
  const lower = names.map((n) => n.toLowerCase());
  if (KNOWN_DIRS.some((d) => lower.includes(d))) return handle;
  const child = names.find((n) => /karaoke/i.test(n));
  return child ? handle.getDirectoryHandle(child) : handle;
}

export async function scanHandle(handle) {
  const root = await findRootHandle(handle);
  const entries = [];
  await walkHandle(root, "", entries, 0);
  return { name: root.name, ...classify(entries) };
}

/** For <input webkitdirectory>: FileList with webkitRelativePath. */
export function scanFileList(fileList) {
  const files = [...fileList];
  // Strip leading folders until a known sub-folder name appears.
  const entries = files.map((f) => {
    const parts = (f.webkitRelativePath || f.relativePath || f.name).split("/");
    let i = parts.findIndex((p) => KNOWN_DIRS.includes(p.toLowerCase()));
    if (i < 0) i = 1;
    return { path: parts.slice(i).join("/"), name: f.name, file: async () => f };
  });
  const name = (files[0]?.webkitRelativePath || files[0]?.relativePath || "Folder").split("/")[0];
  return { name, ...classify(entries) };
}

/**
 * Song folder served by the server (e.g. a phone running Termux).
 * Returns null when the server has no folder. Entries carry a `url` for streaming.
 */
export async function scanServer(rescan = false) {
  let data;
  try {
    const r = await fetch(`api/files${rescan ? "?rescan=1" : ""}`, { cache: "no-store" });
    if (!r.ok) return null;
    data = await r.json();
  } catch {
    return null;
  }
  if (!data?.files) return null;
  const entries = data.files.map(({ path, size }) => {
    const name = path.split("/").pop();
    const url = `media/${path.split("/").map(encodeURIComponent).join("/")}`;
    return {
      path, name, size, url,
      file: async () => {
        const r = await fetch(url);
        if (!r.ok) throw new Error(`Could not load ${name} (${r.status})`);
        return new File([await r.blob()], name);
      },
    };
  });
  return { name: data.name, server: true, ...classify(entries) };
}

// ------------------------------------------------------------ classification

function classify(entries) {
  const songs = [];
  const lrc = new Map();
  const soundfonts = [];
  const videos = [];
  const mp3s = [];
  const bgv = new Map(); // category -> [entry]
  const photos = [];
  const countdown = [];
  const pack = {};

  for (const e of entries) {
    const parts = e.path.split("/");
    const top = parts[0].toLowerCase();
    const x = ext(e.name);
    if (top === "base" && parts.length === 2 && /^songs\.(idx|pack)$/i.test(e.name)) pack[x] = e;
    else if (top === "songs" || top === "extra") {
      if (x === "lrc") lrc.set(e.path.replace(/\.[^.]+$/, "").toLowerCase(), e);
      else if (SONG_EXT.includes(x)) songs.push(e);
    } else if (top === "sound" && ["sf2", "sf3", "dls"].includes(x)) soundfonts.push(e);
    else if (top === "videos" && VIDEO_EXT.includes(x)) videos.push(e);
    else if (top === "mp3s" && AUDIO_EXT.includes(x)) mp3s.push(e);
    else if (top === "bgv" && VIDEO_EXT.includes(x)) {
      const cat = parts.length > 2 ? parts[1] : "General";
      if (!bgv.has(cat)) bgv.set(cat, []);
      bgv.get(cat).push(e);
    } else if (top === "bgphoto" && IMAGE_EXT.includes(x)) photos.push(e);
    else if (top === "assets" && /^countdown_\d\.(png|jpe?g|webp|gif)$/i.test(e.name)) countdown.push(e);
  }

  const byPath = (a, b) => a.path.localeCompare(b.path, undefined, { numeric: true });
  [songs, soundfonts, videos, mp3s, photos].forEach((l) => l.sort(byPath));
  for (const l of bgv.values()) l.sort(byPath);

  return {
    songs: songs.map((e) => ({ ...e, lrc: lrc.get(e.path.replace(/\.[^.]+$/, "").toLowerCase()) || null })),
    soundfonts,
    videos,
    mp3s,
    bgv,
    photos,
    countdown: countdown.sort((a, b) => a.name.localeCompare(b.name)),
    localPack: pack.idx && pack.pack ? pack : null,
  };
}

// ------------------------------------------------------------ base song pack
// base/songs.idx: gzip text, "#wkpack\t1\t<count>\t<pack bytes>" then "number\ttitle\tartist\toffset\tlength" lines.
// base/songs.pack: every song gzip-compressed on its own, joined. Made by pack-songs.mjs.

const gunzipToText = (stream) => new Response(stream.pipeThrough(new DecompressionStream("gzip"))).text();

function parsePackIndex(text, makeFile) {
  const lines = text.split("\n");
  const head = lines[0].split("\t");
  if (head[0] !== "#wkpack") throw new Error("Not a song pack list");
  const songs = [];
  songs.digits = Number(head[4]) || 0; // number width used in the original file names
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const [n, title, artist, o, l] = line.split("\t");
    const number = Number(n);
    const name = `${n} - ${title}${artist ? ` - ${artist}` : ""}.mid`;
    songs.push({
      number, title, artist, kind: "midi", base: true,
      entry: { path: `base/${n}`, name, offset: Number(o), length: Number(l), file: () => makeFile(Number(o), Number(l), name) },
    });
  }
  return songs;
}

/** The pack on the server: the list and songs arrive gzip-encoded, the browser unpacks them. */
export async function loadServerPack() {
  let r;
  try {
    r = await fetch("api/pack/index", { cache: "no-cache" });
  } catch {
    return null;
  }
  if (!r.ok) return null;
  return parsePackIndex(await r.text(), async (o, l, name) => {
    const s = await fetch(`api/pack/song?o=${o}&l=${l}`);
    if (!s.ok) throw new Error(`Could not load ${name} (${s.status})`);
    return new File([await s.blob()], name);
  });
}

/** The pack inside a folder picked in this browser: read slices of the file and unpack here. */
export async function loadLocalPack(localPack) {
  if (!localPack || typeof DecompressionStream === "undefined") return null;
  const idx = await localPack.idx.file();
  const packFile = await localPack.pack.file();
  return parsePackIndex(await gunzipToText(idx.stream()), async (o, l, name) => {
    const blob = await new Response(packFile.slice(o, o + l).stream().pipeThrough(new DecompressionStream("gzip"))).blob();
    return new File([blob], name);
  });
}

/**
 * Builds the numbered song catalogue from file names.
 * "01234 - Title - Artist.kar", "Title - Artist.mp3", "Artist/Title.kar" ...
 * @param order "title-artist" | "artist-title"
 */
export function buildCatalogue(songEntries, order = "title-artist", baseSongs = []) {
  const list = songEntries.map((e) => {
    let s = baseName(e.name).replace(/_/g, " ").replace(/\s+/g, " ").trim();
    let number = null;
    const m = s.match(/^(\d{1,7})\s*(?:[-.)]\s*|\s+)(.+)$/);
    if (m) {
      number = Number(m[1]);
      s = m[2];
    }
    let title = s;
    let artist = "";
    const parts = s.split(/\s+-\s+/);
    if (parts.length >= 2) {
      if (order === "artist-title") {
        artist = parts[0];
        title = parts.slice(1).join(" - ");
      } else {
        title = parts[0];
        artist = parts.slice(1).join(" - ");
      }
    } else {
      const folders = e.path.split("/");
      if (folders.length > 2) artist = folders[folders.length - 2];
    }
    return { entry: e, number, title, artist, kind: isMidi(e.name) ? "midi" : isVideo(e.name) ? "video" : "audio" };
  });

  // Give un-numbered songs numbers after the highest existing one (base pack included), sorted by title.
  const used = new Set(list.filter((s) => s.number != null).map((s) => s.number));
  let maxNumber = 0;
  for (const s of used) if (s > maxNumber) maxNumber = s;
  for (const s of baseSongs) {
    used.add(s.number);
    if (s.number > maxNumber) maxNumber = s.number;
  }
  let next = maxNumber + 1;
  list
    .filter((s) => s.number == null)
    .sort((a, b) => a.title.localeCompare(b.title) || a.artist.localeCompare(b.artist))
    .forEach((s) => {
      while (used.has(next)) next++;
      s.number = next;
      used.add(next);
    });
  // Duplicate numbers: bump later ones.
  const seen = new Set();
  for (const s of list.sort((a, b) => a.number - b.number)) {
    if (seen.has(s.number)) {
      while (used.has(next)) next++;
      s.number = next;
      used.add(next);
    }
    seen.add(s.number);
  }
  // Additional songs numbered like a base song replace it.
  if (baseSongs.length) {
    const own = new Set(list.map((s) => s.number));
    for (const s of baseSongs) if (!own.has(s.number)) list.push(s);
  }
  list.sort((a, b) => a.number - b.number);
  list.forEach((s, i) => {
    s.id = i;
    s.search = `${s.number} ${s.title} ${s.artist}`.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  });
  return list;
}
