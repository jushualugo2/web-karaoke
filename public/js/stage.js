// Stage visuals: background (videos / photos / camera), two-line lyrics, countdown.

import { SceneRenderer, SCENE_IDS } from "./scenes.js";

const GROUP_GAP = 7; // seconds of silence that splits lyrics into "pages"
const PRE_ROLL = 4; // seconds lines appear before a group starts
const COUNTDOWN_MIN_GAP = 5;
const INTERLUDE_MIN = 12; // seconds without singing that count as an intro or interlude

// ------------------------------------------------------------------ background
export class Background {
  constructor() {
    this.video = document.getElementById("bgVideo");
    this.camera = document.getElementById("bgCamera");
    this.photoImgs = [...document.querySelectorAll("#bgPhoto img")];
    this.mode = "none";
    this.videos = [];
    this.photos = [];
    this.photoSec = 8;
    this.cameraId = "";
    this._urls = new Map();
    this._photoTimer = null;
    this._photoIdx = -1;
    this._photoFront = 0;
    this._stream = null;
    this.paused = false; // true while a video song is playing
    this.scenes = new SceneRenderer(document.getElementById("bgScene"));
    this.scene = "stage"; // a scene id, or "mix" for a different one each song
    this._mixPick = null;
    this.video.addEventListener("ended", () => this._nextVideo());
    this.video.addEventListener("error", () => setTimeout(() => this._nextVideo(), 500));
  }

  async _url(entry) {
    if (entry.url) return entry.url; // streamed from the server
    if (!this._urls.has(entry.path)) this._urls.set(entry.path, URL.createObjectURL(await entry.file()));
    return this._urls.get(entry.path);
  }

  configure({ mode, videos = [], photos = [], photoSec, cameraId, scene = "stage" }) {
    const changed = mode !== this.mode || videos !== this.videos || photos !== this.photos ||
      cameraId !== this.cameraId || scene !== this.scene;
    this.scene = scene;
    this.photoSec = photoSec;
    if (!changed) return;
    this.mode = mode;
    this.videos = videos || [];
    this.photos = photos || [];
    this.cameraId = cameraId;
    this._apply();
  }

  _stopAll() {
    this.scenes.stop();
    this.video.classList.remove("on");
    this.video.pause();
    clearInterval(this._photoTimer);
    this.photoImgs.forEach((i) => i.classList.remove("on"));
    this.camera.classList.remove("on");
    if (this._stream) {
      this._stream.getTracks().forEach((t) => t.stop());
      this._stream = null;
      this.camera.srcObject = null;
    }
  }

  async _apply() {
    this._stopAll();
    if (this.paused) return;
    if (this.mode === "scene" || (this.mode === "video" && !this.videos.length) || (this.mode === "photo" && !this.photos.length)) {
      // Built-in scene; also stands in when there are no videos or photos yet.
      this.scenes.start(this._sceneId());
    } else if (this.mode === "video" && this.videos.length) {
      this.video.classList.add("on");
      this._nextVideo();
    } else if (this.mode === "photo" && this.photos.length) {
      this._nextPhoto();
      this._photoTimer = setInterval(() => this._nextPhoto(), this.photoSec * 1000);
    } else if (this.mode === "camera") {
      try {
        this._stream = await navigator.mediaDevices.getUserMedia({
          video: this.cameraId ? { deviceId: { exact: this.cameraId } } : { width: 1280, height: 720 },
          audio: false,
        });
        this.camera.srcObject = this._stream;
        this.camera.classList.add("on");
      } catch (e) {
        this.onError?.(`Camera unavailable: ${e.message}`);
      }
    }
  }

  async _nextVideo() {
    if (this.mode !== "video" || !this.videos.length || this.paused) return;
    const entry = this.videos[Math.floor(Math.random() * this.videos.length)];
    this.video.src = await this._url(entry);
    this.video.play().catch(() => {});
  }

  async _nextPhoto() {
    if (!this.photos.length) return;
    this._photoIdx = (this._photoIdx + 1) % this.photos.length;
    const back = this.photoImgs[1 - this._photoFront];
    back.src = await this._url(this.photos[this._photoIdx]);
    back.decode?.().catch(() => {});
    back.classList.add("on");
    this.photoImgs[this._photoFront].classList.remove("on");
    this._photoFront = 1 - this._photoFront;
  }

