// 図形（ブロック矢印・四角）の操作：ドラッグで描く、選んだ図形のつまみ、形・大きさの変更。
// 選んだ図形（1 つだけ選んでいるとき）の、押した所ごとの動き：
//   角 … 縦と横を自由に変える。Shift を押しながらだと縦横比を保つ（反対の角は動かない）
//   四角の辺 … その辺だけを動かす
//   ブロック矢印の軸の両側 … 軸の幅を、真ん中から対称に変える
//   ブロック矢印の先端のつまみ・矢じり … ドラッグで全体の長さを変える（軸の端は動かない。軸の長さが 0 になると三角だけになる）。
//     クリックすると矢じりの形のつまみが出て、矢じりの長さと幅を変えられる
//   ブロック矢印の軸の端 … 先端を動かさずに、全体の長さを変える
//   そのほかの内側 … 図形を動かす
// 回した図形では、回す前の向きに直した位置で考え、書き込むときに真ん中の位置を回して戻す
import { SHAPE_LABEL } from '../src/core/layout.js';
import { shapePts, shapeGeom, shapeSpan, shapeUpright, shapeFromUV, shapeToUV, distToLine, rotatePts } from '../src/core/linegeom.js';
import { S, $, curSlide, findBox, status } from './state.js';
import { canvasPoint } from './preview.js';
import { pxToUnit, unrot, freeAt, showGhost, normRect, addFree } from './canvas-ops.js';
import { round2, editMany } from './history-split.js';
import { shapeNext } from './last-style.js';

export const isShape = (b) => b?.kind === 'shape';
// 線の道具（S.tool が 'arrow'）で選んでいる種類のうち、図形のもの → 図形の種類。線なら null
export const shapeTool = () => ({ blockArrow: 'arrow', rect: 'rect' })[S.lineKind] || null;

const center = (r) => [r.x + r.w / 2, r.y + r.h / 2];
const MIN_PX = 6; // 画面の上での、いちばん小さい大きさ
const rad = (deg) => ((deg || 0) * Math.PI) / 180;

function inPoly(pts, x, y) {
  let on = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[j];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) on = !on;
  }
  return on;
}
const filled = (b) => !!b.node?.fill && b.node.fill !== 'none';
// 点が図形に当たっているか。塗りのある図形は形の中、塗りの無い図形は線の近くだけ（中のものを選べるように）
export function shapeHit(b, x, y) {
  const u = unrot(b, { x, y });
  const pts = shapePts(b.rect, b.geom);
  if (filled(b) && inPoly(pts, u.x, u.y)) return true;
  return distToLine([u.x, u.y], [...pts, pts[0]]) <= pxToUnit(4);
}
// 矩形選択で使う、見えている頂点と、点が塗りの中にあるか
export function shapeOutline(b) {
  const pts = rotatePts(shapePts(b.rect, b.geom), center(b.rect), rad(b.rotate));
  return { pts, has: (x, y) => filled(b) && inPoly(pts, x, y) };
}

// ---- 描く
// p0 から p までのドラッグで描く図形。ブロック矢印は、長く引いた向き（左右か上下）を向く。Shift で縦と横を同じ長さにする
export function drawnShape(kind, p0, p, shift) {
  let dx = p.x - p0.x;
  let dy = p.y - p0.y;
  const dir = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : dy < 0 ? 'up' : 'down';
  if (shift) {
    const m = Math.max(Math.abs(dx), Math.abs(dy));
    dx = (dx < 0 ? -1 : 1) * m;
    dy = (dy < 0 ? -1 : 1) * m;
  }
  const m = pxToUnit(MIN_PX);
  const r = normRect(p0, { x: p0.x + dx, y: p0.y + dy });
  const rect = { x: r.x, y: r.y, w: Math.max(m, r.w), h: Math.max(m, r.h) };
  return { rect, geom: shapeGeom(kind, dir, rect) };
}
export const ghostShape = ({ rect, geom }, rot = 0) => showGhost({ poly: rotatePts(shapePts(rect, geom), center(rect), rad(rot)) });
const placePairs = (r, g) => [
  ['x', round2(r.x)], ['y', round2(r.y)], ['w', round2(r.w)], ['h', round2(r.h)],
  ...(g.kind === 'arrow' ? [['head', round2(g.head)], ['shaft', round2(g.shaft)]] : []),
];
// 図形を足して選ぶ。ドラッグせずに押しただけなら（p が null）、決まった大きさで置く
export function addShape(kind, p0, p, shift) {
  const u = Math.min(S.layout.width, S.layout.height);
  const { rect, geom } = drawnShape(kind, p0, p || { x: p0.x + u * (kind === 'arrow' ? 0.3 : 0.2), y: p0.y + u * 0.15 }, !!p && shift);
  S.shapeEdit = null;
  return addFree({ shape: kind, ...(kind === 'arrow' ? { dir: geom.dir } : {}), ...Object.fromEntries(placePairs(rect, geom)), ...shapeNext() });
}

