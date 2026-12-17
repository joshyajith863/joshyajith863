// Draws every profile card as an animated SVG (light and dark) into
// profile/cards/, then writes README.md. Uses profile/data/github.json when it
// exists; otherwise falls back to clearly labelled sample data.
import { readFile, writeFile, mkdir, rm, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';
import subsetFont from 'subset-font';
import * as icons from 'simple-icons';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const cardsDir = path.join(here, 'cards');
const config = JSON.parse(await readFile(path.join(here, 'config.json'), 'utf8'));

const exists = (p) => access(p).then(() => true, () => false);

// ---------------------------------------------------------------- data

let data = null;
const dataPath = path.join(here, 'data', 'github.json');
if (await exists(dataPath)) data = JSON.parse(await readFile(dataPath, 'utf8'));
const SAMPLE = !data;

function rng(seedText) {
  let a = 0;
  for (const ch of seedText) a = (Math.imul(a ^ ch.charCodeAt(0), 2654435761) + 7) | 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isoDay(d) {
  return d.toISOString().slice(0, 10);
}

function sampleData() {
  const rand = rng(config.username + ':sample');
  const days = [];
  const end = new Date();
  end.setUTCHours(0, 0, 0, 0);
  for (let i = 370; i >= 0; i--) {
    const d = new Date(end);
    d.setUTCDate(end.getUTCDate() - i);
    const weekday = d.getUTCDay();
    const busy = weekday > 0 && weekday < 6 ? 0.72 : 0.35;
    const count = rand() < busy ? 1 + Math.floor(rand() ** 2 * 12) : 0;
    days.push({ date: isoDay(d), count });
  }
  // A visible streak so the streak card has something to show.
  for (let i = 120; i < 141; i++) if (!days[i].count) days[i].count = 2;
  return {
    stats: { commits: 418, prs: 23, issues: 9, stars: 31, repos: 14, followers: 12 },
    languages: {
      Python: 4600,
      'Jupyter Notebook': 2200,
      JavaScript: 1400,
      C: 900,
      Java: 600,
      HTML: 300,
    },
    calendar: { total: days.reduce((s, d) => s + d.count, 0), days },
    repos: [],
  };
}

const D = data ?? sampleData();

function languagePercents(langs) {
  const entries = Object.entries(langs).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((s, [, v]) => s + v, 0) || 1;
  let top = entries.slice(0, 5);
  const rest = entries.slice(5).reduce((s, [, v]) => s + v, 0);
  if (rest > 0) top.push(['Other', rest]);
  // Largest remainder, so the squares add up to exactly 100.
  const raw = top.map(([name, v]) => ({ name, exact: (v / total) * 100 }));
  raw.forEach((r) => (r.pct = Math.floor(r.exact)));
  let left = 100 - raw.reduce((s, r) => s + r.pct, 0);
  [...raw]
    .sort((a, b) => b.exact - b.pct - (a.exact - a.pct))
    .forEach((r) => {
      if (left > 0) {
        r.pct++;
        left--;
      }
    });
  return raw.filter((r) => r.pct > 0);
}

function streaks(days) {
  let longest = { len: 0, start: null, end: null };
  let run = 0;
  let runStart = null;
  days.forEach((d, i) => {
    if (d.count > 0) {
      if (run === 0) runStart = i;
      run++;
      if (run > longest.len) longest = { len: run, start: runStart, end: i };
    } else run = 0;
  });
  let i = days.length - 1;
  if (i >= 0 && days[i].count === 0) i--; // today may simply not have started yet
  let current = { len: 0, start: null, end: null };
  if (i >= 0 && days[i].count > 0) {
    const end = i;
    while (i >= 0 && days[i].count > 0) i--;
    current = { len: end - i, start: i + 1, end };
  }
  return { longest, current };
}

// ---------------------------------------------------------------- theme

const THEMES = {
  light: {
    bg: '#FBF3EC',
    border: '#EAD3CC',
    text: '#1E0B0C',
    muted: '#7A5E5A',
    squares: ['#F1E2DD', '#F7C6BF', '#F08A80', '#E1141A', '#9A0B10'],
    accent: '#E1141A',
    strong: '#9A0B10',
    langs: ['#9A0B10', '#E1141A', '#F08A80', '#F7C6BF', '#5E0609', '#CDB3AD'],
    sweep: '#FFFFFF',
  },
  dark: {
    bg: '#140A0B',
    border: '#2E1A1C',
    text: '#FBF3EC',
    muted: '#A98F8B',
    squares: ['#24100F', '#5A0D12', '#9A1218', '#E1141A', '#FF5A5E'],
    accent: '#FF5A5E',
    strong: '#FF5A5E',
    langs: ['#FF5A5E', '#E1141A', '#9A1218', '#5A0D12', '#FFA3A5', '#4A3533'],
    sweep: '#FFFFFF',
  },
};

function hexToRgb(h) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHex(c) {
  return '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
}
// n evenly spaced shades along the 5-step square ramp.
function ramp(stops, n) {
  const rgb = stops.map(hexToRgb);
  return Array.from({ length: n }, (_, k) => {
    const t = (k / (n - 1)) * (rgb.length - 1);
    const i = Math.min(Math.floor(t), rgb.length - 2);
    const f = t - i;
    return rgbToHex(rgb[i].map((v, j) => v + (rgb[i + 1][j] - v) * f));
  });
}

// ---------------------------------------------------------------- fonts

const fontDir = path.join(path.dirname(require.resolve('@fontsource/jetbrains-mono/package.json')), 'files');
const FONT_400 = await readFile(path.join(fontDir, 'jetbrains-mono-latin-400-normal.woff2'));
const FONT_700 = await readFile(path.join(fontDir, 'jetbrains-mono-latin-700-normal.woff2'));
const CHAR_W = 0.6; // JetBrains Mono advance width, in em

async function fontFaces(chars) {
  const text = [...chars].join('') || ' ';
  const out = [];
  for (const [weight, buf] of [
    [400, FONT_400],
    [700, FONT_700],
  ]) {
    const sub = await subsetFont(buf, text, { targetFormat: 'woff2' });
    out.push(
      `@font-face{font-family:'JBM';font-weight:${weight};src:url(data:font/woff2;base64,${sub.toString('base64')}) format('woff2')}`,
    );
  }
  return out.join('');
}

// ---------------------------------------------------------------- svg helpers

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r1 = (n) => Math.round(n * 100) / 100;

function fit(s, size, maxWidth) {
  const max = Math.floor(maxWidth / (size * CHAR_W));
  return s.length > max ? s.slice(0, Math.max(1, max - 1)) + '…' : s;
}

function wrap(s, size, maxWidth, maxLines) {
  const max = Math.floor(maxWidth / (size * CHAR_W));
  const words = s.split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length <= max) line = (line + ' ' + w).trim();
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = fit(kept[maxLines - 1] + ' ' + lines[maxLines], size, maxWidth);
    if (!kept[maxLines - 1].endsWith('…')) kept[maxLines - 1] = fit(kept[maxLines - 1] + '…', size, maxWidth);
    return kept;
  }
  return lines;
}

