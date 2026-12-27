// A soundfont for screens with little memory, like a TV. The whole file (often 100 MB or more) never gets
// loaded: only its index, and before each song the samples of the instruments that song plays.
import { SoundBankLoader } from "../vendor/libs.js";

const KEEP = 32 * 1048576; // samples of earlier songs may stay, up to this many bytes
const GAP = 32768;         // samples this close together are fetched in one go
const PIECE = 2 * 1048576;
const AT_ONCE = 4;
const MAX_KEY = 12;        // the singer can change the key this far during the song
const COMPRESSED = 16;     // sample type flag of .sf3 files

const text = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const meets = (r, lo, hi) => !r || (r.max >= lo && r.min <= hi);

async function part(url, from, length) {
  for (let tries = 0; ; tries++) {
    try {
      const r = await fetch(url, { headers: { Range: `bytes=${from}-${from + length - 1}` } });
      if (r.status !== 206) {
        r.body?.cancel?.();
        throw new Error(`Download failed (${r.status})`);
      }
      return new Uint8Array(await r.arrayBuffer());
    } catch (e) {
      if (tries === 2) throw e;
      await new Promise((f) => setTimeout(f, 400 * (tries + 1)));
    }
  }
}

export class LiteBank {
  /** Reads the index. Fails when the file isn't a plain .sf2: those can only be loaded whole. */
  static async open(url) {
    const head = await part(url, 0, 65536);
    if (text(head, 0) !== "RIFF" || text(head, 8) !== "sfbk") throw new Error("not a plain .sf2 file");
    const end = 8 + view(head).getUint32(4, true);
    const lists = {};
    for (let o = 12; o + 12 <= end; ) {
      const h = o + 24 <= head.length ? head.subarray(o, o + 24) : await part(url, o, 24);
      const size = view(h).getUint32(4, true);
      lists[text(h, 8)] = { at: o, size: 8 + size, first: text(h, 12) };
      o += 8 + size + (size & 1);
    }
    const { INFO, sdta, pdta } = lists;
    if (!INFO || !pdta || sdta?.first !== "smpl") throw new Error("not a plain .sf2 file");
    const [info, index] = await Promise.all([part(url, INFO.at, INFO.size), part(url, pdta.at, pdta.size)]);

    // The sample headers: remember where each sample is in the file, and say it is empty for now.
    const samples = [], v = view(index), data = sdta.at + 20;
    for (let o = 12; o + 8 <= index.length; ) {
      const size = v.getUint32(o + 4, true);
      if (text(index, o) === "shdr") {
        for (let s = o + 8; s + 92 <= o + 8 + size; s += 46) { // the last one only marks the end
          const start = v.getUint32(s + 20, true), stop = v.getUint32(s + 24, true);
          if (v.getUint16(s + 44, true) & COMPRESSED) throw new Error("not a plain .sf2 file");
          samples.push({ at: data + start * 2, bytes: Math.max(0, stop - start) * 2 });
          v.setUint32(s + 20, 0, true);
          v.setUint32(s + 24, 0, true);
          for (const loop of [28, 32]) v.setUint32(s + loop, Math.max(0, v.getUint32(s + loop, true) - start), true);
        }
      }
      o += 8 + size + (size & 1);
    }

    const pad = info.length & 1, file = new Uint8Array(12 + info.length + pad + 20 + index.length);
    file.set(head.subarray(0, 12));
    view(file).setUint32(4, file.length - 8, true);
    file.set(info, 12);
    const at = 12 + info.length + pad;
    file.set([..."LIST\x0c\0\0\0sdtasmpl\0\0\0\0"].map((c) => c.charCodeAt(0)), at);
    file.set(index, at + 20);

    const bank = SoundBankLoader.fromArrayBuffer(file.buffer);
    if (bank.samples.length !== samples.length) throw new Error("its sample list can't be read");
    return new LiteBank(url, bank, samples);
  }

  constructor(url, bank, places) {
    this.url = url;
    this.bank = bank;
    this.places = new Map(bank.samples.map((s, i) => [s, places[i]]));
    this.loaded = new Map(); // sample → bytes, the longest unused first
    this.bytes = 0;
  }

  /** Every sample the song can reach, also in another key. */
  _needs(midi, synth) {
    const out = new Set();
    for (const [preset, notes] of midi.getUsedProgramsAndKeys(synth.soundBankManager)) {
      const keys = [...notes.keys()], vels = [];
      for (const v of notes.values()) vels.push(...v);
      const lo = Math.min(...keys) - MAX_KEY, hi = Math.max(...keys) + MAX_KEY, soft = Math.min(...vels), hard = Math.max(...vels);
      const fits = (z, all) => meets(z.hasKeyRange ? z.keyRange : all.keyRange, lo, hi) && meets(z.hasVelRange ? z.velRange : all.velRange, soft, hard);
      if (!preset.zones) { // a drum set the song puts together itself
        for (const [key, vs] of notes) for (const v of vs) for (const p of preset.getVoiceParameters(key, v)) out.add(p.sample);
        continue;
      }
      for (const z of preset.zones) {
        if (!z.instrument || !fits(z, preset.globalZone)) continue;
        for (const i of z.instrument.zones) if (i.sample && fits(i, z.instrument.globalZone)) out.add(i.sample);
      }
    }
    return out;
  }

  /** Fetches what the song needs. onProgress(0…1); stopped() true: another song was started meanwhile. */
  async load(midi, synth, onProgress, stopped) {
    const needs = this._needs(midi, synth), missing = [];
    let more = 0;
    for (const s of needs) {
      const place = this.places.get(s);
      if (!place?.bytes) continue;
      if (this.loaded.has(s)) { // used again: now the newest
        this.loaded.delete(s);
        this.loaded.set(s, place.bytes);
      } else {
        missing.push([place, s]);
        more += place.bytes;
      }
    }
    if (!missing.length) return;

    synth.clearCache(); // also holds samples
    for (const [s, bytes] of this.loaded) {
      if (this.bytes + more <= KEEP) break;
      if (needs.has(s)) continue;
      s.releaseData();
      this.loaded.delete(s);
      this.bytes -= bytes;
    }

    missing.sort((a, b) => a[0].at - b[0].at);
    const pieces = [];
    for (const m of missing) {
      const p = pieces[pieces.length - 1], end = m[0].at + m[0].bytes;
      if (p && m[0].at - p.end <= GAP && end - p.at <= PIECE) {
        p.end = Math.max(p.end, end);
        p.list.push(m);
      } else pieces.push({ at: m[0].at, end, list: [m] });
    }
    let got = 0, next = 0;
    const worker = async () => {
      while (next < pieces.length && !stopped()) {
        const p = pieces[next++], b = await part(this.url, p.at, p.end - p.at);
        for (const [place, s] of p.list) {
          const from = place.at - p.at;
          s.setRawData(new Int16Array(b.slice(from, from + place.bytes).buffer));
          if (!this.loaded.has(s)) this.bytes += place.bytes;
          this.loaded.set(s, place.bytes);
          got += place.bytes;
        }
        onProgress(got / more);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
  }
}
