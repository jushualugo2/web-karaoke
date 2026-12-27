// Audio engine: MIDI/KAR through an SF2 synthesizer, plus audio/video files and YouTube videos.
//
// Three MIDI back-ends:
// - WorkletMidi: runs the synth in an AudioWorklet (smooth). Browsers only allow this
//   on secure pages: https:// or http://localhost.
// - WorkerMidi: the synth has a thread of its own and works a little ahead (worker-midi.js). For any
//   other page, like http://<phone-ip>:8080 opened on a TV or laptop.
// - MainThreadMidi: renders in a ScriptProcessorNode, when neither of them starts.
import {
  WorkletSynthesizer, Sequencer,
  SpessaSynthProcessor, SpessaSynthSequencer, SoundBankLoader, BasicSoundBank, BasicMIDI,
} from "../vendor/libs.js";
import { YouTubePlayer } from "./yt-player.js";
import { LiteBank } from "./lite-bank.js";
import { WorkerMidi } from "./worker-midi.js";

// Sound quality presets. Each voice is one sample playing; big soundfonts stack several
// per note, so a slow phone runs out of time and the sound crackles.
export const QUALITY = {
  best: { voiceCap: 350, interpolationType: 2, effectsEnabled: true },   // hermite, reverb + chorus
  balanced: { voiceCap: 160, interpolationType: 0, effectsEnabled: true }, // linear
  light: { voiceCap: 64, interpolationType: 0, effectsEnabled: false },   // for slow phones
};

/**
 * Times a small piece of synth-like work (interpolated sample mixing), in milliseconds.
 * Core counts say little: cheap phones often have 8 slow cores.
 */
let benchMs = null;
export function cpuBench() {
  if (benchMs != null) return benchMs;
  const src = new Float32Array(4096), out = new Float32Array(128);
  for (let i = 0; i < src.length; i++) src[i] = Math.sin(i * 0.05);
  const run = () => {
    const t0 = performance.now();
    for (let v = 0; v < 3000; v++) { // 3000 voice-blocks of 128 samples
      let pos = v % 1000;
      const inc = 1 + (v % 7) * 0.13;
      for (let k = 0; k < 128; k++) {
        const i = pos | 0, f = pos - i;
        out[k] += (src[i] + (src[i + 1] - src[i]) * f) * 0.3;
        pos += inc;
      }
    }
    return performance.now() - t0;
  };
  run(); // warm up the JIT
  benchMs = Math.min(run(), run(), run());
  return benchMs;
}

const BALANCED_ABOVE = 12, LIGHT_ABOVE = 25; // ms. PC 1.2, Infinix X6525B (MT6765) 10.2: plays Best cleanly since the warm-up fix

const LEVELS = ["best", "balanced", "light"];
// Steps down learned on this device when the sound kept dropping (see Engine._watchDrops).
const autoStep = () => Number(localStorage.getItem("wk-auto-step")) || 0;

/** Picks a preset from how fast this device really is, lowered by what playback taught us. */
export function autoQuality() {
  const ms = cpuBench();
  const mem = navigator.deviceMemory || 4;
  const base = mem <= 2 || ms > LIGHT_ABOVE ? "light" : ms > BALANCED_ABOVE ? "balanced" : "best";
  const pick = LEVELS[Math.min(2, LEVELS.indexOf(base) + autoStep())];
  if (!autoQuality.logged) {
    autoQuality.logged = true;
    console.info(`[quality] playbackStats ${typeof AudioContext !== "undefined" && "playbackStats" in AudioContext.prototype}, bench ${ms.toFixed(2)} ms, memory ${mem} GB -> ${pick}`);
  }
  return pick;
}

/** Every instrument a song uses and the keys it plays on it: [{ ch, bank, prog, keys }]. */
export function usedNotes(midi) {
  const ev = [];
  for (const t of midi.tracks) for (const e of t.events) if (e.statusByte >= 0x80 && e.statusByte < 0xf0) ev.push(e);
  ev.sort((a, b) => a.ticks - b.ticks);
  const prog = new Array(16).fill(0), bank = new Array(16).fill(0), out = new Map();
  for (const e of ev) {
    const type = e.statusByte & 0xf0, ch = e.statusByte & 0x0f;
    if (type === 0xc0) prog[ch] = e.data[0];
    else if (type === 0xb0 && e.data[0] === 0) bank[ch] = e.data[1];
    else if (type === 0x90 && e.data[1] > 0) {
      const k = `${ch}|${bank[ch]}|${prog[ch]}`;
      let u = out.get(k);
      if (!u) out.set(k, (u = { ch, bank: bank[ch], prog: prog[ch], keys: new Set() }));
      u.keys.add(e.data[0]);
    }
  }
  return [...out.values()];
}

