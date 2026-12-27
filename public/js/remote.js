// Phone remote: talks to the main screen through the local server.
import { lyricPanel, FONTS } from "./lyric-panel.js";
import { LiveView } from "./live.js";
import { micInBar } from "./phone-mic.js";
import { listen } from "./events.js";
import { sure } from "./sure.js";
import { YouTubeResults, linkedVideo, selectOldLink } from "./youtube.js";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
let padWidth = 5;
const pad = (n) => (n == null ? "—" : String(n).padStart(padWidth, "0"));
const numLabel = (s) => (s.yt ? "YT" : pad(s.number));
const norm = (s) => String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

let songs = []; // [number, title, artist, searchText]
let byNumber = new Map();
let libVersion = -1;
let state = {};
let listMode = "all"; // all | fav | recent
const favs = new Set(JSON.parse(localStorage.getItem("wk-favs") || "[]"));
const saveFavs = () => localStorage.setItem("wk-favs", JSON.stringify([...favs]));
const singer = () => $("#singer").value.trim();
// Tells phones apart for fair turns when nobody typed a name. Just a random word, made on this phone.
let device = localStorage.getItem("wk-device");
if (!device) localStorage.setItem("wk-device", (device = Math.random().toString(36).slice(2, 12)));

// The remote on the phone or computer that runs the app: it has the settings, and listens for the score.
const isHost = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

// ------------------------------------------------------------ server
async function send(cmd) {
  if (cmd.type === "reserve" || cmd.type === "playNow") Object.assign(cmd, { device, singer: singer() });
  try {
    const r = await fetch("api/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cmd),
    });
    if (!r.ok) throw new Error((await r.json()).error || r.statusText);
    return true;
  } catch (e) {
    toast(e.message || "Not connected");
    return false;
  }
}

async function loadLibrary(version) {
  if (version === libVersion) return;
  const data = await (await fetch("api/library")).json();
  libVersion = data.version;
  songs = data.songs.map(([n, t, a]) => [n, t, a, norm(`${n} ${t} ${a}`)]);
  byNumber = new Map(songs.map((s) => [s[0], s]));
  padWidth = Math.max(5, data.digits || 0, String(songs.length ? songs[songs.length - 1][0] : 0).length);
  search();
  updatePad();
}

function connect() {
  let playing = 0; // when the screen that is shown here last told where its song is
  listen("api/events?role=remote", {
    open: () => $("#conn").classList.add("on"),
    error: () => $("#conn").classList.remove("on"),
    library: (e) => loadLibrary(JSON.parse(e.data).version).catch(() => {}),
    scores: (e) => renderTop(JSON.parse(e.data) || []),
    live: () => live.load(),
    time(e) {
      const m = JSON.parse(e.data);
      if (String(m.id).split("-")[0] === state.screen) playing = performance.now();
      live.time(m);
      phoneMic?.time(m);
    },
    state(e) {
      const { history, videos } = state, news = JSON.parse(e.data) || {};
      phoneMic?.state(news);
      // Another karaoke screen where nothing plays (just opened, or forgotten) doesn't hide the song that is on.
      if (!news.now && state.now && news.screen !== state.screen && performance.now() - playing < 6000) return;
      state = news;
      renderState();
      const newVideos = JSON.stringify(videos) !== JSON.stringify(state.videos);
      if (newVideos) ytResults.refresh();
      if ((listMode === "recent" && String(state.history) !== String(history)) || (listMode === "fav" && newVideos)) search();
    },
  });
}

// ------------------------------------------------------------ UI
let toastTimer;
function toast(msg, ms = 2200) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), ms);
}