class Card {
  constructor(theme, { w, h, title, T = 12 }) {
    Object.assign(this, { theme, w, h, title, T });
    this.chars = new Set();
    this.parts = [];
    this.sample = false;
  }
  add(s) {
    this.parts.push(s);
    return this;
  }
  anim(name, delay = 0) {
    return ` class="${name}" style="animation-delay:${r1(delay)}s"`;
  }
  text(x, y, s, { size = 20, weight = 400, fill = this.theme.text, anchor = 'start', anim = null, delay = 0 } = {}) {
    for (const ch of String(s)) this.chars.add(ch);
    const a = anim ? this.anim(anim, delay) : '';
    return this.add(
      `<text x="${r1(x)}" y="${r1(y)}" font-size="${size}" font-weight="${weight}" fill="${fill}"${anchor !== 'start' ? ` text-anchor="${anchor}"` : ''}${a}>${esc(s)}</text>`,
    );
  }
  rect(x, y, w, h, fill, { rx = 2, anim = null, delay = 0, extra = '' } = {}) {
    const a = anim ? this.anim(anim, delay) : '';
    return this.add(
      `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}" rx="${rx}" fill="${fill}"${extra}${a}/>`,
    );
  }
  // A small "Sample data" badge, shown only while there is no fetched data.
  sampleBadge(xRight, y) {
    if (!SAMPLE) return;
    this.sample = true;
    const label = 'Sample data';
    const w = label.length * 13 * CHAR_W + 20;
    this.add(
      `<rect x="${r1(xRight - w)}" y="${y - 17}" width="${r1(w)}" height="24" rx="12" fill="none" stroke="${this.theme.muted}" stroke-dasharray="3 3"/>`,
    );
    this.text(xRight - w / 2, y, label, { size: 13, fill: this.theme.muted, anchor: 'middle' });
  }
  keyframes() {
    const T = this.T;
    const p = (s) => `${r1((s / T) * 100)}%`;
    const H = 0.88 * T; // everything stays built until 88% of the loop
    const hold = p(H);
    const gone = p(H + 0.45);
    const k = (name, from, to, inDur = 0.5) =>
      `@keyframes ${name}{0%{${from}}${p(inDur)}{${to}}${hold}{${to}}${gone}{${from}}100%{${from}}}`;
    return [
      k('pop', 'opacity:0;transform:scale(.25)', 'opacity:1;transform:scale(1)', 0.45),
      k('fade', 'opacity:0', 'opacity:1', 0.6),
      k('drop', 'opacity:0;transform:translateY(-36px)', 'opacity:1;transform:translateY(0)', 0.45),
      k('flip', 'opacity:0;transform:scaleX(0)', 'opacity:1;transform:scaleX(1)', 0.5),
      k('draw', 'stroke-dashoffset:1', 'stroke-dashoffset:0', 2.2),
      `@keyframes sweep{0%{transform:translateX(0)}${p(2.6)}{transform:translateX(0)}${p(4.4)}{transform:translateX(${this.sweepDistance ?? 0}px)}100%{transform:translateX(${this.sweepDistance ?? 0}px)}}`,
    ].join('');
  }
  async svg() {
    const T = this.T;
    const css = [
      await fontFaces(this.chars),
      `text{font-family:'JBM',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre}`,
      `.pop,.fade,.drop,.flip,.draw,.sweep{animation-duration:${T}s;animation-iteration-count:infinite;animation-fill-mode:both;animation-timing-function:cubic-bezier(.2,.8,.2,1);transform-box:fill-box;transform-origin:center}`,
      `.pop{animation-name:pop}.fade{animation-name:fade}.drop{animation-name:drop}.flip{animation-name:flip}`,
      `.draw{animation-name:draw;stroke-dasharray:1;stroke-dashoffset:0}.sweep{animation-name:sweep;animation-timing-function:ease-in-out}`,
      this.keyframes(),
      `@media (prefers-reduced-motion:reduce){*{animation:none!important}}`,
    ].join('');
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${this.w}" height="${this.h}" viewBox="0 0 ${this.w} ${this.h}" role="img" aria-labelledby="title">` +
      `<title id="title">${esc(this.title)}</title><style>${css}</style>` +
      `<rect x="1" y="1" width="${this.w - 2}" height="${this.h - 2}" rx="14" fill="${this.theme.bg}" stroke="${this.theme.border}" stroke-width="2"/>` +
      this.parts.join('') +
      `</svg>`
    );
  }
}

