// The phone that runs the app listens for the score, whatever screen shows the karaoke: one microphone
// for every singer. (Browsers give the microphone to no other phone on a plain Wi-Fi address.)
// Only how loud and how high the voice is goes to the screen, never the sound.
import { Mic, RATE } from "./score.js";
import { SongClock } from "./live.js";

const GONE_MS = 20000; // no word from the karaoke screen for so long: it was closed, so stop listening

export class PhoneMic {
  /** onChange(status): "" | "on" | "denied" | "tap" (the browser wants a touch first). onLevel(0..1). */
  constructor({ onChange, onLevel }) {
    this.onChange = onChange;
    this.onLevel = onLevel;
    this.clock = new SongClock();
    this.id = ""; // the song the clock is for
    this.wanted = false;
    this.batch = [];
    this.level = 0;
  }

  /** The screen wants a score for the song it plays, or not any more. */
  async want(on) {
    if (on === this.wanted) return;
    this.wanted = on;
    if (on) return this._start();
    this._stop();
  }

  _stop() {
    clearInterval(this.timer);
    this.mic?.disable();
    this.batch = [];
    this.onChange("");
  }

  async _start() {
    this.asleep = false;
    this.began = performance.now();
    this.ctx ??= new AudioContext();
    this.mic ??= new Mic(this.ctx);
    const ok = await this.mic.enable();
    if (!this.wanted) return this._stop();
    if (!ok) return this.onChange("denied");
    this.ctx.onstatechange = () => this.wanted && this.onChange(this.ctx.state === "running" ? "on" : "tap");
    this.ctx.onstatechange();
    this.ctx.resume();
    clearInterval(this.timer);
    this.timer = setInterval(() => this._check(), 1000 / RATE);
  }

  /** A touch on the message: ask again, or wake up. */
  retry() {
    if (!this.wanted || !this.mic) return;
    if (this.mic.analyser) return this.ctx.resume();
    this.mic.denied = false;
    this._start();
  }

  /** A time message from the karaoke screen. */
  time(m) {
    if (m.id !== this.id) {
      this._send();
      this.clock.reset();
      this.id = m.id;
    }
    this.clock.sync(m, performance.now());
    if (this.wanted && this.asleep) this._start();
  }

  _check() {
    const at = performance.now();
    if (at - Math.max(this.clock.heard, this.began) > GONE_MS) {
      this.asleep = true;
      return this._stop();
    }
    if (document.hidden || this.ctx.state !== "running" || !this.clock.on || this.clock.lost(at)) return this._level(0);
    const { rms, peak, f } = this.mic.read();
    this._level(peak);
    this.batch.push([Math.round(this.clock.now(at) * 100) / 100, Math.round(rms * 1e4) / 1e4, Math.round(f * 10) / 10]);
    if (this.batch.length >= RATE) this._send();
  }

  /** The level bar, in decibels as on a mixer: full only when the sound is too loud for the microphone.
   *  It falls slowly, so that a short peak can be seen. */
  _level(peak) {
    const now = peak > 0.01 ? Math.min(1, 1 + Math.log10(peak) / 2) : 0;
    this.level = Math.max(now, this.level - 0.05);
    this.onLevel(this.level);
  }

  _send() {
    if (!this.batch.length) return;
    const body = JSON.stringify({ id: this.id, heard: this.batch });
    this.batch = [];
    fetch("api/mic", { method: "POST", headers: { "Content-Type": "application/json" }, body }).catch(() => {});
  }
}