// ------------------------------------------------------------ top scores
let topScores = []; // from the server, best first
function renderTop(list) {
  topScores = list;
  $("#topInfo").hidden = list.length > 0;
  $("#topClear").hidden = !isHost || !list.length;
  $("#topList").innerHTML = list
    .map((s, i) => `<div class="item"><span class="num">${["🥇", "🥈", "🥉"][i] || i + 1}</span><div class="meta"><b>${esc(s.singer)}</b><span>${esc(s.title)}</span></div><b class="points">${Number(s.score) || 0}</b>${isHost ? `<div class="acts"><button data-del="${i}" aria-label="Delete">✕</button></div>` : ""}</div>`)
    .join("");
}
/** Only on the device that runs the app. Every screen and phone gets the new list from the server. */
async function removeScores(what) {
  const r = await fetch("api/scores", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(what) }).catch(() => null);
  toast(!r?.ok ? "Not connected, so nothing was deleted" : what.clear ? "All scores deleted" : "Deleted");
}

function renderState() {
  const n = state.now;
  $("#now").innerHTML = n ? `<b>${numLabel(n)}</b> ${esc(n.title)}${n.artist ? ` <span>· ${esc(n.artist)}</span>` : ""}` : "Nothing playing";
  $("#nowWrap").disabled = !n;
  $("#livePill").hidden = !n || live.open;
  live.setNext((state.queue || [])[0]);
  if (state.lyrics) live.look({ base: state.lyrics.colorBase, sung: state.lyrics.colorSung, font: (FONTS[state.lyrics.font] || FONTS.party).css, upper: state.lyrics.upper });
  $("#btnPause").textContent = n && !state.paused ? "⏸" : "▶";
  $("#top").classList.toggle("playing", !!n && !state.paused);
  showScore(state.lastScore);
  $("#btnInterlude").hidden = !state.interlude;
  if (state.interlude) $("#btnInterlude span").textContent = state.interlude.toLowerCase();
  $("#outKey").textContent = $("#lvKey").textContent = `${state.key > 0 ? "+" : ""}${state.key ?? 0}`;
  const mel = state.melody === true ? "normal" : state.melody || "off";
  $("#melodySeg").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === mel));
  $("#outTempo").textContent = `${Math.round((state.tempo ?? 1) * 100)}%`;
  $("#outVol").textContent = Math.round((state.volume ?? 0.8) * 100);
  renderLyrics(state.lyrics);
  if (isHost) renderHost();
  $("#btnFair span").textContent = state.fair ? "On" : "Off";
  $("#btnFair").setAttribute("aria-pressed", String(!!state.fair));
  const q = state.queue || [];
  $("#qBadge").textContent = q.length || "";
  $("#queueInfo").hidden = q.length > 0;
  $("#queue").innerHTML = q
    .map(
      (s, i) => `<div class="item"><span class="num">${numLabel(s)}</span><div class="meta"><b>${esc(s.title)}</b><span>${s.singer ? `<i class="who-tag">🎤 ${esc(s.singer)}</i> ` : ""}${esc(s.artist)}</span></div>
      <div class="acts">${state.fair ? "" : `<button data-qa="top" data-i="${i}" aria-label="Move to top">⇧</button>`}<button data-qa="del" data-i="${i}" aria-label="Remove">✕</button></div></div>`,
    )
    .join("");
}

// ------------------------------------------------------------ Live lyrics
const live = new LiveView($("#live"), { skip: () => send({ type: "skipInterlude" }) });
let liveSize = Number(localStorage.getItem("wk-live-size")) || 1;
function openLive() {
  if (live.open) return;
  history.pushState({ live: true }, ""); // the phone's Back button closes it
  document.body.classList.add("live");
  $("#livePill").hidden = true;
  live.show();
}
function closeLive() {
  document.body.classList.remove("live");
  live.hide();
  $("#livePill").hidden = !state.now;
}
function bindLive() {
  live.size(liveSize);
  $("#nowWrap").addEventListener("click", openLive);
  $("#lvClose").addEventListener("click", () => history.back());
  window.addEventListener("popstate", () => live.open && closeLive());
  document.querySelectorAll("[data-size]").forEach((b) =>
    b.addEventListener("click", () => {
      liveSize = Math.max(0.7, Math.min(1.8, Math.round((liveSize + 0.1 * b.dataset.size) * 10) / 10));
      localStorage.setItem("wk-live-size", liveSize);
      live.size(liveSize);
    }),
  );
}

