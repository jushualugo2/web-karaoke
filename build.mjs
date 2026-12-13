// Bundles the third-party libraries into public/vendor so the app runs fully offline.
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";

mkdirSync("public/vendor", { recursive: true });

await build({
  stdin: {
    contents: `
      export { WorkletSynthesizer, Sequencer } from "spessasynth_lib";
      export { SpessaSynthProcessor, SpessaSynthSequencer, SoundBankLoader, BasicSoundBank, BasicMIDI } from "spessasynth_core";
      export { default as qrcode } from "qrcode-generator";
    `,
    resolveDir: ".",
    loader: "js",
  },
  bundle: true,
  format: "esm",
  minify: true,
  outfile: "public/vendor/libs.js",
  logLevel: "info",
});

copyFileSync(
  "node_modules/spessasynth_lib/dist/spessasynth_processor.min.js",
  "public/vendor/spessasynth_processor.min.js",
);
console.log("Copied synth worklet processor.");

// Lyric fonts (SIL Open Font License), bundled so they work offline on the phone.
const FONT_FILES = {
  "baloo-2": [700, 800], fredoka: [700], "lilita-one": [400], nunito: [800], poppins: [700],
};
mkdirSync("public/fonts", { recursive: true });
for (const [pkg, weights] of Object.entries(FONT_FILES)) {
  for (const w of weights) {
    copyFileSync(`node_modules/@fontsource/${pkg}/files/${pkg}-latin-${w}-normal.woff2`, `public/fonts/${pkg}-${w}.woff2`);
  }
  copyFileSync(`node_modules/@fontsource/${pkg}/LICENSE`, `public/fonts/${pkg}-LICENSE.txt`);
}
console.log("Copied lyric fonts.");
