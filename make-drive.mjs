// Packs a WebKaraoke folder for other phones.
//
//   npm run zip -- "D:\SONGHUB\WebKaraoke"
//     One WebKaraoke.zip with everything. On the phone: Import zip (or one Drive link).
//
//   npm run drive -- "D:\SONGHUB\WebKaraoke"
//     Separate files for Google Drive, so a change means re-uploading only that part:
// Makes "<folder>-drive" next to it with:
//   songs.pack, songs.idx       the base pack (linked, not copied, when on the same drive)
//   *.sf2 / *.sf3               your soundfonts
//   songs.zip, bgv.zip, …       one zip per other folder (Drive links don't keep folders)
//   links.txt                   paste the Drive links of the files above into it
//
// Then: upload these files to Drive, share each with "Anyone with the link", paste the
// links into links.txt, upload links.txt too and share it. In the app: Download files →
// paste the link to links.txt (or paste all the file links directly).
import { createReadStream, createWriteStream, existsSync, linkSync, copyFileSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { crc32 } from "node:zlib";
import { once } from "node:events";

const args = process.argv.slice(2);
const one = args.includes("--one");
const src = args.find((a) => !a.startsWith("--"))?.replace(/[\\/]+$/, "");
if (!src || !existsSync(src)) {
  console.error(`Usage: npm run ${one ? "zip" : "drive"} -- "<your WebKaraoke folder>"`);
  process.exit(1);
}
const out = join(dirname(src), basename(src) + "-drive");
if (!one) mkdirSync(out, { recursive: true });
const ZIP_FOLDERS = ["songs", "bgv", "bgphoto", "videos", "mp3s", "assets"];
const made = [];

function place(file) {
  const dest = join(out, basename(file));
  if (existsSync(dest) && statSync(dest).size === statSync(file).size) return made.push(dest);
  rmSync(dest, { force: true });
  try {
    linkSync(file, dest); // same drive: instant, no extra space
  } catch {
    copyFileSync(file, dest);
  }
  made.push(dest);
}

function filesIn(dir) {
  const list = [];
  (function walk(d) {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith(".") || e.name.endsWith(".part")) continue;
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) list.push(full);
    }
  })(dir);
  return list.sort();
}

/** Zip with "stored" entries (no compression): fast, and media doesn't shrink anyway. */
async function zipFolder(name) {
  const dir = join(src, name);
  const files = existsSync(dir) ? filesIn(dir) : [];
  const dest = join(out, `${name}.zip`);
  if (!files.length) return rmSync(dest, { force: true });
  await zipFiles(dest, files);
  made.push(dest);
  console.log(`  ${name}.zip: ${files.length} files`);
}

/** File time in zip (DOS) format: low 16 bits time, high 16 bits date. */
function dosTime(d) {
  if (d.getFullYear() < 1980) d = new Date(1980, 0, 1);
  return ((((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) << 16 >>> 0)
    + ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1));
}

async function zipFiles(dest, files, prefix = "") {
  const ws = createWriteStream(dest + ".tmp");
  const write = async (buf) => { if (!ws.write(buf)) await once(ws, "drain"); };
  const central = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(prefix + relative(src, f).split(sep).join("/"), "utf8");
    const st = statSync(f), size = st.size, time = dosTime(st.mtime);
    if (size >= 0xffffffff || offset + size >= 0xffffffff) throw new Error(`${basename(dest)} would be over 4 GB. Use "npm run drive" (separate files) instead.`);
    let crc = 0;
    for await (const chunk of createReadStream(f)) crc = crc32(chunk, crc);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); // utf-8 names
    head.writeUInt16LE(0, 8); head.writeUInt32LE(time, 10); head.writeUInt32LE(crc >>> 0, 14);
    head.writeUInt32LE(size, 18); head.writeUInt32LE(size, 22); head.writeUInt16LE(nameBuf.length, 26); head.writeUInt16LE(0, 28);
    await write(head); await write(nameBuf);
    for await (const chunk of createReadStream(f)) await write(chunk);
    central.push({ nameBuf, crc, size, offset, time });
    offset += 30 + nameBuf.length + size;
  }
  const cdStart = offset;
  for (const e of central) {
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(0, 10); c.writeUInt32LE(e.time, 12); c.writeUInt32LE(e.crc >>> 0, 16);
    c.writeUInt32LE(e.size, 20); c.writeUInt32LE(e.size, 24); c.writeUInt16LE(e.nameBuf.length, 28);
    c.writeUInt32LE(e.offset, 42);
    await write(c); await write(e.nameBuf);
    offset += 46 + e.nameBuf.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(offset - cdStart, 12); end.writeUInt32LE(cdStart, 16);
  await write(end);
  ws.end();
  await once(ws, "finish");
  rmSync(dest, { force: true });
  renameSync(dest + ".tmp", dest);
}

if (one) {
  const dest = join(dirname(src), "WebKaraoke.zip");
  const files = ["base", "sound", ...ZIP_FOLDERS].flatMap((d) => (existsSync(join(src, d)) ? filesIn(join(src, d)) : []));
  if (!files.length) throw new Error("Nothing to pack: no base/, sound/, songs/… in " + src);
  console.log(`Packing ${files.length} files…`);
  await zipFiles(dest, files, "WebKaraoke/"); // the zip carries the folder itself
  console.log(`\nMade ${dest} (${(statSync(dest).size / 1e6).toFixed(0)} MB).`);
  console.log("Copy it to the phone (or upload it to Drive), then in the app: Import zip (or Download files with its link).");
  process.exit(0);
}

for (const f of ["songs.pack", "songs.idx"]) if (existsSync(join(src, "base", f))) place(join(src, "base", f));
if (existsSync(join(src, "sound"))) for (const f of filesIn(join(src, "sound"))) if (/\.(sf2|sf3|dls)$/i.test(f)) place(f);
for (const name of ZIP_FOLDERS) await zipFolder(name);

const links = join(out, "links.txt");
if (!existsSync(links)) {
  writeFileSync(links, "Web Karaoke download links. Paste the Google Drive link of each file below, one per line.\r\n\r\n");
}

console.log(`\nReady to upload: ${out}`);
let total = 0;
for (const f of made) {
  total += statSync(f).size;
  console.log(`  ${basename(f).padEnd(34)} ${(statSync(f).size / 1e6).toFixed(1).padStart(8)} MB`);
}
console.log(`  ${"total".padEnd(34)} ${(total / 1e6).toFixed(1).padStart(8)} MB`);
console.log(`
Next:
 1. Upload these files to Google Drive.
 2. Share each one: "Anyone with the link". Copy the links into links.txt.
 3. Upload links.txt too, share it the same way, and paste ITS link into the app (Download files).`);
