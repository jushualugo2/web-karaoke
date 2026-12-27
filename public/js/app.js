import { qrcode } from "../vendor/libs.js";
import { Engine, autoQuality, cpuBench, MELODY_LEVELS } from "./engine.js";
import { smallDevice, ownDevice, browserName, needsLightPicture } from "./device.js";
import { listen, keepPosting } from "./events.js";
import { Mic, Scorer, melodyNotes } from "./score.js";
import { Background, LyricsView } from "./stage.js";
import { SCENE_IDS } from "./scenes.js";
import { sceneTiles } from "./scene-tiles.js";
import { lyricPanel, cleanLyricValue, FONTS, LYRIC_DEFAULTS, LYRIC_RULES, LYRIC_STYLES } from "./lyric-panel.js";
import { lyricsFromMidi, lyricsFromLrc } from "./lyrics.js";
import {
  supportsFolderAccess, rememberedFolder, requestPermission, pickFolder,
  scanHandle, scanFileList, scanServer, buildCatalogue, isVideo, rememberHandle, kvGet, kvSet, loadServerPack, loadLocalPack,
} from "./library.js";

import { YouTubeResults, SavedVideos, cleanVideo, linkedVideo, selectOldLink } from "./youtube.js";
import { Turns, TopScores, packParty, readParty } from "./party.js";
import { sure } from "./sure.js";
import { Ranking } from "./ranking.js";
import { ScoreSound } from "./score-sound.js";
import { byAddress } from "./yt-player.js";

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
let padWidth = 5; // grows to the longest song number (6 digits for 100k-song packs)
const pad = (n) => String(n).padStart(padWidth, "0");
const norm = (s) => String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

// ================================================================ settings
const DEFAULTS = {
  nameOrder: "title-artist",
  soundfont: "",
  bgMode: "scene",
  scene: "stage", // built-in animated background, or "mix"
  bgCategory: "",
  cameraId: "",
  shade: 0.3,
  ...LYRIC_DEFAULTS, // the lyrics design
  melodyGuide: "off", // the sung melody as a guide: off | soft | normal | loud
  quality: "auto", // sound quality: auto | best | balanced | light
  titleCard: true,
  score: true, // score each song by listening through the microphone
  ranking: true, // the top 10 is on the screen during songs too
  countdown: true,
  fairTurns: false, // singers take turns in the reserved list
  resetKey: true,
  dockHidden: false, // control bar hidden with its Hide button
  cleanScreen: true, // no buttons at all while a phone is the remote
  volume: 0.8,
};
const settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem("wk-settings") || "{}") };
if (![...SCENE_IDS, "mix"].includes(settings.scene)) settings.scene = DEFAULTS.scene; // one that is gone (1.19: those that followed the beat)
if (typeof settings.melodyGuide === "boolean") settings.melodyGuide = settings.melodyGuide ? "normal" : "off"; // 1.12 stored on/off
// Fonts and backgrounds added in v2: move older settings onto the new defaults once.
if (!settings.v3) {
  settings.v3 = true;
  settings.outline = 0; // lyrics outline is now off by default
}
if (!settings.v2) {
  settings.v2 = true;
  if (["sans", "rounded", "mono"].includes(settings.font)) settings.font = settings.font === "rounded" ? "bubbly" : "party";
}
if (!settings.v4) {
  // 1.13: text effects replace the plain outline number; fonts that phones don't have are gone
  settings.v4 = true;
  const old = JSON.parse(localStorage.getItem("wk-settings") || "{}").outline;
  settings.textFx = old > 0 ? "outline" : "shadow";
  settings.outline = old > 0 ? Math.max(1, old) : LYRIC_DEFAULTS.outline;
  if (settings.font === "sans") settings.font = "clean";
  if (settings.font === "condensed") settings.font = "poster";
  delete settings.bold;
  delete settings.photoSec;
}
const keepSettings = () => localStorage.setItem("wk-settings", JSON.stringify(settings));
keepSettings(); // keep one-time setting changes above
function saveSettings() {
  keepSettings();
  shareSettings();
}

// ================================================================ state
const engine = new Engine($("#songVideo"), $("#ytBox"));
engine.melody = settings.melodyGuide;
if (new URLSearchParams(location.search).has("debug")) window.wk = { engine, get bg() { return bg; }, get lyrics() { return lyricsView; } }; // for testing from the console
const bg = new Background();
const lyricsView = new LyricsView($("#lyrics"), $("#countdown"));
let lib = null; // scan result
let catalogue = []; // numbered songs
let byNumber = new Map();
const queue = [];
let now = null; // { song, lyrics, startedAt }
let mediaUrl = null;
let playToken = 0;
let fullscreenOn = !!window.Android; // the Android app opens the screen full screen

bg.onError = (m) => toast(m, true);
engine.setVolume(settings.volume);

// ================================================================ toast / busy
let toastTimer;
function toast(msg, isError = false, ms = isError ? 5000 : 2800) {
  if (booting) { // nobody would see it now
    if (!bootToast?.[1]) bootToast = [msg, isError];
    return;
  }
  const el = $("#toast");
  el.textContent = msg;
  el.classList.toggle("error", isError);
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), ms);
}
function busy(msg) {
  if (booting) return msg && bootSay(msg, bootPart + 0.08);
  $("#busy").hidden = !msg;
  if (msg) $("#busy span").textContent = msg;
}

// ================================================================ loading screen
// It is in the page itself, so it shows before this program has even arrived. It goes away when the
// songs and the sound are ready, or when there is something to do or to see before that.
const BOOT_MIN_MS = 1200; // no flash on a fast device
const BOOT_WAIT_MS = 15000; // after this, a button to go on without the sound
var booting = true, bootPart = 0.05, bootToast = null; // var: toast() may come first
function bootSay(text, part, note) {
  if (!booting) return;
  bootPart = Math.max(bootPart, Math.min(1, part));
  $("#boot .bt-say").textContent = text;
  $("#boot .bt-note").textContent = note || "This screen can't be used yet.";
  $("#boot .bt-bar i").style.transform = `scaleX(${bootPart})`;
}
function bootDone(atOnce = false) {
  if (!booting) return;
  const el = $("#boot");
  bootSay("", 1, " ");
  $(".bt-title", el).textContent = "Ready!";
  $(".bt-btn", el).hidden = true;
  booting = false;
  setTimeout(() => {
    el.classList.add("off");
    setTimeout(() => el.remove(), 450);
    if (bootToast) toast(...bootToast);
  }, atOnce ? 0 : Math.max(500, BOOT_MIN_MS - performance.now()));
}
function bindBoot() {
  const btn = $("#boot .bt-btn");
  $("#boot .bt-title").textContent = "Getting ready, please wait…"; // it may have said that the player didn't arrive
  btn.hidden = true;
  btn.textContent = "Use it now";
  btn.onclick = () => {
    bootToast = null;
    bootDone(true);
    if (!engine.hasSoundfont) setTimeout(() => toast("The sound is still loading. Songs start when it's ready."), 50);
  };
  setTimeout(() => {
    if (!booting) return;
    btn.hidden = false;
    btn.focus();
  }, BOOT_WAIT_MS);
}

// ================================================================ settings UI
let lightPicture = null; // chosen when the page opens, and again when it turns out that this screen can't keep up
function applySettings() {
  const r = document.documentElement.style;
  // height-based, but never so big that a portrait screen fits only a word per row
  r.setProperty("--ly-size", `min(${settings.fontSize}vh, ${settings.fontSize * 1.1}vw)`);
  r.setProperty("--ly-size-n", settings.fontSize);
  r.setProperty("--ly-font", (FONTS[settings.font] || FONTS.party).css);
  r.setProperty("--ly-base", settings.colorBase);
  r.setProperty("--ly-sung", settings.colorSung);
  r.setProperty("--ly-outline", `${settings.outline}px`);
  r.setProperty("--ly-gap", settings.lineGap);
  r.setProperty("--ly-letter", `${settings.letterGap}em`);
  engine.setQuality(settings.quality);
  const qName = settings.quality === "auto" ? autoQuality() : settings.quality;
  $("#qualityValue").textContent = settings.quality === "auto" ? `now: ${qName}` : "";
  bg.scenes.light = qName === "light"; // lighter background animation too
  lightPicture ??= needsLightPicture();
  bg.scenes.startAt(lightPicture && qName !== "light" ? 1 : 0);
  document.body.classList.toggle("lite", lightPicture || qName === "light"); // and no blur or decoration: they cost a slow phone the most
  r.setProperty("--ly-side", settings.sideMargin);
  const look = `align-${settings.lineAlign} fx-${settings.textFx} box-${settings.lyricBox}`;
  $("#lyricPreview").className = `lyric-preview ${look}`;
  r.setProperty("--shade", settings.shade);
  const lyr = $("#lyrics");
  lyr.className = `pos-${settings.position} ${look}`;
  document.body.classList.toggle("ly-top", settings.position === "top");
  lyricsView.setUppercase(settings.upper);
  $$(".lyric-preview .lyric-line").forEach((l) => l.classList.toggle("upper", settings.upper));
  lyricsView.countdownEnabled = settings.countdown;
  $("#rowBgCat").hidden = settings.bgMode !== "video";
  $("#rowScene").hidden = settings.bgMode !== "scene";
  $("#rowCamera").hidden = settings.bgMode !== "camera";
  syncLyricPanel?.(settings);
  showScene?.(settings.scene);
  applyBackground();
  placeRanking(true);
}
let syncLyricPanel = null;

// ---------------------------------------------------------------- settings on the server
// The phone or computer that runs the app keeps the settings, so every karaoke screen looks the same,
// and its remote can change them all. These few belong to the device that shows the screen:
const OWN_SETTINGS = ["quality", "cameraId", "dockHidden", "volume"];
let shareTimer;
function shareSettings() {
  if (!remote.available) return;
  clearTimeout(shareTimer);
  shareTimer = setTimeout(sendSettings, 300);
}
function sendSettings() {
  const s = {};
  for (const k of Object.keys(DEFAULTS)) if (!OWN_SETTINGS.includes(k)) s[k] = settings[k];
  if (s.bgMode === "camera") delete s.bgMode; // another screen may have none
  postJson("api/settings", s).catch(() => {});
}
async function loadSettings() {
  if (location.protocol === "file:") return;
  const late = new AbortController();
  setTimeout(() => late.abort(), 3000);
  const r = await fetch("api/settings", { cache: "no-store", signal: late.signal });
  if (!r.ok) return;
  const saved = await r.json();
  // The first time: how the device that runs the app looks now is how every screen will look.
  if (!Object.keys(saved).length) return Mic.possible && sendSettings();
  for (const k of Object.keys(DEFAULTS)) {
    const v = OWN_SETTINGS.includes(k) || !(k in saved) ? undefined : cleanSetting(k, saved[k]);
    if (v !== undefined) settings[k] = v;
  }
  keepSettings();
  engine.setMelody(settings.melodyGuide);
  showSettings();
}

const oneOf = (list) => (v) => (list.includes(v) ? v : undefined);
const text = (v) => (typeof v === "string" && v.length < 300 ? v : undefined);
const SETTING_RULES = {
  bgMode: oneOf(["scene", "video", "photo", "none"]), scene: oneOf([...SCENE_IDS, "mix"]), bgCategory: text,
  shade: (v) => (Number.isFinite(Number(v)) ? Math.min(0.8, Math.max(0, Number(v))) : undefined),
  soundfont: text, quality: oneOf(["auto", "best", "balanced", "light"]), melodyGuide: oneOf(MELODY_LEVELS),
  nameOrder: oneOf(["title-artist", "artist-title"]),
  titleCard: Boolean, score: Boolean, ranking: Boolean, countdown: Boolean, fairTurns: Boolean, resetKey: Boolean, cleanScreen: Boolean,
};
/** The value made safe, or undefined if it isn't allowed. */
function cleanSetting(key, v) {
  if (Object.keys(LYRIC_RULES).includes(key)) return cleanLyricValue(key, v);
  return Object.keys(SETTING_RULES).includes(key) ? SETTING_RULES[key](v) : undefined;
}