// Logos: simple-icons where it has one, a simple line icon where it does not.
function iconMarkup(slug, x, y, size, color) {
  const key = 'si' + slug.charAt(0).toUpperCase() + slug.slice(1);
  const icon = icons[key];
  const s = size / 24;
  if (icon) {
    return `<g transform="translate(${r1(x)} ${r1(y)}) scale(${r1(s)})"><path d="${icon.path}" fill="${color}"/></g>`;
  }
  const stroke = `fill="none" stroke="${color}" stroke-width="${r1(2 / s)}" stroke-linecap="round" stroke-linejoin="round"`;
  const g = (inner) => `<g transform="translate(${r1(x)} ${r1(y)}) scale(${r1(s)})">${inner}</g>`;
  if (slug === 'linkedin') {
    return g(
      `<rect x="2" y="2" width="20" height="20" rx="4" ${stroke}/><path d="M7.5 10.5v6M7.5 7.3v.2M11.5 16.5v-6M11.5 13c0-1.6 1-2.6 2.5-2.6s2.5 1 2.5 2.6v3.5" ${stroke}/>`,
    );
  }
  if (slug === 'email' || slug === 'mail') {
    return g(`<rect x="2" y="5" width="20" height="14" rx="2" ${stroke}/><path d="M3 6.5l9 6.5 9-6.5" ${stroke}/>`);
  }
  if (slug === 'web' || slug === 'website') {
    return g(
      `<circle cx="12" cy="12" r="10" ${stroke}/><path d="M2 12h20M12 2c3 3 3 17 0 20M12 2c-3 3-3 17 0 20" ${stroke}/>`,
    );
  }
  return g(`<rect x="2" y="2" width="20" height="20" rx="4" ${stroke}/><path d="M9 8l-4 4 4 4M15 8l4 4-4 4" ${stroke}/>`);
}

// ---------------------------------------------------------------- 5x7 pixel font

const GLYPHS = {
  A: '.###./#...#/#...#/#####/#...#/#...#/#...#',
  B: '####./#...#/#...#/####./#...#/#...#/####.',
  C: '.###./#...#/#..../#..../#..../#...#/.###.',
  D: '####./#...#/#...#/#...#/#...#/#...#/####.',
  E: '#####/#..../#..../####./#..../#..../#####',
  F: '#####/#..../#..../####./#..../#..../#....',
  G: '.###./#...#/#..../#.###/#...#/#...#/.####',
  H: '#...#/#...#/#...#/#####/#...#/#...#/#...#',
  I: '.###./..#../..#../..#../..#../..#../.###.',
  J: '..###/...#./...#./...#./...#./#..#./.##..',
  K: '#...#/#..#./#.#../##.../#.#../#..#./#...#',
  L: '#..../#..../#..../#..../#..../#..../#####',
  M: '#...#/##.##/#.#.#/#.#.#/#...#/#...#/#...#',
  N: '#...#/#...#/##..#/#.#.#/#..##/#...#/#...#',
  O: '.###./#...#/#...#/#...#/#...#/#...#/.###.',
  P: '####./#...#/#...#/####./#..../#..../#....',
  Q: '.###./#...#/#...#/#...#/#.#.#/#..#./.##.#',
  R: '####./#...#/#...#/####./#.#../#..#./#...#',
  S: '.####/#..../#..../.###./....#/....#/####.',
  T: '#####/..#../..#../..#../..#../..#../..#..',
  U: '#...#/#...#/#...#/#...#/#...#/#...#/.###.',
  V: '#...#/#...#/#...#/#...#/#...#/.#.#./..#..',
  W: '#...#/#...#/#...#/#.#.#/#.#.#/#.#.#/.#.#.',
  X: '#...#/#...#/.#.#./..#../.#.#./#...#/#...#',
  Y: '#...#/#...#/.#.#./..#../..#../..#../..#..',
  Z: '#####/....#/...#./..#../.#.../#..../#####',
  0: '.###./#...#/#..##/#.#.#/##..#/#...#/.###.',
  1: '..#../.##../..#../..#../..#../..#../.###.',
  2: '.###./#...#/....#/...#./..#../.#.../#####',
  3: '####./....#/....#/.###./....#/....#/####.',
  4: '...#./..##./.#.#./#..#./#####/...#./...#.',
  5: '#####/#..../####./....#/....#/#...#/.###.',
  6: '.###./#..../#..../####./#...#/#...#/.###.',
  7: '#####/....#/...#./..#../.#.../.#.../.#...',
  8: '.###./#...#/#...#/.###./#...#/#...#/.###.',
  9: '.###./#...#/#...#/.####/....#/....#/.###.',
  '-': '...../...../...../.###./...../...../.....',
  '.': '...../...../...../...../...../...../..#..',
  ' ': '...../...../...../...../...../...../.....',
};

