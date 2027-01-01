// 矩形選択（道具のアイコンから選ぶ。S.tool が 'pickFree'。'pickAll' なら、分割の中のボックスもいっしょに選ぶ）と、
// いくつも選んだ自由な位置の要素（テキストボックス・線）とスケールバーを、まとめて動かす・揃える・消す処理。
// ボックス（自由な位置の要素も、分割の中のボックスも）は S.sel、スケールバーは S.sbSel に持つ。両方に入っていれば「混ざった選択」。
// 分割の中のボックスは、いっしょに選んでも動かさない（揃えるときは基準になる）
import { setProp } from './edit.js';
import { samplePts } from '../src/core/linegeom.js';
import { S, $, curSlide, findBox, freeOnly, status, isPageFree } from './state.js';
import { canvasPoint, placeIn, applyView, setSel, select, hover, shiftBox, isLeaf } from './preview.js';
import { setTool, showGhost, normRect, isFreeText, arrowEl, movedPts, clampFree, groupChildrenOf, groupOfSel, evenPlanOf, splitDelete, vertexAt, rotHandleAt, splitEdgeAt } from './canvas-ops.js';
import { round2 } from './history-split.js';
import { pickAt } from './layers-export.js';
import { renderProps } from './props.js';
import { startInline, armInline } from './inline-support.js';
import { ALIGN_DIR, dirEdge, alignDelta, alignRectOf, freeOverlap } from './align.js';
import { isShape, shapeOutline, shapeZoneAt } from './shape.js';
import { onMark } from './mark-ui.js';
import { sbSelList, sbHasBar, sbRect, sbLineRect, sbRange, sbHit, sbMoveSet, sbWriteFiles } from './scalebar-ui.js';

const selBoxes = () => (S.sel || []).map(findBox).filter(Boolean);
export const isPickTool = () => S.tool === 'pickFree' || S.tool === 'pickAll';
// ボックスとスケールバーを、いっしょに選んでいるか
export const isMixSel = () => S.layer === 'main' && (S.sel || []).length > 0 && sbSelList().length > 0;
// 選んだ順（'b:パス'＝ボックス・線、's:パス'＝スケールバー）。基準は alignBaseKey
export function objOrder() {
  const cur = [...(S.sel || []).map((p) => `b:${p}`), ...sbSelList().map((p) => `s:${p}`)];
  const kept = (S.objOrder || []).filter((k) => cur.includes(k));
  return (S.objOrder = [...kept, ...cur.filter((k) => !kept.includes(k))]);
}
// 混ざった選択で、揃えるときの基準。最初に選んだもの。分割の中のボックスは動かせないので、選んでいれば、その最初のものを基準にする
export function alignBaseKey() {
  const ord = objOrder();
  return ord.find((k) => k[0] === 'b' && !findBox(k.slice(2))?.free) || ord[0];
}
// 自由な位置の要素を含めて 2 つ以上選んでいて、ふつうのボックスが混ざっていなければ、まとめて動かすもの { boxes, bars }。
// スケールバーを選んでいるときは、ふつうのボックスが混ざっていてもよい（ふつうのボックスだけ、動かさずに残す）。
// グループの親を選んでいれば、グループ全体が動く。子だけを選んでいれば、選んだ子だけが動く。動かすボックスの画像に付いたスケールバーは、画像と一緒に動くので数えない
function movePlan() {
  const all = selBoxes();
  const bs = all.filter((b) => b.free && b.src);
  if (S.layer !== 'main' || !all.length || (bs.length < all.length && !sbSelList().length) || all.length + sbSelList().length < 2) return null;
  const m = new Map();
  for (const b of bs) {
    for (const x of [b, ...(isFreeText(b) ? groupChildrenOf(b) : [])]) m.set(x.path, x);
  }
  const bars = sbSelList().filter((p) => !m.has(p)).map((path) => ({ path, rg: sbRange(path) })).filter((x) => x.rg);
  return { boxes: [...m.values()], bars };
}
export const canMoveObjs = () => !!movePlan();
// どれもはみ出さずに、全部を同じだけ動かせる量（テキストボックスはスライドの中、スケールバーは自分の画像の中）
function clampMove(plan, d) {
  let { dx, dy } = d;
  for (const b of plan.boxes) if (isFreeText(b) || isShape(b)) ({ dx, dy } = clampFree(b, { dx, dy }));
  for (const { rg } of plan.bars) {
    dx = Math.max(rg.lx, Math.min(rg.hx, dx));
    dy = Math.max(rg.ly, Math.min(rg.hy, dy));
  }
  return { dx, dy };
}
// 動かした位置を書く。boxes：[{ b, dx, dy }]、bars：[{ path, dx, dy }]。⌘Z 1 回で全部戻る
async function writeMoves(boxes, bars) {
  const files = new Set();
  for (const { b, dx, dy } of boxes) {
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) continue;
    const doc = S.files[b.src.file].doc;
    if (b.kind === 'arrow') setProp(doc, b.src.path, 'arrow', movedPts(b, dx, dy).flat().map(round2));
    else {
      setProp(doc, b.src.path, 'x', round2(b.rect.x + dx));
      setProp(doc, b.src.path, 'y', round2(b.rect.y + dy));
    }
    files.add(b.src.file);
  }
  for (const f of sbMoveSet(bars)) files.add(f);
  await sbWriteFiles(files);
}
const planMoves = (plan, dx, dy) => writeMoves(plan.boxes.map((b) => ({ b, dx, dy })), plan.bars.map((x) => ({ path: x.path, dx, dy })));

