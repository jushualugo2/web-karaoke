// Small pictures of the animated backgrounds, to pick from. Used in Settings and on the phone remote.
import { SCENES } from "./scenes.js";

/** Fills `box`; pick(id) is called for a touched one. Returns show(id), which marks the one in use. */
export function sceneTiles(box, pick) {
  box.innerHTML = Object.entries(SCENES).map(([id, s]) => `<button type="button" data-scene="${id}"><canvas width="120" height="68"></canvas><span>${s.name}</span></button>`).join("") +
    '<button type="button" data-scene="mix"><div class="mixpic">🎲</div><span>Mix</span></button>';
  const beat = { level: 0.5, bass: 0.5, kick: 0.5, beats: 3, bands: new Float32Array(32).map((_, i) => 0.75 - i * 0.015 + 0.15 * Math.sin(i * 1.7)) };
  const tiles = [...box.querySelectorAll("button")];
  tiles.forEach((b) => {
    const c = b.querySelector("canvas"), s = SCENES[b.dataset.scene];
    if (!c) return;
    const ctx = c.getContext("2d");
    try {
      const st = s.init();
      for (let t = 8; t < 9; t += 0.1) { ctx.save(); s.draw(ctx, 120, 68, t, st, beat); ctx.restore(); }
    } catch { /* just no picture */ }
  });
  box.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b) pick(b.dataset.scene);
  });
  return (id) => tiles.forEach((b) => b.classList.toggle("on", b.dataset.scene === id));
}
