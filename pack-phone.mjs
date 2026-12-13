// Makes web-karaoke-phone.zip: everything the phone needs (no node_modules, no npm install).
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

if (!existsSync("public/vendor/libs.js")) execFileSync(process.execPath, ["build.mjs"], { stdio: "inherit" });
const out = "web-karaoke-phone.zip";
const files = ["server.js", "start-phone.sh", "README.md", "public"];
rmSync(out, { force: true });

if (process.platform === "win32") {
  // Windows' own bsdtar writes real zip files (Git Bash's GNU tar does not).
  const tar = join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  execFileSync(tar, ["-a", "-c", "-f", out, ...files], { stdio: "inherit" });
} else if (process.platform === "darwin") {
  execFileSync("tar", ["-a", "-c", "-f", out, ...files], { stdio: "inherit" });
} else {
  execFileSync("zip", ["-r", "-q", out, ...files], { stdio: "inherit" });
}
console.log(`Created ${out}. Copy it to the phone (e.g. the Download folder).`);
