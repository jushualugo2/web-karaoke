// Built-in animated backgrounds ("scenes"): stage lights, silk, sky lanterns and more.
// They move slowly and stay dim on purpose, so they set the mood without pulling the singer's eyes from
// the lyrics. And they are light: at most 30 small pictures a second, made larger by the screen. Some are
// drawn on a canvas; those with a `shader` are calculated by the graphics chip, which leaves the browser
// free for the lyrics and the sound. None of them listens to the music: that cost too much on a slow TV.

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

/** A soft round light of the colour [hue, saturation, lightness]. Each colour is painted once and then only copied. */
const glows = new Map();
function glow(ctx, x, y, r, [hue, sat, light], alpha) {
  const key = `${Math.round(hue / 6) * 6},${sat}%,${light}%`;
  let pic = glows.get(key);
  if (!pic) {
    pic = document.createElement("canvas");
    pic.width = pic.height = 64;
    const c = pic.getContext("2d"), g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
    for (const [at, a] of [[0, 1], [0.25, 0.62], [0.5, 0.29], [0.75, 0.08], [1, 0]]) g.addColorStop(at, `hsla(${key},${a})`);
    c.fillStyle = g;
    c.fillRect(0, 0, 64, 64);
    if (glows.size > 90) glows.clear();
    glows.set(key, pic);
  }
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.drawImage(pic, x - r, y - r, r * 2, r * 2);
  ctx.globalAlpha = 1;
}