// ---- つまみ
const soleShape = () => {
  if (S.layer !== 'main' || S.tool || S.dragSel || (S.sel || []).length !== 1 || (S.sbSel || []).length) return null;
  const b = findBox(S.sel[0]);
  return isShape(b) && b.src ? b : null;
};
const cornersOf = (r) => ({ nw: [r.x, r.y], ne: [r.x + r.w, r.y], sw: [r.x, r.y + r.h], se: [r.x + r.w, r.y + r.h] });
const editing = (b) => S.shapeEdit === b.path && b.geom.kind === 'arrow';
// 矢じりの両側の角（矢じりの形のつまみ）
const wingsOf = (b) => {
  const { L, T } = shapeSpan(b.rect, b.geom.dir);
  return [0, T].map((v) => shapeFromUV(b.rect, b.geom.dir, L - b.geom.head, v));
};
// 点が、ブロック矢印の矢じりの中か
export function onHead(b, p) {
  if (!isShape(b) || b.geom.kind !== 'arrow') return false;
  const u = unrot(b, p);
  const [a] = shapeToUV(b.rect, b.geom.dir, u.x, u.y);
  return a >= shapeSpan(b.rect, b.geom.dir).L - b.geom.head && inPoly(shapePts(b.rect, b.geom), u.x, u.y);
}
// 四角の辺の近くなら、その辺（n・s・w・e）。小さい四角でも真ん中をつかんで動かせるよう、内側の帯は大きさの 1/4 まで
function edgeAt(r, u, out) {
  if (u.x < r.x - out || u.x > r.x + r.w + out || u.y < r.y - out || u.y > r.y + r.h + out) return null;
  const inX = Math.min(out, r.w / 4);
  const inY = Math.min(out, r.h / 4);
  if (u.y <= r.y + inY) return 'n';
  if (u.y >= r.y + r.h - inY) return 's';
  if (u.x <= r.x + inX) return 'w';
  return u.x >= r.x + r.w - inX ? 'e' : null;
}
// 選んだ図形の、押した所。{ box, zone: 'corner' | 'edge' | 'shaft' | 'wing' | 'length' | 'tail' | 'move', k } か null
export function shapeZoneAt(e) {
  const b = soleShape();
  if (!b || !S.view || e.metaKey || e.ctrlKey) return null;
  const p = canvasPoint(e);
  const u = unrot(b, p);
  const r = b.rect;
  const g = b.geom;
  const near = (q) => Math.hypot(u.x - q[0], u.y - q[1]) <= pxToUnit(8);
  if (editing(b)) {
    const i = wingsOf(b).findIndex(near);
    if (i >= 0) return { box: b, zone: 'wing', k: i };
  }
  for (const [k, q] of Object.entries(cornersOf(r))) if (near(q)) return { box: b, zone: 'corner', k };
  const out = pxToUnit(5);
  if (g.kind === 'rect') {
    const k = edgeAt(r, u, out);
    if (k) return { box: b, zone: 'edge', k };
  } else {
    const { L, T } = shapeSpan(r, g.dir);
    const [a, v] = shapeToUV(r, g.dir, u.x, u.y);
    if (near(shapeFromUV(r, g.dir, L, T / 2))) return { box: b, zone: 'length' }; // 先端のつまみ
    if (a >= -out && a <= Math.min(out, L / 6) && Math.abs(v - T / 2) <= g.shaft / 2) return { box: b, zone: 'tail' };
    const d = Math.abs(v - T / 2) - g.shaft / 2; // 軸の側面から外へ出た量
    if (a >= 0 && a < L - g.head && d <= out && d >= -Math.min(out, g.shaft / 6)) return { box: b, zone: 'shaft', k: v < T / 2 ? 0 : 1 };
  }
  // 中を押したとき。上に別の自由な位置の要素が重なっていれば、そちらを優先する
  if (!inPoly(shapePts(r, g), u.x, u.y)) return null;
  const bs = curSlide().boxes;
  const top = freeAt(curSlide(), p.x, p.y);
  if (top && bs.indexOf(top) > bs.indexOf(b)) return null;
  return { box: b, zone: onHead(b, p) ? 'length' : 'move' };
}
// 押した所のカーソル（回した向きに合わせる）
export function shapeCursor(z) {
  if (!z) return '';
  if (z.zone === 'move') return 'move';
  if (z.zone === 'wing') return 'crosshair';
  let base;
  if (z.zone === 'corner') base = z.k === 'nw' || z.k === 'se' ? 45 : 135;
  else if (z.zone === 'edge') base = z.k === 'n' || z.k === 's' ? 90 : 0;
  else base = shapeUpright(z.box.geom.dir) === (z.zone !== 'shaft') ? 90 : 0;
  const a = (((base + (z.box.rotate || 0)) % 180) + 180) % 180;
  return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][Math.round(a / 45) % 4];
}
export const startShape = (z, e) => ({ ...z, r0: { ...z.box.rect }, g0: { ...z.box.geom }, p0: unrot(z.box, canvasPoint(e)), now: null });

