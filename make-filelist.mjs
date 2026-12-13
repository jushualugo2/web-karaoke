// Writes webkaraoke.txt: the list of files the app's "Download files" button fetches.
//
//   npm run filelist -- "D:\SONGHUB\WebKaraoke"
//
// Upload the whole WebKaraoke folder (keeping its sub-folders) together with
// webkaraoke.txt, then give the app the link to webkaraoke.txt.
// Each line: size TAB path. If a host gives every file its own link (Google Drive,
// Dropbox), add the link as a third column: size TAB path TAB link.
import { readdirSync, statSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const FOLDERS = ["base", "songs", "sound", "videos", "mp3s", "bgv", "bgphoto", "assets"];
const root = process.argv[2];
if (!root || !existsSync(root)) {
  console.error('Usage: npm run filelist -- "<your WebKaraoke folder>"');
  process.exit(1);
}
const out = join(root, "webkaraoke.txt");

// Keep links already typed into an existing list.
const links = new Map();
if (existsSync(out)) {
  for (const line of readFileSync(out, "utf8").split(/\r?\n/)) {
    const p = line.split("\t");
    if (p[2]) links.set(p[1], p[2]);
  }
}

const rows = [];
let total = 0;
function walk(dir) {
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (d.name.startsWith(".") || d.name.endsWith(".part")) continue;
    const full = join(dir, d.name);
    if (d.isDirectory()) walk(full);
    else if (d.isFile()) {
      const path = relative(root, full).split(sep).join("/");
      const size = statSync(full).size;
      total += size;
      rows.push([size, path, links.get(path)].filter((x) => x !== undefined).join("\t"));
    }
  }
}
for (const f of FOLDERS) if (existsSync(join(root, f))) walk(join(root, f));
rows.sort((a, b) => a.split("\t")[1].localeCompare(b.split("\t")[1]));

writeFileSync(out, `# WebKaraoke file list: size<TAB>path[<TAB>link]\n${rows.join("\n")}\n`);
console.log(`Wrote ${out}: ${rows.length} files, ${(total / 1e6).toFixed(0)} MB.`);
console.log("Upload the folder with this file, then paste the link to webkaraoke.txt into the app.");
