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

/**
 * Follows the music for the backgrounds: overall loudness, bass, and a "kick" that jumps to 1
 * on each beat and fades. All 0 when nothing plays, so scenes fall back to their slow drift.
 */
export class Beat {
  constructor() {
    this.level = 0; this.bass = 0; this.kick = 0; this.beats = 0;
    this.bands = new Float32Array(32); // spectrum, low to high, 0..1
    this._avg = 0; this._last = 0; this.source = null;
  }

  update(now) {
    const an = this.source?.();
    if (!an) {
      this.level *= 0.9; this.bass *= 0.9; this.kick *= 0.8;
      this.bands.forEach((v, i) => (this.bands[i] = v * 0.9));
      return;
    }
    const d = this._data || (this._data = new Uint8Array(an.frequencyBinCount));
    an.getByteFrequencyData(d);
    const hz = an.context.sampleRate / an.fftSize; // per bin
    const bin = (f) => Math.max(1, Math.min(d.length - 1, Math.round(f / hz)));
    const avg = (a, b) => { let s = 0; for (let i = a; i <= b; i++) s += d[i]; return s / ((b - a + 1) * 255); };
    const bass = avg(bin(40), bin(150));
    const all = avg(bin(40), bin(8000));
    // spectrum in 32 log-spaced bands, 50 Hz .. 12 kHz
    for (let i = 0; i < 32; i++) {
      const a = bin(50 * Math.pow(240, i / 32)), b = Math.max(a, bin(50 * Math.pow(240, (i + 1) / 32)) - 1);
      const v = avg(a, b);
      this.bands[i] += (v - this.bands[i]) * (v > this.bands[i] ? 0.6 : 0.2);
    }
    this.level += (Math.min(1, all * 1.3) - this.level) * 0.3;
    // A beat: low-end power (linear, so kicks stand out) jumps well above its recent average,
    // and not too soon after the last one.
    const f = this._f || (this._f = new Float32Array(an.frequencyBinCount));
    an.getFloatFrequencyData(f);
    let p = 0;
    for (let i = bin(40); i <= bin(160); i++) p += Math.pow(10, f[i] / 10);
    const rise = p - (this._prev || 0);
    this._prev = p;
    this._avg = this._avg * 0.94 + p * 0.06;
    if (rise > 0 && p > this._avg * 1.5 && p > 1e-6 && now - this._last > 250) {
      this.kick = 1;
      this.beats++;
      this._last = now;
    } else this.kick *= 0.82;
    this.bass = bass;
  }
}