  _sceneId() {
    if (this.scene !== "mix") return this.scene;
    if (!this._mixPick) this._mixPick = SCENE_IDS[Math.floor(Math.random() * SCENE_IDS.length)];
    return this._mixPick;
  }

  /** Called when a song starts: in "mix" mode, change to another scene. */
  newSong() {
    if (this.scene !== "mix" || !this.scenes.running) return;
    const others = SCENE_IDS.filter((id) => id !== this._mixPick);
    this._mixPick = others[Math.floor(Math.random() * others.length)];
    this.scenes.start(this._mixPick);
  }

  /** Hide the background while a video song uses the screen. */
  setPaused(p) {
    if (p === this.paused) return;
    this.paused = p;
    this._apply();
  }

  nextVideo() {
    this._nextVideo();
  }

  /** Releases cached object URLs (after the folder changes). */
  reset() {
    this._stopAll();
    for (const u of this._urls.values()) URL.revokeObjectURL(u);
    this._urls.clear();
    this.mode = "none";
  }
}

// ------------------------------------------------------------------ lyrics
export class LyricsView {
  constructor(root, countdownEl) {
    this.root = root;
    this.slots = [...root.querySelectorAll(".lyric-line")];
    this.countdownEl = countdownEl;
    this.lines = [];
    this.current = [null, null];
    this.countdownImages = [];
    this.countdownEnabled = true;
    this._lastCountdown = null;
  }

  setUppercase(on) {
    this.slots.forEach((s) => s.classList.toggle("upper", on));
  }

  load(lines) {
    this.lines = lines.map((l) => ({ ...l }));
    // Group lines separated by long gaps; alternate slots within a group.
    let groupStart = 0;
    this.lines.forEach((line, i) => {
      const prev = this.lines[i - 1];
      if (!prev || line.start - prev.end > GROUP_GAP) groupStart = i;
      line.group = groupStart;
      line.slot = (i - groupStart) % 2;
      const k = i - groupStart;
      if (k === 0) line.showFrom = line.start - PRE_ROLL;
      else if (k === 1) line.showFrom = this.lines[groupStart].showFrom;
      else line.showFrom = this.lines[i - 1].start;
      line.countdown = k === 0 && (!prev || line.start - prev.end > COUNTDOWN_MIN_GAP);
    });
    this.lines.forEach((line, i) => {
      const after = this.lines[i + 2];
      line.hideAt = after && after.group === line.group ? after.showFrom : line.end + 1.2;
      // Last line of a group pair should not disappear before its neighbour finishes.
      const next = this.lines[i + 1];
      if (next && next.group === line.group && !after) line.hideAt = Math.max(line.hideAt, next.end + 1.2);
    });
    this.clear();
  }

  clear() {
    this.current = [null, null];
    this.slots.forEach((s) => (s.innerHTML = ""));
    this.countdownEl.hidden = true;
    this._lastCountdown = null;
  }

  /** Re-renders the visible lines, e.g. after the side margin or layout changed. */
  refit() {
    for (let slot = 0; slot < 2; slot++) if (this.current[slot]) this._render(slot, this.current[slot]);
    this.placeCountdown();
  }

  /**
   * The intro or instrumental break the song is in at time t, if it is long enough to
   * mention: { label, left (seconds until the lyrics come back), resumeAt (where to skip to) }.
   */
  interludeAt(t) {
    for (let i = 0; i < this.lines.length; i++) {
      const next = this.lines[i];
      const from = i ? this.lines[i - 1].end : 0;
      if (t < from) return null;
      if (t >= next.start) continue;
      const resumeAt = next.start - PRE_ROLL - 2; // so the lines and the count-in show first
      if (next.start - from < INTERLUDE_MIN || t < from + 1 || t >= resumeAt) return null;
      return { label: i ? "Interlude" : "Intro", left: next.start - t, resumeAt };
    }
    return null;
  }

  get firstStart() {
    return this.lines[0]?.start ?? Infinity;
  }