function namePixels(name) {
  const px = [];
  [...name.toUpperCase()].forEach((ch, i) => {
    const rows = (GLYPHS[ch] ?? GLYPHS[' ']).split('/');
    rows.forEach((row, y) => [...row].forEach((c, x) => c === '#' && px.push([i * 6 + x, y])));
  });
  return { px, width: name.length * 6 - 1 };
}

// ---------------------------------------------------------------- avatar

const FACE_N = 40;

// Returns a 40x40 array of levels: 0 = empty (background), 1..6 = darkest last.
// The background is whatever connects to the edges of the photo and matches its
// colour, so it works on light and dark backdrops alike.
async function faceLevels() {
  const file = ['avatar.jpg', 'avatar.jpeg', 'avatar.png'].map((f) => path.join(here, f));
  let found = null;
  for (const f of file) if (await exists(f)) found = f;
  if (!found) return { levels: silhouette(), photo: false };
  let img = sharp(found).rotate();
  if (config.avatarCrop) img = img.extract(config.avatarCrop);
  const { data: px } = await img
    .resize(FACE_N, FACE_N, { fit: 'cover', position: sharp.strategy.attention })
    .removeAlpha()
    .blur(0.6)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const N = FACE_N;
  const rgb = (i) => [px[i * 3], px[i * 3 + 1], px[i * 3 + 2]];
  const lum = (i) => 0.299 * px[i * 3] + 0.587 * px[i * 3 + 1] + 0.114 * px[i * 3 + 2];
  // Background colour: the median of the top row and upper side columns.
  const edge = [];
  for (let k = 0; k < N; k++) edge.push(k, k * N, k * N + N - 1);
  const pick = edge.filter((i) => i < N * N * 0.6);
  const med = [0, 1, 2].map((c) => {
    const v = pick.map((i) => rgb(i)[c]).sort((a, b) => a - b);
    return v[Math.floor(v.length / 2)];
  });
  const medLum = 0.299 * med[0] + 0.587 * med[1] + 0.114 * med[2];
  const sat = (i) => {
    const c = rgb(i);
    const mx = Math.max(...c);
    return mx ? (mx - Math.min(...c)) / mx : 0;
  };
  // Distance from the backdrop: brightness difference plus colourfulness, so
  // warm skin and dark hair both stand apart from a neutral backdrop.
  const dist = (i) => Math.abs(lum(i) - medLum) + Math.max(0, sat(i) - 0.12) * 160;
  const tol = config.avatarTolerance ?? 22;
  const bg = new Uint8Array(N * N);
  const queue = edge.filter((i) => dist(i) < tol);
  queue.forEach((i) => (bg[i] = 1));
  while (queue.length) {
    const i = queue.pop();
    const x = i % N;
    const y = Math.floor(i / N);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
      const j = ny * N + nx;
      if (!bg[j] && dist(j) < tol) {
        bg[j] = 1;
        queue.push(j);
      }
    }
  }
  const face = [];
  for (let i = 0; i < N * N; i++) if (!bg[i]) face.push(lum(i));
  face.sort((a, b) => a - b);
  const lo = face[Math.floor(face.length * 0.03)] ?? 0;
  const hi = face[Math.floor(face.length * 0.97)] ?? 255;
  const levels = [];
  for (let i = 0; i < N * N; i++) {
    if (bg[i]) levels.push(0);
    else {
      const t = Math.min(1, Math.max(0, (lum(i) - lo) / Math.max(1, hi - lo)));
      levels.push(1 + Math.round((1 - t) * 5));
    }
  }
  return { levels, photo: true };
}

// A generic person shape, used until a photo is added as profile/avatar.jpg.
function silhouette() {
  const levels = [];
  for (let y = 0; y < FACE_N; y++) {
    for (let x = 0; x < FACE_N; x++) {
      const head = ((x - 19.5) / 8.5) ** 2 + ((y - 14) / 9.5) ** 2;
      const body = y > 26 ? ((x - 19.5) / 16) ** 2 + ((y - 41) / 13) ** 2 : 9;
      if (head <= 1) levels.push(head > 0.75 ? 5 : 2 + Math.round(head * 3));
      else if (body <= 1) levels.push(body > 0.8 ? 6 : 3 + Math.round(body * 2));
      else levels.push(0);
    }
  }
  return levels;
}

// ---------------------------------------------------------------- cards

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDay = (iso) => {
  const d = new Date(iso + 'T00:00:00Z');
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
};
const fmtRange = (a, b) => {
  const ya = a.slice(0, 4);
  const yb = b.slice(0, 4);
  if (a === b) return `${fmtDay(a)}, ${yb}`;
  return ya === yb ? `${fmtDay(a)} – ${fmtDay(b)}, ${yb}` : `${fmtDay(a)}, ${ya} – ${fmtDay(b)}, ${yb}`;
};
const num = (n) => n.toLocaleString('en-US');

