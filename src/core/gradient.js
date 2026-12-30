// グラデーション。色を書く所（文字・枠線・塗り・背景・線）に、色の代わりに次の文字列を書く。
//   gradient(補間, 方向, 色 位置%, …, 色 位置%)   例："gradient(oklch, right, #FFE600 0%, auto 50%, #0033FF 100%)"
//   補間：oklch（色相は近い回り）/ oklch-up（色相が増える向き：赤→黄→緑→青）/ oklch-down（その逆）/ oklab / rgb（単純な線形補間）
//   方向：塗り・背景は right など 8 方向（終点の色が来る側）か center（中心から外へ）、枠線は cw / ccw、
//         文字は right / left、線は forward（始点から終点へ）/ back。使えない方向のときは、その種類の最初のものにする
//   色の代わりに auto と書いた点は、両どなりの色のちょうど中間の色になる（端の点には書けない）
// 補間は自前で細かく求め、CSS・SVG・PPTX のどれにも同じ色の並びを渡す（どれも、点と点の間は RGB でつなぐため）
import { bezAt, dashArray, lineGeom, lineSegs, segsPath } from './linegeom.js';

export const MIXES = [
  ['oklch', 'OKLCH（色相は近い回り）'],
  ['oklch-up', 'OKLCH（赤→黄→緑→青の向き）'],
  ['oklch-down', 'OKLCH（赤→紫→青→緑の向き）'],
  ['oklab', 'OKLab（色相を回さない）'],
  ['rgb', 'RGB（単純な線形補間）'],
];
export const DIRS = {
  fill: ['right', 'left', 'down', 'up', 'right-down', 'left-down', 'right-up', 'left-up', 'center'],
  ring: ['cw', 'ccw'],
  text: ['right', 'left'],
  line: ['forward', 'back'],
};
export const isGrad = (v) => typeof v === 'string' && /^\s*gradient\(/i.test(v);

const cache = new Map();
// 文字列 → { mix, dir, stops: [{ c: '#RRGGBB' | null（auto）, p: 0〜1 }] }。読めなければ null
export function parseGrad(v) {
  if (!isGrad(v)) return null;
  if (cache.has(v)) return cache.get(v);
  const g = { mix: 'oklch', dir: null, stops: [] };
  for (const raw of v.replace(/^\s*gradient\(/i, '').replace(/\)\s*$/, '').split(',')) {
    const t = raw.trim().toLowerCase();
    const m = /^(auto|#?[0-9a-f]{6})\s+([\d.]+)%?$/.exec(t);
    if (m) g.stops.push({ c: m[1] === 'auto' ? null : `#${m[1].replace('#', '').toUpperCase()}`, p: Math.max(0, Math.min(1, +m[2] / 100)) });
    else if (MIXES.some(([k]) => k === t)) g.mix = t;
    else if (Object.values(DIRS).some((d) => d.includes(t))) g.dir = t;
  }
  g.stops.sort((a, b) => a.p - b.p);
  const n = g.stops.length;
  const out = n >= 2 && g.stops[0].c && g.stops[n - 1].c ? g : null;
  if (cache.size > 500) cache.clear();
  cache.set(v, out);
  return out;
}
export const formatGrad = (g) => `gradient(${[g.mix, ...(g.dir ? [g.dir] : []), ...g.stops.map((s) => `${s.c || 'auto'} ${+(s.p * 100).toFixed(1)}%`)].join(', ')})`;
export const dirOf = (g, usage) => (DIRS[usage].includes(g?.dir) ? g.dir : DIRS[usage][0]);
// 書いてある色（auto は含まない）
export const gradColors = (v) => (parseGrad(v)?.stops || []).filter((s) => s.c).map((s) => s.c);
// グラデーションを使えない所で代わりに使う 1 色（始点の色）。グラデーションでなければそのまま
export const solidOf = (v) => (isGrad(v) ? gradColors(v)[0] || '#000000' : v);

// ---------------------------------------------------------------- 色の計算（OKLab：Björn Ottosson の定義）
const toLin = (x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const toGam = (x) => (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055);
const hexRGB = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const rgbHex = (c) => `#${c.map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
function rgbLab(c) {
  const [r, g, b] = c.map(toLin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
function labLin([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}
const GRAY = 0.01; // これより彩度の低い色は、色相を持たないものとして、相手の色相に合わせる
// 画面に出せない色は、明るさと色相を保ったまま、出せるところまで彩度だけを下げる
function lchRGB([L, C, H]) {
  const lin = (c) => labLin([L, c * Math.cos(H), c * Math.sin(H)]);
  const ok = (x) => x.every((v) => v >= -0.0005 && v <= 1.0005);
  let c = C;
  if (!ok(lin(C))) {
    let lo = 0;
    let hi = C;
    for (let i = 0; i < 20; i++) {
      c = (lo + hi) / 2;
      if (ok(lin(c))) lo = c;
      else hi = c;
    }
    c = lo;
  }
  return lin(c).map((v) => toGam(Math.max(0, Math.min(1, v))));
}
const kindOf = (mix) => (mix === 'rgb' ? 'rgb' : mix === 'oklab' ? 'lab' : 'lch');
function decode(hex, mix) {
  const rgb = hexRGB(hex);
  if (kindOf(mix) === 'rgb') return rgb;
  const lab = rgbLab(rgb);
  if (kindOf(mix) === 'lab') return lab;
  const C = Math.hypot(lab[1], lab[2]);
  return [lab[0], C, C < GRAY ? null : Math.atan2(lab[2], lab[1])];
}
function encode(c, mix) {
  const k = kindOf(mix);
  return rgbHex(k === 'rgb' ? c : k === 'lab' ? labLin(c).map((v) => toGam(Math.max(0, Math.min(1, v)))) : lchRGB([c[0], c[1], c[2] ?? 0]));
}
const TAU = Math.PI * 2;
const TOL = Math.PI / 60; // 向きを決めた回り方で、丸めの誤差の分だけ逆を向いた色相を、一周させない
function mixTwo(a, b, t, mix) {
  const at = (i) => a[i] + (b[i] - a[i]) * t;
  if (kindOf(mix) !== 'lch') return [at(0), at(1), at(2)];
  const h0 = a[2] ?? b[2];
  const h1 = b[2] ?? a[2];
  if (h0 == null) return [at(0), at(1), null];
  let d = (((h1 - h0) % TAU) + TAU) % TAU; // 0〜一周
  if (mix === 'oklch-up') d = d > TAU - TOL ? d - TAU : d;
  else if (mix === 'oklch-down') d = d < TOL ? d : d - TAU;
  else if (d > Math.PI) d -= TAU;
  return [at(0), at(1), h0 + d * t];
}
// auto の点の色を決めた、補間に使う値の並び [{ p, v }]
function resolved(g) {
  const out = g.stops.map((s) => ({ p: s.p, v: s.c ? decode(s.c, g.mix) : null }));
  for (let i = 1; i < out.length; i++) {
    if (out[i].v) continue;
    let j = i;
    while (!out[j].v) j++;
    const a = out[i - 1].v;
    const b = out[j].v;
    for (let k = i; k < j; k++) out[k].v = mixTwo(a, b, (k - i + 1) / (j - i + 1), g.mix);
    i = j;
  }
  return out;
}
// 位置 t（0〜1）の色
export function gradAt(g, t) {
  const r = (g.r ||= resolved(g)); // g は parseGrad が返したもの（中身を書き換えない）
  if (t <= r[0].p) return encode(r[0].v, g.mix);
  for (let i = 1; i < r.length; i++) {
    if (t > r[i].p) continue;
    const w = r[i].p - r[i - 1].p;
    return encode(w > 1e-9 ? mixTwo(r[i - 1].v, r[i].v, (t - r[i - 1].p) / w, g.mix) : r[i].v, g.mix);
  }
  return encode(r[r.length - 1].v, g.mix);
}
// t0 から t1 まで（t0 > t1 なら逆向き）の色の並び [[0〜1, '#RRGGBB'], …]
function stopsOf(g, t0 = 0, t1 = 1, step = 1 / 24) {
  const w = t1 - t0;
  const ts = new Set([0, 1]);
  if (Math.abs(w) > 1e-9) {
    for (const s of g.stops) {
      const u = (s.p - t0) / w;
      if (u > 0 && u < 1) ts.add(u);
    }
    if (g.mix !== 'rgb') {
      const n = Math.ceil(Math.abs(w) / step);
      for (let i = 1; i < n; i++) ts.add(i / n);
    }
  }
  return [...ts].sort((a, b) => a - b).map((u) => [u, gradAt(g, t0 + w * u)]);
}

// ---------------------------------------------------------------- CSS
const cssList = (st) => st.map(([p, c]) => `${c} ${+(p * 100).toFixed(2)}%`).join(',');
export function gradCSS(v, usage) {
  const g = parseGrad(v);
  if (!g) return 'none';
  const d = usage === 'bar' ? 'right' : dirOf(g, usage);
  const st = cssList(stopsOf(g));
  if (d === 'center') return `radial-gradient(ellipse farthest-corner at center,${st})`;
  const to = { up: 'top', down: 'bottom' };
  const side = d === 'forward' ? 'right' : d === 'back' ? 'left' : d.split('-').map((x) => to[x] || x).join(' ');
  return `linear-gradient(to ${side},${st})`;
}

// ---------------------------------------------------------------- SVG
const r5 = (v) => +v.toFixed(5);
const hash = (s) => {
  let a = 5381;
  let b = 52711;
  for (let i = 0; i < s.length; i++) {
    a = ((a * 33) ^ s.charCodeAt(i)) >>> 0;
    b = ((b * 31) ^ s.charCodeAt(i)) >>> 0;
  }
  return a.toString(36) + b.toString(36);
};
// 定義をためて "url(#id)" を返す。id は中身から決めるので、同じ id なら同じ中身になる
class Defs {
  constructor() {
    this.html = '';
  }
  add(tag, attrs, inner) {
    const id = `gr${hash(tag + attrs + inner)}`;
    if (!this.html.includes(`id="${id}"`)) this.html += `<${tag} id="${id}" ${attrs}>${inner}</${tag}>`;
    return `url(#${id})`;
  }
  stops(st) {
    return st.map(([p, c]) => `<stop offset="${r5(p)}" stop-color="${c}"/>`).join('');
  }
  // 点 a から点 b へ
  line(a, b, st) {
    return this.add('linearGradient', `gradientUnits="userSpaceOnUse" x1="${r5(a[0])}" y1="${r5(a[1])}" x2="${r5(b[0])}" y2="${r5(b[1])}"`, this.stops(st));
  }
  mask(r, m, inner) {
    return this.add('mask', `maskUnits="userSpaceOnUse" x="${r5(r.x - m)}" y="${r5(r.y - m)}" width="${r5(r.w + 2 * m)}" height="${r5(r.h + 2 * m)}"`, inner);
  }
  toString() {
    return this.html ? `<defs>${this.html}</defs>` : '';
  }
}
// 塗り：{ defs, paint }（paint は fill に書く値）。形を囲む四角の中で色を変える
export function svgFill(v) {
  const g = parseGrad(v);
  if (!g) return { defs: '', paint: 'none' };
  const D = new Defs();
  const d = dirOf(g, 'fill');
  const st = D.stops(stopsOf(g));
  let paint;
  if (d === 'center') paint = D.add('radialGradient', `cx="0.5" cy="0.5" r="${r5(Math.SQRT1_2)}"`, st);
  else {
    const x = d.includes('right') ? [0, 1] : d.includes('left') ? [1, 0] : [0, 0];
    const y = d.includes('down') ? [0, 1] : d.includes('up') ? [1, 0] : [0, 0];
    paint = D.add('linearGradient', `x1="${x[0]}" y1="${y[0]}" x2="${x[1]}" y2="${y[1]}"`, st);
  }
  return { defs: String(D), paint };
}

// 閉じた形を最初の頂点から一周するときの辺 [{ a, b, t0, t1 }]（t は一周の長さに対する割合）
export function ringSides(pts, dir) {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    area += p[0] * q[1] - q[0] * p[1];
  }
  const ps = area > 0 === (dir !== 'ccw') ? pts : [pts[0], ...pts.slice(1).reverse()]; // y は下向きなので、面積が正なら時計回り
  const len = ps.map((p, i) => Math.hypot(ps[(i + 1) % ps.length][0] - p[0], ps[(i + 1) % ps.length][1] - p[1]));
  const sum = len.reduce((x, y) => x + y, 0) || 1;
  let s = 0;
  return ps.map((a, i) => {
    const t0 = s / sum;
    s += len[i];
    return { a, b: ps[(i + 1) % ps.length], t0, t1: s / sum };
  });
}
const strokeAttrs = (wu, dashU) => `stroke-width="${r5(wu)}"${dashU ? ` stroke-dasharray="${dashArray(wu, dashU)}"` : ''}`;
// 枠線（閉じた形の縁）：辺ごとに、辺に沿ったグラデーションの帯を敷き、元の枠線の形（点線・角を含む）で抜く
export function svgRing(v, pts, wu, dashU) {
  const g = parseGrad(v);
  const D = new Defs();
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const R = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  const str = (ps) => ps.map((p) => p.map(r5).join(',')).join(' ');
  const mask = D.mask(R, wu * 8, `<polygon points="${str(pts)}" fill="none" stroke="#fff" ${strokeAttrs(wu, dashU)} stroke-linejoin="miter" stroke-miterlimit="8"/>`);
  const sides = ringSides(pts, dirOf(g, 'ring')).filter((s) => Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) > 1e-6);
  const e = wu * 0.55;
  const nrm = sides.map((s) => {
    const l = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
    return [-(s.b[1] - s.a[1]) / l, (s.b[0] - s.a[0]) / l];
  });
  // 辺 i の始まりの角で、となりの辺との境目が通る点（角を二等分する向き）
  const miter = sides.map((_, i) => {
    const p = nrm[(i + sides.length - 1) % sides.length];
    const q = nrm[i];
    const k = e / Math.max(0.02, 1 + p[0] * q[0] + p[1] * q[1]);
    return [(p[0] + q[0]) * k, (p[1] + q[1]) * k];
  });
  let under = '';
  let over = '';
  sides.forEach((s, i) => {
    const paint = D.line(s.a, s.b, stopsOf(g, s.t0, s.t1));
    const m0 = miter[i];
    const m1 = miter[(i + 1) % sides.length];
    under += `<line x1="${r5(s.a[0])}" y1="${r5(s.a[1])}" x2="${r5(s.b[0])}" y2="${r5(s.b[1])}" stroke="${paint}" stroke-width="${r5(e * 2)}" stroke-linecap="square"/>`;
    over += `<polygon points="${str([[s.a[0] + m0[0], s.a[1] + m0[1]], [s.b[0] + m1[0], s.b[1] + m1[1]], [s.b[0] - m1[0], s.b[1] - m1[1]], [s.a[0] - m0[0], s.a[1] - m0[1]]])}" fill="${paint}"/>`;
  });
  return `${D}<g mask="${mask}">${under}${over}</g>`;
}