  _render(slotIdx, line) {
    const el = this.slots[slotIdx];
    this.current[slotIdx] = line;
    if (!line) {
      el.innerHTML = "";
      return;
    }
    const fit = document.createElement("span");
    fit.className = "fit";
    line.syl.forEach((s) => (s._p = undefined)); // new spans: progress must be set again
    // Syllables are grouped into words, so a long line can only break between words.
    let word = null;
    // Karaoke files put the space between words either after a syllable ("See ") or before the
    // next one (" our"): both end the current word.
    line.spans = line.syl.map((s) => {
      const m = /^(\s*)(.*?)(\s*)$/s.exec(s.text);
      const text = m[2] || s.text;
      if (m[2] && m[1]) { fit.appendChild(document.createTextNode(m[1])); word = null; }
      const span = document.createElement("span");
      span.className = "syl";
      const sung = document.createElement("s");
      span.textContent = text;
      sung.textContent = text;
      span.appendChild(sung);
      if (!word) { word = document.createElement("span"); word.className = "w"; fit.appendChild(word); }
      word.appendChild(span);
      if (m[2] && m[3]) { fit.appendChild(document.createTextNode(m[3])); word = null; }
      return span;
    });
    el.style.fontSize = "";
    el.classList.remove("wrap");
    el.replaceChildren(fit);
    // Lines too wide for the screen keep their size and continue on a second row, so the text
    // never jumps between sizes. Only a line needing more than two rows (or one huge word) shrinks.
    const cs = getComputedStyle(el);
    const avail = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 8;
    const w = fit.getBoundingClientRect().width;
    if (!(w > avail && w > 0)) return;
    const base = parseFloat(cs.fontSize);
    {
      el.classList.add("wrap");
      let size = base;
      // rows used = distinct tops of the syllables (they are inline-blocks)
      const rows = () => {
        const tops = line.spans.map((sp) => sp.getBoundingClientRect().top).sort((p, q) => p - q);
        const gap = size * 0.5; // syllables on one row sit within a fraction of the font size
        return tops.reduce((n, t, i) => n + (i && t - tops[i - 1] > gap ? 1 : 0), 1);
      };
      for (let i = 0; i < 14 && rows() > 2; i++) {
        size *= 0.92;
        el.style.fontSize = `${size}px`;
      }
      // a single long word can still be wider than the screen
      const ww = Math.max(...[...fit.querySelectorAll(".w")].map((x) => x.getBoundingClientRect().width));
      if (ww > avail) el.style.fontSize = `${size * (avail / ww)}px`;
    }
  }

  update(t) {
    for (let slot = 0; slot < 2; slot++) {
      let want = null;
      for (const line of this.lines) {
        if (line.slot === slot && t >= line.showFrom && t < line.hideAt) want = line;
        if (line.showFrom > t) break;
      }
      if (want !== this.current[slot]) this._render(slot, want);
      if (want) {
        want.syl.forEach((s, i) => {
          const p = Math.max(0, Math.min(1, (t - s.t) / s.d));
          if (s._p !== p) {
            s._p = p;
            want.spans[i].style.setProperty("--p", `${(p * 100).toFixed(1)}%`);
          }
        });
      }
    }
    this._updateCountdown(t);
  }

  _updateCountdown(t) {
    let n = null;
    let target = null;
    if (this.countdownEnabled) {
      for (const line of this.lines) {
        if (!line.countdown) continue;
        const left = line.start - t;
        if (left > 0 && left <= PRE_ROLL) {
          n = Math.ceil(left);
          target = line;
          break;
        }
        if (left > PRE_ROLL) break;
      }
    }
    if (n === this._lastCountdown) return;
    this._lastCountdown = n;
    if (n == null) {
      this.countdownEl.hidden = true;
      return;
    }
    this.countdownEl.hidden = false;
    const img = this.countdownImages[Math.min(n, this.countdownImages.length - 1)];
    if (this.countdownImages.length) this.countdownEl.innerHTML = `<img src="${img}" alt="${n}">`;
    // The last dot shrinks over its second, so the beat to the first word is visible.
    else this.countdownEl.innerHTML = '<span class="dot"></span>'.repeat(n - 1) + '<span class="dot going"></span>';
    this._countdownLine = target;
    this.placeCountdown();
  }

  /** Puts the countdown just above the first word of the line it counts in. */
  placeCountdown() {
    const line = this._countdownLine;
    const el = this.countdownEl;
    const fit = line && this.current[line.slot] === line && this.slots[line.slot].querySelector(".fit");
    if (!fit || el.hidden) return;
    const stage = el.offsetParent?.getBoundingClientRect() || { left: 0, top: 0 };
    const r = fit.getBoundingClientRect();
    const left = Math.max(8, r.left - stage.left);
    el.style.left = `${left}px`;
    el.style.top = `${r.top - stage.top - el.offsetHeight - r.height * 0.12}px`;
    el.style.bottom = "auto";
    el.classList.add("placed");
  }
}
