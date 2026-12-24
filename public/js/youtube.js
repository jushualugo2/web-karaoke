// YouTube search, used by the screen and the phone remote.
// Requests go through this app's own server (api/youtube/…), which adds the owner's Google key.
// The key itself never comes back to a browser.
// A pasted YouTube link needs no key: YouTube tells everyone the title of a video (its "oEmbed" address).

const VIDEO_ID = /^[\w-]{11}$/;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** What went wrong, in words a singer understands. `code` says what to do about it. */
export class YouTubeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // nokey | badkey | disabled | quota | offline | video | other
  }
}

function explain(status, data) {
  if (data?.code === "nokey") return new YouTubeError("nokey", "YouTube search needs a Google key first.");
  if (data?.code === "offline") return new YouTubeError("offline", "Can't reach YouTube. Check the internet connection.");
  const err = data?.error || {};
  const why = [err.status, ...(err.errors || []).map((e) => e.reason), ...(err.details || []).map((d) => d.reason)].join(" ");
  if (/API_KEY_INVALID|keyInvalid|keyExpired/i.test(why)) return new YouTubeError("badkey", "Google says this key is not valid. Copy it again and paste all of it.");
  if (/SERVICE_DISABLED|accessNotConfigured/i.test(why)) return new YouTubeError("disabled", "The key is fine, but YouTube is not turned on for it. Do step 1 again, wait a few minutes, then try again.");
  if (/API_KEY_\w*BLOCKED|ipRefererBlocked|ACCESS_DENIED/i.test(why)) return new YouTubeError("badkey", "This key is not allowed to search YouTube. In Google, set it to allow “YouTube Data API v3” and no other limits.");
  if (/quotaExceeded|dailyLimitExceeded|rateLimitExceeded|RATE_LIMIT_EXCEEDED|RESOURCE_EXHAUSTED/i.test(why) || status === 429) {
    return new YouTubeError("quota", "Today's free YouTube searches are used up. They come back tomorrow.");
  }
  return new YouTubeError("other", "YouTube search did not work. Try again in a moment.");
}

async function call(path, options) {
  let r, data;
  try {
    r = await fetch(`api/youtube/${path}`, options);
    data = await r.json();
  } catch {
    throw new YouTubeError("offline", "Can't reach the karaoke app.");
  }
  if (!r.ok) throw explain(r.status, data);
  return data;
}

const get = (what, params) => call(`${what}?${new URLSearchParams(params)}`);

