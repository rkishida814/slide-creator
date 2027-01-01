// キャンバス直接操作（自由要素・線描画・線で分割・拡大縮小・境界線ドラッグ・グループ）
import { hasObjects } from '../src/core/objects.js';
import { roundPad } from '../src/core/units.js';
import { lineNext } from './last-style.js';
import { ARROW_DEFAULT, LINE_LABEL, SHAPE_LABEL, hasBoxText } from '../src/core/layout.js';
import { lineSegs, segsPath, rotatePts, distToLine, ptsBounds } from '../src/core/linegeom.js';
import { isGraphSrc } from './graph.js';
import { setProp, getJS, YAML, toSlide, fromSlide } from './edit.js';
import { realSlide, S, findBox, freeOnly, status, $, curSlide, h, fmt, fieldset, row, selectEl, h2, numEl, colorEl, checkEl } from './state.js';
import { canvasPoint, leafAt, isLeaf, setSel, applyView, select } from './preview.js';
import { textNeed, fitColumnBelow, splitOffStart, splitOffEnd } from './autofit.js';
import { round2, within, fileChanged, round4, splitBox, plain, edit, editMany } from './history-split.js';
import { renderProps, sizeCtrl } from './props.js';
import { syncFreeType } from './free-type.js';
import { alignRectOf } from './align.js';
import { applyScale, canShrink } from './scale-sel.js';
import { isShape, shapeHit } from './shape.js';