// ------------------------------------------------------------ Lyrics settings
let syncLyrics = null;
function renderLyrics(ly) {
  $("#lyrCtl").hidden = !ly;
  if (ly) syncLyrics(ly);
}
const lyTimers = {};
function sendLyric(key, value, dragging) {
  clearTimeout(lyTimers[key]);
  lyTimers[key] = setTimeout(() => send({ type: "lyrics", key, value }), dragging ? 90 : 0);
  if (state.lyrics && key in state.lyrics) { state.lyrics[key] = value; syncLyrics(state.lyrics); } // shown at once
}

// ------------------------------------------------------------ this device runs the app: score and settings
const phoneMic = !isHost ? null : micInBar($("#micBar"));

let showScene = null, hostLists = "", toSettings = isHost && location.hash === "#settings"; // from the app's start page
function setHost(key, value, dragging) {
  if (state.set) { state.set[key] = value; renderHost(); } // shown at once
  clearTimeout(lyTimers[key]);
  lyTimers[key] = setTimeout(() => send({ type: "set", key, value }), dragging ? 90 : 0);
}
function renderHost() {
  const { set, have } = state;
  $("#hostAll").hidden = !set;
  $("#hostNote").textContent = set ? "Only here. The other phones don't have them." : "Open the karaoke screen first, then its settings show here.";
  if (!set) return;
  const lists = JSON.stringify(have);
  if (lists !== hostLists) {
    hostLists = lists;
    const options = (list) => list.map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join("");
    $('[data-set="bgCategory"]').innerHTML = options([["", "All"], ...have.videos.map((v) => [v, v])]);
    $('[data-set="soundfont"]').innerHTML = options(have.sounds);
  }
  document.querySelectorAll("#host [data-set]").forEach((el) => {
    const v = set[el.dataset.set];
    if (el.classList.contains("seg")) el.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
    else if (el.type === "checkbox") el.checked = "not" in el.dataset ? !v : !!v;
    else if (el !== document.activeElement || el.type !== "range") {
      el.value = v;
      if (el.selectedIndex === -1) el.selectedIndex = 0;
    }
  });
  $('[data-set="bgMode"] [data-v="video"]').hidden = !have.videos.length;
  $('[data-set="bgMode"] [data-v="photo"]').hidden = !have.photos;
  $("#hostScenes").hidden = set.bgMode !== "scene";
  $("#hostFolder").hidden = set.bgMode !== "video" || have.videos.length < 2;
  $("#hostSounds").hidden = have.sounds.length < 2;
  $("#hostQuality").textContent = set.quality === "auto" && state.sound?.quality ? `(now: ${state.sound.quality})` : "";
  const s = state.sound;
  $("#hostScreen").hidden = !s?.browser;
  if (s?.browser) $("#hostScreen").textContent = `Best for this screen (${s.browser}): ${s.light ? "lighter" : "full"} picture, ${s.way === "main-thread" ? "simple" : "separate"} sound.${s.drops ? ` Gaps in the sound: ${s.drops}.` : ""}`;
  showScene?.(set.scene);
  if (toSettings) {
    toSettings = false;
    $("#settings").scrollIntoView();
  }
}
function bindHost() {
  $("#guestNote").hidden = isHost;
  $("#host").hidden = !isHost;
  if (!isHost) return;
  renderHost();
  $("#host").addEventListener("click", (e) => {
    const b = e.target.closest(".seg[data-set] button");
    if (b) setHost(b.closest(".seg").dataset.set, b.dataset.v);
  });
  document.querySelectorAll("#host input[data-set], #host select[data-set]").forEach((el) => {
    const key = el.dataset.set;
    if (el.type === "range") el.addEventListener("input", () => setHost(key, Number(el.value), true));
    else el.addEventListener("change", () => setHost(key, el.type === "checkbox" ? el.checked !== ("not" in el.dataset) : el.value));
  });
}
/** The pictures are drawn when the settings are first looked at. */
async function drawScenes() {
  if (showScene || !isHost) return;
  showScene = () => {};
  const { sceneTiles } = await import("./scene-tiles.js");
  showScene = sceneTiles($("#hostScenes"), (id) => setHost("scene", id));
  if (state.set) showScene(state.set.scene);
}

