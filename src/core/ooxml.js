// PPTX（Office Open XML）を読むための道具：XML、色、図形の輪郭。ファイルやブラウザに依存しない。

// ---------------------------------------------------------------- XML
// 要素は { n: 名前（接頭辞なし）, a: 属性（接頭辞付きのまま）, c: 子の要素, t: 文字 }
const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const unesc = (s) => (s.includes('&') ? s.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(\w+));/g, (m, x, d, e) => (x ? String.fromCodePoint(parseInt(x, 16)) : d ? String.fromCodePoint(+d) : ENT[e] ?? m)) : s);
export function parseXML(src) {
  const root = { n: '', a: {}, c: [], t: '' };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<\/[^>]+>|<([^\s/>]+)((?:\s+[^\s=]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  for (const m of src.matchAll(re)) {
    const top = stack[stack.length - 1];
    if (m[5] != null) top.t += unesc(m[5]);
    else if (m[1] != null) top.t += m[1];
    else if (m[2]) {
      const a = {};
      for (const x of m[3].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a[x[1]] = unesc(x[2] ?? x[3]);
      const el = { n: m[2].replace(/^.*:/, ''), a, c: [], t: '' };
      top.c.push(el);
      if (!m[4]) stack.push(el);
    } else if (m[0].startsWith('</') && stack.length > 1) stack.pop();
  }
  return root.c[0] || root;
}
export const kid = (el, ...names) => {
  let e = el;
  for (const n of names) e = e?.c.find((x) => x.n === n);
  return e;
};
export const kids = (el, n) => (el ? el.c.filter((x) => x.n === n) : []);
export function find(el, n) {
  if (!el) return undefined;
  for (const c of el.c) {
    if (c.n === n) return c;
    const r = find(c, n);
    if (r) return r;
  }
  return undefined;
}
export const num = (v, d = 0) => (v == null || v === '' || !Number.isFinite(+v) ? d : +v);
// 割合。"50000" も "50%" も 0.5
export const pct = (v, d = 0) => (v == null ? d : /%$/.test(v) ? parseFloat(v) / 100 : num(v) / 100000);

// ---------------------------------------------------------------- 色
const NAMED = {
  black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', cyan: '00FFFF', aqua: '00FFFF', magenta: 'FF00FF', fuchsia: 'FF00FF',
  gray: '808080', grey: '808080', dkGray: 'A9A9A9', ltGray: 'D3D3D3', orange: 'FFA500', purple: '800080', brown: 'A52A2A', pink: 'FFC0CB', lime: '00FF00', navy: '000080',
  teal: '008080', maroon: '800000', olive: '808000', silver: 'C0C0C0', gold: 'FFD700', dkBlue: '00008B', dkRed: '8B0000', dkGreen: '006400', ltBlue: 'ADD8E6', ltGreen: '90EE90', skyBlue: '87CEEB',
};
const toLin = (x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const toGam = (x) => (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055);
const clamp = (x) => Math.max(0, Math.min(1, x));
const hexRGB = (h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const rgbHex = (c) => `#${c.map((x) => Math.round(clamp(x) * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
function toHSL([r, g, b]) {
  const M = Math.max(r, g, b);
  const m = Math.min(r, g, b);
  const l = (M + m) / 2;
  const d = M - m;
  if (d < 1e-9) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = M === r ? ((g - b) / d + 6) % 6 : M === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function fromHSL([h, s, l]) {
  const f = (n) => {
    const k = (n + (((h % 1) + 1) % 1) * 12) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}
export const COLOR_TAGS = ['srgbClr', 'schemeClr', 'sysClr', 'prstClr', 'scrgbClr', 'hslClr'];
// el：色を 1 つ持つ要素（solidFill など）か、色の要素。scheme(名前) → "RRGGBB"、ph：phClr の代わりの色 { c, a }
// 返すのは { c: '#RRGGBB', a: 不透明度 }。無ければ null
export function colorOf(el, scheme, ph) {
  const e = COLOR_TAGS.includes(el?.n) ? el : el?.c.find((x) => COLOR_TAGS.includes(x.n));
  if (!e) return null;
  const v = e.a.val;
  let rgb;
  let a = 1;
  if (e.n === 'srgbClr') rgb = hexRGB(v);
  else if (e.n === 'sysClr') rgb = hexRGB(e.a.lastClr || (/window$/i.test(v || '') ? 'FFFFFF' : '000000'));
  else if (e.n === 'prstClr') rgb = hexRGB(NAMED[v] || '000000');
  else if (e.n === 'scrgbClr') rgb = [pct(e.a.r), pct(e.a.g), pct(e.a.b)].map((x) => toGam(clamp(x)));
  else if (e.n === 'hslClr') rgb = fromHSL([num(e.a.hue) / 21600000, pct(e.a.sat), pct(e.a.lum)]);
  else if (v === 'phClr') {
    rgb = hexRGB((ph?.c || '#000000').slice(1));
    a = ph?.a ?? 1;
  } else rgb = hexRGB(scheme(v) || '000000');
  for (const m of e.c) {
    const p = pct(m.a.val);
    const hsl = (f) => {
      const x = toHSL(rgb);
      f(x);
      rgb = fromHSL([x[0], clamp(x[1]), clamp(x[2])]);
    };
    if (m.n === 'alpha') a = p;
    else if (m.n === 'alphaMod') a *= p;
    else if (m.n === 'alphaOff') a += p;
    else if (m.n === 'lumMod') hsl((x) => (x[2] *= p));
    else if (m.n === 'lumOff') hsl((x) => (x[2] += p));
    else if (m.n === 'lum') hsl((x) => (x[2] = p));
    else if (m.n === 'satMod') hsl((x) => (x[1] *= p));
    else if (m.n === 'satOff') hsl((x) => (x[1] += p));
    else if (m.n === 'hueMod') hsl((x) => (x[0] *= p));
    else if (m.n === 'hueOff') hsl((x) => (x[0] += num(m.a.val) / 21600000));
    else if (m.n === 'shade') rgb = rgb.map((x) => toGam(toLin(clamp(x)) * p));
    else if (m.n === 'tint') rgb = rgb.map((x) => toGam(toLin(clamp(x)) * p + 1 - p));
    else if (m.n === 'inv') rgb = rgb.map((x) => 1 - x);
    else if (m.n === 'gray') rgb = Array(3).fill(0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]);
  }
  return { c: rgbHex(rgb), a: clamp(a) };
}

// ---------------------------------------------------------------- 図形の輪郭
// 輪郭は { d: SVG の path の列 [{ d, fill, stroke }], verts: 点の列（開いた 1 本の線のとき）, curve, open, inset: 文字を置く範囲までの [上, 右, 下, 左] }
const DEG = 60000;
const f2 = (v) => +v.toFixed(2);
// 楕円の弧（始点 p、半径、始まりの角度と振れ幅は度）→ 3 次ベジェの列
function arcSegs(p, rx, ry, st, sw) {
  const n = Math.max(1, Math.ceil(Math.abs(sw) / 90));
  const D = Math.PI / 180;
  const cx = p[0] - rx * Math.cos(st * D);
  const cy = p[1] - ry * Math.sin(st * D);
  const out = [];
  const step = (sw / n) * D;
  const k = (4 / 3) * Math.tan(step / 4);
  for (let i = 0; i < n; i++) {
    const a = st * D + step * i;
    const b = a + step;
    out.push([
      [cx + rx * (Math.cos(a) - k * Math.sin(a)), cy + ry * (Math.sin(a) + k * Math.cos(a))],
      [cx + rx * (Math.cos(b) + k * Math.sin(b)), cy + ry * (Math.sin(b) - k * Math.cos(b))],
      [cx + rx * Math.cos(b), cy + ry * Math.sin(b)],
    ]);
  }
  return out;
}
class Path {
  constructor() {
    this.d = '';
    this.at = [0, 0];
    this.verts = [];
    this.curve = false;
    this.subs = 0;
    this.closed = false;
  }
  M(x, y) {
    this.d += `M${f2(x)} ${f2(y)}`;
    this.at = [x, y];
    this.verts.push(this.at);
    this.subs++;
    return this;
  }
  L(x, y) {
    this.d += `L${f2(x)} ${f2(y)}`;
    this.at = [x, y];
    this.verts.push(this.at);
    return this;
  }
  C(a, b, p) {
    this.d += `C${[...a, ...b, ...p].map(f2).join(' ')}`;
    this.at = p;
    this.verts.push(p);
    this.curve = true;
    return this;
  }
  Q(a, p) {
    const s = this.at;
    return this.C([s[0] + (2 / 3) * (a[0] - s[0]), s[1] + (2 / 3) * (a[1] - s[1])], [p[0] + (2 / 3) * (a[0] - p[0]), p[1] + (2 / 3) * (a[1] - p[1])], p);
  }
  A(rx, ry, st, sw) {
    for (const s of arcSegs(this.at, rx, ry, st, sw)) this.C(...s);
    return this;
  }
  Z() {
    this.d += 'Z';
    this.closed = true;
    return this;
  }
}
const poly = (pts) => {
  const p = new Path();
  pts.forEach(([x, y], i) => (i ? p.L(x, y) : p.M(x, y)));
  return p.Z();
};
function ellipse(w, h, p = new Path(), k = 1) {
  return p.M(w / 2 - (w / 2) * k, h / 2).A((w / 2) * k, (h / 2) * k, 180, 360).Z();
}
// 角ごとの丸み（左上・右上・右下・左下）
function rounded(w, h, [a, b, c, d]) {
  const p = new Path().M(0, a);
  if (a) p.A(a, a, 180, 90);
  p.L(w - b, 0);
  if (b) p.A(b, b, 270, 90);
  p.L(w, h - c);
  if (c) p.A(c, c, 0, 90);
  p.L(d, h);
  if (d) p.A(d, d, 90, 90);
  return p.Z();
}
const snipped = (w, h, [a, b, c, d]) => poly([[a, 0], [w - b, 0], [w, b], [w, h - c], [w - c, h], [d, h], [0, h - d], [0, a]]);
function star(w, h, n, k) {
  const pts = [];
  for (let i = 0; i < 2 * n; i++) {
    const r = i % 2 ? k : 1;
    const t = (Math.PI * i) / n - Math.PI / 2;
    pts.push([w / 2 + (w / 2) * r * Math.cos(t), h / 2 + (h / 2) * r * Math.sin(t)]);
  }
  return poly(pts);
}
// 吹き出しの先を、輪郭の辺から出す
function callout(w, h, tx, ty, r) {
  const x = w / 2 + tx * w;
  const y = h / 2 + ty * h;
  const side = Math.abs(tx) * h * w > Math.abs(ty) * h * w ? (tx < 0 ? 'l' : 'r') : ty < 0 ? 't' : 'b';
  const lo = (len, t) => (t < 0 ? len / 6 : (len * 7) / 12);
  const p = new Path().M(0, r);
  if (r) p.A(r, r, 180, 90);
  if (side === 't') p.L(lo(w, tx), 0).L(x, y).L(lo(w, tx) + w / 4, 0);
  p.L(w - r, 0);
  if (r) p.A(r, r, 270, 90);
  if (side === 'r') p.L(w, lo(h, ty)).L(x, y).L(w, lo(h, ty) + h / 4);
  p.L(w, h - r);
  if (r) p.A(r, r, 0, 90);
  if (side === 'b') p.L(lo(w, tx) + w / 4, h).L(x, y).L(lo(w, tx), h);
  p.L(r, h);
  if (r) p.A(r, r, 90, 90);
  if (side === 'l') p.L(0, lo(h, ty) + h / 4).L(x, y).L(0, lo(h, ty));
  return p.Z();
}
const ALIAS = {
  flowChartProcess: 'rect', flowChartAlternateProcess: 'roundRect', flowChartDecision: 'diamond', flowChartConnector: 'ellipse', flowChartInputOutput: 'parallelogram',
  flowChartPreparation: 'hexagon', flowChartExtract: 'triangle', flowChartOffpageConnector: 'homeDown', flowChartPredefinedProcess: 'rect', flowChartInternalStorage: 'rect', actionButtonBlank: 'rect',
};
// 決まった形（prstGeom）。w・h は pt、av は調整の値（adj1 など → 数。書いていなければ undefined）。知らない形なら null
export function presetPath(name0, w, h, av) {
  const name = ALIAS[name0] || name0;
  const s = Math.min(w, h);
  const A = (k, d) => (av[k] ?? (k === 'adj1' ? av.adj : undefined) ?? d) / 100000;
  const out = (p, inset = [0, 0, 0, 0], extra) => ({ d: [{ d: p.d, fill: true, stroke: true }, ...(extra || [])], inset });
  const all = (r) => [r, r, r, r];
  switch (name) {
    case 'rect': return out(poly([[0, 0], [w, 0], [w, h], [0, h]]));
    case 'roundRect': { const r = Math.min(0.5, A('adj1', 16667)) * s; return out(rounded(w, h, all(r)), all(r * 0.29289)); }
    case 'flowChartTerminator': return out(rounded(w, h, all(s / 2)), all(s * 0.146));
    case 'round1Rect': return out(rounded(w, h, [0, A('adj1', 16667) * s, 0, 0]));
    case 'round2SameRect': { const a = A('adj1', 16667) * s; const b = A('adj2', 0) * s; return out(rounded(w, h, [a, a, b, b])); }
    case 'round2DiagRect': { const a = A('adj1', 16667) * s; const b = A('adj2', 0) * s; return out(rounded(w, h, [a, b, a, b])); }
    case 'snip1Rect': return out(snipped(w, h, [0, A('adj1', 16667) * s, 0, 0]));
    case 'snip2SameRect': { const a = A('adj1', 16667) * s; const b = A('adj2', 0) * s; return out(snipped(w, h, [a, a, b, b])); }
    case 'snip2DiagRect': { const a = A('adj1', 0) * s; const b = A('adj2', 16667) * s; return out(snipped(w, h, [a, b, a, b])); }
    case 'octagon': return out(snipped(w, h, all(A('adj1', 29289) * s)), all((A('adj1', 29289) * s) / 2));
    case 'foldedCorner': { const c = A('adj1', 16667) * s; return out(poly([[0, 0], [w, 0], [w, h - c], [w - c, h], [0, h]]), [0, 0, c, 0], [{ d: poly([[w - c, h], [w - c * 0.8, h - c * 0.8], [w, h - c]]).d, fill: false, stroke: true }]); }
    case 'ellipse': return out(ellipse(w, h), [h * 0.1464, w * 0.1464, h * 0.1464, w * 0.1464]);
    case 'donut': { const t = A('adj1', 25000) * s; const p = ellipse(w, h); p.M(t, h / 2).A(w / 2 - t, h / 2 - t, 180, -360).Z(); return out(p, [h * 0.1464, w * 0.1464, h * 0.1464, w * 0.1464]); }
    case 'triangle': { const x = A('adj1', 50000) * w; return out(poly([[0, h], [x, 0], [w, h]]), [h / 2, (w - x) / 2, 0, x / 2]); }
    case 'rtTriangle': return out(poly([[0, 0], [w, h], [0, h]]), [(h * 7) / 12, (w * 5) / 12, h / 12, w / 12]);
    case 'diamond': return out(poly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]), [h / 4, w / 4, h / 4, w / 4]);
    case 'parallelogram': { const o = Math.min(w, A('adj1', 25000) * s); return out(poly([[0, h], [o, 0], [w, 0], [w - o, h]]), [0, o / 2, 0, o / 2]); }
    case 'trapezoid': { const o = Math.min(w / 2, A('adj1', 25000) * s); return out(poly([[0, h], [o, 0], [w - o, 0], [w, h]]), [h / 6, o / 2, 0, o / 2]); }
    case 'hexagon': { const o = Math.min(w / 2, A('adj1', 25000) * s); return out(poly([[0, h / 2], [o, 0], [w - o, 0], [w, h / 2], [w - o, h], [o, h]]), [h / 8, o / 2, h / 8, o / 2]); }
    case 'pentagon': return out(poly([[w / 2, 0], [w, h * 0.382], [w * 0.809, h], [w * 0.191, h], [0, h * 0.382]]), [h * 0.2, w * 0.19, 0, w * 0.19]);
    case 'homePlate': { const o = Math.min(w, A('adj1', 50000) * s); return out(poly([[0, 0], [w - o, 0], [w, h / 2], [w - o, h], [0, h]]), [0, o / 2, 0, 0]); }
    case 'homeDown': return out(poly([[0, 0], [w, 0], [w, h * 0.8], [w / 2, h], [0, h * 0.8]]), [0, 0, h * 0.2, 0]);
    case 'chevron': { const o = Math.min(w, A('adj1', 50000) * s); return out(poly([[0, 0], [w - o, 0], [w, h / 2], [w - o, h], [0, h], [o, h / 2]]), [0, o, 0, o]); }
    case 'plus': { const o = Math.min(0.5, A('adj1', 25000)) * s; return out(poly([[0, o], [o, o], [o, 0], [w - o, 0], [w - o, o], [w, o], [w, h - o], [w - o, h - o], [w - o, h], [o, h], [o, h - o], [0, h - o]]), all(o)); }
    case 'mathPlus': { const t = (A('adj1', 23520) * s) / 2; const x = w * 0.1326; const y = h * 0.1326; const [cx, cy] = [w / 2, h / 2]; return out(poly([[x, cy - t], [cx - t, cy - t], [cx - t, y], [cx + t, y], [cx + t, cy - t], [w - x, cy - t], [w - x, cy + t], [cx + t, cy + t], [cx + t, h - y], [cx - t, h - y], [cx - t, cy + t], [x, cy + t]])); }
    case 'mathMinus': { const t = (A('adj1', 23520) * h) / 2; const x = w * 0.1326; return out(poly([[x, h / 2 - t], [w - x, h / 2 - t], [w - x, h / 2 + t], [x, h / 2 + t]])); }
    case 'star4': return out(star(w, h, 4, (av.adj ?? 12500) / 50000));
    case 'star5': { const pts = []; for (let i = 0; i < 10; i++) { const r = i % 2 ? (av.adj ?? 19098) / 50000 : 1; const t = (Math.PI * i) / 5 - Math.PI / 2; pts.push([w / 2 + (w / 2) * 1.05146 * r * Math.cos(t), (h / 2) * 1.10557 * (1 + r * Math.sin(t))]); } return out(poly(pts), [h * 0.38, w * 0.31, h * 0.24, w * 0.31]); }
    case 'star6': return out(star(w, h, 6, (av.adj ?? 28868) / 50000));
    case 'star8': return out(star(w, h, 8, (av.adj ?? 37500) / 50000));
    case 'rightArrow': case 'leftArrow': case 'upArrow': case 'downArrow': {
      const up = name === 'upArrow' || name === 'downArrow';
      const [L, T] = up ? [h, w] : [w, h];
      const hd = Math.min(L, A('adj2', 50000) * s);
      const t = (T - Math.min(1, A('adj1', 50000)) * T) / 2;
      const uv = [[0, t], [L - hd, t], [L - hd, 0], [L, T / 2], [L - hd, T], [L - hd, T - t], [0, T - t]];
      const at = { rightArrow: ([u, v]) => [u, v], leftArrow: ([u, v]) => [L - u, v], downArrow: ([u, v]) => [v, u], upArrow: ([u, v]) => [v, L - u] }[name];
      return out(poly(uv.map(at)), up ? [0, t, 0, t] : [t, 0, t, 0]);
    }
    case 'leftRightArrow': case 'upDownArrow': {
      const up = name === 'upDownArrow';
      const [L, T] = up ? [h, w] : [w, h];
      const hd = Math.min(L / 2, A('adj2', 50000) * s);
      const t = (T - Math.min(1, A('adj1', 50000)) * T) / 2;
      const uv = [[0, T / 2], [hd, 0], [hd, t], [L - hd, t], [L - hd, 0], [L, T / 2], [L - hd, T], [L - hd, T - t], [hd, T - t], [hd, T]];
      return out(poly(up ? uv.map(([u, v]) => [v, u]) : uv), up ? [0, t, 0, t] : [t, 0, t, 0]);
    }
    case 'can': case 'flowChartMagneticDisk': {
      const r = name === 'can' ? Math.min(h / 2, (A('adj1', 25000) / 2) * s) : h / 6;
      const body = new Path().M(0, r).A(w / 2, r, 180, -180).L(w, h - r).A(w / 2, r, 0, 180).Z();
      const lid = new Path().M(0, r).A(w / 2, r, 180, 360).Z();
      return out(body, [2 * r, 0, r, 0], [{ d: lid.d, fill: true, stroke: true }]);
    }
    case 'cube': {
      const o = Math.min(1, A('adj1', 25000)) * s;
      return out(poly([[0, o], [o, 0], [w, 0], [w, h - o], [w - o, h], [0, h]]), [o, o, 0, 0], [{ d: new Path().M(0, o).L(w - o, o).L(w - o, h).d + new Path().M(w - o, o).L(w, 0).d, fill: false, stroke: true }]);
    }
    case 'blockArc': {
      const st = (av.adj1 ?? 10800000) / DEG;
      const sw = ((((av.adj2 ?? 0) / DEG - st) % 360) + 360) % 360 || 360;
      const t = Math.min(0.5, A('adj3', 25000)) * s;
      const at = (deg, rx, ry) => [w / 2 + rx * Math.cos((deg * Math.PI) / 180), h / 2 + ry * Math.sin((deg * Math.PI) / 180)];
      const p = new Path().M(...at(st, w / 2, h / 2)).A(w / 2, h / 2, st, sw).L(...at(st + sw, w / 2 - t, h / 2 - t)).A(w / 2 - t, h / 2 - t, st + sw, -sw);
      return out(p.Z());
    }
    case 'arc': case 'pie': case 'chord': {
      const st = (av.adj1 ?? (name === 'arc' ? 16200000 : 0)) / DEG;
      const en = (av.adj2 ?? (name === 'arc' ? 0 : 16200000)) / DEG;
      const sw = (((en - st) % 360) + 360) % 360 || 360;
      const el = (deg) => { const t = (deg * Math.PI) / 180; return (Math.atan2(w * Math.sin(t), h * Math.cos(t)) * 180) / Math.PI; }; // 見た目の角度 → 楕円の角度
      const a = el(st);
      let b = el(st + sw) - a;
      while (b <= 0) b += 360;
      const t = (a * Math.PI) / 180;
      const p = new Path().M(w / 2 + (w / 2) * Math.cos(t), h / 2 + (h / 2) * Math.sin(t)).A(w / 2, h / 2, a, b);
      if (name === 'arc') return { d: [{ d: p.d, fill: false, stroke: true }], inset: [0, 0, 0, 0] };
      if (name === 'pie') p.L(w / 2, h / 2);
      return out(p.Z());
    }
    case 'leftBracket': case 'rightBracket': case 'bracketPair': {
      const r = Math.min(0.5, A('adj1', name === 'bracketPair' ? 16667 : 8333)) * s;
      const rx = name === 'bracketPair' ? r : w;
      let d = '';
      if (name !== 'rightBracket') d += new Path().M(rx, h).A(rx, r, 90, 90).L(0, r).A(rx, r, 180, 90).d;
      if (name !== 'leftBracket') d += new Path().M(w - rx, 0).A(rx, r, 270, 90).L(w, h - r).A(rx, r, 0, 90).d;
      return { d: [{ d, fill: false, stroke: true }], inset: name === 'bracketPair' ? all(r * 0.29289) : [0, 0, 0, 0] };
    }
    case 'leftBrace': case 'rightBrace': case 'bracePair': {
      const pair = name === 'bracePair';
      const r = Math.min(0.25, A('adj1', 8333)) * s;
      const mid = pair ? h / 2 : A('adj2', 50000) * h;
      const rx = pair ? r : w / 2;
      const half = (x0, dir) => {
        const X = (v) => x0 + dir * v;
        const p = new Path().M(X(2 * rx), h);
        p.Q([X(rx), h], [X(rx), h - r]).L(X(rx), mid + r).Q([X(rx), mid], [X(0), mid]).Q([X(rx), mid], [X(rx), mid - r]).L(X(rx), r).Q([X(rx), 0], [X(2 * rx), 0]);
        return p.d;
      };
      return { d: [{ d: (name !== 'rightBrace' ? half(0, 1) : '') + (name !== 'leftBrace' ? half(w, -1) : ''), fill: false, stroke: true }], inset: pair ? [r, 2 * r, r, 2 * r] : [0, 0, 0, 0] };
    }
    case 'wedgeRectCallout': return out(callout(w, h, A('adj1', -20833), A('adj2', 62500), 0));
    case 'wedgeRoundRectCallout': return out(callout(w, h, A('adj1', -20833), A('adj2', 62500), A('adj3', 16667) * s));
    case 'wedgeEllipseCallout': {
      const tx = A('adj1', -20833) * w;
      const ty = A('adj2', 62500) * h;
      const t = Math.atan2(ty * w, tx * h);
      const p = new Path().M(w / 2 + tx, h / 2 + ty);
      const a = t + 0.19;
      p.L(w / 2 + (w / 2) * Math.cos(a), h / 2 + (h / 2) * Math.sin(a)).A(w / 2, h / 2, (a * 180) / Math.PI, 360 - (0.38 * 180) / Math.PI);
      return out(p.Z(), [h * 0.1464, w * 0.1464, h * 0.1464, w * 0.1464]);
    }
    case 'heart': {
      const p = new Path().M(w / 2, h / 4);
      p.C([(w * 17) / 24, -h / 3], [w * 1.4, h / 4], [w / 2, h]).C([-w * 0.4, h / 4], [(w * 7) / 24, -h / 3], [w / 2, h / 4]);
      return out(p.Z(), [h / 4, w / 6, h / 3, w / 6]);
    }
    default: return null;
  }
}

// 式（gdLst の fmla）を順に計算する
function guides(el, w, h, vars) {
  const s = Math.min(w, h);
  Object.assign(vars, {
    w, h, l: 0, t: 0, r: w, b: h, hc: w / 2, vc: h / 2, ss: s, ls: Math.max(w, h),
    cd2: 180 * DEG, cd4: 90 * DEG, cd8: 45 * DEG, '3cd4': 270 * DEG, '3cd8': 135 * DEG, '5cd8': 225 * DEG, '7cd8': 315 * DEG,
  });
  for (const n of [2, 3, 4, 5, 6, 8, 10, 12, 16, 32]) Object.assign(vars, { [`wd${n}`]: w / n, [`hd${n}`]: h / n, [`ssd${n}`]: s / n });
  const V = (x) => (x in vars ? vars[x] : num(x));
  const R = (a) => ((a / DEG) * Math.PI) / 180;
  for (const g of [...kids(kid(el, 'avLst'), 'gd'), ...kids(kid(el, 'gdLst'), 'gd')]) {
    const [op, ...rest] = String(g.a.fmla || '').trim().split(/\s+/);
    const [x, y, z] = rest.map(V);
    const f = {
      val: () => x, '*/': () => (x * y) / z, '+-': () => x + y - z, '+/': () => (x + y) / z, '?:': () => (x > 0 ? y : z), abs: () => Math.abs(x), max: () => Math.max(x, y), min: () => Math.min(x, y),
      mod: () => Math.hypot(x, y, z), pin: () => (y < x ? x : y > z ? z : y), sqrt: () => Math.sqrt(x), sin: () => x * Math.sin(R(y)), cos: () => x * Math.cos(R(y)), tan: () => x * Math.tan(R(y)),
      at2: () => ((Math.atan2(y, x) * 180) / Math.PI) * DEG, cat2: () => x * Math.cos(Math.atan2(z, y)), sat2: () => x * Math.sin(Math.atan2(z, y)),
    }[op];
    const v = f ? f() : 0;
    vars[g.a.name] = Number.isFinite(v) ? v : 0;
  }
  return V;
}
// 自由な形（custGeom）。w・h は pt、ew・eh は同じ大きさの EMU（式の中の数は EMU で書かれている）
export function customPath(el, w, h, ew, eh) {
  const V = guides(el, ew, eh, {});
  const d = [];
  const paths = [];
  for (const pe of kids(kid(el, 'pathLst'), 'path')) {
    // path に w・h があれば、その座標を図形の大きさに合わせて伸ばす
    const kx = w / (num(pe.a.w) || ew || 1);
    const ky = h / (num(pe.a.h) || eh || 1);
    const p = new Path();
    const P = (pt) => [V(pt.a.x) * kx, V(pt.a.y) * ky];
    for (const c of pe.c) {
      const pts = kids(c, 'pt').map(P);
      if (c.n === 'moveTo') p.M(...pts[0]);
      else if (c.n === 'lnTo') p.L(...pts[0]);
      else if (c.n === 'cubicBezTo' && pts.length === 3) p.C(...pts);
      else if (c.n === 'quadBezTo' && pts.length === 2) p.Q(...pts);
      else if (c.n === 'arcTo') p.A(V(c.a.wR) * kx, V(c.a.hR) * ky, V(c.a.stAng) / DEG, V(c.a.swAng) / DEG);
      else if (c.n === 'close') p.Z();
    }
    paths.push(p);
    d.push({ d: p.d, fill: pe.a.fill !== 'none', stroke: pe.a.stroke !== '0' && pe.a.stroke !== 'false' });
  }
  const one = paths.length === 1 && paths[0].subs === 1 && !paths[0].closed ? paths[0] : null;
  return { d, inset: [0, 0, 0, 0], ...(one && one.verts.length > 1 ? { open: true, verts: one.verts, curve: one.curve } : {}) };
}

// コネクタの折れ線・曲線の点（w・h の中の位置）。コネクタでなければ null
export function connectorPts(name, w, h, av) {
  const a = (k, d = 50000) => (av[k] ?? d) / 100000;
  if (name === 'line' || name === 'straightConnector1') return { pts: [[0, 0], [w, h]] };
  if (name === 'lineInv') return { pts: [[0, h], [w, 0]] };
  if (name === 'bentConnector2') return { pts: [[0, 0], [w, 0], [w, h]] };
  if (name === 'curvedConnector2') return { pts: [[0, 0], [w * 0.6875, h * 0.3125], [w, h]], curve: true };
  const n = /^(bent|curved)Connector([345])$/.exec(name);
  if (!n) return null;
  const x1 = a('adj1') * w;
  const y2 = a('adj2') * h;
  const x3 = a('adj3') * w;
  const pts = n[2] === '3' ? [[0, 0], [x1, 0], [x1, h], [w, h]] : n[2] === '4' ? [[0, 0], [x1, 0], [x1, y2], [w, y2], [w, h]] : [[0, 0], [x1, 0], [x1, y2], [x3, y2], [x3, h], [w, h]];
  if (n[1] === 'bent') return { pts };
  // 曲線のコネクタは、折れ線の辺の真ん中を通る滑らかな線にする
  const mid = pts.slice(1, -2).map((p, i) => [(p[0] + pts[i + 2][0]) / 2, (p[1] + pts[i + 2][1]) / 2]);
  return { pts: [pts[0], ...mid, pts[pts.length - 1]], curve: true };
}