export const SCENES = {
  stage: {
    name: "Stage lights",
    init: () => ({ dust: dust(40) }),
    draw(ctx, w, h, t, s, b) {
      sky(ctx, w, h, "#12061f", "#05030a");
      ctx.globalCompositeOperation = "lighter";
      const xs = [0.12, 0.32, 0.5, 0.68, 0.88];
      xs.forEach((x, i) => {
        const a = Math.sin(t * 0.22 + i * 1.3) * 0.4;
        const hue = (i * 65 + t * 6) % 360;
        beam(ctx, x * w, -h * 0.02, a, h * 1.15, 0.16, hsl(hue, 85, 60, "ALPHA"), 0.2 + b.kick * 0.25);
      });
      glow(ctx, w * 0.5, h * 0.95, w * (0.45 + b.level * 0.25), `rgba(150,80,255,${0.18 + b.kick * 0.2})`);
      ctx.globalCompositeOperation = "source-over";
      drawDust(ctx, w, h, t, s.dust, "#fff");
    },
  },

  spotlight: {
    name: "Spotlight",
    init: () => ({ dust: dust(60) }),
    draw(ctx, w, h, t, s, b) {
      sky(ctx, w, h, "#120c08", "#050302");
      const x = w * (0.5 + 0.12 * Math.sin(t * 0.12));
      ctx.globalCompositeOperation = "lighter";
      beam(ctx, x, -h * 0.05, Math.sin(t * 0.12) * -0.08, h * 1.1, 0.22 + b.level * 0.05, "rgba(255,220,160,ALPHA)", 0.18 + b.level * 0.12 + b.kick * 0.08);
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
    draw(ctx, w, h, t, s, b) {
      sky(ctx, w, h, "#070a1c", "#020308");
      s.spin = (s.spin || 0) + (0.004 + b.level * 0.01);
      ctx.globalCompositeOperation = "lighter";
      for (const p of s.spots) {
        const lon = p.lon + s.spin;
        const depth = Math.cos(lon);
        if (depth < 0) continue;
        const x = w / 2 + Math.sin(lon) * w * 0.62;
        const y = h * 0.5 + p.lat * h * 0.55;
        glow(ctx, x, y, h * 0.04 * (0.6 + depth) * (1 + b.kick * 0.6), hsl(p.hue, 90, 70, (0.5 + b.kick * 0.3) * depth));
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
    draw(ctx, w, h, t, s, b) {
      sky(ctx, w, h, "#0a0618", "#1a0b22");
      ctx.globalCompositeOperation = "lighter";
      for (let i = 0; i < 6; i++) {
        const a = Math.PI + Math.sin(t * 0.25 + i * 1.7) * 0.5;
        const hue = [280, 200, 320, 180, 260, 40][i];
        beam(ctx, w * (0.1 + i * 0.16), h * 0.8, a, h * 1.0, 0.07, hsl(hue, 90, 60, "ALPHA"), 0.16 + b.kick * 0.2);
      }
      glow(ctx, w * 0.5, h * 0.82, w * 0.5, "rgba(255,90,200,.16)");
      ctx.globalCompositeOperation = "source-over";
      for (const row of [0, 1]) {
        ctx.fillStyle = row ? "#020103" : "#07040c";
        const base = h * (row ? 1.0 : 0.94);
        for (const p of s.heads) {
          if (p.row !== row) continue;
          const bob = Math.sin(t * 1.6 + p.p) * h * 0.006 - b.kick * h * 0.018 * (0.5 + 0.5 * Math.sin(p.p * 3));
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
    draw(ctx, w, h, t, s, b) {
      const hz = h * 0.56;
      s.run = (s.run || 0) + 0.008 + b.level * 0.03;
      sky(ctx, w, hz, "#0b0420", "#3a0f45");
      // sun
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, w, hz);
      ctx.clip();
      const sr = h * (0.2 + b.kick * 0.02);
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
      const off = s.run % 1;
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
      glow(ctx, w / 2, hz, w * 0.5, `rgba(255,80,180,${0.15 + b.kick * 0.2})`);
    },
  },

  bokeh: {
    name: "Soft lights",
    init: () => ({
      dots: Array.from({ length: 38 }, () => ({ x: rand(), y: rand(), r: rand(0.05, 0.12), v: rand(0.004, 0.012), p: rand(0, TAU), hue: [330, 280, 200, 40, 180][Math.floor(rand(0, 5))] })),
    }),
    draw(ctx, w, h, t, s, b) {
      sky(ctx, w, h, "#0d0a1f", "#05040c");
      ctx.globalCompositeOperation = "lighter";
      for (const d of s.dots) {
        const y = ((d.y - t * d.v) % 1 + 1) % 1;
        const x = d.x + Math.sin(t * 0.2 + d.p) * 0.03;
        const a = 0.22 + 0.1 * Math.sin(t * 0.5 + d.p) + b.kick * 0.12;
        glow(ctx, x * w, y * h * 1.2 - h * 0.1, d.r * h * (1 + b.level * 0.35), hsl(d.hue, 80, 65, a));
      }
      ctx.globalCompositeOperation = "source-over";
    },
  },

  waves: {
    name: "Sound waves",
    init: () => ({}),
    draw(ctx, w, h, t, s, b) {
      sky(ctx, w, h, "#06122a", "#030610");
      ctx.globalCompositeOperation = "lighter";
      ctx.lineWidth = Math.max(1.5, h * 0.004);
      for (let k = 0; k < 5; k++) {
        ctx.strokeStyle = hsl(190 + k * 30, 80, 60, 0.28);
        ctx.beginPath();
        for (let x = 0; x <= w; x += 6) {
          const u = x / w;
          const env = Math.sin(u * Math.PI);
          const band = b.bands[Math.min(31, Math.floor(u * 24) + k)];
          const y = h * 0.42 + Math.sin(u * (6 + k) + t * (0.5 + k * 0.12) + k) * h * (0.06 + band * 0.22) * env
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
    draw(ctx, w, h, t, s, b) {
      sky(ctx, w, h, "#030a14", "#06131a");
      ctx.fillStyle = "#fff";
      for (const d of s.stars) {
        ctx.globalAlpha = 0.3 + 0.3 * Math.sin(t * 0.8 + d.p);
        ctx.fillRect(d.x * w, d.y * h * 0.7, 1.2, 1.2);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "lighter";
      const lift = 1 + b.level * 0.8 + b.kick * 0.4;
      const colors = [[150, 0.22 * lift], [175, 0.18 * lift], [280, 0.14 * lift]];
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
    draw(ctx, w, h, t, s, b) {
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
      const beat = b.beats || Math.floor(t / 1.6); // with music: one change per beat
      const xAt = (c, z) => w / 2 + (c / cols - 0.5) * w * (0.7 + z * 1.6);
      for (let r = 0; r < rows; r++) {
        const z0 = r / rows, z1 = (r + 1) / rows;
        const y0 = hz + (h - hz) * z0 * z0, y1 = hz + (h - hz) * z1 * z1;
        for (let c = 0; c < cols; c++) {
          const hue = s.seed[(r * cols + c + beat * 7) % s.seed.length];
          ctx.fillStyle = hsl(hue, 70, 45 + b.kick * 15, 0.07 + (0.15 + b.kick * 0.15) * z1);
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
    draw(ctx, w, h, t, s, b) {
      sky(ctx, w, h, "#120a24", "#07050f");
      s.fall = (s.fall || 0) + 1 / 30 * (1 + b.level * 1.5 + b.kick * 2);
      glow(ctx, w * 0.2, h * 0.2, w * 0.4, "rgba(255,80,160,.14)");
      glow(ctx, w * 0.85, h * 0.7, w * 0.4, "rgba(60,180,255,.12)");
      for (const c of s.bits) {
        const y = ((c.y + s.fall * c.v) % 1.1) - 0.05;
        const x = c.x + Math.sin(t * 0.7 + c.p) * 0.02;
        ctx.save();
        ctx.translate(x * w, y * h);
        ctx.rotate(t * c.spin + c.p);
        ctx.scale(1, Math.abs(Math.cos(t * c.spin * 1.3 + c.p)) + 0.15);
        ctx.fillStyle = hsl(c.hue, 85, 62, 0.7);
        ctx.fillRect(-h * 0.014, -h * 0.007, h * 0.028, h * 0.014);
        ctx.restore();
      }
    },
  },

  equalizer: {
    name: "Equalizer",
    init: () => ({ peaks: new Float32Array(32) }),
    draw(ctx, w, h, t, s, b) {
      sky(ctx, w, h, "#060716", "#02020a");
      const n = 32, gap = w * 0.006, bw = (w * 0.9 - gap * (n - 1)) / n, x0 = w * 0.05, base = h * 0.82;
      ctx.globalCompositeOperation = "lighter";
      glow(ctx, w / 2, base, w * 0.6, `rgba(120,80,255,${0.08 + b.kick * 0.15})`);
      for (let i = 0; i < n; i++) {
        // idle: a slow wave, so the screen is never empty
        const v = Math.max(Math.pow(b.bands[i], 1.8) * 1.15, 0.05 + 0.04 * Math.sin(t * 0.8 + i * 0.4));
        const bh = Math.min(1, v) * h * 0.5;
        s.peaks[i] = Math.max(bh, s.peaks[i] - h * 0.006);
        const x = x0 + i * (bw + gap), hue = 300 - (i / n) * 120;
        const g = ctx.createLinearGradient(0, base - bh, 0, base);
        g.addColorStop(0, hsl(hue, 90, 65, 0.5));
        g.addColorStop(1, hsl(hue, 90, 45, 0.12));
        ctx.fillStyle = g;
        ctx.fillRect(x, base - bh, bw, bh);
        ctx.fillStyle = hsl(hue, 90, 75, 0.6);
        ctx.fillRect(x, base - s.peaks[i] - h * 0.012, bw, h * 0.006);
        // reflection
        ctx.fillStyle = hsl(hue, 90, 50, 0.08);
        ctx.fillRect(x, base + h * 0.01, bw, bh * 0.25);
      }
      ctx.globalCompositeOperation = "source-over";
    },
  },

  rings: {
    name: "Beat rings",
    init: () => ({ rings: [], last: 0, hue: 200 }),
    draw(ctx, w, h, t, s, b) {
      sky(ctx, w, h, "#09051a", "#030209");
      // a new ring on every beat; without music, one every 1.5 s
      const tick = b.beats ? b.beats : Math.floor(t / 1.5);
      if (tick !== s.last) {
        s.last = tick;
        s.hue = (s.hue + 47) % 360;
        s.rings.push({ r: 0, hue: s.hue, a: b.beats ? 0.55 : 0.3 });
      }
      ctx.globalCompositeOperation = "lighter";
      glow(ctx, w / 2, h / 2, h * (0.25 + b.level * 0.25), hsl(s.hue, 80, 60, 0.12 + b.kick * 0.2));
      ctx.lineWidth = Math.max(2, h * 0.012);
      for (const r of s.rings) {
        r.r += h * 0.012;
        r.a *= 0.975;
        ctx.strokeStyle = hsl(r.hue, 90, 65, r.a);
        ctx.beginPath();
        ctx.arc(w / 2, h / 2, r.r, 0, TAU);
        ctx.stroke();
      }
      s.rings = s.rings.filter((r) => r.a > 0.02 && r.r < w);
      ctx.globalCompositeOperation = "source-over";
    },
  },

  lasers: {
    name: "Laser show",
    init: () => ({ haze: dust(50), hue: 120 }),
    draw(ctx, w, h, t, s, b) {
      sky(ctx, w, h, "#030608", "#010203");
      if (b.kick > 0.95) s.hue = (s.hue + 70) % 360; // new colour on the beat
      ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "round";
      for (const side of [-1, 1]) {
        const ox = w / 2 + side * w * 0.42, oy = h * 0.95;
        for (let i = 0; i < 7; i++) {
          const a = -Math.PI / 2 + side * (-0.55 + i * 0.16 + Math.sin(t * 0.7 + i * 0.5) * 0.12 * (1 + b.level * 2));
          const len = h * 1.4;
          ctx.strokeStyle = hsl(s.hue + i * 6 + (side > 0 ? 160 : 0), 100, 60, 0.18 + b.kick * 0.4);
          ctx.lineWidth = Math.max(1, h * 0.004 * (1 + b.kick * 1.5));
          ctx.beginPath();
          ctx.moveTo(ox, oy);
          ctx.lineTo(ox + Math.cos(a) * len, oy + Math.sin(a) * len);
          ctx.stroke();
        }
        glow(ctx, ox, oy, h * 0.08, hsl(s.hue, 100, 70, 0.5));
      }
      ctx.globalCompositeOperation = "source-over";
      drawDust(ctx, w, h, t, s.haze, "#bfe");
    },
  },

  warp: {
    name: "Warp tunnel",
    init: () => ({ stars: Array.from({ length: 160 }, () => ({ a: rand(0, TAU), z: rand(0.05, 1), hue: rand(180, 320) })) }),
    draw(ctx, w, h, t, s, b) {
      ctx.fillStyle = `rgba(3,2,12,${0.55 - b.level * 0.25})`; // leaves short trails
      ctx.fillRect(0, 0, w, h);
      const cx = w / 2, cy = h / 2, speed = 0.006 + b.level * 0.03 + b.kick * 0.02;
      ctx.globalCompositeOperation = "lighter";
      for (const p of s.stars) {
        const z0 = p.z;
        p.z -= speed;
        if (p.z <= 0.02) { p.z = 1; p.a = rand(0, TAU); continue; }
        const r0 = (0.05 / z0) * h, r1 = (0.05 / p.z) * h;
        ctx.strokeStyle = hsl(p.hue + t * 10, 90, 70, Math.min(0.9, 0.2 + (1 - p.z)));
        ctx.lineWidth = Math.max(1, (1 - p.z) * h * 0.006);
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(p.a) * r0, cy + Math.sin(p.a) * r0);
        ctx.lineTo(cx + Math.cos(p.a) * r1, cy + Math.sin(p.a) * r1);
        ctx.stroke();
      }
      glow(ctx, cx, cy, h * (0.15 + b.kick * 0.15), `rgba(160,120,255,${0.15 + b.kick * 0.25})`);
      ctx.globalCompositeOperation = "source-over";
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
    this.beat = new Beat();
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
    this.beat.update(now);
    SCENES[this.id].draw(this.ctx, w, h, (now - this._t0) / 1000, this.state, this.beat);
  }
}
