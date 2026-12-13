// Lyrics extraction for karaoke files.
// - MIDI / KAR: reads text (FF 01) and lyric (FF 05) meta events, converts ticks to seconds.
// - LRC: plain and "enhanced" (word-timed <mm:ss.xx>) formats.
// Result: { title, artist, lines: [{ start, end, syl: [{ t, d, text }] }] }

const MAX_LINE_CHARS = 42;

// ---------------------------------------------------------------- MIDI parse

function readVarLen(d, pos) {
  let v = 0;
  for (let i = 0; i < 4; i++) {
    const b = d[pos.i++];
    v = (v << 7) | (b & 0x7f);
    if (!(b & 0x80)) break;
  }
  return v;
}

/** Minimal MIDI reader: returns meta events we care about, per track. */
function readMidiMeta(buffer) {
  const d = new Uint8Array(buffer);
  const str = (o, n) => String.fromCharCode(...d.subarray(o, o + n));
  let off = 0;
  // RIFF-wrapped MIDI (.rmi)
  if (str(0, 4) === "RIFF") {
    off = 12;
    while (off < d.length - 8 && str(off, 4) !== "data") {
      off += 8 + (d[off + 4] | (d[off + 5] << 8) | (d[off + 6] << 16) | (d[off + 7] << 24));
    }
    off += 8;
  }
  if (str(off, 4) !== "MThd") throw new Error("Not a MIDI file");
  const hdrLen = (d[off + 4] << 24) | (d[off + 5] << 16) | (d[off + 6] << 8) | d[off + 7];
  const nTracks = (d[off + 10] << 8) | d[off + 11];
  const division = (d[off + 12] << 8) | d[off + 13];
  let p = off + 8 + hdrLen;

  const tracks = [];
  const tempos = [];
  for (let t = 0; t < nTracks && p < d.length - 8; t++) {
    if (str(p, 4) !== "MTrk") break;
    const len = (d[p + 4] << 24) | (d[p + 5] << 16) | (d[p + 6] << 8) | d[p + 7];
    const end = Math.min(p + 8 + len, d.length);
    const pos = { i: p + 8 };
    let tick = 0;
    let status = 0;
    const events = [];
    let name = "";
    while (pos.i < end) {
      tick += readVarLen(d, pos);
      let b = d[pos.i];
      if (b & 0x80) {
        status = b;
        pos.i++;
      } else if (status < 0x80) break; // corrupt
      if (status === 0xff) {
        const type = d[pos.i++];
        const l = readVarLen(d, pos);
        const data = d.subarray(pos.i, pos.i + l);
        pos.i += l;
        if (type === 0x51 && l === 3) tempos.push({ tick, us: (data[0] << 16) | (data[1] << 8) | data[2] });
        else if (type === 0x01 || type === 0x05) events.push({ tick, type, data });
        else if (type === 0x03 && !name) name = data;
        else if (type === 0x2f) break;
        status = 0; // meta events cancel running status
      } else if (status === 0xf0 || status === 0xf7) {
        const l = readVarLen(d, pos);
        pos.i += l;
        status = 0;
      } else {
        const hi = status & 0xf0;
        pos.i += hi === 0xc0 || hi === 0xd0 ? 1 : 2;
      }
    }
    tracks.push({ events, name });
    p = end;
  }
  return { division, tracks, tempos };
}

function makeTickToSeconds(division, tempos) {
  if (division & 0x8000) {
    const fps = 256 - (division >> 8);
    const tpf = division & 0xff;
    return (tick) => tick / (fps * tpf);
  }
  const map = [...tempos].sort((a, b) => a.tick - b.tick);
  // Precompute seconds at each tempo change.
  const pts = [{ tick: 0, us: 500000, sec: 0 }];
  for (const tm of map) {
    const last = pts[pts.length - 1];
    const sec = last.sec + ((tm.tick - last.tick) * last.us) / 1e6 / division;
    if (tm.tick === last.tick) last.us = tm.us;
    else pts.push({ tick: tm.tick, us: tm.us, sec });
  }
  return (tick) => {
    let lo = 0;
    let hi = pts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (pts[mid].tick <= tick) lo = mid;
      else hi = mid - 1;
    }
    const pt = pts[lo];
    return pt.sec + ((tick - pt.tick) * pt.us) / 1e6 / division;
  };
}

function makeDecoder(allBytes) {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(allBytes);
    const dec = new TextDecoder("utf-8");
    return (b) => dec.decode(b);
  } catch {
    const dec = new TextDecoder("windows-1252");
    return (b) => dec.decode(b);
  }
}