// 矢印キーで動かす。描き直している間に押した分はためておく。1 秒以内に続けて押した分は、⌘Z 1 回で戻る
const nudge = { dx: 0, dy: 0, busy: false, t: 0 };
export async function nudgeObjs(dx, dy) {
  nudge.dx += dx;
  nudge.dy += dy;
  if (nudge.busy) return;
  nudge.busy = true;
  try {
    while (Math.abs(nudge.dx) > 1e-9 || Math.abs(nudge.dy) > 1e-9) {
      const plan = movePlan();
      const d = plan && clampMove(plan, nudge);
      nudge.dx = nudge.dy = 0;
      if (!d) break;
      if (Math.abs(d.dx) < 1e-9 && Math.abs(d.dy) < 1e-9) {
        status('これ以上移動できません（端に到達）');
        break;
      }
      if (Date.now() - nudge.t < 1000) S.mergeHist = true;
      await planMoves(plan, d.dx, d.dy);
      nudge.t = Date.now();
    }
  } finally {
    nudge.busy = false;
  }
}

// 選んだスケールバーと、いっしょに選んだテキストボックス・線を消す（⌘Z 1 回で全部戻る）。
// 分割の中のボックスもいっしょに選んでいれば、それだけを選んで消したときと同じく、中身を空にする（empty(ボックスの並び)：書き換えたファイル名を返す）
export async function removeObjs(empty) {
  const fixed = selBoxes().filter((b) => !b.free);
  const { empty: keep, drop: boxes } = splitDelete(selBoxes().filter((b) => b.free && b.src)); // グループのテキストボックスは、文字だけを消して残す
  const bars = sbSelList();
  const files = new Set();
  for (const p of bars) {
    const b = findBox(p);
    setProp(S.files[b.src.file].doc, b.src.path, 'scalebar', undefined);
    files.add(b.src.file);
  }
  for (const f of empty(fixed)) files.add(f);
  for (const b of keep) {
    setProp(S.files[b.src.file].doc, b.src.path, 'text', '');
    files.add(b.src.file);
  }
  // 後ろの番号から消して、番号がずれないようにする
  const no = (b) => b.src.path[b.src.path.length - 1];
  for (const b of boxes.sort((a, c) => no(c) - no(a))) {
    S.files[b.src.file].doc.deleteIn(b.src.path);
    files.add(b.src.file);
  }
  S.sbSel = [];
  setSel([]);
  await sbWriteFiles(files);
  status(`${boxes.length + bars.length} 個を削除し${fixed.length + keep.length ? `、${fixed.length + keep.length} 個のボックスの内容を削除し` : ''}ました（⌘Z で元に戻せます）`);
}