/**
 * The channels that play the sung melody: a karaoke file's melody plays a note on (almost)
 * every lyric syllable. Returns [] when no channel does. A second channel that doubles the
 * same notes (some files play the melody on two instruments) is included.
 */
export function findMelody(midi) {
  const lyr = [], txt = [], notes = Array.from({ length: 16 }, () => []);
  for (const t of midi.tracks) for (const e of t.events) {
    const sb = e.statusByte;
    if (sb === 0x05 && e.data.length) lyr.push(e.ticks);
    else if (sb === 0x01 && e.data.length && e.data[0] !== 0x40) txt.push(e.ticks);
    else if (sb >= 0x90 && sb < 0xa0 && e.data[1] > 0 && (sb & 15) !== 9) notes[sb & 15].push([e.ticks, e.data[0]]);
  }
  const marks = lyr.length > 10 ? lyr : txt;
  if (marks.length < 10) return [];
  marks.sort((a, b) => a - b);
  const tol = midi.timeDivision / 8; // a 32nd note
  const hits = notes.map((n) => {
    n.sort((a, b) => a[0] - b[0]);
    let j = 0;
    return marks.map((m) => {
      while (j < n.length && n[j][0] < m - tol) j++;
      return j < n.length && n[j][0] <= m + tol ? n[j][1] % 12 : -1;
    });
  });
  const score = hits.map((h) => h.filter((p) => p >= 0).length / marks.length);
  const top = score.indexOf(Math.max(...score));
  if (score[top] < 0.6) return [];
  const same = (ch) => hits[ch].filter((p, i) => p >= 0 && p === hits[top][i]).length / marks.length;
  return score.map((_, ch) => ch).filter((ch) => ch === top || (score[ch] >= 0.9 && same(ch) >= 0.8));
}

export const MELODY_LEVELS = ["off", "soft", "normal", "loud"];
const MELODY_GAIN = { off: 0, soft: 0.4, normal: 1, loud: 2.5 };

const KEY_SYSEX = (k) => [0x7f, 0x7f, 0x04, 0x04, 0x00, 64 + k, 0xf7]; // GM2 master coarse tuning

class WorkletMidi {
  async init(ctx, onEnded) {
    await ctx.audioWorklet.addModule("vendor/spessasynth_processor.min.js");
    this.synth = new WorkletSynthesizer(ctx);
    this.synth.connect(ctx.destination);
    this.seq = new Sequencer(this.synth, { skipToFirstNoteOn: true });
    this.seq.loopCount = 0;
    this.seq.eventHandler.timeDelay = 0;
    this.seq.eventHandler.addEvent("songEnded", "app", onEnded);
    this.hasBank = false;
  }

  async loadSoundfont(buffer) {
    if (this.hasBank) {
      try {
        await this.synth.soundBankManager.deleteSoundBank("main");
      } catch { /* already gone */ }
    }
    await this.synth.soundBankManager.addSoundBank(buffer, "main");
    await this.synth.isReady;
    this.hasBank = true;
  }

  async play(buffer, fileName, rate) {
    const started = new Promise((resolve) => {
      this.seq.eventHandler.addEvent("songChange", "app-start", () => resolve());
      setTimeout(resolve, 4000);
    });
    await this._warmUp(buffer, fileName);
    this.seq.loadNewSongList([{ binary: buffer, fileName }]);
    await started;
    this.seq.loopCount = 0;
    this.seq.playbackRate = rate;
    this.seq.currentTime = 0;
    this.seq.play();
  }

  /**
   * The synth prepares an instrument's samples the first time a note uses it, on the audio
   * thread. Mid-song that stalls the sound: chunks get dropped and the music lurches and smears.
   * So before the song starts, play every instrument and key it needs once, silently.
   */
  async _warmUp(buffer, fileName) {
    let midi;
    try {
      midi = BasicMIDI.fromArrayBuffer(buffer.slice(0), fileName);
    } catch {
      return; // the song loader will report a bad file
    }
    const s = this.synth;
    s.setSystemParameter("gain", 0);
    for (const u of usedNotes(midi)) {
      s.controllerChange(u.ch, 0, u.bank);
      s.programChange(u.ch, u.prog);
      for (const k of u.keys) s.noteOn(u.ch, k, 1);
      s.stopAll(true);
    }
    await s.getSnapshot(); // answers once the synth has handled all of the above
    s.reset();
    s.setSystemParameter("gain", this._gain ?? 1);
  }