// 線（矢印・直線・曲線）：始点から終点まで、線に沿って色を変える。矢じりも線の続きとして塗る
export function svgLine(v, e) {
  const g = parseGrad(v);
  const D = new Defs();
  const { segs, heads } = lineGeom(e);
  const back = dirOf(g, 'line') === 'back';
  const T = (t) => (back ? 1 - t : t);
  const poly = (t, fill) => `<polygon points="${t.map((p) => p.map(r5).join(',')).join(' ')}" fill="${fill}"/>`;
  const path = (stroke) => (segs.length ? `<path d="${segsPath(segs, r5)}" fill="none" stroke="${stroke}" ${strokeAttrs(e.wu, e.dashU)} stroke-linecap="butt" stroke-linejoin="round"/>` : '');
  const n = e.pts.length;
  if (n === 2) {
    const paint = D.line(e.pts[0], e.pts[1], stopsOf(g, T(0), T(1)));
    return `${D}${path(paint)}${heads.map((t) => poly(t, paint)).join('')}`;
  }
  const mask = D.mask(e.rect, e.wu * 6, path('#fff') + heads.map((t) => poly(t, '#fff')).join(''));
  const K = 24; // 曲線の 1 区間を分ける数
  const ps = [e.pts[0]];
  for (const s of lineSegs(e.pts, e.curve)) for (let j = 1, k = e.curve ? K : 1; j <= k; j++) ps.push(bezAt(s, j / k));
  const at = [0];
  for (let i = 1; i < ps.length; i++) at.push(at[i - 1] + Math.hypot(ps[i][0] - ps[i - 1][0], ps[i][1] - ps[i - 1][1]));
  const L = at[at.length - 1] || 1;
  const w = r5(e.wu * 1.1);
  let out = '';
  for (let i = 1; i < ps.length; i++) {
    const [a, b] = [ps[i - 1], ps[i]];
    if (at[i] - at[i - 1] < 1e-9) continue;
    if (e.curve) {
      // 次の区間の下に少しもぐらせて、曲がりの外側のすき間を埋める
      const c = [b[0] + (b[0] - a[0]) * 0.6, b[1] + (b[1] - a[1]) * 0.6];
      out += `<line x1="${r5(a[0])}" y1="${r5(a[1])}" x2="${r5(c[0])}" y2="${r5(c[1])}" stroke="${gradAt(g, T((at[i - 1] + at[i]) / 2 / L))}" stroke-width="${w}"/>`;
    } else {
      if (i < ps.length - 1) out += `<circle cx="${r5(b[0])}" cy="${r5(b[1])}" r="${r5(w / 2)}" fill="${gradAt(g, T(at[i] / L))}"/>`;
      out += `<line x1="${r5(a[0])}" y1="${r5(a[1])}" x2="${r5(b[0])}" y2="${r5(b[1])}" stroke="${D.line(a, b, stopsOf(g, T(at[i - 1] / L), T(at[i] / L)))}" stroke-width="${w}"/>`;
    }
  }
  heads.forEach((t, i) => {
    const base = [(t[1][0] + t[2][0]) / 2, (t[1][1] + t[2][1]) / 2];
    const hl = Math.hypot(t[0][0] - base[0], t[0][1] - base[1]) / L;
    const atStart = e.head === 'start' || i === 1;
    out += poly(t, D.line(base, t[0], atStart ? stopsOf(g, T(hl), T(0)) : stopsOf(g, T(1 - hl), T(1))));
  });
  return `${D}<g mask="${mask}">${out}</g>`;
}