// The score of the song that just ended, once
let scoreSeen;
function showScore(s) {
  const id = s ? `${s.at}` : "";
  if (scoreSeen === undefined) { scoreSeen = id; return; } // one from before this page was opened
  if (!s || id === scoreSeen) return;
  scoreSeen = id;
  if (s.score != null) toast(`🏆 ${s.score} points${s.singer ? ` – ${s.singer}` : ""}!`, 5000);
}

const MAX_RESULTS = 150;
function search() {
  const q = norm($("#q").value.trim());
  let pool = songs;
  if (listMode === "fav") pool = songs.filter((s) => favs.has(s[0]));
  else if (listMode === "recent") pool = (state.history || []).map((n) => byNumber.get(n)).filter(Boolean);
  let list;
  if (!q) list = pool.slice(0, MAX_RESULTS);
  else if (/^\d+$/.test(q)) {
    const exact = byNumber.get(Number(q));
    list = pool.filter((s) => String(s[0]).startsWith(q) || pad(s[0]).startsWith(q) || s[3].includes(q));
    if (exact && pool === songs) list = [exact, ...list.filter((s) => s !== exact)];
  } else {
    const tokens = q.split(/\s+/);
    list = pool.filter((s) => tokens.every((t) => s[3].includes(t)));
  }
  const words = q.split(/\s+/).filter(Boolean);
  const videos = listMode !== "fav" ? [] : (state.videos || []).filter((v) => v.fav && words.every((t) => norm(`${v.title} ${v.by}`).includes(t)));
  const total = list.length;
  list = list.slice(0, MAX_RESULTS);
  $("#results").innerHTML = videos
    .map((v) => `<div class="item" data-v="${esc(v.id)}"><span class="num">YT</span><div class="meta"><b><i class="star">★</i> ${esc(v.title)}</b><span>${esc(v.by)}</span></div><button class="plus" data-add title="Reserve">＋</button></div>`)
    .join("") + list
    .map((s) => `<div class="item" data-n="${s[0]}"><span class="num">${pad(s[0])}</span><div class="meta"><b>${favs.has(s[0]) ? '<i class="star">★</i> ' : ""}${esc(s[1])}</b><span>${esc(s[2])}</span></div><button class="plus" data-add title="Reserve">＋</button></div>`)
    .join("");
  $("#resultsInfo").textContent = !songs.length
    ? "Waiting for the songs from the karaoke screen… Open it on the TV or laptop. If it's already open there, reload the page."
    : videos.length ? ""
    : !pool.length
      ? listMode === "fav" ? "No favorites yet. Tap a song, then ☆ Add to favorites." : "No songs sung yet."
    : total > MAX_RESULTS
      ? `Showing ${MAX_RESULTS} of ${total.toLocaleString()} songs. Type more to narrow it down.`
      : total ? "" : "No songs match.";
  if (songs.length && !total && listMode === "all" && /[^\d\s]/.test(q)) {
    $("#resultsInfo").insertAdjacentHTML("beforeend", '<br><button type="button" id="ytTry">Search YouTube</button>');
  }
}

let sheetSong = null;
function openSheet(n) {
  const s = byNumber.get(n);
  if (!s) return;
  showSheet(s, pad(s[0]), s[1], s[2], favs.has(s[0]));
}
const isStar = (v) => (state.videos || []).some((x) => x.id === v.id && x.fav);
const openVideo = (v) => showSheet(v, "YouTube", v.title, v.by, isStar(v));
/** song: a library song, or a YouTube video ({ id, title, by }). */
function showSheet(song, num, title, artist, fav) {
  sheetSong = song;
  $(".sheet-num").textContent = num;
  $(".sheet-title").textContent = title;
  $(".sheet-artist").textContent = artist;
  $("#sheetFav").textContent = fav ? "★ Remove from favorites" : "☆ Add to favorites";
  $("#sheetPrio").textContent = state.fair ? "Reserve as my next song" : "1st Reserve";
  $("#sheet").hidden = false;
}

