// The lyrics design controls. One definition, used by Settings on the screen and by the phone
// remote, so both always offer the same things.

export const FONTS = {
  party: { name: "Party", css: '"Baloo 2", "Segoe UI", Roboto, sans-serif' },
  bubbly: { name: "Bubbly", css: '"Fredoka", "Segoe UI", Roboto, sans-serif' },
  poster: { name: "Poster", css: '"Lilita One", "Segoe UI", Roboto, sans-serif' },
  friendly: { name: "Friendly", css: '"Nunito", "Segoe UI", Roboto, sans-serif' },
  clean: { name: "Clean", css: '"Poppins", "Segoe UI", Roboto, sans-serif' },
  serif: { name: "Serif", css: 'Georgia, "Noto Serif", "Times New Roman", serif' },
};

/** Everything "Reset" goes back to. */
export const LYRIC_DEFAULTS = {
  fontSize: 6, font: "party", colorBase: "#ffffff", colorSung: "#3ec7ff", textFx: "shadow", outline: 3,
  lyricBox: "off", position: "bottom", lineAlign: "stagger", lineGap: 0.35, letterGap: 0.01, sideMargin: 10, upper: false,
};

/** Ready-made looks: one tap sets font, colors and effect. */
export const LYRIC_STYLES = {
  classic: { name: "Classic", font: "party", colorBase: "#ffffff", colorSung: "#3ec7ff", textFx: "shadow" },
  videoke: { name: "Videoke", font: "clean", colorBase: "#ffffff", colorSung: "#ff3b3b", textFx: "outline", outline: 3 },
  gold: { name: "Gold", font: "poster", colorBase: "#fff6d6", colorSung: "#ffb800", textFx: "outline", outline: 2 },
  neon: { name: "Neon", font: "bubbly", colorBase: "#ffffff", colorSung: "#ff4fd8", textFx: "glow" },
  fresh: { name: "Fresh", font: "friendly", colorBase: "#ffffff", colorSung: "#4ade80", textFx: "shadow" },
  sunny: { name: "Sunny", font: "party", colorBase: "#ffe95c", colorSung: "#ff7a3d", textFx: "outline", outline: 2 },
};

// The values each setting may take (the remote's messages are checked against this).
export const LYRIC_RULES = {
  fontSize: { min: 3, max: 10 },
  font: { list: Object.keys(FONTS) },
  colorBase: { color: true },
  colorSung: { color: true },
  textFx: { list: ["none", "shadow", "outline", "glow"] },
  outline: { min: 1, max: 6 },
  lyricBox: { list: ["off", "soft", "dark"] },
  position: { list: ["bottom", "center", "top"] },
  lineAlign: { list: ["stagger", "center", "left"] },
  lineGap: { min: 0, max: 2 },
  letterGap: { min: 0, max: 0.2 },
  sideMargin: { min: 0, max: 30 },
  upper: { bool: true },
};

/** The value made safe, or undefined if it isn't allowed. */
export function cleanLyricValue(key, value) {
  const r = LYRIC_RULES[key];
  if (!r) return undefined;
  if (r.bool) return !!value;
  if (r.color) return /^#[0-9a-f]{6}$/i.test(String(value)) ? String(value) : undefined;
  if (r.list) return r.list.includes(value) ? value : undefined;
  const v = Number(value);
  return Number.isFinite(v) ? Math.min(r.max, Math.max(r.min, v)) : undefined;
}

const BASE = ["#ffffff", "#ffe95c", "#b8ecff", "#ffc9e3", "#c9ffd9"];
const SUNG = ["#3ec7ff", "#ff4fd8", "#ffb800", "#4ade80", "#ff3b3b", "#a66bff"];

const seg = (key, opts) => `<div class="seg" data-ly="${key}">${opts.map(([v, n]) => `<button type="button" data-v="${v}">${n}</button>`).join("")}</div>`;
const row = (name, inner, cls = "") => `<div class="lrow ${cls}"><span>${name}</span>${inner}</div>`;
const range = (key, name, step) => {
  const r = LYRIC_RULES[key];
  return `<div class="lrow"><span>${name} <em data-out="${key}"></em></span><div class="slide">` +
    `<button type="button" data-nudge="${key}" data-by="-1" aria-label="${name}: less">−</button>` +
    `<input data-ly="${key}" type="range" min="${r.min}" max="${r.max}" step="${step}" aria-label="${name}">` +
    `<button type="button" data-nudge="${key}" data-by="1" aria-label="${name}: more">+</button></div></div>`;
};
const colors = (key, name, list) =>
  row(name, `<div class="swatches" data-ly="${key}">${list.map((c) => `<button type="button" data-v="${c}" style="--c:${c}" aria-label="${name} ${c}"></button>`).join("")}` +
    `<label class="custom" title="Any color"><input type="color" aria-label="${name}: any color"></label></div>`);

const NUDGE = { fontSize: 0.5, sideMargin: 2, outline: 1 };
const OUT = {
  fontSize: (v) => `${Math.round((v / LYRIC_DEFAULTS.fontSize) * 100)}%`,
  sideMargin: (v) => `${Math.round(v)}%`,
  outline: (v) => `${Math.round(v)}`,
};

