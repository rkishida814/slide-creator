// グラフ（graph-app の YAML）の縦軸・横軸の位置を、ドラッグで動かす。
//
// 位置は、ボックスの graph_axis に書く（どれも長さ）：
//   left   … 画像の領域（image_padding の内側）の左端から、縦軸の線まで
//   bottom … 画像の領域の下端から、横軸の線まで
//   left_out・bottom_out … 図を image_padding の中へ広げる長さ。graph-app は、軸の数字や軸名が切れる所までは
//                          余白を狭めないので、軸をそれより外側へ動かすときは、図を余白の中へ広げる
// 同じ線にそろっているグラフ（同じ組で、画像の領域の左端・下端が同じもの）は、いっしょに動かし、同じ位置を書く。
// 図として固定したグラフは、位置を書くだけで絵は動かない（固定を外すと、書いた位置で描き直す）
import { convert, imagePadding, parseBox, toUnit, graphOut } from '../src/core/units.js';
import { isGraphSrc } from './graph.js';
import { detectAxes } from './axis-detect.js';
import { setProp } from './edit.js';
import { $, S, curSlide, findBox, status, graphKey } from './state.js';
import { canvasPoint } from './preview.js';
import { pickAt } from './layers-export.js';
import { edFocused } from './inline-support.js';
import { pxToUnit } from './canvas-ops.js';
import { fileChanged } from './history-split.js';

const SIDES = {
  l: { key: 'left', out: 'left_out', name: '縦軸' },
  b: { key: 'bottom', out: 'bottom_out', name: '横軸' },
};
const unit = () => S.layout.unit;
const len = (v) => `${Math.round(v * 100) / 100}${unit()}`;

// 描いてあるグラフの、画面での形。図・軸の線・プロットの右端と上端の位置（キャンバスの単位）。分からなければ null
function geomOf(b) {
  const src = String(b?.node?.image ?? '');
  if (!b?.src || !isGraphSrc(src) || b.rotate) return null;
  const e = curSlide()?.elements.find((x) => x.path === b.path && x.type === 'image');
  const r = S.graphs.get(graphKey(src, b.path));
  if (!e || !r) return null;
  let m; // 余白の割合（図の幅・高さに対する）
  if (r.fixed) {
    const fm = b.node.graph_fixed_margins;
    const pw = b.node.graph_fixed_plot_w;
    if (Array.isArray(fm) && fm.length === 4 && pw != null) {
      const [l, rt, t, bt] = fm.map((v) => toUnit(v, unit()));
      const fw = l + rt + toUnit(pw, unit());
      const fh = (fw * r.h) / r.w;
      m = { l: l / fw, r: rt / fw, t: t / fh, b: bt / fh };
    } else m = seenAxes(r.url); // 固定したときに軸の位置を記録していない図：絵から読み取る
    if (!m) return null;
  } else {
    const L = r.layout;
    if (!L) return null;
    m = { l: L.ml / L.fw, r: L.mr / L.fw, t: L.mt / L.fh, b: L.mb / L.fh };
  }
  const [cl, ct, cr, cb] = e.crop;
  const X = (u) => e.rect.x + ((u - cl) / (cr - cl)) * e.rect.w;
  const Y = (v) => e.rect.y + ((v - ct) / (cb - ct)) * e.rect.h;
  return { rect: e.rect, cell: e.cell, x: X(m.l), y: Y(1 - m.b), right: X(1 - m.r), top: Y(m.t), r, m, fw: e.rect.w / (cr - cl), fh: e.rect.h / (cb - ct) };
}

// 固定した PNG から読み取った軸の位置（1 枚につき 1 回だけ読む）
const seen = new Map();
function seenAxes(url) {
  if (seen.has(url)) return seen.get(url);
  const im = [...($('#frame').contentDocument?.images || [])].find((x) => x.src === url);
  if (!im?.complete || !im.naturalWidth) return null;
  let m = null;
  try {
    const c = document.createElement('canvas');
    c.width = im.naturalWidth;
    c.height = im.naturalHeight;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(im, 0, 0);
    m = detectAxes(x.getImageData(0, 0, c.width, c.height));
  } catch {
    /* 画素を読めない画像（別のサイトにあるもの）では、軸の位置は分からない */
  }
  seen.set(url, m);
  return m;
}

// 同じ線にそろえるグラフ（自分を含む）
function peersOf(path, side) {
  const all = S.graphAxisOf;
  const a = all?.get(path);
  if (!a) return [];
  const tol = toUnit('0.01cm', unit());
  return [...all].filter(([, o]) => o.group === a.group && Math.abs(o[side] - a[side]) <= tol).map(([p]) => findBox(p)).filter(Boolean);
}