// ---------------------------------------------------------------- PPTX（<a:gradFill>）
const PPT_ANG = { right: 0, forward: 0, 'right-down': 45, down: 90, 'left-down': 135, left: 180, back: 180, 'left-up': 225, up: 270, 'right-up': 315 };
// PowerPoint の画面で扱える点は 10 個までなので、書いてある点を残し、広い間から順に補間の点を足して 10 個にする
function pptStops(g, t0, t1) {
  const all = stopsOf(g, t0, t1, 1 / 48);
  if (all.length <= 10) return all;
  const w = t1 - t0;
  const pick = [0, all.length - 1];
  for (const s of g.stops) {
    const i = all.findIndex(([u]) => Math.abs(t0 + w * u - s.p) < 1e-9);
    if (i > 0 && !pick.includes(i) && pick.length < 10) pick.push(i);
  }
  while (pick.length < 10) {
    pick.sort((a, b) => a - b);
    let best = 0;
    let k = -1;
    for (let i = 1; i < pick.length; i++) if (pick[i] - pick[i - 1] > 1 && all[pick[i]][0] - all[pick[i - 1]][0] > best) [best, k] = [all[pick[i]][0] - all[pick[i - 1]][0], i];
    if (k < 0) break;
    pick.push((pick[k] + pick[k - 1]) >> 1);
  }
  return pick.sort((a, b) => a - b).map((i) => all[i]);
}
// opts：{ t0, t1（一部だけを使うとき）, ang（向きを度で決めるとき）}
export function gradXML(v, usage, opts = {}) {
  const g = parseGrad(v);
  const d = dirOf(g, usage);
  const list = pptStops(g, opts.t0 ?? 0, opts.t1 ?? 1).map(([p, c]) => `<a:gs pos="${Math.round(p * 100000)}"><a:srgbClr val="${c.slice(1)}"/></a:gs>`).join('');
  const shade = d === 'center' && opts.ang == null
    ? '<a:path path="circle"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path>'
    : `<a:lin ang="${Math.round((((opts.ang ?? PPT_ANG[d] ?? 0) % 360) + 360) % 360 * 60000)}" scaled="${d.includes('-') ? 1 : 0}"/>`;
  return `<a:gradFill rotWithShape="1"><a:gsLst>${list}</a:gsLst>${shade}</a:gradFill>`;
}

// 1 色から始めるときの既定：始点はその色、中点は auto、終点は色相を少し回した色（無彩色なら青）
export function defaultGrad(hex) {
  const c = /^#[0-9a-f]{6}$/i.test(hex || '') ? hex.toUpperCase() : '#4472C4';
  const [L, C, H] = decode(c, 'oklch');
  const end = H == null ? '#0070C0' : encode([L, C, H + (70 * Math.PI) / 180], 'oklch');
  return { mix: 'oklch', dir: null, stops: [{ c, p: 0 }, { c: null, p: 0.5 }, { c: end, p: 1 }] };
}