// ---- 自由な位置の要素（スライドの free:。テキストボックスと矢印）
export const arrowEl = (b, slide = realSlide()) => slide?.elements.find((e) => e.type === 'arrow' && e.path === b.path) || null;
export const pxToUnit = (px) => px / ((S.view?.s || 1) * (S.ppu || 1));
// 回したボックスの判定用：点を、ボックスの真ん中のまわりに逆向きに回し、回す前の向きの座標にする
export function unrot(b, p) {
  const r = b?.rotate;
  if (!r) return p;
  const a = (-r * Math.PI) / 180;
  const cx = b.rect.x + b.rect.w / 2;
  const cy = b.rect.y + b.rect.h / 2;
  const dx = p.x - cx;
  const dy = p.y - cy;
  return { x: cx + dx * Math.cos(a) - dy * Math.sin(a), y: cy + dx * Math.sin(a) + dy * Math.cos(a) };
}
export function freeAt(slide, x, y) {
  const tol = pxToUnit(6);
  for (let i = slide.boxes.length - 1; i >= 0; i--) {
    const b = slide.boxes[i];
    if (!b.free || (b.in && freeOnly())) continue;
    if (b.kind === 'arrow') {
      const a = arrowEl(b, slide);
      if (a && distToLine([x, y], a.pts, a.curve) <= Math.max(a.wu, tol)) return b;
    } else if (isShape(b)) {
      if (shapeHit(b, x, y)) return b;
    } else {
      const q = b.rect;
      const u = unrot(b, { x, y });
      if (u.x >= q.x && u.x <= q.x + q.w && u.y >= q.y && u.y <= q.y + q.h) return b;
    }
  }
  return null;
}
// 選んだ線の端（曲線の点）にマウスを乗せたときのカーソル：線の向きに合わせた伸縮の矢印
export function lineEndCursor(b, idx) {
  const a = arrowEl(b);
  if (!a || a.pts.length < 2) return 'crosshair';
  const p = a.pts[idx];
  const nb = a.pts[idx === 0 ? 1 : idx - 1];
  const dx = p[0] - nb[0];
  const dy = p[1] - nb[1];
  if (Math.hypot(dx, dy) < 1e-6) return 'crosshair';
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const ad = Math.abs(deg);
  if (ad <= 22.5 || ad >= 157.5) return 'ew-resize';
  if (ad >= 67.5 && ad <= 112.5) return 'ns-resize';
  return (deg > 0 && deg < 90) || (deg < -90) ? 'nwse-resize' : 'nesw-resize';
}
// 選んだ線の点（端・曲線の点）の近く：その点の番号。近くになければ null。重なるときは後の点（終点）を選ぶ
export function vertexAt(b, p) {
  const a = arrowEl(b);
  if (!a) return null;
  const tol = Math.max(a.wu * 2, pxToUnit(9));
  let best = null;
  let bd = tol;
  a.pts.forEach(([x, y], i) => {
    const d = Math.hypot(p.x - x, p.y - y);
    if (d <= bd) [best, bd] = [i, d];
  });
  return best;
}
const ptsOf = (a) => a.pts.map((q) => q.slice());
// Shift を押しているとき：p0 から見て、横か縦のまっすぐな位置に寄せる
export function straightEnd(p0, p, on) {
  if (!on) return p;
  return Math.abs(p.x - p0.x) >= Math.abs(p.y - p0.y) ? { x: p.x, y: p0.y } : { x: p0.x, y: p.y };
}
// 線を dx, dy 動かした点の列。end：その番号の点だけを動かす（Shift で、隣の点から横か縦にまっすぐ）。
// 線ごと動かすときの Shift は、横か縦の一方にだけ動かす
export function movedPts(box, dx, dy, end, shift) {
  const pts = ptsOf(arrowEl(box));
  if (end == null) {
    if (shift) {
      if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
      else dx = 0;
    }
    return pts.map(([x, y]) => [x + dx, y + dy]);
  }
  const nb = pts[end === 0 ? 1 : end - 1];
  const q = straightEnd({ x: nb[0], y: nb[1] }, { x: pts[end][0] + dx, y: pts[end][1] + dy }, shift);
  pts[end] = [q.x, q.y];
  return pts;
}
// 回すつまみ：線の範囲の上の辺の中央から、画面で 22px 上
export function rotHandle(box) {
  const a = arrowEl(box);
  if (!a) return null;
  const B = ptsBounds(a.pts, a.curve);
  const c = [B.x + B.w / 2, B.y + B.h / 2];
  return { c, x: c[0], y: box.rect.y - pxToUnit(22) };
}
export function rotHandleAt(e) {
  if (S.layer !== 'main' || S.tool || (S.sel || []).length !== 1) return null;
  const box = S.selected ? findBox(S.selected) : null;
  if (!box || box.kind !== 'arrow' || !box.src) return null;
  const hd = rotHandle(box);
  const p = canvasPoint(e);
  if (!hd || Math.hypot(p.x - hd.x, p.y - hd.y) > pxToUnit(9)) return null;
  const a = arrowEl(box);
  return { box, c: hd.c, a0: Math.atan2(p.y - hd.c[1], p.x - hd.c[0]), pts0: ptsOf(a), curve: a.curve, wu: a.wu };
}
export function rotatedPts(r, p, shift) {
  let d = Math.atan2(p.y - r.c[1], p.x - r.c[0]) - r.a0;
  if (shift) d = Math.round(d / (Math.PI / 12)) * (Math.PI / 12);
  let deg = Math.round((d * 180) / Math.PI) % 360;
  if (deg > 180) deg -= 360;
  if (deg <= -180) deg += 360;
  return { pts: rotatePts(r.pts0, r.c, d), deg };
}
// ---- 曲線を引く：クリックするたびに点を足し、点を通る曲線にする。ダブルクリックか Enter で確定、Esc でやめる
export function curvePoint(p, shift) {
  const last = S.curveDraw.pts[S.curveDraw.pts.length - 1];
  const q = straightEnd({ x: last[0], y: last[1] }, p, shift);
  return [q.x, q.y];
}
export function curveClick(p, shift, dbl) {
  const cd = S.curveDraw;
  if (!cd) {
    S.curveDraw = { pts: [[p.x, p.y]] };
    return;
  }
  const last = cd.pts[cd.pts.length - 1];
  const q = curvePoint(p, shift);
  if (Math.hypot(q[0] - last[0], q[1] - last[1]) > pxToUnit(4)) cd.pts.push(q);
  if (dbl) return finishCurve();
  showGhost({ pts: cd.pts, curve: true });
}
export function finishCurve() {
  const cd = S.curveDraw;
  S.curveDraw = null;
  showGhost(null);
  if (!cd || cd.pts.length < 2) {
    setTool(null);
    return status('曲線は、2 点以上をクリックしてから確定してください', true);
  }
  return addFree({ arrow: cd.pts.flat().map(round2), ...(cd.pts.length > 2 ? { curve: true } : {}), ...lineNext('curve') });
}
export function setTool(t) {
  if (freeOnly() && (t === 'line' || t === 'pickAll')) return status('フリーレイアウトモードでは、固定ボックスの選択・分割はできません', true);
  S.tool = S.tool === t ? null : t;
  S.curveDraw = null;
  $('#btn-add-text').classList.toggle('on', S.tool === 'text');
  $('#btn-add-arrow').classList.toggle('on', S.tool === 'arrow');
  $('#btn-split-line').classList.toggle('on', S.tool === 'line');
  const d = $('#frame').contentDocument;
  if (d?.body) d.body.style.cursor = S.tool ? 'crosshair' : '';
  // 道具を選んでいるあいだは、プレビューのどこでも十字のカーソルにし、文字の上の I の字のカーソル・点滅する縦線を出さない
  d?.body?.classList.toggle('tool-on', !!S.tool);
  if (S.tool && d?.activeElement && d.activeElement !== d.body) d.activeElement.blur();
  if (!S.tool) showGhost(null);
  syncFreeType(); // テキストボックス：マウスの位置に、文字を打つ縦線を出す・消す
  // 線を引く・テキストボックスの道具では、説明の文は出さない（邪魔になるため）
  const msg = {
    line: 'ボックス上を横または縦にドラッグすると、ドラッグの開始位置で 2 分割します（Esc でキャンセル）',
  };
  status(S.tool ? msg[S.tool] || '' : '');
}
// ドラッグ中の形を、プレビューに仮に描く（四角はテキストボックス、線は矢印）
export function showGhost(g) {
  const doc = $('#frame').contentDocument;
  const sec = doc?.querySelector('section.slide');
  if (!sec) return;
  let el = sec.querySelector('svg.ghost');
  if (!g) return el?.remove();
  if (!el) {
    el = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    el.setAttribute('class', 'ghost');
    sec.append(el);
  }
  const W = S.layout.width;
  const H = S.layout.height;
  el.setAttribute('viewBox', `0 0 ${W} ${H}`);
  Object.assign(el.style, { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none', zIndex: 12 });
  const sw = pxToUnit(2);
  if (g.guides) {
    el.innerHTML = g.guides.map((l) => `<line x1="${l.x1}" y1="${l.y1}" x2="${l.x2}" y2="${l.y2}" stroke="#dc2626" stroke-width="${sw}"${l.dash ? ` stroke-dasharray="${sw * 3} ${sw * 2}" opacity=".7"` : ''}/>`).join('');
    return;
  }
  if (g.poly) {
    el.innerHTML = `<polygon points="${g.poly.map((p) => p.join(',')).join(' ')}" fill="rgba(234,88,12,.1)" stroke="#ea580c" stroke-width="${sw}" stroke-dasharray="${sw * 3} ${sw * 2}"/>`;
    return;
  }
  if (g.pts) {
    const r = sw * 2.5;
    const segs = lineSegs(g.pts, g.curve);
    const tip = g.pts[g.pts.length - 1];
    el.innerHTML = `<path d="${segsPath(segs)}" fill="none" stroke="#ea580c" stroke-width="${Math.max(sw, g.w || 0)}" stroke-dasharray="${sw * 3} ${sw * 2}"/>`
      + (g.head ? `<circle cx="${tip[0]}" cy="${tip[1]}" r="${r}" fill="#ea580c"/>` : '')
      + (g.curve || g.center ? g.pts.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="${r * 0.7}" fill="#fff" stroke="#ea580c" stroke-width="${sw * 0.7}"/>`).join('') : '')
      + (g.center ? `<circle cx="${g.center[0]}" cy="${g.center[1]}" r="${r * 0.6}" fill="#ea580c"/>` : '');
    return;
  }
  // 画像ボックス・テキストボックスを、すでにあるボックス（ref）の隣に置くとき：置く所を塗り、隣のボックスを囲む
  if (g.ref) {
    const box = (r, fill, w) => `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="${fill}" stroke="#2563eb" stroke-width="${w}"/>`;
    el.innerHTML = box(g.ref, 'none', sw) + box(g.rect, 'rgba(37,99,235,.22)', sw * 1.5);
    return;
  }
  el.innerHTML = g.rect
    ? `<rect x="${g.rect.x}" y="${g.rect.y}" width="${g.rect.w}" height="${g.rect.h}" fill="rgba(234,88,12,.1)" stroke="#ea580c" stroke-width="${sw}" stroke-dasharray="${sw * 3} ${sw * 2}"/>`
    : `<line x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}" stroke="#ea580c" stroke-width="${Math.max(sw, g.w || 0)}" stroke-dasharray="${sw * 3} ${sw * 2}"/><circle cx="${g.x2}" cy="${g.y2}" r="${sw * 2.5}" fill="#ea580c"/>`;
}
// ---- 線で分割：ボックスの上で横か縦にドラッグすると、ドラッグを始めた位置で 2 つに分ける
export function lineTarget(e) {
  if (S.layer !== 'main' || freeOnly()) return null;
  const ok = (b) => (b && b.src && !b.free ? b : null);
  const b = ok(leafAt(e));
  if (b) return b;
  // 境界線の上（ボックスとボックスの間）：すぐ隣（上下左右に数 px）のボックスを使う。既にある線を延ばして分けられるように
  const p = canvasPoint(e);
  const d = pxToUnit(6);
  for (const [dx, dy] of [[d, 0], [-d, 0], [0, d], [0, -d]]) {
    const q = { x: p.x + dx, y: p.y + dy };
    const c = (curSlide()?.boxes || []).find((x) => isLeaf(x) && x.src && !x.free && x.rect.x < q.x && q.x < x.rect.x + x.rect.w && x.rect.y < q.y && q.y < x.rect.y + x.rect.h);
    if (c) return c;
  }
  return null;
}
// ドラッグの向き（横に引いたら上下に分ける線）。動きが小さいうちは null
export function lineDir(p0, p) {
  const dx = Math.abs(p.x - p0.x);
  const dy = Math.abs(p.y - p0.y);
  if (Math.max(dx, dy) < pxToUnit(6)) return null;
  return dx >= dy ? 'rows' : 'cols';
}
// 既にある境界線（ボックスの端）の近く（6px 以内）なら、その線の位置ちょうどに寄せる。
// 境界線の上から引いたつもりが、少しずれて隣のボックスの中から引いたことになり、端の近くに細い枠ができるのを防ぐ
export function snapToEdges(p) {
  const tol = pxToUnit(6);
  const near = (v, list) => {
    let best = null;
    for (const w of list) if (Math.abs(w - v) <= tol && (best == null || Math.abs(w - v) < Math.abs(best - v))) best = w;
    return best ?? v;
  };
  const bs = (curSlide()?.boxes || []).filter((b) => isLeaf(b) && !b.free);
  const W = S.layout.width;
  const H = S.layout.height;
  return {
    x: near(p.x, [0, W, ...bs.flatMap((b) => [b.rect.x, b.rect.x + b.rect.w])]),
    y: near(p.y, [0, H, ...bs.flatMap((b) => [b.rect.y, b.rect.y + b.rect.h])]),
  };
}
export function lineGuide(b, p, dir) {
  const r = b.rect;
  return dir === 'rows' ? { x1: r.x, y1: p.y, x2: r.x + r.w, y2: p.y } : { x1: p.x, y1: r.y, x2: p.x, y2: r.y + r.h };
}
// ---- 選んだボックスを、分割の中で左右・上下に動かす。後ろ（前）の空きのボックスを縮め、前（後ろ）の空きを広げる（無ければ作る）
// dir：'cols'（左右に動かす）／'rows'（上下）。選んだボックスを、その向きに分けている最も近い分割ごとにまとめる
// ---- 拡大・縮小（右下のつまみ）。縦横比を保つ。文字の大きさは変えず、折り返しが変わるだけ。画像は枠に合わせて大きさが変わる
// 選んだボックスが、すべて自由な位置のもの（矢印を除く）なら 'free'、すべて分割の中のものなら 'split'
export function resizeKind() {
  const bs = (S.sel || []).map(findBox);
  if (!bs.length || (S.sbSel || []).length || bs.some((b) => !b || !b.src)) return null;
  if (bs.length === 1 && isShape(bs[0])) return null; // 図形 1 つには、図形のつまみ（shape.js）を出す
  if (bs.every((b) => b.free && b.kind !== 'arrow')) return 'free';
  if (bs.every((b) => !b.free)) return 'split';
  return null;
}
// 分割の中：選んだボックスを、その向きに分けている分割の中で伸び縮みさせる。右（下）の空きを縮めて広げ、縮めたら空きを作る（広げる）。
// 内側の並びに空きが無ければ、外側の並びで試す（無ければ、縮めることだけできる）
export function resizePlan(paths, dir) {
  const slide = curSlide();
  const sel = (paths || []).map(findBox);
  if (!sel.length || sel.some((x) => !x || x.free)) return null;
  const chains = sel.map((s0) => {
    const out = [];
    for (let c = s0, A = c.parent ? findBox(c.parent) : null; A; c = A, A = c.parent ? findBox(c.parent) : null) {
      if (A.kind === 'split' && A.node?.split === dir && A.src) out.push({ A, c });
    }
    return out;
  });
  const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
  const S0 = (b) => (dir === 'rows' ? b.rect.y : b.rect.x);
  const depth = Math.max(0, ...chains.map((c) => c.length));
  let first = null;
  for (let lv = 0; lv < depth; lv++) {
    const groups = new Map();
    let ok = true;
    for (const ch of chains) {
      const hit = ch[Math.min(lv, ch.length - 1)];
      if (!hit) {
        ok = false;
        break;
      }
      const kids = slide.boxes.filter((b) => b.parent === hit.A.path);
      const k = kids.findIndex((x) => x.path === hit.c.path);
      if (kids.length !== (hit.A.node.children || []).length || k < 0) {
        ok = false;
        break;
      }
      const g = groups.get(hit.A.path) || { A: hit.A, kids, i: k, j: k };
      g.i = Math.min(g.i, k);
      g.j = Math.max(g.j, k);
      groups.set(hit.A.path, g);
    }
    if (!ok || !groups.size) continue;
    // 外側の分割で縮める（広げる）部分の中にある、内側の同じ向きの分割は外す。外側の部分が変われば、比（数）で分けた内側も
    // 一緒に変わるので、内側でもう一度変えると二重になり、内側の並びが外側からはみ出す（見出しと写真の段を一緒に選んだときなど）
    for (const [path, g] of [...groups]) {
      const r = Array.isArray(g.A.node?.ratio) ? g.A.node.ratio : null;
      if (r && r.some((v) => typeof v === 'string')) continue; // 長さで書いた内側は一緒に変わらない
      const outer = [...groups.values()].some((o) => o !== g && o.kids.slice(o.i, o.j + 1).some((kk) => kk.path !== g.A.path ? within(g.A, kk) : true) && g.A.path.startsWith(o.A.path + '.'));
      if (outer) groups.delete(path);
    }
    if (!groups.size) continue;
    let fmax = Infinity;
    for (const g of groups.values()) {
      const { kids, i, j } = g;
      g.gap = kids.length > 1 ? Math.max(0, S0(kids[1]) - (S0(kids[0]) + L(kids[0]))) : 0;
      // 広げる分・縮めた分をやりとりする空き：すぐ後ろの空き。無ければ、もっと後ろの空き（いちばん後ろのもの）。間のボックスは大きさを変えずにずれる
      g.ai = j + 1 < kids.length && isEmptySpace(kids[j + 1]) ? j + 1 : -1;
      for (let t = kids.length - 1; g.ai < 0 && t > j + 1; t--) if (isEmptySpace(kids[t])) g.ai = t;
      g.after = g.ai >= 0 ? kids[g.ai] : null;
      g.sum = kids.slice(i, j + 1).reduce((a, b) => a + L(b), 0);
      fmax = Math.min(fmax, g.after ? 1 + (L(g.after) + g.gap) / g.sum : 1);
    }
    const plan = { dir, groups: [...groups.values()], fmax };
    if (fmax > 1 + 1e-4) return plan;
    first ||= plan;
  }
  return first;
}
// 右・下の余白だけで、縦と横の両方を広げられる倍率
export const oldMax = (rs) => Math.min(...['cols', 'rows'].map((k) => rs.plans?.[k]?.fmax ?? 1));
// つまんだ角の向き [横, 縦]（右・下が 1）。動かさない側は、その反対の角
const cornerSigns = (rs) => [rs.corner?.includes('w') ? -1 : 1, rs.corner?.includes('n') ? -1 : 1];
// 反対の角を動かさずに f 倍にした範囲
export function resizedRect(rs, f) {
  const r = rs.r0;
  const [sx, sy] = cornerSigns(rs);
  return { x: sx < 0 ? r.x + r.w * (1 - f) : r.x, y: sy < 0 ? r.y + r.h * (1 - f) : r.y, w: r.w * f, h: r.h * f };
}
// つまみを動かした量から、倍率（縦横比を保つので 1 つ）。動かせる範囲に収める
export function resizeFactor(rs, p0, p) {
  const r = rs.r0;
  // つまんだ角（corner。無ければ右下）が外へ動いた量。1 つだけの回したボックスでは、回す前の向きに直して測る
  const [sx, sy] = cornerSigns(rs);
  const one = (S.sel || []).length === 1 ? findBox(S.sel[0]) : null;
  const a = (-(one?.rotate || 0) * Math.PI) / 180;
  const mx = p.x - p0.x;
  const my = p.y - p0.y;
  const dx = sx * (mx * Math.cos(a) - my * Math.sin(a));
  const dy = sy * (mx * Math.sin(a) + my * Math.cos(a));
  let f = 1 + (dx * r.w + dy * r.h) / (r.w * r.w + r.h * r.h);
  const fmin = Math.max(pxToUnit(16) / Math.min(r.w, r.h), 0.05);
  let fmax = Infinity;
  if (rs.kind === 'split') {
    fmax = Math.max(oldMax(rs), rs.grow?.fmax ?? 1);
    rs.stuck = f > fmax + 0.005 && rs.grow;
  } else {
    const R = curSlide().rect;
    fmax = Math.min((sx < 0 ? r.x + r.w - R.x : R.x + R.w - r.x) / r.w, (sy < 0 ? r.y + r.h - R.y : R.y + R.h - r.y) / r.h);
  }
  f = Math.max(fmin, Math.min(fmax, f));
  return f;
}
// 拡大・縮小するとき、選んだボックスの上に重ねたテキストボックスを覚えておき（collectRiders）、書き換えたあとについていかせる（placeRiders）
export function collectRiders(selBoxes) {
  // 選んだボックスの上に重ねたテキストボックス（グラフの中の説明の文字など）：ボックスの中の同じ割合の位置についていかせる（大きさ・文字は変えない）
  const riders = [];
  for (const fb of curSlide().boxes) {
    if (!fb.free || fb.kind === 'arrow' || isShape(fb) || !fb.src || selBoxes.some((b) => b.path === fb.path)) continue;
    const cx = fb.rect.x + fb.rect.w / 2;
    const cy = fb.rect.y + fb.rect.h / 2;
    const hi = selBoxes.findIndex((b) => {
      const R = b.rect;
      return cx >= R.x && cx <= R.x + R.w && cy >= R.y && cy <= R.y + R.h;
    });
    if (hi < 0) continue;
    const H = alignRectOf(selBoxes[hi]);
    // テキストボックスは大きさを変えないので、どの点を、下のボックスの中の同じ割合の位置（相対位置）に移すかで結果が変わる。
    // 文字のそろえ方の点を移す（横：左そろえは左端、中央は真ん中、右そろえは右端。縦：上・中央・下）。文字が、縮めたあとも
    // ボックスの中の同じ割合の位置にそろって見えるように
    const al = fb.node?.align ?? fb.inherited?.align ?? 'left';
    const va = fb.node?.valign ?? fb.inherited?.valign ?? 'top';
    const kx = al === 'center' ? 0.5 : al === 'right' ? 1 : 0;
    const ky = va === 'middle' ? 0.5 : va === 'bottom' ? 1 : 0;
    riders.push({ path: fb.path, src: fb.src, hi, kx, ky, rx: (fb.rect.x + kx * fb.rect.w - H.x) / H.w, ry: (fb.rect.y + ky * fb.rect.h - H.y) / H.h });
  }
  return riders;
}
export async function placeRiders(riders) {
  if (!riders.length) return;
  const fs = new Set();
  for (const rd of riders) {
    const fb = curSlide().boxes.find((x) => x.free && x.src && x.src.file === rd.src.file && JSON.stringify(x.src.path) === JSON.stringify(rd.src.path));
    const hb = findBox(S.sel[rd.hi]);
    if (!fb || !hb) continue;
    const H = alignRectOf(hb);
    const doc = S.files[fb.src.file].doc;
    setProp(doc, fb.src.path, 'x', round2(H.x + rd.rx * H.w - rd.kx * fb.rect.w));
    setProp(doc, fb.src.path, 'y', round2(H.y + rd.ry * H.h - rd.ky * fb.rect.h));
    fs.add(fb.src.file);
  }
  await Promise.all([...fs].map((x) => fileChanged(x)));
}
// 写真のまわりの余白（画像の余白）を f 倍にし、切りのよい値に丸める。書き換えたファイルを返す
export function scaleImagePads(selBoxes, f) {
  const files = new Set();
  for (const b of selBoxes) {
    if (b.kind !== 'image' || !b.src || b.node?.image_padding == null) continue;
    const ip = b.node.image_padding;
    const sc = (v) => (typeof v === 'number' ? roundPad(v * f, S.layout.unit) : v);
    const nv = Array.isArray(ip) ? ip.map(sc) : sc(ip);
    setProp(S.files[b.src.file].doc, b.src.path, 'image_padding', nv);
    files.add(b.src.file);
  }
  return files;
}
export async function applyResize(rs, f) {
  // 右・下の余白だけでは足りないときは、左・上の余白も使って広げる。いくつも選んで縮めるときも、並びを保つ計画で縮める
  if (rs.grow && (f > oldMax(rs) + 1e-6 || (f < 1 && S.sel.length > 1 && canShrink(rs.grow, f)))) return applyScale(rs.grow, f);
  const u = S.layout.unit;
  if (rs.kind === 'free') {
    // つまんだ角の反対の角（右下のつまみなら左上）を中心に、位置と大きさを f 倍にする
    const r = rs.r0;
    const to = resizedRect(rs, f);
    const files = new Set();
    for (const b of (S.sel || []).map(findBox).filter(Boolean)) {
      const doc = S.files[b.src.file].doc;
      setProp(doc, b.src.path, 'x', round2(to.x + (b.rect.x - r.x) * f));
      setProp(doc, b.src.path, 'y', round2(to.y + (b.rect.y - r.y) * f));
      setProp(doc, b.src.path, 'w', round2(b.rect.w * f));
      setProp(doc, b.src.path, 'h', round2(b.rect.h * f));
      if (b.geom?.kind === 'arrow') for (const k of ['head', 'shaft']) setProp(doc, b.src.path, k, round2(b.geom[k] * f));
      files.add(b.src.file);
    }
    await Promise.all([...files].map((x) => fileChanged(x)));
    return;
  }
  const sel = [...(S.sel || [])];
  const files = new Set();
  const selBoxes = sel.map(findBox).filter(Boolean);
  const riders = collectRiders(selBoxes);
  // 縮めたときに、組の下に空きを作るしかない（組の中に受け取るボックスが無い）上下の並び：空きを作らず、あとで外側までさかのぼって下を上に詰める。
  // 空きを作ると、選んだボックスどうしの間が開き、並びがそろわない
  const later = [];
  // 縮めたあとの高さ：文字のあるボックスは、文字が入る高さより低くしない（文字の大きさは変えないため）。
  // 元で同じ高さ・同じ上端に並んでいたボックス（左右に並ぶ、文字の入ったボックスどうしなど）は、そろって同じ高さにする（いちばん高いものに合わせる）
  const fdoc = $('#frame').contentDocument;
  const tgtH = new Map();
  for (const b of selBoxes) {
    let h = b.rect.h * f;
    if (b.kind === 'text' && b.src && !b.free && String(b.node?.text ?? '').trim()) {
      const need = textNeed(b, fdoc);
      if (need && need > h) h = Math.min(need, b.rect.h);
    }
    tgtH.set(b.path, h);
  }
  for (const b of selBoxes) {
    for (const c of selBoxes) {
      if (c !== b && Math.abs(c.rect.y - b.rect.y) < 0.02 && Math.abs(c.rect.h - b.rect.h) < 0.02 && tgtH.get(c.path) > tgtH.get(b.path)) tgtH.set(b.path, tgtH.get(c.path));
    }
  }
  for (const plan of [rs.plans.cols, rs.plans.rows]) {
    if (!plan) continue;
    const dir = plan.dir;
    const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
    for (const g of plan.groups) {
      const { A, kids, i, j, gap } = g;
      const doc = S.files[A.src.file].doc;
      const seq = doc.getIn([...A.src.path, 'children'], true);
      if (!YAML.isSeq(seq)) continue;
      const r0 = Array.isArray(A.node?.ratio) && A.node.ratio.length === kids.length ? A.node.ratio : null;
      const ent = kids.map((k, n) => ({ len: L(k), str: !!(r0 && typeof r0[n] === 'string'), node: seq.items[n] }));
      // 上下の並びでは、選んだボックスは決めた高さに、それ以外は同じ割合で
      const newLen = (n) => (dir === 'rows' && tgtH.has(kids[n].path) ? tgtH.get(kids[n].path) : ent[n].len * f);
      let delta = 0;
      for (let n = i; n <= j; n++) delta += newLen(n) - ent[n].len;
      if (delta < 0 && !g.after && -delta - gap <= pxToUnit(3)) continue; // 空きを作れるほど縮めていない
      if (dir === 'rows' && delta < 0 && !g.after && i === j && kids[i].kind !== 'split') {
        later.push({ si: sel.indexOf(kids[i].path), h: newLen(i), g, ent: null });
      }
      for (let n = i; n <= j; n++) ent[n].len = newLen(n);
      if (g.after) {
        const a = g.ai;
        ent[a].len -= delta;
        if (ent[a].len < pxToUnit(3)) {
          // 空きを使い切った：空きのボックスを消し、間の gap の分もその前のボックスに回す
          ent[a - 1].len += ent[a].len + gap;
          ent[a] = null;
        }
      } else if (delta < 0) {
        ent.splice(j + 1, 0, { len: -delta - gap, str: false, node: doc.createNode({}), fresh: true });
      }
      const lt = later.find((x) => x.g === g);
      if (lt && lt.si >= 0) {
        // あとで下を詰める。詰められなかったときのために、空きを作る書き方を取っておく
        lt.write = () => {
          const kept = ent.filter(Boolean);
          seq.items = kept.map((x) => x.node);
          const ratio = kept.map((x) => (x.str ? `${round2(x.len)}${u}` : round4(x.len)));
          if (ratio.every((x) => typeof x === 'string')) {
            const fi = kept.findIndex((x) => x.fresh);
            ratio[fi >= 0 ? fi : kept.length - 1] = 1;
          }
          setProp(doc, A.src.path, 'ratio', ratio);
          return A.src.file;
        };
        continue;
      }
      const kept = ent.filter(Boolean);
      seq.items = kept.map((x) => x.node);
      const ratio = kept.map((x) => (x.str ? `${round2(x.len)}${u}` : round4(x.len)));
      if (ratio.every((x) => typeof x === 'string')) {
        const fi = kept.findIndex((x) => x.fresh);
        ratio[fi >= 0 ? fi : kept.length - 1] = 1;
      }
      setProp(doc, A.src.path, 'ratio', ratio);
      files.add(A.src.file);
    }
  }
  // 写真のまわりの余白（画像の余白）も同じ割合で変える。図をそのまま拡大・縮小したのと同じにする（写真の間のすき間も同じ割合で変わり、
  // 写真はボックスにぴったり入ったまま。余白だけ元のままだと、写真を入れる範囲の縦横比が変わり、写真のまわりに余りが出る）
  for (const x of scaleImagePads(selBoxes, f)) files.add(x);
  await Promise.all([...files].map((x) => fileChanged(x)));
  // 下を詰める（上のものから）。詰めると分割の組み方が変わり、選んだボックスの場所（path）も変わるので、選択の何番目かで追う。⌘Z 1 回で戻る
  S.mergeHist = true;
  try {
    later.sort((a, b) => (findBox(S.sel[a.si])?.rect.y ?? 0) - (findBox(S.sel[b.si])?.rect.y ?? 0));
    for (const lt of later) {
      const b = findBox(S.sel[lt.si]);
      let r = b && b.rect.h - lt.h > 0.005 ? fitColumnBelow(b, round2(lt.h)) : null;
      if (r && r.then) r = await r;
      if (!r && lt.write) await fileChanged(lt.write());
    }
    await placeRiders(riders);
  } finally {
    S.mergeHist = false;
  }
  const sel2 = [...(S.sel || [])];
  setSel(sel2.filter((p) => findBox(p)));
  applyView();
  renderProps();
}
// 空きとして使えるボックス：空のボックスか、中が空のボックスだけの枠
// 一度書いて消したボックスは text: '' が残り、種類は「文字」になる。文字が空で、画像・背景・枠線も無いボックスは、空きとみなす
export function isBlankLeaf(x) {
  if (x.kind === 'empty') return true;
  if (x.kind !== 'text') return false;
  const n = x.node || {};
  return !hasBoxText(typeof n === 'string' ? { text: n } : n) && !hasObjects(n) && n.background == null && n.border == null;
}
export function isEmptySpace(b) {
  if (!b) return false;
  if (b.kind !== 'split' && b.kind !== 'grid') return isBlankLeaf(b);
  const leaves = curSlide().boxes.filter((x) => x !== b && within(x, b) && !curSlide().boxes.some((y) => y.parent === x.path));
  return leaves.length > 0 && leaves.every(isBlankLeaf);
}
export function slidePlan(paths, dir) {
  const slide = curSlide();
  const sel = (paths || []).map(findBox);
  if (!sel.length || sel.some((x) => !x || x.free)) return null;
  // 選んだボックスごとに、その向きに分けている分割を、内側から外側へ並べる
  const chains = sel.map((s0) => {
    const out = [];
    for (let c = s0, A = c.parent ? findBox(c.parent) : null; A; c = A, A = c.parent ? findBox(c.parent) : null) {
      if (A.kind === 'split' && A.node?.split === dir && A.src) out.push({ A, c });
    }
    return out;
  });
  const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
  const S0 = (b) => (dir === 'rows' ? b.rect.y : b.rect.x);
  // 内側の分割から順に試し、隣に空きのある段で動かす（内側の並びに空きが無ければ、外側の並びごと動かす）
  const depth = Math.max(...chains.map((c) => c.length));
  for (let lv = 0; lv < depth; lv++) {
    const groups = new Map();
    let ok = true;
    for (const ch of chains) {
      const hit = ch[Math.min(lv, ch.length - 1)];
      if (!hit) {
        ok = false;
        break;
      }
      const { A, c } = hit;
      const kids = slide.boxes.filter((b) => b.parent === A.path);
      const k = kids.findIndex((x) => x.path === c.path);
      if (kids.length !== (A.node.children || []).length || k < 0) {
        ok = false;
        break;
      }
      const g = groups.get(A.path) || { A, kids, i: k, j: k };
      g.i = Math.min(g.i, k);
      g.j = Math.max(g.j, k);
      groups.set(A.path, g);
    }
    if (!ok || !groups.size) continue;
    let maxPos = Infinity;
    let maxNeg = Infinity;
    for (const g of groups.values()) {
      const { kids, i, j } = g;
      g.gap = kids.length > 1 ? Math.max(0, S0(kids[1]) - (S0(kids[0]) + L(kids[0]))) : 0;
      // 動かす分をやりとりする空き：すぐ隣の空き。無ければ、同じ並びのもっと先の空き（間のボックスは大きさを変えずにずれる。
      // 下へ押し込むとき、すぐ下が文字や図でも、いちばん下の空きから取る）
      g.bi = i > 0 && isEmptySpace(kids[i - 1]) ? i - 1 : -1;
      for (let t = 0; g.bi < 0 && t < i - 1; t++) if (isEmptySpace(kids[t])) g.bi = t;
      g.ai = j + 1 < kids.length && isEmptySpace(kids[j + 1]) ? j + 1 : -1;
      for (let t = kids.length - 1; g.ai < 0 && t > j + 1; t--) if (isEmptySpace(kids[t])) g.ai = t;
      g.before = g.bi >= 0 ? kids[g.bi] : null;
      g.after = g.ai >= 0 ? kids[g.ai] : null;
      maxPos = Math.min(maxPos, g.after ? L(g.after) + g.gap : 0);
      maxNeg = Math.min(maxNeg, g.before ? L(g.before) + g.gap : 0);
    }
    if (maxPos > 1e-4 || maxNeg > 1e-4) return { dir, groups: [...groups.values()], maxPos, maxNeg };
  }
  return null;
}
// 同じ向きの分割の中に、同じ向きの分割が入っているとき（[画像, [画像, 空き]] など）、見た目を変えずに 1 つの並びにまとめる。
// 選んだボックスの上にある分割だけが対象。まとめたら、選んだボックスの新しい path を返す（何もしなければ null）
export async function flattenForSel(paths, dirs = ['rows', 'cols']) {
  const slide = curSlide();
  let sel = [...(paths || [])];
  let changed = false;
  const files = new Set();
  for (let guard = 0; guard < 20; guard++) {
    // 選んだボックスの上にある分割 A のうち、親 P が同じ向きの分割で、A が分割の指定だけのもの
    let hit = null;
    for (const p of sel) {
      for (let c = findBox(p); c && c.parent; c = findBox(c.parent)) {
        const P = findBox(c.parent);
        if (c.kind !== 'split' || !P || P.kind !== 'split' || P.node?.split !== c.node?.split || !dirs.includes(c.node.split) || !c.src || !P.src || c.src.file !== P.src.file) continue;
        if (Object.keys(c.node || {}).some((k) => !k.startsWith('__') && !['split', 'ratio', 'children'].includes(k)) || P.node.gap != null) continue;
        hit = { A: c, P };
        break;
      }
      if (hit) break;
    }
    if (!hit) break;
    const { A, P } = hit;
    const doc = S.files[P.src.file].doc;
    const pseq = doc.getIn([...P.src.path, 'children'], true);
    const aseq = doc.getIn([...A.src.path, 'children'], true);
    if (!YAML.isSeq(pseq) || !YAML.isSeq(aseq)) break;
    const dir = P.node.split;
    const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
    const pk = curSlide().boxes.filter((b) => b.parent === P.path);
    const ak = curSlide().boxes.filter((b) => b.parent === A.path);
    const k = pk.findIndex((b) => b.path === A.path);
    if (k < 0 || pk.length !== pseq.items.length || ak.length !== aseq.items.length) break;
    const pr = Array.isArray(P.node.ratio) && P.node.ratio.length === pk.length ? P.node.ratio : null;
    const ar = Array.isArray(A.node.ratio) && A.node.ratio.length === ak.length ? A.node.ratio : null;
    const u = S.layout.unit;
    const ent = (b, r, i) => (r && typeof r[i] === 'string' ? `${round2(L(b))}${u}` : round4(L(b)));
    const ratio = [...pk.slice(0, k).map((b, i) => ent(b, pr, i)), ...ak.map((b, i) => ent(b, ar, i)), ...pk.slice(k + 1).map((b, i) => ent(b, pr, k + 1 + i))];
    if (ratio.every((x) => typeof x === 'string')) ratio[ratio.length - 1] = 1;
    pseq.items.splice(k, 1, ...aseq.items);
    setProp(doc, P.src.path, 'ratio', ratio);
    // 選んだボックスの path を付け替える（A の中 → P の中、A より後ろの兄弟は番号がずれる）
    const n = ak.length;
    sel = sel.map((p) => {
      const pre = `${P.path}.`;
      if (!p.startsWith(pre)) return p;
      const m = /^(\d+)(?:\.(\d+))?(.*)$/.exec(p.slice(pre.length));
      if (!m) return p;
      const i = +m[1];
      if (i < k) return p;
      if (i > k) return `${pre}${i + n - 1}${m[2] != null ? `.${m[2]}` : ''}${m[3]}`;
      return m[2] != null ? `${pre}${k + +m[2]}${m[3]}` : p;
    });
    files.add(P.src.file);
    changed = true;
    await Promise.all([...files].map((f) => fileChanged(f)));
    files.clear();
  }
  if (!changed) return null;
  setSel(sel.filter((p) => findBox(p)));
  applyView();
  return S.sel;
}
// 動かせないときの理由（いちばん内側の並びで、選んだボックスの両隣が何か）
export function slideWhyNot(paths, dir) {
  const s0 = findBox((paths || [])[0]);
  if (!s0) return '選択したボックスが見つかりません';
  if (s0.free) return '自由配置のボックスは、通常のドラッグで移動します';
  let c = s0;
  let A = c.parent ? findBox(c.parent) : null;
  while (A && !(A.kind === 'split' && A.node?.split === dir)) {
    c = A;
    A = c.parent ? findBox(c.parent) : null;
  }
  if (!A) return dir === 'cols' ? '左右に分割した領域の中にありません' : '上下に分割した領域の中にありません';
  const kids = curSlide().boxes.filter((b) => b.parent === A.path);
  const k = kids.findIndex((x) => x.path === c.path);
  const name = (b) => (!b ? 'なし' : isEmptySpace(b) ? '空き' : { text: '文字のボックス', image: '画像のボックス', split: '分割した枠', grid: '格子', empty: '空き' }[b.kind] || b.kind);
  const [p, n] = dir === 'cols' ? ['左', '右'] : ['上', '下'];
  return `${p}隣は${name(kids[k - 1])}、${n}隣は${name(kids[k + 1])}です（隣に空きボックスがある場合のみ移動できます）`;
}
export async function applySlide(plan, d) {
  const { dir } = plan;
  const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
  const u = S.layout.unit;
  const files = new Set();
  const renames = []; // [分割の path, 選んだ範囲の最初の番号, ずれ]
  for (const g of plan.groups) {
    const { A, kids, i, j, gap } = g;
    const doc = S.files[A.src.file].doc;
    const seq = doc.getIn([...A.src.path, 'children'], true);
    if (!YAML.isSeq(seq)) return status('この分割は、ここでは移動できません（テンプレートの中の分割など）', true);
    const r0 = Array.isArray(A.node?.ratio) && A.node.ratio.length === kids.length ? A.node.ratio : null;
    const ent = kids.map((k, n) => ({ len: L(k), str: !!(r0 && typeof r0[n] === 'string'), node: seq.items[n] }));
    // 動かす向きの後ろ（d > 0 なら上・左）に空きを足し、動かす先の空きを縮める（先の空きは離れていてもよい。間のボックスはずれる）
    const growAt = d > 0 ? i - 1 : j + 1;
    const grow = d > 0 ? (g.bi === i - 1 ? g.before : null) : g.ai === j + 1 ? g.after : null;
    const shrink = d > 0 ? g.after : g.before;
    const shrinkAt = d > 0 ? g.ai : g.bi;
    const a = Math.abs(d);
    let add = a;
    if (shrink && L(shrink) - a < pxToUnit(3)) {
      // 空きを使い切った：空きのボックスを消す（間の gap の分も、反対側の空きに回す）
      ent[shrinkAt] = null;
      add = L(shrink) + gap;
    } else ent[shrinkAt].len -= a;
    let shiftIdx = 0;
    // 固定していない yaml のグラフを 1 つ動かすときは、空きを作らず、グラフのボックスを伸ばす（グラフは縦（横）に伸びて描き直される）
    const live = i === j && kids[i].kind === 'image' && isGraphSrc(String(kids[i].node?.image ?? '')) && kids[i].node?.graph_fixed == null;
    if (live) ent[i].len += add;
    else if (grow) ent[growAt].len += add;
    else if (add - gap > pxToUnit(3)) {
      // 反対側に空きが無ければ、空きのボックスを作る
      const e = { len: add - gap, str: false, node: doc.createNode({}), fresh: true };
      if (d > 0) {
        ent.splice(i, 0, e);
        shiftIdx = 1;
      } else ent.splice(j + 1, 0, e);
    }
    const kept = ent.filter(Boolean);
    if (d > 0 && ent[shrinkAt + shiftIdx] === null) {
      // 前に作った分で番号がずれるだけ（後ろの空きを消しても、選んだ範囲の番号は変わらない）
    }
    if (d < 0 && ent[shrinkAt] === null) shiftIdx = -1; // 前の空きを消したので、選んだ範囲の番号が 1 つ前にずれる
    seq.items = kept.map((x) => x.node);
    let ratio = kept.map((x) => (x.str ? `${round2(x.len)}${u}` : round4(x.len)));
    if (ratio.every((x) => typeof x === 'string')) ratio[kept.findIndex((x) => x.fresh) >= 0 ? kept.findIndex((x) => x.fresh) : kept.length - 1] = 1;
    setProp(doc, A.src.path, 'ratio', ratio);
    files.add(A.src.file);
    if (shiftIdx) renames.push([A.path, i, shiftIdx]);
  }
  // 選んでいたボックスの path（番号）を、ずれた分だけ直す
  const fix = (p) => {
    for (const [ap, i0, sh] of renames) {
      const pre = `${ap}.`;
      if (!p.startsWith(pre)) continue;
      const rest = p.slice(pre.length);
      const m = /^(\d+)(.*)$/.exec(rest);
      if (m && +m[1] >= i0) return `${pre}${+m[1] + sh}${m[2]}`;
    }
    return p;
  };
  const nextSel = (S.sel || []).map(fix);
  await Promise.all([...files].map((f) => fileChanged(f)));
  setSel(nextSel.filter((p) => findBox(p)));
  applyView();
  renderProps();
}
// 分ける位置：引いた線が横切るボックスの端が近く（6px 以内）にあれば、その端の位置ちょうどにする。
// 線が横切らないボックスの端には寄せない（列ごとに段の高さがわずかに違うとき、別の列の端に合ってしまうため）
export function lineCut(raw, p, dir) {
  const [a, c] = dir === 'rows' ? ['x', 'y'] : ['y', 'x'];
  const [la, lc] = dir === 'rows' ? ['w', 'h'] : ['h', 'w'];
  const lo = Math.min(raw[a], p[a]) + pxToUnit(2);
  const hi = Math.max(raw[a], p[a]) - pxToUnit(2);
  let best = null;
  for (const { rect: r } of (curSlide()?.boxes || []).filter((b) => isLeaf(b) && !b.free)) {
    if (r[a] + r[la] <= lo || r[a] >= hi) continue;
    for (const v of [r[c], r[c] + r[lc]]) if (Math.abs(v - raw[c]) <= pxToUnit(6) && (best == null || Math.abs(v - raw[c]) < Math.abs(best - raw[c]))) best = v;
  }
  return best == null ? raw : { ...raw, [c]: best };
}
// 線が通るボックス：分ける位置（横に引けば始めた高さ）で、引いた範囲にかかるボックス。
// 始めた位置はボックスの中でなくてよい（境界の上・スライドの外から引き始めてよい）。端に触れるだけのボックスと、
// 線がボックスの端のすぐ近く（6px 以内）を通るボックスは分けない（列ごとに段の高さがわずかに違うとき、境目に沿って引いた線で、隣のボックスが薄く切れるため）
export function lineBoxes(b0, p0, p, dir) {
  const slide = curSlide();
  const out = [];
  const touch = pxToUnit(2);
  const lo = Math.min(dir === 'rows' ? p0.x : p0.y, dir === 'rows' ? p.x : p.y);
  const hi = Math.max(dir === 'rows' ? p0.x : p0.y, dir === 'rows' ? p.x : p.y);
  for (const b of slide?.boxes || []) {
    if (S.layer !== 'main' || !b.src || b.free || !['text', 'image', 'empty'].includes(b.kind)) continue;
    const r = b.rect;
    const [s0, len, v] = dir === 'rows' ? [r.y, r.h, p0.y] : [r.x, r.w, p0.x];
    const edge = Math.min(pxToUnit(6), len / 4);
    const on = s0 + edge < v && v < s0 + len - edge;
    const [a0, a1] = dir === 'rows' ? [r.x, r.x + r.w] : [r.y, r.y + r.h];
    if (on && a1 > lo + touch && a0 < hi - touch) out.push(b);
  }
  return out;
}
// ボックスの中身（文字・画像）が見えている位置の中心（スライドの単位）。測れなければ null
function contentCenter(b, dir) {
  if (b.kind === 'image') {
    const img = curSlide()?.elements.find((e) => e.path === b.path && e.type === 'image' && !e.background && !e.icon);
    if (!img) return null;
    return dir === 'rows' ? img.rect.y + img.rect.h / 2 : img.rect.x + img.rect.w / 2;
  }
  if (b.kind === 'text') {
    const doc = $('#frame')?.contentDocument;
    const el = doc && [...doc.querySelectorAll('.txt')].find((x) => x.dataset.path === b.path);
    const inner = el?.firstElementChild;
    const sec = el?.closest('section.slide');
    if (!inner || !sec || !S.layout) return null;
    const sr = sec.getBoundingClientRect();
    if (!(sr.width > 0 && sr.height > 0)) return null;
    let minL = Infinity;
    let maxR = -Infinity;
    let minT = Infinity;
    let maxB = -Infinity;
    const addRect = (q) => {
      if (q.width < 0.5 && q.height < 0.5) return;
      if (q.left < minL) minL = q.left;
      if (q.right > maxR) maxR = q.right;
      if (q.top < minT) minT = q.top;
      if (q.bottom > maxB) maxB = q.bottom;
    };
    const range = doc.createRange();
    const tw = doc.createTreeWalker(inner, NodeFilter.SHOW_TEXT);
    for (let tn = tw.nextNode(); tn; tn = tw.nextNode()) {
      if (!tn.nodeValue || !tn.nodeValue.trim()) continue;
      range.selectNodeContents(tn);
      for (const q of range.getClientRects()) addRect(q);
    }
    for (const im of inner.querySelectorAll('img')) addRect(im.getBoundingClientRect());
    if (!Number.isFinite(minL)) return null;
    return dir === 'rows'
      ? (((minT + maxB) / 2 - sr.top) / sr.height) * S.layout.height
      : (((minL + maxR) / 2 - sr.left) / sr.width) * S.layout.width;
  }
  return null;
}
// 線が通るボックスを、同じ位置でそれぞれ 2 つに分ける
export async function splitAtLines(boxes, p0, dir) {
  setSel([]);
  // 1 つ分けると枠の組み方が変わり、ほかのボックスの番号や大きさがずれる（プレビューも描き直し中になる）。
  // そこで、分ける前に、線の上の各ボックスの真ん中の位置と、中身を残す側を覚えておき、分けるたびに、その位置のボックスを探し直す
  const cut = dir === 'rows' ? p0.y : p0.x;
  const spots = boxes.map((b) => {
    const c = contentCenter(b, dir);
    return {
      x: dir === 'rows' ? b.rect.x + b.rect.w / 2 : p0.x,
      y: dir === 'rows' ? p0.y : b.rect.y + b.rect.h / 2,
      at: c != null ? (c < cut ? 0 : 1) : null,
    };
  });
  let n = 0;
  for (const q of spots) {
    const b = (curSlide()?.boxes || []).find((x) => x.src && !x.free && ['text', 'image', 'empty'].includes(x.kind)
      && x.rect.x < q.x && q.x < x.rect.x + x.rect.w && x.rect.y < q.y && q.y < x.rect.y + x.rect.h);
    if (!b) continue;
    // 線が通るボックスをいくつ分けても、1 回の操作として記録する（⌘Z 1 回で全部戻る）
    if (n > 0) S.mergeHist = true;
    await splitAtLine(b, p0, dir, q.at);
    n++;
  }
  if (n > 1) status(`${n} 個のボックスを同じ位置で分割しました`);
}
function splitAtLine(b, p0, dir, at = null) {
  const r = b.rect;
  const t = dir === 'rows' ? (p0.y - r.y) / r.h : (p0.x - r.x) / r.w; // 引いた線の位置ちょうどで分ける
  setSel([]);
  // 中身（文字・画像）は、見えている位置の中心が線のどちら側にあるかで残す側を決める（測れないときは広い方に残す）
  if (at == null) {
    const c = contentCenter(b, dir);
    at = c != null ? (c < (dir === 'rows' ? p0.y : p0.x) ? 0 : 1) : (t < 0.5 ? 1 : 0);
  }
  return splitBox(b, dir, 2, 1, [round4(t), round4(1 - t)], at);
}

// ---- 分割の境界：境界の線をドラッグして、隣り合う 2 つの部分の長さを変える（ほかの部分の長さは変えない）
export function splitEdgeAt(e) {
  const slide = curSlide();
  if (!slide || !S.view || S.layer !== 'main' || freeOnly()) return null;
  const { x, y } = canvasPoint(e);
  // 自由な位置の要素（テキストボックス・直線・矢印・曲線）の上では、背後の分割の境界線ドラッグより前面の要素の選択・操作を優先する
  if (freeAt(slide, x, y)) return null;
  const tol = pxToUnit(5);
  let best = null;
  let end = null; // 並びのいちばん上・下（左・右）の縁。境界が無いときだけ使う
  for (const p of slide.boxes) {
    const dir = p.node?.split;
    if (p.kind !== 'split' || !p.src || p.free || (dir !== 'rows' && dir !== 'cols')) continue;
    const kids = slide.boxes.filter((b) => b.parent === p.path);
    if (kids.length < 2 || kids.length !== (p.node.children || []).length) continue;
    const R = p.rect;
    for (let i = 0; i + 1 < kids.length; i++) {
      const a = kids[i].rect;
      const b = kids[i + 1].rect;
      const at = dir === 'rows' ? (a.y + a.h + b.y) / 2 : (a.x + a.w + b.x) / 2;
      const hit = dir === 'rows' ? Math.abs(y - at) <= tol && x >= R.x && x <= R.x + R.w : Math.abs(x - at) <= tol && y >= R.y && y <= R.y + R.h;
      if (hit && (!best || p.depth > best.p.depth)) best = { p, kids, i, dir, at };
    }
    // いちばん上（左）の縁：内側へドラッグすると、先頭に新しい空きの行（列）を足す
    const first = kids[0].rect;
    const atS = dir === 'rows' ? first.y : first.x;
    const hitS = dir === 'rows' ? Math.abs(y - atS) <= tol && x >= first.x && x <= first.x + first.w : Math.abs(x - atS) <= tol && y >= first.y && y <= first.y + first.h;
    if (hitS && (!end || p.depth > end.p.depth)) end = { p, kids, i: 0, dir, at: atS, start: true };
    // いちばん下（右）の縁：ドラッグで縮めると、空いた分が新しい空きのボックスになる（resizeAlong）
    const last = kids[kids.length - 1].rect;
    const atE = dir === 'rows' ? last.y + last.h : last.x + last.w;
    const hitE = dir === 'rows' ? Math.abs(y - atE) <= tol && x >= last.x && x <= last.x + last.w : Math.abs(x - atE) <= tol && y >= last.y && y <= last.y + last.h;
    if (hitE && (!end || p.depth > end.p.depth)) end = { p, kids, i: kids.length - 1, dir, at: atE, end: true };
  }
  if (best || end) return best || end;
  // 上下（左右）に分けた中にないボックスの上・下（左・右）の縁：内側へドラッグすると、ボックスを分けて空きのボックスを足す
  for (const b of slide.boxes) {
    if (!b.src || b.free || !isLeaf(b)) continue;
    const r = b.rect;
    for (const dir of ['rows', 'cols']) {
      if (sizeCtrl(b, dir)) continue; // 分けた中にあるものは、上の境界・縁で扱う
      const atS = dir === 'rows' ? r.y : r.x;
      const hitS = dir === 'rows' ? Math.abs(y - atS) <= tol && x >= r.x && x <= r.x + r.w : Math.abs(x - atS) <= tol && y >= r.y && y <= r.y + r.h;
      if (hitS) return { p: null, leaf: b, kids: [b], i: 0, dir, at: atS, start: true };
      const at = dir === 'rows' ? r.y + r.h : r.x + r.w;
      const hit = dir === 'rows' ? Math.abs(y - at) <= tol && x >= r.x && x <= r.x + r.w : Math.abs(x - at) <= tol && y >= r.y && y <= r.y + r.h;
      if (hit) return { p: null, leaf: b, kids: [b], i: 0, dir, at, end: true };
    }
  }
  return null;
}
// 複数選択しているとき、同じ並びで連続する行（列）を選んでいるなら [先頭, 末尾] を返す
function edgeSelRange(ed, sel) {
  if (!ed.p || sel.length < 2) return null;
  const hits = [];
  for (let j = 0; j < ed.kids.length; j++) if (sel.some((b) => within(b, ed.kids[j]))) hits.push(j);
  if (!hits.length) return null;
  const a = hits[0];
  const b = hits[hits.length - 1];
  if (b - a + 1 !== hits.length) return null;
  return [a, b];
}
// この境界・外周をドラッグしたときの実効モードと対象範囲を決める。
// ・複数選択しているとき：選択範囲に含まれるものだけが動く。パネルでモードを選んでいればそれを使い、
//   選んでいなければ外周ラインは 'slide'、内側の境界線は 'ratio' を既定にする。
// ・未選択または 1 つだけ選択のとき：内側の境界線は常に 'ratio'（両隣のみ）、外周は常に 'margin'（接する 1 ボックスに余白を作る）。
export function resolveEdgeOp(ed) {
  if (ed.leaf) {
    if (ed.multiBlock) return { mode: 'none' };
    return { mode: 'margin', side: ed.start ? 'before' : 'after', range: [0, 0] };
  }
  if (ed.multiBlock) return { mode: 'none' };
  if (ed.selRange) {
    const [a, b] = ed.selRange;
    let side = 'none';
    if (ed.start) side = a === 0 ? 'before' : 'none';
    else if (ed.end) side = b === ed.kids.length - 1 ? 'after' : 'none';
    else if (ed.i === b) side = 'after';
    else if (ed.i + 1 === a) side = 'before';
    else if (ed.i >= a && ed.i < b) side = 'inner';
    if (side === 'none') return { mode: 'none' };
    const isOuter = side === 'before' || side === 'after';
    let mode = S.edgeMode || (isOuter ? 'slide' : 'ratio');
    if (side === 'inner') mode = 'ratio';
    return { mode, side, range: [a, b] };
  }
  if (ed.start || ed.end) return { mode: 'margin', side: ed.start ? 'before' : 'after', range: [ed.i, ed.i] };
  return { mode: 'ratio', side: 'inner', range: [ed.i, ed.i] };
}
// 境界を pos まで動かしたときの位置（両側の部分が細くなりすぎないように止める）
function edgePos(ed, pos) {
  const op = resolveEdgeOp(ed);
  if (op.mode === 'none') return ed.at;
  const k = (b) => (ed.dir === 'rows' ? [b.rect.y, b.rect.h] : [b.rect.x, b.rect.w]);
  const m0 = pxToUnit(12);
  const need = (b) => (ed.dir === 'rows' ? textNeed(b) || 0 : 0);
  const minOf = (b) => (isEmptySpace(b) ? 0 : Math.max(m0, need(b)));
  if (op.mode === 'ratio') {
    if (ed.start || ed.end) return ed.at;
    const [s0] = k(ed.kids[ed.i]);
    const [s1, l1] = k(ed.kids[ed.i + 1]);
    const lo = Math.min(s0 + minOf(ed.kids[ed.i]), ed.at);
    const hi = Math.max(s1 + l1 - minOf(ed.kids[ed.i + 1]), ed.at);
    return Math.max(lo, Math.min(hi, pos));
  }
  const [a, b] = op.range;
  if (op.mode === 'slide') {
    let roomBefore = 0;
    for (let j = a - 1; j >= 0 && isEmptySpace(ed.kids[j]); j--) roomBefore += k(ed.kids[j])[1];
    let roomAfter = 0;
    for (let j = b + 1; j < ed.kids.length && isEmptySpace(ed.kids[j]); j++) roomAfter += k(ed.kids[j])[1];
    return Math.max(ed.at - roomBefore, Math.min(ed.at + roomAfter, pos));
  }
  let sum = 0;
  let minScale = 0;
  for (let j = a; j <= b; j++) {
    const lj = k(ed.kids[j])[1];
    sum += lj;
    if (lj > 0) minScale = Math.max(minScale, minOf(ed.kids[j]) / lj);
  }
  const shrinkMax = sum * (1 - Math.min(1, minScale));
  if (op.mode === 'margin') {
    if (op.side === 'before') return Math.max(ed.at, Math.min(ed.at + shrinkMax, pos));
    return Math.max(ed.at - shrinkMax, Math.min(ed.at, pos));
  }
  if (op.mode === 'trim') {
    if (op.side === 'after') {
      const lo = ed.end ? ed.at : ed.at - shrinkMax;
      const hi = !ed.end && isEmptySpace(ed.kids[b + 1]) ? ed.at + k(ed.kids[b + 1])[1] : ed.at;
      return Math.max(lo, Math.min(hi, pos));
    }
    const hi = ed.start ? ed.at : ed.at + shrinkMax;
    const lo = !ed.start && isEmptySpace(ed.kids[a - 1]) ? ed.at - k(ed.kids[a - 1])[1] : ed.at;
    return Math.max(lo, Math.min(hi, pos));
  }
  // mode === 'scale'
  if (op.side === 'after') {
    const lo = ed.at - shrinkMax;
    const hi = ed.end ? ed.at : Math.max(k(ed.kids[b + 1])[0] + k(ed.kids[b + 1])[1] - minOf(ed.kids[b + 1]), ed.at);
    return Math.max(lo, Math.min(hi, pos));
  }
  const hi = ed.at + shrinkMax;
  const lo = ed.start ? ed.at : Math.min(k(ed.kids[a - 1])[0] + minOf(ed.kids[a - 1]), ed.at);
  return Math.max(lo, Math.min(hi, pos));
}
export function edgeGuide(ed, pos) {
  const R = (ed.p || ed.leaf).rect;
  return ed.dir === 'rows' ? { x1: R.x, y1: pos, x2: R.x + R.w, y2: pos } : { x1: pos, y1: R.y, x2: pos, y2: R.y + R.h };
}
// 複数のボックスを選んでいるときは、選んだボックスを含む分割のうち、同じ向きで同じ位置にある境界・外周もまとめて動かす。
// 複数選択中に選択外の線をドラッグした場合は動かさない（選択されたもののみが動く）
export function linkedEdges(ed) {
  const sel = (S.sel || []).map(findBox).filter(Boolean);
  if (sel.length < 2) return [ed];
  if (!ed.p) {
    if (!sel.some((b) => b.path === ed.leaf?.path)) return [{ ...ed, multiBlock: true }];
    return [ed];
  }
  const slide = curSlide();
  const tol = pxToUnit(3);
  const out = [];
  for (const p of slide.boxes) {
    if (p.kind !== 'split' || !p.src || p.free || p.node?.split !== ed.dir) continue;
    if (!sel.some((b) => within(b, p))) continue;
    const kids = slide.boxes.filter((b) => b.parent === p.path);
    if (kids.length < 2 || kids.length !== (p.node.children || []).length) continue;
    const first = kids[0].rect;
    const atS = ed.dir === 'rows' ? first.y : first.x;
    if (Math.abs(atS - ed.at) <= tol) {
      const sub = { p, kids, i: 0, dir: ed.dir, at: atS, start: true };
      sub.selRange = edgeSelRange(sub, sel);
      if (resolveEdgeOp(sub).mode !== 'none') out.push(sub);
      continue;
    }
    const last = kids[kids.length - 1].rect;
    const atE = ed.dir === 'rows' ? last.y + last.h : last.x + last.w;
    if (Math.abs(atE - ed.at) <= tol) {
      const sub = { p, kids, i: kids.length - 1, dir: ed.dir, at: atE, end: true };
      sub.selRange = edgeSelRange(sub, sel);
      if (resolveEdgeOp(sub).mode !== 'none') out.push(sub);
      continue;
    }
    for (let i = 0; i + 1 < kids.length; i++) {
      const a = kids[i].rect;
      const b = kids[i + 1].rect;
      const at = ed.dir === 'rows' ? (a.y + a.h + b.y) / 2 : (a.x + a.w + b.x) / 2;
      if (Math.abs(at - ed.at) <= tol) {
        const sub = { p, kids, i, dir: ed.dir, at };
        sub.selRange = edgeSelRange(sub, sel);
        if (resolveEdgeOp(sub).mode !== 'none') out.push(sub);
      }
    }
  }
  if (!out.length) return [{ ...ed, multiBlock: true }];
  // 同じ向きの入れ子がある場合、外側と内側を二重に動かさない（最も深い対象のみ残す）
  const filtered = out.filter((e) => !out.some((o) => o !== e && o.p.path.startsWith(`${e.p.path}.`)));
  return filtered.length ? filtered : out;
}
// 動かす量。どの境界も、両側のボックスが細くなりすぎない範囲にする
export function edgeDelta(eds, pos) {
  let d = pos - eds[0].at;
  for (const e of eds) {
    const ok = edgePos(e, e.at + d) - e.at;
    if (Math.abs(ok) < Math.abs(d)) d = ok;
  }
  return d;
}
export function moveSplitEdges(eds, pos) {
  const d = edgeDelta(eds, pos);
  if (Math.abs(d) < 1e-4) return;
  if (eds.length === 1 && eds[0].leaf) {
    const e = eds[0];
    if (e.start) return splitOffStart(e.leaf, e.dir, d);
    const L = e.dir === 'rows' ? e.leaf.rect.h : e.leaf.rect.w;
    return splitOffEnd(e.leaf, e.dir, L + d);
  }
  const files = new Set();
  for (const e of eds) {
    applyEdgeOp(e, d);
    files.add(e.p.src.file);
  }
  return Promise.all([...files].map((f) => fileChanged(f)));
}
// items: [{ orig: number|null, len: number }] の並びで children・ratio・選択パスを更新する
export function writeSplitItems(p, kids, items) {
  const u = S.layout.unit;
  const kept = items.filter((it) => it.orig == null || !isEmptySpace(kids[it.orig]) || it.len >= 0.01);
  const r0 = Array.isArray(p.node?.ratio) && p.node.ratio.length === kids.length ? p.node.ratio : null;
  const ratio = kept.map((it) => (it.orig == null || (r0 && typeof r0[it.orig] === 'string') ? `${round2(it.len)}${u}` : round4(it.len)));
  if (ratio.every((x) => typeof x === 'string')) {
    const j = kept.map((it, idx) => [it, idx]).reverse().find(([it]) => it.orig == null || isEmptySpace(kids[it.orig]))?.[1] ?? ratio.length - 1;
    ratio[j] = 1;
  }
  const doc = S.files[p.src.file].doc;
  const seq = doc.getIn([...p.src.path, 'children'], true);
  if (p.src.mode === 'direct' && YAML.isSeq(seq) && seq.items.length === kids.length) {
    const origNodes = [...seq.items];
    seq.items = kept.map((it) => {
      if (it.orig != null) return origNodes[it.orig];
      const emptyNode = doc.createNode({});
      emptyNode.flow = true;
      return emptyNode;
    });
  } else {
    const cur = plain(p.node.children || []);
    setProp(doc, p.src.path, 'children', kept.map((it) => (it.orig != null ? cur[it.orig] : {})));
  }
  setProp(doc, p.src.path, 'ratio', ratio);
  const pre = `${p.path}.`;
  const idxMap = new Map();
  kept.forEach((it, idx) => { if (it.orig != null) idxMap.set(it.orig, idx); });
  const remap = (x) => {
    if (!x.startsWith(pre)) return x;
    const rest = x.slice(pre.length).split('.');
    const next = idxMap.get(+rest[0]);
    if (next == null) return null;
    rest[0] = String(next);
    return pre + rest.join('.');
  };
  if (S.inline?.path) S.inline.path = remap(S.inline.path) || S.inline.path;
  setSel((S.sel || []).map(remap).filter(Boolean));
}
function applyEdgeOp(ed, d) {
  const op = resolveEdgeOp(ed);
  if (op.mode === 'none') return;
  const L = (x) => (ed.dir === 'rows' ? x.rect.h : x.rect.w);
  const items = ed.kids.map((kid, j) => ({ orig: j, len: L(kid) }));
  if (op.mode === 'ratio') {
    items[ed.i].len += d;
    items[ed.i + 1].len -= d;
    return writeSplitItems(ed.p, ed.kids, items);
  }
  const [a, b] = op.range;
  if (op.mode === 'slide') {
    if (d > 0) {
      let need = d;
      for (let j = b + 1; j < items.length && need > 1e-6 && isEmptySpace(ed.kids[j]); j++) {
        const take = Math.min(items[j].len, need);
        items[j].len -= take;
        need -= take;
      }
      if (a > 0 && isEmptySpace(ed.kids[a - 1])) items[a - 1].len += d;
      else items.splice(a, 0, { orig: null, len: d });
    } else {
      let need = -d;
      for (let j = a - 1; j >= 0 && need > 1e-6 && isEmptySpace(ed.kids[j]); j--) {
        const take = Math.min(items[j].len, need);
        items[j].len -= take;
        need -= take;
      }
      if (b + 1 < items.length && isEmptySpace(ed.kids[b + 1])) items[b + 1].len += -d;
      else items.splice(b + 1, 0, { orig: null, len: -d });
    }
    return writeSplitItems(ed.p, ed.kids, items);
  }
  const sum = items.slice(a, b + 1).reduce((s, it) => s + it.len, 0);
  if (!(sum > 0)) return;
  if (op.mode === 'margin') {
    const amt = Math.abs(d);
    const scale = Math.max(0, (sum - amt) / sum);
    for (let j = a; j <= b; j++) items[j].len *= scale;
    if (op.side === 'before') items.splice(a, 0, { orig: null, len: amt });
    else items.splice(b + 1, 0, { orig: null, len: amt });
    return writeSplitItems(ed.p, ed.kids, items);
  }
  if (op.mode === 'trim') {
    if (op.side === 'after') {
      const scale = (sum + d) / sum;
      for (let j = a; j <= b; j++) items[j].len *= scale;
      items[b + 1].len = Math.max(0, items[b + 1].len - d);
    } else {
      const scale = (sum - d) / sum;
      for (let j = a; j <= b; j++) items[j].len *= scale;
      items[a - 1].len = Math.max(0, items[a - 1].len + d);
    }
    return writeSplitItems(ed.p, ed.kids, items);
  }
  // mode === 'scale'
  if (op.side === 'after') {
    const scale = (sum + d) / sum;
    for (let j = a; j <= b; j++) items[j].len *= scale;
    if (d > 0) items[b + 1].len = Math.max(0, items[b + 1].len - d);
    else if (b + 1 < items.length && isEmptySpace(ed.kids[b + 1])) items[b + 1].len += -d;
    else items.splice(b + 1, 0, { orig: null, len: -d });
  } else {
    const scale = (sum - d) / sum;
    for (let j = a; j <= b; j++) items[j].len *= scale;
    if (d < 0) items[a - 1].len = Math.max(0, items[a - 1].len + d);
    else if (a > 0 && isEmptySpace(ed.kids[a - 1])) items[a - 1].len += d;
    else items.splice(a, 0, { orig: null, len: d });
  }
  return writeSplitItems(ed.p, ed.kids, items);
}

export const normRect = (p, q) => ({ x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(q.x - p.x), h: Math.abs(q.y - p.y) });
// スライドの free: の最後に 1 つ足し、その場所（パス）を返す。描き直しは呼んだ側で行う
export function pushFree(slideId, item) {
  const i = S.layout.slides.findIndex((s) => s.id === slideId);
  const doc = S.files['layout.yaml']?.doc;
  if (i < 0 || !doc) return null;
  const node = doc.createNode(item);
  node.flow = true;
  const list = doc.getIn(['slides', i, 'free'], true);
  let k = 0;
  if (YAML.isSeq(list)) {
    k = list.items.length;
    list.items.push(node);
  } else {
    const seq = doc.createNode([]);
    seq.items.push(node);
    doc.setIn(['slides', i, 'free'], seq);
  }
  return `${slideId}/free${k}`;
}
// 線を 1 つ足し、それを選ぶ（テキストボックスは free-type.js）
export async function addFree(item) {
  const p = pushFree(S.slideId, item);
  if (!p) return;
  setTool(null);
  await fileChanged('layout.yaml');
  select(p);
}
// ドラッグで動かした自由な要素を書き込む。end：線のその番号の点だけを動かす（0 は始点）。shift：横か縦にまっすぐ
export function moveFree(box, dx, dy, end, shift) {
  if (box.kind === 'arrow') return edit(box, 'arrow', movedPts(box, dx, dy, end, shift).flat().map(round2));
  return editMany(box, [['x', round2(box.rect.x + dx)], ['y', round2(box.rect.y + dy)]]);
}
// ---- グループ：自由な位置のテキストボックス（親）から、十字のレールの上に子のテキストボックスを足す。
// 子は group: 親の id を持ち、親の左上を通る横の線か縦の線の上にだけ動かせる。親を動かすと、子も一緒に動く
export const isFreeText = (b) => !!(b && b.free && b.src && b.kind !== 'arrow' && !isShape(b));
// テキストボックスの縁（内側の幅 6px の帯）の上か。縁はボックスを選ぶ・動かす所、内側は文字を書く所（PowerPoint と同じ）
const FREE_EDGE_PX = 6;
export function onFreeEdge(b, e) {
  if (!isFreeText(b) || !S.ppu) return false;
  const p = unrot(b, canvasPoint(e));
  const band = FREE_EDGE_PX / (S.ppu * (S.view?.s || 1));
  const r = b.rect;
  const d = Math.min(p.x - r.x, r.x + r.w - p.x, p.y - r.y, r.y + r.h - p.y);
  return d >= -band && d <= band;
}
export function groupParentOf(box) {
  const g = box?.node?.group;
  if (!g) return null;
  return curSlide().boxes.find((b) => isFreeText(b) && b.id === g && b.path !== box.path) || null;
}
export function groupChildrenOf(box) {
  if (!box?.id) return [];
  return curSlide().boxes.filter((b) => isFreeText(b) && b.node?.group === box.id && b.path !== box.path);
}
// box を親にするときの id（無ければ、このページで使っていない名前を付けて書く。描き直しは呼んだ側で行う）
export function groupIdOf(box) {
  if (box.id) return box.id;
  const used = new Set(curSlide().boxes.map((b) => b.id).filter(Boolean));
  let k = 1;
  while (used.has(`g${k}`)) k++;
  setProp(S.files[box.src.file].doc, box.src.path, 'id', `g${k}`);
  return `g${k}`;
}
// box と同じグループのほかのボックス（親と子すべて）。グループに入っていなければ空
export function groupMates(box) {
  if (!isFreeText(box)) return [];
  const root = groupParentOf(box) || box;
  return [root, ...groupChildrenOf(root)].filter((b) => b.path !== box.path);
}
// すでにある自由な位置のボックス refs の、すぐ外（reach まで）に p があるとき、その隣の同じ大きさの場所 { rect, ref, side: [横, 縦] }。
// スライドからはみ出す所・blocks のどれかに重なる所・回したボックスの隣は、対象にしない。無ければ null
export function besideSpot(p, refs, blocks, reach) {
  const { width: W, height: H } = S.layout;
  const eps = 0.02;
  const inside = (r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
  if (blocks.some((b) => inside(b.rect))) return null;
  let best = null;
  for (const b of refs) {
    if (b.rotate) continue;
    const r = b.rect;
    for (const [dx, dy, dist] of [[1, 0, p.x - r.x - r.w], [-1, 0, r.x - p.x], [0, 1, p.y - r.y - r.h], [0, -1, r.y - p.y]]) {
      const q = { ...r, x: r.x + dx * r.w, y: r.y + dy * r.h };
      if (dist < 0 || dist > reach || !inside(q) || (best && best.dist <= dist)) continue;
      if (q.x < -eps || q.y < -eps || q.x + q.w > W + eps || q.y + q.h > H + eps) continue;
      if (blocks.some(({ rect: o }) => q.x < o.x + o.w - eps && o.x < q.x + q.w - eps && q.y < o.y + o.h - eps && o.y < q.y + q.h - eps)) continue;
      best = { rect: q, ref: b, side: [dx, dy], dist };
    }
  }
  return best;
}
// 子を動かすときの、レールに沿った移動量（親の左上を通る縦の線と横の線のうち、近いほうに乗せる）
export function railDelta(d, dx, dy) {
  if (!d.rail) return { dx, dy };
  const r = d.box.rect;
  let nx = r.x + dx;
  let ny = r.y + dy;
  if (Math.abs(nx - d.rail.x) <= Math.abs(ny - d.rail.y)) nx = d.rail.x;
  else ny = d.rail.y;
  return { dx: nx - r.x, dy: ny - r.y };
}
// 自由な位置のテキストボックスを、スライドの外に出さない（縁で止める）。すでに外にあるときは、内側へ戻る向きだけ動かせる
export function clampFree(box, { dx, dy }) {
  const r = box.rect;
  const W = S.layout.width;
  const H = S.layout.height;
  const fit = (v, d, len, max) => {
    const lo = Math.min(0, v);
    const hi = Math.max(max - len, v);
    return Math.min(Math.max(v + d, lo), Math.max(lo, hi)) - v;
  };
  return { dx: fit(r.x, dx, r.w, W), dy: fit(r.y, dy, r.h, H) };
}
// レールのガイド（親の左上を通る十字の線）
export function railGuides(rail) {
  const W = S.layout.width;
  const H = S.layout.height;
  return { guides: [{ x1: 0, y1: rail.y, x2: W, y2: rail.y, dash: true }, { x1: rail.x, y1: 0, x2: rail.x, y2: H, dash: true }] };
}
// グループの親（親ならそれ自身）。グループに入っていなければ null
function groupRootOf(box) {
  if (!isFreeText(box)) return null;
  if (box.node?.group) return groupParentOf(box);
  return groupChildrenOf(box).length ? box : null;
}
// 子が親のどちらのレールに乗っているか：'rows'（縦の線＝上下に並ぶ）・'cols'（横の線＝左右に並ぶ）。親は null
const RAIL_EPS = 0.005;
function railAxis(root, b) {
  if (b.path === root.path) return null;
  if (Math.abs(b.rect.x - root.rect.x) < RAIL_EPS) return 'rows';
  if (Math.abs(b.rect.y - root.rect.y) < RAIL_EPS) return 'cols';
  return null;
}
// ⌘クリックで選べる組か。よければ { root, axis }、だめならエラーの文
export function groupSelCheck(boxes) {
  if (boxes.some((b) => !isFreeText(b))) return 'グループのテキストボックスだけを、⌘クリックで同時に選択できます';
  const roots = new Set(boxes.map((b) => groupRootOf(b)?.path || null));
  if (roots.has(null)) return 'グループに入っていないテキストボックスは、⌘クリックで同時に選択できません';
  if (roots.size > 1) return '別のグループのテキストボックスは、同時に選択できません';
  const root = groupRootOf(boxes[0]);
  const axes = new Set(boxes.map((b) => railAxis(root, b)).filter(Boolean));
  if (axes.size > 1) return '上下に並んだボックスと左右に並んだボックスは、同時に選択できません';
  return { root, axis: [...axes][0] || null };
}
export function groupMultiSelect(b) {
  const cur = (S.sel || []).map(findBox).filter(Boolean);
  if (cur.some((x) => x.path === b.path)) {
    const rest = cur.filter((x) => x.path !== b.path);
    setSel(rest.map((x) => x.path));
  } else {
    const next = cur.length ? [...cur, b] : [b];
    // ふつうのボックスもテキストボックスも、いっしょに選べる。等間隔モードは、同じグループの同じ並びを選んだときだけ（evenSel）
    setSel(next.map((x) => x.path));
  }
  applyView();
  renderProps();
}
// 等間隔モードの向き。親の group_even に書く：書かなければ上下左右とも等間隔（既定）、false なら個別に動かす、'rows'・'cols' ならその向きだけ
export function evenAxes(root) {
  const v = root?.node?.group_even;
  return v == null || v === true ? ['rows', 'cols'] : v === false ? [] : [].concat(v);
}
// 親と、その向きのレールに乗った子を、並びの順に
function evenMembers(root, axis) {
  const pos = axis === 'rows' ? 'y' : 'x';
  return [root, ...groupChildrenOf(root).filter((b) => railAxis(root, b) === axis)].sort((a, b) => a.rect[pos] - b.rect[pos]);
}
// 間隔 g（ボックスの縁と縁のあいだ）で並べたときの、各ボックスの位置。親は動かさない
export function evenPositions(members, root, axis, g) {
  const pos = axis === 'rows' ? 'y' : 'x';
  const size = axis === 'rows' ? 'h' : 'w';
  const ri = members.findIndex((b) => b.path === root.path);
  const at = members.map((b) => b.rect[pos]);
  for (let i = ri + 1; i < members.length; i++) at[i] = at[i - 1] + members[i - 1].rect[size] + g;
  for (let i = ri - 1; i >= 0; i--) at[i] = at[i + 1] - g - members[i].rect[size];
  return at;
}
// 子 b を、並びの向きに target（位置）へ動かしたときの間隔（親は動かさず、間隔をそろえたまま広げる・縮める）
export function evenGapFor(members, root, axis, b, target) {
  const pos = axis === 'rows' ? 'y' : 'x';
  const size = axis === 'rows' ? 'h' : 'w';
  const ri = members.findIndex((x) => x.path === root.path);
  const k = members.findIndex((x) => x.path === b.path);
  if (k < 0 || k === ri) return null;
  let g;
  if (k > ri) {
    let sum = 0;
    for (let j = ri; j < k; j++) sum += members[j].rect[size];
    g = (target - root.rect[pos] - sum) / (k - ri);
  } else {
    let sum = 0;
    for (let j = k; j < ri; j++) sum += members[j].rect[size];
    g = (root.rect[pos] - sum - target) / (ri - k);
  }
  return Math.max(0, g);
}
// 並び members を at の位置へ動かすときに動くもの [{ b, dx, dy }]。レールの外の子も、並びの子と左端（上端）がそろっていれば、
// いっしょに動かす（行×列に置いたとき、列（行）がずれないように）
function evenMoves(root, axis, members, at) {
  const pos = axis === 'rows' ? 'y' : 'x';
  const by = (d) => (axis === 'rows' ? { dx: 0, dy: d } : { dx: d, dy: 0 });
  const out = members.map((b, i) => ({ b, ...by(at[i] - b.rect[pos]) }));
  for (const b of groupChildrenOf(root)) {
    if (members.some((m) => m.path === b.path)) continue;
    const i = members.findIndex((m) => m.path !== root.path && Math.abs(m.rect[pos] - b.rect[pos]) < RAIL_EPS);
    if (i >= 0) out.push({ b, ...by(at[i] - members[i].rect[pos]) });
  }
  return out.filter((m) => Math.abs(m.dx) > 1e-6 || Math.abs(m.dy) > 1e-6);
}
// 動かしたものを書き込む（1 回の書き込みにまとめる）
export function writeEven(moves) {
  const files = new Set();
  for (const { b, dx, dy } of moves) {
    const doc = S.files[b.src.file].doc;
    if (dx) setProp(doc, b.src.path, 'x', round2(b.rect.x + dx));
    if (dy) setProp(doc, b.src.path, 'y', round2(b.rect.y + dy));
    files.add(b.src.file);
  }
  return Promise.all([...files].map((f) => fileChanged(f)));
}
// グループの動かし方を、等間隔 ⇔ 個別に切り替える（グループ全体。上下も左右も）。等間隔にしたときは、いまの間隔の平均にそろえる
export async function toggleEven(root) {
  const on = !evenAxes(root).length;
  if (on) {
    for (const axis of ['rows', 'cols']) {
      const members = evenMembers(root, axis);
      if (members.length < 3) continue; // 間隔が 1 つだけなら、そろえるものが無い
      const pos = axis === 'rows' ? 'y' : 'x';
      const size = axis === 'rows' ? 'h' : 'w';
      const gaps = members.slice(1).map((b, i) => b.rect[pos] - (members[i].rect[pos] + members[i].rect[size]));
      const g = Math.max(0, gaps.reduce((a, c) => a + c, 0) / gaps.length);
      for (const { b, dx, dy } of evenMoves(root, axis, members, evenPositions(members, root, axis, g))) {
        setProp(S.files[b.src.file].doc, b.src.path, dx ? 'x' : 'y', round2(dx ? b.rect.x + dx : b.rect.y + dy));
      }
    }
  }
  await edit(root, 'group_even', on ? undefined : false);
  status(on ? '等間隔で移動：子を移動すると、親を固定したまま等間隔で間隔を変更します' : '個別に移動：移動した子のみが動きます');
}
// 選んでいるものが 1 つのグループに入っていれば、その親。違えば null
export function groupOfSel() {
  const bs = (S.sel || []).map(findBox);
  if (S.layer !== 'main' || !bs.length || (S.sbSel || []).length) return null;
  const roots = new Set(bs.map((b) => groupRootOf(b)?.path || null));
  return roots.size === 1 && !roots.has(null) ? groupRootOf(bs[0]) : null;
}
// 子 b を、間隔をそろえたまま動かすときの計画 { root, mates, lines }。lines：動かせる向きごとの並び（rep は、その並びで b の代わりに動く子。並びの中なら b 自身）。
// 親・個別に動かすグループ・どの並びともそろっていない子は null
export function evenPlanOf(b) {
  const root = groupRootOf(b);
  if (!root || root.path === b.path) return null;
  const lines = [];
  for (const axis of evenAxes(root)) {
    const pos = axis === 'rows' ? 'y' : 'x';
    const members = evenMembers(root, axis);
    const kids = members.filter((m) => m.path !== root.path);
    const rep = kids.find((m) => m.path === b.path) || (railAxis(root, b) ? null : kids.find((m) => Math.abs(m.rect[pos] - b.rect[pos]) < RAIL_EPS));
    if (rep) lines.push({ axis, members, rep });
  }
  return lines.length ? { root, lines, mates: [root, ...groupChildrenOf(root)] } : null;
}
// b を dx, dy 動かそうとしたときに動くもの [{ b, dx, dy }]。上下にも左右にも動かせる子は、大きく動かしたほうの向きに動く。
// 間隔は 0 より詰めず、並びがスライドの外に出るまでは広げない
export function evenMovesFor(plan, dx, dy) {
  const { root, lines } = plan;
  const want = Math.abs(dx) >= Math.abs(dy) ? 'cols' : 'rows';
  const { axis, members, rep } = lines.find((l) => l.axis === want) || lines[0];
  const pos = axis === 'rows' ? 'y' : 'x';
  const size = axis === 'rows' ? 'h' : 'w';
  const max = axis === 'rows' ? S.layout.height : S.layout.width;
  const ri = members.findIndex((m) => m.path === root.path);
  const len = (a, b) => members.slice(a, b).reduce((s, m) => s + m.rect[size], 0);
  const last = members.length - 1;
  const cap = Math.min(
    ri < last ? (max - root.rect[pos] - len(ri, last + 1)) / (last - ri) : Infinity,
    ri > 0 ? (root.rect[pos] - len(0, ri)) / ri : Infinity,
  );
  const g = Math.min(evenGapFor(members, root, axis, rep, rep.rect[pos] + (axis === 'rows' ? dy : dx)), Math.max(0, cap));
  return evenMoves(root, axis, members, evenPositions(members, root, axis, g));
}
// 子を 1 つだけ動かすときのレール。親の左上を通る十字の上にあれば、その十字。外にあれば、その子の左上を通る十字
export function childRail(b, root) {
  const r = railAxis(root, b) ? root.rect : b.rect;
  return { x: r.x, y: r.y };
}
// 親の下・右・上・左の順に、レールの上の空いた場所を探して、親の文字と書式を写した子を置く
export async function addGroupChild(box) {
  const { file, path } = box.src;
  const doc = S.files[file].doc;
  const slide = curSlide();
  const P = box.rect;
  const W = S.layout.width;
  const H = S.layout.height;
  const others = slide.boxes.filter((b) => isFreeText(b) && b.path !== box.path).map((b) => b.rect);
  const hit = (a, b) => a.x < b.x + b.w - 1e-6 && b.x < a.x + a.w - 1e-6 && a.y < b.y + b.h - 1e-6 && b.y < a.y + a.h - 1e-6;
  let at = null;
  for (const [ux, uy] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) {
    for (let k = 1; !at; k++) {
      const r = { x: P.x + ux * k * P.w, y: P.y + uy * k * P.h, w: P.w, h: P.h };
      if (r.x < -1e-6 || r.y < -1e-6 || r.x + r.w > W + 1e-6 || r.y + r.h > H + 1e-6) break;
      if (!others.some((o) => hit(o, r))) at = r;
    }
    if (at) break;
  }
  if (!at) return status('親のボックスの上下左右に、子を配置できる空きがありません', true);
  const child = plain(toSlide(path, getJS(doc, path))) || {};
  delete child.id;
  // 最初の段落の頭の <space N>（効かない間隔）は写さない
  if (typeof child.text === 'string') child.text = child.text.replace(/^((?:<li(?:\s+hidden)?>|<space\s+[\d.]+\s*(?:pt)?\s*>)*)/i, (m) => m.replace(/<space\s+[\d.]+\s*(?:pt)?\s*>/gi, ''));
  Object.assign(child, { x: round2(at.x), y: round2(at.y), group: groupIdOf(box) });
  const list = doc.getIn(path.slice(0, -1), true);
  const node = doc.createNode(fromSlide(path, child));
  node.flow = true;
  list.items.push(node);
  const k = list.items.length - 1;
  await fileChanged(file);
  select(box.in ? `${box.in}/obj${k}` : `${S.slideId}/free${k}`);
  status('グループに子のテキストボックスを追加しました（移動は親の左上を基準に上下左右のみ）');
}
// 選んだテキストボックスをまとめて 1 つのグループにする（PowerPoint の「グループ化」）。
// 親は、選んだ中ですでに親のもの、無ければいちばん上（同じ高さなら左）のもの。ほかは子にする。
// 選んだボックスが別のグループの親なら、その子も新しいグループに入れる
function groupRoot(b) {
  return groupParentOf(b) || b;
}
export function canMakeGroup(boxes) {
  if (boxes.length < 2 || !boxes.every(isFreeText)) return false;
  const roots = new Set(boxes.map((b) => groupRoot(b).path));
  return roots.size > 1;
}
export async function makeGroup(boxes) {
  if (!canMakeGroup(boxes)) return;
  const parent = boxes.find((b) => groupChildrenOf(b).length && !b.node?.group)
    || [...boxes].sort((a, c) => a.rect.y - c.rect.y || a.rect.x - c.rect.x)[0];
  const { file } = parent.src;
  const doc = S.files[file].doc;
  const id = groupIdOf(parent);
  if (parent.node?.group) setProp(doc, parent.src.path, 'group', undefined);
  const kids = new Map();
  for (const b of boxes) {
    if (b.path === parent.path) continue;
    kids.set(b.path, b);
    for (const c of groupChildrenOf(b)) kids.set(c.path, c);
  }
  for (const c of groupChildrenOf(parent)) kids.delete(c.path);
  const files = new Set([file]);
  for (const b of kids.values()) {
    if (b.path === parent.path) continue;
    setProp(S.files[b.src.file].doc, b.src.path, 'group', id);
    files.add(b.src.file);
  }
  for (const f of files) await fileChanged(f);
  // ボックスの番号は変わらないので、同じものを選んだままにする
  setSel(boxes.map((b) => b.path).filter((x) => findBox(x)));
  applyView();
  renderProps();
  status(`${kids.size + 1} 個のテキストボックスをグループ化しました（親の移動で全体が移動。⌘Z で元に戻せます）`);
}
export function leaveGroup(box) {
  return edit(box, 'group', undefined).then(() => status('グループを解除しました'));
}
// 自由な位置の要素を動かす。親なら、グループの子も同じだけ動かす（まとめて 1 回で書き込む）
export function moveFreeGroup(box, dx, dy) {
  const kids = groupChildrenOf(box);
  if (!kids.length) return moveFree(box, dx, dy);
  const { file } = box.src;
  for (const b of [box, ...kids]) {
    if (b.src.file !== file) continue;
    setProp(S.files[file].doc, b.src.path, 'x', round2(b.rect.x + dx));
    setProp(S.files[file].doc, b.src.path, 'y', round2(b.rect.y + dy));
  }
  return fileChanged(file);
}
// 矢印キーで動かす。親は子を連れて動く
export function nudgeFree(box, dx, dy, alone = false) {
  if (box.kind === 'arrow') return moveFree(box, dx, dy);
  // グループの子：等間隔なら、間隔をそろえたまま動かす。個別（⌥ を押しながらのときも）なら、その子だけを動かす
  const ev = alone ? null : evenPlanOf(box);
  if (ev) {
    const moves = evenMovesFor(ev, dx, dy);
    return moves.some((x) => x.b.path === box.path && x.dx * dx + x.dy * dy > 0) ? writeEven(moves) : undefined;
  }
  const par = groupParentOf(box);
  const m = clampFree(box, railDelta({ box, rail: par ? childRail(box, par) : null }, dx, dy));
  if (Math.abs(m.dx) < 1e-9 && Math.abs(m.dy) < 1e-9) return;
  return moveFreeGroup(box, m.dx, m.dy);
}
// グループに入っているテキストボックス（画像ボックス・画像の入ったものは除く）で、文字が無いか
const groupText = (b) => isFreeText(b) && !b.node?.image_box && ['text', 'empty'].includes(b.kind) && groupMates(b).length > 0;
const noText = (b) => {
  const t = String(b.node?.text ?? '');
  return !t.replace(/<[^>]*>/g, '').replace(/\u200b/g, '').trim() && !/<li/.test(t);
};
export const isEmptyGroupText = (b) => groupText(b) && noText(b);
// Delete で、自由な位置の要素 boxes のうち、文字だけを消してボックスを残すもの（empty）と、要素ごと消すもの（drop）。
// 文字のあるグループのテキストボックスは、残して空にする。それをいっしょに選んでいるあいだは、すでに空のものも残す。
// 空のものだけを選んでいるときは、要素ごと消す
export function splitDelete(boxes) {
  const empty = boxes.filter((b) => groupText(b) && !noText(b));
  return { empty, drop: boxes.filter((b) => !empty.includes(b) && !(empty.length && groupText(b))) };
}
export function removeFree(box) {
  const { file, path } = box.src;
  // 確認は出さない（⌘Z で戻せる）
  S.files[file].doc.deleteIn(path);
  setSel([]);
  return fileChanged(file).then(() => status(box.kind === 'arrow' ? `${LINE_LABEL[box.line] || '線'}を削除しました` : isShape(box) ? `${SHAPE_LABEL[box.geom.kind]}を削除しました` : 'テキストボックスを削除しました'));
}
// 線の種類を変える。矢印 ⇔ 直線は矢じりの有無、曲線は点を通る曲線（2 点の線は、真ん中に点を足して、その点で曲げられるようにする）
export function setLineKind(box, kind) {
  const a = arrowEl(box);
  if (!a || box.line === kind) return;
  const pairs = [];
  if (kind === 'curve') {
    if (a.pts.length === 2) {
      const [p, q] = a.pts;
      pairs.push(['arrow', [p, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], q].flat().map(round2)]);
    }
    pairs.push(['curve', true]);
  } else {
    pairs.push(['curve', undefined]);
    // 曲線から直線・矢印に戻すときは、両端だけを残す
    if (a.pts.length > 2) pairs.push(['arrow', [a.pts[0], a.pts[a.pts.length - 1]].flat().map(round2)]);
    pairs.push(['head', kind === 'line' ? 'none' : undefined]);
  }
  return editMany(box, pairs);
}
export const HEAD_OPTS = [['end', '終点'], ['start', '始点'], ['both', '両端'], ['none', 'なし']];
export const HEAD_SIZE_OPTS = [['sm', '小'], ['med', '中'], ['lg', '大']];
// 線（矢印・直線・曲線）の設定欄：種類・位置・太さ・色・矢じり・光彩
export function arrowFields(box) {
  const node = box.node || {};
  const a = arrowEl(box);
  const u = S.layout.unit;
  const fs = fieldset(LINE_LABEL[box.line] || '線');
  const setPt = (i, j, v) => {
    const c = ptsOf(a);
    c[i][j] = +v;
    edit(box, 'arrow', c.flat().map(round2));
  };
  const g = node.glow ? (node.glow === true ? {} : node.glow) : null;
  const setGlow = (k, v) => edit(box, 'glow', { color: g?.color ?? '#ffff00', size: g?.size ?? 6, opacity: g?.opacity ?? 1, [k]: v });
  const last = a.pts.length - 1;
  fs.append(
    row('種類', selectEl(Object.entries(LINE_LABEL), box.line, (v) => setLineKind(box, v))),
    row('始点', h2(numEl(round2(a.pts[0][0]), 'x', (v) => setPt(0, 0, v)), numEl(round2(a.pts[0][1]), 'y', (v) => setPt(0, 1, v)), u)),
    row('終点', h2(numEl(round2(a.pts[last][0]), 'x', (v) => setPt(last, 0, v)), numEl(round2(a.pts[last][1]), 'y', (v) => setPt(last, 1, v)), u)),
    row('太さ', h2(numEl(node.width ?? ARROW_DEFAULT.width, '', (v) => +v > 0 && edit(box, 'width', +v)), 'pt')),
    row('色', colorEl(node.color ?? ARROW_DEFAULT.color, (v) => edit(box, 'color', v || undefined))),
    row('矢じり', selectEl(HEAD_OPTS, a.head, (v) => edit(box, 'head', v === ARROW_DEFAULT.head ? undefined : v))),
  );
  if (a.head !== 'none') fs.append(row('矢じりのサイズ', selectEl(HEAD_SIZE_OPTS, a.headSize, (v) => edit(box, 'head_size', v === ARROW_DEFAULT.head_size ? undefined : v))));
  fs.append(row('光彩', checkEl('有効', !!g, (on) => edit(box, 'glow', on ? { color: '#ffff00', size: 6, opacity: 1 } : undefined))));
  if (g) {
    fs.append(
      row('光彩の色', colorEl(g.color ?? '#ffff00', (v) => setGlow('color', v || '#ffff00'))),
      row('光彩サイズ', h2(numEl(g.size ?? 6, '', (v) => +v > 0 && setGlow('size', +v)), 'pt')),
      row('光彩の透明度', h2(numEl(Math.round((1 - (g.opacity ?? 1)) * 100), '', (v) => setGlow('opacity', Math.max(0, Math.min(1, 1 - +v / 100)))), '%')),
    );
  }
  fs.append(h('p', 'note', 'プレビュー上の線のドラッグで移動。白いハンドル（端点・曲線の点）のドラッグで点を移動。青いハンドルのドラッグで回転。Shift で水平・垂直に移動（回転は 15° 単位）。'));
  return fs;
}
// 書式のパネルの、回す角度の欄（小さな回転のアイコンと数字）
export function rotField(box) {
  const g = h('span', 'rich-group rich-rot');
  const ic = h('span', 'pad-title');
  ic.title = '回転（時計回りの角度）';
  ic.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/></svg>';
  const inp = numEl(String(box.rotate || 0), '角度', (v) => {
    const d = ((((Math.round(+v || 0) + 180) % 360) + 360) % 360) - 180;
    return edit(box, 'rotate', d || undefined);
  }, '1');
  inp.className = 'rich-pad';
  g.append(ic, inp, h('span', 'pad-unit', '°'));
  return g;
}
// 自由な位置のテキストボックスの位置と大きさ
function freeRectFields(box) {
  const u = S.layout.unit;
  const fs = fieldset('位置とサイズ');
  const r = box.rect;
  fs.append(
    row('位置', h2(numEl(round2(r.x), 'x', (v) => edit(box, 'x', +v)), numEl(round2(r.y), 'y', (v) => edit(box, 'y', +v)), u)),
    row('サイズ', h2(numEl(round2(r.w), '幅', (v) => +v > 0 && edit(box, 'w', +v)), '×', numEl(round2(r.h), '高さ', (v) => +v > 0 && edit(box, 'h', +v)), u)),
    row('回転', h2(numEl(String(box.rotate || 0), '角度', (v) => {
      const d = ((((Math.round(+v || 0) + 180) % 360) + 360) % 360) - 180;
      return edit(box, 'rotate', d || undefined);
    }), '°（時計回り）')),
    h('p', 'note', 'ボックスの縁（文字の外側の余白）のドラッグで移動。青いハンドルのドラッグで回転（Shift で 15° 単位）。'),
  );
  return fs;
}

export function measureOverflow(doc) {
  const out = [];
  for (const box of doc.querySelectorAll('.txt')) {
    const inner = box.firstElementChild;
    if (!inner.textContent.trim()) continue; // 文字の無いボックスは、はみ出すものが無い
    const b = box.getBoundingClientRect();
    const i = inner.getBoundingClientRect();
    const overH = (i.height - b.height) / b.height;
    const overW = inner.scrollWidth - box.clientWidth > 0.5;
    if (overH > 0.005 || overW) {
      out.push({ level: 'error', path: box.dataset.path, msg: overW ? '文字が横にはみ出しています（長い単語）' : `文字がボックスの高さを${Math.round(overH * 100)}% 超過しています` });
    }
  }
  S.overflow = out;
}