/** One change from the remote of the phone that runs the app. */
function setSetting(key, value) {
  const v = cleanSetting(key, value);
  if (v === undefined) return;
  settings[key] = v;
  saveSettings();
  showSettings();
  if (key === "score") scoreChanged();
  if (key === "cleanScreen") cleanUp();
  if (key === "fairTurns") arrange(), renderQueue();
  if (key === "soundfont" && lib) updateSoundfontList();
  if (key === "nameOrder" && lib) buildLibrary(), publishLibrary();
  publishState();
}
const settingInputs = []; // each shows its setting in the Settings panel
function showSettings() {
  settingInputs.forEach((show) => show());
  applySettings();
}

function applyBackground() {
  if (!lib) return bg.configure({ mode: settings.bgMode, scene: settings.scene, cameraId: settings.cameraId });
  let videos = [];
  if (settings.bgCategory && lib.bgv.has(settings.bgCategory)) videos = lib.bgv.get(settings.bgCategory);
  else videos = [...lib.bgv.values()].flat();
  if (bg._videoKey !== `${settings.bgCategory}|${videos.length}`) {
    bg._videoKey = `${settings.bgCategory}|${videos.length}`;
    bg._videoList = videos;
  }
  bg.configure({
    mode: settings.bgMode,
    videos: bg._videoList,
    photos: lib.photos,
    cameraId: settings.cameraId,
    scene: settings.scene,
  });
}

function lyricSettings() {
  const o = {};
  for (const k of Object.keys(LYRIC_RULES)) o[k] = settings[k];
  return o;
}
/** One change to the lyrics design, from Settings or the phone remote. */
let refitLater;
function setLyricSetting(key, value) {
  if (key === "style") {
    const { name, ...look } = LYRIC_STYLES[value] || {};
    if (!name) return;
    Object.assign(settings, look);
  } else if (key === "reset") Object.assign(settings, LYRIC_DEFAULTS);
  else {
    const v = cleanLyricValue(key, value);
    if (v === undefined) return;
    settings[key] = v;
  }
  saveSettings();
  applySettings();
  clearTimeout(refitLater);
  refitLater = setTimeout(() => lyricsView.refit(), 120); // the lines may break elsewhere now
  publishState();
}

/** The pictures of the animated backgrounds are drawn when that page of Settings opens. */
let showScene = null;
function buildSceneTiles() {
  if (showScene) return;
  showScene = sceneTiles($("#sceneTiles"), (id) => setSetting("scene", id));
  showScene(settings.scene);
}

function bindSettings() {
  const bind = (id, key, { type = "value", num = false, after } = {}) => {
    const el = $(id);
    const show = () => {
      el[type === "checked" ? "checked" : "value"] = settings[key];
      if (el.selectedIndex === -1) el.selectedIndex = 0; // e.g. a video folder that is gone
    };
    show();
    settingInputs.push(show);
    el.addEventListener(type === "checked" ? "change" : "input", () => {
      let v = type === "checked" ? el.checked : el.value;
      if (num) v = Number(v);
      settings[key] = v;
      saveSettings();
      applySettings();
      after?.(v);
      publishState();
    });
  };
  bind("#setNameOrder", "nameOrder", { after: () => lib && buildLibrary() });
  bind("#setBgMode", "bgMode", { after: (v) => v === "camera" && listCameras() });
  bind("#setBgCategory", "bgCategory");
  bind("#setCamera", "cameraId");
  bind("#setShade", "shade", { num: true });
  bind("#setQuality", "quality");
  syncLyricPanel = lyricPanel($("#lyricControls"), setLyricSetting);
  $$("[data-set-tab]").forEach((b) => b.addEventListener("click", () => {
    $$("[data-set-tab]").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
    $$("[data-set-page]").forEach((p) => (p.hidden = p.dataset.setPage !== b.dataset.setTab));
    if (b.dataset.setTab === "bg") buildSceneTiles();
  }));
  // A file can't be opened inside the Android app, and its folder is chosen on the app's first page.
  $("#rowSfFile").hidden = $("#setPickFolder").hidden = !!window.Android;
  bind("#setTitleCard", "titleCard", { type: "checked" });
  bind("#setScore", "score", { type: "checked", after: scoreChanged });
  bind("#setRanking", "ranking", { type: "checked" });
  if (!Mic.possible) $("#setScoreHow").textContent = "Heard by the phone or computer that runs the app, with its Remote open";
  bind("#setClean", "cleanScreen", { type: "checked", after: () => cleanUp() });
  bind("#setCountdown", "countdown", { type: "checked" });
  const keep = $("#setKeepKey");
  settingInputs.push(() => (keep.checked = !settings.resetKey));
  settingInputs[settingInputs.length - 1]();
  keep.addEventListener("change", () => { settings.resetKey = !keep.checked; saveSettings(); publishState(); });

  $("#setSoundfont").addEventListener("change", async (e) => {
    const entry = lib?.soundfonts.find((s) => s.path === e.target.value);
    if (!entry) return;
    settings.soundfont = entry.path;
    saveSettings();
    await loadSoundfontEntry(entry);
  });
  $("#setSoundfontFile").addEventListener("change", async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    await loadSoundfontFile(f, f.name);
  });
  $("#setPickFolder").addEventListener("click", chooseFolder);
  $("#setRescan").addEventListener("click", () => rescan());

  // Lyric preview: two lines, so size and line spacing both show.
  const [first, second] = $$(".lyric-preview .lyric-line");
  first.innerHTML = ["Sing ", "a", "long ", "with ", "me"]
    .map((w, i) => `<span class="syl" style="--p:${i < 2 ? 100 : i === 2 ? 55 : 0}%">${w}<s>${w}</s></span>`)
    .join("");
  second.innerHTML = ["Next ", "line ", "here"].map((w) => `<span class="syl">${w}<s>${w}</s></span>`).join("");
}

async function listCameras() {
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
    const sel = $("#setCamera");
    sel.innerHTML = '<option value="">Default</option>' +
      devs.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || `Camera ${i + 1}`)}</option>`).join("");
    sel.value = settings.cameraId;
  } catch { /* no permission yet */ }
}

// ================================================================ folder / library
async function chooseFolder() {
  if (!supportsFolderAccess) {
    $("#setupFallback input").click();
    return;
  }
  try {
    const handle = await pickFolder();
    await loadFromHandle(handle);
  } catch (e) {
    if (e.name !== "AbortError") toast(`Could not open folder: ${e.message}`, true);
  }
}

let currentHandle = null;
async function loadFromHandle(handle) {
  currentHandle = handle;
  busy("Reading your karaoke folder…");
  try {
    lib = await scanHandle(handle);
    await afterScan();
  } finally {
    busy(null);
  }
}

async function loadFromServer(rescanFolder = false) {
  busy("Reading the song folder on the server…");
  try {
    const found = await scanServer(rescanFolder);
    if (!found) return false;
    currentHandle = null;
    lib = found;
    await afterScan();
    return true;
  } finally {
    busy(null);
  }
}

async function rescan() {
  if (lib?.server) return loadFromServer(true);
  if (currentHandle) return loadFromHandle(currentHandle);
  toast("Choose the folder again to rescan.");
  chooseFolder();
}

async function afterScan() {
  $("#setup").hidden = true;
  bg.reset();
  // Base song pack (base/songs.idx + songs.pack), if the folder has one.
  lib.base = null;
  try {
    busy("Loading the base song list…");
    lib.base = lib.server ? await loadServerPack() : await loadLocalPack(lib.localPack);
  } catch (e) {
    toast(`Could not read the base songs: ${e.message}`, true);
  } finally {
    busy(null);
  }
  buildLibrary();
  const s = lib;
  folderStats();

  updateSoundfontList();

  // Background categories
  const cats = [...s.bgv.keys()];
  $("#setBgCategory").innerHTML = '<option value="">All categories</option>' +
    cats.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
  $("#setBgCategory").value = cats.includes(settings.bgCategory) ? settings.bgCategory : "";

  // Countdown images
  lyricsView.countdownImages = [];
  for (const e of s.countdown) lyricsView.countdownImages.push(e.url || URL.createObjectURL(await e.file()));

  applySettings();
  renderMedia();
  publishLibrary();
  updateIdle();
  toast(`Loaded ${catalogue.length.toLocaleString()} songs`);
  restoreParty();
}

function folderStats() {
  const s = lib;
  $("#setFolderName").textContent = s.server ? `${s.name} (on the server)` : s.name;
  $("#setFolderStats").textContent =
    `${catalogue.length.toLocaleString()} songs${s.base ? ` (${s.base.length.toLocaleString()} base)` : ""} · ${s.soundfonts.length} soundfonts · ` +
    `${[...s.bgv.values()].flat().length} background videos · ${s.photos.length} photos · ${s.videos.length} videos · ${s.mp3s.length} music files`;
}

function updateSoundfontList() {
  const s = lib;
  $("#setSoundfont").innerHTML = s.soundfonts.length
    ? s.soundfonts.map((f) => `<option value="${esc(f.path)}">${esc(f.name)}</option>`).join("")
    : '<option value="">(none in sound/ folder)</option>';
  const sf = s.soundfonts.find((f) => f.path === settings.soundfont) || s.soundfonts[0];
  if (sf) {
    $("#setSoundfont").value = sf.path;
    if (engine.soundfontName !== sf.path && !(soundfontLoading && soundfontLoadingPath === sf.path)) loadSoundfontEntry(sf);
  } else if (!engine.hasSoundfont) {
    $("#setSoundfontStatus").textContent = "No soundfont loaded. MIDI/KAR songs need an .sf2 file in the sound/ folder.";
  }
}

/** Files changed on the server (new songs, soundfonts…): update quietly, without stopping the song. */
let refreshing = false;
async function refreshLibrary() {
  if (!lib?.server || refreshing) return;
  refreshing = true;
  try {
    const found = await scanServer(false);
    if (!found) return;
    const base = (await loadServerPack().catch(() => null)) || null;
    const bgKey = (l) => `${[...l.bgv.values()].flat().length}|${l.photos.length}`;
    const bgChanged = bgKey(found) !== bgKey(lib);
    const before = catalogue.length;
    found.base = base;
    lib = found;
    buildLibrary();
    folderStats();
    updateSoundfontList();
    renderMedia();
    if (bgChanged) {
      const cats = [...lib.bgv.keys()];
      $("#setBgCategory").innerHTML = '<option value="">All categories</option>' + cats.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
      $("#setBgCategory").value = cats.includes(settings.bgCategory) ? settings.bgCategory : "";
      applyBackground();
    }
    publishLibrary();
    const diff = catalogue.length - before;
    toast(diff ? `Library updated: ${diff > 0 ? "+" : ""}${diff} songs` : "Library updated");
  } finally {
    refreshing = false;
  }
}

function buildLibrary() {
  catalogue = buildCatalogue(lib.songs, settings.nameOrder, lib.base || []);
  byNumber = new Map(catalogue.map((s) => [s.number, s]));
  padWidth = Math.max(5, lib.base?.digits || 0, String(catalogue.length ? catalogue[catalogue.length - 1].number : 0).length);
  runSearch();
}

let soundfontLoading = null; // promise while a soundfont is downloading/loading
let soundfontLoadingPath = null;
let soundfontError = ""; // why the last one didn't load
function soundfontFailed(e, what) {
  soundfontError = /allocation|out of memory/i.test(e.message) ? "not enough free memory on this device" : e.message;
  $("#setSoundfontStatus").textContent = `${what}: ${soundfontError}`;
  toast(`Soundfont error: ${soundfontError}`, true);
}
function loadSoundfontEntry(entry) {
  const p = loadSoundfontEntryNow(entry).finally(() => {
    if (soundfontLoading === p) soundfontLoading = soundfontLoadingPath = null;
  });
  soundfontLoading = p;
  soundfontLoadingPath = entry.path;
  return p;
}

// Soundfonts saved in this browser: the most recent ones, up to SF_CACHE_MB in total.
const SF_CACHE_MB = 400;
async function saveSoundfontCache(path, key, buffer) {
  try {
    kvSet("soundfont", null).catch(() => {}); // single-copy cache of older versions
    let list = (await kvGet("sf-list").catch(() => null)) || [];
    list = list.filter((x) => x.path !== path);
    list.unshift({ path, size: buffer.byteLength });
    let total = 0;
    const keep = [];
    for (const x of list) {
      total += x.size;
      if (keep.length && total > SF_CACHE_MB * 1048576) await kvSet(`sf:${x.path}`, null).catch(() => {});
      else keep.push(x);
    }
    await kvSet("sf-list", keep);
    await kvSet(`sf:${path}`, { key, buffer });
  } catch { /* storage full: just not saved */ }
}
async function touchSoundfontCache(path, size) {
  const list = ((await kvGet("sf-list").catch(() => null)) || []).filter((x) => x.path !== path);
  list.unshift({ path, size });
  kvSet("sf-list", list).catch(() => {});
}

/** Downloads with progress into one ArrayBuffer: a TV has no memory for a soundfont twice. */
async function download(url, size, onProgress) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Download failed (${r.status})`);
  const total = Number(r.headers.get("content-length")) || size || 0;
  const reader = r.body.getReader();
  let out = new Uint8Array(total || 1048576);
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.length > out.length) { // longer than announced
      const more = new Uint8Array(Math.max(got + value.length, out.length * 2));
      more.set(out);
      out = more;
    }
    out.set(value, got);
    got += value.length;
    onProgress(got, total);
  }
  if (total && got < total) throw new Error("the download stopped halfway");
  return got === out.length ? out.buffer : out.buffer.slice(0, got);
}