// ---- 揃える（混ざった選択）。基準（alignBaseKey）に、ほかを動かす。スケールバーは、バーの線の位置で合わせる
export function mixAlignState() {
  const out = {};
  if (!isMixSel()) return out;
  const at = (k) => k.slice(2);
  const k0 = alignBaseKey();
  const rest = objOrder().filter((k) => k !== k0 && (k[0] === 's' || findBox(at(k))?.free)); // 分割の中のボックスは動かさない
  const isBar = (k) => k[0] === 's';
  const rectOf = (k) => (isBar(k) ? sbLineRect(at(k)) : alignRectOf(findBox(at(k))));
  const A = rectOf(k0);
  if (!A) return out;
  // 基準のバーが付いた画像のボックスは動かさない（基準が動いてしまうため）
  const items = rest.filter((k) => !(isBar(k0) && k === `b:${at(k0)}`)).map((k) => ({ k, R: rectOf(k) })).filter((x) => x.R);
  const mid = (r, ax) => r[ax] + r[ax === 'x' ? 'w' : 'h'] / 2;
  const sum = (ax) => items.reduce((s, x) => s + Math.abs(mid(A, ax) - mid(x.R, ax)), 0);
  const cax = sum('x') <= sum('y') ? 'x' : 'y'; // 真ん中：ずれの少ない向き
  const eps = 0.005;
  const pad = 3 / ((S.view?.s || 1) * S.ppu);
  // 動かす量（[{ k, R, d }]）から、動かせるかどうかと、動かしたあとの形を決める
  const plan = (list, ax) => {
    const moved = new Map();
    // ボックスを先に決める（その画像に付いたバーは、画像が動く分を引いて動かす）
    const its = [...list].sort((a, b) => isBar(a.k) - isBar(b.k)).map(({ k, R, d: d0 }) => {
      const d = Math.abs(d0) < eps ? 0 : d0;
      const path = at(k);
      if (!isBar(k)) {
        const b = findBox(path);
        const rect = { ...b.rect, [ax]: b.rect[ax] + d };
        if (d && !b.free) return { b, d, plan: null, why: '分割内のボックスの移動が必要なため、揃えられません（スケールバーとの同時選択時、分割内のボックスは固定）' };
        const ok = !d || b.kind === 'arrow' || !freeOverlap(b, rect);
        moved.set(path, d);
        return { b, d, none: !d, plan: ok ? { rect } : null, why: 'テキストボックスが、他のテキストボックスと重なります' };
      }
      const own = d - (moved.get(path) || 0); // 画像に対して動かす量
      const rg = sbRange(path);
      const [lo, hi] = ax === 'x' ? [rg?.lx, rg?.hx] : [rg?.ly, rg?.hy];
      const ok = !own || (rg && own >= lo - eps && own <= hi + eps); // 描いた位置から測るので、ごく小さい誤差は許す（画像の端ちょうどに揃えられるように）
      const see = { x: R.x - pad, y: R.y - pad, w: R.w + 2 * pad, h: R.h + 2 * pad };
      return { b: { rect: see }, bar: path, d: own, none: !d && !own, plan: ok ? { rect: { ...see, [ax]: see[ax] + d } } : null, why: 'スケールバーが、画像からはみ出します' };
    });
    const ok = its.every((x) => x.plan) && its.some((x) => !x.none);
    return { ok, items: its, ax, why: ok ? '' : its.find((x) => !x.plan)?.why || 'すでに揃っています（または、その方向への移動では揃いません）' };
  };
  for (const kind of ['top', 'bottom', 'left', 'right', 'center']) {
    const ax = ALIGN_DIR[kind]?.[1] || cax;
    out[kind] = plan(items.map(({ k, R }) => {
      let d = mid(A, ax) - mid(R, ax);
      if (ALIGN_DIR[kind]) {
        const e = dirEdge(A, R, kind, eps);
        d = e ? alignDelta(A, R, e) : 0;
      }
      return { k, R, d };
    }), ax);
  }
  // 等間隔と、ペアの間隔。どちらも、選んだもの全部（分割の中のボックスも、位置を測る相手として）を数える
  const all = objOrder().map((k) => ({ k, R: rectOf(k) })).filter((x) => x.R);
  for (const [H, ax] of [['H', 'x'], ['V', 'y']]) {
    out[`dist${H}`] = all.length < 3 ? { ok: false, items: [], ax, why: '3 個以上の選択時に使用できます' } : plan(distTargets(all, k0, ax), ax);
    const pr = pairTargets(all, ax);
    out[`pair${H}`] = pr.why ? { ok: false, items: [], ax, why: pr.why } : plan(pr.list, ax);
  }
  return out;
}
// 等間隔：並ぶ向きの位置の順に並べ、隣どうしの縁と縁の間を、いまの平均にそろえる（k0 は動かさない）
function distTargets(all, k0, ax) {
  const sz = ax === 'x' ? 'w' : 'h';
  const ord = [...all].sort((a, b) => a.R[ax] - b.R[ax]);
  const n = ord.length;
  const last = ord[n - 1].R;
  const g = (last[ax] + last[sz] - ord[0].R[ax] - ord.reduce((s, x) => s + x.R[sz], 0)) / (n - 1);
  const pos = ord.map((x) => x.R[ax]);
  const bi = ord.findIndex((x) => x.k === k0);
  for (let i = bi + 1; i < n; i++) pos[i] = pos[i - 1] + ord[i - 1].R[sz] + g;
  for (let i = bi - 1; i >= 0; i--) pos[i] = pos[i + 1] - g - ord[i].R[sz];
  return ord.map((x, i) => ({ ...x, d: pos[i] - x.R[ax] })).filter((x) => x.k !== k0);
}
// ペア：選んだ順に 2 個ずつ組にし、2 組目からの距離を、最初の組の距離に合わせる。組の 2 個目を動かす。
// 2 個目が動かせない（分割の中のボックス、または 1 個目のバーが付いた画像＝動かすとバーも動く）ときは、1 個目を動かす。
// 距離は、並ぶ向きに離れていれば縁と縁の間、重なっていれば（画像の中のスケールバーなど）最初の組で近いほうの端どうしの間
function pairTargets(all, ax) {
  if (all.length < 4 || all.length % 2) return { why: '4 個以上の偶数個の選択時に使用できます（選択順に 2 個ずつのペア）' };
  const sz = ax === 'x' ? 'w' : 'h';
  const end = (r) => r[ax] + r[sz];
  const apart = (p, q) => p[ax] >= end(q) - 0.005 || q[ax] >= end(p) - 0.005;
  const [P, Q] = [all[0].R, all[1].R];
  const out = apart(P, Q);
  const [big, small] = P[sz] >= Q[sz] ? [P, Q] : [Q, P];
  const s0 = small[ax] - big[ax];
  const e0 = end(big) - end(small);
  const atStart = Math.abs(s0) <= Math.abs(e0);
  const g = out ? Math.max(P[ax] - end(Q), Q[ax] - end(P)) : atStart ? s0 : e0;
  const fixed = (k) => k[0] === 'b' && !findBox(k.slice(2))?.free;
  const list = [];
  for (let i = 2; i < all.length; i += 2) {
    const [a, b] = [all[i], all[i + 1]];
    if (apart(a.R, b.R) !== out) return { why: '最初のペアと配置（離れている・重なっている）が異なるペアがあります' };
    const [m, f] = fixed(b.k) || (a.k[0] === 's' && b.k === `b:${a.k.slice(2)}`) ? [a, b] : [b, a];
    const [M, F] = [m.R, f.R];
    let to;
    if (out) to = M[ax] >= F[ax] ? end(F) + g : F[ax] - g - M[sz];
    else {
      const v = M[sz] > F[sz] ? -g : g; // 動かすほうが大きいとき（外側）は、向きが逆
      to = atStart ? F[ax] + v : end(F) - v - M[sz];
    }
    list.push({ ...m, d: to - M[ax] });
  }
  return { list };
}
export async function runMixAlign(kind) {
  const st = mixAlignState()[kind];
  if (!st?.ok) return;
  const mv = (x) => (st.ax === 'x' ? { dx: x.d, dy: 0 } : { dx: 0, dy: x.d });
  await writeMoves(st.items.filter((x) => !x.bar).map((x) => ({ b: x.b, ...mv(x) })), st.items.filter((x) => x.bar).map((x) => ({ path: x.bar, ...mv(x) })));
}

