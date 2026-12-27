// Plays what synth-worker.js makes. The sound is planned a little ahead, so it goes on while the page is busy.
// For pages that can't have an AudioWorklet: http://<phone-ip>:8080 on a TV, a laptop or a touch board.
const SIZE = 4096; // samples in a block: about 90 ms
const LEAD = 0.7, MOST = 1.6; // seconds planned ahead: at first, and when the page keeps being late
const SOON = 0.12; // a start waits this long, so that the second block is there in time

export class WorkerMidi {
  async init(ctx, onEnded) {
    this.ctx = ctx;
    this.onEnded = onEnded;
    this.node = ctx.createGain(); // the volume
    this.node.connect(ctx.destination);
    this.synth = { setSystemParameter: (name, v) => this._tell("param", { name, v }) };
    this.lite = false;
    this.loading = 0; // the song that is fetching its samples now
    this.paused = true;
    this._over = false; // the song has ended, and its last notes fade away
    this.duration = 0;
    this.drops = 0; // how often the sound came too late
    this.busy = 0; // how much of its time the synth needs; from 1 on it can't keep up
    this.lead = LEAD;
    this._songs = this._run = this._ids = 0;
    this._answers = new Map();
    this._plan = []; // blocks that play now or soon
    this._kept = []; // blocks that wait for the end of a pause
    this._at = 0;
    this._fresh();

    this.worker = new Worker(new URL("synth-worker.js", import.meta.url), { type: "module" });
    await new Promise((ok, no) => {
      const late = setTimeout(() => no(new Error("the sound thread didn't start")), 20000);
      this.worker.onmessage = () => (clearTimeout(late), ok());
      this.worker.onerror = (e) => (clearTimeout(late), no(new Error(e.message || "no sound thread here")));
    }).catch((e) => {
      this.worker.terminate();
      throw e;
    });
    this.worker.onmessage = ({ data }) => this._hear(data);
    this.worker.onerror = (e) => {
      console.error("Sound thread:", e.message);
      for (const a of this._answers.values()) a.no(new Error(e.message));
      this._answers.clear();
    };
    await this._ask("init", { rate: ctx.sampleRate, size: SIZE });
  }

  _tell(what, m, move) { this.worker.postMessage({ do: what, ...m }, move || []); }
  _ask(what, m, move) {
    const id = ++this._ids;
    return new Promise((ok, no) => {
      this._answers.set(id, { ok, no });
      this._tell(what, { id, ...m }, move);
    });
  }

  _hear(m) {
    if (m.id) {
      const a = this._answers.get(m.id);
      this._answers.delete(m.id);
      if (m.error) a?.no(new Error(m.error));
      else a?.ok(m.value);
    } else if (m.progress != null) {
      if (m.song === this.loading) this._progress?.(m.progress);
    } else if (m.run === this._run) {
      this._coming--;
      this.busy += (m.ms / ((SIZE / this.ctx.sampleRate) * 1000) - this.busy) * 0.1;
      const sound = this.ctx.createBuffer(2, SIZE, this.ctx.sampleRate);
      sound.copyToChannel(m.L, 0);
      sound.copyToChannel(m.R, 1);
      const b = { sound, t: m.t, speed: m.speed, end: m.end, after: m.after, from: 0 };
      if (this.paused && !this._over) this._kept.push(b);
      else this._put(b);
      this._more();
    }
  }

  // ---------------------------------------------------------------- the plan
  /** What plays from now on gets a volume of its own, so that a cut can fade it out. */
  _fresh() {
    this._out = this.ctx.createGain();
    this._out.connect(this.node);
    this._next = 0; // the sample at which the next block starts; 0: soon
    this._coming = 0; // blocks that were asked for
  }