// つまみを p（回す前の向きに直した位置）まで動かしたときの形。keep：角で縦横比を保つ
function reshaped(d, p, keep) {
  const { r0, g0, p0, zone, k } = d;
  const dx = p.x - p0.x;
  const dy = p.y - p0.y;
  const m = pxToUnit(MIN_PX);
  if (zone === 'corner') {
    const sx = k.includes('w') ? -1 : 1;
    const sy = k.includes('n') ? -1 : 1;
    let w = Math.max(Math.min(m, r0.w), r0.w + sx * dx);
    let h = Math.max(Math.min(m, r0.h), r0.h + sy * dy);
    if (keep) {
      const f = Math.max(Math.min(1, m / Math.min(r0.w, r0.h)), 1 + (sx * dx * r0.w + sy * dy * r0.h) / (r0.w * r0.w + r0.h * r0.h));
      w = r0.w * f;
      h = r0.h * f;
    }
    const rect = { x: sx < 0 ? r0.x + r0.w - w : r0.x, y: sy < 0 ? r0.y + r0.h - h : r0.y, w, h };
    if (g0.kind !== 'arrow') return { rect, geom: g0 };
    // 軸の幅は全体の幅に、矢じりの長さは短い辺に合わせて変える（PowerPoint と同じ）
    const now = shapeSpan(rect, g0.dir);
    const head = Math.min(now.L, (g0.head * Math.min(w, h)) / Math.min(r0.w, r0.h));
    return { rect, geom: { ...g0, head, shaft: (g0.shaft * now.T) / shapeSpan(r0, g0.dir).T } };
  }
  if (zone === 'edge') {
    const r = { ...r0 };
    if (k === 'n' || k === 's') r.h = Math.max(Math.min(m, r0.h), r0.h + (k === 'n' ? -dy : dy));
    else r.w = Math.max(Math.min(m, r0.w), r0.w + (k === 'w' ? -dx : dx));
    if (k === 'n') r.y = r0.y + r0.h - r.h;
    if (k === 'w') r.x = r0.x + r0.w - r.w;
    return { rect: r, geom: g0 };
  }
  const { L, T } = shapeSpan(r0, g0.dir);
  const [u0, v0] = shapeToUV(r0, g0.dir, p0.x, p0.y);
  const [u1, v1] = shapeToUV(r0, g0.dir, p.x, p.y);
  const du = u1 - u0;
  const dT = (k ? 1 : -1) * (v1 - v0) * 2; // 両側を対称に動かすので 2 倍
  if (zone === 'shaft') return { rect: r0, geom: { ...g0, shaft: Math.max(Math.min(m / 2, g0.shaft), Math.min(T, g0.shaft + dT)) } };
  if (zone === 'tail') {
    const a = shapeFromUV(r0, g0.dir, Math.min(L - g0.head, du), 0);
    const b = shapeFromUV(r0, g0.dir, L, T);
    return { rect: normRect({ x: a[0], y: a[1] }, { x: b[0], y: b[1] }), geom: g0 };
  }
  const L1 = zone === 'length' ? Math.max(g0.head, L + du) : L;
  const T1 = zone === 'wing' ? Math.max(g0.shaft, Math.min(m, T), T + dT) : T;
  const head = zone === 'wing' ? Math.max(Math.min(m, g0.head), Math.min(L, g0.head - du)) : g0.head;
  const a = shapeFromUV(r0, g0.dir, 0, (T - T1) / 2);
  const b = shapeFromUV(r0, g0.dir, L1, (T + T1) / 2);
  return { rect: normRect({ x: a[0], y: a[1] }, { x: b[0], y: b[1] }), geom: { ...g0, head } };
}
export function moveShape(d, e) {
  const n = reshaped(d, unrot(d.box, canvasPoint(e)), e.shiftKey);
  // 真ん中が動いた分を、図形の角度だけ回して、スライドの上の位置に直す
  const [[cx, cy]] = rotatePts([center(n.rect)], center(d.r0), rad(d.box.rotate));
  d.now = { rect: { ...n.rect, x: cx - n.rect.w / 2, y: cy - n.rect.h / 2 }, geom: n.geom };
  ghostShape(d.now, d.box.rotate || 0);
  status(`${SHAPE_LABEL[n.geom.kind]}　${round2(n.rect.w)} × ${round2(n.rect.h)} ${S.layout.unit}`);
}
export const commitShape = (d) => editMany(d.box, placePairs(d.now.rect, d.now.geom));