/** Only the index of the soundfont; every song then brings its instruments. False: not possible with this one. */
async function loadSoundfontLite(entry) {
  bootSay("Loading the sound…", 0.6);
  try {
    await engine.loadSoundfontLite(entry.url, entry.path);
  } catch (e) {
    console.warn("Light soundfont failed", e);
    return false;
  }
  soundfontError = "";
  if (/^Soundfont error/.test(bootToast?.[0])) bootToast = null; // it plays after all
  $("#setSoundfontStatus").textContent = `Using ${entry.name}. To save memory on this screen, each song loads its own instruments.`;
  return true;
}

async function loadSoundfontEntryNow(entry) {
  if (!entry.url) return loadSoundfontFile(await entry.file(), entry.path);
  if (smallDevice && (await loadSoundfontLite(entry))) return;
  await loadSoundfontWhole(entry);
  if (engine.soundfontName !== entry.path && !smallDevice) await loadSoundfontLite(entry); // not enough memory?
}

async function loadSoundfontWhole(entry) {
  const status = $("#setSoundfontStatus");

  // The server is this same device (the phone's own screen): read it straight from
  // storage, no Wi-Fi involved and no second copy in the browser.
  const mb = (entry.size / 1048576).toFixed(0);
  if (ownDevice) {
    let buffer;
    try {
      buffer = await download(entry.url, entry.size, (got, total) => {
        const pct = Math.min(100, Math.floor((got / (total || entry.size || 1)) * 100));
        status.textContent = `Loading ${entry.name} from this device… ${pct}% of ${mb} MB`;
        bootSay(`Loading the sound… ${pct}%`, 0.3 + pct * 0.006);
      });
    } catch (e) {
      soundfontFailed(e, `Could not read ${entry.name}`);
      return;
    }
    kvSet("soundfont", null).catch(() => {}); // drop a copy an older version saved
    return loadSoundfontBuffer(buffer, entry.name, entry.path);
  }

  // From another device (e.g. the phone, seen from a TV): use the copy saved in this
  // browser if it is the same file, so a soundfont crosses the Wi-Fi only once.
  const key = `${entry.path}|${entry.size}`;
  let buffer = null;
  try {
    const cached = await kvGet(`sf:${entry.path}`);
    if (cached?.key === key && cached.buffer?.byteLength) buffer = cached.buffer;
  } catch { /* no cache */ }
  if (buffer) touchSoundfontCache(entry.path, buffer.byteLength);
  if (!buffer) {
    try {
      buffer = await download(entry.url, entry.size, (got, total) => {
        const pct = Math.min(100, Math.floor((got / (total || entry.size || 1)) * 100));
        status.textContent = `Downloading ${entry.name} from the server over Wi-Fi… ${pct}% of ${mb} MB (only the first time)`;
        bootSay(`Loading the sound… ${pct}%${mb > 0 ? ` of\u00a0${mb}\u00a0MB` : ""}`, 0.3 + pct * 0.006, "This is only slow the first time on this screen.");
      });
    } catch (e) {
      soundfontFailed(e, `Could not download ${entry.name}`);
      return;
    }
    // Saved before loading: the synth may take over (detach) the buffer.
    status.textContent = `Saving ${entry.name} in this browser…`;
    await saveSoundfontCache(entry.path, key, buffer);
  }
  await loadSoundfontBuffer(buffer, entry.name, entry.path);
}

async function loadSoundfontFile(file, name) {
  await loadSoundfontBuffer(await file.arrayBuffer(), file.name, name);
}

async function loadSoundfontBuffer(buffer, label, name) {
  const status = $("#setSoundfontStatus");
  status.textContent = `Loading ${label} (${(buffer.byteLength / 1048576).toFixed(1)} MB)…`;
  bootSay("Preparing the instruments…", 0.93);
  try {
    await engine.loadSoundfont(buffer, name);
    status.textContent = `Using ${label}`;
  } catch (e) {
    soundfontFailed(e, `Could not load ${label}`);
  }
}

function showSetup() {
  $("#setup").hidden = linkOnly;
  bootDone(true);
}

async function initFolder() {
  bindSetup();
  // A server with its own song folder (e.g. a phone) wins over a local folder.
  if (await loadFromServer().catch(() => false)) return;
  if (window.Android) {
    // Inside the Android app the songs come from the phone's WebKaraoke folder.
    $(".setup-card p").textContent = "No songs found on this device yet.";
    $(".setup-actions").innerHTML = '<button class="primary" onclick="history.back()">Set up the song folder</button>';
    $("#setupNote").textContent = "Go back, allow file access, and put your songs in the WebKaraoke folder.";
    showSetup();
    return;
  }
  if (!supportsFolderAccess) {
    $("#setupPick").hidden = true;
    $("#setupFallback").hidden = false;
    $("#setupNote").textContent = "This browser can't remember folders, so you'll choose it each visit. Chrome or Edge remember it.";
    showSetup();
    return;
  }
  const saved = await rememberedFolder().catch(() => null);
  if (saved && !saved.needsPermission) {
    try {
      await loadFromHandle(saved.handle);
      return;
    } catch { /* folder moved */ }
  }
  if (saved) {
    const btn = $("#setupReconnect");
    btn.hidden = false;
    $("span", btn).textContent = saved.handle.name;
    $("#setupPick").textContent = "Choose another folder";
    $("#setupPick").classList.remove("primary");
    btn.onclick = async () => {
      if (await requestPermission(saved.handle)) loadFromHandle(saved.handle).catch((e) => toast(e.message, true));
    };
  }
  showSetup();
  (saved ? $("#setupReconnect") : $("#setupPick")).focus();
}

function bindSetup() {
  $("#setupPick").addEventListener("click", chooseFolder);
  $("#setupFallback input").addEventListener("change", async (e) => {
    if (!e.target.files.length) return;
    busy("Reading your karaoke folder…");
    try {
      lib = scanFileList(e.target.files);
      await afterScan();
    } finally {
      busy(null);
    }
  });
}

/** Loads a folder from File objects carrying webkitRelativePath or relativePath. */
async function loadFiles(files) {
  busy("Reading your karaoke folder…");
  try {
    currentHandle = null;
    lib = scanFileList(files);
    await afterScan();
  } finally {
    busy(null);
  }
}

function bindDrop() {
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", async (e) => {
    e.preventDefault();
    const item = [...e.dataTransfer.items].find((i) => i.kind === "file");
    if (!item?.getAsFileSystemHandle) return toast("Drop a folder here in Chrome or Edge, or use Choose folder.", true);
    const handle = await item.getAsFileSystemHandle();
    if (handle?.kind !== "directory") return toast("Drop your karaoke folder, not a single file.", true);
    await rememberHandle(handle);
    loadFromHandle(handle).catch((err) => toast(err.message, true));
  });
}

// ================================================================ song search list

let results = [];
let sel = 0;
const listEl = $("#songList");
let ROW_H = 56;
// Rows get a second line for their buttons when the list is narrow.
const rowHeight = () => (listEl.clientWidth && listEl.clientWidth <= 400 ? 92 : 56);
new ResizeObserver(() => {
  const h = rowHeight();
  listEl.classList.toggle("narrow", h > 56);
  if (h !== ROW_H) { ROW_H = h; if (typeof runSearch === "function") runSearch(); }
}).observe(listEl);
const spacer = $(".vlist-spacer", listEl);