/** "PT4M33S" → 273 seconds */
export function parseDuration(iso) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || "");
  return m ? (Number(m[1]) || 0) * 86400 + (Number(m[2]) || 0) * 3600 + (Number(m[3]) || 0) * 60 + (Number(m[4]) || 0) : 0;
}
export function clock(sec) {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = String(Math.floor(sec % 60)).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

const tidy = (q) => String(q).trim().replace(/\s+/g, " ").slice(0, 100);
const recent = new Map(); // searches of this visit, so going back costs nothing

/**
 * Karaoke videos for a title or artist: [{ id, title, by, sec }].
 * Only videos their owners allow in other apps, because the rest would refuse to play.
 */
export async function searchYouTube(text) {
  const typed = tidy(text);
  if (!typed) return [];
  const q = /karaoke|videoke|minus ?one|instrumental/i.test(typed) ? typed : `${typed} karaoke`;
  const k = q.toLowerCase();
  if (recent.has(k)) return recent.get(k);
  const found = await get("search", {
    part: "snippet", type: "video", videoEmbeddable: "true", videoSyndicated: "true",
    maxResults: "25", q, fields: "items/id/videoId",
  });
  const ids = (found.items || []).map((i) => i.id?.videoId).filter((id) => VIDEO_ID.test(id));
  if (!ids.length) return [];
  // The search alone gives no length, and titles with &amp; in them: ask for the details too.
  const info = await get("videos", {
    part: "snippet,contentDetails,status", id: ids.join(","),
    fields: "items(id,snippet(title,channelTitle,liveBroadcastContent),contentDetails(duration,contentRating/ytRating),status/embeddable)",
  });
  const byId = new Map((info.items || []).map((v) => [v.id, v]));
  const list = ids.map((id) => byId.get(id)).filter((v) => v && v.status?.embeddable !== false &&
    v.contentDetails?.contentRating?.ytRating !== "ytAgeRestricted" && (v.snippet?.liveBroadcastContent || "none") === "none")
    .map((v) => ({ id: v.id, title: v.snippet?.title || "YouTube video", by: v.snippet?.channelTitle || "", sec: parseDuration(v.contentDetails?.duration) }));
  recent.set(k, list);
  return list;
}

/**
 * The video in a pasted YouTube link: { id }, with id "" when the link is not one video (a playlist,
 * a channel, a link cut short). null when the text has no YouTube link. Text around the link is fine,
 * and of two links the last one counts (it was pasted behind the old one).
 */
export function linkedVideo(text) {
  const found = String(text).split(/(?=https?:\/\/)/i).map(readLink).filter(Boolean);
  return found.filter((v) => v.id).pop() || found.pop() || null;
}
function readLink(text) {
  const m = /\b(?:https?:\/\/)?(?:[\w-]+\.)*(youtube(?:-nocookie)?\.com|youtu\.be)\/(\S*)/i.exec(text);
  if (!m) return null;
  const [path, query = ""] = m[2].split("?");
  const part = path.split(/[/#&]/);
  const id = m[1].toLowerCase() === "youtu.be" ? part[0]
    : /(?:^|&)v=([^&#]*)/.exec(query)?.[1] ?? (/^(shorts|live|embed|v)$/i.test(part[0]) ? part[1] : "");
  return { id: /^[\w-]{11}(?![\w-])/.exec(id || "")?.[0] || "" };
}

/** Tapping a box that holds a link selects it, so the next link replaces it. */
export const selectOldLink = (input) => input.addEventListener("focus", () => linkedVideo(input.value) && input.select());

/** Title and channel of one video, without a key. Fails when its owner doesn't allow it in other apps. */
async function videoFromLink(id) {
  let r;
  try {
    r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`);
  } catch {
    throw new YouTubeError("offline", "Can't reach YouTube. Check the internet connection.");
  }
  if (r.status === 401) throw new YouTubeError("video", "The owner of this video doesn't allow it in other apps. Try another version of the song.");
  if ([400, 403, 404].includes(r.status)) throw new YouTubeError("video", "YouTube can't find this video. It may be private or removed.");
  const v = r.ok && await r.json().catch(() => null);
  if (!v) throw new YouTubeError("other", "YouTube did not answer. Try again in a moment.");
  return cleanVideo({ id, title: v.title, by: v.author_name });
}

/** A video from a search result or a remote's message, made safe to use. null if it isn't one. */
export function cleanVideo(v) {
  if (!v || !VIDEO_ID.test(v.id)) return null;
  return { id: v.id, title: String(v.title || "YouTube video").slice(0, 200), by: String(v.by || "").slice(0, 100), sec: Math.max(0, Number(v.sec) || 0) };
}

const OLD_MS = 25 * 86400e3;
/**
 * The YouTube songs played on this screen, so a link is pasted only once. The ones with a ★ stay on
 * top and are never dropped. Titles are asked again after some weeks: YouTube wants them fresh, and
 * it drops videos that are gone.
 */
export class SavedVideos {
  constructor(key) {
    this.key = key;
    this.list = [];
    try {
      for (const e of JSON.parse(localStorage.getItem(key) || "[]")) {
        const v = cleanVideo(e);
        if (v) this.list.push({ ...v, fav: !!e.fav, at: Number(e.at) || 0, info: Number(e.info) || 0 });
      }
    } catch { /* start again */ }
  }
  _save() {
    this.list.sort((a, b) => b.fav - a.fav || b.at - a.at);
    const favs = this.list.filter((v) => v.fav).length;
    this.list.length = Math.min(this.list.length, Math.max(favs, 60));
    localStorage.setItem(this.key, JSON.stringify(this.list));
  }
  _entry(video) {
    let e = this.list.find((v) => v.id === video.id);
    if (!e) this.list.push((e = { ...cleanVideo(video), fav: false, at: 0, info: Date.now() }));
    return e;
  }
  used(video) {
    this._entry(video).at = Date.now();
    this._save();
  }
  star(video, on) {
    this._entry(video).fav = on;
    this._save();
  }
  /** Forgets the ones without a ★. */
  clear() {
    this.list = this.list.filter((v) => v.fav);
    this._save();
  }
  async freshen() {
    for (const v of this.list.filter((e) => Date.now() - e.info > OLD_MS)) {
      try {
        Object.assign(v, await videoFromLink(v.id), { info: Date.now() });
      } catch (e) {
        if (e.code !== "video") return; // no internet: next time
        this.list = this.list.filter((x) => x !== v);
      }
      this._save();
    }
  }
}

/** Picture, title, channel and length of one result. */
export function videoInfo(v) {
  return `<span class="yt-pic"><img src="https://i.ytimg.com/vi/${v.id}/mqdefault.jpg" alt="" loading="lazy" width="96" height="54">${v.sec ? `<em>${clock(v.sec)}</em>` : ""}</span>` +
    `<div class="yt-meta"><b>${esc(v.title)}</b><span>${esc(v.by)}</span></div>`;
}

const KEY_BUTTON = (text, br) => `${br ? "<br>" : ""}<button type="button" class="yt-key" data-yt-key>${text}</button>`;

export const hasKey = async () => !!(await call("key")).set;
const saveKey = (key) => call("key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });

/** Saves a pasted key and tries it. A key Google refuses is not kept. */
async function tryKey(key) {
  await saveKey(key);
  try {
    await get("videos", { part: "id", id: "jNQXAC9IVRw", fields: "items/id" }); // does not use up a search
  } catch (e) {
    if (e.code === "badkey") await saveKey("").catch(() => {});
    throw e;
  }
}

/**
 * The one-time setup: how to get a free Google key, and a box to paste it in.
 * done(message) is called when the key works, or when the user goes back.
 */
export function keySetup(root, { changing = false, back = changing, done }) {
  const link = (url, text) => `<a href="${url}" target="_blank" rel="noopener">${text}</a>`;
  root.innerHTML = `<div class="yt-setup">
    ${changing ? "" : `<h3>Paste a YouTube link</h3>
    <p>In YouTube, open a song and tap <b>Share</b> → ${window.Android ? "<b>Web Karaoke</b>. Or tap <b>Copy link</b> and paste it" : "<b>Copy link</b>. Paste it"} in the box above. No setup needed.</p>`}
    <h3>${changing ? "Change the Google key" : "Or set up search by name"}</h3>
    <p>Do this once. You need a Google account. The key is free, for about 100 searches a day.</p>
    <ol>
      <li>Open ${link("https://console.cloud.google.com/apis/library/youtube.googleapis.com", "YouTube Data API v3")}, sign in, make a project (any name), then tap <b>Enable</b>.</li>
      <li>Open ${link("https://console.cloud.google.com/apis/credentials", "Credentials")}, then <b>Create credentials</b> → <b>API key</b>. If it asks, allow <b>YouTube Data API v3</b> only.</li>
      <li>Copy the key and paste it here:</li>
    </ol>
    <form><input type="text" name="key" placeholder="Paste the key" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Google key"><button type="submit" class="primary">Save</button></form>
    <p class="yt-msg" role="status"></p>
    ${back ? `<div class="yt-links"><button type="button" data-k="back">Back</button>${changing ? '<button type="button" data-k="remove">Remove the key</button>' : ""}</div>` : ""}
    <p class="yt-terms">The key stays on the phone or PC that runs the app. Keep it to yourself. Uses YouTube API Services: ${link("https://www.youtube.com/t/terms", "YouTube Terms")} · ${link("https://policies.google.com/privacy", "Google Privacy")}</p>
  </div>`;
  const form = root.querySelector("form"), input = form.elements.key, msg = root.querySelector(".yt-msg"), save = form.querySelector("button");
  const say = (text, bad) => { msg.textContent = text; msg.classList.toggle("bad", !!bad); };
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const key = input.value.trim();
    if (!/^[\w.-]{20,200}$/.test(key)) return say("That doesn't look like a key. It is one long word, often starting with AIza.", true);
    save.disabled = true;
    say("Checking the key with Google…");
    try {
      await tryKey(key);
      input.value = "";
      recent.clear();
      done("YouTube search is ready");
    } catch (err) {
      say(err.message, true);
    } finally {
      save.disabled = false;
    }
  });
  root.querySelector('[data-k="back"]')?.addEventListener("click", () => done(""));
  root.querySelector('[data-k="remove"]')?.addEventListener("click", async () => {
    try {
      await saveKey("");
      done("The key is removed");
    } catch (err) {
      say(err.message, true);
    }
  });
}

/**
 * The YouTube results list, the same on the screen and on the remote.
 * row(video, index) returns the buttons of a row; the caller handles clicks on them.
 * saved() returns the songs used before ([{ id, title, by, sec, fav }]): they show until something is searched.
 * clear() forgets the ones without a ★ (optional).
 */
export class YouTubeResults {
  constructor(root, { row, toast, focusSearch, warning, saved, clear }) {
    this.root = root;
    this.row = row;
    this.toast = toast;
    this.warning = warning ? `<div class="yt-note small">${esc(warning)}</div>` : "";
    this.focusSearch = focusSearch || (() => {});
    this.saved = saved || (() => []);
    this.clear = clear;
    this.list = [];
    this.shown = null; // the search text whose results are on screen
    this.ready = null; // is there a key? null = not asked yet
    this.atHome = false; // the saved songs (or the hint) are on screen
    root.addEventListener("click", (e) => {
      if (e.target.closest("[data-yt-key]")) this.setup(this.ready === true);
      if (e.target.closest("[data-yt-clear]")) this.clear();
    });
  }

  _show(html, home = false) {
    this.atHome = home;
    this.root.innerHTML = html;
    if (!home) this.root.scrollTop = 0;
  }
  _rows(list) {
    this.list = list;
    return `${this.warning}<div class="yt-list">${list.map((v, i) => `<div class="yt-row" data-yt="${i}">${videoInfo(v)}${this.row(v, i)}</div>`).join("")}</div>`;
  }
  /** Marks the ★ songs, and shows the saved list again when songs came or went. */
  refresh() {
    const saved = this.saved();
    const ids = (l) => l.map((v) => v.id).sort().join();
    if (this.atHome && ids(saved) !== ids(this.list)) return this.home();
    this._stars();
  }
  _stars() {
    const favs = new Set(this.saved().filter((v) => v.fav).map((v) => v.id));
    this.root.querySelectorAll("[data-yt]").forEach((r) => {
      const on = favs.has(this.list[Number(r.dataset.yt)]?.id);
      r.classList.toggle("fav", on);
      const b = r.querySelector('[data-do="fav"]');
      if (!b) return;
      b.textContent = on ? "★" : "☆";
      b.title = on ? "Remove from favorites" : "Add to favorites";
      b.setAttribute("aria-pressed", String(on));
    });
  }

  /** Before a search: the songs used before, or how to begin. */
  home() {
    this.shown = null;
    this._turn = (this._turn || 0) + 1; // an answer still under way is no longer wanted
    const saved = this.saved().slice();
    if (!saved.length) {
      this.list = [];
      if (!this.ready) return this.setup(false);
      this.note("Type a song or singer, then tap Search. Or paste a YouTube link.", KEY_BUTTON("Google key", true));
      this.atHome = true;
      return;
    }
    this._show(`<div class="yt-head">Your YouTube songs</div>${this._rows(saved)}` +
      `<div class="yt-note small">To add a song, paste its YouTube link${this.ready ? " or search for it" : ""}.<br>` +
      `${KEY_BUTTON(this.ready ? "Google key" : "Set up search by name")}` +
      `${this.clear && saved.some((v) => !v.fav) ? ' <button type="button" class="yt-key" data-yt-clear>Clear songs without ★</button>' : ""}</div>`, true);
    this._stars();
  }

  /** Opens the tab: the last results, or the start. */
  async open() {
    if (this.shown !== null) return;
    if (this.ready !== true) { // the key may have been added on another device meanwhile
      try {
        this.ready = await hasKey();
      } catch (e) {
        if (!this.saved().length) return this.note(e.message);
      }
      if (this.shown !== null) return; // a link was pasted meanwhile
    }
    this.home();
  }

  setup(changing) {
    this.atHome = false;
    keySetup(this.root, {
      changing,
      back: changing || this.saved().length > 0,
      done: async (message) => {
        if (message) this.toast(message);
        this.ready = null;
        this.shown = null;
        await this.open();
        if (this.ready) this.focusSearch();
      },
    });
  }

  note(text, more = "") {
    this._show(`<div class="yt-note">${esc(text)}${more}</div>`);
  }

  /** Shows the one video of a pasted link. */
  async showLink(id) {
    if (!id) {
      this.shown = null;
      return this.note("This link is not a single video. In YouTube, open the song and tap Share → Copy link.");
    }
    const what = `link ${id}`;
    if (what === this.shown) return;
    const turn = (this._turn = (this._turn || 0) + 1);
    this.shown = what;
    this.list = [];
    this.note("Looking at the link…");
    try {
      const v = await videoFromLink(id);
      if (turn !== this._turn) return;
      this._show(this._rows([v]) + '<div class="yt-note small">A video may start with an ad.<br>Paste another link, or type a song name to search.</div>');
      this._stars();
    } catch (e) {
      if (turn !== this._turn) return;
      this.shown = null; // the same link can be tried again
      this.note(e.message);
    }
  }

  async search(text) {
    const link = linkedVideo(text);
    if (link) return this.showLink(link.id);
    const q = tidy(text);
    if (q && q === this.shown) return;
    if (this.ready !== true) {
      this.shown = null;
      await this.open();
    }
    if (!q) return this.home();
    if (this.ready === false) {
      this.toast("Search by name needs a Google key. A pasted link works without it.");
      return this.setup(false);
    }
    if (!this.ready) return;
    const turn = (this._turn = (this._turn || 0) + 1);
    this.shown = q;
    this.list = [];
    this.note("Searching YouTube…");
    try {
      const list = await searchYouTube(q);
      if (turn !== this._turn) return;
      if (!list.length) return this.note(`No karaoke videos found for “${q}”.`);
      this._show(`${this._rows(list)}<div class="yt-note small">Results from YouTube. A video may start with an ad.${KEY_BUTTON("Google key", true)}</div>`);
      this._stars();
    } catch (e) {
      if (turn !== this._turn) return;
      this.shown = null; // the same words can be tried again
      if (e.code === "nokey") { this.ready = false; return this.setup(false); }
      this.note(e.message, e.code === "badkey" || e.code === "disabled" ? KEY_BUTTON("Google key", true) : "");
    }
  }
}