/**
 * Builds the controls inside `root`. `set(key, value, dragging)` is called on each change; the key
 * "style" means a ready-made look and "reset" means back to the defaults.
 * Returns sync(values), which shows the current settings.
 */
export function lyricPanel(root, set) {
  let cur = {};
  let dragging = null; // the slider under the finger: don't let an echo of its value move it
  root.classList.add("lyp");
  root.innerHTML =
    row("Style", `<div class="looks">${Object.entries(LYRIC_STYLES).map(([id, s]) =>
      `<button type="button" data-look="${id}" style='font-family:${FONTS[s.font].css}'><b style="color:${s.colorSung}">Sing</b> <b style="color:${s.colorBase}">along</b><small>${s.name}</small></button>`).join("")}</div>`) +
    range("fontSize", "Size", 0.25) +
    row("Font", `<div class="chips" data-ly="font">${Object.entries(FONTS).map(([id, f]) => `<button type="button" data-v="${id}" style='font-family:${f.css}'>${f.name}</button>`).join("")}</div>`) +
    colors("colorBase", "Words to sing", BASE) +
    colors("colorSung", "Words already sung", SUNG) +
    row("Text effect", seg("textFx", [["none", "Plain"], ["shadow", "Shadow"], ["outline", "Outline"], ["glow", "Glow"]])) +
    `<div data-if="outline">${range("outline", "Outline thickness", 1)}</div>` +
    row("Dark box behind words", seg("lyricBox", [["off", "Off"], ["soft", "Light"], ["dark", "Dark"]])) +
    row("Position", seg("position", [["top", "Top"], ["center", "Middle"], ["bottom", "Bottom"]])) +
    `<details><summary>Spacing and layout</summary>` +
    row("Lines", seg("lineAlign", [["stagger", "Left / right"], ["center", "Center"], ["left", "Left"]])) +
    row("Space between lines", seg("lineGap", [[0.1, "Small"], [0.35, "Normal"], [0.8, "Big"]])) +
    row("Space between letters", seg("letterGap", [[0.01, "Normal"], [0.05, "Wide"], [0.1, "Wider"]])) +
    range("sideMargin", "Space at the sides", 1) +
    row("CAPITAL LETTERS", seg("upper", [["", "Off"], ["1", "On"]])) +
    `</details><button type="button" class="lyreset" data-reset>↺ Reset lyrics design</button>`;

  root.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.look) return set("style", b.dataset.look);
    if ("reset" in b.dataset) return set("reset", true);
    if (b.dataset.nudge) {
      const k = b.dataset.nudge;
      return set(k, cleanLyricValue(k, Number(cur[k]) + Number(b.dataset.by) * NUDGE[k]));
    }
    const key = b.closest("[data-ly]")?.dataset.ly;
    if (!key) return;
    const r = LYRIC_RULES[key];
    set(key, r.bool ? !!b.dataset.v : "min" in r ? Number(b.dataset.v) : b.dataset.v);
  });
  root.querySelectorAll("input[type=range]").forEach((el) => {
    el.addEventListener("input", () => { dragging = el; set(el.dataset.ly, Number(el.value), true); });
    el.addEventListener("change", () => { dragging = null; set(el.dataset.ly, Number(el.value)); });
  });
  root.querySelectorAll("input[type=color]").forEach((el) =>
    el.addEventListener("input", () => set(el.closest("[data-ly]").dataset.ly, el.value, true)));

  return function sync(values) {
    cur = { ...LYRIC_DEFAULTS, ...values };
    root.querySelectorAll("[data-ly]").forEach((el) => {
      const key = el.dataset.ly, v = cur[key], r = LYRIC_RULES[key];
      if (el.type === "range") {
        if (el !== dragging) el.value = v;
        return;
      }
      const buttons = [...el.querySelectorAll("button")];
      let on;
      if (r.bool) on = buttons.find((b) => !!b.dataset.v === !!v);
      else if ("min" in r) on = buttons.reduce((a, b) => (Math.abs(b.dataset.v - v) < Math.abs(a.dataset.v - v) ? b : a)); // the nearest step
      else on = buttons.find((b) => b.dataset.v.toLowerCase() === String(v).toLowerCase());
      buttons.forEach((b) => { b.classList.toggle("on", b === on); b.setAttribute("aria-pressed", String(b === on)); });
      const custom = el.querySelector(".custom");
      if (custom) {
        custom.classList.toggle("on", !on);
        const inp = custom.querySelector("input");
        if (document.activeElement !== inp) inp.value = v;
      }
    });
    root.querySelectorAll("[data-out]").forEach((o) => (o.textContent = OUT[o.dataset.out](cur[o.dataset.out])));
    root.querySelector('[data-if="outline"]').hidden = cur.textFx !== "outline";
    root.querySelectorAll("[data-look]").forEach((b) => {
      const s = LYRIC_STYLES[b.dataset.look];
      b.classList.toggle("on", Object.keys(s).every((k) => k === "name" || String(s[k]).toLowerCase() === String(cur[k]).toLowerCase()));
    });
  };
}
