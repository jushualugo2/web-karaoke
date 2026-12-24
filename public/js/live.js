// The Live view of the phone remote: the words of the song on the karaoke screen, in time with it.
import { drawSyllables } from "./syllables.js";

const COUNT_IN = 4; // seconds of dots before the first word
const GAP = 5; // seconds without singing that get a line of their own
const LOST_MS = 7000; // the screen sends its time every 2 s

/**
 * The song time on the karaoke screen, worked out from the messages it sends now and then.
 * A message can only be late, never early: of the last few, the one that arrived fastest is right.
 * When the music itself skips or stands still, the screen says so ("jump").
 */
export class SongClock {
  constructor() {
    this.reset();
  }
  reset() {
    this.on = false;
    this.t = 0;
    this.rate = 1;
    this.off = [];
    this.heard = -Infinity;
  }
  sync({ t, rate = 1, on, jump }, at) {
    const off = t - (rate * at) / 1000;
    if (jump || on !== this.on || rate !== this.rate) this.off = [];
    this.off = [...this.off.slice(-7), off];
    Object.assign(this, { t, rate, on, heard: at });
  }
  now(at) {
    return this.on ? Math.max(...this.off) + (this.rate * at) / 1000 : this.t;
  }
  lost(at) {
    return at - this.heard > LOST_MS;
  }
}

/** Keeps the phone's screen on. The proper way needs https; over Wi-Fi a playing video does the same. Nobody sees it. */
class StayAwake {
  constructor(root) {
    this.root = root;
    this.wanted = false;
    document.addEventListener("visibilitychange", () => this.wanted && !document.hidden && this.start());
  }
  async start() {
    this.wanted = true;
    try {
      const lock = await navigator.wakeLock.request("screen");
      if (this.wanted) this.lock = lock;
      else lock.release();
      return;
    } catch { /* not allowed here */ }
    if (!this.wanted) return;
    // Made only when needed: Android's browser view fills an idle video with a big play button.
    if (!this.video) {
      const c = document.createElement("canvas");
      if (!c.captureStream) return;
      c.width = c.height = 16;
      const g = c.getContext("2d");
      let n = 0;
      this.draw = () => {
        g.fillStyle = n++ % 2 ? "#000" : "#111";
        g.fillRect(0, 0, 16, 16);
      };
      this.draw();
      const v = (this.video = document.createElement("video"));
      v.muted = true;
      v.setAttribute("playsinline", "");
      v.setAttribute("aria-hidden", "true");
      v.srcObject = c.captureStream();
      this.root.prepend(v);
    }
    clearInterval(this.timer);
    this.timer = setInterval(this.draw, 1000);
    this.video.play().catch(() => {});
  }
  stop() {
    this.wanted = false;
    this.lock?.release();
    this.lock = null;
    clearInterval(this.timer);
    this.video?.pause();
  }
}

