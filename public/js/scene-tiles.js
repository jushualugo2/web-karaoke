// Small pictures of the animated backgrounds, to pick from. Used in Settings and on the phone remote.
import { SCENES, pictures } from "./scenes.js";

/** Fills `box`; pick(id) is called for a touched one. Returns show(id), which marks the one in use. */
export function sceneTiles(box, pick) {
  box.innerHTML = Object.entries(SCENES).map(([id, s]) => `<button type="button" data-scene="${id}"><canvas width="120" height="68"></canvas><span>${s.name}</span></button>`).join("") +
    '<button type="button" data-scene="mix"><div class="mixpic">🎲</div><span>Mix</span></button>';
  const tiles = [...box.querySelectorAll("button")];
  pictures((id) => box.querySelector(`[data-scene="${id}"] canvas`));
  box.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b) pick(b.dataset.scene);
  });
  return (id) => tiles.forEach((b) => b.classList.toggle("on", b.dataset.scene === id));
}
