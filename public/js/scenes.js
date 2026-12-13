// Built-in animated backgrounds ("scenes"): stage lights, disco, crowd and more.
// Drawn on a canvas at reduced resolution and 30 fps, slow and dim on purpose
// so they set the mood without pulling the singer's eyes from the lyrics.

const TAU = Math.PI * 2;
const rand = (a = 0, b = 1) => a + Math.random() * (b - a);
const hsl = (h, s, l, a = 1) => `hsla(${h % 360},${s}%,${l}%,${a})`;

function sky(ctx, w, h, top, bottom) {
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, top);
  g.addColorStop(1, bottom);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

function glow(ctx, x, y, r, color) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color);
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

/** A light beam from (x, y) pointing at `angle` (0 = straight down). */
function beam(ctx, x, y, angle, len, spread, color, alpha) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const g = ctx.createLinearGradient(0, 0, 0, len);
  g.addColorStop(0, color.replace("ALPHA", alpha));
  g.addColorStop(1, color.replace("ALPHA", 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(-len * 0.01, 0);
  ctx.lineTo(len * 0.01, 0);
  ctx.lineTo(len * spread, len);
  ctx.lineTo(-len * spread, len);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function dust(n) {
  return Array.from({ length: n }, () => ({ x: rand(), y: rand(), s: rand(0.4, 1.2), v: rand(0.004, 0.012), p: rand(0, TAU) }));
}

function drawDust(ctx, w, h, t, list, color) {
  ctx.fillStyle = color;
  for (const d of list) {
    const y = (d.y - t * d.v + 10) % 1;
    const x = d.x + Math.sin(t * 0.3 + d.p) * 0.01;
    ctx.globalAlpha = 0.25 + 0.25 * Math.sin(t + d.p);
    ctx.beginPath();
    ctx.arc(x * w, y * h, d.s * h * 0.003, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

export const SCENES = {
  stage: {
    name: "Stage lights",
    init: () => ({ dust: dust(40) }),
    draw(ctx, w, h, t, s) {
      sky(ctx, w, h, "#12061f", "#05030a");
      ctx.globalCompositeOperation = "lighter";
      const xs = [0.12, 0.32, 0.5, 0.68, 0.88];
      xs.forEach((x, i) => {
        const a = Math.sin(t * 0.22 + i * 1.3) * 0.4;
        const hue = (i * 65 + t * 6) % 360;
        beam(ctx, x * w, -h * 0.02, a, h * 1.15, 0.16, hsl(hue, 85, 60, "ALPHA"), 0.22);
      });
      glow(ctx, w * 0.5, h * 0.95, w * 0.45, "rgba(150,80,255,.18)");
      ctx.globalCompositeOperation = "source-over";
      drawDust(ctx, w, h, t, s.dust, "#fff");
    },
  },

  spotlight: {
    name: "Spotlight",
    init: () => ({ dust: dust(60) }),
    draw(ctx, w, h, t, s) {
      sky(ctx, w, h, "#120c08", "#050302");
      const x = w * (0.5 + 0.12 * Math.sin(t * 0.12));
      ctx.globalCompositeOperation = "lighter";
      beam(ctx, x, -h * 0.05, Math.sin(t * 0.12) * -0.08, h * 1.1, 0.22, "rgba(255,220,160,ALPHA)", 0.2);
      ctx.save();
      ctx.scale(1, 0.25);
      glow(ctx, x, h * 0.95 * 4, w * 0.25, "rgba(255,210,150,.25)");
      ctx.restore();
      ctx.globalCompositeOperation = "source-over";
      drawDust(ctx, w, h, t, s.dust, "#ffe9c4");
    },
  },

  disco: {
    name: "Disco ball",
    init: () => ({
      spots: Array.from({ length: 90 }, () => ({ lon: rand(0, TAU), lat: rand(-0.9, 0.9), hue: [0, 200, 290, 50, 160][Math.floor(rand(0, 5))] })),
    }),
    draw(ctx, w, h, t, s) {
      sky(ctx, w, h, "#070a1c", "#020308");
      ctx.globalCompositeOperation = "lighter";
      for (const p of s.spots) {
        const lon = p.lon + t * 0.12;
        const depth = Math.cos(lon);
        if (depth < 0) continue;
        const x = w / 2 + Math.sin(lon) * w * 0.62;
        const y = h * 0.5 + p.lat * h * 0.55;
        glow(ctx, x, y, h * 0.04 * (0.6 + depth), hsl(p.hue, 90, 70, 0.5 * depth));
      }
      ctx.globalCompositeOperation = "source-over";
      // the ball
      const bx = w / 2, by = h * 0.11, r = h * 0.06;
      const g = ctx.createRadialGradient(bx - r * 0.3, by - r * 0.3, r * 0.1, bx, by, r);
      g.addColorStop(0, "#d8dcf0");
      g.addColorStop(1, "#30344a");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(bx, by, r, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,.25)";
      ctx.beginPath();
      ctx.moveTo(bx, 0);
      ctx.lineTo(bx, by - r);
      ctx.stroke();
      glow(ctx, bx + Math.sin(t) * r * 0.4, by - r * 0.2, r * 0.5, "rgba(255,255,255,.35)");
    },
  },

  concert: {
    name: "Concert crowd",
    init: () => {
      const heads = [];
      for (let row = 0; row < 2; row++) {
        for (let x = -0.02; x < 1.04; x += rand(0.035, 0.055)) {
          heads.push({ x, row, r: rand(0.028, 0.036) * (row ? 1.25 : 1), p: rand(0, TAU), arm: Math.random() < 0.12 });
        }
      }
      return { heads };
    },
    draw(ctx, w, h, t, s) {
      sky(ctx, w, h, "#0a0618", "#1a0b22");
      ctx.globalCompositeOperation = "lighter";
      for (let i = 0; i < 6; i++) {
        const a = Math.PI + Math.sin(t * 0.25 + i * 1.7) * 0.5;
        const hue = [280, 200, 320, 180, 260, 40][i];
        beam(ctx, w * (0.1 + i * 0.16), h * 0.8, a, h * 1.0, 0.07, hsl(hue, 90, 60, "ALPHA"), 0.18);
      }
      glow(ctx, w * 0.5, h * 0.82, w * 0.5, "rgba(255,90,200,.16)");
      ctx.globalCompositeOperation = "source-over";
      for (const row of [0, 1]) {
        ctx.fillStyle = row ? "#020103" : "#07040c";
        const base = h * (row ? 1.0 : 0.94);
        for (const p of s.heads) {
          if (p.row !== row) continue;
          const bob = Math.sin(t * 1.6 + p.p) * h * 0.006;
          const x = p.x * w, r = p.r * h, y = base - r * 3.2 + bob;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, TAU);
          ctx.fill();
          ctx.beginPath();
          ctx.ellipse(x, base, r * 1.9, r * 2.3, 0, Math.PI, TAU);
          ctx.fill();
          if (p.arm) {
            ctx.lineWidth = r * 0.55;
            ctx.lineCap = "round";
            ctx.strokeStyle = ctx.fillStyle;
            const sway = Math.sin(t * 1.2 + p.p) * r * 0.8;
            ctx.beginPath();
            ctx.moveTo(x + r * 1.2, y + r * 1.6);
            ctx.lineTo(x + r * 1.6 + sway, y - r * 2.2);
            ctx.stroke();
          }
        }
        ctx.fillRect(0, base - 1, w, h);
      }
    },
  },

  retro: {
    name: "Retro neon",
    init: () => ({}),
    draw(ctx, w, h, t) {
      const hz = h * 0.56;
      sky(ctx, w, hz, "#0b0420", "#3a0f45");
      // sun
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, w, hz);
      ctx.clip();
      const sr = h * 0.2;
      const g = ctx.createLinearGradient(0, hz - sr, 0, hz);
      g.addColorStop(0, "rgba(255,200,90,.55)");
      g.addColorStop(1, "rgba(255,60,140,.45)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(w / 2, hz, sr, Math.PI, TAU);
      ctx.fill();
      ctx.fillStyle = "#2a0b38";
      for (let i = 0; i < 5; i++) ctx.fillRect(0, hz - sr * (0.12 + i * 0.17), w, sr * 0.035 * (5 - i) * 0.5 + 1);
      ctx.restore();
      // floor
      ctx.fillStyle = "#08030f";
      ctx.fillRect(0, hz, w, h - hz);
      ctx.strokeStyle = "rgba(255,70,200,.45)";
      ctx.lineWidth = Math.max(1, h * 0.002);
      const off = (t * 0.25) % 1;
      for (let i = 0; i < 14; i++) {
        const z = (i + off) / 14;
        const y = hz + (h - hz) * z * z;
        ctx.globalAlpha = z;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      ctx.globalAlpha = 0.6;
      ctx.strokeStyle = "rgba(80,200,255,.5)";
      for (let i = -12; i <= 12; i++) {
        ctx.beginPath();
        ctx.moveTo(w / 2 + i * w * 0.02, hz);
        ctx.lineTo(w / 2 + i * w * 0.16, h);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      glow(ctx, w / 2, hz, w * 0.5, "rgba(255,80,180,.15)");
    },
  },

  bokeh: {
    name: "Soft lights",
    init: () => ({
      dots: Array.from({ length: 38 }, () => ({ x: rand(), y: rand(), r: rand(0.05, 0.12), v: rand(0.004, 0.012), p: rand(0, TAU), hue: [330, 280, 200, 40, 180][Math.floor(rand(0, 5))] })),
    }),
    draw(ctx, w, h, t, s) {
      sky(ctx, w, h, "#0d0a1f", "#05040c");
      ctx.globalCompositeOperation = "lighter";
      for (const d of s.dots) {
        const y = ((d.y - t * d.v) % 1 + 1) % 1;
        const x = d.x + Math.sin(t * 0.2 + d.p) * 0.03;
        const a = 0.22 + 0.1 * Math.sin(t * 0.5 + d.p);
        glow(ctx, x * w, y * h * 1.2 - h * 0.1, d.r * h, hsl(d.hue, 80, 65, a));
      }
      ctx.globalCompositeOperation = "source-over";
    },
  },

  waves: {
    name: "Sound waves",
    init: () => ({}),
    draw(ctx, w, h, t) {
      sky(ctx, w, h, "#06122a", "#030610");
      ctx.globalCompositeOperation = "lighter";
      ctx.lineWidth = Math.max(1.5, h * 0.004);
      for (let k = 0; k < 5; k++) {
        ctx.strokeStyle = hsl(190 + k * 30, 80, 60, 0.28);
        ctx.beginPath();
        for (let x = 0; x <= w; x += 6) {
          const u = x / w;
          const env = Math.sin(u * Math.PI);
          const y = h * 0.42 + Math.sin(u * (6 + k) + t * (0.5 + k * 0.12) + k) * h * 0.09 * env
            + Math.sin(u * 17 - t * 0.8) * h * 0.015 * env;
          x ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        }
        ctx.stroke();
      }
      glow(ctx, w / 2, h * 0.42, w * 0.4, "rgba(60,140,255,.12)");
      ctx.globalCompositeOperation = "source-over";
    },
  },

  aurora: {
    name: "Aurora",
    init: () => ({ stars: dust(70) }),
    draw(ctx, w, h, t, s) {
      sky(ctx, w, h, "#030a14", "#06131a");
      ctx.fillStyle = "#fff";
      for (const d of s.stars) {
        ctx.globalAlpha = 0.3 + 0.3 * Math.sin(t * 0.8 + d.p);
        ctx.fillRect(d.x * w, d.y * h * 0.7, 1.2, 1.2);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "lighter";
      const colors = [[150, 0.22], [175, 0.18], [280, 0.14]];
      colors.forEach(([hue, a], k) => {
        for (let x = 0; x < w; x += 10) {
          const u = x / w;
          const y = h * (0.22 + k * 0.07) + Math.sin(u * 4 + t * 0.15 + k * 2) * h * 0.07 + Math.sin(u * 11 - t * 0.1) * h * 0.02;
          const len = h * (0.18 + 0.08 * Math.sin(u * 7 + t * 0.2 + k));
          const g = ctx.createLinearGradient(0, y, 0, y + len);
          g.addColorStop(0, hsl(hue, 80, 60, 0));
          g.addColorStop(0.25, hsl(hue, 80, 60, a));
          g.addColorStop(1, hsl(hue, 80, 60, 0));
          ctx.fillStyle = g;
          ctx.fillRect(x, y, 10.5, len);
        }
      });
      ctx.globalCompositeOperation = "source-over";
    },
  },

  dancefloor: {
    name: "Dance floor",
    init: () => ({ seed: Array.from({ length: 200 }, () => rand(0, 360)) }),
    draw(ctx, w, h, t, s) {
      const hz = h * 0.5;
      sky(ctx, w, hz, "#07041a", "#140828");
      ctx.globalCompositeOperation = "lighter";
      for (let i = 0; i < 4; i++) {
        beam(ctx, w * (0.2 + i * 0.2), 0, Math.sin(t * 0.3 + i * 2) * 0.45, h * 0.9, 0.09, hsl(200 + i * 40, 90, 60, "ALPHA"), 0.16);
      }
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = "#050310";
      ctx.fillRect(0, hz, w, h - hz);
      const cols = 10, rows = 7;
      const beat = Math.floor(t / 1.6);
      const xAt = (c, z) => w / 2 + (c / cols - 0.5) * w * (0.7 + z * 1.6);
      for (let r = 0; r < rows; r++) {
        const z0 = r / rows, z1 = (r + 1) / rows;
        const y0 = hz + (h - hz) * z0 * z0, y1 = hz + (h - hz) * z1 * z1;
        for (let c = 0; c < cols; c++) {
          const hue = s.seed[(r * cols + c + beat * 7) % s.seed.length];
          ctx.fillStyle = hsl(hue, 70, 45, 0.07 + 0.15 * z1);
          ctx.beginPath();
          ctx.moveTo(xAt(c, z0) + 1, y0 + 1);
          ctx.lineTo(xAt(c + 1, z0) - 1, y0 + 1);
          ctx.lineTo(xAt(c + 1, z1) - 1, y1 - 1);
          ctx.lineTo(xAt(c, z1) + 1, y1 - 1);
          ctx.closePath();
          ctx.fill();
        }
      }
    },
  },

  confetti: {
    name: "Party confetti",
    init: () => ({
      bits: Array.from({ length: 70 }, () => ({ x: rand(), y: rand(), v: rand(0.02, 0.045), p: rand(0, TAU), spin: rand(0.6, 1.6), hue: [330, 50, 190, 280, 140][Math.floor(rand(0, 5))] })),
    }),
    draw(ctx, w, h, t, s) {
      sky(ctx, w, h, "#120a24", "#07050f");
      glow(ctx, w * 0.2, h * 0.2, w * 0.4, "rgba(255,80,160,.14)");
      glow(ctx, w * 0.85, h * 0.7, w * 0.4, "rgba(60,180,255,.12)");
      for (const b of s.bits) {
        const y = ((b.y + t * b.v) % 1.1) - 0.05;
        const x = b.x + Math.sin(t * 0.7 + b.p) * 0.02;
        ctx.save();
        ctx.translate(x * w, y * h);
        ctx.rotate(t * b.spin + b.p);
        ctx.scale(1, Math.abs(Math.cos(t * b.spin * 1.3 + b.p)) + 0.15);
        ctx.fillStyle = hsl(b.hue, 85, 62, 0.7);
        ctx.fillRect(-h * 0.014, -h * 0.007, h * 0.028, h * 0.014);
        ctx.restore();
      }
    },
  },
};

export const SCENE_IDS = Object.keys(SCENES);

export class SceneRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.id = null;
    this.state = null;
    this._raf = 0;
    this._last = 0;
    this._t0 = performance.now();
    this._loop = this._loop.bind(this);
  }

  start(id) {
    if (!SCENES[id]) id = "stage";
    if (id !== this.id) {
      this.id = id;
      this.state = SCENES[id].init();
    }
    this.canvas.classList.add("on");
    if (!this._raf) this._raf = requestAnimationFrame(this._loop);
  }

  stop() {
    this.canvas.classList.remove("on");
    cancelAnimationFrame(this._raf);
    this._raf = 0;
  }

  get running() {
    return !!this._raf;
  }

  _loop(now) {
    this._raf = requestAnimationFrame(this._loop);
    // ~30 fps is plenty for slow motion; 15 fps in light mode, to leave the phone's CPU to the sound.
    if (now - this._last < (this.light ? 66 : 33)) return;
    this._last = now;
    const c = this.canvas;
    // Half resolution at most 960 px wide: soft lights do not need more, and TVs stay cool.
    const scale = Math.min(this.light ? 0.3 : 0.5, (this.light ? 640 : 960) / Math.max(1, c.clientWidth));
    const w = Math.max(1, Math.round(c.clientWidth * scale));
    const h = Math.max(1, Math.round(c.clientHeight * scale));
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    this.ctx.globalCompositeOperation = "source-over";
    this.ctx.globalAlpha = 1;
    SCENES[this.id].draw(this.ctx, w, h, (now - this._t0) / 1000, this.state);
  }
}