/** what: a song number, or a YouTube video. */
async function reserve(what, priority) {
  const yt = typeof what === "object" ? what : null;
  const s = yt ? null : byNumber.get(what);
  if (await send({ type: "reserve", ...(yt ? { yt } : { number: what }), priority })) {
    toast(`${priority ? (state.fair ? "My next song" : "1st reserve") : "Reserved"}: ${yt ? yt.title : s ? s[1] : pad(what)}`);
  }
}

// ------------------------------------------------------------ YouTube
let ytResults = null;
function bindYouTube() {
  ytResults = new YouTubeResults($("#ytResults"), {
    toast,
    focusSearch: () => $("#ytQ").focus(),
    row: () => '<button class="plus" data-add title="Reserve">＋</button>',
    saved: () => state.videos || [],
  });
  $("#ytForm").addEventListener("submit", (e) => {
    e.preventDefault();
    $("#ytQ").blur(); // puts the phone's keyboard away
    ytResults.search($("#ytQ").value);
  });
  selectOldLink($("#ytQ"));
  // A pasted link opens by itself. Typed words wait for the Search button.
  $("#ytQ").addEventListener("input", (e) => {
    if (!e.target.value) return ytResults.home();
    if (!linkedVideo(e.target.value)?.id) return;
    e.target.blur();
    ytResults.search(e.target.value);
  });
  $("#ytResults").addEventListener("click", (e) => {
    const v = ytResults.list[Number(e.target.closest("[data-yt]")?.dataset.yt)];
    if (!v) return;
    if (e.target.closest("[data-add]")) reserve(v, false);
    else openVideo(v);
  });
  // "No songs match" → the same words on YouTube
  $("#resultsInfo").addEventListener("click", (e) => {
    if (e.target.id !== "ytTry") return;
    $("#ytQ").value = $("#q").value.trim();
    openTab("youtube");
    ytResults.search($("#ytQ").value);
  });
}

/** A YouTube link shared to the Android app (or in the address: #link=…): shows it, ready to reserve. */
window.onSharedLink = (text) => {
  $("#ytQ").value = text;
  openTab("youtube");
  ytResults.search(text);
};

function openTab(name) {
  document.querySelectorAll("#tabs button").forEach((x) => x.classList.toggle("on", x.dataset.tab === name));
  document.querySelectorAll(".tab").forEach((t) => (t.hidden = t.id !== `tab-${name}`));
  if (name === "youtube") ytResults.open();
  if (name === "controls") drawScenes();
}

// Number pad
let digits = "";
function updatePad() {
  $("#padDigits").innerHTML = digits || "&nbsp;";
  const s = byNumber.get(Number(digits));
  $("#padSong").textContent = !digits ? "Enter a song number" : s ? `${s[1]}${s[2] ? ` – ${s[2]}` : ""}` : "No song with this number";
}

