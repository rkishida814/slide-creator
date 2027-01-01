// 画像上の四角（image_marks）を、プレビューの上で選ぶ・動かす・大きさを変える・消す処理。
// 操作は自由配置の四角（shape.js）と同じ。画像の表示範囲の外には出さない。選んだ四角は S.mkSel = { path（画像のボックス）, i（番号） } に持つ
import { S, $, curSlide, findBox, freeOnly, status, isPageFree } from './state.js';
import { canvasPoint, applyView, setSel, hover } from './preview.js';
import { pxToUnit, unrot, showGhost } from './canvas-ops.js';
import { editMany, plain, round2 } from './history-split.js';
import { renderProps } from './props.js';
import { cornersOf, edgeAt, reshaped, ghostShape, shapeCursor } from './shape.js';

const GEOM = { kind: 'rect' };
const r5 = (v) => Math.round(v * 1e5) / 1e5;
const imageOf = (path) => curSlide()?.elements.find((e) => e.type === 'image' && e.path === path && !e.background && !e.icon) || null;
const has = (r, x, y) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

// 四角 1 つ：{ path, i, box, im, rect（スライドの上の位置。表示範囲で切る前） }
function markAt(path, i) {
  const box = findBox(path);
  const m = box?.src && Array.isArray(box.node?.image_marks) ? box.node.image_marks[i] : null;
  const im = m && imageOf(path);
  if (!im) return null;
  const [l, t, r, b] = im.crop;
  const kx = im.rect.w / (r - l);
  const ky = im.rect.h / (b - t);
  return { path, i, box, im, rect: { x: im.rect.x + (m.x - l) * kx, y: im.rect.y + (m.y - t) * ky, w: m.w * kx, h: m.h * ky } };
}
export function markSel() {
  return S.layer === 'main' && !S.tool && S.mkSel ? markAt(S.mkSel.path, S.mkSel.i) : null;
}
// マウスの下の四角。塗りのある四角は中も、塗りの無い四角は線の近くだけ
function markHit(e) {
  const p = canvasPoint(e);
  const pad = pxToUnit(4);
  for (const el of [...(curSlide()?.elements || [])].reverse()) {
    if (el.type !== 'shape' || el.mark == null) continue;
    const box = findBox(el.path);
    if (!box?.src || (freeOnly() && !isPageFree(box))) continue;
    const u = unrot(box, p);
    const r = el.rect; // 見えている部分
    const grow = { x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: r.h + 2 * pad };
    const inner = { x: r.x + pad, y: r.y + pad, w: r.w - 2 * pad, h: r.h - 2 * pad };
    if (has(grow, u.x, u.y) && (el.fill || !(inner.w > 0 && inner.h > 0 && has(inner, u.x, u.y)))) return markAt(el.path, el.mark);
  }
  return null;
}
// 選んだ四角の、押した所（角・辺・内側）
function zoneAt(e) {
  const m = markSel();
  if (!m) return null;
  const u = unrot(m.box, canvasPoint(e));
  for (const [k, q] of Object.entries(cornersOf(m.rect))) if (Math.hypot(u.x - q[0], u.y - q[1]) <= pxToUnit(8)) return { m, box: m.box, zone: 'corner', k };
  const k = edgeAt(m.rect, u, pxToUnit(5));
  if (k) return { m, box: m.box, zone: 'edge', k };
  return has(m.rect, u.x, u.y) ? { m, box: m.box, zone: 'move' } : null;
}
// 四角か、選んだ四角のつまみの上か
export const onMark = (e) => !!(zoneAt(e) || markHit(e));
// 動かせる量を、画像の表示範囲の中までにする（初めから外に出ている分は、そのままでよい）
function clampMove({ rect: r, im: { rect: I } }, dx, dy) {
  const lim = (d, lo, hi) => Math.max(Math.min(0, lo), Math.min(Math.max(0, hi), d));
  return { dx: lim(dx, I.x - r.x, I.x + I.w - r.x - r.w), dy: lim(dy, I.y - r.y, I.y + I.h - r.y - r.h) };
}
// 大きさを変えた四角を、画像の表示範囲（初めから外に出ている分は、そこまで）で止める
function clampRect(r, r0, I) {
  const x0 = Math.max(r.x, Math.min(I.x, r0.x));
  const y0 = Math.max(r.y, Math.min(I.y, r0.y));
  const x1 = Math.min(r.x + r.w, Math.max(I.x + I.w, r0.x + r0.w));
  const y1 = Math.min(r.y + r.h, Math.max(I.y + I.h, r0.y + r0.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
const marksOf = (box) => plain(box.node.image_marks);
// スライドの上の位置 r を、元画像に対する割合に直して書く。変えていない向きの値は、そのまま残す
function writeRect({ i, box, im, rect: r0 }, r) {
  const [l, t, rr, b] = im.crop;
  const kx = (rr - l) / im.rect.w;
  const ky = (b - t) / im.rect.h;
  const list = marksOf(box);
  const m = list[i];
  const same = (a, c) => Math.abs(a - c) < 1e-9;
  if (!same(r.x, r0.x)) m.x = r5(l + (r.x - im.rect.x) * kx);
  if (!same(r.y, r0.y)) m.y = r5(t + (r.y - im.rect.y) * ky);
  if (!same(r.w, r0.w)) m.w = r5(r.w * kx);
  if (!same(r.h, r0.h)) m.h = r5(r.h * ky);
  return editMany(box, [['image_marks', list]]);
}
export async function removeMark() {
  const m = markSel();
  if (!m) return;
  const list = marksOf(m.box).filter((_, k) => k !== m.i);
  S.mkSel = null;
  await editMany(m.box, [['image_marks', list.length ? list : undefined]]);
  status('画像上の四角を削除しました（⌘Z で元に戻せます）');
}
// 矢印キー。描き直している間に押した分はためておく。1 秒以内に続けて押した分は、⌘Z 1 回で戻る
const nudge = { dx: 0, dy: 0, busy: false, t: 0 };
export async function nudgeMark(dx, dy) {
  nudge.dx += dx;
  nudge.dy += dy;
  if (nudge.busy) return;
  nudge.busy = true;
  try {
    while (Math.abs(nudge.dx) > 1e-9 || Math.abs(nudge.dy) > 1e-9) {
      const m = markSel();
      const d = m && clampMove(m, nudge.dx, nudge.dy);
      nudge.dx = 0;
      nudge.dy = 0;
      if (!d) break;
      if (Math.abs(d.dx) < 1e-9 && Math.abs(d.dy) < 1e-9) {
        status('これ以上移動できません（画像の端に到達）');
        break;
      }
      if (Date.now() - nudge.t < 1000) S.mergeHist = true;
      await writeRect(m, { ...m.rect, x: m.rect.x + d.dx, y: m.rect.y + d.dy });
      nudge.t = Date.now();
    }
  } finally {
    nudge.busy = false;
  }
}

// 選んだ四角の枠とつまみ
export function drawMarkSel() {
  const sec = $('#frame').contentDocument?.querySelector('section.slide');
  if (!sec) return;
  let el = sec.querySelector('svg.mkh');
  const m = markSel();
  if (!m) return void el?.remove();
  if (!el) {
    el = sec.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
    el.setAttribute('class', 'mkh');
    sec.append(el);
  }
  el.setAttribute('viewBox', `0 0 ${S.layout.width} ${S.layout.height}`);
  Object.assign(el.style, { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none', zIndex: 31 });
  const r = m.rect;
  const sw = pxToUnit(1.5);
  const sq = ([x, y], px) => {
    const z = pxToUnit(px);
    return `<rect class="grip" x="${x - z / 2}" y="${y - z / 2}" width="${z}" height="${z}" fill="#fff" stroke="#2563eb" stroke-width="${sw}"/>`;
  };
  // 小さい四角では、角のつまみと重なる辺のつまみは描かない（辺そのものは動かせる）
  const mids = [];
  if (r.w > pxToUnit(30)) mids.push([r.x + r.w / 2, r.y], [r.x + r.w / 2, r.y + r.h]);
  if (r.h > pxToUnit(30)) mids.push([r.x, r.y + r.h / 2], [r.x + r.w, r.y + r.h / 2]);
  const b = m.box.rect;
  const grips = [...Object.values(cornersOf(r)).map((q) => sq(q, 9)), ...mids.map((q) => sq(q, 7))].join('');
  el.innerHTML = `<g transform="rotate(${m.box.rotate || 0} ${b.x + b.w / 2} ${b.y + b.h / 2})"><rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="rgba(37,99,235,.06)" stroke="#2563eb" stroke-width="${sw}"/>${grips}</g>`;
}

// プレビューの上の操作。スケールバーの次に、ふつうのボックスの操作より先に受け取る
export function installMarkEdit(doc) {
  let drag = null;
  let eatClick = false; // 四角を押したあとの click は、下の画像を選ぶ処理に渡さない
  const on = (e) => !S.tool && S.layer === 'main' && S.view && !e.metaKey && !e.ctrlKey;
  const stop = (e) => e.stopImmediatePropagation();
  const finish = async () => {
    const d = drag;
    drag = null;
    if (!d) return;
    showGhost(null);
    if (d.now) await writeRect(d.m, d.now);
  };
  doc.addEventListener('mousedown', (e) => {
    eatClick = false;
    if (e.button !== 0) return;
    let z = on(e) ? zoneAt(e) : null;
    const hit = !z && on(e) ? markHit(e) : null;
    if (!z && !hit) {
      if (S.mkSel) {
        S.mkSel = null;
        setTimeout(() => {
          applyView();
          renderProps();
        });
      }
      return;
    }
    e.preventDefault();
    stop(e);
    eatClick = true;
    const ae = document.activeElement;
    if (ae && ae !== document.body && ae !== $('#frame')) ae.blur();
    if (hit) {
      S.sbSel = [];
      setSel([]);
      S.mkSel = { path: hit.path, i: hit.i };
      hover(null);
      applyView();
      renderProps();
      z = { m: hit, box: hit.box, zone: 'move' };
    }
    drag = { ...z, x: e.clientX, y: e.clientY, r0: { ...z.m.rect }, g0: GEOM, p0: unrot(z.box, canvasPoint(e)), now: null, moved: false };
  }, true);
  doc.addEventListener('mousemove', (e) => {
    if (drag) {
      stop(e);
      if (e.buttons === 0) return finish();
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) <= 2) return;
      drag.moved = true;
      const p = unrot(drag.box, canvasPoint(e));
      const { r0, m } = drag;
      if (drag.zone === 'move') {
        doc.body.style.cursor = 'move';
        const d = clampMove(m, p.x - drag.p0.x, p.y - drag.p0.y);
        drag.now = { ...r0, x: r0.x + d.dx, y: r0.y + d.dy };
      } else {
        const r = reshaped(drag, p, e.shiftKey).rect;
        const c = clampRect(r, r0, m.im.rect);
        // 縦横比を保つときは、端に着いたらそこで止める
        if (e.shiftKey && drag.zone === 'corner' && Math.abs(c.w - r.w) + Math.abs(c.h - r.h) > 1e-9) return;
        drag.now = c;
      }
      ghostShape({ rect: drag.now, geom: GEOM }, drag.box.rotate || 0);
      status(`画像上の四角　${round2(drag.now.w)} × ${round2(drag.now.h)} ${S.layout.unit}`);
      return;
    }
    if (e.buttons || !on(e)) return;
    const z = zoneAt(e) || (markHit(e) && { zone: 'move' });
    if (!z) return;
    stop(e);
    hover(null);
    doc.body.style.cursor = shapeCursor(z);
  }, true);
  doc.addEventListener('mouseup', (e) => {
    if (!drag) return;
    stop(e);
    finish();
  }, true);
  doc.addEventListener('click', (e) => {
    if (!eatClick) return;
    eatClick = false;
    stop(e);
  }, true);
  // 四角の上のダブルクリックで、画像のトリミングを開かない
  doc.addEventListener('dblclick', (e) => {
    if (on(e) && (zoneAt(e) || markHit(e))) stop(e);
  }, true);
}