  stop() {
    this.seq.pause();
    this.synth.stopAll(true);
  }
  pause() { this.seq.pause(); }
  resume() { this.seq.play(); }
  get paused() { return this.seq.paused; }
  get time() { return this.seq.currentHighResolutionTime; }
  set time(t) { this.seq.currentTime = t; }
  get duration() { return this.seq.duration || 0; }
  set rate(r) { this.seq.playbackRate = r; }
  set gain(v) { this._gain = v; this.synth.setSystemParameter("gain", v); }
  chParam(ch, name, v) { this.synth.midiChannels[ch]?.setSystemParameter(name, v); }
  set key(k) {
    this.synth.lockMIDIParameter("keyShift", false);
    this.synth.systemExclusive(KEY_SYSEX(k));
    this.synth.lockMIDIParameter("keyShift", true);
  }
}

class MainThreadMidi {
  async init(ctx, onEnded) {
    this.ctx = ctx;
    await BasicSoundBank.ready;
    this.synth = new SpessaSynthProcessor(ctx.sampleRate);
    await this.synth.ready;
    this.seq = new SpessaSynthSequencer(this.synth);
    this.seq.loopCount = 0;
    this.seq.onEventCall = (e) => e.type === "songEnded" && onEnded();
    this.bufferSize = 4096;
    this.node = ctx.createScriptProcessor(this.bufferSize, 0, 2);
    this.node.onaudioprocess = (ev) => this._render(ev.outputBuffer);
    this.node.connect(ctx.destination);
    this.hasBank = false;
    this.lite = null; // a LiteBank: every song first fetches its samples
    this.loading = 0; // the song that is doing that now
    this._songs = 0;
  }

  _render(out) {
    const L = out.getChannelData(0);
    const R = out.getChannelData(1);
    L.fill(0);
    R.fill(0);
    for (let i = 0; i < L.length; i += 128) {
      this.seq.processTick();
      this.synth.process(L, R, i, Math.min(128, L.length - i));
    }
  }

  async loadSoundfont(buffer) {
    this._setBank(SoundBankLoader.fromArrayBuffer(buffer), null);
  }

  async loadLite(url) {
    const lite = await LiteBank.open(url);
    this._setBank(lite.bank, lite);
  }

  _setBank(bank, lite) {
    if (this.hasBank) {
      try {
        this.synth.soundBankManager.deleteSoundBank("main");
      } catch { /* already gone */ }
    }
    this.synth.soundBankManager.addSoundBank(bank, "main");
    this.hasBank = true;
    this.lite = lite;
  }

  async play(buffer, fileName, rate, onProgress) {
    const midi = BasicMIDI.fromArrayBuffer(buffer, fileName);
    this.synth.stopAll(true);
    if (this.lite) {
      const me = (this.loading = ++this._songs);
      try {
        await this.lite.load(midi, this.synth, onProgress, () => this.loading !== me);
        if (this.loading !== me) return; // stopped, or another song
      } finally {
        if (this.loading === me) this.loading = 0;
      }
    }
    try { midi.preloadSynth(this.synth); } catch { /* plays anyway, just prepares samples later */ }
    this.seq.loadNewSongList([midi]);
    this.seq.loopCount = 0;
    this.seq.playbackRate = rate;
    this.seq.currentTime = 0;
    this.seq.play();
  }

  stop() {
    this.loading = 0;
    this.seq.pause();
    this.synth.stopAll(true);
  }
  pause() { this.seq.pause(); }
  resume() { if (!this.loading) this.seq.play(); }
  get paused() { return this.seq.paused; }
  // The rendered time runs one buffer ahead of what is heard.
  get time() { return this.loading ? 0 : Math.max(0, this.seq.currentTime - (this.bufferSize / this.ctx.sampleRate) * this.seq.playbackRate); }
  set time(t) { this.seq.currentTime = t; }
  get duration() { return this.seq.duration || 0; }
  set rate(r) { this.seq.playbackRate = r; }
  set gain(v) { this.synth.setSystemParameter("gain", v); }
  chParam(ch, name, v) {
    const c = this.synth.midiChannels[ch];
    if (c?.setSystemParameter) c.setSystemParameter(name, v);
    else if (c) { c.systemParameters[name] = v; if (name === "isMuted" && v) c.stopAllNotes?.(true); }
  }
  set key(k) {
    this.synth.lockMIDIParameter("keyShift", false);
    this.synth.systemExclusive(KEY_SYSEX(k));
    this.synth.lockMIDIParameter("keyShift", true);
  }
}