function bind() {
  syncLyrics = lyricPanel($("#lyricControls"), sendLyric);
  bindHost();
  $("#singer").value = localStorage.getItem("wk-singer") || "";
  $("#singer").addEventListener("input", () => localStorage.setItem("wk-singer", singer()));
  $("#listMode").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    listMode = b.dataset.v;
    $("#listMode").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    search();
  });
  $("#q").addEventListener("input", () => {
    clearTimeout(bind.t);
    if (linkedVideo($("#q").value)?.id) { // a YouTube link pasted in the song search
      const link = $("#q").value.trim();
      $("#q").value = "";
      search();
      return window.onSharedLink(link);
    }
    bind.t = setTimeout(search, 120);
  });
  $("#results").addEventListener("click", (e) => {
    const it = e.target.closest(".item");
    if (!it) return;
    if (it.dataset.v) {
      const v = (state.videos || []).find((x) => x.id === it.dataset.v);
      if (v) e.target.closest("[data-add]") ? reserve(v, false) : openVideo(v);
    } else if (e.target.closest("[data-add]")) reserve(Number(it.dataset.n), false); // ＋ reserves
    else openSheet(Number(it.dataset.n)); // the rest of the row shows the options
  });
  $("#sheet").addEventListener("click", (e) => {
    const b = e.target.closest("[data-s]");
    if (e.target.id === "sheet" || b?.dataset.s === "cancel") return ($("#sheet").hidden = true);
    if (!b || !sheetSong) return;
    const yt = Array.isArray(sheetSong) ? null : sheetSong;
    const n = yt || sheetSong[0];
    if (b.dataset.s === "fav" && yt) {
      const on = !isStar(yt); // kept on the main screen, for everyone
      send({ type: "star", yt, value: on }).then((ok) => ok && toast(on ? "★ Added to favorites" : "Removed from favorites"));
    } else if (b.dataset.s === "fav") {
      if (favs.has(n)) favs.delete(n); else favs.add(n);
      saveFavs();
      toast(favs.has(n) ? `★ Added to favorites` : "Removed from favorites");
      search();
    } else if (b.dataset.s === "now") send({ type: "playNow", ...(yt ? { yt } : { number: n }) }).then((ok) => ok && toast(`Playing ${yt ? yt.title : sheetSong[1]}`));
    else reserve(n, b.dataset.s === "prio");
    $("#sheet").hidden = true;
  });
  $("#btnFair").addEventListener("click", () => send({ type: "fair", value: !state.fair }));
  $("#queueMode").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    $("#queueMode").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    $("#queuePage").hidden = b.dataset.v !== "queue";
    $("#topPage").hidden = b.dataset.v !== "top";
  });
  $("#topList").addEventListener("click", (e) => {
    const b = e.target.closest("[data-del]");
    if (b && sure(b, "Delete?")) removeScores({ remove: topScores[b.dataset.del] });
  });
  $("#topClear").addEventListener("click", (e) => sure(e.currentTarget, "Clear all? Tap again") && removeScores({ clear: true }));
  $("#queue").addEventListener("click", (e) => {
    const b = e.target.closest("[data-qa]");
    if (!b) return;
    const s = state.queue[b.dataset.i];
    send({ type: "queue", action: b.dataset.qa, index: Number(b.dataset.i), title: s.title, singer: s.singer });
  });
  bindYouTube();
  bindLive();
  document.querySelectorAll("#tabs button").forEach((b) => b.addEventListener("click", () => openTab(b.dataset.tab)));
  document.querySelector(".pad").addEventListener("click", (e) => {
    const d = e.target.closest("[data-d]")?.dataset.d;
    if (!d) return;
    if (d === "del") digits = digits.slice(0, -1);
    else if (d === "ok") {
      if (digits) reserve(Number(digits), false);
      digits = "";
    } else if (digits.length < 7) digits += d;
    updatePad();
  });
  $("#padPrio").addEventListener("click", () => {
    if (digits) reserve(Number(digits), true);
    digits = "";
    updatePad();
  });
  document.querySelectorAll("[data-c]").forEach((b) =>
    b.addEventListener("click", () => {
      const cmd = { type: b.dataset.c };
      if (b.dataset.delta) cmd.delta = Number(b.dataset.delta);
      if (b.dataset.value) cmd.value = Number(b.dataset.value);
      send(cmd);
    }),
  );
  $("#btnPause").addEventListener("click", () => send({ type: "pause" }));
  $("#melodySeg").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b) send({ type: "melody", value: b.dataset.v });
  });
  $("#btnSkip").addEventListener("click", () => send({ type: "skip" }));
  $("#btnInterlude").addEventListener("click", () => send({ type: "skipInterlude" }));
}

bind();
search();
connect();
if (toSettings) {
  openTab("controls");
  $("#settings").scrollIntoView();
}
const shared = /^#link=(.+)/.exec(location.hash);
if (shared) {
  history.replaceState(null, "", location.pathname);
  window.onSharedLink(decodeURIComponent(shared[1]));
}
window.karaoke = { live }; // for troubleshooting from the browser console