const clockText = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export class LiveView {
  /** skip() skips the intro or interlude. */
  constructor(root, { skip }) {
    this.root = root;
    this.text = root.querySelector("#lvText");
    this.bar = root.querySelector("#lvBar i");
    this.awake = new StayAwake(root);
    this.clock = new SongClock();
    this.song = {}; // what the karaoke screen plays: { id, title, …, lines }
    this.lines = [];
    this.next = null; // the first reserved song
    this.open = false;
    this._hold = 0;
    // Reading ahead by hand: the page follows the song again a moment later.
    for (const ev of ["touchstart", "wheel", "pointerdown"]) this.text.addEventListener(ev, () => (this._hold = performance.now() + 4000), { passive: true });
    this.text.addEventListener("click", (e) => e.target.closest(".lv-skip") && skip());
    new ResizeObserver(() => this.open && (this._fit(), this._center(false))).observe(this.text);
    this._frame = this._frame.bind(this);
  }

  show() {
    this.open = true;
    this.root.hidden = false;
    this.awake.start();
    this.load();
    requestAnimationFrame(this._frame);
  }
  hide() {
    this.open = false;
    this.root.hidden = true;
    this.awake.stop();
  }

  /** Gets the words of the song that is on now. */
  async load() {
    if (!this.open) return;
    const turn = (this._turn = (this._turn || 0) + 1);
    try {
      const song = await (await fetch("api/live", { cache: "no-store" })).json();
      if (turn !== this._turn || song.id === this.song.id) return;
      this.song = song;
      this.clock.reset();
      this._draw();
      if (this._heard?.id === song.id) this.clock.sync(this._heard, this._heard.at);
    } catch { /* the next time message tries again */ }
  }

  /** A time message from the karaoke screen. */
  time(m) {
    m.at = performance.now();
    this._heard = m; // also while closed: opening the view then starts at the right place
    if (m.id === this.song.id) this.clock.sync(m, m.at);
    else this.load();
  }

  /** Colors and letters as on the karaoke screen; the size is this phone's own. */
  look({ base, sung, font, upper }) {
    const s = this.root.style;
    s.setProperty("--ly-base", base);
    s.setProperty("--ly-sung", sung);
    s.setProperty("--ly-font", font);
    this.text.classList.toggle("upper", !!upper);
  }
  size(scale) {
    this.root.style.setProperty("--lv-scale", scale);
    this._fit();
    this._center(false);
  }
  setNext(song) {
    const same = song?.title === this.next?.title && song?.singer === this.next?.singer;
    this.next = song || null;
    if (!same && !this.song.title) this._draw();
  }

  _draw() {
    const { title, artist, yt, ready, lines = [] } = this.song;
    this.lines = [];
    this.focus = -1;
    this.root.classList.toggle("key", !!this.song.midi);
    this.text.scrollTop = 0;
    this.text.textContent = "";
    const add = (cls, text) => {
      const e = document.createElement("div");
      e.className = cls;
      e.textContent = text;
      this.text.appendChild(e);
      return e;
    };
    if (!title) {
      add("lv-msg", "Nothing is playing");
      if (this.next) add("lv-note", `Next: ${this.next.singer ? `🎤 ${this.next.singer} – ` : ""}${this.next.title}`);
      return;
    }
    if (yt) {
      const img = document.createElement("img");
      img.alt = "";
      if (/^[\w-]{11}$/.test(yt)) img.src = `https://i.ytimg.com/vi/${yt}/mqdefault.jpg`;
      img.onerror = () => img.remove();
      this.text.appendChild(img);
      add("lv-msg", title);
      add("lv-note", "The words are inside the YouTube video, so they show on the karaoke screen only.");
      return;
    }
    if (!lines.length) {
      add("lv-msg", title);
      add("lv-note", ready ? "This song has no words to show here." : "Getting the words…");
      return;
    }
    add("lv-head", artist ? `${title} – ${artist}` : title);
    let end = 0;
    for (const raw of lines) {
      const syl = raw.map(([t, d, text]) => ({ t, d, text }));
      const last = syl[syl.length - 1];
      const line = { syl, start: syl[0].t, end: last.t + last.d, from: end };
      if (line.start - end > GAP) {
        line.gap = add("lv-gap", "");
        line.gap.innerHTML = '<span>♪ ♪ ♪</span><button type="button" class="lv-skip">Skip ⏩</button>';
      }
      line.el = add("lv-line", "");
      line.spans = drawSyllables(syl, line.el);
      this.lines.push(line);
      end = Math.max(end, line.end);
    }
    add("lv-gap", "♪ ♪ ♪");
    this._fit();
  }

  /** Words wider than the phone: break between syllables; a single huge syllable shrinks its line. */
  _fit() {
    const room = this.text.clientWidth - 30;
    if (room < 1) return;
    for (const l of this.lines) l.el.style.fontSize = "";
    const wide = (e) => Math.max(...e.map((x) => x.offsetWidth)) / room;
    const words = this.lines.map((l) => [...l.el.querySelectorAll(".w")]);
    const over = this.lines.map((l, i) => [words[i].map((x) => x.offsetWidth > room && x.childElementCount > 1), wide(l.spans)]);
    this.lines.forEach((l, i) => {
      words[i].forEach((x, k) => over[i][0][k] && x.classList.add("split"));
      if (over[i][1] > 1) l.el.style.fontSize = `calc(var(--lv-size) / ${over[i][1].toFixed(3)})`;
    });
    for (const l of this.lines) l.tall = l.el.offsetHeight > this.text.clientHeight * 0.6;
  }

  _frame() {
    if (!this.open) return;
    requestAnimationFrame(this._frame);
    const at = performance.now();
    const lost = !!this.song.title && this.clock.heard > 0 && this.clock.lost(at);
    if (lost !== this._lost) this.root.classList.toggle("lost", (this._lost = lost));
    if (lost || this.clock.heard < 0) return;
    const t = this.clock.now(at);
    const d = this._heard?.sec;
    this.bar.style.width = d ? `${Math.min(100, (t / d) * 100).toFixed(1)}%` : "0";
    if (!this.lines.length) return;

    // The line being sung, or the next one as soon as the one before it is done.
    let focus = this.lines.findIndex((l) => t < l.end);
    if (focus < 0) focus = this.lines.length - 1;
    if (focus !== this.focus) {
      const near = Math.abs(focus - this.focus) < 3 && this.focus >= 0;
      this.focus = focus;
      this.lines.forEach((l, i) => {
        l.el.classList.toggle("on", i === focus);
        l.el.classList.toggle("done", i < focus);
        this._sing(l, t);
        if (l.gap) this._gap(l, i === focus ? t : null);
      });
      this._center(near);
    } else if (this._hold && at > this._hold) {
      this._hold = 0;
      this._center(true);
    }
    const line = this.lines[focus];
    this._sing(line, t);
    if (line.gap) this._gap(line, t);
    // Some songs have no line breaks: then the page follows the word instead of the line.
    if (line.tall) {
      const row = this._row(line);
      if (row !== this._lastRow) this._center(true);
      this._lastRow = row;
    }
  }

  /** How far down the word being sung is. */
  _row(line) {
    const i = line.syl.findIndex((s) => s.p < 1);
    return line.spans[i < 0 ? line.spans.length - 1 : i].offsetTop;
  }

  _sing(line, t) {
    line.syl.forEach((s, i) => {
      const p = Math.max(0, Math.min(1, (t - s.t) / s.d));
      if (s.p === p) return;
      s.p = p;
      line.spans[i].style.setProperty("--p", `${(p * 100).toFixed(1)}%`);
    });
  }

  /** The row above a line that follows a break: the time left, then the count-in. */
  _gap(line, t) {
    const left = t == null ? 0 : line.start - t;
    const on = left > 0 && t >= line.from;
    const text = !on ? "♪ ♪ ♪" : left > COUNT_IN ? `Singing in ${clockText(Math.ceil(left))}` : "● ".repeat(Math.ceil(left)).trim();
    if (line.gapText === text) return;
    line.gapText = text;
    line.gap.firstChild.textContent = text;
    line.gap.classList.toggle("on", on);
    line.gap.classList.toggle("dots", on && left <= COUNT_IN);
    line.gap.classList.toggle("long", on && left > COUNT_IN + 5);
  }

  /** Puts the line to sing a bit above the middle, so the next ones can be read ahead. */
  _center(smooth) {
    const line = this.lines[this.focus];
    if (!line || performance.now() < this._hold) return;
    const h = this.text.clientHeight;
    const mid = line.tall ? this._row(line) : line.el.offsetTop + line.el.offsetHeight / 2;
    let top = mid - h * 0.4;
    if (line.gap && !line.tall) top = Math.min(top, line.gap.offsetTop - 8); // the count-in stays in view
    this.text.scrollTo({ top: Math.max(0, top), behavior: smooth ? "smooth" : "auto" });
  }
}
