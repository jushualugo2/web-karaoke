// The phone that runs the app listens for the score, whatever screen shows the karaoke: one microphone
// for every singer. (Browsers give the microphone to no other phone on a plain Wi-Fi address.)
// Only how loud and how high the voice is goes to the screen, never the sound.
import { Mic, RATE } from "./score.js";
import { SongClock } from "./live.js";

const GONE_MS = 20000; // no word from a karaoke screen for so long: it was closed, so stop listening
const screenOf = (id) => String(id ?? "").split("-")[0];

export class PhoneMic {
  /** onChange(status): "" | "on" | "denied" | "busy" (another app has it) | "tap" (the browser wants a touch
   *  first). onLevel(0..1). */
  constructor({ onChange, onLevel }) {
    this.onChange = onChange;
    this.onLevel = onLevel;
    this.asks = new Set(); // the karaoke screens that want a score now
    this.songs = new Map(); // what each screen plays: { id, clock, batch }
    this.wanted = false;
    this.status = "";
    this.level = 0;
  }

  /** What a karaoke screen is doing now. Another screen where nothing plays doesn't end the listening. */
  state(s) {
    const screen = String(s.screen ?? "");
    if (s.listen) this.asks.add(screen);
    else this.asks.delete(screen);
    this._want(this.asks.size > 0);
  }
  /** A page from before an update says no name. */
  _asked(screen) {
    return this.asks.has(screen) || this.asks.has("");
  }

  _want(on) {
    if (on === this.wanted) return;
    this.wanted = on;
    if (on) return this._start();
    this._stop();
  }

  _stop() {
    clearInterval(this.timer);
    this.mic?.disable();
    for (const s of this.songs.values()) this._send(s);
    this._say("");
  }

  _say(status) {
    if (status === this.status) return;
    this.status = status;
    this.onChange(status);
  }
  _look() {
    if (!this.wanted || this.asleep) return;
    this._say(this.mic.denied ? "denied" : !this.mic.analyser ? "busy" : this.ctx.state === "running" ? "on" : "tap");
  }

  async _start() {
    this.asleep = false;
    this.began = performance.now();
    this.ctx ??= new AudioContext();
    this.mic ??= new Mic(this.ctx);
    this.ctx.onstatechange = () => this._look();
    await this.mic.enable();
    if (!this.wanted) return this._stop();
    this.ctx.resume();
    this._look();
    clearInterval(this.timer);
    if (!this.mic.denied) this.timer = setInterval(() => this._check(), 1000 / RATE);
  }

  /** A touch on the message: ask again, or wake up. */
  retry() {
    if (!this.wanted || !this.mic) return;
    if (this.mic.analyser) return this.ctx.resume();
    this.mic.denied = false;
    this._start();
  }

  /** A time message from a karaoke screen. */
  time(m) {
    const screen = screenOf(m.id);
    let s = this.songs.get(screen);
    if (s?.id !== m.id) {
      if (s) this._send(s);
      this.songs.set(screen, (s = { id: m.id, clock: new SongClock(), batch: [] }));
    }
    s.clock.sync(m, performance.now());
    if (this.wanted && this.asleep && this._asked(screen)) this._start();
  }

  _check() {
    const at = performance.now(), live = [];
    let heard = this.began;
    for (const [screen, s] of this.songs) {
      if (at - s.clock.heard > GONE_MS) {
        this.songs.delete(screen);
        continue;
      }
      if (!this._asked(screen)) continue;
      heard = Math.max(heard, s.clock.heard);
      if (s.clock.on && !s.clock.lost(at)) live.push(s);
    }
    if (at - heard > GONE_MS) {
      this.asleep = true; // the next time message wakes it
      return this._stop();
    }
    if (this.ctx.state !== "running" && at - (this.woke || 0) > 2000) {
      this.woke = at;
      this.ctx.resume();
    }
    const hears = this.mic.alive();
    this._look();
    if (!hears || document.hidden || this.ctx.state !== "running" || !live.length) return this._level(0);
    const { rms, peak, f } = this.mic.read();
    this._level(peak);
    for (const s of live) {
      s.batch.push([Math.round(s.clock.now(at) * 100) / 100, Math.round(rms * 1e4) / 1e4, Math.round(f * 10) / 10]);
      if (s.batch.length >= RATE) this._send(s);
    }
  }

  /** The level bar, in decibels as on a mixer: full only when the sound is too loud for the microphone.
   *  It falls slowly, so that a short peak can be seen. */
  _level(peak) {
    const now = peak > 0.01 ? Math.min(1, 1 + Math.log10(peak) / 2) : 0;
    this.level = Math.max(now, this.level - 0.05);
    this.onLevel(this.level);
  }

  _send(s) {
    if (!s.batch.length) return;
    const body = JSON.stringify({ id: s.id, heard: s.batch });
    s.batch = [];
    fetch("api/mic", { method: "POST", headers: { "Content-Type": "application/json" }, body }).catch(() => {});
  }
}

const SAYS = {
  on: "🎤 Listening for the score", denied: "🎤 No microphone, so no score. Tap to allow it",
  busy: "🎤 The microphone is in use. Trying again…", tap: "🎤 Tap to start listening for the score",
};
/** A PhoneMic that shows itself in `bar`: <button><span></span><i></i></button>. */
export function micInBar(bar) {
  const mic = new PhoneMic({
    onChange(status) {
      bar.hidden = !status;
      bar.querySelector("span").textContent = SAYS[status] || "";
      bar.classList.toggle("ask", !!status && status !== "on");
    },
    onLevel: (v) => (bar.querySelector("i").style.clipPath = `inset(0 ${Math.round(100 - v * 100)}% 0 0)`),
  });
  bar.addEventListener("click", () => mic.retry());
  return mic;
}
