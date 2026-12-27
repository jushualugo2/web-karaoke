// Singing score: the microphone finds the pitch being sung, and it is compared with the song's
// melody notes. Octaves don't count (a man singing a woman's song an octave lower is singing the
// right notes), and half a semitone either way is in tune.

export const RATE = 20; // checks per second

/** This device's microphone: how loud it is, and the pitch being sung. Nothing is recorded. */
export class Mic {
  constructor(ctx) {
    this.ctx = ctx;
    this.stream = null;
    this.analyser = null;
    this.denied = false; // not allowed, or there is none
    this._buf = null;
    this._patience = 10000;
  }

  /** Browsers only offer the microphone on the device itself or over https. */
  static get possible() {
    return !!navigator.mediaDevices?.getUserMedia;
  }

  /** Asks for the microphone once. Resolves true if it can listen. False without `denied`: another app has it now. */
  async enable() {
    if (this.analyser) return true;
    if (this.denied || !Mic.possible) return false;
    this._tried = performance.now();
    try {
      // One question at a time, also when the next song starts while it is still open.
      this._asking ??= navigator.mediaDevices.getUserMedia({
        // All voice processing off: echo cancelling makes Android switch to "phone call" sound,
        // which plays the music quietly through the wrong speaker on many phones.
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      this.stream = await this._asking;
    } catch (e) {
      this.denied = ["NotAllowedError", "SecurityError", "NotFoundError"].includes(e?.name);
      return false;
    } finally {
      this._asking = null;
    }
    if (this.analyser) return true;
    const stream = this.stream;
    stream.getTracks().forEach((t) => (t.onended = () => stream === this.stream && this.disable())); // taken away
    const src = this.ctx.createMediaStreamSource(stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    src.connect(this.analyser); // measured only, never played back
    this._buf = new Float32Array(this.analyser.fftSize);
    return true;
  }

  /** True while it hears. Else it asks for the microphone again every 2 seconds: a call or another app may have taken it. */
  alive() {
    if (this.analyser) return true;
    if (!this.denied && !this._asking && performance.now() - this._tried > 2000) this.enable();
    return false;
  }

  disable() {
    this._quiet = 0;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.analyser = null;
  }

  /** What is heard right now: rms is the loudness, peak the loudest moment (1 = the most a microphone can
   *  record), f the pitch in Hz (0 when quiet or unclear). */
  read() {
    const buf = this._buf;
    this.analyser.getFloatTimeDomainData(buf);
    let sum = 0, peak = 0;
    for (let i = 0; i < buf.length; i++) {
      sum += buf[i] * buf[i];
      peak = Math.max(peak, Math.abs(buf[i]));
    }
    const rms = Math.sqrt(sum / buf.length);
    if (peak > 0) this._quiet = 0, (this._patience = 10000);
    else if (this.ctx.state === "running") this._silence();
    return { rms, peak, f: rms < 0.008 ? 0 : this._pitch() };
  }

  /** Not even noise: the line is dead (a real microphone always has some). Starts it again, each time more patiently. */
  _silence() {
    const at = performance.now();
    this._quiet ||= at;
    if (at - this._quiet < this._patience) return;
    this._patience = Math.min(this._patience * 2, 120000);
    this.disable();
  }

  /** YIN on a 4x decimated signal. */
  _pitch() {
    const buf = this._buf;
    const D = 4, n = buf.length / D, x = this._x || (this._x = new Float32Array(n));
    for (let i = 0; i < n; i++) x[i] = (buf[i * D] + buf[i * D + 1] + buf[i * D + 2] + buf[i * D + 3]) / 4;
    const sr = this.ctx.sampleRate / D;
    const minLag = Math.floor(sr / 1000), maxLag = Math.min(Math.floor(sr / 75), n >> 1);
    const W = n - maxLag;
    const d = this._d || (this._d = new Float32Array(maxLag + 1));
    let run = 0;
    d[0] = 1;
    for (let lag = 1; lag <= maxLag; lag++) {
      let s = 0;
      for (let i = 0; i < W; i++) { const v = x[i] - x[i + lag]; s += v * v; }
      run += s;
      d[lag] = run ? (s * lag) / run : 1; // cumulative mean normalised difference
    }
    for (let lag = minLag; lag < maxLag; lag++) {
      if (d[lag] < 0.15 && d[lag] <= d[lag + 1]) {
        const a1 = d[lag - 1], b1 = d[lag], c1 = d[lag + 1];
        const shift = (a1 - c1) / (2 * (a1 - 2 * b1 + c1)) || 0;
        return sr / (lag + Math.max(-1, Math.min(1, shift)));
      }
    }
    return 0;
  }
}

/** Compares what was heard with the melody: notes from melodyNotes(). */
export class Judge {
  constructor(notes) {
    this.notes = notes;
    let end = 0;
    this.ends = notes.map((n) => (end = Math.max(end, n.e))); // when all notes up to this one are over
    this.expected = 0; // checks where the melody had a note
    this.voiced = 0; // ... and a voice was heard
    this.hits = 0; // ... and it was in tune (partial credit near misses)
    this.floor = 0; // how loud the room is while nobody should be singing (the music itself)
    this.met = new Set(); // the notes that came by while listening
  }

  /** One check: the song time and key, the loudness and the pitch. */
  check(t, key, rms, f) {
    const n = this.notes;
    let lo = 0, hi = n.length - 1, last = -1; // the latest note that started
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (n[mid].s <= t) { last = mid; lo = mid + 1; } else hi = mid - 1;
    }
    let at = -1;
    for (let i = last; i >= 0 && i >= last - 2 && at < 0; i--) if (t < n[i].e) at = i; // or one before, if it still sounds
    if (at < 0) {
      // The speaker is heard too: learn its level in the breaks (no melody for a good second on
      // either side), so only a voice above it counts. Not in the short gaps between notes, where the voice carries on.
      if (n[last + 1]?.s < t + 1.2 || this.ends[last] > t - 1.2) return;
      this.floor = !this.floor || rms < this.floor ? rms * 0.5 + this.floor * 0.5 : this.floor * 0.97 + rms * 0.03;
      return;
    }
    this.expected++;
    this.met.add(at);
    if (!f || rms < this.floor * 1.25) return;
    this.voiced++;
    let d = (69 + 12 * Math.log2(f / 440) - (n[at].p + key)) % 12;
    if (d > 6) d -= 12;
    if (d < -6) d += 12;
    d = Math.abs(d);
    if (d <= 0.6) this.hits++;
    else if (d <= 1.3) this.hits += 0.5;
  }

  /** { score 0..100, heard } or null when there was too little melody to judge. */
  result() {
    if (this.expected < RATE * 8) return null; // under 8 s of melody played
    const part = this.voiced / this.expected;
    if (part < 0.08) return { heard: false, score: 0 };
    const acc = this.hits / this.voiced;
    const score = Math.round(Math.min(100, 40 + 38 * acc + 22 * Math.min(1, part * 1.4)));
    return { heard: true, score, accuracy: acc, singing: part };
  }
}

/**
 * Scores one song, heard by this device's microphone or by the phone that runs the app.
 * That phone sends its checks over Wi-Fi, and a TV plays the music a bit late: how late isn't known,
 * so the delay that fits the singing best is used.
 */
const DELAYS = [0, 0.1, 0.2, 0.3, 0.4, 0.5];
export class Scorer {
  constructor() {
    this.on = false;
    this.far = null; // the phone's checks: [t, key, rms, f]
    this._timer = 0;
  }

  /** Listens with this device's microphone. `clock()` gives { t, key, playing }. */
  start(notes, mic, clock) {
    this.stop();
    this.far = null;
    this.notes = notes;
    this.judge = new Judge(notes);
    if (!notes.length) return;
    this.on = true;
    this._timer = setInterval(() => {
      const c = clock();
      if (!c.playing || !mic.alive()) return;
      const { rms, f } = mic.read();
      this.judge.check(c.t, c.key, rms, f);
    }, 1000 / RATE);
  }

  /** The phone that runs the app listens: its checks come in with hear(). */
  startFar(notes) {
    this.stop();
    this.notes = notes;
    this.far = [];
    this.on = notes.length > 0;
    this.heardAt = 0;
    // Some melodies have two notes at a time, and only one of them can be met: count those that can.
    const all = new Judge(notes), end = all.ends[notes.length - 1] || 0;
    for (let t = 0; t < end; t += 1 / RATE) all.check(t, 0, 0, 0);
    this.possible = all.met.size;
  }
  hear(t, key, rms, f) {
    this.heardAt = performance.now();
    if (this.on && this.far && this.far.length < RATE * 1800) this.far.push([t, key, rms, f]);
  }

  stop() {
    clearInterval(this._timer);
    this._timer = 0;
    this.on = false;
  }

  /** True when (nearly) all of the melody is over: only the ending music is left. */
  over(t) {
    const n = this.notes || [];
    return n.length > 0 && t >= n[Math.ceil(n.length * 0.95) - 1].e;
  }

  /** As Judge.result(). A phone that heard less than a quarter of the melody gives no score: that wouldn't be fair. */
  result() {
    if (!this.far) return this.judge?.result() || null;
    let best = null;
    for (const late of DELAYS) {
      const j = new Judge(this.notes);
      for (const [t, key, rms, f] of this.far) j.check(t - late, key, rms, f);
      const r = j.met.size * 4 >= this.possible ? j.result() : null;
      if (r && (!best || r.score > best.score)) best = r;
    }
    return best;
  }
}

/** The melody's notes, in seconds, from a parsed song and its melody channel(s). */
export function melodyNotes(midi, channels) {
  if (!channels.length) return [];
  const times = midi.getNoteTimes();
  const ch = channels[0];
  return (times[ch] || [])
    .map((n) => ({ s: n.start, e: n.start + Math.max(0.12, n.length), p: n.midiNote }))
    .sort((a, b) => a.s - b.s);
}
