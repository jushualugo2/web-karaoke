// Packs a WebKaraoke folder into one WebKaraoke.zip for other phones.
//
//   npm run zip -- "D:\Karaoke\WebKaraoke"
//
// The zip holds the WebKaraoke folder itself (base pack, soundfonts, songs, backgrounds).
// Copy it to a phone, then in the app: Import zip.
// Entries are "stored" (not compressed): fast, and media doesn't shrink anyway.
import { createReadStream, createWriteStream, existsSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { crc32 } from "node:zlib";
import { once } from "node:events";

const FOLDERS = ["base", "sound", "songs", "bgv", "bgphoto", "videos", "mp3s", "assets"];
const src = process.argv[2]?.replace(/[\\/]+$/, "");
if (!src || !existsSync(src)) {
  console.error('Usage: npm run zip -- "<your WebKaraoke folder>"');
  process.exit(1);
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

/** File time in zip (DOS) format: low 16 bits time, high 16 bits date. */
function dosTime(d) {
  if (d.getFullYear() < 1980) d = new Date(1980, 0, 1);
  return ((((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) << 16 >>> 0)
    + ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1));
}

async function zipFiles(dest, files, prefix) {
  const ws = createWriteStream(dest + ".tmp");
  const write = async (buf) => { if (!ws.write(buf)) await once(ws, "drain"); };
  const central = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(prefix + relative(src, f).split(sep).join("/"), "utf8");
    const st = statSync(f), size = st.size, time = dosTime(st.mtime);
    if (size >= 0xffffffff || offset + size >= 0xffffffff) throw new Error(`${basename(dest)} would be over 4 GB.`);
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

const dest = join(dirname(src), "WebKaraoke.zip");
const files = FOLDERS.flatMap((d) => (existsSync(join(src, d)) ? filesIn(join(src, d)) : []));
if (!files.length) {
  console.error(`Nothing to pack: no base/, sound/, songs/… in ${src}`);
  process.exit(1);
}
console.log(`Packing ${files.length} files…`);
await zipFiles(dest, files, "WebKaraoke/"); // the zip carries the folder itself
console.log(`\nMade ${dest} (${(statSync(dest).size / 1e6).toFixed(0)} MB).`);
console.log("Copy it to the phone, then in the app: Import zip.");
