// Phone remote: talks to the main screen through the local server.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
let padWidth = 5;
const pad = (n) => (n == null ? "—" : String(n).padStart(padWidth, "0"));
const norm = (s) => String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

let songs = []; // [number, title, artist, searchText]
let byNumber = new Map();
let libVersion = -1;
let state = {};
let listMode = "all"; // all | fav | recent
const favs = new Set(JSON.parse(localStorage.getItem("wk-favs") || "[]"));
const saveFavs = () => localStorage.setItem("wk-favs", JSON.stringify([...favs]));
const singer = () => $("#singer").value.trim();

// ------------------------------------------------------------ server
async function send(cmd) {
  if ((cmd.type === "reserve" || cmd.type === "playNow") && singer()) cmd.singer = singer();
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
  const es = new EventSource("api/events?role=remote");
  es.addEventListener("open", () => $("#conn").classList.add("on"));
  es.addEventListener("error", () => $("#conn").classList.remove("on"));
  es.addEventListener("library", (e) => loadLibrary(JSON.parse(e.data).version).catch(() => {}));
  es.addEventListener("state", (e) => {
    const before = String(state.history);
    state = JSON.parse(e.data) || {};
    renderState();
    if (listMode === "recent" && String(state.history) !== before) search();
  });
}

// ------------------------------------------------------------ UI
let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2200);
}

function renderState() {
  const n = state.now;
  $("#now").innerHTML = n ? `<b>${pad(n.number)}</b> ${esc(n.title)}${n.artist ? ` <span>· ${esc(n.artist)}</span>` : ""}` : "Nothing playing";
  $("#btnPause").textContent = n && !state.paused ? "⏸" : "▶";
  $("#rowPause").textContent = n && !state.paused ? "⏸ Pause" : "▶ Play";
  $("#btnInterlude").hidden = !state.interlude;
  if (state.interlude) $("#btnInterlude span").textContent = state.interlude.toLowerCase();
  $("#outKey").textContent = `${state.key > 0 ? "+" : ""}${state.key ?? 0}`;
  const mel = state.melody === true ? "normal" : state.melody || "off";
  $("#melodySeg").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === mel));
  $("#outTempo").textContent = `${Math.round((state.tempo ?? 1) * 100)}%`;
  $("#outVol").textContent = Math.round((state.volume ?? 0.8) * 100);
  renderLyrics(state.lyrics);
  const q = state.queue || [];
  $("#qBadge").textContent = q.length || "";
  $("#queueInfo").hidden = q.length > 0;
  $("#queue").innerHTML = q
    .map(
      (s, i) => `<div class="item"><span class="num">${pad(s.number)}</span><div class="meta"><b>${esc(s.title)}</b><span>${s.singer ? `<i class="who-tag">🎤 ${esc(s.singer)}</i> ` : ""}${esc(s.artist)}</span></div>
      <div class="acts"><button data-qa="top" data-i="${i}" aria-label="Move to top">⇧</button><button data-qa="del" data-i="${i}" aria-label="Remove">✕</button></div></div>`,
    )
    .join("");
}