async function headerCard(theme, mode, face) {
  const c = new Card(theme, { w: 1280, h: 420, title: `${config.displayName}: ${config.role}`, T: 14 });
  // Face: 40x40 rounded squares in 7 shades, flipped in dark mode.
  const shades = ramp(theme.squares, 7);
  const cell = 9;
  const fx = 44;
  const fy = 30;
  face.levels.forEach((lvl, i) => {
    const x = i % FACE_N;
    const y = Math.floor(i / FACE_N);
    const shade = lvl === 0 ? 0 : mode === 'light' ? lvl : 7 - lvl;
    c.rect(fx + x * cell, fy + y * cell, cell - 1.5, cell - 1.5, shades[shade], {
      rx: 1.6,
      anim: 'pop',
      delay: (x + y) * 0.028,
    });
  });

  // Name: a contribution-graph grid whose squares spell the name.
  const name = String(config.displayName).slice(0, 8);
  const { px, width } = namePixels(name);
  const cols = 52;
  const rows = 11;
  const step = 15;
  const size = 12;
  const gx = 460;
  const gy = 46;
  const startCol = Math.floor((cols - width) / 2);
  const startRow = 2;
  const rand = rng(config.username + ':grid');
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const r = rand();
      const lvl = r < 0.55 ? 0 : r < 0.8 ? 1 : 2;
      c.rect(gx + x * step, gy + y * step, size, size, theme.squares[lvl], {
        anim: 'pop',
        delay: rand() * 1.4,
      });
    }
  }
  const nameRects = px.map(([x, y]) => [gx + (startCol + x) * step, gy + (startRow + y) * step]);
  nameRects.forEach(([x, y]) => {
    c.rect(x, y, size, size, theme.squares[mode === 'light' ? 3 : 4], {
      anim: 'pop',
      delay: 1.5 + ((x - gx) / step - startCol) * 0.045,
    });
  });
  // A soft light that sweeps across the lit name.
  const left = gx + startCol * step;
  const top = gy + startRow * step;
  c.sweepDistance = width * step + 260;
  c.add(
    `<defs><clipPath id="name">${nameRects
      .map(([x, y]) => `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="2"/>`)
      .join('')}</clipPath><linearGradient id="glow" x1="0" x2="1"><stop offset="0" stop-color="${theme.sweep}" stop-opacity="0"/><stop offset=".5" stop-color="${theme.sweep}" stop-opacity=".7"/><stop offset="1" stop-color="${theme.sweep}" stop-opacity="0"/></linearGradient></defs>` +
      `<g clip-path="url(#name)"><rect x="${left - 160}" y="${top - 4}" width="120" height="${7 * step + 8}" fill="url(#glow)"${c.anim('sweep', 0)}/></g>`,
  );

  c.text(gx, 282, fit(config.role, 28, 780), { size: 28, weight: 700, anim: 'fade', delay: 2.4 });
  const where = config.location ? `@ ${config.location}` : `github.com/${config.username}`;
  c.text(gx, 326, where, { size: 21, fill: theme.muted, anim: 'fade', delay: 2.7 });
  // GitHub-style legend.
  c.text(gx, 378, 'Less', { size: 15, fill: theme.muted, anim: 'fade', delay: 2.9 });
  theme.squares.forEach((col, i) =>
    c.rect(gx + 50 + i * 18, 366, 13, 13, col, { anim: 'pop', delay: 2.9 + i * 0.08 }),
  );
  c.text(gx + 50 + 5 * 18 + 6, 378, 'More', { size: 15, fill: theme.muted, anim: 'fade', delay: 3.3 });
  return c;
}

function aboutCard(theme) {
  const items = config.about.slice(0, 6);
  const h = 128 + items.length * 64;
  const c = new Card(theme, { w: 1280, h, title: 'About me, as a git log', T: 12 });
  c.text(48, 60, '$ git log --graph --oneline', { size: 21, fill: theme.muted, anim: 'fade' });
  const y0 = 116;
  const lineX = 64;
  const yEnd = y0 + (items.length - 1) * 64;
  if (items.length > 1) {
    c.add(
      `<path d="M${lineX} ${y0} V${yEnd}" pathLength="1" stroke="${theme.squares[2]}" stroke-width="4" fill="none"${c.anim('draw', 0.2)}/>`,
    );
  }
  items.forEach((item, i) => {
    const y = y0 + i * 64;
    const d = 0.35 + i * 0.45;
    c.rect(lineX - 10, y - 10, 20, 20, i === 0 ? theme.accent : theme.squares[3], { rx: 3, anim: 'pop', delay: d });
    const hash = createHash('sha1').update(item.message).digest('hex').slice(0, 7);
    let x = 100;
    c.text(x, y + 8, hash, { size: 23, fill: theme.accent, anim: 'fade', delay: d + 0.1 });
    x += 8 * 23 * CHAR_W;
    if (i === 0) {
      c.text(x, y + 8, '(HEAD -> main)', { size: 23, weight: 700, fill: theme.strong, anim: 'fade', delay: d + 0.15 });
      x += 15 * 23 * CHAR_W;
    }
    const dateW = String(item.date).length * 19 * CHAR_W;
    c.text(x, y + 8, fit(item.message, 23, 1232 - dateW - 32 - x), { size: 23, anim: 'fade', delay: d + 0.2 });
    c.text(1232, y + 8, item.date, { size: 19, fill: theme.muted, anchor: 'end', anim: 'fade', delay: d + 0.25 });
  });
  return c;
}

