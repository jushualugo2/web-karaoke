// Audio engine: MIDI/KAR through an SF2 synthesizer, plus audio/video files.
//
// Two MIDI back-ends:
// - WorkletMidi: runs the synth in an AudioWorklet (smooth). Browsers only allow this
//   on secure pages: https:// or http://localhost.
// - MainThreadMidi: renders in a ScriptProcessorNode. Works on any page, including
//   http://<phone-ip>:8080 opened on a TV or laptop.
import {
  WorkletSynthesizer, Sequencer,
  SpessaSynthProcessor, SpessaSynthSequencer, SoundBankLoader, BasicSoundBank, BasicMIDI,
} from "../vendor/libs.js";

// Sound quality presets. Each voice is one sample playing; big soundfonts stack several
// per note, so a slow phone runs out of time and the sound crackles.
export const QUALITY = {
  best: { voiceCap: 350, interpolationType: 2, effectsEnabled: true },   // hermite, reverb + chorus
  balanced: { voiceCap: 160, interpolationType: 0, effectsEnabled: true }, // linear
  light: { voiceCap: 64, interpolationType: 0, effectsEnabled: false },   // for slow phones
};

/** Picks a preset from the device: core count and memory. */
export function autoQuality() {
  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory || 4;
  if (cores <= 4 || mem <= 2) return "light";
  if (cores <= 6 || mem <= 4) return "balanced";
  return "best";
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
    const bank = SoundBankLoader.fromArrayBuffer(buffer);
    if (this.hasBank) {
      try {
        this.synth.soundBankManager.deleteSoundBank("main");
      } catch { /* already gone */ }
    }
    this.synth.soundBankManager.addSoundBank(bank, "main");
    this.hasBank = true;
  }

  async play(buffer, fileName, rate) {
    const midi = BasicMIDI.fromArrayBuffer(buffer, fileName);
    this.synth.stopAll(true);
    try { midi.preloadSynth(this.synth); } catch { /* plays anyway, just prepares samples later */ }
    this.seq.loadNewSongList([midi]);
    this.seq.loopCount = 0;
    this.seq.playbackRate = rate;
    this.seq.currentTime = 0;
    this.seq.play();
  }

  stop() {
    this.seq.pause();
    this.synth.stopAll(true);
  }
  pause() { this.seq.pause(); }
  resume() { this.seq.play(); }
  get paused() { return this.seq.paused; }
  // The rendered time runs one buffer ahead of what is heard.
  get time() { return Math.max(0, this.seq.currentTime - (this.bufferSize / this.ctx.sampleRate) * this.seq.playbackRate); }
  set time(t) { this.seq.currentTime = t; }
  get duration() { return this.seq.duration || 0; }
  set rate(r) { this.seq.playbackRate = r; }
  set gain(v) { this.synth.setSystemParameter("gain", v); }
  set key(k) {
    this.synth.lockMIDIParameter("keyShift", false);
    this.synth.systemExclusive(KEY_SYSEX(k));
    this.synth.lockMIDIParameter("keyShift", true);
  }
}

export class Engine {
  constructor(mediaEl) {
    this.media = mediaEl; // <video> used for audio/video songs
    this.ctx = null;
    this.midi = null;
    this.mode = null; // "midi" | "media" | null
    this.key = 0;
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
    const canWorklet = window.isSecureContext && this.ctx.audioWorklet;
    if (canWorklet) {
      try {
        this.midi = new WorkletMidi();
        await this.midi.init(this.ctx, onEnded);
        this.backend = "worklet";
      } catch (e) {
        console.warn("AudioWorklet synth failed, using main-thread synth", e);
        this.midi = null;
      }
    }
    if (!this.midi) {
      this.midi = new MainThreadMidi();
      await this.midi.init(this.ctx, onEnded);
      this.backend = "main-thread";
    }
    this.midi.gain = this.volume;
    this._applyQuality();
  }

  /** "auto", "best", "balanced" or "light". */
  setQuality(q) {
    this.quality = q;
    this._applyQuality();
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

  async resume() {
    if (this.ctx?.state === "suspended") await this.ctx.resume();
  }

  /** Plays a MIDI/KAR buffer. Resolves once playback started. */
  async playMidi(buffer, fileName) {
    await this.init();
    await this.resume();
    this.stop();
    this.mode = "midi";
    this._endToken++;
    await this.midi.play(buffer, fileName, this.tempo);
    this._applyQuality(); // the warm-up resets the synth
    this.applyKey();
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

  stop() {
    if (this.mode === "midi" && this.midi) this.midi.stop();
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
    return true;
  }

  togglePause() {
    if (this.mode === "midi") {
      if (this.midi.paused) this.midi.resume();
      else this.midi.pause();
    } else if (this.mode === "media") {
      if (this.media.paused) this.media.play();
      else this.media.pause();
    }
  }

  get currentTime() {
    if (this.mode === "midi") return this.midi.time;
    if (this.mode === "media") return this.media.currentTime;
    return 0;
  }

  get duration() {
    if (this.mode === "midi") return this.midi.duration;
    if (this.mode === "media") return this.media.duration || 0;
    return 0;
  }

  seek(seconds) {
    if (this.mode === "midi") this.midi.time = Math.max(0, seconds);
    else if (this.mode === "media") this.media.currentTime = Math.max(0, seconds);
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1.5, v));
    if (this.midi) this.midi.gain = this.volume;
    this.media.volume = Math.min(1, this.volume);
  }

  setTempo(rate) {
    this.tempo = Math.max(0.5, Math.min(1.5, Math.round(rate * 100) / 100));
    if (this.midi) this.midi.rate = this.tempo;
    this.media.playbackRate = this.tempo;
  }

  /** Key change in semitones (MIDI songs only). */
  setKey(semitones) {
    this.key = Math.max(-12, Math.min(12, semitones));
    this.applyKey();
  }

  applyKey() {
    if (this.midi) this.midi.key = this.key;
  }
}
