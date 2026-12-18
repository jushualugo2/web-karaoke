// Singing score: listens through the microphone, finds the pitch being sung and compares it
// with the song's melody notes. Octaves don't count (a man singing a woman's song an octave
// lower is singing the right notes), and half a semitone either way is in tune.

const RATE = 20; // checks per second

export class Scorer {
  constructor(ctx) {
    this.ctx = ctx;
    this.stream = null;
    this.analyser = null;
    this.denied = false;
    this.notes = []; // [{ s, e, p }] melody notes, seconds, sorted by start
    this._buf = null;
    this._timer = 0;
    this.reset();
  }

  get ready() {
    return !!this.analyser;
  }

  /** Browsers only offer the microphone on the device itself or over https. */
  get possible() {
    return !!navigator.mediaDevices?.getUserMedia;
  }

  /** Asks for the microphone once. Resolves true if it can listen. */
  async enable() {
    if (this.analyser) return true;
    if (this.denied || !this.possible) return false;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        // All voice processing off: echo cancelling makes Android switch to "phone call" sound,
        // which plays the music quietly through the wrong speaker on many phones.
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
    } catch {
      this.denied = true;
      return false;
    }
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    src.connect(this.analyser); // measured only, never played back
    this._buf = new Float32Array(this.analyser.fftSize);
    return true;
  }

  disable() {
    this.stop();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.analyser = null;
  }

  reset() {
    this.expected = 0; // checks where the melody had a note
    this.voiced = 0; // ... and a voice was heard
    this.hits = 0; // ... and it was in tune (partial credit near misses)
    this.floor = 0; // how loud the room is while nobody should be singing (the music itself)
  }

  /** Starts scoring a song. `notes` from melodyNotes(); `clock()` gives { t, key, playing }. */
  start(notes, clock) {
    this.stop();
    this.reset();
    this.notes = notes;
    if (!this.analyser || !notes.length) return;
    this._timer = setInterval(() => {
      const c = clock();
      if (c.playing) this._check(c.t, c.key);
    }, 1000 / RATE);
  }

  stop() {
    clearInterval(this._timer);
    this._timer = 0;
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

  _noteAt(t) {
    const n = this.notes;
    let lo = 0, hi = n.length - 1, found = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (n[mid].s <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
    }
    // the latest note that started; also allow the one before if it still sounds
    for (let i = found; i != null && i >= 0 && i >= found - 2; i--) if (t < n[i].e) return n[i];
    return null;
  }

  /** No melody for a good second on either side. */
  _inBreak(t) {
    return !this.notes.some((n) => n.s < t + 1.2 && n.e > t - 1.2);
  }

  _check(t, key) {
    const note = this._noteAt(t);
    if (!note) {
      // The speaker is heard too: learn its level in the breaks, so only a voice above it counts.
      // Not in the short gaps between notes, where the voice carries on.
      if (!this._inBreak(t)) return;
      const rms = this._listen();
      this.floor = !this.floor || rms < this.floor ? rms * 0.5 + this.floor * 0.5 : this.floor * 0.97 + rms * 0.03;
      return;
    }
    this.expected++;
    const f = this._pitch();
    if (!f) return;
    this.voiced++;
    const sung = 69 + 12 * Math.log2(f / 440);
    let d = (sung - (note.p + key)) % 12;
    if (d > 6) d -= 12;
    if (d < -6) d += 12;
    d = Math.abs(d);
    if (d <= 0.6) this.hits++;
    else if (d <= 1.3) this.hits += 0.5;
  }

  _listen() {
    const buf = this._buf;
    this.analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    return Math.sqrt(sum / buf.length);
  }

  /** The sung pitch in Hz, or 0 when quiet or unclear. YIN on a 4x decimated signal. */
  _pitch() {
    const buf = this._buf;
    if (this._listen() < Math.max(0.008, this.floor * 1.25)) return 0;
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

/** The melody's notes, in seconds, from a parsed song and its melody channel(s). */
export function melodyNotes(midi, channels) {
  if (!channels.length) return [];
  const times = midi.getNoteTimes();
  const ch = channels[0];
  return (times[ch] || [])
    .map((n) => ({ s: n.start, e: n.start + Math.max(0.12, n.length), p: n.midiNote }))
    .sort((a, b) => a.s - b.s);
}
