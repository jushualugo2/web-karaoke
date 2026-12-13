// Packs a big folder of MIDI/KAR songs into two files the app can use directly:
//
//   WebKaraoke/base/songs.pack  every song gzip-compressed on its own and joined together
//   WebKaraoke/base/songs.idx   the song list (gzip-compressed text): number, title, artist, place in the pack
//
// One song can be read without unpacking the others, and the servers send it still
// compressed (the browser unpacks it), so the phone does almost no work.
//
// Usage:  npm run pack-songs -- "D:\Midis"            (writes D:\WebKaraoke\base\, next to the song folder)
//         npm run pack-songs -- "D:\Midis" "E:\out"   (writes E:\out\)
//
// File names like "000123 - Title - Artist.mid" give the number, title and artist.

import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { gzip, gzipSync } from "node:zlib";
import { promisify } from "node:util";

const gz = promisify(gzip);
const MIDI = /\.(mid|midi|kar|rmi)$/i;

const src = process.argv[2];
if (!src || !existsSync(src) || !statSync(src).isDirectory()) {
  console.error('Usage: npm run pack-songs -- "<folder with .mid/.kar files>" ["<output folder>"]');
  process.exit(1);
}
const out = resolve(process.argv[3] || join(dirname(resolve(src)), "WebKaraoke", "base"));
mkdirSync(out, { recursive: true });

// ---------------------------------------------------------------- song list
function walk(dir, rel = "") {
  const files = [];
  for (const it of readdirSync(dir, { withFileTypes: true })) {
    if (it.name.startsWith(".")) continue;
    const r = rel ? `${rel}/${it.name}` : it.name;
    if (it.isDirectory()) files.push(...walk(join(dir, it.name), r));
    else if (MIDI.test(it.name)) files.push(r);
  }
  return files;
}

/** Splits on " - " but not inside brackets: "Song (Live - 2001) - Artist". */
function splitDash(s) {
  const parts = [];
  let depth = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "(" || c === "[") depth++;
    else if ((c === ")" || c === "]") && depth) depth--;
    else if (!depth && s.startsWith(" - ", i)) {
      parts.push(s.slice(start, i));
      start = i + 3;
      i += 2;
    }
  }
  parts.push(s.slice(start));
  return parts.map((p) => p.trim());
}

const digitCounts = {}; // how many digits the file names use for numbers (000123 → 6)
const clean = (s) => s.replace(/[\t\r\n]+/g, " ").replace(/\s+/g, " ").trim();

function parseName(rel) {
  let s = clean(basename(rel).replace(MIDI, "").replace(/_/g, " ")).replace(/\s+-$/, "");
  let number = null;
  const m = s.match(/^(\d{1,7})\s*(?:[-.)]\s*|\s+)(.*)$/);
  if (m) {
    number = Number(m[1]);
    digitCounts[m[1].length] = (digitCounts[m[1].length] || 0) + 1;
    s = m[2];
  }
  const parts = splitDash(s).filter((p, i) => p || i === 0);
  const title = parts[0] || s || basename(rel);
  const artist = parts.slice(1).join(" - ");
  return { number, title, artist };
}

console.log(`Reading ${src} …`);
const files = walk(src);
if (!files.length) {
  console.error("No .mid/.kar files found.");
  process.exit(1);
}
const songs = files.map((rel) => ({ rel, ...parseName(rel) }));

// Numbers: keep the ones in the names; duplicates and songs without one get the next free numbers.
const used = new Set();
const later = [];
for (const s of songs.sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity) || a.rel.localeCompare(b.rel))) {
  if (s.number != null && !used.has(s.number)) used.add(s.number);
  else later.push(s);
}
let next = Math.max(0, ...used) + 1;
for (const s of later) {
  if (s.number != null) console.warn(`  Number ${s.number} is used twice: "${s.rel}" gets ${next}`);
  s.number = next;
  used.add(next++);
}
songs.sort((a, b) => a.number - b.number);
console.log(`${songs.length} songs, numbers ${songs[0].number}–${songs[songs.length - 1].number}`);

// ---------------------------------------------------------------- pack
const packPath = join(out, "songs.pack");
const idxPath = join(out, "songs.idx");
const tmpPack = `${packPath}.tmp`;
const stream = createWriteStream(tmpPack);
const write = (buf) => new Promise((ok) => (stream.write(buf) ? ok() : stream.once("drain", ok)));
stream.on("error", (e) => { console.error(`\nCould not write ${tmpPack}: ${e.message}`); process.exit(1); });

let offset = 0, rawTotal = 0, failed = 0;
const started = Date.now();
const BATCH = 64; // compress in parallel (zlib runs on worker threads), write in order
for (let i = 0; i < songs.length; i += BATCH) {
  const batch = songs.slice(i, i + BATCH);
  const packed = await Promise.all(
    batch.map(async (s) => {
      try {
        const raw = await readFile(join(src, s.rel));
        rawTotal += raw.length;
        return await gz(raw, { level: 9 });
      } catch (e) {
        console.warn(`  Skipped "${s.rel}": ${e.message}`);
        failed++;
        return null;
      }
    }),
  );
  for (let k = 0; k < batch.length; k++) {
    const s = batch[k], buf = packed[k];
    if (!buf) continue;
    s.offset = offset;
    s.length = buf.length;
    offset += buf.length;
    await write(buf);
  }
  const done = Math.min(i + BATCH, songs.length);
  if (done % 2048 < BATCH || done === songs.length) {
    process.stdout.write(`\r  Packed ${done}/${songs.length} (${(offset / 1048576).toFixed(0)} MB)   `);
  }
}
await new Promise((ok) => stream.end(ok));
console.log();

const rows = songs.filter((s) => s.length != null);
const digits = Number(Object.entries(digitCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || 0);
const lines = [`#wkpack\t1\t${rows.length}\t${offset}\t${digits}`, ...rows.map((s) => `${s.number}\t${s.title}\t${s.artist}\t${s.offset}\t${s.length}`)];
if (existsSync(packPath)) unlinkSync(packPath);
renameSync(tmpPack, packPath);
writeFileSync(idxPath, gzipSync(Buffer.from(lines.join("\n") + "\n", "utf8"), { level: 9 }));

const mb = (n) => `${(n / 1048576).toFixed(0)} MB`;
console.log(`\nDone in ${((Date.now() - started) / 1000).toFixed(0)} s: ${rows.length} songs${failed ? `, ${failed} skipped` : ""}`);
console.log(`  ${mb(rawTotal)} of songs → ${mb(offset)} pack + ${(statSync(idxPath).size / 1024).toFixed(0)} KB list`);
console.log(`  ${packPath}\n  ${idxPath}`);
console.log("\nCopy the base folder into the phone's WebKaraoke folder (WebKaraoke/base/songs.pack and songs.idx).");