// ---- 矩形選択
// 長方形 R に、線分 a-b が触れるか
function segHit(a, b, R) {
  let t0 = 0;
  let t1 = 1;
  for (const [i, lo, hi] of [[0, R.x, R.x + R.w], [1, R.y, R.y + R.h]]) {
    const d = b[i] - a[i];
    if (Math.abs(d) < 1e-12) {
      if (a[i] < lo || a[i] > hi) return false;
      continue;
    }
    const u = (lo - a[i]) / d;
    const v = (hi - a[i]) / d;
    t0 = Math.max(t0, Math.min(u, v));
    t1 = Math.min(t1, Math.max(u, v));
  }
  return t0 <= t1;
}
const lineHit = (pts, R) => pts.some((p, i) => i > 0 && segHit(pts[i - 1], p, R));
const cornersOf = (r, deg) => {
  const a = ((deg || 0) * Math.PI) / 180;
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => {
    const x = (i * r.w) / 2;
    const y = (j * r.h) / 2;
    return [cx + x * Math.cos(a) - y * Math.sin(a), cy + x * Math.sin(a) + y * Math.cos(a)];
  });
};
// 凸の四角の中に点があるか
const inside = (c, x, y) => {
  const s = c.map((p, i) => {
    const q = c[(i + 1) % 4];
    return (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
  });
  return s.every((v) => v >= 0) || s.every((v) => v <= 0);
};
const boxHit = (r, deg) => {
  const c = cornersOf(r, deg);
  return (R) => inside(c, R.x, R.y) || lineHit([...c, c[0]], R);
};
// 当たりを調べるもの（手前にあるものから）：{ key, rect, rotate, hit(R) }
function pickItems() {
  const slide = curSlide();
  const bs = slide.boxes;
  const frees = bs.filter((b) => isPageFree(b) && b.src).reverse().map((b) => {
    const a = b.kind === 'arrow' ? arrowEl(b) : null;
    const key = `b:${b.path}`;
    if (isShape(b)) {
      const o = shapeOutline(b);
      return { key, rect: b.rect, rotate: b.rotate || 0, hit: (R) => o.has(R.x, R.y) || lineHit([...o.pts, o.pts[0]], R) };
    }
    if (!a) return { key, rect: b.rect, rotate: b.rotate || 0, hit: boxHit(b.rect, b.rotate) };
    const pts = samplePts(a.pts, a.curve);
    const w = a.wu / 2;
    return { key, rect: alignRectOf(b), hit: (R) => lineHit(pts, { x: R.x - w, y: R.y - w, w: R.w + 2 * w, h: R.h + 2 * w }) };
  });
  const bars = slide.elements.filter((e) => e.type === 'scalebar' && sbHasBar(e.path) && (!freeOnly() || isPageFree(findBox(e.path)))).map((e) => ({ key: `s:${e.path}`, rect: sbRect(e.path) })).filter((x) => x.rect);
  const fixed = S.tool === 'pickAll' ? bs.filter((b) => !b.free && b.src && isLeaf(b)).map((b) => ({ key: `b:${b.path}`, rect: b.rect, hit: boxHit(b.rect, 0) })) : [];
  return [...frees, ...bars.map((x) => ({ ...x, hit: boxHit(x.rect, 0) })), ...fixed];
}
// 四角を p まで広げたときに当たっているものを、当たった順に並べ直す。外れたものは除く。
// 速く動かして一度にいくつも当たったときは、前の位置からの途中を細かく調べて、先に当たったものを先にする
function trackHits(d, p) {
  const on = d.items.filter((x) => x.hit(normRect(d.p0, p)));
  const add = on.filter((x) => !d.hits.includes(x));
  d.hits = d.hits.filter((x) => on.includes(x));
  if (add.length > 1) {
    const N = 64;
    const when = new Map(add.map((x) => {
      for (let i = 0; i < N; i++) if (x.hit(normRect(d.p0, { x: d.p.x + ((p.x - d.p.x) * i) / N, y: d.p.y + ((p.y - d.p.y) * i) / N }))) return [x, i];
      return [x, N];
    }));
    add.sort((a, b) => when.get(a) - when.get(b));
  }
  d.hits.push(...add);
  d.p = p;
}
// 当たっているものに枠を出す（最初に当たったもの＝基準は濃く）
function drawHits(hits) {
  const sec = $('#frame').contentDocument?.querySelector('section.slide');
  if (!sec) return;
  sec.querySelectorAll('.pickhit').forEach((x) => x.remove());
  const s = S.view?.s || 1;
  hits.forEach((x, n) => {
    const m = sec.ownerDocument.createElement('div');
    m.className = 'pickhit';
    Object.assign(m.style, { position: 'absolute', pointerEvents: 'none', zIndex: '31' });
    sec.append(m);
    placeIn(m, x.rect, x.rotate || 0);
    m.style.outline = n === 0 ? `${2.5 / s}px solid rgba(37, 99, 235, .9)` : `${1.5 / s}px solid rgba(37, 99, 235, .6)`;
  });
}
function clearSel() {
  S.sbSel = [];
  setSel([]);
  applyView();
  renderProps();
}
function selectHits(hits) {
  const of = (c) => hits.filter((x) => x.key[0] === c).map((x) => x.key.slice(2));
  const boxes = of('b');
  const bars = of('s');
  if (boxes.length === 1 && !bars.length) {
    // 1 つだけなら、クリックで選んだときと同じ状態にする
    select(boxes[0]);
    startInline({ focus: false });
    $('#frame').focus({ preventScroll: true });
    return armInline();
  }
  S.objOrder = hits.map((x) => x.key);
  S.sbSel = bars;
  setSel(boxes);
  applyView();
  renderProps();
}

// プレビューの上の操作：矩形選択と、いくつも選んだもののドラッグ。スケールバー・ボックスの操作より先に受け取る
// スライドの外側の余白で、何も無い所か。はみ出した要素・つまみ・境界線の端の上なら、そちらの操作を優先する
function onMargin(doc, e) {
  const r = doc.querySelector('section.slide')?.getBoundingClientRect();
  if (!r || !S.view || (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom)) return false;
  const root = doc.documentElement;
  if (e.clientX >= root.clientWidth || e.clientY >= root.clientHeight) return false; // スクロールバー
  if (e.target.closest?.('.rsz, .rotk-knob, [contenteditable]')) return false;
  if (pickAt(e) || sbHit(e) || onMark(e) || shapeZoneAt(e) || rotHandleAt(e) || splitEdgeAt(e)) return false;
  const one = S.selected ? findBox(S.selected) : null;
  return !(one?.kind === 'arrow' && vertexAt(one, canvasPoint(e)) != null);
}
export function installObjSel(doc) {
  let pick = null; // 矩形選択のドラッグ
  let move = null; // まとめて動かすドラッグ
  let eatClick = false;
  const shift = (plan, dx, dy) => {
    const sec = doc.querySelector('section.slide');
    for (const b of plan.boxes) shiftBox(b, dx, dy);
    const t = dx || dy ? `${dx * S.ppu}px ${dy * S.ppu}px` : '';
    for (const p of [...plan.boxes, ...plan.bars].map((x) => x.path)) for (const el of sec.querySelectorAll(`[data-sb="${CSS.escape(p)}"]`)) el.style.translate = t;
    for (const el of sec.querySelectorAll('.sel, .msel, .sbsel, .grpsel, .rsz')) el.style.translate = t;
  };
  const finish = () => {
    if (pick) {
      const d = pick;
      pick = null;
      showGhost(null);
      drawHits([]);
      if (d.margin) {
        const on = S.marginPick;
        S.marginPick = false;
        if (!d.moved || !on) return; // 押しただけ（選択の解除は click で行う）か、Esc で中止した
        if (!d.hits.length) return clearSel();
        return selectHits(d.hits);
      }
      if (!d.moved || !isPickTool()) return; // 押しただけなら、矩形選択のまま
      setTool(null);
      selectHits(d.hits);
    } else if (move) {
      const d = move;
      move = null;
      doc.body.style.cursor = '';
      if (!d.moved) return;
      if (Math.abs(d.dx) < 1e-9 && Math.abs(d.dy) < 1e-9) return shift(d.plan, 0, 0);
      planMoves(d.plan, d.dx, d.dy);
    }
  };
  doc.addEventListener('mousedown', (e) => {
    eatClick = false;
    if (e.button !== 0 || S.layer !== 'main') return;
    const take = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const ae = document.activeElement;
      if (ae && ae !== document.body && ae !== $('#frame')) ae.blur();
    };
    if (isPickTool()) {
      take();
      eatClick = true;
      const p = canvasPoint(e);
      pick = { p0: p, p, x: e.clientX, y: e.clientY, items: pickItems(), hits: [], moved: false };
      return;
    }
    if (S.tool || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.target.closest?.('.rsz, .rotk-knob')) return;
    // スライドの外側からのドラッグ：ツールを選ばなくても矩形選択にする。押しただけなら、ふつうのクリック
    if (onMargin(doc, e)) {
      e.preventDefault();
      const p = canvasPoint(e);
      pick = { margin: true, p0: p, p, x: e.clientX, y: e.clientY, items: pickItems(), hits: [], moved: false };
      S.marginPick = true;
      return;
    }
    const plan = movePlan();
    if (!plan) return;
    const bar = sbHit(e);
    const b = bar ? null : pickAt(e);
    if (bar ? !sbSelList().includes(bar) : !b || !b.free || !S.sel.includes(b.path)) return;
    // 等間隔のグループの子だけを選んでいるとき：間隔を変えるドラッグにする（親やほかのものも選んでいれば、まとめて動かす）
    const g = b && groupOfSel();
    if (g && !S.sel.includes(g.path) && evenPlanOf(b)) return;
    take();
    eatClick = !!bar;
    move = { plan, p0: canvasPoint(e), x: e.clientX, y: e.clientY, moved: false, dx: 0, dy: 0 };
  }, true);
  doc.addEventListener('mousemove', (e) => {
    if (!pick && !move) {
      if (!isPickTool() || S.layer !== 'main') return;
      e.stopImmediatePropagation();
      return hover(null);
    }
    e.stopImmediatePropagation();
    if (e.buttons === 0) return finish();
    const d = pick || move;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) <= 3) return;
    const p = canvasPoint(e);
    if (pick) {
      if (d.margin ? !S.marginPick : !isPickTool()) return finish(); // 途中で Esc を押した
      if (d.margin) eatClick = true; // 離したあとの click で、そこの要素を選び直さない
      else if (!d.moved) clearSel();
      d.moved = true;
      trackHits(d, p);
      showGhost({ rect: normRect(d.p0, p) });
      return drawHits(d.hits);
    }
    d.moved = eatClick = true;
    doc.body.style.cursor = 'move';
    Object.assign(d, clampMove(d.plan, { dx: p.x - d.p0.x, dy: p.y - d.p0.y }));
    shift(d.plan, d.dx, d.dy);
  }, true);
  doc.addEventListener('mouseup', finish, true);
  doc.addEventListener('click', (e) => {
    if (!eatClick) return;
    eatClick = false;
    e.stopImmediatePropagation();
  }, true);
}
