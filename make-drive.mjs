// Prepares a WebKaraoke folder for Google Drive: everything to upload, in one folder.
//
//   npm run drive -- "D:\SONGHUB\WebKaraoke"
//
// Makes "<folder>-drive" next to it with:
//   songs.pack, songs.idx       the base pack (linked, not copied, when on the same drive)
//   *.sf2 / *.sf3               your soundfonts
//   songs.zip, bgv.zip, …       one zip per other folder (Drive links don't keep folders)
//   links.txt                   paste the Drive links of the files above into it
//
// Then: upload these files to Drive, share each with "Anyone with the link", paste the
// links into links.txt, upload links.txt too and share it. In the app: Download files →
// paste the link to links.txt (or paste all the file links directly).
import { createReadStream, createWriteStream, existsSync, linkSync, copyFileSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { crc32 } from "node:zlib";
import { once } from "node:events";

const src = process.argv[2]?.replace(/[\\/]+$/, "");
if (!src || !existsSync(src)) {
  console.error('Usage: npm run drive -- "<your WebKaraoke folder>"');
  process.exit(1);
}
const out = join(dirname(src), basename(src) + "-drive");
mkdirSync(out, { recursive: true });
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
  const ws = createWriteStream(dest);
  const write = async (buf) => { if (!ws.write(buf)) await once(ws, "drain"); };
  const central = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(relative(src, f).split(sep).join("/"), "utf8");
    const size = statSync(f).size;
    if (size >= 0xffffffff || offset >= 0xffffffff) throw new Error(`${name}.zip would be over 4 GB: split the folder.`);
    let crc = 0;
    for await (const chunk of createReadStream(f)) crc = crc32(chunk, crc);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); // utf-8 names
    head.writeUInt16LE(0, 8); head.writeUInt32LE(0, 10); head.writeUInt32LE(crc >>> 0, 14);
    head.writeUInt32LE(size, 18); head.writeUInt32LE(size, 22); head.writeUInt16LE(nameBuf.length, 26); head.writeUInt16LE(0, 28);
    await write(head); await write(nameBuf);
    for await (const chunk of createReadStream(f)) await write(chunk);
    central.push({ nameBuf, crc, size, offset });
    offset += 30 + nameBuf.length + size;
  }
  const cdStart = offset;
  for (const e of central) {
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(0, 10); c.writeUInt32LE(0, 12); c.writeUInt32LE(e.crc >>> 0, 16);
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
  made.push(dest);
  console.log(`  ${name}.zip: ${files.length} files`);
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
