// The synth in a thread of its own: a busy page (another background, a menu that opens) can't interrupt it.
// It makes the sound of a song a little ahead, block by block, as many as worker-midi.js asks for.
import { SpessaSynthProcessor, SpessaSynthSequencer, SoundBankLoader, BasicSoundBank, BasicMIDI } from "../vendor/libs.js";
import { LiteBank } from "./lite-bank.js";

const TAIL = 3; // seconds after the end of a song in which the last notes fade away

let synth, seq, rate, size;
let hasBank = false, lite = null;
let songs = 0; // the newest song asked for: an older one stops loading
let run = 0; // sound of an older run (before a jump or another song) is thrown away by the page
let want = 0; // blocks to make
let ended = false, tail = 0, busy = false, failed = 0;

function setBank(bank, l) {
  if (hasBank) {
    try {
      synth.soundBankManager.deleteSoundBank("main");
    } catch { /* already gone */ }
  }
  synth.soundBankManager.addSoundBank(bank, "main");
  hasBank = true;
  lite = l;
}

const jobs = {
  async init(m) {
    ({ rate, size } = m);
    await BasicSoundBank.ready;
    synth = new SpessaSynthProcessor(rate);
    await synth.ready;
    seq = new SpessaSynthSequencer(synth);
    seq.loopCount = 0;
    seq.onEventCall = (e) => e.type === "songEnded" && (ended = true);
  },

  bank: ({ buffer }) => setBank(SoundBankLoader.fromArrayBuffer(buffer), null),

  async lite({ url }) {
    const l = await LiteBank.open(url);
    setBank(l.bank, l);
  },

  /** Gets a song ready. It starts with "go", so that its key and the melody are right from the first note. */
  async load({ song, buffer, name, speed }) {
    songs = song;
    want = 0;
    const midi = BasicMIDI.fromArrayBuffer(buffer, name);
    synth.stopAll(true);
    if (lite) {
      let last = 0;
      await lite.load(midi, synth, (p) => {
        if (p < 1 && performance.now() - last < 100) return;
        last = performance.now();
        postMessage({ song, progress: p });
      }, () => songs !== song);
      if (songs !== song) return 0;
    }
    try { midi.preloadSynth(synth); } catch { /* plays anyway, just prepares samples later */ }
    seq.loadNewSongList([midi]);
    seq.loopCount = 0;
    seq.playbackRate = speed;
    seq.currentTime = 0;
    seq.play();
    ended = false;
    return seq.duration || 0;
  },
};

const orders = {
  go(m) { run = m.run; want = 0; },
  more(m) {
    if (m.run !== run) return;
    want += m.n;
    if (!busy) work();
  },
  jump(m) {
    run = m.run;
    want = 0;
    ended = false;
    seq.currentTime = m.t;
    seq.play();
  },
  stop() {
    songs = run = -1;
    want = 0;
    seq.pause();
    synth.stopAll(true);
  },
  speed(m) { seq.playbackRate = m.v; },
  param(m) { synth.setSystemParameter(m.name, m.v); },
  channel(m) {
    const c = synth.midiChannels[m.ch];
    if (c?.setSystemParameter) c.setSystemParameter(m.name, m.v);
    else if (c) { c.systemParameters[m.name] = m.v; if (m.name === "isMuted" && m.v) c.stopAllNotes?.(true); }
  },
  key(m) {
    synth.lockMIDIParameter("keyShift", false);
    synth.systemExclusive([0x7f, 0x7f, 0x04, 0x04, 0x00, 64 + m.k, 0xf7]); // GM2 master coarse tuning
    synth.lockMIDIParameter("keyShift", true);
  },
};

function block() {
  const t0 = performance.now(), L = new Float32Array(size), R = new Float32Array(size), was = ended;
  const t = seq.currentTime, speed = seq.playbackRate;
  try {
    for (let i = 0; i < size; i += 128) {
      seq.processTick();
      synth.process(L, R, i, 128);
    }
  } catch (e) {
    if (!failed++) console.error("Synth", e); // the song goes on
  }
  if (!was && ended) tail = Math.ceil((TAIL * rate) / size);
  else if (was) tail--;
  postMessage({ run, L, R, t, speed, end: !was && ended, after: was, ms: performance.now() - t0 }, [L.buffer, R.buffer]);
}

// Between two blocks it looks for orders: a stop or another key shouldn't wait.
const turn = new MessageChannel();
turn.port1.onmessage = () => work();
function work() {
  busy = want > 0 && !(ended && tail <= 0);
  if (!busy) return;
  want--;
  block();
  turn.port2.postMessage(0);
}

self.onmessage = async ({ data: m }) => {
  if (!m.id) return orders[m.do](m);
  try {
    postMessage({ id: m.id, value: await jobs[m.do](m) });
  } catch (e) {
    postMessage({ id: m.id, error: e?.message || String(e) });
  }
};
postMessage({ here: true });