export class Engine {
  constructor(mediaEl, ytBox) {
    this.media = mediaEl; // <video> used for audio/video songs
    this.yt = new YouTubePlayer(ytBox);
    this.yt.onEnded = () => this.mode === "youtube" && this._finish();
    this.ctx = null;
    this.midi = null;
    this.mode = null; // "midi" | "media" | "youtube" | null
    this.key = 0;
    this.melody = "off"; // the sung melody (guide): off | soft | normal | loud
    this.melodyChannels = []; // where it is in the current song
    this.tempo = 1;
    this.volume = 0.8;
    this.soundfontName = "";
    this.backend = "";
    this.onEnded = () => {};
    this._endToken = 0;
    this._initPromise = null;
    this.media.addEventListener("ended", () => this.mode === "media" && this._finish());
  }

  get hasSoundfont() {
    return !!this.soundfontName;
  }

  init() {
    this._initPromise ??= this._init();
    return this._initPromise;
  }

  async _init() {
    this.ctx = new AudioContext({ latencyHint: "playback" });
    const onEnded = () => this.mode === "midi" && this._finish();
    const ways = [["worker", WorkerMidi], ["main-thread", MainThreadMidi]];
    if (window.isSecureContext && this.ctx.audioWorklet) ways.unshift(["worklet", WorkletMidi]);
    for (const [name, Way] of ways) {
      try {
        const midi = new Way();
        await midi.init(this.ctx, onEnded);
        this.midi = midi; // only now: a phone may already ask for another key or volume
        this.backend = name;
        break;
      } catch (e) {
        if (Way === MainThreadMidi) throw e;
        console.warn(`Synth: no ${name}`, e);
      }
    }
    this.midi.gain = this.volume;
    this._applyQuality();
  }

  /** True while a MIDI song is audibly playing. */
  get beating() {
    return this.mode === "midi" && !this.paused;
  }

  /** "auto", "best", "balanced" or "light". Choosing Auto again forgets what it learned. */
  setQuality(q) {
    if (q === "auto" && this.quality && this.quality !== "auto") localStorage.removeItem("wk-auto-step");
    this.quality = q;
    this._applyQuality();
  }

  /** How often the sound had a gap, or null when the browser doesn't tell. */
  get drops() {
    return this.midi?.drops ?? this.ctx?.playbackStats?.underrunEvents ?? null;
  }

  /**
   * Auto quality, second half: watch for gaps while a song plays. If the sound keeps dropping, or the synth
   * needs almost all of its time, step down one level and remember it.
   */
  _watchDrops() {
    clearInterval(this._dropTimer);
    if (this.drops === null) return;
    const startedAt = performance.now();
    let last = this.drops;
    const recent = []; // [time, drops]
    this._dropTimer = setInterval(() => {
      if (this.mode !== "midi") return clearInterval(this._dropTimer);
      const now = performance.now(), n = this.drops;
      const d = n - last + (this.midi.busy > 0.85 ? 3 : 0);
      last = n;
      if (this.midi.paused || now - startedAt < 3000) return; // the silent warm-up may drop, harmlessly
      recent.push([now, d]);
      while (recent.length && now - recent[0][0] > 10000) recent.shift();
      const drops = recent.reduce((s, r) => s + r[1], 0);
      if (drops < 5 || (this.quality && this.quality !== "auto") || this.qualityUsed === "light") return;
      localStorage.setItem("wk-auto-step", String(autoStep() + 1));
      recent.length = 0;
      this._applyQuality();
      console.info(`[quality] ${drops} drops in 10 s, synth ${this.midi.busy?.toFixed(2)}, lowered to ${this.qualityUsed}`);
      this.onQualityDrop?.(this.qualityUsed);
    }, 2000);
  }

  _applyQuality() {
    const synth = this.midi?.synth;
    if (!synth) return;
    const name = !this.quality || this.quality === "auto" ? autoQuality() : this.quality;
    this.qualityUsed = name;
    for (const [k, v] of Object.entries(QUALITY[name] || QUALITY.best)) {
      try {
        synth.setSystemParameter(k, v);
      } catch (e) {
        console.warn("Synth parameter not supported:", k, e);
      }
    }
  }

  async loadSoundfont(buffer, name) {
    await this.init();
    await this.midi.loadSoundfont(buffer);
    this.soundfontName = name;
  }

  /** Only the soundfont's index; each song fetches its instruments. Much less memory, but a short wait before a song. */
  async loadSoundfontLite(url, name) {
    await this.init();
    if (!this.midi.loadLite) throw new Error("not possible here");
    await this.midi.loadLite(url);
    this.soundfontName = name;
  }