function stackCard(theme) {
  const items = config.stack.slice(0, 16);
  const perRow = 8;
  const tile = 136;
  const gap = 16;
  const rows = Math.ceil(items.length / perRow);
  const h = 92 + rows * (tile + gap) - gap + 40;
  const c = new Card(theme, { w: 1280, h, title: `Tech stack: ${items.map((i) => i.name).join(', ')}`, T: 12 });
  c.text(48, 60, '$ ls ~/stack', { size: 21, fill: theme.muted, anim: 'fade' });
  items.forEach((item, i) => {
    const x = 40 + (i % perRow) * (tile + gap);
    const y = 92 + Math.floor(i / perRow) * (tile + gap);
    c.chars.add(item.name);
    for (const ch of item.name) c.chars.add(ch);
    const label = fit(item.name, 17, tile - 12);
    for (const ch of label) c.chars.add(ch);
    c.add(
      `<g${c.anim('flip', 0.2 + i * 0.12)}><rect x="${x}" y="${y}" width="${tile}" height="${tile}" rx="10" fill="${theme.squares[0]}"/>` +
        iconMarkup(item.icon ?? '', x + tile / 2 - 26, y + 26, 52, theme.text) +
        `<text x="${x + tile / 2}" y="${y + 114}" font-size="17" fill="${theme.text}" text-anchor="middle">${esc(label)}</text></g>`,
    );
  });
  return c;
}

function statsCard(theme) {
  const c = new Card(theme, { w: 630, h: 360, title: 'GitHub stats', T: 12 });
  c.text(32, 52, '$ git stats', { size: 20, fill: theme.muted, anim: 'fade' });
  c.sampleBadge(598, 52);
  const s = D.stats;
  const towers = [
    ['commits', s.commits],
    ['PRs', s.prs],
    ['issues', s.issues],
    ['stars', s.stars],
    ['repos', s.repos],
  ];
  const colW = 566 / towers.length;
  const base = 300;
  towers.forEach(([label, value], t) => {
    const cx = 32 + colW * t + colW / 2;
    const blocks = Math.max(1, Math.min(10, 1 + Math.round(Math.log10(value + 1) * 3)));
    for (let b = 0; b < blocks; b++) {
      const shade = theme.squares[Math.min(4, 1 + Math.floor((b / Math.max(1, blocks - 1)) * 3.99))];
      c.rect(cx - 24, base - (b + 1) * 19, 48, 15, shade, { rx: 3, anim: 'drop', delay: 0.2 + t * 0.25 + b * 0.09 });
    }
    const top = base - blocks * 19;
    c.text(cx, top - 14, num(value), { size: 24, weight: 700, anchor: 'middle', anim: 'fade', delay: 0.5 + t * 0.25 + blocks * 0.09 });
    c.text(cx, base + 30, label, { size: 16, fill: theme.muted, anchor: 'middle', anim: 'fade', delay: 0.2 + t * 0.25 });
  });
  return c;
}

function languagesCard(theme) {
  const langs = languagePercents(D.languages);
  const c = new Card(theme, {
    w: 630,
    h: 360,
    title: `Languages: ${langs.map((l) => `${l.name} ${l.pct}%`).join(', ')}`,
    T: 12,
  });
  c.text(32, 52, '$ languages', { size: 20, fill: theme.muted, anim: 'fade' });
  c.sampleBadge(598, 52);
  const cells = [];
  langs.forEach((l, i) => {
    for (let k = 0; k < l.pct; k++) cells.push(theme.langs[i]);
  });
  while (cells.length < 100) cells.push(theme.squares[0]);
  cells.slice(0, 100).forEach((col, i) => {
    const x = i % 10;
    const y = Math.floor(i / 10);
    c.rect(32 + x * 26, 78 + y * 26, 22, 22, col, { rx: 3, anim: 'pop', delay: 0.2 + i * 0.022 });
  });
  langs.forEach((l, i) => {
    const y = 100 + i * 40;
    c.rect(330, y - 14, 16, 16, theme.langs[i], { rx: 3, anim: 'pop', delay: 0.4 + i * 0.15 });
    c.text(356, y, fit(l.name, 18, 180), { size: 18, anim: 'fade', delay: 0.45 + i * 0.15 });
    c.text(598, y, `${l.pct}%`, { size: 18, weight: 700, anchor: 'end', anim: 'fade', delay: 0.5 + i * 0.15 });
  });
  return c;
}

