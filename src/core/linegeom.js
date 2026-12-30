// 線（矢印・直線・曲線）の形の計算。プレビュー（html.js）、PPTX（pptx.js）、画面の操作（web/app.js）で共通に使う。
// 点は [x, y]。曲線は、点を通る滑らかな線（Catmull-Rom を 3 次ベジェに直したもの。PowerPoint の「曲線」に近い）

const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

// 点の列 → 区間ごとの 3 次ベジェ [p0, c1, c2, p3] の列。直線は、制御点を線の上に置いたベジェにする
export function lineSegs(pts, curve) {
  const n = pts.length;
  const segs = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[i];
    const p3 = pts[i + 1];
    if (!curve || n < 3) {
      segs.push([p0, lerp(p0, p3, 1 / 3), lerp(p0, p3, 2 / 3), p3]);
      continue;
    }
    const pm = pts[i - 1] || p0;
    const pp = pts[i + 2] || p3;
    segs.push([p0, [p0[0] + (p3[0] - pm[0]) / 6, p0[1] + (p3[1] - pm[1]) / 6], [p3[0] - (pp[0] - p0[0]) / 6, p3[1] - (pp[1] - p0[1]) / 6], p3]);
  }
  return segs;
}

export function bezAt(s, t) {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return [a * s[0][0] + b * s[1][0] + c * s[2][0] + d * s[3][0], a * s[0][1] + b * s[1][1] + c * s[2][1] + d * s[3][1]];
}

// ベジェを t で 2 つに分けた前半
function bezHead(s, t) {
  const p01 = lerp(s[0], s[1], t);
  const p12 = lerp(s[1], s[2], t);
  const p23 = lerp(s[2], s[3], t);
  const p012 = lerp(p01, p12, t);
  const p123 = lerp(p12, p23, t);
  return [s[0], p01, p012, lerp(p012, p123, t)];
}
const rev = (s) => [s[3], s[2], s[1], s[0]];

// 線をなぞる折れ線（当たり判定・範囲の計算に使う）
export function samplePts(pts, curve, k = 16) {
  if (!curve || pts.length < 3) return pts.slice();
  const out = [pts[0]];
  for (const s of lineSegs(pts, true)) for (let j = 1; j <= k; j++) out.push(bezAt(s, j / k));
  return out;
}

export function polyLen(ps) {
  let L = 0;
  for (let i = 1; i < ps.length; i++) L += Math.hypot(ps[i][0] - ps[i - 1][0], ps[i][1] - ps[i - 1][1]);
  return L;
}

// 点線の、線の部分の長さ（太さの倍数）。間隔は dash（pt）で決める
export const DASH_LEN = 3;
// SVG の stroke-dasharray。wu：太さ、dashU：間隔（どちらも同じ単位）
export const dashArray = (wu, dashU) => `${+(wu * DASH_LEN).toFixed(5)} ${+dashU.toFixed(5)}`;

// 矢じりの大きさ（PowerPoint の小・中・大）。長さ・幅とも、線の太さの倍数
export const HEAD_SIZE = { sm: 2, med: 3, lg: 5 };

// 端の区間を、端から距離 d だけ短くする（矢じりの下に線がはみ出さないように）
function trimEnd(s, d) {
  const end = s[3];
  const dist = (t) => Math.hypot(bezAt(s, t)[0] - end[0], bezAt(s, t)[1] - end[1]);
  if (dist(0) <= d) return null;
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 30; k++) {
    const m = (lo + hi) / 2;
    if (dist(m) > d) lo = m;
    else hi = m;
  }
  return bezHead(s, lo);
}

// 線の形：描く区間（矢じりの分を短くしたもの）と、矢じりの三角。e は { pts, curve, wu, head, headSize }
export function lineGeom(e) {
  const pts = e.pts;
  let segs = lineSegs(pts, e.curve);
  const wu = e.wu;
  const L = polyLen(samplePts(pts, e.curve));
  const f = HEAD_SIZE[e.headSize] || HEAD_SIZE.med;
  const hl = Math.min(wu * f, L / (e.head === 'both' ? 2 : 1));
  const hw = wu * f / 2;
  const tri = (tip, from) => {
    let dx = tip[0] - from[0];
    let dy = tip[1] - from[1];
    const l = Math.hypot(dx, dy) || 1e-9;
    dx /= l;
    dy /= l;
    return [tip, [tip[0] - dx * hl - dy * hw, tip[1] - dy * hl + dx * hw], [tip[0] - dx * hl + dy * hw, tip[1] - dy * hl - dx * hw]];
  };
  // 端での向き：端に向かう制御点から端へ（制御点が端と重なるときは、区間のもう一方の端から）
  const dirFrom = (s) => (Math.hypot(s[2][0] - s[3][0], s[2][1] - s[3][1]) > 1e-9 ? s[2] : s[0]);
  const heads = [];
  if (e.head === 'end' || e.head === 'both') {
    const s = segs[segs.length - 1];
    heads.push(tri(s[3], dirFrom(s)));
    const t = trimEnd(s, hl * 0.9);
    segs = t ? [...segs.slice(0, -1), t] : segs.slice(0, -1);
  }
  if ((e.head === 'start' || e.head === 'both') && segs.length) {
    const s = rev(segs[0]);
    heads.push(tri(s[3], dirFrom(s)));
    const t = trimEnd(s, hl * 0.9);
    segs = t ? [rev(t), ...segs.slice(1)] : segs.slice(1);
  }
  return { segs, heads };
}