  _put(b) {
    const { ctx } = this, rate = ctx.sampleRate, now = ctx.currentTime;
    if (this._next && this._next / rate < now + 0.01) { // the block before has ended already: a gap
      this.drops++;
      this.lead = Math.min(MOST, this.lead + 0.3);
      this._next = 0;
    }
    if (!this._next) this._next = Math.ceil((now + SOON) * rate);
    const src = ctx.createBufferSource();
    src.buffer = b.sound;
    src.connect(this._out);
    b.start = this._next / rate; // whole samples: blocks join without a click
    this._next += SIZE - b.from;
    b.stop = this._next / rate;
    b.src = src;
    this._plan.push(b);
    const run = this._run;
    src.onended = () => {
      if (run !== this._run || b.src !== src) return;
      this._plan.splice(this._plan.indexOf(b), 1);
      if (b.end) {
        this._at = this.duration;
        this.paused = this._over = true;
        this.onEnded();
      } else if (!this._over) this._at = this._timeAt(b, b.stop);
      this._more();
    };
    src.start(b.start, b.from / rate);
  }

  /** Asks for as many blocks as are missing. */
  _more() {
    if (this.paused && !this._over) return;
    const last = this._plan[this._plan.length - 1];
    const one = SIZE / this.ctx.sampleRate, ahead = last ? Math.max(0, last.stop - this.ctx.currentTime) : 0;
    const n = Math.ceil((this.lead - ahead) / one) - this._coming;
    if (n <= 0) return;
    this._coming += n;
    this._tell("more", { run: this._run, n });
  }

  /** Silence now. What was planned is given back. */
  _cut() {
    const now = this.ctx.currentTime, out = this._out, old = this._plan;
    out.gain.setTargetAtTime(0, now, 0.008);
    for (const b of old) {
      try { b.src.stop(now + 0.05); } catch { /* has ended */ }
      b.src = null;
    }
    setTimeout(() => out.disconnect(), 300);
    this._plan = [];
    return old;
  }

  // ---------------------------------------------------------------- for the engine
  async loadSoundfont(buffer) {
    await this._ask("bank", { buffer }, [buffer]);
    this.lite = false;
  }
  async loadLite(url) {
    await this._ask("lite", { url: new URL(url, location.href).href });
    this.lite = true;
  }

  /** Gets the song ready; go() starts it. */
  async play(buffer, fileName, rate, onProgress) {
    this.stop();
    const song = (this.loading = ++this._songs);
    this._progress = onProgress;
    try {
      const copy = buffer.slice(0);
      const duration = await this._ask("load", { song, buffer: copy, name: fileName, speed: rate }, [copy]);
      if (this.loading === song) this.duration = duration;
    } finally {
      if (this.loading === song) this.loading = 0;
    }
  }
  go() {
    this.paused = this._over = false;
    this._tell("go", { run: ++this._run });
    this._fresh();
    this._more();
  }

  stop() {
    this.loading = 0;
    this._run++;
    this._cut();
    this._fresh();
    this._kept = [];
    this._at = 0;
    this.paused = true;
    this._over = false;
    this._tell("stop");
  }

  pause() {
    if (this.paused || this.loading) return;
    this._at = this.time;
    this.paused = true;
    const now = this.ctx.currentTime, coming = this._coming;
    for (const b of this._cut()) {
      if (now > b.start) b.from += Math.floor((now - b.start) * this.ctx.sampleRate);
      if (b.from < SIZE) this._kept.push(b);
    }
    this._fresh();
    this._coming = coming;
  }
  resume() {
    if (!this.paused || this.loading || this._over) return;
    this.paused = false;
    for (const b of this._kept.splice(0)) this._put(b);
    this._more();
  }

  _timeAt(b, now) { return b.t + (b.from / this.ctx.sampleRate + Math.max(0, now - b.start)) * b.speed; }
  get time() {
    if (this.loading) return 0;
    if (this.paused) return this._at;
    const now = this.ctx.currentTime, b = this._plan.find((x) => now < x.stop) || this._plan[this._plan.length - 1];
    return b ? Math.min(this._timeAt(b, Math.min(now, b.stop)), this.duration || Infinity) : this._at;
  }
  set time(t) {
    if (this.loading) return;
    this._cut();
    this._fresh();
    this._kept = [];
    this._at = t;
    this._tell("jump", { run: ++this._run, t });
    this._more();
  }

  set rate(v) { this._tell("speed", { v }); }
  set gain(v) { this.node.gain.setTargetAtTime(v, this.ctx.currentTime, 0.01); }
  set key(k) { this._tell("key", { k }); }
  chParam(ch, name, v) { this._tell("channel", { ch, name, v }); }
}
