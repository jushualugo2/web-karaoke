// The top 10 in the top left corner: three singers at a time, scrolling slowly in a loop.

const SHOW = 3; // singers seen at once
const EACH_MS = 3500; // one singer further
const MEDALS = ["🥇", "🥈", "🥉"];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export class Ranking {
  /** `box` has a .rk-view with an <ol> in it. */
  constructor(box) {
    this.view = box.querySelector(".rk-view");
    this.ol = this.view.querySelector("ol");
    this.list = [];
    this.fresh = null; // the new score, shown in pink
    this.on = false;
    new ResizeObserver(() => this._lay()).observe(this.view);
  }

  /** list: [{ singer, title, score }], best first. `fresh` is the one just sung, if it is new in there. */
  show(list, fresh = null) {
    this.anim?.cancel();
    this.anim = null;
    this.list = list.slice(0, 10);
    this.fresh = this.list.includes(fresh) ? fresh : null;
    const n = this.list.length;
    this.loop = n > SHOW;
    // A loop goes on with the first singers after the last one, and has the last one above the first.
    const rows = this.loop ? [n - 1, ...Array(n).keys(), ...Array(SHOW + 1).keys()] : [...Array(n).keys()];
    this.ol.innerHTML = rows.map((i, k) => {
      const e = this.list[i];
      const cls = [e === this.fresh && "new", e === this.fresh && (!this.loop || (k > 0 && k <= n)) && "in", this.loop && i === n - 1 && "last"].filter(Boolean).join(" ");
      return `<li class="${cls}"${this.loop && (k === 0 || k > n) ? " aria-hidden=\"true\"" : ""}><span class="rk-p">${MEDALS[i] || i + 1}</span><span class="rk-m"><b>${esc(e.singer)}</b><span>${esc(e.title)}</span></span><b class="rk-s">${e.score}</b></li>`;
    }).join("");
    this.view.classList.toggle("loop", this.loop);
    this.view.style.setProperty("--n", Math.min(n, SHOW));
    const at = this.list.indexOf(this.fresh);
    this.pos = at < 0 ? 0 : Math.max(0, Math.min(at - 1, n - SHOW)); // the new one in the middle
    this.from = performance.now() + (at < 0 ? 1500 : 4500); // time to read it first
    this._lay();
  }

  /** Moves only while it can be seen. */
  run(on) {
    if (on === this.on) return;
    this.on = on;
    if (!this.anim) return this._lay();
    if (on) this.anim.play();
    else this.anim.pause();
  }

  _lay() {
    if (this.anim) this.pos = (this.anim.currentTime % this.anim.effect.getTiming().duration) / EACH_MS; // go on from there
    this.anim?.cancel();
    this.anim = null;
    clearTimeout(this.timer);
    const rows = this.ol.children, n = this.list.length;
    if (!rows.length || !this.view.clientHeight) return;
    if (!this.loop) return void (this.ol.style.transform = "none");
    const h = rows[1].getBoundingClientRect().height, margin = (li) => parseFloat(getComputedStyle(li).marginBottom);
    const row = h + margin(rows[1]), gap = margin(rows[0]) - margin(rows[1]); // the wider space after the last singer
    const fade = (this.view.getBoundingClientRect().height - SHOW * row + margin(rows[1])) / 2;
    const all = n + gap / row; // one round, in rows
    const y = (p) => `translateY(${fade - gap - (p + 1) * row}px)`;
    this.ol.style.transform = y(this.pos);
    if (!this.on) return;
    this.timer = setTimeout(() => {
      const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
      this.anim = this.ol.animate([{ transform: y(0) }, { transform: y(all) }], { duration: EACH_MS * all, iterations: Infinity, easing: calm ? `steps(${n})` : "linear" });
      this.anim.currentTime = this.pos * EACH_MS;
    }, Math.max(0, this.from - performance.now()));
  }
}
