// The sounds of the score, made here (no sound files): a drum roll with rising ticks while the number
// counts up, then a fanfare with applause, a short tune, or a soft one. Each is calculated once, in small
// steps while the song plays, so that nothing stops for it; playing it then costs almost nothing.

const LOUD = 1.1; // next to the music
const ROLL_S = 3; // the roll gets louder for so long
const RATE = 24000; // samples per second: enough for these sounds, and half the work
const STEP_MS = 6; // calculate for so long, then let the browser do something else

const pause = () => new Promise((r) => setTimeout(r, 0));
const WAVES = { // [how loud each overtone is]
  triangle: [1, 0, -1 / 9, 0, 1 / 25],
  sawtooth: [1, 1 / 2, 1 / 3, 1 / 4, 1 / 5, 1 / 6, 1 / 7].map((v) => v * 0.64),
  square: [1, 0, 1 / 3, 0, 1 / 5].map((v) => v * 1.27),
};

/** Calculates one sound. `draw(add)` puts in tones and noises: add.tone(f, at, sec, volume, type), add.noise(at, sec, volume, f, q). */
async function mix(sec, draw) {
  const out = new Float32Array(Math.ceil(sec * RATE)), parts = [];
  // Both fade out evenly to a thousandth of their volume.
  const tone = (f, at, len, v, type) => {
    const from = Math.floor(at * RATE), n = Math.min(out.length - from, Math.floor(len * RATE)), fall = Math.pow(0.001 / v, 1 / n);
    WAVES[type].forEach((loud, k) => {
      const w = (2 * Math.PI * f * (k + 1)) / RATE;
      if (!loud || w > 3) return;
      // A sine without Math.sin for every sample: each is worked out from the two before it.
      const c = 2 * Math.cos(w);
      let a = -Math.sin(w), b = 0, g = v * loud;
      for (let i = 0; i < n; i++) {
        out[from + i] += b * g * Math.min(1, i / 288); // starts within 12 ms, without a click
        const next = c * b - a;
        a = b;
        b = next;
        g *= fall;
      }
    });
  };
  const noise = (at, len, v, f, q) => {
    const from = Math.floor(at * RATE), n = Math.min(out.length - from, Math.floor(len * RATE)), fall = Math.pow(0.001 / Math.max(0.0011, v), 1 / n);
    const w = (2 * Math.PI * f) / RATE, alpha = Math.sin(w) / (2 * q), a0 = 1 + alpha, b0 = alpha / a0, a1 = (-2 * Math.cos(w)) / a0, a2 = (1 - alpha) / a0; // band-pass
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, g = v;
    for (let i = 0; i < n; i++) {
      const x = Math.random() * 2 - 1, y = b0 * (x - x2) - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      out[from + i] += y * g;
      g *= fall;
    }
  };
  draw({
    tone: (f, at, len, v = 0.2, type = "triangle") => parts.push(() => tone(f, at, len, v, type)),
    noise: (at, len, v, f, q = 0.8) => parts.push(() => noise(at, len, v, f, q)),
  });
  let t = performance.now();
  for (const part of parts) {
    part();
    if (performance.now() - t < STEP_MS) continue;
    await pause();
    t = performance.now();
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.tanh(out[i]); // never distorted
  const buf = new AudioBuffer({ length: out.length, numberOfChannels: 1, sampleRate: RATE });
  buf.copyToChannel(out, 0);
  return buf;
}

const clap = (add, at, sec, v) => {
  for (let i = 0; i < sec * 70; i++) {
    const x = Math.random() * sec;
    add.noise(at + x, 0.05, v * (1 - (x / sec) * 0.8) * Math.random(), 900 + Math.random() * 1500, 1.5);
  }
};
const SOUNDS = {
  // Goes on at full strength for a slow device, whose number needs longer.
  roll: [8, (add) => { for (let t = 0; t < 7.9; t += 0.055) add.noise(t, 0.07, 0.05 + 0.16 * Math.min(1, t / ROLL_S), 1900 + Math.random() * 300); }],
  tick: [0.12, (add) => add.tone(440, 0, 0.09, 0.09, "square")],
  high: [3.4, (add) => {
    add.noise(0, 0.9, 0.28, 5200, 0.4);
    for (const [f, t] of [[523, 0], [659, 0.13], [784, 0.26], [1047, 0.42]]) {
      const len = t > 0.4 ? 1.5 : 0.3;
      add.tone(f, t, len, 0.2, "sawtooth");
      add.tone(f / 2, t, len, 0.14);
    }
    for (const f of [659, 784]) add.tone(f, 0.42, 1.5, 0.1, "sawtooth");
    clap(add, 0.4, 2.8, 0.5);
  }],
  good: [2.2, (add) => {
    [523, 659, 784, 1047].forEach((f, i) => add.tone(f, i * 0.1, 0.9, 0.22));
    clap(add, 0.4, 1.6, 0.28);
  }],
  low: [1.8, (add) => {
    [[440, 0], [392, 0.22], [349, 0.44]].forEach(([f, t]) => add.tone(f, t, 0.6, 0.2));
    add.tone(523, 0.85, 0.8, 0.16);
  }],
};

export class ScoreSound {
  constructor(engine) {
    this.engine = engine;
    this.out = null; // while a score is shown
  }

  /** Calculates the sounds, once. */
  prepare() {
    this._ready ??= (async () => {
      const buf = {};
      for (const [name, [sec, draw]] of Object.entries(SOUNDS)) buf[name] = await mix(sec, draw);
      this.buf = buf;
    })();
    return this._ready;
  }

  /** The number starts to count. */
  async start() {
    this.stop();
    const { ctx, volume } = this.engine;
    if (!ctx || ctx.state !== "running" || !volume) return; // no sound allowed yet, or wanted
    const out = (this.out = ctx.createGain());
    out.gain.value = LOUD * volume;
    out.connect(ctx.destination);
    await this.prepare();
    if (this.out === out && !this.landed) this.roll = this._play("roll");
  }

  /** The number changed. */
  tick(score) {
    const now = performance.now();
    if (!this.out || !this.buf || now - (this._ticked || 0) < 55) return;
    this._ticked = now;
    this._play("tick", (320 + score * 7) / 440);
  }

  /** The number stands. */
  land(score) {
    this.landed = true;
    if (!this.out || !this.buf) return;
    this.roll?.stop();
    this._play(score >= 88 ? "high" : score >= 65 ? "good" : "low");
  }

  /** The score card goes away, maybe in the middle. */
  stop() {
    const out = this.out;
    this.out = this.roll = null;
    this.landed = false;
    if (!out) return;
    out.gain.setTargetAtTime(0, this.engine.ctx.currentTime, 0.05);
    setTimeout(() => out.disconnect(), 400);
  }

  _play(name, speed = 1) {
    const s = this.engine.ctx.createBufferSource();
    s.buffer = this.buf[name];
    s.playbackRate.value = speed;
    s.connect(this.out);
    s.start();
    return s;
  }
}