// 選んだ図形のつまみを描く。白い四角＝角・辺・矢印の先端と軸の端（長さ）・軸の両側（幅）、黄色い丸＝矢じりの形
export function drawShapeHandles() {
  const sec = $('#frame').contentDocument?.querySelector('section.slide');
  if (!sec) return;
  let el = sec.querySelector('svg.shh');
  const b = soleShape();
  if (!b) return void el?.remove();
  if (!el) {
    el = sec.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
    el.setAttribute('class', 'shh');
    sec.append(el);
  }
  el.setAttribute('viewBox', `0 0 ${S.layout.width} ${S.layout.height}`);
  Object.assign(el.style, { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none', zIndex: 13 });
  const sw = pxToUnit(1.5);
  const sq = ([x, y], px) => {
    const z = pxToUnit(px);
    return `<rect x="${x - z / 2}" y="${y - z / 2}" width="${z}" height="${z}" fill="#fff" stroke="#2563eb" stroke-width="${sw}"/>`;
  };
  const r = b.rect;
  const g = b.geom;
  const [cx, cy] = center(r);
  const mids = [];
  if (g.kind === 'rect') {
    // 小さい四角では、角のつまみと重なる辺のつまみは描かない（辺そのものは動かせる）
    if (r.w > pxToUnit(30)) mids.push([cx, r.y], [cx, r.y + r.h]);
    if (r.h > pxToUnit(30)) mids.push([r.x, cy], [r.x + r.w, cy]);
  } else {
    const { L, T } = shapeSpan(r, g.dir);
    mids.push(shapeFromUV(r, g.dir, L, T / 2), shapeFromUV(r, g.dir, 0, T / 2)); // 先端と軸の端：長さ
    if (L - g.head > pxToUnit(30)) for (const s of [-1, 1]) mids.push(shapeFromUV(r, g.dir, (L - g.head) / 2, T / 2 + (s * g.shaft) / 2));
  }
  const dot = ([x, y]) => `<circle cx="${x}" cy="${y}" r="${pxToUnit(5.5)}" fill="#facc15" stroke="#92400e" stroke-width="${sw}"/>`;
  const marks = [...Object.values(cornersOf(r)).map((q) => sq(q, 9)), ...mids.map((q) => sq(q, 7)), ...(editing(b) ? wingsOf(b).map(dot) : [])];
  el.innerHTML = `<g transform="rotate(${b.rotate || 0} ${cx} ${cy})">${marks.join('')}</g>`;
}