// SVG の path の d
export function segsPath(segs, f = (v) => v) {
  if (!segs.length) return '';
  let d = `M${f(segs[0][0][0])} ${f(segs[0][0][1])}`;
  for (const s of segs) d += ` C${f(s[1][0])} ${f(s[1][1])} ${f(s[2][0])} ${f(s[2][1])} ${f(s[3][0])} ${f(s[3][1])}`;
  return d;
}

// 点の列を、中心 c のまわりに a ラジアン回す
export function rotatePts(pts, c, a) {
  const cs = Math.cos(a);
  const sn = Math.sin(a);
  return pts.map(([x, y]) => [c[0] + (x - c[0]) * cs - (y - c[1]) * sn, c[1] + (x - c[0]) * sn + (y - c[1]) * cs]);
}

// 線の範囲（曲線はなぞった点で測る）
export function ptsBounds(pts, curve) {
  const s = samplePts(pts, curve);
  const xs = s.map((p) => p[0]);
  const ys = s.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

// 点 p から線までの距離
export function distToLine(p, pts, curve) {
  const s = samplePts(pts, curve);
  let best = Infinity;
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1];
    const b = s[i];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
    best = Math.min(best, Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy)));
  }
  return best;
}

// ---- 図形（四角・ブロック矢印）。geom：{ kind: 'rect' | 'arrow', dir: 'right' | 'left' | 'up' | 'down', head: 矢じりの長さ, shaft: 軸の幅 }
// ブロック矢印の形は、軸の端（矢じりの反対側）から先へ向かう長さ u と、それに直角な位置 v で考える
export const SHAPE_DIRS = ['right', 'left', 'up', 'down'];
export const shapeUpright = (dir) => dir === 'up' || dir === 'down';
// 枠 r の中の長さ（u の向き）と幅（v の向き）
export const shapeSpan = (r, dir) => (shapeUpright(dir) ? { L: r.h, T: r.w } : { L: r.w, T: r.h });
export function shapeFromUV(r, dir, u, v) {
  if (dir === 'left') return [r.x + r.w - u, r.y + v];
  if (dir === 'down') return [r.x + v, r.y + u];
  if (dir === 'up') return [r.x + v, r.y + r.h - u];
  return [r.x + u, r.y + v];
}
export function shapeToUV(r, dir, x, y) {
  if (dir === 'left') return [r.x + r.w - x, y - r.y];
  if (dir === 'down') return [y - r.y, x - r.x];
  if (dir === 'up') return [r.y + r.h - y, x - r.x];
  return [x - r.x, y - r.y];
}
// 矢じりは長さを、軸は幅を超えない。書いていなければ、矢じりは短い辺の半分、軸は幅の半分（PowerPoint の既定と同じ）
export function shapeGeom(kind, dir, r, head, shaft) {
  if (kind !== 'arrow') return { kind: 'rect' };
  const d = SHAPE_DIRS.includes(dir) ? dir : 'right';
  const { L, T } = shapeSpan(r, d);
  const fit = (v, dflt, max) => Math.max(0, Math.min(Number.isFinite(v) ? v : dflt, max));
  return { kind, dir: d, head: fit(head, Math.min(L, T) / 2, L), shaft: fit(shaft, T / 2, T) };
}
// 図形の頂点（回す前）
export function shapePts(r, g) {
  if (g.kind !== 'arrow') return [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
  const { L, T } = shapeSpan(r, g.dir);
  const a = L - g.head;
  const s0 = (T - g.shaft) / 2;
  const s1 = (T + g.shaft) / 2;
  const uv = a < 1e-6 ? [[0, 0], [L, T / 2], [0, T]] : [[0, s0], [a, s0], [a, 0], [L, T / 2], [a, T], [a, s1], [0, s1]];
  return uv.map(([u, v]) => shapeFromUV(r, g.dir, u, v));
}
