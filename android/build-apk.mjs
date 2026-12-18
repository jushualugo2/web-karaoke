// Builds WebKaraoke.apk with the Android SDK command-line tools only (no Gradle, works offline).
// Needs: JDK 17+ (java, javac, keytool on PATH) and an Android SDK with build-tools + a platform.
// Usage: node android/build-apk.mjs   (from the project folder)
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// Version from package.json ("1.4.0" → code 10400): each release must raise it, for updates.
const VERSION_NAME = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const [vMaj, vMin, vPat] = VERSION_NAME.split(".").map(Number);
const VERSION_CODE = vMaj * 10000 + vMin * 100 + vPat;
const MIN_SDK = 26;
const TARGET_SDK = 34;

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const build = join(here, "build");
const isWin = process.platform === "win32";

// ------------------------------------------------------------ locate tools
const sdk =
  process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT ||
  (isWin ? join(process.env.LOCALAPPDATA, "Android", "Sdk") : join(process.env.HOME, "Android", "Sdk"));
if (!existsSync(sdk)) throw new Error(`Android SDK not found at ${sdk}. Set ANDROID_HOME.`);
const newest = (dir) =>
  readdirSync(dir).filter((d) => /^[\d.]+$/.test(d) || /^android-\d+$/.test(d))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
const buildTools = join(sdk, "build-tools", newest(join(sdk, "build-tools")));
const platform = join(sdk, "platforms", newest(join(sdk, "platforms")));
const androidJar = join(platform, "android.jar");
const exe = (name) => join(buildTools, isWin ? `${name}.exe` : name);
const aapt2 = exe("aapt2");
const aapt = exe("aapt");
const zipalign = exe("zipalign");
const d8Jar = join(buildTools, "lib", "d8.jar");
const apksignerJar = join(buildTools, "lib", "apksigner.jar");
console.log(`SDK build-tools: ${buildTools}\nPlatform: ${platform}`);

const run = (cmd, args, opts = {}) => {
  try {
    return execFileSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", ...opts });
  } catch (e) {
    console.error(e.stdout || "", e.stderr || "");
    throw new Error(`${cmd.split(/[\\/]/).pop()} failed`);
  }
};
const walk = (dir, ext) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p, ext) : p.endsWith(ext) ? [p] : [];
  });

// ------------------------------------------------------------ fresh build dir
rmSync(build, { recursive: true, force: true });
for (const d of ["assets/www", "gen", "classes", "dex"]) mkdirSync(join(build, d), { recursive: true });

// 1. Web app -> assets/www (the bundled synth must exist)
if (!existsSync(join(root, "public", "vendor", "libs.js"))) run(process.execPath, [join(root, "build.mjs")], { cwd: root });
cpSync(join(root, "public"), join(build, "assets", "www"), { recursive: true });
cpSync(join(here, "web"), join(build, "assets", "www"), { recursive: true });
// Written for current browsers, shipped for old ones too: phones that never updated their
// WebView, and TV browsers that open the phone's address.
{
  const { transformSync } = await import("esbuild");
  for (const f of [...walk(join(build, "assets", "www"), ".js"), ...walk(join(build, "assets", "www"), ".css")]) {
    const css = f.endsWith(".css");
    const out = transformSync(readFileSync(f, "utf8"), { loader: css ? "css" : "js", target: "chrome80", minify: /vendor/.test(f), legalComments: "inline" });
    writeFileSync(f, out.code);
  }
}
console.log("1/6 Web app copied");

// 2. Resources
run(aapt2, ["compile", "--dir", join(here, "res"), "-o", join(build, "res.zip")]);
run(aapt2, [
  "link", "-o", join(build, "base.apk"),
  "-I", androidJar,
  "--manifest", join(here, "AndroidManifest.xml"),
  "--java", join(build, "gen"),
  "--min-sdk-version", String(MIN_SDK),
  "--target-sdk-version", String(TARGET_SDK),
  "--version-code", String(VERSION_CODE),
  "--version-name", VERSION_NAME,
  "--auto-add-overlay",
  join(build, "res.zip"),
]);
console.log("2/6 Resources linked");

// 3. Java -> class files
const sources = [...walk(join(here, "src"), ".java"), ...walk(join(build, "gen"), ".java")];
run("javac", [
  "-source", "8", "-target", "8", "-encoding", "UTF-8", "-nowarn", "-Xlint:-options",
  "-bootclasspath", androidJar, "-d", join(build, "classes"), ...sources,
]);
console.log("3/6 Java compiled");

// 4. class files -> classes.dex
const classes = walk(join(build, "classes"), ".class");
run("java", ["-cp", d8Jar, "com.android.tools.r8.D8", "--release", "--min-api", String(MIN_SDK),
  "--lib", androidJar, "--output", join(build, "dex"), ...classes]);
console.log("4/6 Dex built");

// 5. Add dex, align
cpSync(join(build, "base.apk"), join(build, "unaligned.apk"));
run(aapt, ["add", join(build, "unaligned.apk"), "classes.dex"], { cwd: join(build, "dex") });
// Assets are added here (not by aapt2 -A) so zip paths always use "/" , also on Windows.
const assetFiles = walk(join(build, "assets"), "").map((f) => relative(build, f).split(/[\\/]/).join("/"));
run(aapt, ["add", join(build, "unaligned.apk"), ...assetFiles], { cwd: build });
run(zipalign, ["-f", "-p", "4", join(build, "unaligned.apk"), join(build, "aligned.apk")]);
console.log("5/6 Packaged and aligned");

// 6. Sign with the project's own key (created once, kept in android/keystore/)
const ksDir = join(here, "keystore");
const ks = join(ksDir, "webkaraoke.jks");
const ksProps = join(ksDir, "keystore.properties");
if (!existsSync(ks)) {
  mkdirSync(ksDir, { recursive: true });
  const pass = randomBytes(18).toString("base64url");
  run("keytool", [
    "-genkeypair", "-keystore", ks, "-storetype", "PKCS12", "-storepass", pass, "-keypass", pass,
    "-alias", "webkaraoke", "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000",
    "-dname", "CN=Web Karaoke, O=Personal",
  ]);
  writeFileSync(ksProps, `storePassword=${pass}\nkeyAlias=webkaraoke\n`);
  console.log(`   Created signing key ${relative(root, ks)} (keep it: updates must use the same key)`);
}
const props = Object.fromEntries(readFileSync(ksProps, "utf8").trim().split(/\r?\n/).map((l) => l.split("=")));
const outApk = join(root, "WebKaraoke.apk");
run("java", ["-jar", apksignerJar, "sign", "--ks", ks, "--ks-pass", `pass:${props.storePassword}`,
  "--ks-key-alias", props.keyAlias, "--out", outApk, join(build, "aligned.apk")]);
run("java", ["-jar", apksignerJar, "verify", outApk]);
console.log(`6/6 Signed\n\nBuilt ${relative(process.cwd(), outApk) || outApk} (${(statSync(outApk).size / 1048576).toFixed(1)} MB)`);