// そろえた線の位置（キャンバスの単位）：描いてあるグラフの軸。固定した図だけなら、記録した位置（無ければ、固定した絵の軸）
function linePos(peers, side) {
  const gs = peers.map((b) => ({ b, g: geomOf(b) })).filter((x) => x.g);
  const at = (g) => (side === 'l' ? g.x : g.y);
  const live = gs.find((x) => !x.g.r.fixed);
  if (live) return at(live.g);
  const rec = peers.find((b) => b.node?.graph_axis?.[SIDES[side].key] != null);
  if (rec) {
    const v = toUnit(rec.node.graph_axis[SIDES[side].key], unit());
    const base = S.graphAxisOf.get(rec.path)[side];
    return side === 'l' ? base + v : base - v;
  }
  return gs[0] ? at(gs[0].g) : null;
}

// マウスの下の、つかめる軸の部分。縦軸：軸の線とその左（数字・軸名）、横軸：軸の線とその下
export function axisAt(e) {
  if (S.layer !== 'main' || S.tool || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  const b = pickAt(e);
  if (!b || (edFocused() && S.inline.path === b.path) || S.graphBusy?.has(b.path) || !S.graphAxisOf?.has(b.path)) return null;
  const g = geomOf(b);
  if (!g) return null;
  const p = canvasPoint(e);
  const pad = pxToUnit(4);
  const { rect: r } = g;
  if (p.x >= r.x && p.x <= g.x + pad && p.y >= g.top && p.y <= g.y) return { side: 'l', path: b.path, line: g.x, band: { x: r.x, y: g.top, w: g.x - r.x, h: g.y - g.top } };
  if (p.y >= g.y - pad && p.y <= r.y + r.h && p.x >= g.x && p.x <= g.right) return { side: 'b', path: b.path, line: g.y, band: { x: g.x, y: g.y, w: g.right - g.x, h: r.y + r.h - g.y } };
  return null;
}

// 乗せたときの表示：つかめる部分を薄く塗り、軸の線を太く出す
export function hoverAxis(a) {
  const doc = $('#frame').contentDocument;
  const sec = doc?.querySelector('section.slide');
  if (!sec) return;
  doc.body.classList.toggle('axis-l', a?.side === 'l');
  doc.body.classList.toggle('axis-b', a?.side === 'b');
  let el = sec.querySelector('.axh');
  if (!a) return el?.remove();
  if (!el) {
    el = doc.createElement('div');
    el.className = 'axh';
    sec.append(el);
  }
  const k = S.ppu;
  const w = `${3 / (S.view?.s || 1)}px solid #ea580c`;
  Object.assign(el.style, { left: `${a.band.x * k}px`, top: `${a.band.y * k}px`, width: `${a.band.w * k}px`, height: `${a.band.h * k}px`, borderRight: a.side === 'l' ? w : '', borderTop: a.side === 'b' ? w : '' });
}

// ドラッグを始める準備：いっしょに動くグラフ・いまの位置・動かせる範囲（位置は、画像の領域の端から軸の線まで）
export function axisDrag(a) {
  const { side } = a;
  const peers = peersOf(a.path, side);
  const base = S.graphAxisOf.get(a.path)[side];
  const line = linePos(peers, side);
  if (line == null) return null;
  const sign = side === 'l' ? 1 : -1;
  const pos0 = sign * (line - base);
  const infos = peers.map((b) => ({ b, ...limitsOf(b, side) }));
  // 固定した図は、軸の数字や軸名に要る幅が分からない（そろえるために足した余白を含む）ので、描き直すグラフがあれば、そちらだけで決める
  const live = infos.filter((x) => x.need != null && !x.fixed);
  const use = live.length ? live : infos.filter((x) => x.need != null);
  const min = Math.min(pos0, Math.max(0, ...use.map((x) => x.need - x.room)));
  const max = Math.max(pos0, Math.min(...use.map((x) => x.max)));
  return { side, path: a.path, infos, base, sign, pos0, pos: pos0, min, max };
}

// need：軸の数字・軸名が切れないために要る余白、room：図を広げられる長さ（画像の余白）、max：プロットがつぶれない限界
function limitsOf(b, side) {
  const g = geomOf(b);
  if (!g) return { need: null, room: 0, fixed: b.node?.graph_fixed != null };
  const ip = parseBox(imagePadding(b.node), unit());
  const out = graphOut(b.node, ip, unit());
  const { r } = g;
  const full = side === 'l' ? g.cell.w - out.l : g.cell.h - out.b; // 画像の領域の幅・高さ
  const room = side === 'l' ? ip.l : ip.b;
  const minPlot = full * 0.2;
  if (r.fixed) {
    const { m } = g;
    return { need: side === 'l' ? m.l * g.fw : m.b * g.fh, room, fixed: true, max: full - minPlot - (side === 'l' ? m.r * g.fw : m.t * g.fh) };
  }
  const u = (px) => convert(px * r.ptPerPx, 'pt', unit());
  const need = u(r.natural?.[side] ?? (side === 'l' ? r.layout.ml : r.layout.mb));
  let max = full - minPlot - u(side === 'l' ? r.layout.mr : r.layout.mt);
  // 縦軸名（回して置く。プロットの真ん中）が、図の上で切れない限界
  const half = r.natural?.yHalf ?? 0;
  if (side === 'b' && half > 0) max = Math.min(max, full + u(r.layout.mt - 2 * (half + 2)));
  return { need, room, fixed: false, max };
}

// ドラッグした位置（キャンバスの点 p。始めた点 p0）に、線を動かす
export function moveAxis(d, p, p0) {
  const v = d.side === 'l' ? p.x - p0.x : p.y - p0.y;
  d.pos = Math.min(d.max, Math.max(d.min, d.pos0 + d.sign * v));
  showAxisLines(d);
}

// スライドの中の、軸をそろえている線を点滅させる（2 つ以上のグラフがそろっている線と、位置を記録した線）。動かしている線は色を変える
export function showAxisLines(d) {
  const sec = $('#frame').contentDocument?.querySelector('section.slide');
  if (!sec) return;
  let el = sec.querySelector('svg.axl');
  if (!d) return el?.remove();
  const k = S.ppu;
  if (!el) {
    el = sec.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
    el.setAttribute('class', 'axl');
    sec.append(el);
    el.style.setProperty('--w', `${2 / (S.view?.s || 1)}px`);
    const out = [];
    for (const side of ['l', 'b']) {
      const done = new Set();
      for (const { path } of curSlide().boxes) {
        if (done.has(path) || !S.graphAxisOf.has(path)) continue;
        const peers = peersOf(path, side);
        peers.forEach((b) => done.add(b.path));
        const mine = side === d.side && peers.some((b) => b.path === d.path);
        if (!mine && peers.length < 2 && !peers.some((b) => b.node?.graph_axis?.[SIDES[side].key] != null)) continue;
        const at = linePos(peers, side);
        const rs = peers.map((b) => geomOf(b)?.rect).filter(Boolean);
        if (at == null || !rs.length) continue;
        const ext = pxToUnit(10);
        const from = Math.min(...rs.map((r) => (side === 'l' ? r.y : r.x))) - ext;
        const to = Math.max(...rs.map((r) => (side === 'l' ? r.y + r.h : r.x + r.w))) + ext;
        const [x1, y1, x2, y2] = side === 'l' ? [at, from, at, to] : [from, at, to, at];
        out.push(`<line class="${mine ? 'mine' : ''}" x1="${x1 * k}" y1="${y1 * k}" x2="${x2 * k}" y2="${y2 * k}"/>`);
      }
    }
    el.innerHTML = out.join('');
  }
  // 動かしている線だけを動かす（作り直すと、点滅が最初に戻る）
  const mine = el.querySelector('.mine');
  const at = (d.base + d.sign * d.pos) * k;
  for (const a of d.side === 'l' ? ['x1', 'x2'] : ['y1', 'y2']) mine?.setAttribute(a, at);
}

// 動かした位置を、そろっているグラフ全部に書く（⌘Z 1 回で戻る）
export async function applyAxis(d) {
  if (Math.abs(d.pos - d.pos0) < 0.005) return;
  d.pos = Math.round(d.pos * 100) / 100;
  const { key, out, name } = SIDES[d.side];
  const files = new Set();
  for (const { b, need, room } of d.infos) {
    const doc = S.files[b.src.file].doc;
    // 切り上げて書く（足りないと、軸が内側へ押し戻される）
    const ext = need == null ? 0 : Math.min(room, Math.ceil(Math.max(0, need - d.pos) * 100 - 1e-6) / 100);
    setProp(doc, b.src.path, ['graph_axis', key], len(d.pos));
    setProp(doc, b.src.path, ['graph_axis', out], ext > 0 ? len(ext) : undefined);
    files.add(b.src.file);
  }
  await writeAll(files);
  const fixed = d.infos.filter((x) => x.b.node?.graph_fixed != null);
  if (fixed.some((x) => x.b.path === d.path)) status(`この図は固定しているので、${name}は今は動きません。位置は記録したので、固定を外すとその位置になります`);
  else if (fixed.length) status(`そろっているグラフのうち ${fixed.length} 個は固定しているので、今は動きません。固定を外すと、同じ位置にそろいます`);
}

// 手で動かした位置を消し、自動でそろえた位置に戻す（同じ線にそろっているグラフ全部）
export async function resetAxis(box) {
  const files = new Set();
  for (const side of ['l', 'b']) {
    if (box.node?.graph_axis?.[SIDES[side].key] == null) continue;
    const peers = peersOf(box.path, side);
    for (const b of peers.length ? peers : [box]) {
      const doc = S.files[b.src.file].doc;
      if (b.node?.graph_axis == null) continue;
      setProp(doc, b.src.path, ['graph_axis', SIDES[side].key], undefined);
      if (doc.hasIn([...b.src.path, 'graph_axis'])) setProp(doc, b.src.path, ['graph_axis', SIDES[side].out], undefined);
      files.add(b.src.file);
    }
  }
  await writeAll(files);
}
async function writeAll(files) {
  let first = true;
  for (const f of files) {
    S.mergeHist = !first;
    first = false;
    await fileChanged(f);
  }
  S.mergeHist = false;
}