function streakCard(theme) {
  const days = D.calendar.days.slice(-371);
  const { longest, current } = streaks(days);
  const c = new Card(theme, {
    w: 1280,
    h: 300,
    title: `${num(D.calendar.total)} contributions in the past year, longest streak ${longest.len} days`,
    T: 14,
  });
  c.text(40, 52, '$ git streak --past-year', { size: 20, fill: theme.muted, anim: 'fade' });
  c.sampleBadge(940, 52);
  const step = 17;
  const size = 14;
  const x0 = 40;
  const y0 = 96;
  const first = days.length ? new Date(days[0].date + 'T00:00:00Z').getUTCDay() : 0;
  const max = Math.max(1, ...days.map((d) => d.count));
  const level = (n) => (n === 0 ? 0 : Math.min(4, Math.ceil((n / max) * 4)));
  const pos = (i) => {
    const k = i + first;
    return [x0 + Math.floor(k / 7) * step, y0 + (k % 7) * step];
  };
  days.forEach((d, i) => {
    const [x, y] = pos(i);
    const dt = new Date(d.date + 'T00:00:00Z');
    if (dt.getUTCDate() <= 7 && dt.getUTCDay() === 0 && x < x0 + 52 * step - 20) {
      c.text(x, y0 - 12, MONTHS[dt.getUTCMonth()], { size: 13, fill: theme.muted, anim: 'fade', delay: 0.1 });
    }
    c.rect(x, y, size, size, theme.squares[level(d.count)], { anim: 'pop', delay: ((x - x0) / step) * 0.03 });
  });
  // The longest streak lights up one day at a time.
  if (longest.len > 0) {
    const stepT = Math.min(0.12, 2.6 / longest.len);
    for (let i = longest.start; i <= longest.end; i++) {
      const [x, y] = pos(i);
      c.rect(x - 1, y - 1, size + 2, size + 2, theme.accent, {
        rx: 3,
        extra: ` stroke="${theme.text}" stroke-width="1.5"`,
        anim: 'pop',
        delay: 2 + (i - longest.start) * stepT,
      });
    }
  }
  c.text(x0, 258, 'Less', { size: 13, fill: theme.muted, anim: 'fade', delay: 1.6 });
  theme.squares.forEach((col, i) => c.rect(x0 + 40 + i * 17, 247, 13, 13, col, { anim: 'pop', delay: 1.6 + i * 0.06 }));
  c.text(x0 + 40 + 5 * 17 + 6, 258, 'More', { size: 13, fill: theme.muted, anim: 'fade', delay: 1.9 });
  c.rect(x0 + 200, 247, 13, 13, theme.accent, { rx: 3, extra: ` stroke="${theme.text}" stroke-width="1.5"`, anim: 'pop', delay: 2 });
  c.text(x0 + 222, 258, 'longest streak', { size: 13, fill: theme.muted, anim: 'fade', delay: 2 });

  const range = (s) => (s.len ? fmtRange(days[s.start].date, days[s.end].date) : 'No streak yet');
  const span = days.length ? fmtRange(days[0].date, days[days.length - 1].date) : '';
  const blocks = [
    ['Total contributions', num(D.calendar.total), span],
    ['Current streak', `${current.len} day${current.len === 1 ? '' : 's'}`, range(current)],
    ['Longest streak', `${longest.len} day${longest.len === 1 ? '' : 's'}`, range(longest)],
  ];
  blocks.forEach(([label, value, sub], i) => {
    const y = 54 + i * 80;
    const d = 1.2 + i * 0.3;
    c.text(980, y, label, { size: 15, fill: theme.muted, anim: 'fade', delay: d });
    c.text(980, y + 32, value, { size: 28, weight: 700, fill: i === 2 ? theme.accent : theme.text, anim: 'fade', delay: d + 0.1 });
    c.text(980, y + 54, fit(sub, 14, 270), { size: 14, fill: theme.muted, anim: 'fade', delay: d + 0.2 });
  });
  return c;
}

function projectsHeadingCard(theme) {
  const c = new Card(theme, { w: 1280, h: 96, title: 'Projects', T: 12 });
  c.text(48, 60, '$ ls ~/projects', { size: 21, fill: theme.muted, anim: 'fade' });
  for (let i = 0; i < 16; i++) {
    c.rect(1232 - 16 * 20 + i * 20, 38, 14, 14, theme.squares[1 + (i % 4)], { anim: 'pop', delay: i * 0.06 });
  }
  return c;
}

function projectCard(theme, p, idx) {
  const fetched = D.repos?.find((r) => r.name === p.name);
  const description = p.description || fetched?.description || '';
  const language = p.language || fetched?.language || '';
  const tags = (p.tags?.length ? p.tags : fetched?.topics ?? []).slice(0, 3);
  const c = new Card(theme, { w: 630, h: 210, title: `${p.name}: ${description}`, T: 12 });
  const d0 = idx * 0.15;
  for (let i = 0; i < 5; i++) c.rect(32 + i * 18, 30, 13, 13, theme.squares[1 + (i % 4)], { anim: 'pop', delay: d0 + i * 0.08 });
  c.text(32, 84, fit(p.name, 24, 566), { size: 24, weight: 700, anim: 'fade', delay: d0 + 0.3 });
  wrap(description, 17, 566, 2).forEach((line, i) =>
    c.text(32, 118 + i * 25, line, { size: 17, fill: theme.muted, anim: 'fade', delay: d0 + 0.45 + i * 0.1 }),
  );
  if (language) {
    c.rect(32, 165, 14, 14, theme.accent, { rx: 3, anim: 'pop', delay: d0 + 0.7 });
    c.text(54, 178, language, { size: 16, anim: 'fade', delay: d0 + 0.7 });
  }
  let x = 598;
  [...tags].reverse().forEach((t, i) => {
    const w = t.length * 14 * CHAR_W + 22;
    x -= w;
    c.rect(x, 158, w, 28, theme.squares[0], { rx: 14, anim: 'pop', delay: d0 + 0.8 + i * 0.1 });
    c.text(x + w / 2, 177, t, { size: 14, fill: theme.text, anchor: 'middle', anim: 'fade', delay: d0 + 0.85 + i * 0.1 });
    x -= 8;
  });
  return c;
}