// ------------------------------------------------------------ Lyrics settings
const lyOut = { fontSize: (v) => Number(v).toFixed(1), outline: (v) => v, lineGap: (v) => Number(v).toFixed(2), sideMargin: (v) => `${v}%` };
let lyEditing = 0; // while a slider is being dragged, don't let the screen's echo move it
function renderLyrics(ly) {
  $("#lyrCtl").hidden = $("#sndCtl").hidden = !ly;
  if (!ly) return;
  document.querySelectorAll("[data-ly]").forEach((el) => {
    const k = el.dataset.ly, v = ly[k];
    if (v == null) return;
    if (el.classList.contains("seg")) el.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
    else if (el.type === "checkbox") el.checked = !!v;
    else if (!(lyEditing && el === document.activeElement)) el.value = v;
  });
  document.querySelectorAll("[data-out]").forEach((o) => (o.textContent = lyOut[o.dataset.out](ly[o.dataset.out])));
}
const lyTimers = {};
function sendLyric(key, value, wait = 0) {
  clearTimeout(lyTimers[key]);
  lyTimers[key] = setTimeout(() => send({ type: "lyrics", key, value }), wait);
  if (state.lyrics) { state.lyrics[key] = value; renderLyrics(state.lyrics); }
}
function bindLyrics() {
  document.querySelectorAll("[data-ly]").forEach((el) => {
    const k = el.dataset.ly;
    if (el.classList.contains("seg")) {
      el.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) sendLyric(k, b.dataset.v); });
    } else if (el.type === "checkbox") {
      el.addEventListener("change", () => sendLyric(k, el.checked));
    } else if (el.type === "range") {
      el.addEventListener("input", () => { lyEditing = 1; sendLyric(k, Number(el.value), 90); });
      el.addEventListener("change", () => { lyEditing = 0; sendLyric(k, Number(el.value)); });
    } else {
      el.addEventListener(el.type === "color" ? "input" : "change", () => sendLyric(k, el.value, el.type === "color" ? 120 : 0));
    }
  });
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
  const total = list.length;
  list = list.slice(0, MAX_RESULTS);
  $("#results").innerHTML = list
    .map((s) => `<div class="item" data-n="${s[0]}"><span class="num">${pad(s[0])}</span><div class="meta"><b>${favs.has(s[0]) ? '<i class="star">★</i> ' : ""}${esc(s[1])}</b><span>${esc(s[2])}</span></div><button class="plus" data-add title="Reserve">＋</button></div>`)
    .join("");
  $("#resultsInfo").textContent = !songs.length
    ? "Waiting for the song list from the main screen…"
    : !pool.length
      ? listMode === "fav" ? "No favorites yet. Tap a song, then ☆ Add to favorites." : "No songs sung yet."
    : total > MAX_RESULTS
      ? `Showing ${MAX_RESULTS} of ${total.toLocaleString()} songs. Type more to narrow it down.`
      : total ? "" : "No songs match.";
}

let sheetSong = null;
function openSheet(n) {
  const s = byNumber.get(n);
  if (!s) return;
  sheetSong = s;
  $(".sheet-num").textContent = pad(s[0]);
  $(".sheet-title").textContent = s[1];
  $(".sheet-artist").textContent = s[2];
  $("#sheetFav").textContent = favs.has(s[0]) ? "★ Remove from favorites" : "☆ Add to favorites";
  $("#sheet").hidden = false;
}

async function reserve(number, priority) {
  const s = byNumber.get(number);
  if (await send({ type: "reserve", number, priority })) toast(`${priority ? "1st reserve" : "Reserved"}: ${s ? s[1] : pad(number)}`);
}

// Number pad
let digits = "";
function updatePad() {
  $("#padDigits").innerHTML = digits || "&nbsp;";
  const s = byNumber.get(Number(digits));
  $("#padSong").textContent = !digits ? "Enter a song number" : s ? `${s[1]}${s[2] ? ` – ${s[2]}` : ""}` : "No song with this number";
}

function bind() {
  bindLyrics();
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
    bind.t = setTimeout(search, 120);
  });
  $("#results").addEventListener("click", (e) => {
    const it = e.target.closest(".item");
    if (!it) return;
    if (e.target.closest("[data-add]")) reserve(Number(it.dataset.n), false); // ＋ reserves
    else openSheet(Number(it.dataset.n)); // the rest of the row shows the options
  });
  $("#sheet").addEventListener("click", (e) => {
    const b = e.target.closest("[data-s]");
    if (e.target.id === "sheet" || b?.dataset.s === "cancel") return ($("#sheet").hidden = true);
    if (!b || !sheetSong) return;
    const n = sheetSong[0];
    if (b.dataset.s === "fav") {
      if (favs.has(n)) favs.delete(n); else favs.add(n);
      saveFavs();
      toast(favs.has(n) ? `★ Added to favorites` : "Removed from favorites");
      search();
    } else if (b.dataset.s === "now") send({ type: "playNow", number: n }).then((ok) => ok && toast(`Playing ${sheetSong[1]}`));
    else reserve(n, b.dataset.s === "prio");
    $("#sheet").hidden = true;
  });
  $("#queue").addEventListener("click", (e) => {
    const b = e.target.closest("[data-qa]");
    if (b) send({ type: "queue", action: b.dataset.qa, index: Number(b.dataset.i) });
  });
  document.querySelectorAll("#tabs button").forEach((b) =>
    b.addEventListener("click", () => {
      document.querySelectorAll("#tabs button").forEach((x) => x.classList.toggle("on", x === b));
      document.querySelectorAll(".tab").forEach((t) => (t.hidden = t.id !== `tab-${b.dataset.tab}`));
    }),
  );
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