function runSearch() {
  const q = norm($("#search").value.trim());
  if (!q) results = catalogue;
  else if (/^\d+$/.test(q)) {
    const exact = byNumber.get(Number(q));
    results = catalogue.filter((s) => String(s.number).startsWith(q) || pad(s.number).startsWith(q));
    const hit = new Set(results);
    results = results.concat(catalogue.filter((s) => !hit.has(s) && s.search.includes(q)));
    if (exact) results = [exact, ...results.filter((s) => s !== exact)];
  } else {
    const tokens = q.split(/\s+/);
    results = catalogue.filter((s) => tokens.every((t) => s.search.includes(t)));
    const starts = (s) => (norm(s.title).startsWith(q) ? 0 : 1);
    results = results.map((s, i) => [starts(s), i, s]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
  }
  sel = 0;
  spacer.style.height = `${results.length * ROW_H}px`;
  listEl.scrollTop = 0;
  $("#songCount").textContent = `${results.length.toLocaleString()} song${results.length === 1 ? "" : "s"}`;
  const empty = $("#songEmpty");
  empty.hidden = results.length > 0;
  listEl.classList.toggle("none", !results.length);
  empty.textContent = catalogue.length ? "No songs match your search." : "No songs found. Put .kar, .mid or .mp3 files in the songs/ folder.";
  if (catalogue.length && /[^\d\s]/.test(q)) empty.insertAdjacentHTML("beforeend", '<br><button type="button" class="yt-try">Search YouTube</button>');
  renderRows(true);
}

let lastRange = "";
function renderRows(force = false) {
  const top = listEl.scrollTop;
  const h = listEl.clientHeight || 600;
  const first = Math.max(0, Math.floor(top / ROW_H) - 5);
  const last = Math.min(results.length, Math.ceil((top + h) / ROW_H) + 5);
  const key = `${first}-${last}-${sel}`;
  if (!force && key === lastRange) return;
  lastRange = key;
  let html = "";
  for (let i = first; i < last; i++) {
    const s = results[i];
    html +=
      `<div class="vrow${i === sel ? " sel" : ""}" style="top:${i * ROW_H}px" data-i="${i}" role="option" aria-selected="${i === sel}">` +
      `<span class="num">${pad(s.number)}</span>` +
      `<div class="meta"><div class="t">${esc(s.title)}</div><div class="a">${esc(s.artist)}${s.singer ? ` <span class="singer">🎤 ${esc(s.singer)}</span>` : ""}</div></div>` +
      (s.kind !== "midi" ? `<span class="kind">${s.kind === "video" ? "video" : "mp3"}</span>` : "") +
      `<div class="row-btns"><button class="res" data-do="reserve" tabindex="-1" title="Reserve (Enter)">RES</button>` +
      `<button data-do="prio" tabindex="-1" title="1st Reserve: before the others (P)">1ST RES</button>` +
      `<button data-do="now" tabindex="-1" title="Play now">▶</button></div></div>`;
  }
  spacer.innerHTML = html;
}

function moveSel(delta) {
  if (!results.length) return;
  sel = Math.max(0, Math.min(results.length - 1, sel + delta));
  const y = sel * ROW_H;
  if (y < listEl.scrollTop) listEl.scrollTop = y;
  else if (y + ROW_H > listEl.scrollTop + listEl.clientHeight) listEl.scrollTop = y + ROW_H - listEl.clientHeight;
  renderRows(true);
}

// ---------------------------------------------------------------- YouTube tab
let songTab = "mine"; // mine | youtube
const videos = new SavedVideos("wk-youtube");
const ytResults = new YouTubeResults($("#ytResults"), {
  toast,
  focusSearch: () => $("#search").focus(),
  warning: byAddress ? "YouTube blocks many videos on this device. More of them play on the main phone or computer." : "",
  saved: () => videos.list,
  clear: () => { videos.clear(); ytResults.home(); publishState(); },
  row: () => `<div class="row-btns"><button data-do="fav" class="fav">☆</button><button class="res" data-do="reserve" title="Reserve">RES</button>` +
    `<button data-do="prio" title="1st Reserve: before the others">1ST RES</button><button data-do="now" title="Play now">▶</button></div>`,
});

/** A YouTube video as a song for the queue. */
const youtubeSong = (v) => ({ kind: "youtube", video: v.id, number: null, title: v.title, artist: v.by, sec: v.sec, entry: null });

function setSongTab(tab) {
  songTab = tab;
  const yt = tab === "youtube";
  $$("[data-song-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.songTab === tab)));
  $("#songsMine").hidden = yt;
  $("#ytResults").hidden = $("#ytSearch").hidden = !yt;
  $("#songCount").hidden = yt;
  $("#search").placeholder = yt ? "Song name or link…" : "Search number, title or artist…";
  if (!yt) return runSearch();
  const q = $("#search").value.trim();
  if (/[^\d\s]/.test(q)) ytResults.search(q); // already typed: look for it (but a song number means nothing there)
  else ytResults.open();
}

function starVideo(v, on) {
  videos.star(v, on);
  toast(on ? "★ Added to favorites" : "Removed from favorites");
  ytResults.refresh();
  publishState();
}

/** A YouTube link shared to the Android app (or in the address: #link=…): shows it, ready to reserve. */
let linkOnly = false; // came for a YouTube song: the "no songs" page would be in the way
window.onSharedLink = (text) => {
  linkOnly = true;
  bootDone(true); // YouTube needs none of what is still loading
  $("#setup").hidden = true;
  if (openName !== "songs") openPanel("songs");
  $("#search").value = text;
  $("#search").blur(); // no keyboard over the song
  setSongTab("youtube");
};

function bindYouTube() {
  $$("[data-song-tab]").forEach((b) => b.addEventListener("click", () => setSongTab(b.dataset.songTab)));
  $("#ytSearch").addEventListener("click", () => ytResults.search($("#search").value));
  $("#ytResults").addEventListener("click", (e) => {
    const act = e.target.closest("[data-do]")?.dataset.do;
    const v = act && ytResults.list[Number(e.target.closest("[data-yt]").dataset.yt)];
    if (!v) return;
    if (act === "fav") starVideo(v, !videos.list.some((x) => x.id === v.id && x.fav));
    else if (act === "now") playNow(youtubeSong(v));
    else reserve(youtubeSong(v), act === "prio");
  });
  $("#songEmpty").addEventListener("click", (e) => { if (e.target.closest("button")) setSongTab("youtube"); });

  engine.yt.onChange = () => { // started, or paused inside the video itself
    if (now?.song.kind === "youtube" && !now.saved && engine.yt.playing) {
      now.saved = true; // it really plays here: remember it
      videos.used({ id: now.song.video, title: now.song.title, by: now.song.artist, sec: now.song.sec });
      ytResults.refresh();
    }
    updateHud();
    publishState();
  };
  videos.freshen().then(() => ytResults.refresh());
  engine.yt.onBlocked = () => toast("Press ▶ to start the video.", true); // this browser wants a tap before any sound
  engine.yt.onError = (e) => songFailed(e, playToken);
}

function bindSongList() {
  let t;
  selectOldLink($("#search"));
  $("#search").addEventListener("input", (e) => {
    // A pasted YouTube link opens by itself, from either tab.
    if (linkedVideo(e.target.value)?.id) {
      if (songTab === "youtube") ytResults.search(e.target.value);
      else setSongTab("youtube");
      return;
    }
    if (songTab === "youtube") { // words only when asked: Google allows about 100 searches a day
      if (!e.target.value) ytResults.home();
      return;
    }
    clearTimeout(t);
    t = setTimeout(runSearch, 90);
  });
  $("#search").addEventListener("keydown", (e) => {
    if (songTab === "youtube") {
      if (e.key === "Enter") {
        e.preventDefault();
        ytResults.search(e.target.value);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        $("#ytResults button, #ytResults input")?.focus();
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      listEl.focus();
    } else if (e.key === "Enter" && results[sel]) {
      e.preventDefault();
      reserve(results[sel], e.shiftKey);
    }
  });
  listEl.addEventListener("scroll", () => renderRows());
  listEl.addEventListener("click", (e) => {
    const row = e.target.closest(".vrow");
    if (!row) return;
    sel = Number(row.dataset.i);
    const song = results[sel];
    // Tapping the row only selects it; reserving is done with the row's own buttons.
    const act = e.target.closest("[data-do]")?.dataset.do;
    if (act === "now") playNow(song);
    else if (act === "reserve" || act === "prio") reserve(song, act === "prio");
    renderRows(true);
  });
  listEl.addEventListener("keydown", (e) => {
    const k = e.key;
    if (k === "ArrowDown") moveSel(1);
    else if (k === "ArrowUp") {
      if (sel === 0) $("#search").focus();
      else moveSel(-1);
    } else if (k === "PageDown") moveSel(Math.floor(listEl.clientHeight / ROW_H));
    else if (k === "PageUp") moveSel(-Math.floor(listEl.clientHeight / ROW_H));
    else if (k === "Home") moveSel(-Infinity);
    else if (k === "End") moveSel(Infinity);
    else if (k === "Enter") results[sel] && reserve(results[sel], e.shiftKey);
    else if (k === "p" || k === "P") results[sel] && reserve(results[sel], true);
    else if (k === "ArrowRight" && results[sel]) playNow(results[sel]);
    else if (k.length === 1 && /\S/.test(k) && !e.ctrlKey && !e.metaKey) {
      // Typing in the list jumps back to the search box.
      $("#search").focus();
      return;
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });
}

// ================================================================ queue
function songLabel(s) {
  return s.number != null ? `${pad(s.number)} ${s.title}` : shortTitle(s);
}
/** YouTube titles can be very long: enough of it to know the song. */
const shortTitle = (s) => (s.title.length > 50 ? `${s.title.slice(0, 48).trim()}…` : s.title);

/**
 * A queue entry: the song plus who reserved it (an object per reservation, so the same song can wait twice).
 * device: the phone it came from, for singers who gave no name.
 */
function forSinger(song, singer, device) {
  return Object.assign(Object.create(song), {
    singer: String(singer || "").replace(/\s+/g, " ").trim().slice(0, 24),
    device: String(device || "").replace(/[^\w-]/g, "").slice(0, 24),
    pinned: false, // put first by hand
  });
}

function reserve(song, priority = false, singer = "", device = "") {
  if (!song) return;
  song = forSinger(song, singer, device);
  // With fair turns, "1st" from a phone means first of that singer's own songs. On the screen itself it is really first.
  if (priority) queue.unshift(Object.assign(song, { pinned: !(settings.fairTurns && song.device) }));
  else queue.push(song);
  arrange();
  preload(song);
  toast(`${priority ? "1st reserve" : "Reserved"}: ${songLabel(song)}${song.artist && song.kind !== "youtube" ? ` – ${song.artist}` : ""}${song.singer ? ` (🎤 ${song.singer})` : ""}`);
  renderQueue();
  if (!now) playNext();
}

// Who sang when (for fair turns), and the reserved list: both survive closing the app.
let turns = new Turns();
let partyRead = false;
const arrange = () => { if (settings.fairTurns) queue.splice(0, queue.length, ...turns.order(queue)); };
function saveParty() {
  if (partyRead) localStorage.setItem("wk-party", JSON.stringify(packParty(now?.song, queue, turns)));
}
/** Once, when the songs are known: the list from before the app was closed. It waits for ▶. */
function restoreParty() {
  if (partyRead) return;
  const p = readParty(localStorage.getItem("wk-party"));
  if (p && !lib && p.songs.some((s) => !s.yt)) return; // the song folder comes later
  partyRead = true;
  if (!p) return;
  const back = [];
  for (const s of p.songs) {
    const video = cleanVideo(s.yt);
    let song = video ? youtubeSong(video) : byNumber.get(s.n);
    if (!video && song?.title !== s.t) song = catalogue.find((c) => c.title === s.t); // the numbers changed
    if (song) back.push(Object.assign(forSinger(song, s.s, s.d), { pinned: !!s.p }));
  }
  const since = turns.last; // sung before the list was read
  turns = new Turns(p.turns);
  for (const key of since.keys()) turns.last.set(key, turns.now() + 1);
  queue.unshift(...back);
  renderQueue();
  if (back.length) toast(`${back.length === 1 ? "1 reserved song is" : `${back.length} reserved songs are`} back.${now ? "" : " Press ▶ to start."}`);
}
function setFair(on) {
  settings.fairTurns = $("#setFair").checked = on;
  saveSettings();
  arrange();
  renderQueue();
  toast(on ? "Fair turns on: singers take turns" : "Fair turns off: first come, first served");
}

/** Fetches a reserved song ahead of time, so it starts at once. */
function preload(song) {
  if (song.kind !== "midi" || song.entry._pre) return;
  song.entry._pre = song.entry.file().catch(() => null);
}

function playNow(song, singer = "", device = "") {
  queue.unshift(forSinger(song, singer, device));
  renderQueue();
  playNext();
}

function renderQueue() {
  const ol = $("#queueList");
  ol.innerHTML = queue
    .map(
      (s, i) =>
        `<li data-i="${i}"><span class="pos">${i + 1}</span><div class="meta"><div class="t">${esc(s.title)}</div>` +
        `<div class="a"><span class="num">${s.number != null ? pad(s.number) : s.kind === "youtube" ? "YouTube" : ""}</span> ${s.singer ? `<span class="singer">🎤 ${esc(s.singer)}</span> ` : ""}${esc(s.artist)}</div></div>` +
        `<div class="row-btns"><button data-q="play" title="Play now">▶</button><button data-q="top" title="Sing this next">↑ Next</button><button data-q="del" title="Remove">×</button></div></li>`,
    )
    .join("");
  $("#queueEmpty").hidden = queue.length > 0;
  $("#queueCount").textContent = queue.length ? `(${queue.length})` : "";
  $("#queueClear").hidden = !queue.length;
  $("#dockQueueCount").textContent = queue.length || "";
  updateIdle();
  updateHud();
  publishState();
  saveParty();
}

/** The song a phone means: its list can be a moment old, and fair turns move songs around. */
function queueIndex({ index, title, singer }) {
  const i = Number(index), same = (s) => s && s.title === title && s.singer === (singer || "");
  return title == null || same(queue[i]) ? i : queue.findIndex(same);
}

function queueAction(act, i) {
  if (i < 0 || i >= queue.length) return;
  const [s] = queue.splice(i, 1);
  if (act === "top") {
    queue.unshift(Object.assign(s, { pinned: true }));
    arrange();
  } else if (act === "play") {
    queue.unshift(s);
    renderQueue();
    playNext();
    return;
  }
  renderQueue();
}

function bindInterlude() {
  $("#skipInterlude").addEventListener("click", skipInterlude);
}

function bindQueue() {
  $("#queueList").addEventListener("click", (e) => {
    const b = e.target.closest("[data-q]");
    if (!b) return;
    const i = Number(b.closest("li").dataset.i);
    queueAction(b.dataset.q, i);
    const again = $(`#queueList li[data-i="${Math.min(i, queue.length - 1)}"] [data-q="${b.dataset.q}"]`);
    again?.focus();
  });
  $("#queueClear").addEventListener("click", () => {
    queue.length = 0;
    renderQueue();
  });
  settingInputs.push(() => ($("#setFair").checked = settings.fairTurns));
  $("#setFair").checked = settings.fairTurns;
  $("#setFair").addEventListener("change", (e) => setFair(e.target.checked));
  $$("[data-queue-tab]").forEach((b) => b.addEventListener("click", () => setQueueTab(b.dataset.queueTab)));
  $("#topList").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-del]");
    if (!b || !sure(b, "Delete?")) return;
    await removeScores(scores.list[b.dataset.del]);
    $$("#topList [data-del]")[Math.min(b.dataset.del, scores.list.length - 1)]?.focus();
  });
  $("#topClear").addEventListener("click", () => {
    if (sure($("#topClear"), "Clear all? Tap again")) removeScores();
  });
  $("#idleStart").addEventListener("click", () => playNext());
  renderTop();
}

function setQueueTab(tab) {
  $$("[data-queue-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.queueTab === tab)));
  $("#queuePage").hidden = tab !== "queue";
  $("#topPage").hidden = tab !== "top";
}

// ================================================================ playback
async function playNext() {
  const song = queue.shift();
  renderQueue();
  if (!song) return stopAll();
  await startSong(song);
}

function stopAll() {
  playToken++;
  scorer.stop();
  closeScore();
  engine.stop();
  now = null;
  lyricsView.load([]);
  publishLive();
  $("#titleCard").hidden = true;
  $("#songVideo").classList.remove("on");
  document.body.classList.remove("yt");
  bg.setPaused(false);
  if (mediaUrl) URL.revokeObjectURL(mediaUrl), (mediaUrl = null);
  updateIdle();
  updateHud();
  publishState();
  saveParty();
}

function songFailed(e, token) {
  if (token !== playToken || !now) return;
  toast(`Could not play ${shortTitle(now.song)}: ${e.message}`, true);
  setTimeout(() => token === playToken && playNext(), 2500);
}

async function startSong(song) {
  bg.newSong();
  scorer.stop();
  closeScore();
  const token = ++playToken;
  engine.stop();
  lyricsView.load([]);
  $("#songVideo").classList.remove("on");
  if (mediaUrl) URL.revokeObjectURL(mediaUrl), (mediaUrl = null);
  if (settings.resetKey && !song.isMedia) {
    engine.setKey(0);
    engine.setTempo(1);
  }
  now = { song, lyrics: null };
  publishLive();
  if (!song.isMedia) {
    turns.sang(song);
    arrange();
  }
  renderQueue();
  addHistory(song);
  $("#titleCard").hidden = true;
  const isYt = song.kind === "youtube";
  document.body.classList.toggle("yt", isYt); // makes room: nothing may cover YouTube's player
  updateIdle();
  updateHud();
  publishState();

  try {
    if (song.kind !== "midi") bootDone(true);
    if (isYt) {
      bg.setPaused(true);
      if (song.singer) toast(`🎤 ${song.singer} – ${shortTitle(song)}`);
      await engine.playYouTube(song.video);
      return;
    }
    // Files on the server stream by URL; only MIDI needs the whole file up front.
    const stream = song.kind !== "midi" && song.entry.url;
    const pre = song.entry._pre;
    song.entry._pre = null;
    const file = stream ? null : (pre && (await pre)) || (await song.entry.file());
    if (token !== playToken) return;
    let lyr = { lines: [] };

    if (song.kind === "midi") {
      bg.setPaused(false); // the song before may have been a video
      if (!engine.hasSoundfont && !soundfontLoading && lib?.soundfonts.length) updateSoundfontList(); // once more: maybe it was only the Wi-Fi
      if (!engine.hasSoundfont && soundfontLoading) {
        // Still downloading (large soundfonts take a while over Wi-Fi): wait instead of complaining.
        if (!booting) toast("Loading the soundfont… the song starts when it's ready.");
        await soundfontLoading.catch(() => {});
        if (token !== playToken) return;
      }
      if (!engine.hasSoundfont) {
        toast(lib?.soundfonts.length ? `This screen couldn't load the soundfont: ${soundfontError}. Reload the page to try again.` : "No soundfont loaded. Add an .sf2 file to the sound/ folder or load one in Settings.", true, 9000);
        if (!lib?.soundfonts.length) openPanel("settings");
        now = null;
        updateHud();
        updateIdle();
        publishState();
        publishLive();
        return;
      }
      bootDone(true);
      const buf = await file.arrayBuffer();
      try {
        lyr = lyricsFromMidi(buf);
      } catch (e) {
        console.warn("Lyrics parse failed", e);
      }
      if (lyr.title && !song.artist && lyr.artist) song.artist = lyr.artist;
      now.lyrics = lyr;
      lyricsView.load(lyr.lines);
      publishLive();
      showTitleCard(song, lyr);
      const slow = setTimeout(() => (instrumentsAsked = true), 600);
      try {
        await engine.playMidi(buf, song.entry.name);
      } finally {
        clearTimeout(slow);
        if (token === playToken) instrumentsAsked = false;
      }
      if (token !== playToken) return;
      startScore(token);
    } else {
      if (song.entry.lrc) {
        try {
          lyr = lyricsFromLrc(await (await song.entry.lrc.file()).text());
        } catch (e) {
          console.warn("LRC parse failed", e);
        }
      }
      now.lyrics = lyr;
      lyricsView.load(lyr.lines);
      publishLive();
      const video = song.kind === "video" || isVideo(song.entry.name);
      bg.setPaused(video);
      $("#songVideo").classList.toggle("on", video);
      placeRanking();
      if (!song.isMedia) showTitleCard(song, lyr);
      if (!stream) mediaUrl = URL.createObjectURL(file);
      await engine.playMedia(stream || mediaUrl);
    }
    if (token !== playToken) return;
    if (engine.ctx?.state === "suspended") toast("Click anywhere or press a key to turn on sound.", true);
    if (!lyr.lines.length && !song.isMedia && song.kind !== "video") toast("This song has no lyrics.");
    updateHud();
    publishState();
  } catch (e) {
    console.error(e);
    songFailed(e, token);
  }
}

// On a TV a song first fetches its instruments. Only worth saying when it takes a moment.
let instrumentsAsked = false;
engine.onInstruments = (p) => {
  if (instrumentsAsked) toast(p < 1 ? `Loading the instruments… ${Math.floor(p * 100)}%` : "Here we go!", false, p < 1 ? 8000 : 900);
};
engine.onQualityDrop = (name) => {
  toast(`The sound was choppy, so sound quality is now ${name[0].toUpperCase() + name.slice(1)}.`);
  applySettings(); // refresh "now: …" in Settings
  publishState();
};
bg.scenes.onEasier = () => {
  if (lightPicture || ownDevice) return;
  lightPicture = true; // this screen is slower than it looked
  applySettings();
  publishState();
};
engine.onEnded = () => {
  const token = playToken;
  const next = () => token === playToken && playNext();
  if (!showScore(next)) setTimeout(next, 1200);
};

// ---------------------------------------------------------------- singing score
// Only the device that runs the app listens, so it is the same microphone for every singer. When that
// device shows the karaoke itself, it listens here; else its remote does (phone-mic.js) and sends what it heard.
let mic = null;
const scorer = new Scorer();
let phoneHint = false; // told once how to get a score
/** During a song: is the phone still listening? If not, ask it again, and say so while there is time to do something. */
let quietFrom = 0, askedAt = 0, warned = 0;
function watchPhone() {
  if (!scorer.on || !scorer.far || !engine.beating || scorer.over(engine.currentTime)) return void (quietFrom = 0);
  const at = performance.now();
  quietFrom ||= at;
  const quiet = at - Math.max(quietFrom, scorer.heardAt);
  if (quiet < 6000) return;
  if (at - askedAt > 10000) {
    askedAt = at;
    publishState(); // it may have missed the question
  }
  if (quiet < 9000 || warned === playToken || (!scorer.far.length && phoneHint)) return;
  warned = playToken;
  phoneHint = true;
  toast(scorer.far.length ? "The phone stopped listening for the score. Open the Web Karaoke app on it." : "For a score, open Remote on the device that runs the app.", false, 6000);
}
async function startScore(token) {
  scorer.stop();
  if (!settings.score || !engine.song || !engine.melodyChannels.length) return;
  const notes = melodyNotes(engine.song, engine.melodyChannels);
  setTimeout(() => token === playToken && scoreSound.prepare().catch(() => {}), 8000); // the song has started by now
  if (!Mic.possible) { // a TV or laptop on the Wi-Fi address
    if (!remote.available) return;
    scorer.startFar(notes);
    scorer.from = live.n;
    scorer.song = now?.song;
    publishState(); // asks the phone to listen
    return;
  }
  mic ??= new Mic(engine.ctx);
  const wasDenied = mic.denied;
  if (!(await mic.enable()) && mic.denied) {
    if (!wasDenied) {
      settings.score = $("#setScore").checked = false; // don't ask again at every start
      saveSettings();
      toast("Score is off: no microphone. You can turn it on in Settings.");
      publishState();
    }
    return;
  }
  if (!settings.score) return mic.disable(); // turned off while the question was open
  if (token !== playToken) return;
  scorer.start(notes, mic, () => ({ t: engine.currentTime, key: engine.key, playing: engine.beating }));
  scorer.song = now?.song;
}
/** What the phone that runs the app heard: [song time, loudness, pitch], about once a second. */
function hearPhone({ id, heard }) {
  const [screen, n] = String(id).split("-");
  if (screen !== live.screen || !(Number(n) >= scorer.from) || !Array.isArray(heard)) return; // from the song before
  for (const [t, rms, f] of heard) if ([t, rms, f].every(Number.isFinite)) scorer.hear(t, engine.key, rms, f);
}
function scoreChanged() {
  if (mic) mic.denied = false; // asked for again
  if (!settings.score) {
    scorer.stop();
    mic?.disable();
  }
  publishState();
}

// The score card. Everything slow is done before the number starts to count, and what moves waits until it
// stands: a TV that is busy with something else would stop halfway and then jump to the end.
const COUNT_MS = 3000;
const scoreSound = new ScoreSound(engine);
let lastScore = null;
let scoreRun = 0; // the card that is shown now: one that was closed does nothing more
let revealScore = null; // what waits until the number stands

/** At a song's natural end: shows the score card, then calls `next`. Returns true if it did. */
function showScore(next) {
  if (!scorer.on || !settings.score) return false;
  scorer.stop();
  const r = scorer.result();
  if (!r) {
    publishState();
    if (scorer.far) toast(scorer.far.length ? "No score: the device that runs the app heard too little. Keep the app open there, with the screen on." : "No score: the device that runs the app wasn't listening. Open Remote there.", false, 8000);
    return false;
  }
  const song = scorer.song, card = $("#scoreCard"), num = $(".sc-num", card), me = ++scoreRun;
  const later = (ms, f) => setTimeout(() => me === scoreRun && f(), ms);
  $(".sc-msg", card).textContent = !r.heard ? "We didn't hear you sing" : r.score >= 95 ? "Superstar! 🌟" : r.score >= 88 ? "Amazing!" : r.score >= 78 ? "Great singing!" : r.score >= 65 ? "Nice job!" : "Keep practicing!";
  $(".sc-who", card).textContent = [song?.singer && `🎤 ${song.singer}`, song?.title].filter(Boolean).join(" · ");
  const stars = r.heard ? Math.max(1, Math.round((r.score - 40) / 12)) : 0;
  $$(".sc-stars i", card).forEach((s, i) => s.classList.toggle("on", i < stars));
  num.textContent = r.heard ? "0" : "—";
  const special = r.heard ? scores.add({ singer: song?.singer, score: r.score, title: song?.title, by: song?.artist }) : "";
  $(".sc-best", card).textContent = special === "top" ? "🥇 New top score!" : special === "best" ? "🎉 Your best so far!" : "";
  if (r.heard && scores.latest) keepScores();
  $(".sc-party", card).innerHTML = "";
  card.classList.remove("landed");
  card.classList.toggle("low", !r.heard);
  bg.freeze(true);
  document.body.classList.add("scoring");
  card.hidden = false;
  placeRanking();
  publishState(); // the phone can stop listening; it doesn't say the score yet

  // The other screens and the ranking hear of it when everybody has seen it here.
  revealScore = () => {
    revealScore = null;
    lastScore = { score: r.heard ? r.score : null, title: song?.title || "", singer: song?.singer || "", at: Date.now() };
    if (r.heard && (scores.latest || ranking.fresh)) renderTop(); // the one before is not new any more
    publishState();
    if (heldScores !== undefined) takeScores(heldScores);
    else sendScores();
  };
  const close = () => {
    closeScore();
    setTimeout(next, 300);
  };
  const land = () => {
    if (me !== scoreRun || card.classList.contains("landed")) return;
    if (r.heard) {
      num.textContent = r.score;
      scoreSound.land(r.score);
    }
    card.classList.add("landed"); // the stars and the words follow (app.css)
    if (r.score >= 65 && !bg.scenes.light) later(250, () => ($(".sc-party", card).innerHTML = confetti(lightPicture ? 12 : r.score >= 88 ? 40 : 18)));
    later(750, () => revealScore?.());
    later(r.heard ? 6500 : 5500, close);
  };
  if (!r.heard || document.hidden) return land(), true;

  let shown = 0, t = 0, last = 0;
  const step = (at) => {
    if (me !== scoreRun || card.classList.contains("landed")) return;
    if (last) t += Math.min(100, at - last); // after a hiccup it goes on from there: no jump
    last = at;
    const k = Math.min(1, t / COUNT_MS), v = Math.round(r.score * (1 - Math.pow(1 - k, 1.35)));
    if (v !== shown) {
      num.textContent = shown = v;
      scoreSound.tick(v);
    }
    if (k < 1) requestAnimationFrame(step);
    else land();
  };
  later(450, () => {
    scoreSound.start().catch(() => {});
    requestAnimationFrame(step);
  });
  later(9000, land); // the page was hidden in the middle
  return true;
}
const confetti = (n) => Array.from({ length: n }, (_, i) => `<i style="left:${Math.random() * 100}%;background:hsl(${i * 47},90%,62%);animation-delay:${(Math.random() * 0.9).toFixed(2)}s;animation-duration:${(2.2 + Math.random() * 2).toFixed(2)}s"></i>`).join("");

/** Also in the middle of it, when somebody presses Next. */
function closeScore() {
  scoreRun++;
  revealScore?.();
  scoreSound.stop();
  bg.freeze(false);
  $("#scoreCard").hidden = true;
  $("#scoreCard .sc-party").innerHTML = "";
  document.body.classList.remove("scoring");
}

// The top scores: every song of every singer
const kept = (name) => {
  try { return JSON.parse(localStorage.getItem(name)); } catch { return null; }
};
const scores = new TopScores(kept("wk-scores"), kept("wk-scores-unsent"));
let heldScores; // a list that came while the score was counting
let sending = false;
function keepScores() {
  localStorage.setItem("wk-scores", JSON.stringify(scores.list));
  localStorage.setItem("wk-scores-unsent", JSON.stringify(scores.unsent));
}
/** Gives the server what it doesn't have yet; every screen then gets the new list. */
async function sendScores() {
  const list = scores.unsent;
  if (sending || !remote.available || !list.length) return;
  sending = true;
  const r = await postJson("api/scores", { add: list }).catch(() => null);
  sending = false;
  if (!r?.ok) return; // kept for the next time it connects
  scores.sent(list);
  keepScores();
  sendScores(); // one that was sung meanwhile
}
/** The list of all screens (null: the server never had one). */
function takeScores(list) {
  if (revealScore) return void (heldScores = list); // not before the number stands
  heldScores = undefined;
  const news = scores.take(list);
  keepScores();
  if (news) renderTop();
  sendScores();
}
/** Takes one entry off the list of all screens, or everything without one. */
async function removeScores(entry) {
  if (remote.available) {
    const r = await postJson("api/scores", entry ? { remove: entry } : { clear: true }).catch(() => null);
    if (!r?.ok) return toast("Couldn't reach the app, so nothing was deleted", true);
  }
  scores.remove(entry);
  keepScores();
  renderTop();
}

function renderTop() {
  $("#topList").innerHTML = scores.list.map((s, i) =>
    `<li><span class="pos">${["🥇", "🥈", "🥉"][i] || i + 1}</span><div class="meta"><div class="t">${esc(s.singer)}</div><div class="a">${esc(s.title)}</div></div><b class="points">${s.score}</b><div class="row-btns"><button data-del="${i}" title="Delete" aria-label="Delete">×</button></div></li>`).join("");
  $("#topEmpty").hidden = scores.list.length > 0;
  $("#topTools").hidden = !scores.list.length;
  ranking.show(scores.list, scores.latest);
  placeRanking();
}

// The top 10 in the corner: always with a score, and on the start page and during songs where there is room.
const ranking = new Ranking($("#rank"));
let rankTimer, rankFull = false; // rankFull: this song's words needed the room, so it stays away
function placeRanking(again = false) {
  if (again) rankFull = false;
  const el = $("#rank"), b = document.body.classList, s = now?.song;
  const show = (on) => {
    el.classList.toggle("off", !on);
    ranking.run(on);
  };
  el.hidden = !scores.list.length || !settings.score;
  b.toggle("ranked", !el.hidden);
  clearTimeout(rankTimer);
  if (el.hidden) return ranking.run(false);
  if (b.contains("scoring")) return show(true);
  if (s && (!settings.ranking || rankFull || s.kind === "youtube" || $("#songVideo").classList.contains("on"))) return show(false);
  rankTimer = setTimeout(() => { // when everything has moved to its place
    const r = el.getBoundingClientRect();
    const free = [s ? "#lyrics" : "#idleMain", "#interlude", "#qr", ".panel:not([hidden])", b.contains("dock-hidden") || b.contains("clean") ? null : "#dock"].every((q) => {
      const o = q && $(q)?.getBoundingClientRect();
      return !o?.width || !o.height || o.left > r.right || o.top > r.bottom || o.right < r.left || o.bottom < r.top;
    });
    if (!free && s) rankFull = true;
    show(free);
  }, 320);
}
function bindRanking() {
  let look = "";
  new MutationObserver(() => {
    const c = [...document.body.classList].filter((x) => x !== "ranked").join(" ");
    if (c !== look) placeRanking(true);
    look = c;
  }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  const size = new ResizeObserver(() => placeRanking());
  ["#lyrics", "#idleMain"].forEach((q) => size.observe($(q)));
  window.addEventListener("resize", () => placeRanking(true));
}

// Songs sung on this screen, newest first (the remote's "Recent" list).
const sung = JSON.parse(localStorage.getItem("wk-sung") || "[]");
function addHistory(song) {
  if (song.number == null) return;
  const i = sung.findIndex((h) => h.number === song.number);
  if (i >= 0) sung.splice(i, 1);
  sung.unshift({ number: song.number, at: Date.now() });
  sung.length = Math.min(sung.length, 60);
  localStorage.setItem("wk-sung", JSON.stringify(sung));
}

function showTitleCard(song, lyr) {
  if (!settings.titleCard) return;
  const card = $("#titleCard");
  $(".tc-number", card).textContent = song.number != null ? pad(song.number) : "";
  $(".tc-title", card).textContent = song.title;
  $(".tc-artist", card).textContent = song.artist || lyr.artist || "";
  $(".tc-singer", card).textContent = song.singer ? `🎤 ${song.singer}` : "";
  card.hidden = false;
  now.titleUntil = performance.now() + 6000;
}

function updateIdle() {
  $("#idle").hidden = !!now;
  $("#idle").classList.toggle("waiting", !now && queue.length > 0); // a list from before: one tap starts it
  $("#idleStart").hidden = !queue.length;
  $("#idleStart span").textContent = `(${queue.length} waiting)`;
  document.body.classList.toggle("singing", !!now);
}

// Intro / interlude notice (and the remote's Skip button follows it)
let interlude = null;
function showInterlude(il) {
  if (il && !$("#titleCard").hidden) il = null; // the title card is up during a short intro
  const el = $("#interlude");
  if (!il) {
    if (interlude) { interlude = null; el.hidden = true; publishState(); }
    return;
  }
  const s = Math.ceil(il.left);
  if (!interlude || interlude.label !== il.label) {
    $(".il-label span", el).textContent = il.label;
    el.hidden = false;
    interlude = { ...il };
    publishState();
  }
  interlude.resumeAt = il.resumeAt;
  const txt = `Singing in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  if ($(".il-time", el).textContent !== txt) $(".il-time", el).textContent = txt;
}
function skipInterlude() {
  if (!interlude) return;
  engine.seek(interlude.resumeAt);
  toast(`Skipped the ${interlude.label.toLowerCase()}`);
}

let lastWidth = "";
// Frame loop: lyrics, progress, title card. A slow screen does every second one, and has time for the rest.
let framed = 0;
function frame(at) {
  if (lightPicture && at - framed < 25) return requestAnimationFrame(frame);
  framed = at;
  if (now && engine.mode) {
    const t = engine.currentTime;
    lyricsView.update(t);
    const d = engine.duration;
    const width = d ? `${Math.min(100, (t / d) * 100).toFixed(1)}%` : "0";
    if (width !== lastWidth) $("#progress div").style.width = lastWidth = width;
    showInterlude(lyricsView.interludeAt(t));
    const card = $("#titleCard");
    if (!card.hidden) {
      const firstShow = lyricsView.lines[0]?.showFrom ?? Infinity;
      if (performance.now() > now.titleUntil || t >= firstShow) card.hidden = true;
    }
  } else if (!now && lastWidth !== "0") {
    $("#progress div").style.width = lastWidth = "0";
  }
  if (!now || !engine.mode) showInterlude(null);
  requestAnimationFrame(frame);
}

// ================================================================ actions
const actions = {
  pause() {
    if (!now) return queue.length ? playNext() : toast("Nothing is playing.");
    engine.togglePause();
    toast(engine.paused ? "Paused" : "Playing");
    updateHud();
    publishState();
  },
  skip() {
    if (!now) return;
    const last = lyricsView.lines[lyricsView.lines.length - 1], t = engine.currentTime, token = playToken;
    if (scorer.on && (scorer.over(t) || t >= last?.end)) { // only the ending music is left: the song counts as sung
      engine.stop();
      if (!showScore(() => token === playToken && playNext())) playNext();
      return;
    }
    toast(queue.length ? `Next: ${songLabel(queue[0])}` : "Stopped");
    playNext();
  },
  restart() {
    if (now) engine.seek(0);
  },
  skipInterlude: () => skipInterlude(),
  melody: () => setMelody(MELODY_LEVELS[(MELODY_LEVELS.indexOf(settings.melodyGuide) + 1) % MELODY_LEVELS.length]),
  keyDown: () => setKey(engine.key - 1),
  keyUp: () => setKey(engine.key + 1),
  keyReset: () => setKey(0),
  tempoDown: () => setTempo(engine.tempo - 0.05),
  tempoUp: () => setTempo(engine.tempo + 0.05),
  tempoReset: () => setTempo(1),
  volDown: () => setVolume(engine.volume - 0.05),
  volUp: () => setVolume(engine.volume + 0.05),
  volReset: () => setVolume(0.8),
  hideDock: () => setDockHidden(true),
  toggleDock: () => setDockHidden(!settings.dockHidden),
  fullscreen() {
    if (window.Android?.setFullscreen) {
      // Inside the Android app: hide or show the system bars.
      fullscreenOn = !fullscreenOn;
      window.Android.setFullscreen(fullscreenOn);
      return;
    }
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  },
};

function setKey(k) {
  engine.setKey(k);
  if (now && now.song.kind !== "midi") toast("Key change works on MIDI/KAR songs only.");
  else toast(`Key ${engine.key > 0 ? "+" : ""}${engine.key}`);
  updateHud();
  publishState();
}
function setMelody(level) {
  if (level === true) level = "normal";
  if (!MELODY_LEVELS.includes(level)) level = "off";
  settings.melodyGuide = level;
  saveSettings();
  engine.setMelody(level);
  const say = `Melody: ${level[0].toUpperCase() + level.slice(1)}`;
  if (now && now.song.kind !== "midi") toast(`${say} (works on MIDI/KAR songs)`);
  else if (now && !engine.melodyChannels.length) toast(`${say}. This song has no separate melody part.`);
  else toast(say);
  updateHud();
  publishState();
}
function setTempo(r) {
  engine.setTempo(r);
  toast(`Tempo ${Math.round(engine.tempo * 100)}%`);
  updateHud();
  publishState();
}
function setVolume(v) {
  engine.setVolume(Math.round(v * 100) / 100);
  settings.volume = engine.volume;
  saveSettings();
  toast(`Volume ${Math.round(engine.volume * 100)}`);
  updateHud();
  publishState();
}

function updateHud() {
  const s = now?.song;
  $("#hudNow").innerHTML = s ? `<b>${s.number != null ? pad(s.number) : "▶"}</b> ${s.kind === "youtube" && s.singer ? `🎤 ${esc(s.singer)} – ` : ""}${esc(s.title)}${s.artist ? ` · ${esc(s.artist)}` : ""}` : "";
  const key = $("#hudKey");
  key.hidden = engine.key === 0;
  key.textContent = `Key ${engine.key > 0 ? "+" : ""}${engine.key}`;
  const tempo = $("#hudTempo");
  tempo.hidden = engine.tempo === 1;
  tempo.textContent = `Tempo ${Math.round(engine.tempo * 100)}%`;
  const q = $("#hudQueue");
  q.hidden = !queue.length;
  q.textContent = queue.length ? `Next: ${queue[0].singer ? `🎤 ${queue[0].singer} – ` : ""}${songLabel(queue[0])}${queue.length > 1 ? `  (+${queue.length - 1})` : ""}` : "";
  const mel = settings.melodyGuide !== "off";
  $("#melodyIcon").setAttribute("href", mel ? "#i-melody" : "#i-melody-off");
  $("#melodyBtn").setAttribute("aria-pressed", String(mel));
  $("#melodyBtn").classList.toggle("off", !mel);
  $("#melodyBtn").dataset.level = mel ? { soft: "S", normal: "", loud: "L" }[settings.melodyGuide] : "";
  $("#keyReadout").textContent = `${engine.key > 0 ? "+" : ""}${engine.key}`;
  $("#tempoReadout").textContent = `${Math.round(engine.tempo * 100)}%`;
  $("#volReadout").textContent = Math.round(engine.volume * 100);
  const playing = !!now && !engine.paused;
  $("#pauseIcon").setAttribute("href", playing ? "#i-pause" : "#i-play");
  $("#pauseBtn").classList.toggle("playing", playing);
}

// ================================================================ number entry
let digits = "";
let digitTimer;
function typeDigit(d) {
  if (digits.length >= 7) return;
  digits += d;
  showDigits();
}
function showDigits() {
  const box = $("#numberEntry");
  clearTimeout(digitTimer);
  document.body.classList.toggle("typing-number", !!digits);
  if (!digits) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  $(".ne-digits", box).textContent = digits;
  const song = byNumber.get(Number(digits));
  const info = $(".ne-song", box);
  info.textContent = song ? `${song.title}${song.artist ? ` – ${song.artist}` : ""}` : catalogue.length ? "No song with this number" : "No songs loaded";
  info.classList.toggle("missing", !song);
  digitTimer = setTimeout(() => {
    digits = "";
    showDigits();
  }, 7000);
}
function confirmDigits(priority) {
  const song = byNumber.get(Number(digits));
  if (song) reserve(song, priority);
  else toast(`No song number ${digits}`, true);
  digits = "";
  showDigits();
}

// ================================================================ panels & navigation
let openName = null;
/** With a panel open, the stage (lyrics, title, countdown) moves out of its way. */
function panelLayout(open) {
  document.body.classList.toggle("panel-open", open);
  setTimeout(() => lyricsView.refit(), 300);
}
function openPanel(name) {
  if (openName === name) return closePanel();
  closePanel(false);
  const p = $(`#panel-${name}`);
  if (!p) return;
  openName = name;
  p.hidden = false;
  panelLayout(true);
  if (name === "queue") setQueueTab("queue");
  if (name === "songs") {
    renderRows(true);
    $("#search").focus();
    $("#search").select();
  } else if (name === "remote") {
    refreshRemoteInfo();
    p.querySelector(".close").focus();
  } else if (name === "settings") {
    if (settings.bgMode === "camera") listCameras();
    p.querySelector("button, select, input")?.focus();
  } else {
    (p.querySelector(".rows button") || p.querySelector("button"))?.focus();
  }
}
function closePanel(refocus = true) {
  if (!openName) return;
  const name = openName;
  $(`#panel-${name}`).hidden = true;
  openName = null;
  panelLayout(false);
  if (refocus) $(`#dock [data-panel="${name}"]`)?.focus();
}

function focusables(root) {
  return $$("button, [tabindex='0'], input, select, .button", root).filter((el) => {
    if (el.disabled || el.hidden || el.tabIndex < 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
}

/** Moves focus to the nearest element in an arrow direction (TV remote / D-pad). */
function spatialMove(dir) {
  const root = openName ? $(`#panel-${openName}`) : settings.dockHidden ? $("#dockHandleWrap") : $("#dock");
  const items = focusables(root);
  if (!openName && !now) items.push($("#idlePick"));
  if (!openName && interlude) items.push($("#skipInterlude"));
  const cur = document.activeElement;
  if (!items.includes(cur)) {
    items[0]?.focus();
    return;
  }
  const a = cur.getBoundingClientRect();
  const ac = { x: a.left + a.width / 2, y: a.top + a.height / 2 };
  let best = null;
  let bestScore = Infinity;
  for (const el of items) {
    if (el === cur) continue;
    const b = el.getBoundingClientRect();
    const bc = { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    const dx = bc.x - ac.x;
    const dy = bc.y - ac.y;
    let main, cross;
    if (dir === "left") (main = -dx), (cross = dy);
    else if (dir === "right") (main = dx), (cross = dy);
    else if (dir === "up") (main = -dy), (cross = dx);
    else (main = dy), (cross = dx);
    if (main <= 2) continue;
    const score = main + Math.abs(cross) * 2.5;
    if (score < bestScore) (bestScore = score), (best = el);
  }
  if (best) {
    best.focus();
    best.scrollIntoView?.({ block: "nearest" });
  } else if (!openName && (dir === "up" || dir === "down")) {
    // stay in dock
  }
}

/** The control bar stays as the user leaves it: shown, or hidden with its Hide button. */
function setDockHidden(hidden, { save = true, focus = true } = {}) {
  const hadFocus = $("#dock").contains(document.activeElement) || document.activeElement === $("#dockHandle");
  settings.dockHidden = hidden;
  if (save) saveSettings();
  placeDock();
  if (focus && hadFocus) (hidden ? $("#dockHandle") : $('#dock [data-act="hideDock"]')).focus();
}
function placeDock() {
  document.body.classList.toggle("dock-hidden", settings.dockHidden || cleanNow);
  $("#dockHandle").hidden = !settings.dockHidden || cleanNow;
  setTimeout(() => lyricsView.refit(), 400); // after the lyrics move
}

// Once a phone is the remote, the karaoke screen shows no buttons at all. A touch, a key or the mouse
// brings them back for a moment, so nobody is stuck when the phone is gone.
const BUTTONS_MS = 6000;
let phoneSeen = false, touched = false, cleanNow = false, touchTimer;
function cleanUp() {
  const clean = phoneSeen && settings.cleanScreen && !touched && !openName;
  if (clean === cleanNow) return;
  cleanNow = clean;
  if (clean && !isTyping(document.activeElement)) document.activeElement?.blur();
  document.body.classList.toggle("clean", clean);
  placeDock();
}
function touchScreen() {
  touched = true;
  cleanUp();
  clearTimeout(touchTimer);
  touchTimer = setTimeout(() => {
    if (openName || digits) return touchScreen(); // still busy
    touched = false;
    cleanUp();
  }, BUTTONS_MS);
}
function bindClean() {
  // Before anything else hears of it: the buttons are there again when the key or touch does its work.
  for (const ev of ["pointerdown", "keydown", "wheel"]) document.addEventListener(ev, touchScreen, { capture: true, passive: true });
  document.addEventListener("pointermove", (e) => {
    if (e.pointerType === "mouse" && (e.movementX || e.movementY)) touchScreen();
  }, { passive: true });
}

function isTyping(el) {
  return el && (el.tagName === "INPUT" && !["checkbox", "range", "color", "file"].includes(el.type) || el.tagName === "TEXTAREA");
}

function bindKeys() {
  document.addEventListener("keydown", (e) => {
    engine.resume();
    if (booting) return;
    const k = e.key;
    const typing = isTyping(e.target);
    const inSelect = e.target.tagName === "SELECT";
    const inRange = e.target.type === "range";

    if (k === "Escape" || k === "GoBack" || k === "BrowserBack" || (k === "Backspace" && !typing)) {
      if (digits) {
        digits = k === "Backspace" ? digits.slice(0, -1) : "";
        showDigits();
      } else if (openName) closePanel();
      else if (document.activeElement && document.activeElement !== document.body) {
        document.activeElement.blur();
      }
      e.preventDefault();
      return;
    }

    if (typing) return;

    // Number entry
    if (/^[0-9]$/.test(k) && !e.ctrlKey && !e.altKey && !e.metaKey && !inRange) {
      typeDigit(k);
      e.preventDefault();
      return;
    }
    if (k === "Enter" && digits) {
      confirmDigits(e.shiftKey);
      e.preventDefault();
      return;
    }

    // Media keys / shortcuts
    const shortcuts = {
      MediaPlayPause: "pause", MediaPlay: "pause", MediaPause: "pause", " ": "pause",
      MediaTrackNext: "skip", MediaStop: "skip", n: "skip", N: "skip", i: "skipInterlude", I: "skipInterlude", g: "melody", G: "melody",
      "-": "keyDown", "+": "keyUp", "=": "keyUp", "[": "tempoDown", "]": "tempoUp",
      AudioVolumeDown: "volDown", AudioVolumeUp: "volUp", f: "fullscreen", F: "fullscreen", h: "toggleDock", H: "toggleDock",
    };
    const panels = { s: "songs", S: "songs", F3: "songs", q: "queue", Q: "queue", m: "media", M: "media", o: "settings", O: "settings", r: "remote", R: "remote", ContextMenu: "settings" };
    if (k === " " && e.target.tagName === "BUTTON") return; // let space click buttons
    if (shortcuts[k] && !e.ctrlKey && !e.metaKey && !inSelect) {
      actions[shortcuts[k]]();
      e.preventDefault();
      return;
    }
    if (panels[k] && !e.ctrlKey && !e.metaKey && !inSelect) {
      openPanel(panels[k]);
      e.preventDefault();
      return;
    }

    // D-pad
    const dirs = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
    if (dirs[k] && !(inSelect && (k === "ArrowUp" || k === "ArrowDown")) && !(inRange && (k === "ArrowLeft" || k === "ArrowRight"))) {
      spatialMove(dirs[k]);
      e.preventDefault();
      return;
    }
    if (k === "Enter" && (e.target === document.body || !e.target)) {
      openPanel("songs");
      e.preventDefault();
    }
  });

  ["pointerdown", "touchstart"].forEach((ev) =>
    document.addEventListener(ev, () => engine.resume(), { passive: true }),
  );
}

let refitTimer, lastLyricsW = 0;
new ResizeObserver(([e]) => {
  const w = Math.round(e.contentRect.width);
  if (w === lastLyricsW) return;
  lastLyricsW = w;
  clearTimeout(refitTimer);
  refitTimer = setTimeout(() => lyricsView.refit(), 120);
}).observe($("#lyrics"));

function bindDock() {
  // Tell the CSS how far up the control bar reaches, so bottom lyrics stay above it.
  // (offsetTop: its place when shown, also while it is slid away)
  const dockEl = $("#dock");
  const setDockTop = () => document.documentElement.style.setProperty("--dock-top", `${Math.max(0, innerHeight - dockEl.offsetTop)}px`);
  new ResizeObserver(setDockTop).observe(dockEl);
  addEventListener("resize", setDockTop);
  $("#dock").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.panel) openPanel(b.dataset.panel);
    else if (b.dataset.act) actions[b.dataset.act]();
  });
  $$("[data-close]").forEach((b) => b.addEventListener("click", () => closePanel()));
}

// ================================================================ media player panel
let mediaTab = "videos";
function renderMedia() {
  const any = !!lib && lib.videos.length + lib.mp3s.length > 0;
  $("#dockMedia").hidden = !any; // nothing to play: no button
  if (any && !lib[mediaTab].length) mediaTab = mediaTab === "videos" ? "mp3s" : "videos";
  $$("[data-media-tab]").forEach((x) => x.setAttribute("aria-selected", String(x.dataset.mediaTab === mediaTab)));
  const list = lib ? lib[mediaTab] : [];
  $("#mediaList").innerHTML = list
    .map((e, i) => `<li><span class="pos">${i + 1}</span><div class="meta"><div class="t">${esc(e.name.replace(/\.[^.]+$/, ""))}</div>` +
      `<div class="a">${esc(e.path.split("/").slice(1, -1).join(" / "))}</div></div>` +
      `<div class="row-btns"><button data-m="${i}">▶ Play</button></div></li>`)
    .join("");
  const empty = $("#mediaEmpty");
  empty.hidden = list.length > 0;
  empty.textContent = mediaTab === "videos" ? "Put .mp4 files in the videos/ folder." : "Put .mp3 files in the mp3s/ folder.";
}
function bindMedia() {
  $$("[data-media-tab]").forEach((b) =>
    b.addEventListener("click", () => {
      if (lib?.[b.dataset.mediaTab].length) mediaTab = b.dataset.mediaTab;
      else toast(b.dataset.mediaTab === "videos" ? "No videos in the videos/ folder." : "No music in the mp3s/ folder.");
      renderMedia();
    }),
  );
  $("#mediaList").addEventListener("click", (e) => {
    const b = e.target.closest("[data-m]");
    if (!b) return;
    const entry = lib[mediaTab][Number(b.dataset.m)];
    const song = {
      entry, number: null, isMedia: true,
      title: entry.name.replace(/\.[^.]+$/, ""), artist: mediaTab === "videos" ? "Video" : "Music",
      kind: mediaTab === "videos" ? "video" : "audio",
    };
    closePanel();
    startSong(song);
  });
}

// ================================================================ phone remote link
const remote = { available: false, addresses: [], port: location.port, count: 0 };
let stateTimer;

// The Live view on the phones gets the words once per song, and the time every 2 seconds or when it jumps.
const live = { screen: Math.random().toString(36).slice(2, 8), n: 0, id: "", from: null, at: 0 };
const postJson = (url, body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
function publishLive() {
  if (!remote.available) return;
  const id = (live.id = `${live.screen}-${++live.n}`);
  const s = now?.song;
  const ms = (x) => Math.round(x * 1000) / 1000;
  const words = (now?.lyrics?.lines || []).map((l) => l.syl.map((y) => [ms(y.t), ms(y.d), y.text]));
  keepPosting("api/live", !s ? { id } : {
    id, title: s.title, artist: s.artist, singer: s.singer || "",
    midi: s.kind === "midi", yt: s.kind === "youtube" ? s.video : undefined, ready: !!now.lyrics, lines: words,
  }).then((ok) => ok && id === live.id && publishTime(true));
}
function publishTime(asked) {
  if ((!remote.count && !scorer.far) || !remote.available || !now || !engine.mode) return;
  const at = performance.now(), t = engine.currentTime, rate = engine.tempo;
  const on = !engine.paused && engine.ctx?.state !== "suspended";
  // The phones count on by themselves from the last jump: tell them when the song is no longer where they think.
  const f = live.from;
  const same = f && f.id === live.id && f.on === on && f.rate === rate;
  const off = same ? Math.abs(t - (on ? f.t + (rate * (at - f.at)) / 1000 : f.t)) : Infinity;
  const slack = engine.mode === "youtube" ? 1.5 : 0.2; // YouTube tells its time in steps
  const jump = off > 1.5 || (off > slack && at - live.at > 1000);
  if (asked !== true && !jump && at - live.at < 2000) return;
  live.at = at;
  if (jump) live.from = { id: live.id, at, t, rate, on };
  postJson("api/time", { id: live.id, t: Math.round(t * 1000) / 1000, rate, on, jump, sec: Math.round(engine.duration) || 0 }).catch(() => {});
}

function publishState() {
  if (!remote.available) return;
  clearTimeout(stateTimer);
  stateTimer = setTimeout(() => {
    const s = now?.song;
    const lite = (x) => ({ number: x.number, title: x.title, artist: x.artist, singer: x.singer || "", yt: x.kind === "youtube" || undefined });
    keepPosting("api/state", {
      screen: live.screen,
      now: s ? lite(s) : null,
      paused: engine.paused,
      queue: queue.map(lite),
      history: sung.map((h) => h.number),
      key: engine.key,
      melody: settings.melodyGuide,
      interlude: interlude ? interlude.label : null,
      score: settings.score,
      listen: (scorer.on && !!scorer.far) || undefined, // the phone that runs the app should listen now
      set: {
        bgMode: settings.bgMode, scene: settings.scene, bgCategory: settings.bgCategory, shade: settings.shade,
        quality: settings.quality, soundfont: settings.soundfont || engine.soundfontName, score: settings.score, ranking: settings.ranking, countdown: settings.countdown,
        titleCard: settings.titleCard, resetKey: settings.resetKey, cleanScreen: settings.cleanScreen, nameOrder: settings.nameOrder,
      },
      have: { videos: lib ? [...lib.bgv.keys()] : [], photos: !!lib?.photos.length, sounds: (lib?.soundfonts || []).map((f) => [f.path, f.name]) },
      lastScore,
      fair: settings.fairTurns,
      videos: videos.list.slice(0, 40).map(({ id, title, by, sec, fav }) => ({ id, title, by, sec, fav: fav || undefined })),
      tempo: engine.tempo,
      volume: engine.volume,
      songCount: catalogue.length,
      lyrics: lyricSettings(),
      sound: {
        quality: engine.qualityUsed,
        speedMs: Math.round(cpuBench() * 100) / 100,
        dropReports: engine.drops !== null,
        drops: engine.drops,
        way: engine.backend,
        light: document.body.classList.contains("lite"),
        browser: browserName(),
      },
    });
  }, 120);
}

function publishLibrary() {
  if (!remote.available) return;
  publishState(); // the remote's Settings list the videos and instruments
  if (!catalogue.length) return; // still loading: the phones keep the list of another screen
  keepPosting("api/library", { digits: padWidth, songs: catalogue.map((s) => [s.number, s.title, s.artist]) });
}

function handleCommand(c) {
  const video = cleanVideo(c.yt);
  const song = video ? youtubeSong(video) : c.number != null ? byNumber.get(Number(c.number)) : null;
  switch (c.type) {
    case "reserve":
      if (song) reserve(song, !!c.priority, c.singer, c.device || "phone");
      break;
    case "playNow":
      if (song) playNow(song, c.singer, c.device || "phone");
      break;
    case "star":
      if (video) starVideo(video, !!c.value);
      break;
    case "fair":
      setFair(!!c.value);
      break;
    case "queue":
      queueAction(c.action, queueIndex(c));
      break;
    case "key":
      setKey(c.value != null ? Number(c.value) : engine.key + Number(c.delta || 0));
      break;
    case "tempo":
      setTempo(c.value != null ? Number(c.value) : engine.tempo + Number(c.delta || 0));
      break;
    case "volume":
      setVolume(c.value != null ? Number(c.value) : engine.volume + Number(c.delta || 0));
      break;
    case "lyrics":
      setLyricSetting(String(c.key), c.value);
      break;
    case "set":
      setSetting(String(c.key), c.value);
      break;
    case "rescan":
      rescan();
      break;
    case "melody":
      setMelody(c.value != null ? c.value : settings.melodyGuide === "off" ? "normal" : "off");
      break;
    default:
      if (actions[c.type] && ["pause", "skip", "restart", "skipInterlude"].includes(c.type)) actions[c.type]();
  }
}

function drawQr(canvas, text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const ctx = canvas.getContext("2d");
  const size = canvas.width;
  const cell = Math.floor(size / (n + 4));
  const off = Math.floor((size - cell * n) / 2);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = "#000";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) ctx.fillRect(off + c * cell, off + r * cell, cell, cell);
}

async function refreshRemoteInfo() {
  if (!remote.available) {
    $("#remoteUrls").textContent = "Start the app with “node server.js” to use the phone remote.";
    $("#remoteQr").hidden = true;
    return;
  }
  try {
    const info = await (await fetch("api/info")).json();
    remote.addresses = info.addresses;
    remote.port = info.port;
  } catch { /* keep old */ }
  // Prefer the address this screen was opened on, then home Wi-Fi ranges.
  const host = location.hostname;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(host);
  const rank = (ip) =>
    ip === host ? 0 : /^192\.168\./.test(ip) ? 1 : /^10\./.test(ip) ? 2 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 3 : /^169\.254\./.test(ip) ? 9 : 5;
  const ips = [...new Set([...(local ? [] : [host]), ...remote.addresses])].sort((a, b) => rank(a) - rank(b));
  const urls = ips.map((ip) => `http://${ip}:${location.port || remote.port}/remote`);
  const best = urls[0] || `${location.origin}/remote`;
  $("#remoteQr").hidden = false;
  drawQr($("#remoteQr"), best);
  $("#remoteUrls").innerHTML = (urls.length ? urls : [best]).map(esc).join("<br>");
  $("#remoteStatus").textContent = remote.count ? `${remote.count} phone${remote.count > 1 ? "s" : ""} connected` : "No phones connected yet.";
  // The QR code in the corner. Without Wi-Fi there is no address another phone could open.
  $("#qr").hidden = !urls.length;
  document.body.classList.toggle("qr", urls.length > 0);
  if (urls.length && $("#qrUrl").textContent !== best) {
    drawQr($("#qrCode"), best);
    $("#qrUrl").innerHTML = `${esc(best.replace("/remote", ""))}<wbr>/remote`; // breaks nicely
  }
}

function connectRemote() {
  if (location.protocol === "file:") return;
  setInterval(publishTime, 200);
  setInterval(watchPhone, 2000);
  setInterval(() => remote.available && !document.hidden && refreshRemoteInfo(), 30000); // the Wi-Fi may change
  listen("api/events?role=screen", {
    open() {
      // Every time it connects: a server that was restarted (an app update does that) knows nothing any more.
      remote.available = true;
      publishLibrary();
      publishState();
      refreshRemoteInfo();
      publishLive();
    },
    command: (e) => handleCommand(JSON.parse(e.data)),
    scores: (e) => takeScores(JSON.parse(e.data)), // also right after it connects
    mic: (e) => hearPhone(JSON.parse(e.data)),
    files: () => refreshLibrary().catch((err) => console.warn("Library refresh failed", err)),
    remotes(e) {
      remote.count = JSON.parse(e.data).count;
      const chip = $("#hudRemote");
      chip.hidden = !remote.count;
      chip.textContent = `📱 ${remote.count}`;
      if (remote.count) phoneSeen = true;
      cleanUp();
      if (openName === "remote") refreshRemoteInfo();
      publishState();
      publishTime(true);
    },
  });
}

// ================================================================ boot
function boot() {
  bindBoot();
  bindRanking();
  bindSettings();
  bindSongList();
  bindYouTube();
  bindQueue();
  bindInterlude();
  bindDock();
  bindMedia();
  bindClean();
  bindKeys();
  bindDrop();
  applySettings();
  updateHud();
  renderQueue();
  runSearch();
  connectRemote();
  setDockHidden(settings.dockHidden, { save: false, focus: false });
  $("#dockHandle").addEventListener("click", () => setDockHidden(false));
  $("#idlePick").addEventListener("click", () => openPanel("songs"));
  // Number typing needs keys: no point in mentioning it on a touch screen.
  $("#idleHint").hidden = matchMedia("(pointer: coarse)").matches;
  requestAnimationFrame(frame);
  const audio = engine.init().catch((e) => toast(`Audio engine failed: ${e.message}`, true));
  loadSettings().catch(() => {}).then(initFolder).catch((e) => {
    console.error(e);
    showSetup();
  }).then(restoreParty).then(() => Promise.all([audio, soundfontLoading])).catch(() => {}).then(() => bootDone());
  const shared = /^#link=(.+)/.exec(location.hash);
  if (shared) {
    history.replaceState(null, "", location.pathname + location.search);
    window.onSharedLink(decodeURIComponent(shared[1]));
  }
  window.addEventListener("resize", () => renderRows(true));
}

window.karaoke = { loadFiles, engine }; // for troubleshooting from the browser console
boot();