export function lyricsFromMidi(buffer) {
  const { division, tracks, tempos } = readMidiMeta(buffer);
  const toSec = makeTickToSeconds(division, tempos);

  // Pick the track + event type carrying the most syllables.
  let best = null;
  for (const tr of tracks) {
    for (const type of [0x05, 0x01]) {
      const evs = tr.events.filter((e) => e.type === type && e.data.length && e.data[0] !== 0x40 /* @ */);
      const score = evs.length + (type === 0x05 ? 0.5 : 0);
      if (evs.length > 3 && (!best || score > best.score)) best = { evs, score };
    }
  }

  const allBytes = [];
  for (const tr of tracks) for (const e of tr.events) allBytes.push(...e.data);
  const decode = makeDecoder(new Uint8Array(allBytes));

  // KAR info headers: @T title, @T artist, @I info ...
  let title = "";
  let artist = "";
  for (const tr of tracks) {
    for (const e of tr.events) {
      if (e.type !== 0x01 || e.data[0] !== 0x40) continue;
      const s = decode(e.data);
      if (s[1] === "T") {
        const v = s.slice(2).trim();
        if (!title) title = v;
        else if (!artist) artist = v;
      }
    }
  }

  if (!best) return { title, artist, lines: [] };
  const raw = best.evs
    .sort((a, b) => a.tick - b.tick)
    .map((e) => ({ t: toSec(e.tick), text: decode(e.data) }));
  return { title, artist, lines: buildLines(raw) };
}

/** Turns [{t, text}] syllables with KAR/MIDI break markers into timed lines. */
function buildLines(raw) {
  const lines = [];
  let cur = [];
  const flush = () => {
    if (cur.some((s) => s.text.trim())) lines.push(cur);
    cur = [];
  };
  for (const { t, text } of raw) {
    let s = text.replace(/\0/g, "");
    // Leading markers: "\" new page, "/" new line (KAR); leading CR/LF (some MIDIs)
    while (/^[\\/\r\n]/.test(s)) {
      flush();
      s = s.slice(1);
    }
    // Trailing CR/LF means a line break after this syllable.
    const breakAfter = /[\r\n]+$/.test(s);
    s = s.replace(/[\r\n]+$/, "");
    // Breaks in the middle (rare): split
    const parts = s.split(/[\r\n]+/);
    parts.forEach((part, i) => {
      if (i > 0) flush();
      if (part) cur.push({ t, text: part });
    });
    if (breakAfter) flush();
  }
  flush();

  // Wrap very long lines at word boundaries.
  const wrapped = [];
  for (const line of lines) {
    let chunk = [];
    let len = 0;
    for (const s of line) {
      if (len + s.text.length > MAX_LINE_CHARS && chunk.length && /^\s/.test(s.text)) {
        wrapped.push(chunk);
        chunk = [];
        len = 0;
      }
      chunk.push(s);
      len += s.text.length;
    }
    if (chunk.length) wrapped.push(chunk);
  }
  return finalize(wrapped);
}

/** Adds durations and line start/end times. */
function finalize(lineSyls) {
  const lines = lineSyls.map((syl) => ({ syl: syl.map((s) => ({ ...s })) }));
  lines.forEach((line, li) => {
    // Trim leading spaces from the first syllable of each line.
    line.syl[0].text = line.syl[0].text.replace(/^\s+/, "");
    const next = lines[li + 1]?.syl[0].t ?? Infinity;
    line.syl.forEach((s, i) => {
      const nt = i + 1 < line.syl.length ? line.syl[i + 1].t : Math.min(next, s.t + 1.2);
      s.d = s.d ?? Math.max(0.05, Math.min(nt - s.t, 2.0));
    });
    line.start = line.syl[0].t;
    const last = line.syl[line.syl.length - 1];
    line.end = last.t + last.d;
  });
  return lines;
}

// ---------------------------------------------------------------- LRC

export function lyricsFromLrc(text) {
  let title = "";
  let artist = "";
  let offset = 0;
  const lines = [];
  const tag = /\[(\d+):(\d+(?:[.:]\d+)?)\]/g;
  const toSec = (m, s) => Number(m) * 60 + Number(String(s).replace(":", "."));

  for (const rawLine of text.split(/\r?\n/)) {
    const meta = rawLine.match(/^\[(ti|ar|offset):(.*)\]\s*$/i);
    if (meta) {
      const k = meta[1].toLowerCase();
      if (k === "ti") title = meta[2].trim();
      else if (k === "ar") artist = meta[2].trim();
      else offset = Number(meta[2]) / 1000 || 0;
      continue;
    }
    const times = [];
    let m;
    tag.lastIndex = 0;
    let lastIdx = 0;
    while ((m = tag.exec(rawLine)) && m.index === lastIdx) {
      times.push(toSec(m[1], m[2]));
      lastIdx = tag.lastIndex;
    }
    if (!times.length) continue;
    const body = rawLine.slice(lastIdx);
    if (!body.trim()) continue;

    for (const start of times) {
      // Enhanced LRC: <mm:ss.xx>word
      const syl = [];
      const wordRe = /<(\d+):(\d+(?:\.\d+)?)>([^<]*)/g;
      let w;
      while ((w = wordRe.exec(body))) syl.push({ t: toSec(w[1], w[2]) - offset, text: w[3] });
      if (!syl.length) syl.push({ t: start - offset, text: body.trim(), whole: true });
      lines.push({ syl });
    }
  }
  lines.sort((a, b) => a.syl[0].t - b.syl[0].t);

  // Plain LRC lines wipe across the whole line until the next line starts.
  lines.forEach((line, i) => {
    if (line.syl[0].whole) {
      const next = lines[i + 1]?.syl[0].t ?? line.syl[0].t + 5;
      line.syl[0].d = Math.max(0.5, Math.min(next - line.syl[0].t - 0.2, 10));
    }
  });
  return { title, artist, lines: finalize(lines.map((l) => l.syl)) };
}