  async resume() {
    if (this.ctx?.state === "suspended") await this.ctx.resume();
  }

  /** Plays a MIDI/KAR buffer. Resolves once playback started. */
  async playMidi(buffer, fileName) {
    await this.init();
    await this.resume();
    this.stop();
    this.mode = "midi";
    const token = ++this._endToken;
    try {
      this.song = BasicMIDI.fromArrayBuffer(buffer.slice(0), fileName); // parsed, for the melody and the score
      this.melodyChannels = findMelody(this.song);
    } catch {
      this.song = null;
      this.melodyChannels = [];
    }
    await this.midi.play(buffer, fileName, this.tempo, (p) => this.onInstruments?.(p));
    if (this.mode !== "midi" || token !== this._endToken) return; // another song was started while this one loaded
    this._applyQuality(); // the warm-up resets the synth
    this.applyKey();
    this.applyMelody();
    this.midi.go?.();
    this._watchDrops();
  }

  async playMedia(url) {
    await this.resume();
    this.stop();
    this.mode = "media";
    this._endToken++;
    this.media.src = url;
    this.media.volume = Math.min(1, this.volume);
    this.media.playbackRate = this.tempo;
    this.media.preservesPitch = true;
    await this.media.play();
  }

  /** Starts a YouTube video (after an ad, if YouTube shows one). */
  async playYouTube(id) {
    this.stop();
    this.mode = "youtube";
    this._endToken++;
    await this.yt.play(id, this.volume, this.tempo);
  }

  stop() {
    if (this.mode === "midi" && this.midi) this.midi.stop();
    if (this.yt.active) this.yt.stop();
    if (this.mode === "media") {
      this.media.pause();
      this.media.removeAttribute("src");
      this.media.load();
    }
    this.mode = null;
  }

  _finish() {
    const token = this._endToken;
    this.mode = null;
    queueMicrotask(() => token === this._endToken && this.onEnded());
  }

  get paused() {
    if (this.mode === "midi") return this.midi.paused;
    if (this.mode === "media") return this.media.paused;
    if (this.mode === "youtube") return this.yt.paused;
    return true;
  }

  togglePause() {
    if (this.mode === "midi") {
      if (this.midi.paused) this.midi.resume();
      else this.midi.pause();
    } else if (this.mode === "media") {
      if (this.media.paused) this.media.play();
      else this.media.pause();
    } else if (this.mode === "youtube") {
      if (this.yt.paused) this.yt.resume();
      else this.yt.pause();
    }
  }

  get currentTime() {
    if (this.mode === "midi") return this.midi.time;
    if (this.mode === "media") return this.media.currentTime;
    if (this.mode === "youtube") return this.yt.time;
    return 0;
  }

  get duration() {
    if (this.mode === "midi") return this.midi.duration;
    if (this.mode === "media") return this.media.duration || 0;
    if (this.mode === "youtube") return this.yt.duration;
    return 0;
  }

  seek(seconds) {
    if (this.mode === "midi") this.midi.time = Math.max(0, seconds);
    else if (this.mode === "media") this.media.currentTime = Math.max(0, seconds);
    else if (this.mode === "youtube") this.yt.time = Math.max(0, seconds);
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1.5, v));
    if (this.midi) this.midi.gain = this.volume;
    this.media.volume = Math.min(1, this.volume);
    this.yt.volume = this.volume;
  }

  setTempo(rate) {
    this.tempo = Math.max(0.5, Math.min(1.5, Math.round(rate * 100) / 100));
    if (this.midi) this.midi.rate = this.tempo;
    this.media.playbackRate = this.tempo;
    if (this.mode === "youtube") this.yt.rate = this.tempo;
  }

  /** Key change in semitones (MIDI songs only). */
  setKey(semitones) {
    this.key = Math.max(-12, Math.min(12, semitones));
    this.applyKey();
  }

  applyKey() {
    if (this.midi) this.midi.key = this.key;
  }

  /** Melody guide level (MIDI songs only): off, soft, normal or loud. */
  setMelody(level) {
    this.melody = MELODY_GAIN[level] != null ? level : "off";
    this.applyMelody();
  }

  applyMelody() {
    if (!this.midi?.chParam) return;
    const g = MELODY_GAIN[this.melody] ?? 0;
    for (let ch = 0; ch < 16; ch++) {
      const mel = this.melodyChannels.includes(ch);
      try {
        this.midi.chParam(ch, "isMuted", mel && g === 0);
        this.midi.chParam(ch, "gain", mel && g > 0 ? g : 1);
      } catch { /* no such channel */ }
    }
  }
}