/** What doesn't move is painted once for a size, then copied. */
function still(s, w, h, paint) {
  if (s.still?.width !== w || s.still.height !== h) {
    s.still = document.createElement("canvas");
    s.still.width = w;
    s.still.height = h;
    paint(s.still.getContext("2d"));
  }
  return s.still;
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

const poly = (c, pts) => {
  c.beginPath();
  pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  c.closePath();
  c.fill();
};

// ---------------------------------------------------------------- for the graphics chip
// R: size of the picture, T: seconds. p: 0,0 in the middle, the height is 1. Each sets `c`.
const GLSL = `precision highp float;
uniform vec2 R; uniform float T;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p) { return noise(p) * .53 + noise(p * 2.03 + 7.1) * .27 + noise(p * 4.1 + 3.7) * .14 + noise(p * 8.2 + 1.3) * .06; }
float stars(vec2 p, float n) { vec2 i = floor(p * n), f = fract(p * n) - .5; float k = hash(i);
  return step(.93, k) * smoothstep(.32, .0, length(f - (vec2(hash(i + 3.), hash(i + 9.)) - .5) * .4)) * (.55 + .45 * sin(T * (.6 + k) + k * 90.)); }
void main() { vec2 uv = gl_FragCoord.xy / R, p = (gl_FragCoord.xy - .5 * R) / R.y; vec3 c = vec3(0);
`;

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
        beam(ctx, x * w, -h * 0.02, a, h * 1.15, 0.16, hsl(hue, 85, 60, "ALPHA"), 0.24);
      });
      glow(ctx, w * 0.5, h * 0.95, w * 0.5, [264, 100, 66], 0.22);
      ctx.globalCompositeOperation = "source-over";
      drawDust(ctx, w, h, t, s.dust, "#fff");
    },
  },

  silk: {
    name: "Silk",
    shader: `
      vec2 q = p * 1.15;
      for (float i = 1.; i < 5.; i++) {
        q.x += .62 / i * sin(i * 1.6 * q.y + T * .16 + i * 1.3);
        q.y += .5 / i * cos(i * 1.4 * q.x + T * .13 + i * 2.1);
      }
      float v = .5 + .5 * sin(q.x * 1.3 + q.y * 1.1), f = .5 + .5 * sin(q.x * 1.7 - q.y * 1.4 + 1.);
      c = mix(vec3(.05, .02, .15), vec3(.58, .07, .4), v * v);
      c = mix(c, vec3(.06, .32, .6), f * f * .6);
      c += vec3(.55, .35, .5) * pow(v, 14.) * .4 + vec3(.2, .4, .5) * pow(f, 18.) * .3;`,
  },

  galaxy: {
    name: "Galaxy",
    shader: `
      vec2 q = p * vec2(1., 1.5); float cs = cos(.35), sn = sin(.35); q = mat2(cs, -sn, sn, cs) * q;
      float r = length(q) + .001, a = atan(q.y, q.x) + T * .035;
      float arm = .5 + .5 * cos(2. * a + 5.5 * log(r) + 1.);
      float dust = fbm(vec2(cos(a), sin(a)) * r * 7. + 11.);
      float body = exp(-r * 3.1) * (.25 + 1.25 * pow(arm, 2.) * (.35 + dust));
      c = vec3(.016, .012, .05) + vec3(.05, .02, .1) * fbm(p * 2.5 + 4.);
      c += body * mix(vec3(1., .62, .75), vec3(.3, .42, 1.), smoothstep(.05, .55, r)) * .95;
      c += vec3(1., .85, .65) * exp(-r * 13.) * .75;
      c += vec3(.8, .88, 1.) * (stars(p, 26.) * .65 + stars(p + 5., 44.) * .45);`,
  },

  sunsetsky: {
    name: "Sunset clouds",
    shader: `
      float y = uv.y;
      c = mix(vec3(.95, .42, .2), vec3(.72, .16, .36), smoothstep(.0, .35, y));
      c = mix(c, vec3(.2, .1, .36), smoothstep(.25, .72, y)); c = mix(c, vec3(.04, .05, .18), smoothstep(.65, 1., y));
      vec2 sun = p - vec2(.28, -.3); c += vec3(1., .62, .25) * exp(-dot(sun, sun) * 14.) * .6;
      vec2 q = vec2(p.x * 1.5 / (.42 + y), 2.6 / (.42 + y)) + vec2(T * .022, T * .006);
      float n = fbm(q * 1.5 + fbm(q * 1.1 + T * .015) * .9), d = smoothstep(.45, .8, n);
      vec3 lit = mix(vec3(1., .55, .4), vec3(.4, .2, .5), smoothstep(.05, .8, y));
      c = mix(c, lit * (.55 + .6 * smoothstep(.8, .45, n)), d * .75); c *= .62;
      c += vec3(1.) * stars(p, 30.) * smoothstep(.72, 1., y) * (1. - d) * .5;`,
  },

  ocean: {
    name: "Under the sea",
    shader: `
      c = mix(vec3(.0, .035, .12), vec3(.0, .3, .44), pow(uv.y, 1.4));
      vec2 s = p - vec2(.15, .85); float a = atan(s.x, -s.y);
      float ray = noise(vec2(a * 9. + T * .1, T * .12)) * noise(vec2(a * 21. - T * .08, 3.));
      c += vec3(.35, .85, .9) * ray * 1.1 * smoothstep(1.7, .1, length(s));
      vec2 q = p * 3.4; float w = 0.;
      for (float i = 0.; i < 3.; i++) {
        q += vec2(sin(q.y * 1.3 + T * .32 + i * 2.), cos(q.x * 1.2 - T * .27 + i)) * .7;
        w += pow(1. - abs(sin(q.x + q.y * .6 + i)), 5.);
      }
      c += vec3(.25, .85, .85) * w * .13 * smoothstep(-.1, 1., uv.y);
      for (float i = 0.; i < 9.; i++) {
        float k = hash(vec2(i, 2.)), up = fract(k * 7. + T * (.018 + .02 * k)); vec2 b = p - vec2((hash(vec2(i, 5.)) - .5) * R.x / R.y + sin(T * .6 + i) * .02, up * 1.2 - .6);
        float z = .008 + .014 * k, l = length(b); c += vec3(.6, .95, 1.) * (smoothstep(z, z * .75, l) * .1 + smoothstep(z * .35, .0, abs(l - z)) * .3) * (1. - up);
      }`,
  },

  aurora: {
    name: "Aurora",
    shader: `
      c = mix(vec3(.015, .05, .1), vec3(.005, .012, .05), uv.y) + vec3(.9, .95, 1.) * (stars(p, 30.) * .55 + stars(p + 3., 52.) * .35);
      for (float k = 0.; k < 3.; k++) {
        float x = p.x * (1.1 + k * .25) + k * 3.1;
        float y = -.06 + k * .12 + (noise(vec2(x * 1.6 + T * .05, k * 9. + T * .04)) - .5) * .42;
        float up = p.y - y, fold = .45 + .55 * noise(vec2(x * 13. + noise(vec2(x * 3., T * .12)) * 5., T * .16 + k));
        float g = smoothstep(-.035, .03, up) * exp(-max(up, 0.) * (5.2 - k)) * fold;
        c += g * mix(vec3(.1, .95, .5), k > 1. ? vec3(.75, .2, .9) : vec3(.15, .55, .95), smoothstep(.0, .38, up)) * (.75 - k * .14);
      }
      float hill = -.36 + noise(vec2(p.x * 2.1 + 4., 1.)) * .15 + noise(vec2(p.x * 9., 7.)) * .025;
      c = mix(c, vec3(.004, .012, .02), smoothstep(.004, -.004, p.y - hill));`,
  },

  lava: {
    name: "Lava lamp",
    shader: `
      float f = 0.;
      for (float i = 0.; i < 8.; i++) {
        float k = hash(vec2(i, 1.7));
        vec2 b = vec2((hash(vec2(i, 4.1)) - .5) * 1.5 + sin(T * (.07 + .05 * k) + i * 2.) * .16, sin(T * (.09 + .07 * k) + i * 1.9) * .52);
        float z = .1 + .075 * k; f += z * z / (dot(p - b, p - b) + .002);
      }
      f += .012 / (pow(p.y + .56, 2.) + .012) * .9 + .012 / (pow(p.y - .56, 2.) + .012) * .7;
      float body = smoothstep(.93, 1.06, f);
      vec3 hot = mix(vec3(.98, .2, .32), vec3(1., .6, .15), smoothstep(-.5, .5, p.y + .12 * sin(p.x * 3. + T * .1)));
      c = mix(vec3(.13, .02, .2), vec3(.05, .02, .17), uv.y) + vec3(.55, .08, .3) * smoothstep(.2, 1., f) * .4;
      c = mix(c, hot * (.38 + .3 * smoothstep(1., 2.6, f)), body);`,
  },

  kaleido: {
    name: "Kaleidoscope",
    shader: `
      float r = length(p), a = atan(p.y, p.x) + T * .03; a = abs(mod(a, .7854) - .3927);
      vec2 q = r * vec2(cos(a), sin(a)) * 3.2 - vec2(T * .05, 0.);
      for (float i = 0.; i < 3.; i++) q += vec2(sin(q.y * 2.1 + T * .11 + i), cos(q.x * 1.9 - T * .09 + i * 2.)) * .38;
      float v = sin(q.x * 2.4) * cos(q.y * 2.7), e = pow(1. - abs(v), 10.);
      vec3 pal = .5 + .5 * cos(6.283 * (v * .3 + r * .35 + T * .012 + vec3(.0, .33, .62)));
      c = pal * (.12 + .34 * smoothstep(-.6, 1., v)) + e * vec3(1., .85, .95) * .16;
      c *= smoothstep(1.25, .15, r) * .85 + .1;`,
  },

  lanterns: {
    name: "Sky lanterns",
    init: () => ({ list: Array.from({ length: 30 }, () => ({ x: rand(-0.05, 1.05), y: rand(), z: Math.pow(rand(), 1.6), p: rand(0, TAU) })).sort((a, b) => a.z - b.z) }),
    draw(ctx, w, h, t, s) {
      ctx.drawImage(still(s, w, h, (c) => {
        sky(c, w, h, "#070b26", "#3a1c3f");
        c.fillStyle = "#fff";
        for (let i = 0; i < 90; i++) {
          c.globalAlpha = rand(0.1, 0.6);
          c.fillRect(rand(0, w), rand(0, h * 0.6), h * 0.003, h * 0.003);
        }
        glow(c, w * 0.5, h * 1.02, w * 0.6, [22, 90, 55], 0.4);
        for (const [y, k, color] of [[0.86, 1, "#1a1230"], [0.93, 2.3, "#0c081a"]]) {
          c.fillStyle = color;
          poly(c, [[0, h], ...Array.from({ length: 41 }, (_, i) => [(i / 40) * w, h * (y - 0.05 * Math.sin(i * 0.21 * k + k) - 0.025 * Math.sin(i * 0.53 * k))]), [w, h]]);
        }
      }), 0, 0);
      if (!s.pic) s.pic = (() => {
        const pic = document.createElement("canvas"), c = pic.getContext("2d");
        pic.width = 64;
        pic.height = 80;
        const g = c.createLinearGradient(0, 14, 0, 66);
        for (const [at, color] of [[0, "#b8431c"], [0.55, "#ff9a3d"], [1, "#ffe9a6"]]) g.addColorStop(at, color);
        c.fillStyle = g;
        c.beginPath();
        c.moveTo(20, 66);
        c.quadraticCurveTo(8, 22, 20, 16);
        c.quadraticCurveTo(32, 10, 44, 16);
        c.quadraticCurveTo(56, 22, 44, 66);
        c.closePath();
        c.fill();
        c.fillStyle = "rgba(255,250,220,.9)";
        c.fillRect(24, 63, 16, 3);
        return pic;
      })();
      for (const l of s.list) {
        const size = h * (0.03 + 0.1 * l.z), y = (((l.y - t * (0.006 + 0.014 * l.z)) % 1) + 1) % 1, x = l.x + Math.sin(t * 0.25 + l.p) * 0.012;
        const px = x * w, py = (y * 1.25 - 0.12) * h, a = 0.45 + 0.5 * l.z;
        glow(ctx, px, py, size * 1.5, [30, 100, 58], a * (0.34 + 0.05 * Math.sin(t * 3 + l.p * 5)));
        ctx.globalAlpha = a * 0.9;
        ctx.drawImage(s.pic, px - size * 0.4, py - size * 0.5, size * 0.8, size);
        ctx.globalAlpha = 1;
      }
    },
  },

  fireworks: {
    name: "Fireworks",
    init: () => ({ shots: [], next: 0 }),
    draw(ctx, w, h, t, s) {
      ctx.drawImage(still(s, w, h, (c) => {
        sky(c, w, h, "#04061a", "#1b1036");
        glow(c, w * 0.5, h, w * 0.55, [285, 80, 45], 0.35);
        c.fillStyle = "#05040d";
        for (let x = 0; x < w; ) {
          const bw = w * rand(0.025, 0.06), bh = h * rand(0.06, 0.2);
          c.fillRect(x, h - bh, bw + 1, bh);
          x += bw;
        }
        for (let i = 0; i < 90; i++) {
          c.fillStyle = `rgba(255,215,140,${rand(0.15, 0.55)})`;
          c.fillRect(rand(0, w), h - rand(0.005, 0.1) * h, h * 0.005, h * 0.006);
        }
      }), 0, 0);
      if (t > s.next || t < s.next - 9) { // also when the clock starts again
        s.next = t + rand(0.9, 1.9);
        s.shots = s.shots.filter((f) => t - f.at < 4.2 && t >= f.at).slice(-4);
        s.shots.push({ at: t, x: rand(0.12, 0.88), y: rand(0.14, 0.46), size: rand(0.2, 0.36), hue: rand(0, 360), ring: Math.random() < 0.3, rays: Array.from({ length: 44 }, (_, i) => [(i / 44) * TAU + rand(-0.06, 0.06), rand(0.35, 1)]) });
      }
      ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "round";
      for (const f of s.shots) {
        const age = t - f.at - 0.9, x = f.x * w, y = f.y * h; // it climbs first
        if (age < 0) {
          const k = 1 + age / 0.9, up = h - (h - y) * (1 - (1 - k) * (1 - k));
          glow(ctx, x, up, h * 0.022, [40, 100, 70], 0.7);
          continue;
        }
        const fade = Math.max(0, 1 - age / 3);
        glow(ctx, x, y, f.size * h * 1.5, [f.hue, 90, 60], 0.32 * fade * fade);
        const far = (a) => (1 - Math.exp(-2.4 * Math.max(0, a))) * f.size * h, drop = age * age * h * 0.02;
        const a = far(age), b = far(age - 0.16 - age * 0.12);
        ctx.strokeStyle = hsl(f.hue, 95, 68, 0.85 * fade * (age > 1.6 ? 0.7 + 0.3 * Math.sin(age * 40) : 1));
        ctx.lineWidth = Math.max(1, h * 0.0045 * (0.4 + fade));
        ctx.beginPath(); // all rays in one go
        for (const [dir, len] of f.rays) {
          const l = f.ring ? 1 : len, cx = Math.cos(dir) * l, cy = Math.sin(dir) * l;
          ctx.moveTo(x + cx * b, y + cy * b + drop * 0.8);
          ctx.lineTo(x + cx * a, y + cy * a + drop);
        }
        ctx.stroke();
      }
      ctx.globalCompositeOperation = "source-over";
    },
  },

  city: {
    name: "City night",
    init: () => ({ lamps: Array.from({ length: 34 }, () => ({ x: rand(), y: rand(), p: rand(0, TAU), v: rand(0.15, 0.5) })), cars: Array.from({ length: 12 }, (_, i) => ({ x: rand(), v: rand(0.02, 0.045) * (i % 2 ? 1 : -1) })) }),
    draw(ctx, w, h, t, s) {
      ctx.drawImage(still(s, w, h, (c) => {
        sky(c, w, h, "#060a22", "#4a1f55");
        glow(c, w * 0.78, h * 0.2, h * 0.3, [48, 80, 82], 0.28);
        c.fillStyle = "#f6edd0";
        c.beginPath();
        c.arc(w * 0.78, h * 0.2, h * 0.045, 0, TAU);
        c.fill();
        s.tops = [];
        for (const [low, high, color, lit] of [[0.3, 0.52, "#1d1540", 0.1], [0.2, 0.42, "#120d2b", 0.26], [0.1, 0.27, "#090717", 0.4]]) {
          for (let x = -w * 0.01; x < w; ) {
            const bw = w * rand(0.035, 0.08), bh = h * rand(low, high) + h * 0.06, y = h - bh;
            c.fillStyle = color;
            c.fillRect(x, y, bw - 1, bh);
            if (Math.random() < 0.25) c.fillRect(x + bw * 0.48, y - h * 0.05, Math.max(1, w * 0.002), h * 0.05);
            const step = h * 0.021;
            for (let wy = y + step; wy < h * 0.93; wy += step) for (let wx = x + step * 0.7; wx < x + bw - step; wx += step) {
              if (Math.random() > lit) continue;
              c.fillStyle = Math.random() < 0.8 ? `rgba(255,214,140,${rand(0.2, 0.7)})` : `rgba(130,200,255,${rand(0.2, 0.6)})`;
              c.fillRect(wx, wy, step * 0.45, step * 0.55);
            }
            x += bw;
          }
        }
        c.fillStyle = "#05040c";
        c.fillRect(0, h * 0.94, w, h * 0.06);
        glow(c, w * 0.22, h * 0.72, h * 0.22, [325, 100, 60], 0.3); // neon signs
        glow(c, w * 0.63, h * 0.78, h * 0.2, [190, 100, 55], 0.28);
      }), 0, 0);
      const d = h * 0.0095;
      ctx.fillStyle = "#ffdf9a";
      for (const l of s.lamps) { // some windows go on and off
        ctx.globalAlpha = Math.max(0, Math.sin(t * l.v + l.p)) * 0.6;
        ctx.fillRect(l.x * w, h * (0.7 + l.y * 0.22), d, d * 1.2);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "lighter";
      for (const c of s.cars) {
        const x = (((c.x + t * c.v) % 1.1) + 1.1) % 1.1 - 0.05, right = c.v > 0;
        glow(ctx, x * w, h * (right ? 0.975 : 0.955), h * 0.028, right ? [48, 100, 75] : [2, 100, 55], 0.8);
      }
      glow(ctx, w * 0.22, h * 0.72, h * 0.2, [325, 100, 60], 0.1 + 0.1 * Math.sin(t * 0.9));
      ctx.globalCompositeOperation = "source-over";
    },
  },

  beach: {
    name: "Sunset beach",
    init: () => ({ glints: Array.from({ length: 70 }, () => ({ x: rand(-1, 1), y: Math.pow(rand(), 1.4), p: rand(0, TAU), v: rand(0.5, 1.4) })) }),
    draw(ctx, w, h, t, s) {
      const sea = h * 0.6;
      ctx.drawImage(still(s, w, h, (c) => {
        const g = c.createLinearGradient(0, 0, 0, sea);
        for (const [at, color] of [[0, "#1a1140"], [0.45, "#6b2458"], [0.8, "#c2503f"], [1, "#e8934a"]]) g.addColorStop(at, color);
        c.fillStyle = g;
        c.fillRect(0, 0, w, sea);
        glow(c, w / 2, sea, h * 0.55, [30, 100, 62], 0.55);
        c.fillStyle = "#ffd98a";
        c.beginPath();
        c.arc(w / 2, sea, h * 0.095, Math.PI, TAU);
        c.fill();
        const water = c.createLinearGradient(0, sea, 0, h);
        for (const [at, color] of [[0, "#a14a4c"], [0.25, "#4d2450"], [1, "#0d0a24"]]) water.addColorStop(at, color);
        c.fillStyle = water;
        c.fillRect(0, sea, w, h - sea);
        // palm trees
        c.fillStyle = c.strokeStyle = "#0a0614";
        c.lineCap = "round";
        for (const [x, foot, top, lean, size] of [[0.06, 1.02, 0.3, 0.05, 0.25], [0.15, 1.04, 0.46, -0.035, 0.18], [0.95, 1.02, 0.26, -0.06, 0.26]]) {
          const tx = (x + lean) * w, ty = top * h;
          c.lineWidth = h * 0.017;
          c.beginPath();
          c.moveTo(x * w, foot * h);
          c.quadraticCurveTo((x - lean * 0.3) * w, h * (top + foot) * 0.5, tx, ty);
          c.stroke();
          for (let i = 0; i < 9; i++) {
            const a = -Math.PI * 1.08 + (i / 8) * Math.PI * 1.16, len = size * h, ex = tx + Math.cos(a) * len, ey = ty + Math.sin(a) * len * 0.45 + len * 0.42;
            c.beginPath(); // a leaf: out and up, then hanging down
            c.moveTo(tx, ty);
            c.quadraticCurveTo(tx + Math.cos(a) * len * 0.62, ty + Math.sin(a) * len * 0.75 - len * 0.1, ex, ey);
            c.quadraticCurveTo(tx + Math.cos(a) * len * 0.45, ty + Math.sin(a) * len * 0.5 + len * 0.1, tx, ty);
            c.fill();
          }
        }
        c.beginPath();
        c.ellipse(w * 0.1, h * 1.03, w * 0.24, h * 0.09, 0, 0, TAU);
        c.ellipse(w * 0.96, h * 1.04, w * 0.2, h * 0.09, 0, 0, TAU);
        c.fill();
      }), 0, 0);
      ctx.fillStyle = "#ffcf8c";
      for (const g of s.glints) { // the sun on the water
        const y = sea + g.y * h * 0.36, wide = 0.05 + g.y * 0.16;
        ctx.globalAlpha = Math.max(0, Math.sin(t * g.v + g.p)) * (0.6 - g.y * 0.35);
        ctx.fillRect(w / 2 + (g.x * wide + Math.sin(t * 0.3 + g.p) * 0.01) * w - w * 0.02, y, w * (0.02 + g.y * 0.03), Math.max(1, h * 0.003 * (1 + g.y)));
      }
      ctx.globalAlpha = 1;
    },
  },

  snow: {
    name: "Snowfall",
    init: () => ({ layers: [[70, 0.0022, 0.03], [45, 0.0036, 0.05], [22, 0.006, 0.08]].map(([n, r, v]) => ({ r, v, list: Array.from({ length: n }, () => ({ x: rand(), y: rand(), p: rand(0, TAU) })) })) }),
    draw(ctx, w, h, t, s) {
      ctx.drawImage(still(s, w, h, (c) => {
        sky(c, w, h, "#07112b", "#27406b");
        glow(c, w * 0.2, h * 0.2, h * 0.35, [210, 60, 85], 0.22);
        for (const [y, n, size, color] of [[0.84, 26, 0.16, "#16284a"], [0.92, 17, 0.25, "#0b1730"]]) {
          c.fillStyle = color;
          for (let i = 0; i < n; i++) { // fir trees
            const x = ((i + rand(0.1, 0.9)) / n) * w, tall = h * size * rand(0.7, 1.15), foot = h * (y + 0.02);
            for (let k = 0; k < 4; k++) poly(c, [[x, foot - tall * (0.55 + k * 0.15)], [x - tall * (0.24 - k * 0.045), foot - tall * k * 0.22], [x + tall * (0.24 - k * 0.045), foot - tall * k * 0.22]]);
          }
          c.fillStyle = y > 0.9 ? "#5b7198" : "#33496f";
          poly(c, [[0, h], ...Array.from({ length: 31 }, (_, i) => [(i / 30) * w, h * (y + 0.018 * Math.sin(i * 0.4 + y * 9))]), [w, h]]);
        }
        const hx = w * 0.74, hy = h * 0.93, b = h * 0.07; // a small house with its light on
        glow(c, hx, hy - b * 0.4, b * 3, [38, 100, 60], 0.5);
        c.fillStyle = "#1a1220";
        c.fillRect(hx - b, hy - b, b * 2, b * 1.1);
        c.fillStyle = "#ffcf6b";
        c.fillRect(hx - b * 0.65, hy - b * 0.72, b * 0.45, b * 0.45);
        c.fillRect(hx + b * 0.2, hy - b * 0.72, b * 0.45, b * 0.45);
        c.fillStyle = "#c9d6ee";
        poly(c, [[hx - b * 1.25, hy - b * 0.95], [hx, hy - b * 1.85], [hx + b * 1.25, hy - b * 0.95]]);
      }), 0, 0);
      ctx.fillStyle = "#eef4ff";
      s.layers.forEach((l, i) => {
        ctx.globalAlpha = 0.4 + i * 0.14;
        ctx.beginPath(); // a whole layer in one go
        for (const f of l.list) {
          const x = (((f.x + Math.sin(t * 0.35 + f.p) * 0.02 + t * 0.004 * (i + 1)) % 1) + 1) % 1 * w, y = ((f.y + t * l.v) % 1.04) * h - h * 0.02, r = l.r * h;
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
        ctx.fill();
      });
      ctx.globalAlpha = 1;
    },
  },

  spotlight: {
    name: "Spotlight",
    init: () => ({ dust: dust(60) }),
    draw(ctx, w, h, t, s) {
      sky(ctx, w, h, "#120c08", "#050302");
      const x = w * (0.5 + 0.12 * Math.sin(t * 0.12));
      ctx.globalCompositeOperation = "lighter";
      beam(ctx, x, -h * 0.05, Math.sin(t * 0.12) * -0.08, h * 1.1, 0.23, "rgba(255,220,160,ALPHA)", 0.22);
      ctx.save();
      ctx.scale(1, 0.25);
      glow(ctx, x, h * 0.95 * 4, w * 0.25, [34, 100, 79], 0.25);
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
        const lon = p.lon + t * 0.14;
        const depth = Math.cos(lon);
        if (depth < 0) continue;
        const x = w / 2 + Math.sin(lon) * w * 0.62;
        const y = h * 0.5 + p.lat * h * 0.55;
        glow(ctx, x, y, h * 0.04 * (0.6 + depth), [p.hue, 90, 70], 0.55 * depth);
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
      glow(ctx, bx + Math.sin(t) * r * 0.4, by - r * 0.2, r * 0.5, [0, 0, 100], 0.35);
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
        beam(ctx, w * (0.1 + i * 0.16), h * 0.8, a, h * 1.0, 0.07, hsl(hue, 90, 60, "ALPHA"), 0.2);
      }
      glow(ctx, w * 0.5, h * 0.82, w * 0.5, [320, 100, 68], 0.16);
      ctx.globalCompositeOperation = "source-over";
      for (const row of [0, 1]) {
        ctx.fillStyle = row ? "#020103" : "#07040c";
        const base = h * (row ? 1.0 : 0.94);
        for (const p of s.heads) {
          if (p.row !== row) continue;
          const bob = Math.sin(t * 1.6 + p.p) * h * 0.008;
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
    draw(ctx, w, h, t, s) {
      const hz = h * 0.56;
      sky(ctx, w, hz, "#0b0420", "#3a0f45");
      // sun
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, w, hz);
      ctx.clip();
      const sr = h * 0.21;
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
      const off = (t * 0.35) % 1;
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
      glow(ctx, w / 2, hz, w * 0.5, [326, 100, 66], 0.18);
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
        glow(ctx, x * w, y * h * 1.2 - h * 0.1, d.r * h * 1.1, [d.hue, 80, 65], a);
      }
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
      const step = Math.floor(t / 1.6);
      const xAt = (c, z) => w / 2 + (c / cols - 0.5) * w * (0.7 + z * 1.6);
      for (let r = 0; r < rows; r++) {
        const z0 = r / rows, z1 = (r + 1) / rows;
        const y0 = hz + (h - hz) * z0 * z0, y1 = hz + (h - hz) * z1 * z1;
        for (let c = 0; c < cols; c++) {
          const hue = s.seed[(r * cols + c + step * 7) % s.seed.length];
          ctx.fillStyle = hsl(hue, 70, 48, 0.07 + 0.18 * z1);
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
      glow(ctx, w * 0.2, h * 0.2, w * 0.4, [333, 100, 66], 0.14);
      glow(ctx, w * 0.85, h * 0.7, w * 0.4, [203, 100, 62], 0.12);
      for (const c of s.bits) {
        const y = ((c.y + t * 1.4 * c.v) % 1.1) - 0.05;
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

  warp: {
    name: "Warp tunnel",
    init: () => ({ stars: Array.from({ length: 160 }, () => ({ a: rand(0, TAU), z: rand(0.05, 1), hue: rand(180, 320) })) }),
    draw(ctx, w, h, t, s) {
      ctx.fillStyle = "rgba(3,2,12,.45)"; // leaves short trails
      ctx.fillRect(0, 0, w, h);
      const cx = w / 2, cy = h / 2, speed = 0.01;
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
      glow(ctx, cx, cy, h * 0.2, [258, 100, 74], 0.18);
      ctx.globalCompositeOperation = "source-over";
    },
  },
};

export const SCENE_IDS = Object.keys(SCENES);

/** Lets the graphics chip draw the scenes with a `shader` on a canvas of its own. */
class Chip {
  /** real: only with a real graphics chip, not one that the browser imitates (far too slow for moving pictures) */
  constructor(canvas, real) {
    this.canvas = canvas;
    const gl = (this.gl = canvas.getContext("webgl", { alpha: false, antialias: false, depth: false, stencil: false, failIfMajorPerformanceCaveat: real }));
    if (!gl || !gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)?.precision) throw new Error("no WebGL");
    this.programs = new Map();
    this.asks = gl.getExtension("KHR_parallel_shader_compile"); // tells whether a program is ready
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); // one triangle over everything
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }

  /**
   * Whether the scene can be drawn yet. The graphics chip translates its program first, which takes a TV up to
   * a second. Asking for the result too early would hold up the whole page until then.
   */
  ready(id) {
    const gl = this.gl, p = this.programs.get(id) || this._translate(id);
    if (p.R) return true;
    if (this.asks ? !gl.getProgramParameter(p.prog, this.asks.COMPLETION_STATUS_KHR) : performance.now() - p.since < 400) return false;
    if (!gl.getProgramParameter(p.prog, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`${id}: ${gl.getAttachedShaders(p.prog).map((x) => gl.getShaderInfoLog(x)).join(" ")}`);
    p.R = gl.getUniformLocation(p.prog, "R") || true;
    p.T = gl.getUniformLocation(p.prog, "T");
    return true;
  }

  _translate(id) {
    const gl = this.gl, prog = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, "attribute vec2 a; void main() { gl_Position = vec4(a, 0, 1); }"], [gl.FRAGMENT_SHADER, `${GLSL}${SCENES[id].shader}\n  gl_FragColor = vec4(c + (hash(gl_FragCoord.xy) - .5) / 170., 1); }`]]) { // a little grain: no stripes in dark colours
      const sh = gl.createShader(type);
      gl.shaderSource(sh, code);
      gl.compileShader(sh);
      gl.attachShader(prog, sh);
    }
    gl.bindAttribLocation(prog, 0, "a");
    gl.linkProgram(prog);
    const p = { prog, since: performance.now(), R: null, T: null };
    this.programs.set(id, p);
    return p;
  }

  /** Only once ready(id) is true. */
  draw(id, w, h, t) {
    const gl = this.gl, p = this.programs.get(id);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    gl.viewport(0, 0, w, h);
    gl.useProgram(p.prog);
    if (p.R !== true) gl.uniform2f(p.R, w, h);
    gl.uniform1f(p.T, t);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

/** Small pictures to pick from: paints each scene on the canvas that find(id) gives, one after the other. */
export async function pictures(find) {
  let chip = null;
  try {
    chip = new Chip(document.createElement("canvas"), false);
  } catch { /* those stay dark */ }
  for (const id of SCENE_IDS) {
    await new Promise((r) => setTimeout(r, 0)); // the page stays usable meanwhile
    const c = find(id), ctx = c.getContext("2d"), s = SCENES[id], w = c.width, h = c.height;
    try {
      if (s.shader) {
        while (!chip.ready(id)) await new Promise((r) => setTimeout(r, 50));
        chip.draw(id, w * 2, h * 2, 12);
        ctx.drawImage(chip.canvas, 0, 0, w, h);
      } else {
        const st = s.init();
        for (let t = 8; t < 11; t += 0.3) { ctx.save(); s.draw(ctx, w, h, t, st); ctx.restore(); }
      }
    } catch { /* just no picture */ }
  }
  chip?.gl.getExtension("WEBGL_lose_context")?.loseContext(); // a phone has only a few of them
}

// When the browser can't keep up, the background gives way step by step: [size, pictures per second].
const EASIER = [[1, 30], [0.7, 30], [0.6, 20], [0.5, 12], [0.5, 0]];
const LATE_MS = 45; // the screen shows fewer than 22 pictures a second

export class SceneRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.id = null; // the scene in the picture
    this.next = null; // the one that is getting ready
    this.state = null;
    this.light = false; // a slow device: smaller, and half as many pictures
    this.still = false;
    this.easier = 0; // how far it gave way
    this.least = 0; // a slow screen starts here
    this.onEasier = null;
    this._raf = 0;
    this._last = 0;
    this._t0 = performance.now() - 8000; // starts where there is something to see
    this._loop = this._loop.bind(this);
  }

  /** False for a scene that this device can't show (an old TV without a graphics chip for it). */
  can(id) {
    return !!SCENES[id] && (!SCENES[id].shader || !!this._chip());
  }

  /** Shows a scene as soon as it is ready. Until then the one before goes on. */
  start(id) {
    this.next = this.can(id) ? id : "stage";
    if (!this._raf) this._raf = requestAnimationFrame(this._loop);
    this._change();
  }

  _change() {
    const id = this.next, chip = !!SCENES[id].shader;
    try {
      if (chip && !this.chip.ready(id)) return;
    } catch (e) {
      console.warn("Background", e);
      return this._giveUp();
    }
    this.next = null;
    if (id !== this.id) {
      this.id = id;
      this.state = SCENES[id].init?.();
    }
    this.canvas.classList.toggle("on", !chip);
    this.chip?.canvas.classList.toggle("on", chip);
    this._last = 0;
    this._slow = this._seen = 0;
  }

  /** A slow screen: 1 for a smaller picture from the start. */
  startAt(least) {
    this.least = least;
    this.easier = Math.max(this.easier, least);
  }

  /** For the next song: maybe the browser was only busy for a while. */
  tryMore() {
    if (this.easier > this.least) this.easier--;
  }

  stop() {
    this.next = null;
    this.canvas.classList.remove("on");
    this.chip?.canvas.classList.remove("on");
    cancelAnimationFrame(this._raf);
    this._raf = 0;
  }

  get running() {
    return !!this._raf;
  }

  _chip() {
    if (this.chip || this.noChip) return this.chip;
    const canvas = document.createElement("canvas");
    canvas.className = "scene-chip";
    try {
      this.chip = new Chip(canvas, true);
    } catch {
      this.noChip = true;
      return null;
    }
    this.canvas.after(canvas);
    canvas.addEventListener("webglcontextlost", () => this._giveUp()); // the graphics chip was needed elsewhere
    return this.chip;
  }

  _giveUp() {
    this.chip?.canvas.remove();
    this.chip = null;
    this.noChip = true;
    if (this.running) this.start(this.next || this.id);
  }

  /** Counts pictures that came late, whatever the reason, and does less if there are too many. */
  _watch(now) {
    const gap = now - this._frame;
    this._frame = now;
    if (!(gap < 1000)) return; // the page was hidden
    this._seen++;
    if (gap > LATE_MS) this._slow++;
    if (this._seen < 90) return;
    if (this._slow > 45 && this.easier < EASIER.length - 1) {
      this.easier++;
      this._last = 0;
      console.info(`[background] the browser is busy, so it does less (${this.easier})`);
      this.onEasier?.();
    }
    this._slow = this._seen = 0;
  }

  _loop(now) {
    this._raf = requestAnimationFrame(this._loop);
    this._watch(now);
    if (this.next) this._change();
    if (this.still || !this.id) return; // the score card covers it
    const [much, fps] = EASIER[this.easier];
    if (this._last && (!fps || now - this._last < 1000 / (this.light ? Math.min(fps, 15) : fps) - 4)) return;
    this._last = now;
    const chip = SCENES[this.id].shader && this.chip, box = chip ? chip.canvas : this.canvas;
    const size = chip && this.easier === this.least ? 1 : much; // the graphics chip does that size easily
    // Small pictures: soft lights don't need more, and TVs stay cool.
    const wide = (chip ? (this.light ? 320 : 512) : this.light ? 640 : 960) * size;
    const scale = Math.min((this.light ? 0.3 : 0.5) * size, wide / Math.max(1, box.clientWidth, box.clientHeight));
    const w = Math.max(1, Math.round(box.clientWidth * scale)), h = Math.max(1, Math.round(box.clientHeight * scale)), t = (now - this._t0) / 1000;
    if (chip) {
      try {
        return chip.draw(this.id, w, h, t);
      } catch (e) {
        console.warn("Background", e);
        return this._giveUp();
      }
    }
    const c = this.canvas;
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    this.ctx.globalCompositeOperation = "source-over";
    this.ctx.globalAlpha = 1;
    SCENES[this.id].draw(this.ctx, w, h, t, this.state);
  }
}