function linkCard(theme, l, idx) {
  const c = new Card(theme, { w: 300, h: 96, title: `${l.label}: ${l.url}`, T: 12 });
  const d = idx * 0.2;
  c.add(`<g${c.anim('pop', d)}>${iconMarkup(l.icon ?? '', 28, 30, 36, theme.text)}</g>`);
  c.text(84, 58, fit(l.label, 22, 150), { size: 22, weight: 700, anim: 'fade', delay: d + 0.2 });
  for (let i = 0; i < 3; i++) {
    c.rect(234 + i * 14, 42, 10, 10, theme.squares[2 + i], { anim: 'pop', delay: d + 0.35 + i * 0.1 });
  }
  return c;
}

function footerCard(theme) {
  const c = new Card(theme, { w: 1280, h: 180, title: 'git push origin main: Everything up-to-date', T: 12 });
  c.text(48, 58, '$ git push origin main', { size: 22, anim: 'fade' });
  const n = 40;
  for (let i = 0; i < n; i++) {
    c.rect(48 + i * 24, 80, 19, 19, theme.squares[Math.min(4, 1 + Math.floor((i / n) * 4))], {
      anim: 'pop',
      delay: 0.6 + i * 0.05,
    });
  }
  c.text(1232, 96, `100% (${n}/${n}), done.`, { size: 18, fill: theme.muted, anchor: 'end', anim: 'fade', delay: 2.7 });
  c.text(48, 146, 'Everything up-to-date', { size: 22, weight: 700, fill: theme.accent, anim: 'fade', delay: 3 });
  return c;
}

// ---------------------------------------------------------------- write

await rm(cardsDir, { recursive: true, force: true });
await mkdir(cardsDir, { recursive: true });

const face = await faceLevels();
const links = config.links.filter((l) => l.url);
const projects = config.projects.slice(0, 4);

const builders = [
  ['header', (t, m) => headerCard(t, m, face)],
  ['about', aboutCard],
  ['stack', stackCard],
  ['stats', statsCard],
  ['languages', languagesCard],
  ['streak', streakCard],
  ['projects', projectsHeadingCard],
  ...projects.map((p, i) => [`project-${i + 1}`, (t) => projectCard(t, p, i)]),
  ...links.map((l, i) => [`link-${i + 1}`, (t) => linkCard(t, l, i)]),
  ['footer', footerCard],
];

const titles = {};
for (const [name, build] of builders) {
  for (const mode of ['light', 'dark']) {
    const card = await build(THEMES[mode], mode);
    titles[name] = card.title;
    await writeFile(path.join(cardsDir, `${name}-${mode}.svg`), await card.svg());
  }
}

// ---------------------------------------------------------------- README

const pic = (name, width) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg"><img src="profile/cards/${name}-light.svg" alt="${esc(titles[name])}" width="${width}"></picture>`;
const linked = (url, name, width) => `<a href="${esc(url)}">${pic(name, width)}</a>`;
const mailto = (url) => (/^[^:/]+@/.test(url) ? `mailto:${url}` : url);

const readme = [
  `<!-- Generated by profile/render.mjs. Edit profile/config.json, not this file. -->`,
  `<div align="center">`,
  '',
  pic('header', '100%'),
  pic('about', '100%'),
  pic('stack', '100%'),
  `${pic('stats', '49%')} ${pic('languages', '49%')}`,
  pic('streak', '100%'),
  pic('projects', '100%'),
  ...[0, 2]
    .filter((i) => projects[i])
    .map((i) =>
      projects
        .slice(i, i + 2)
        .map((p, k) => linked(p.url, `project-${i + k + 1}`, '49%'))
        .join(' '),
    ),
  links.map((l, i) => linked(mailto(l.url), `link-${i + 1}`, '23%')).join(' '),
  pic('footer', '100%'),
  '',
  `</div>`,
  '',
].join('\n\n');

await writeFile(path.join(root, 'README.md'), readme);

// A local preview page: light and dark side by side at README width.
const htmlFor = (mode) =>
  readme
    .replace(/<!--.*?-->/g, '')
    .replace(/<picture><source[^>]*>(<img[^>]*>)<\/picture>/g, (_, img) =>
      img.replace(/-light\.svg/, `-${mode}.svg`).replace('src="profile/', 'src="'),
    );
const preview = `<!doctype html><html><head><meta charset="utf-8"><title>Profile preview</title>
<style>body{margin:0;display:flex;gap:24px;padding:24px;background:#888;font-family:sans-serif}
.col{width:846px;padding:24px;border-radius:8px}.light{background:#fff}.dark{background:#0d1117}
img{vertical-align:top;margin-bottom:4px}h2{margin:0 0 12px;font-size:14px}.light h2{color:#1f2328}.dark h2{color:#e6edf3}</style></head>
<body><div class="col light"><h2>Light</h2>${htmlFor('light')}</div>
<div class="col dark"><h2>Dark</h2>${htmlFor('dark')}</div></body></html>`;
await writeFile(path.join(here, 'preview.html'), preview);

console.log(
  `render: ${builders.length * 2} cards written to profile/cards/ (${SAMPLE ? 'sample data' : 'fetched data'}${face.photo ? '' : ', placeholder face: add profile/avatar.jpg'})`,
);
