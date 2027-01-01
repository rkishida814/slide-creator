// 複数選択時の整列・余白統一・プロットサイズ統一・等間隔配置
import { DEFAULT_FONT, DEFAULT_FONT_JA, glowOf } from '../src/core/html.js';
import { hasBoxText } from '../src/core/layout.js';
import { paragraphs, parseRich, bulletType, paraSpaceOf } from '../src/core/richtext.js';
import { ptsBounds } from '../src/core/linegeom.js';
import { isGrad } from '../src/core/gradient.js';
import { toUnit, convert, defaultPadding, imagePadding, parseBox, backgroundPadding, isBgTree } from '../src/core/units.js';
import { isGraphSrc } from './graph.js';
import { setProp, YAML } from './edit.js';
import { h, curSlide, S, findBox, freeOnly, graphKey, fmt, status, $, DEFAULT_SIZE } from './state.js';
import { isLeaf, setSel, applyView, selectionViewRect, placeIn, unionRect, visRect } from './preview.js';
import { textNeed, textNeedW, roomAlong } from './autofit.js';
import { isShape } from './shape.js';
import { isFreeText, isEmptySpace, isBlankLeaf, arrowEl, movedPts } from './canvas-ops.js';
import { editMany, round2, within, round4, plain, fileChanged } from './history-split.js';
import { sizeCtrl, resizeAlong, renderProps } from './props.js';
import { isGraphBusy } from './loader.js';
import { isMixSel, mixAlignState, runMixAlign } from './objsel.js';
import { showSbAlignPreview, runSbAlign, sbFormatState, runSbFormat, sbSelList, sbAlignState, sbUnionRect } from './scalebar-ui.js';

// ---------------------------------------------------------------- 揃える（複数選んだとき）
// 最初に選んだボックスを基準に、ほかのボックスの上・下・左・右の端を合わせる（動かす。大きさは変えない）か、高さ・幅を合わせる。
// 動かした先がほかのボックスと重なるときはできない。動いて下・右に空いた分は詰め、上・左に空いた分は空きのボックスにする。
// 大きさを変えて空いた分は詰め、足りない分は下・右のボックスを押し下げる（空きのボックスから取る）
const ALIGN_KINDS = ['top', 'bottom', 'left', 'right', 'h', 'w'];
function pathKey(p) {
  return String(p).split('.').map((x) => (/^\d+$/.test(x) ? x.padStart(4, '0') : x)).join('.');
}
// 分割 pPath の ins 番目に子を足したとき、その後ろの子（とその中）のパスを 1 つずらす
function shiftPath(path, pPath, ins) {
  const pre = `${pPath}.`;
  if (!path.startsWith(pre)) return path;
  const rest = path.slice(pre.length).split('.');
  if (+rest[0] >= ins) rest[0] = String(+rest[0] + 1);
  return pre + rest.join('.');
}
// 揃えたあとの形（基準 a、動かす b）。{ rect, run } を返す。できなければ null、変わらなければ { rect, none: true }
// 十字のボタンは「その向きに動かす」。右なら、右へ動いて揃うように、右端どうし（右へ動かないときは左端どうし）を合わせる。
// どちらの端で合わせてもその向きに動かないボックス（基準の反対側にあるもの）は動かさない
export const ALIGN_DIR = { right: [1, 'x', ['right', 'left']], left: [-1, 'x', ['left', 'right']], bottom: [1, 'y', ['bottom', 'top']], top: [-1, 'y', ['top', 'bottom']] };
// 基準の範囲 A に、範囲 R の端（edge）を合わせるときに動く量
export function alignDelta(A, R, edge) {
  if (edge === 'left') return A.x - R.x;
  if (edge === 'right') return A.x + A.w - (R.x + R.w);
  if (edge === 'top') return A.y - R.y;
  return A.y + A.h - (R.y + R.h);
}
// 押した向き（kind）に動いて揃う端。揃っていれば null（動かさない）、その向きに動かなければ false
export function dirEdge(A, R, kind, eps = 0.005) {
  const [sg, , edges] = ALIGN_DIR[kind];
  if (edges.every((e) => Math.abs(alignDelta(A, R, e)) < eps) || Math.abs(alignDelta(A, R, edges[0])) < eps) return null;
  for (const e of edges) if (sg * alignDelta(A, R, e) > eps) return e;
  return false;
}
// 真ん中：基準とのずれの合計が少ない向き（左右なら 'x'、上下なら 'y'）
function centerAxis(a, rest) {
  const c = (r, k, l) => r[k] + r[l] / 2;
  const A = alignRectOf(a);
  const sx = rest.reduce((s, b) => s + Math.abs(c(A, 'x', 'w') - c(alignRectOf(b), 'x', 'w')), 0);
  const sy = rest.reduce((s, b) => s + Math.abs(c(A, 'y', 'h') - c(alignRectOf(b), 'y', 'h')), 0);
  return sx <= sy ? 'x' : 'y';
}
function dirAlignPlan(a, b, kind, ax) {
  if (kind === 'center') {
    // 真ん中を合わせる（向きは ax。大きさは変えない）
    const r = b.rect;
    const l = ax === 'x' ? 'w' : 'h';
    const A = alignRectOf(a);
    const B = alignRectOf(b);
    const d = A[ax] + A[l] / 2 - (B[ax] + B[l] / 2);
    const rect = { ...r, [ax]: r[ax] + d };
    if (Math.abs(d) < 0.005) return { rect, none: true };
    if (b.free) {
      if (freeOverlap(b, rect)) return null;
      return { rect, run: () => editMany(b, [[ax, round2(rect[ax])]]) };
    }
    return movePlan(b, ax === 'x' ? 'cols' : 'rows', d, rect);
  }
  if (!ALIGN_DIR[kind]) return keepSizePlan(a, b, kind);
  const e = dirEdge(alignRectOf(a), alignRectOf(b), kind);
  if (!e) return { rect: b.rect, none: true };
  return alignPlan(a, b, e);
}
// 高さ・幅を揃えるボックス b が、文字（または画像）の大きさに自動で合わせる設定のとき：そのままでは、揃えた直後に
// 自動で元の大きさに戻るので、b のその設定を外してから（split_below: false）揃える。
// 文字が入りきらない大きさには揃えられない（null）。自動で合わせる向きが違う・自動で合わせないボックスは、何もしない
function keepSizePlan(a, b, kind) {
  const plan = alignPlan(a, b, kind);
  if (kind !== 'h' && kind !== 'w') return plan;
  const dir = kind === 'h' ? 'rows' : 'cols';
  const n = b.node || {};
  const text = b.kind === 'text' && !!String(n.text ?? '').trim();
  const image = b.kind === 'image' && n.split_target === 'image';
  if (!plan || plan.none || b.free || !b.src || n.split_below === false || !(text || image)) return plan;
  if ((['left', 'right'].includes(n.split_side) ? 'cols' : 'rows') !== dir) return plan;
  const need = text && dir === 'rows' ? textNeed(b) : null;
  if (need != null && need > a.rect.h + 0.01) return null;
  return {
    ...plan,
    run: () => {
      setProp(S.files[b.src.file].doc, b.src.path, 'split_below', false);
      return plan.run();
    },
  };
}
export function alignPlan(a, b, kind) {
  const r = b.rect;
  const rows = kind === 'top' || kind === 'bottom' || kind === 'h';
  const dir = rows ? 'rows' : 'cols';
  const L = (x) => (rows ? x.rect.h : x.rect.w);
  if (kind === 'h' || kind === 'w') {
    const v = L(a);
    const rect = rows ? { ...r, h: v } : { ...r, w: v };
    if (Math.abs(v - L(b)) < 0.005) return { rect, none: true };
    if (b.free) {
      if (freeOverlap(b, rect)) return null;
      return { rect, run: () => editMany(b, [[rows ? 'h' : 'w', round2(v)]]) };
    }
    return sizePlan(b, dir, v, rect);
  }
  // 位置は見えている範囲で比べる（画像のボックスは、余白を除いて見えている画像の範囲）
  const A = alignRectOf(a);
  const B = alignRectOf(b);
  const d = kind === 'top' ? A.y - B.y : kind === 'bottom' ? A.y + A.h - (B.y + B.h) : kind === 'left' ? A.x - B.x : A.x + A.w - (B.x + B.w);
  const rect = rows ? { ...r, y: r.y + d } : { ...r, x: r.x + d };
  if (Math.abs(d) < 0.005) return { rect, none: true };
  if (b.free) {
    if (freeOverlap(b, rect)) return null;
    return { rect, run: () => editMany(b, [[rows ? 'y' : 'x', round2(rows ? rect.y : rect.x)]]) };
  }
  return movePlan(b, dir, d, rect);
}
// テキストボックスの動かした先が、ほかのテキストボックスと重なるか（回したものは、見た目の範囲で比べる）
export function freeOverlap(b, rect) {
  if (isShape(b)) return false; // 図形は、ほかのものに重ねて置ける
  const eps = 0.005;
  const r = visRect({ rect, rotate: b.rotate });
  return curSlide().boxes.some((o) => {
    if (o.path === b.path || !o.free || !isFreeText(o)) return false;
    const q = visRect(o);
    return r.x < q.x + q.w - eps && q.x < r.x + r.w - eps && r.y < q.y + q.h - eps && q.y < r.y + r.h - eps;
  });
}
// 分割の中のボックス b を、並ぶ向き dir に d だけ動かす。動く先のすぐ隣が空きのボックスで、d 以上あるときだけできる
// （そうでなければ、ほかのボックスと重なる）。b が外側の分割ごと動くときは、その中にほかの中身が無いときだけ
function movePlan(b, dir, d, rect) {
  const c = sizeCtrl(b, dir);
  if (!c || !c.p.src) return null;
  const L = (x) => (dir === 'rows' ? x.rect.h : x.rect.w);
  if (c.child !== b && curSlide().boxes.some((x) => x.path !== b.path && isLeaf(x) && !isBlankLeaf(x) && within(x, c.child) && !within(x, b))) return null;
  const { p, kids, i } = c;
  const m = Math.abs(d);
  const ahead = d > 0 ? i + 1 : i - 1;
  const k = kids[ahead];
  if (!k) return null;
  if (!isEmptySpace(k)) {
    // すぐ隣がテキストのボックスなら、文字の分より余っている所までは詰めて取れる
    const need = k.kind === 'text' && isLeaf(k) ? (dir === 'rows' ? textNeed(k) : textNeedW(k)) : null;
    if (need == null || L(k) - need < m - 0.005) return null;
  } else if (L(k) < m - 0.005) return null;
  const lens = kids.map(L);
  lens[ahead] = Math.max(0, lens[ahead] - m);
  let ins = -1;
  if (d > 0) {
    // 下・右へ動かす：空いた上・左は、空きのボックスにする
    if (isEmptySpace(kids[i - 1])) lens[i - 1] += m;
    else ins = i;
  } else {
    // 上・左へ動かす：空いた下・右は詰める（この並びのいちばん下・右の空きのボックスが受け取る）
    let j = -1;
    for (let t = kids.length - 1; t > i; t--) if (isEmptySpace(kids[t])) { j = t; break; }
    if (j >= 0) lens[j] += m;
    else ins = kids.length;
  }
  return {
    rect,
    run: () => {
      const u = S.layout.unit;
      const blanks = kids.map((x) => isEmptySpace(x));
      if (ins >= 0) {
        lens.splice(ins, 0, m);
        blanks.splice(ins, 0, true);
      }
      const ratio = blanks.map((bl, j) => (bl ? round4(lens[j]) : `${round2(lens[j])}${u}`));
      if (!blanks.includes(true)) ratio[ratio.length - 1] = 1;
      const doc = S.files[p.src.file].doc;
      if (ins >= 0) {
        const seq = doc.getIn([...p.src.path, 'children'], true);
        if (p.src.mode === 'direct' && YAML.isSeq(seq)) seq.items.splice(ins, 0, doc.createNode({}));
        else {
          const ch = [...plain(p.node.children || [])];
          ch.splice(ins, 0, {});
          setProp(doc, p.src.path, 'children', ch);
        }
      }
      setProp(doc, p.src.path, 'ratio', ratio);
      return { file: p.src.file, shift: ins >= 0 ? [p.path, ins] : null };
    },
  };
}
// 分割の中のボックス b の、並ぶ向き dir の長さを v にする。縮めて空いた分は詰め、伸ばして足りない分は押し下げる。
// b が向きの違う分割の中にあるときは、その外側の部分ごと長さを変える（中のほかのボックスを切らない分だけ縮める）
function sizePlan(b, dir, v, rect) {
  const c = sizeCtrl(b, dir);
  if (!c || !c.p.src) return null;
  const L = (x) => (dir === 'rows' ? x.rect.h : x.rect.w);
  const delta = v - L(b);
  const extra = [];
  if (c.child !== b && delta < 0 && roomAlong(c.child, dir, extra) < -delta - 0.005) return null;
  const target = L(c.child) + delta;
  if (resizeAlong(c, dir, target, extra, true)) return { rect, run: () => resizeAlong(c, dir, target, extra) };
  // 下・右に空きが足りないときは、上・左の空きのボックスを縮めて伸ばす
  if (delta > 0 && growBefore(c, dir, delta, true)) return { rect, run: () => growBefore(c, dir, delta) };
  return null;
}
// c.child を、並ぶ向き dir に delta だけ伸ばす。足りない分は、前（上・左）にある空きのボックスを近い順に縮めて取る
// （その並びの前の空きで足りなければ、外側の並びで同じことをする）。できなければ null
function growBefore(c, dir, delta, dry = false) {
  const u = S.layout.unit;
  const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
  let x = c.child;
  let q = c.p;
  while (q) {
    if (q.kind === 'split' && q.node?.split === dir && q.src) {
      const sibs = curSlide().boxes.filter((b) => b.parent === q.path);
      const i = sibs.findIndex((b) => b.path === x.path);
      if (i < 0 || sibs.length !== (q.node.children || []).length) return null;
      // 空きのボックスと、中が空きのボックスだけの分割を、空きとして使う
      const empties = sibs.map((b, j) => [b, j]).filter(([b, j]) => j < i && isEmptySpace(b));
      if (empties.reduce((a, [b]) => a + L(b), 0) >= delta - 1e-6) {
        if (dry) return true;
        const ratio = Array.isArray(q.node.ratio) && q.node.ratio.length === sibs.length ? plain(q.node.ratio) : Array(sibs.length).fill(1);
        let k = null;
        sibs.forEach((b, j) => {
          if (k == null && typeof ratio[j] === 'number' && ratio[j] > 0) k = L(b) / ratio[j];
        });
        const change = (j, d) => {
          if (typeof ratio[j] === 'string' || !k) ratio[j] = `${round2(L(sibs[j]) + d)}${u}`;
          else ratio[j] = round4(ratio[j] + d / k);
        };
        let need = delta;
        for (let t = empties.length - 1; t >= 0 && need > 1e-6; t--) {
          const [b, j] = empties[t];
          const take = Math.min(L(b), need);
          change(j, -take);
          need -= take;
        }
        change(i, delta);
        setProp(S.files[q.src.file].doc, q.src.path, 'ratio', ratio);
        return fileChanged(q.src.file).then(() => true);
      }
    } else if (!(q.kind === 'split' && q.src)) {
      return null;
    }
    x = q;
    q = q.parent ? findBox(q.parent) : null;
  }
  return null;
}
// 選んだボックスで、揃え方ごとにできるかを調べる。{ kind: { ok, items: [{ b, rect }] } }
// 矢印を含めて選んだとき、またはテキストボックスとふつうのボックスをいっしょに選んだときの揃え方。
// ・ふつうのボックスもいっしょに選んだとき：最初に選んだ（矢印でない）ボックスを基準にし、選んだ順にかかわらず矢印を動かす
//   （テキストボックスも選んでいれば、それも動かす。基準でないふつうのボックスは動かさない）
// ・矢印とテキストボックスだけを選んだとき：最初に選んだものを基準に、ほかを動かす
// 上下左右は、押した向きに動いて揃う端で合わせる。真ん中は、左右と上下のうち、まだ合っていなくてずれの少ない向きの真ん中を合わせる。
// 矢印の範囲は、線の点（始点・終点・曲線の点）の範囲。null：矢印を含まない
const FREE_ALIGN_KINDS = ['top', 'bottom', 'left', 'right', 'center'];
function arrowAlignSel() {
  const bs = (S.sel || []).map(findBox).filter(Boolean);
  // 矢印を含むとき、または自由な位置のもの（テキストボックス）とふつうのボックスをいっしょに選んだとき
  const mixed = bs.some((b) => b.free) && bs.some((b) => !b.free);
  if (bs.length < 2 || S.layer !== 'main' || !(mixed || bs.some((b) => b.kind === 'arrow'))) return null;
  if (bs.some((b) => b.free && !b.src)) return null;
  const allFree = bs.every((b) => b.free);
  const base = allFree ? bs[0] : bs.find((b) => !b.free);
  const movers = bs.filter((b) => b !== base && b.free);
  if (!base || !movers.length) return null;
  return { base, movers };
}
// 揃えるときに比べる範囲。矢印は線の点の範囲、画像のボックスは見えている画像の範囲（余白・寄せを除く）、ほかは枠。
// 回したテキストボックスは、回したあとの見た目の範囲（回す前の枠の端は、見た目の端と違う所にある）
export function alignRectOf(b) {
  if (b.kind === 'image') {
    const el = curSlide().elements.find((e) => e.path === b.path && e.type === 'image' && !e.background && !e.icon);
    return el && !b.rotate ? el.rect : visRect(b);
  }
  if (b.kind !== 'arrow') return visRect(b);
  const a = arrowEl(b);
  if (!a) return b.rect;
  const B = ptsBounds(a.pts, a.curve);
  return { x: B.x, y: B.y, w: B.w, h: B.h };
}
function arrowAlignState() {
  const sel = arrowAlignSel();
  if (!sel) return null;
  const A = alignRectOf(sel.base);
  const items = sel.movers.map((b) => ({ b, R: alignRectOf(b) }));
  const cx = (r) => r.x + r.w / 2;
  const cy = (r) => r.y + r.h / 2;
  const sumX = items.reduce((s, x) => s + Math.abs(cx(A) - cx(x.R)), 0);
  const sumY = items.reduce((s, x) => s + Math.abs(cy(A) - cy(x.R)), 0);
  const eps = 0.005;
  // 真ん中：ずれの少ない向きで合わせる（もう合っている向きがあれば、それ以上は動かさない）
  const useX = sumX <= sumY;
  const out = {};
  for (const kind of FREE_ALIGN_KINDS) {
    const its = items.map(({ b, R }) => {
      let dx = 0;
      let dy = 0;
      if (ALIGN_DIR[kind]) {
        const e = dirEdge(A, R, kind, eps);
        const d = e ? alignDelta(A, R, e) : 0;
        if (ALIGN_DIR[kind][1] === 'x') dx = d;
        else dy = d;
      } else if (useX) dx = cx(A) - cx(R);
      else dy = cy(A) - cy(R);
      const none = Math.abs(dx) < eps && Math.abs(dy) < eps;
      const rect = { ...b.rect, x: b.rect.x + dx, y: b.rect.y + dy };
      // テキストボックスは、ほかのテキストボックスと重なる所へは動かさない
      const ok = none || b.kind === 'arrow' || !freeOverlap(b, rect);
      return { b, dx, dy, none, plan: ok ? { rect, none } : null };
    });
    out[kind] = { ok: its.every((x) => x.plan) && its.some((x) => !x.none), items: its, free: true };
  }
  return out;
}
// 矢印を含めて選んだときに揃える。動かすものを全部書いてから描き直す（⌘Z 1 回で全部戻る）
async function runArrowAlign(kind) {
  const st = arrowAlignState()?.[kind];
  if (!st?.ok) return;
  const files = new Set();
  for (const { b, dx, dy, none } of st.items) {
    if (none) continue;
    const doc = S.files[b.src.file].doc;
    if (b.kind === 'arrow') setProp(doc, b.src.path, 'arrow', movedPts(b, dx, dy).flat().map(round2));
    else {
      setProp(doc, b.src.path, 'x', round2(b.rect.x + dx));
      setProp(doc, b.src.path, 'y', round2(b.rect.y + dy));
    }
    files.add(b.src.file);
  }
  const sel = [...S.sel];
  await Promise.all([...files].map((f) => fileChanged(f)));
  setSel(sel.filter((x) => findBox(x)));
  applyView();
  renderProps();
}
function alignState() {
  const bs = (S.sel || []).map(findBox).filter(Boolean);
  const out = {};
  if (bs.length < 2 || S.layer !== 'main') return out;
  const fa = arrowAlignState();
  if (fa) return Object.assign(fa, distState());
  const [a, ...rest] = bs;
  const ax = centerAxis(a, rest);
  for (const kind of [...ALIGN_KINDS, 'center']) {
    const items = rest.map((b) => ({ b, plan: dirAlignPlan(a, b, kind, ax) }));
    const ok = items.every((x) => x.plan) && items.some((x) => !x.plan.none);
    out[kind] = { ok, items };
  }
  out.plotH = plotAlignState(bs);
  out.plotW = plotWAlignState(bs);
  out.pad = padAlignState(bs);
  return Object.assign(out, distState());
}
// ---- 余白・枠線と文字の書式を揃える：最初に選んだボックスと同じ文字の余白（padding）・画像の余白（image_padding）・枠線（border・image_border）・文字の書式を、ほかの選んだボックスにも当てる
function boxPad4(b, key) {
  const u = S.layout.unit;
  const raw = key === 'padding' ? (b.node?.padding ?? defaultPadding(b.kind === 'empty' ? 'text' : b.kind)) : imagePadding(b.node || {});
  const o = parseBox(raw, u);
  return [o.t, o.r, o.b, o.l].map((x) => Math.round(x * 1000) / 1000);
}
function padEq(a, b) {
  return a.every((v, i) => Math.abs(v - b[i]) < 0.001);
}
function padForNode(b, key, v) {
  const u = S.layout.unit;
  const defRaw = key === 'padding' ? defaultPadding(b.kind === 'empty' ? 'text' : b.kind) : imagePadding({ ...(b.node || {}), image_padding: undefined });
  const def = parseBox(defRaw, u);
  const dv = [def.t, def.r, def.b, def.l].map((x) => Math.round(x * 1000) / 1000);
  if (padEq(v, dv)) return undefined;
  return v.every((x) => Math.abs(x - v[0]) < 0.001) ? v[0] : v;
}
// 文字の書式を揃える（余白を揃えるボタンで一緒に行う）。
// 文字全体に付いている書式だけを比べて揃える。一部の文字だけに付けた書式（強調の色・太字、上付き・下付きなど）はそのまま残す
// size は state.js の DEFAULT_SIZE と同じ。読み込みの途中ではまだ使えないので、使うときに読む
const FONT_DEFAULT = { get size() { return DEFAULT_SIZE; }, color: '#000000', family: DEFAULT_FONT, family_ja: DEFAULT_FONT_JA };
// 文の中の印（<size> など）で書いた書式：font の項目 → [文字の並びからの読み方, 印を外す正規表現]
const INLINE_FMT = {
  size: [(g) => g.size, /<size\s[^>]*>|<\/size>/gi],
  color: [(g) => (isGrad(g.color) ? g.color : g.color ? `#${g.color}` : undefined), /<color\s[^>]*>|<\/color>/gi],
  glow: [(g) => g.glow, /<glow(?:\s[^>]*)?>|<\/glow>/gi],
  bold: [(g) => g.b || undefined, /<\/?b>/gi],
  italic: [(g) => g.i || undefined, /<\/?i>/gi],
};
const sameVal = (x, y) => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);
// 文字全体の書式 { font, inline }。inline：文の中の印で、文字全体に付けてある項目
export function textFormat(b) {
  const font = plain({ ...(b.inherited?.font || {}), ...(b.node?.font || {}) });
  const inline = new Set();
  const runs = paragraphs(b.node?.text).flatMap((p) => parseRich(p)).filter((g) => !g.br && g.text.trim());
  for (const [k, [get]] of Object.entries(INLINE_FMT)) {
    const v = runs.length ? get(runs[0]) : undefined;
    if (v === undefined || !runs.every((g) => sameVal(get(g), v))) continue;
    font[k] = v;
    inline.add(k);
  }
  font.glow = glowOf(font);
  for (const k of ['bold', 'italic', 'glow']) if (!font[k]) delete font[k];
  for (const [k, v] of Object.entries(FONT_DEFAULT)) font[k] ??= v;
  if (typeof font.color === 'string' && !isGrad(font.color)) font.color = font.color.toUpperCase();
  return { font, inline };
}
// ボックス全体の書式（['font', 項目]）を pairs で書くとき、全部の文字に付けてあるその書式の印を外す（外さないと、印のほうが優先され、見た目が変わらない）。
// 一部の文字だけに付けた印は残す。text は今の文字
export function withoutWholeMarks(text, pairs) {
  if (typeof text !== 'string' || pairs.some(([k]) => k === 'text')) return pairs;
  const { inline } = textFormat({ node: { text } });
  let t = text;
  for (const [k] of pairs) if (Array.isArray(k) && k[0] === 'font' && inline.has(k[1])) t = t.replace(INLINE_FMT[k[1]][1], '');
  return t === text ? pairs : [...pairs, ['text', t]];
}
// a の文字の書式に b を合わせるための書き換え [[項目, 値], …]。
// a・b に文字が無くても、設定どうしを比べて書く（これから入れる文字が、同じ書式になるように）
export function textFormatPairs(a, b) {
  if (!['text', 'empty', 'image'].includes(b.kind)) return [];
  const bn = b.node || {};
  const an = a.node || {};
  const pairs = [];
  const fa = textFormat(a).font;
  const { font: fb, inline } = textFormat(b);
  const inh = b.inherited || {};
  const text0 = String(bn.text ?? '');
  let text = text0;
  for (const k of new Set([...Object.keys(fa), ...Object.keys(fb)])) {
    if (sameVal(fa[k], fb[k])) continue;
    if (inline.has(k)) text = text.replace(INLINE_FMT[k][1], '');
    // 親から受け継ぐ値（無ければ既定）と同じなら書かない。受け継いだ太字・斜体・光彩を外すときは false と書く
    const base = inh.font?.[k] ?? FONT_DEFAULT[k];
    pairs.push([['font', k], sameVal(fa[k], base) ? undefined : fa[k] ?? false]);
  }
  if (text !== text0) pairs.push(['text', text]);
  for (const [k, def] of [['line_height', 1.2], ['para_space', 0]]) {
    const v = an[k] ?? a.inherited?.[k] ?? def;
    if (v !== (bn[k] ?? inh[k] ?? def)) pairs.push([k, v === (inh[k] ?? def) ? undefined : v]);
  }
  const bg = plain(an.text_bg);
  if (!sameVal(bg, plain(bn.text_bg))) pairs.push(['text_bg', bg ?? undefined]);
  return pairs;
}
// 合わせる先：文字の余白と書式は、選んだ順でいちばん先の、文字のあるボックス（どれにも文字が無ければ、最初に選んだボックス）。
// 画像の余白は、いちばん先の、画像のあるボックス（無ければそろえない）。
// 文字の無いボックスどうしでも、これから入れる文字の書式が違えばそろえる
// ボックスの枠線は、最初に選んだボックス。画像の枠線は、画像の余白と同じく、いちばん先の、画像のあるボックス（画像の無いボックスには書かない）。
// 合わせる先に枠線が無ければ、ほかのボックスの枠線も外す
const borderOf = (v) => {
  const b = plain(v);
  if (!b || typeof b !== 'object' || !(Number(b.width ?? 1) > 0)) return null;
  const color = String(b.color ?? '#000000');
  return { width: Number(b.width ?? 1), color: color.startsWith('#') ? color.toUpperCase() : color, ...(Number(b.dash) > 0 ? { dash: Number(b.dash) } : {}) };
};
function borderPairs(refs, b) {
  const pairs = [];
  const put = (key, a) => {
    if (!a || a === b) return;
    const v = borderOf(a.node?.[key]);
    if (!sameVal(v, borderOf(b.node?.[key]))) pairs.push([key, v ?? undefined]);
  };
  put('border', refs.box);
  if (b.node?.image != null) put('image_border', refs.image);
  return pairs;
}
// 背景色と背景の余白は、枠線と同じく、最初に選んだボックスに合わせる。画像の背景と、分けた背景はそろえない
const bgColorOf = (b) => {
  const bg = b.node?.background;
  if (bg == null) return null;
  if (typeof bg === 'string') return bg.startsWith('#') ? bg.toUpperCase() : bg;
  return isBgTree(bg) || bg.image || !bg.color ? undefined : isGrad(bg.color) ? bg.color : String(bg.color).toUpperCase();
};
function backgroundPairs(a, b) {
  if (!a || a === b) return [];
  const ca = bgColorOf(a);
  const cb = bgColorOf(b);
  if (ca === undefined || cb === undefined) return [];
  const pairs = ca === cb ? [] : [['background', ca ?? undefined]];
  const padOf = (x) => {
    if (x.node?.background_padding === 'auto') return 'auto';
    const p = backgroundPadding(x.node, x.kind, S.layout.unit);
    const v = [p.t, p.r, p.b, p.l].map((y) => Math.round(y * 1000) / 1000);
    return v.every((y) => y === v[0]) ? v[0] : v;
  };
  if (ca == null) {
    if (b.node?.background_padding != null) pairs.push(['background_padding', undefined]);
  } else if (cb == null || !sameVal(padOf(a), padOf(b))) pairs.push(['background_padding', padOf(a)]);
  return pairs;
}
function padAlignRefs(bs) {
  const text = bs.find((b) => hasBoxText(b.node)) || bs[0];
  const image = bs.find((b) => b.node?.image != null) || null;
  return { text, image, box: bs[0] };
}
// 文字の揃え方（横・縦）。a と同じにする。画像の位置は変えない：
// 画像だけのボックスには書かず、文字と画像の両方があるボックスでは、画像だけの位置に今の位置を書いておく
const ALIGN_DEF = { align: 'left', valign: 'top' };
const imageOnly = (b) => b.node?.image != null && !hasBoxText(b.node);
function textAlignPairs(a, b) {
  if (a === b || imageOnly(a) || imageOnly(b) || !['text', 'empty', 'image'].includes(b.kind)) return [];
  const im = b.node?.image != null ? curSlide().elements.find((e) => e.type === 'image' && e.path === b.path && !e.icon && !e.background) : null;
  const pairs = [];
  for (const [k, def] of Object.entries(ALIGN_DEF)) {
    const now = (x) => x.node?.[k] ?? x.inherited?.[k] ?? def;
    const v = now(a);
    if (v === now(b)) continue;
    pairs.push([k, v === (b.inherited?.[k] ?? def) ? undefined : v]);
    if (im && b.node[`image_${k}`] == null) pairs.push([`image_${k}`, im[k]]);
  }
  return pairs;
}
// このボタンではそろえない設定のうち、a と b で違うものの名前（「もう揃っています」とだけ出して、違いを隠さないため）
function restDiffs(a, b) {
  const an = a.node || {};
  const bn = b.node || {};
  const out = [];
  const add = (name, f) => sameVal(f(an), f(bn)) || out.push(name);
  if (hasBoxText(an) && hasBoxText(bn)) {
    const paras = (n) => paragraphs(n.text).filter((p) => parseRich(p).some((g) => g.text.trim()));
    const runs = (n) => paras(n).flatMap(parseRich).filter((g) => !g.br && g.text.trim());
    const kinds = (list) => [...new Set(list.map((x) => JSON.stringify(x ?? null)))].sort();
    // 文字全体に付いているもの（1 種類だけ）はそろえる対象なので、混ざっているときだけ比べる
    add('一部の文字だけに付けた書式', (n) => Object.values(INLINE_FMT).map(([get]) => kinds(runs(n).map(get))).map((x) => (x.length > 1 ? x : null)));
    add('下線', (n) => kinds(runs(n).map((g) => g.u)));
    add('上付き・下付き', (n) => kinds(runs(n).map((g) => (g.sup ? 'sup' : g.sub ? 'sub' : null))));
    add('箇条書き', (n) => kinds(paras(n).map(bulletType)));
    add('段落ごとの間隔', (n) => kinds(paras(n).slice(1).map(paraSpaceOf).filter((x) => x != null)));
  }
  add('見出しアイコン', (n) => (n.icon ? [n.icon, n.icon_size] : null));
  add('背景の画像', (n) => (bgColorOf({ node: n }) === undefined ? plain(n.background) : null));
  if (an.image != null && bn.image != null) {
    const el = (x) => curSlide().elements.find((e) => e.type === 'image' && e.path === x.path && !e.icon && !e.background);
    const [ia, ib] = [el(a), el(b)];
    if (ia && ib) {
      if (ia.align !== ib.align || ia.valign !== ib.valign) out.push('画像の位置');
      if (ia.fit !== ib.fit) out.push('画像の入れ方');
    }
    for (const [k, name] of [['image_brightness', '明るさ'], ['image_contrast', 'コントラスト'], ['image_transparency', '透明度'], ['image_rotate', '画像の回転'], ['image_flip', '画像の反転']]) add(name, (n) => n[k] || null);
  }
  return out;
}
function padAlignPairs(refs, b) {
  const pairs = [];
  for (const [key, a] of [['padding', refs.text], ['image_padding', refs.image]]) {
    if (!a || a === b || (key === 'image_padding' && b.node?.image == null)) continue;
    const v = boxPad4(a, key);
    if (!padEq(boxPad4(b, key), v)) pairs.push([key, padForNode(b, key, v)]);
  }
  pairs.push(...borderPairs(refs, b), ...backgroundPairs(refs.box, b));
  return refs.text !== b ? [...pairs, ...textFormatPairs(refs.text, b), ...textAlignPairs(refs.text, b)] : pairs;
}
function padAlignState(bs) {
  if (bs.length < 2 || bs.some((b) => !b.src || b.kind === 'arrow' || isShape(b))) return { ok: false, why: 'ボックスだけを選んでください' };
  const refs = padAlignRefs(bs);
  if (bs.some((b) => padAlignPairs(refs, b).length)) return { ok: true };
  const rest = [...new Set(bs.slice(1).flatMap((b) => restDiffs(bs[0], b)))];
  const done = '余白・枠線・背景・文字の書式と揃え方は、もう揃っています';
  return { ok: false, why: rest.length ? `${done}。次の設定は違いますが、このボタンではそろえません：${rest.join('、')}` : done };
}
export async function runPadAlign() {
  const bs = (S.sel || []).map(findBox).filter(Boolean);
  if (!padAlignState(bs).ok) return;
  const refs = padAlignRefs(bs);
  const files = new Set();
  const refit = [];
  for (const b of bs) {
    const pairs = padAlignPairs(refs, b);
    if (!pairs.length) continue;
    for (const [k, v] of pairs) setProp(S.files[b.src.file].doc, b.src.path, k, v);
    files.add(b.src.file);
    if (b.kind === 'text') refit.push(b.path);
  }
  // 文字の大きさや余白が変わると文字の高さも変わるので、描き直したあとにボックスを合わせる
  if (refit.length) S.pendingFit = refit;
  for (const f of files) await fileChanged(f);
  applyView();
  renderProps();
}
// ---- プロットの高さ・幅を揃える：最初に選んだグラフのプロット（軸で囲まれた部分）の高さ・幅を、ほかのグラフのボックスに記録する（plot_height・plot_width）。
// 描くときは、高さは上の余白のみ、幅は右の余白のみを変えて揃える（graph.js）。下の余白（横軸ラベル側）・左の余白（縦軸ラベル側）・軸ラベルは一切変えない。
// 図として固定したグラフは描き直さないので、揃えられる側にはなれない。
// 揃える先が固定したグラフなら、固定したときに記録したプロットの高さ・幅（graph_fixed_plot・graph_fixed_plot_w）を使う
const isGraphBox = (b) => !!(b && b.kind === 'image' && !b.free && isGraphSrc(String(b.node?.image ?? '')));
export function plotHeightOf(b) {
  if (!isGraphBox(b)) return null;
  if (b.node?.graph_fixed != null) return b.node.graph_fixed_plot != null ? toUnit(b.node.graph_fixed_plot, S.layout.unit) : null;
  const r = S.graphs.get(graphKey(String(b.node.image), b.path));
  const L = r?.layout;
  if (!L || !(r.ptPerPx > 0) || r.fixed) return null;
  // 有意差の記号などを含めた高さ：プロットの高さ＋上の余白のうち記号などが入る分（natural.t。そろえるために足した余白は含めない）
  const top = Math.min(L.mt, r.natural?.t ?? L.mt);
  return convert((L.fh - L.mt - L.mb + top) * r.ptPerPx, 'pt', S.layout.unit);
}
export function plotWidthOf(b) {
  if (!isGraphBox(b)) return null;
  if (b.node?.graph_fixed != null) return b.node.graph_fixed_plot_w != null ? toUnit(b.node.graph_fixed_plot_w, S.layout.unit) : null;
  const r = S.graphs.get(graphKey(String(b.node.image), b.path));
  const L = r?.layout;
  if (!L || !(r.ptPerPx > 0) || r.fixed) return null;
  return convert((L.fw - L.ml - L.mr) * r.ptPerPx, 'pt', S.layout.unit);
}
// ボックスの上・右の画像の余白（長さ）。伸ばして入りきらない分はここから取る（ボックスの大きさは変えない）
function imgPadTop(b) {
  return parseBox(imagePadding(b.node), S.layout.unit).t;
}
function imgPadRight(b) {
  return parseBox(imagePadding(b.node), S.layout.unit).r;
}
// 揃えられる側のグラフで、下の余白を変えずにボックスの中に入る高さの上限・下限（有意差の記号のいちばん上から横軸まで）
function plotMaxOf(b, withPad = false) {
  const r = S.graphs.get(graphKey(String(b.node.image), b.path));
  const L = r?.layout;
  if (!L || !(r.ptPerPx > 0) || r.fixed) return null;
  const mb = L.mb;
  const padPx = withPad ? convert(imgPadTop(b), S.layout.unit, 'pt') / r.ptPerPx : 0;
  const fh = L.fh + padPx;
  const nt = r.natural?.t ?? 0;
  const half = r.natural?.yHalf ?? 0;
  const tSafe = Math.max(nt, fh - mb - 20);
  const tLo = Math.min(tSafe, Math.max(nt, half > 0 ? Math.ceil(2 * (half + 2) - fh + mb) : 0));
  return convert((fh - tLo - mb + nt) * r.ptPerPx, 'pt', S.layout.unit);
}
function plotMinOf(b) {
  const r = S.graphs.get(graphKey(String(b.node.image), b.path));
  const L = r?.layout;
  if (!L || !(r.ptPerPx > 0) || r.fixed) return null;
  const mb = L.mb;
  const fh = L.fh;
  const nt = r.natural?.t ?? 0;
  const half = r.natural?.yHalf ?? 0;
  const tSafe = Math.max(nt, fh - mb - 20);
  const tLo = Math.min(tSafe, Math.max(nt, half > 0 ? Math.ceil(2 * (half + 2) - fh + mb) : 0));
  const tHi = Math.min(tSafe, half > 0 ? Math.floor(fh + mb - 2 * (half + 2)) : tSafe);
  const tCap = Math.max(tLo, tHi);
  return convert((fh - tCap - mb + nt) * r.ptPerPx, 'pt', S.layout.unit);
}
// 揃えられる側のグラフで、左の余白を変えずにボックスの中に入る幅の上限・下限
function plotWMaxOf(b, withPad = false) {
  const r = S.graphs.get(graphKey(String(b.node.image), b.path));
  const L = r?.layout;
  if (!L || !(r.ptPerPx > 0) || r.fixed) return null;
  const ml = L.ml;
  const padPx = withPad ? convert(imgPadRight(b), S.layout.unit, 'pt') / r.ptPerPx : 0;
  const fw = L.fw + padPx;
  const nr = r.natural?.r ?? 0;
  const xHalf = r.natural?.xHalf ?? 0;
  const rSafe = Math.max(nr, fw - ml - 20);
  const rLo = Math.min(rSafe, Math.max(nr, xHalf > 0 ? Math.ceil(2 * (xHalf + 2) - fw + ml) : 0));
  return convert((fw - ml - rLo) * r.ptPerPx, 'pt', S.layout.unit);
}
function plotWMinOf(b) {
  const r = S.graphs.get(graphKey(String(b.node.image), b.path));
  const L = r?.layout;
  if (!L || !(r.ptPerPx > 0) || r.fixed) return null;
  const ml = L.ml;
  const fw = L.fw;
  const nr = r.natural?.r ?? 0;
  const xHalf = r.natural?.xHalf ?? 0;
  const rSafe = Math.max(nr, fw - ml - 20);
  const rLo = Math.min(rSafe, Math.max(nr, xHalf > 0 ? Math.ceil(2 * (xHalf + 2) - fw + ml) : 0));
  const rHi = Math.min(rSafe, xHalf > 0 ? Math.floor(fw + ml - 2 * (xHalf + 2)) : rSafe);
  const rCap = Math.max(rLo, rHi);
  return convert((fw - ml - rCap) * r.ptPerPx, 'pt', S.layout.unit);
}
function plotAlignState(bs) {
  const [a, ...rest] = bs;
  const items = rest.map((b) => ({ b, plan: isGraphBox(b) && b.node?.graph_fixed == null ? { rect: b.rect } : null }));
  const ref = plotHeightOf(a);
  const short = []; // ボックスに入りきらない（伸ばしきれない）
  const limit = []; // 縦軸名が図の下端で切れない限界で止まる（縮めきれない）
  if (ref != null) {
    for (const x of items) {
      if (!x.plan) continue;
      const cur = plotHeightOf(x.b) ?? -1;
      const mx = plotMaxOf(x.b, true);
      const mn = plotMinOf(x.b);
      if (mx != null && ref > mx + 0.01) short.push({ b: x.b, d: ref - mx, stuck: Math.abs(cur - mx) < 0.01 });
      else if (mn != null && ref < mn - 0.01) limit.push({ b: x.b, d: mn - ref, stuck: Math.abs(cur - mn) < 0.01 });
    }
  }
  let why = '';
  const fmt = (arr) => arr.map((x) => `${round2(x.d)} ${S.layout.unit}`).join('、');
  const shortText = () => fmt(short);
  const limitText = () => fmt(limit);
  if (!bs.every(isGraphBox)) why = 'グラフのボックスだけを選んでください';
  else if (bs.some((b) => isGraphBusy(b.path))) why = 'グラフを描き直している途中です。点線の枠が消えてから押してください';
  else if (ref == null) why = a.node?.graph_fixed != null ? '最初に選んだグラフは、プロットの高さを記録する前に固定したものです。固定をいったん外して入れ直すと記録されます' : '最初に選んだグラフを、まだ描けていません';
  else if (items.some((x) => !x.plan)) why = '図として固定したグラフは描き直さないので、揃えられません（固定を外してから揃えてください）';
  else if (items.every((x) => Math.abs((plotHeightOf(x.b) ?? -1) - ref) < 0.01)) why = 'もう揃っています';
  else if ((short.length || limit.length) && items.every((x) => short.some((s) => s.b === x.b && s.stuck) || limit.some((l) => l.b === x.b && l.stuck) || Math.abs((plotHeightOf(x.b) ?? -1) - ref) < 0.01)) {
    const parts = [];
    if (short.length) parts.push(`ボックスの中に入りきらない（上の画像の余白を 0 にしても足りない長さ：${shortText()}。ボックスの高さは高さを揃えるボタンで変えられます）`);
    if (limit.length) parts.push(`縦軸名が図の下端で切れるためこれ以上縮められない（縮めきれない長さ：${limitText()}。文字サイズや改行で調整してください）`);
    why = `これ以上揃えられません：${parts.join('／')}`;
  }
  return { ok: !why, items, ref, why, short, limit, shortText, limitText };
}
async function runPlotAlign() {
  const st = plotAlignState((S.sel || []).map(findBox).filter(Boolean));
  if (!st.ok) return status(st.why, true);
  if (st.short.length) status(`一部のグラフは、上の画像の余白を 0 にしてもボックスの中に入りきらないので、入るところまでにしました（足りない長さ：${st.shortText()}）。ボックスの高さは、高さを揃えるボタンで変えられます`, true);
  else if (st.limit.length) status(`一部のグラフは、縦軸名が図の下端で切れない限界までで止めました（縮めきれない長さ：${st.limitText()}）。軸ラベルや下の余白は変更しません`, true);
  const files = new Set();
  // 基準（最初に選んだグラフ）は、自分の長さが基準なので、前に揃えられる側として書かれた記録があれば消す
  const a = findBox((S.sel || [])[0]);
  if (a?.node?.plot_height != null) {
    setProp(S.files[a.src.file].doc, a.src.path, 'plot_height', undefined);
    files.add(a.src.file);
  }
  for (const { b } of st.items) {
    const doc = S.files[b.src.file].doc;
    setProp(doc, b.src.path, 'plot_height', `${round2(st.ref)}${S.layout.unit}`);
    // ボックスの中に入りきらない分は、上の画像の余白を小さくして取る（ボックスの大きさは変えない。左右・下の余白は変えない）
    const mx = plotMaxOf(b);
    if (mx != null && st.ref > mx + 0.005) {
      const ip = parseBox(imagePadding(b.node), S.layout.unit);
      const t = Math.max(0, round2(ip.t - (st.ref - mx)));
      setProp(doc, b.src.path, 'image_padding', [t, round2(ip.r), round2(ip.b), round2(ip.l)]);
    }
    files.add(b.src.file);
  }
  await Promise.all([...files].map((f) => fileChanged(f)));
}
function plotWAlignState(bs) {
  const [a, ...rest] = bs;
  const items = rest.map((b) => ({ b, plan: isGraphBox(b) && b.node?.graph_fixed == null ? { rect: b.rect } : null }));
  const ref = plotWidthOf(a);
  const short = []; // ボックスに入りきらない（伸ばしきれない）
  const limit = []; // 横軸名が図の左端で切れない限界で止まる（縮めきれない）
  if (ref != null) {
    for (const x of items) {
      if (!x.plan) continue;
      const cur = plotWidthOf(x.b) ?? -1;
      const mx = plotWMaxOf(x.b, true);
      const mn = plotWMinOf(x.b);
      if (mx != null && ref > mx + 0.01) short.push({ b: x.b, d: ref - mx, stuck: Math.abs(cur - mx) < 0.01 });
      else if (mn != null && ref < mn - 0.01) limit.push({ b: x.b, d: mn - ref, stuck: Math.abs(cur - mn) < 0.01 });
    }
  }
  let why = '';
  const fmt = (arr) => arr.map((x) => `${round2(x.d)} ${S.layout.unit}`).join('、');
  const shortText = () => fmt(short);
  const limitText = () => fmt(limit);
  if (!bs.every(isGraphBox)) why = 'グラフのボックスだけを選んでください';
  else if (bs.some((b) => isGraphBusy(b.path))) why = 'グラフを描き直している途中です。点線の枠が消えてから押してください';
  else if (ref == null) why = a.node?.graph_fixed != null ? '最初に選んだグラフは、プロットの幅を記録する前に固定したものです。固定をいったん外して入れ直すと記録されます' : '最初に選んだグラフを、まだ描けていません';
  else if (items.some((x) => !x.plan)) why = '図として固定したグラフは描き直さないので、揃えられません（固定を外してから揃えてください）';
  else if (items.every((x) => Math.abs((plotWidthOf(x.b) ?? -1) - ref) < 0.01)) why = 'もう揃っています';
  else if ((short.length || limit.length) && items.every((x) => short.some((s) => s.b === x.b && s.stuck) || limit.some((l) => l.b === x.b && l.stuck) || Math.abs((plotWidthOf(x.b) ?? -1) - ref) < 0.01)) {
    const parts = [];
    if (short.length) parts.push(`ボックスの中に入りきらない（右の画像の余白を 0 にしても足りない長さ：${shortText()}。ボックスの幅は幅を揃えるボタンで変えられます）`);
    if (limit.length) parts.push(`横軸名が図の左端で切れるためこれ以上縮められない（縮めきれない長さ：${limitText()}。文字サイズや改行で調整してください）`);
    why = `これ以上揃えられません：${parts.join('／')}`;
  }
  return { ok: !why, items, ref, why, short, limit, shortText, limitText };
}
async function runPlotWAlign() {
  const st = plotWAlignState((S.sel || []).map(findBox).filter(Boolean));
  if (!st.ok) return status(st.why, true);
  if (st.short.length) status(`一部のグラフは、右の画像の余白を 0 にしてもボックスの中に入りきらないので、入るところまでにしました（足りない長さ：${st.shortText()}）。ボックスの幅は、幅を揃えるボタンで変えられます`, true);
  else if (st.limit.length) status(`一部のグラフは、横軸名が図の左端で切れない限界までで止めました（縮めきれない長さ：${st.limitText()}）。軸ラベルや左の余白は変更しません`, true);
  const files = new Set();
  const a = findBox((S.sel || [])[0]);
  if (a?.node?.plot_width != null) {
    setProp(S.files[a.src.file].doc, a.src.path, 'plot_width', undefined);
    files.add(a.src.file);
  }
  for (const { b } of st.items) {
    const doc = S.files[b.src.file].doc;
    setProp(doc, b.src.path, 'plot_width', `${round2(st.ref)}${S.layout.unit}`);
    // ボックスの中に入りきらない分は、右の画像の余白を小さくして取る（ボックスの大きさは変えない。上下・左の余白は変えない）
    const mx = plotWMaxOf(b);
    if (mx != null && st.ref > mx + 0.005) {
      const ip = parseBox(imagePadding(b.node), S.layout.unit);
      const r = Math.max(0, round2(ip.r - (st.ref - mx)));
      setProp(doc, b.src.path, 'image_padding', [round2(ip.t), r, round2(ip.b), round2(ip.l)]);
    }
    files.add(b.src.file);
  }
  await Promise.all([...files].map((f) => fileChanged(f)));
}
// ---- 等間隔に並べる（distH・distV）と、ペアの間隔を合わせる（pairH・pairV）
// 等間隔：3 個以上。並ぶ向きの位置の順に並べ、隣どうしの縁と縁の間を、いまの平均にそろえる。最初に選んだものは動かさない
// ペア：4 個以上の偶数個。選んだ順に 2 個ずつ組にし、最初の組の縁と縁の間に、2 組目からの間を合わせる（組の 2 個目を動かす）
// 矢印の範囲は線の点の範囲。テキストボックス・矢印はそのまま動かし、ふつうのボックスは、動く先のすぐ隣が空きのボックスのときだけ動かせる
const DIST_KINDS = ['distH', 'distV', 'pairH', 'pairV'];
function distItem(b, ax, d) {
  const rect = { ...b.rect, [ax]: b.rect[ax] + d };
  if (Math.abs(d) < 0.005) return { b, d, none: true, plan: { rect, none: true } };
  if (b.free) {
    const ok = b.kind === 'arrow' || !freeOverlap(b, rect);
    return { b, d, plan: ok ? { rect } : null };
  }
  const pl = movePlan(b, ax === 'x' ? 'cols' : 'rows', d, rect);
  return { b, d, plan: pl ? { rect } : null };
}
function distState() {
  const bs = (S.sel || []).map(findBox).filter(Boolean);
  const out = {};
  if (bs.length < 3 || S.layer !== 'main') return out;
  for (const kind of DIST_KINDS) {
    const ax = kind.endsWith('H') ? 'x' : 'y';
    const sz = ax === 'x' ? 'w' : 'h';
    const R = new Map(bs.map((b) => [b.path, alignRectOf(b)]));
    const target = new Map();
    if (kind.startsWith('dist')) {
      const ord = [...bs].sort((a, b) => R.get(a.path)[ax] - R.get(b.path)[ax]);
      const n = ord.length;
      const first = R.get(ord[0].path);
      const last = R.get(ord[n - 1].path);
      const sumSz = ord.reduce((s, b) => s + R.get(b.path)[sz], 0);
      const g = (last[ax] + last[sz] - first[ax] - sumSz) / (n - 1);
      const bi = ord.indexOf(bs[0]);
      const pos = ord.map((b) => R.get(b.path)[ax]);
      for (let i = bi + 1; i < n; i++) pos[i] = pos[i - 1] + R.get(ord[i - 1].path)[sz] + g;
      for (let i = bi - 1; i >= 0; i--) pos[i] = pos[i + 1] - g - R.get(ord[i].path)[sz];
      ord.forEach((b, i) => target.set(b.path, pos[i]));
    } else {
      if (bs.length < 4 || bs.length % 2) {
        out[kind] = { ok: false, items: [], ax };
        continue;
      }
      const gapOf = (A, B) => (B[ax] >= A[ax] ? B[ax] - (A[ax] + A[sz]) : A[ax] - (B[ax] + B[sz]));
      const g0 = gapOf(R.get(bs[0].path), R.get(bs[1].path));
      for (let i = 2; i < bs.length; i += 2) {
        const A = R.get(bs[i].path);
        const B = R.get(bs[i + 1].path);
        target.set(bs[i + 1].path, B[ax] >= A[ax] ? A[ax] + A[sz] + g0 : A[ax] - g0 - B[sz]);
      }
    }
    const items = bs.filter((b) => target.has(b.path)).map((b) => distItem(b, ax, target.get(b.path) - R.get(b.path)[ax]));
    out[kind] = { ok: items.every((x) => x.plan) && items.some((x) => !x.none), items, ax };
  }
  return out;
}
// 等間隔・ペアの間隔で動かす。テキストボックス・矢印はまとめて書き、ふつうのボックスは 1 つずつ動かす。⌘Z 1 回で全部戻る
async function runDist(kind) {
  const st = alignState()[kind];
  if (!st?.ok) return;
  const ax = st.ax;
  const dir = ax === 'x' ? 'cols' : 'rows';
  let sel = [...S.sel];
  const todo = st.items.filter((x) => !x.none).map((x) => ({ path: x.b.path, d: x.d, free: !!x.b.free }));
  let first = true;
  const files = new Set();
  for (const t of todo.filter((x) => x.free)) {
    const b = findBox(t.path);
    if (!b) continue;
    const doc = S.files[b.src.file].doc;
    if (b.kind === 'arrow') setProp(doc, b.src.path, 'arrow', movedPts(b, ax === 'x' ? t.d : 0, ax === 'y' ? t.d : 0).flat().map(round2));
    else setProp(doc, b.src.path, ax, round2(b.rect[ax] + t.d));
    files.add(b.src.file);
  }
  for (const f of files) {
    if (!first) S.mergeHist = true;
    first = false;
    await fileChanged(f);
  }
  const lay = todo.filter((x) => !x.free).sort((a, b) => (pathKey(a.path) < pathKey(b.path) ? 1 : -1));
  for (const t of lay) {
    const b = findBox(t.path);
    if (!b) continue;
    const plan = movePlan(b, dir, t.d, { ...b.rect, [ax]: b.rect[ax] + t.d });
    if (!plan) {
      status('一部のボックスは動かせませんでした（動く先のすぐ隣に、十分な空きのボックスがありません）', true);
      break;
    }
    if (!first) S.mergeHist = true;
    first = false;
    let r = plan.run();
    if (r && r.then) r = await r;
    if (r && r.file) {
      if (r.shift) {
        const [pp, ins] = r.shift;
        sel = sel.map((x) => shiftPath(x, pp, ins));
        for (const q of lay) q.path = shiftPath(q.path, pp, ins);
      }
      setSel(sel);
      await fileChanged(r.file);
    }
  }
  S.mergeHist = false;
  setSel(sel.filter((x) => findBox(x)));
  applyView();
  renderProps();
}
// 揃える。1 つずつ（パスの後ろのものから）行い、⌘Z 1 回で全部戻るように 1 回として記録する
async function runAlign(kind) {
  if (isMixSel()) return runMixAlign(kind);
  if (DIST_KINDS.includes(kind)) return runDist(kind);
  if (kind === 'plotH') return runPlotAlign();
  if (kind === 'plotW') return runPlotWAlign();
  if (kind === 'pad') return runPadAlign();
  const bs = (S.sel || []).map(findBox).filter(Boolean);
  if (bs.length < 2) return;
  if (arrowAlignSel()) return runArrowAlign(kind);
  let aPath = bs[0].path;
  let rest = bs.slice(1).map((b) => b.path).sort((x, y) => (pathKey(x) < pathKey(y) ? 1 : -1));
  let sel = [...S.sel];
  let first = true;
  const ax = centerAxis(bs[0], bs.slice(1));
  for (let n = 0; n < rest.length; n++) {
    const a = findBox(aPath);
    const b = findBox(rest[n]);
    if (!a || !b) continue;
    const plan = dirAlignPlan(a, b, kind, ax);
    if (!plan || plan.none) continue;
    if (!first) S.mergeHist = true;
    first = false;
    let r = plan.run();
    if (r && r.then) r = await r;
    if (r && r.file) {
      // 分割の比を書いたもの：子を足していれば、選んでいるボックスのパスをずらしてから描き直す
      if (r.shift) {
        const [pp, ins] = r.shift;
        sel = sel.map((x) => shiftPath(x, pp, ins));
        aPath = shiftPath(aPath, pp, ins);
        rest = rest.map((x) => shiftPath(x, pp, ins));
      }
      setSel(sel);
      await fileChanged(r.file);
    }
  }
  S.mergeHist = false;
  setSel(sel.filter((x) => findBox(x)));
  applyView();
  renderProps();
}
// 揃える道具（十字と、高さ・幅）。複数選んだとき、選んだ範囲の近くに出す
export const ALIGN_ICONS = {
  top: '<path d="M5 4h14"/><path d="M12 20V8"/><path d="M8 12l4-4 4 4"/>',
  bottom: '<path d="M5 20h14"/><path d="M12 4v12"/><path d="M8 12l4 4 4-4"/>',
  left: '<path d="M4 5v14"/><path d="M20 12H8"/><path d="M12 8l-4 4 4 4"/>',
  right: '<path d="M20 5v14"/><path d="M4 12h12"/><path d="M12 8l4 4-4 4"/>',
  h: '<rect x="6" y="3" width="12" height="18" rx="1"/><path d="M12 7v10"/><path d="M9.5 9.5L12 7l2.5 2.5"/><path d="M9.5 14.5L12 17l2.5-2.5"/>',
  w: '<rect x="3" y="6" width="18" height="12" rx="1"/><path d="M7 12h10"/><path d="M9.5 9.5L7 12l2.5 2.5"/><path d="M14.5 9.5L17 12l-2.5 2.5"/>',
  center: '<path d="M12 3v6"/><path d="M12 15v6"/><path d="M3 12h6"/><path d="M15 12h6"/><circle cx="12" cy="12" r="2.5"/>',
  // プロットの高さ：L 字の軸と、縦の両矢印。プロットの幅：L 字の軸と、横の両矢印
  plotH: '<path d="M5 3v16h16"/><path d="M13 6v10"/><path d="M10.5 8.5L13 6l2.5 2.5"/><path d="M10.5 13.5L13 16l2.5-2.5"/>',
  plotW: '<path d="M5 3v16h16"/><path d="M8 11h10"/><path d="M10.5 8.5L8 11l2.5 2.5"/><path d="M15.5 8.5L18 11l-2.5 2.5"/>',
  // 余白を揃える：外枠と内側の余白枠
  pad: '<rect x="3" y="3" width="18" height="18" rx="1.5"/><rect x="7" y="7" width="10" height="10" rx="1" stroke-dasharray="2.5 2"/>',
  // 等間隔：等しい間隔の 3 つの点。ペア：同じ間隔の 2 つの点の組を 2 つ
  distH: '<circle cx="4" cy="12" r="2.2" fill="currentColor"/><circle cx="12" cy="12" r="2.2" fill="currentColor"/><circle cx="20" cy="12" r="2.2" fill="currentColor"/>',
  distV: '<circle cx="12" cy="4" r="2.2" fill="currentColor"/><circle cx="12" cy="12" r="2.2" fill="currentColor"/><circle cx="12" cy="20" r="2.2" fill="currentColor"/>',
  pairH: '<circle cx="2.5" cy="12" r="1.8" fill="currentColor"/><circle cx="8" cy="12" r="1.8" fill="currentColor"/><circle cx="16" cy="12" r="1.8" fill="currentColor"/><circle cx="21.5" cy="12" r="1.8" fill="currentColor"/>',
  pairV: '<circle cx="12" cy="2.5" r="1.8" fill="currentColor"/><circle cx="12" cy="8" r="1.8" fill="currentColor"/><circle cx="12" cy="16" r="1.8" fill="currentColor"/><circle cx="12" cy="21.5" r="1.8" fill="currentColor"/>',
};
const ALIGN_TITLES = {
  plotH: 'グラフの、有意差の記号などを含めたプロットの高さ（記号のいちばん上から横軸まで）を、最初に選んだグラフに揃える。縦軸の長さのみ増減し、軸ラベルや下の余白・ボックスの大きさは変えない（図として固定したグラフは、揃える先にはなれるが、揃えられる側にはなれない）',
  plotW: 'グラフのプロットの幅（横軸の長さ）を、最初に選んだグラフに揃える。横軸の長さのみ増減し、軸ラベルや左の余白・ボックスの大きさは変えない（図として固定したグラフは、揃える先にはなれるが、揃えられる側にはなれない）',
  pad: '文字の余白・画像の余白と、画像とボックスの枠線（太さ・色・点線）、文字の書式（大きさ・色・光彩・太字・斜体・フォント・下地・行間・段落の間隔）と揃え方（横・縦）を、最初に選んだボックスと同じにする（文字の余白・書式・揃え方は、選んだ中でいちばん先の、文字のあるボックスに合わせる。どれにも文字が無ければ、最初に選んだボックス）。一部の文字だけに付けた書式は残す',
  distH: '左右に等間隔に並べる（3 個以上。最初に選んだものは動かさず、いまの平均の間隔にそろえる）',
  distV: '上下に等間隔に並べる（3 個以上。最初に選んだものは動かさず、いまの平均の間隔にそろえる）',
  pairH: '左右の間隔をペアごとに合わせる（4 個以上の偶数個。選んだ順に 2 個ずつ組にし、最初の組の間隔に合わせる）',
  pairV: '上下の間隔をペアごとに合わせる（4 個以上の偶数個。選んだ順に 2 個ずつ組にし、最初の組の間隔に合わせる）',
};
function alignBar() {
  let el = $('#align-bar');
  if (el) return el;
  el = h('div', 'align-bar');
  el.id = 'align-bar';
  const mk = (kind) => {
    const b = h('button', `ab-btn ab-${kind}`);
    b.type = 'button';
    b.dataset.kind = kind;
    b.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ALIGN_ICONS[kind]}</svg>`;
    b.dataset.title = ALIGN_TITLES[kind] || '';
    if (ALIGN_TITLES[kind]) b.title = ALIGN_TITLES[kind];
    b.onmousedown = (e) => e.preventDefault();
    b.onmouseenter = () => (S.sbAlignMode ? showSbAlignPreview(kind) : showAlignPreview(kind));
    b.onmouseleave = () => (S.sbAlignMode ? showSbAlignPreview(null) : showAlignPreview(null));
    b.onclick = () => {
      if (b.disabled) return;
      if (S.sbAlignMode) {
        showSbAlignPreview(null);
        return runSbAlign(kind);
      }
      showAlignPreview(null);
      runAlign(kind);
    };
    return b;
  };
  const cross = h('div', 'ab-cross');
  // 真ん中：スケールバーを揃えるときはボタン（真ん中を合わせる）、ボックスのときは点
  const mid = h('span', 'ab-mid');
  mid.append(h('span', 'ab-dot'), mk('center'));
  cross.append(h('span'), mk('top'), h('span'), mk('left'), mid, mk('right'), h('span'), mk('bottom'), h('span'));
  const sizes = h('div', 'ab-sizes');
  sizes.append(mk('h'), mk('w'), mk('plotH'), mk('plotW'), mk('pad'));
  // 等間隔（横・縦）と、ペアの間隔（横・縦）
  const dist = h('div', 'ab-dist');
  dist.append(mk('distH'), mk('pairH'), mk('distV'), mk('pairV'));
  // 複数選択時の境界・外周ドラッグの動作切替（未選択時は外周＝スライド、内側＝隣で比率）
  const edgeWrap = h('div', 'ab-edge');
  const edgeTitle = h('div', 'ab-edge-title', '線ドラッグ');
  edgeTitle.title = '未選択時は、選んだ範囲の外周＝スライド／内側の線＝隣で比率。ボタンを押すと固定（もう一度押すと解除）';
  const edgeGrid = h('div', 'ab-edge-grid');
  const EDGE_MODES = [
    ['slide', 'スライド', '選んだ範囲の大きさを変えず、空きの方向へスライドさせる（外周の既定）'],
    ['scale', '拡大・縮小', '選んだ範囲全体を拡大・縮小する。写真を含むときは、縦横比を保って縦も横も変える（広げる分は余白から取る）'],
    ['ratio', '隣で比率', 'ドラッグした境界線のすぐ両隣だけで比率を変える（内側の既定）'],
    ['margin', '余白を作る', 'ドラッグした辺から内側へ新しい空きの行（列）を作り、選んだ範囲を縮める（写真を含むときは縦横比を保つ）'],
    ['trim', '余白を詰める', '内側へドラッグすると空きを作らず隣接するボックスを伸ばして詰め、外側へドラッグすると隣の余白だけを詰める（写真を含むときは縦横比を保つ）'],
  ];
  for (const [m, label, tip] of EDGE_MODES) {
    const b = h('button', 'ab-edge-btn', label);
    b.type = 'button';
    b.dataset.mode = m;
    b.title = tip;
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => {
      S.edgeMode = S.edgeMode === m ? null : m;
      syncAlignBar();
    };
    edgeGrid.append(b);
  }
  edgeWrap.append(edgeTitle, edgeGrid);
  // スケールバーを 2 つ以上選んでいるとき：設定をそろえるボタン
  const sbFmt = h('button', 'ab-btn ab-sbfmt');
  sbFmt.type = 'button';
  sbFmt.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13l4-10 4 10"/><path d="M9.5 9.5h5"/><path d="M3 19h18"/><path d="M3 16.5v5M21 16.5v5"/></svg>';
  sbFmt.onmousedown = (e) => e.preventDefault();
  sbFmt.onclick = () => runSbFormat();
  el.append(cross, sbFmt, sizes, dist, edgeWrap);
  // 修飾キーを押したまま押したときは、パネルのボタンではなく、下のボックスを押したことにする
  // （パネルの上でクリックが済んだときに、押す・離す・クリックをまとめて渡す。押した所で渡すと、選択が変わってパネルが動き、離したときのクリックが二重に届く）
  // 押せない状態のボタンにはマウスのイベントが届かないので、ポインターのイベントで受ける
  for (const t of ['mousedown', 'mouseup', 'click', 'pointerup']) {
    el.addEventListener(t, (e) => {
      if (!(e.metaKey || e.ctrlKey || e.shiftKey) || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      if (t !== 'pointerup') return;
      const frame = $('#frame');
      const fr = frame.getBoundingClientRect();
      const view = frame.contentWindow;
      const { metaKey, ctrlKey, shiftKey, altKey, detail, screenX, screenY } = e;
      const at = { bubbles: true, cancelable: true, view, clientX: e.clientX - fr.left, clientY: e.clientY - fr.top, screenX, screenY, metaKey, ctrlKey, shiftKey, altKey, detail };
      setTimeout(() => {
        for (const x of ['mousedown', 'mouseup', 'click']) {
          frame.contentDocument?.elementFromPoint(at.clientX, at.clientY)?.dispatchEvent(new view.MouseEvent(x, { ...at, buttons: x === 'mousedown' ? 1 : 0 }));
        }
      }, 0);
    }, true);
  }
  el.hidden = true;
  document.body.append(el);
  return el;
}
export function syncAlignBar() {
  const el = alignBar();
  // スケールバーを 2 つ以上選んでいるとき：上下左右と真ん中で揃える
  const sbn = S.layer === 'main' ? sbSelList().length : 0;
  const mix = isMixSel(); // テキストボックス・線もいっしょに選んでいる
  S.sbAlignMode = sbn >= 2 && !mix;
  const sbFmt = el.querySelector('.ab-sbfmt');
  sbFmt.hidden = !S.sbAlignMode;
  el.querySelector('.ab-sizes').hidden = S.sbAlignMode;
  el.querySelector('.ab-dist').hidden = S.sbAlignMode;
  el.querySelector('.ab-edge').hidden = S.sbAlignMode;
  el.querySelector('.ab-dot').hidden = S.sbAlignMode;
  el.querySelector('.ab-center').hidden = !S.sbAlignMode;
  if (S.sbAlignMode) {
    el.hidden = false;
    showAlignPreview(null);
    S.sbAlignState = sbAlignState();
    for (const b of el.querySelectorAll('.ab-btn[data-kind]')) b.disabled = !S.sbAlignState[b.dataset.kind]?.ok;
    const fs = sbFormatState();
    sbFmt.disabled = !fs.ok;
    sbFmt.title = `スケールバーの設定（長さ・色・光彩・文字の大きさ・太字・バーの太さ・数値とバーの間・テキストの表示）を、最初に選んだバーと同じにする${fs.ok ? '' : `\n${fs.why}`}`;
    return positionAlignBar();
  }
  showSbAlignPreview(null);
  const selBoxes = (S.sel || []).map(findBox).filter(Boolean);
  const n = selBoxes.length;
  const show = (n >= 2 || mix) && S.layer === 'main' && !S.dragSel;
  el.hidden = !show;
  if (!show) {
    S.edgeMode = null;
    showAlignPreview(null);
    return;
  }
  const arrowMode = mix || !!arrowAlignSel();
  const hasSplitSel = selBoxes.filter((b) => !b.free).length >= 2;
  el.querySelector('.ab-sizes').hidden = arrowMode;
  el.querySelector('.ab-edge').hidden = arrowMode || !hasSplitSel;
  for (const b of el.querySelectorAll('.ab-edge-btn')) b.classList.toggle('on', S.edgeMode === b.dataset.mode);
  el.querySelector('.ab-dot').hidden = true;
  el.querySelector('.ab-center').hidden = false;
  S.alignState = mix ? mixAlignState() : alignState();
  for (const b of el.querySelectorAll('.ab-btn[data-kind]')) {
    const st = S.alignState[b.dataset.kind];
    b.disabled = !st?.ok;
    // 押せない理由を、マウスを乗せたときの説明に出す
    let why = '';
    if (st && !st.ok && st.why) why = st.why;
    else if (st && !st.ok) {
      if (st.items?.some((x) => !x.plan)) why = '動かすと、ほかのボックスと重なります（分割の中では、動く先のすぐ隣に、空きのボックスか、文字の分より余ったテキストのボックスが十分にありません。最初に選んだものは動かしません）';
      else if (st.items?.length) why = 'もう揃っています（または、その向きに動かしても揃いません）';
    }
    b.title = [b.dataset.title, why].filter(Boolean).join('\n') || '';
  }
  positionAlignBar();
}
// ⌘・Ctrl・Shift を押しているあいだは、パネルを薄くして、下のボックスを押せるようにする（続けて選ぶボックスにパネルが重なっても選べるように）
export function passAlignBar(e) {
  if (e.buttons) return; // 押している途中では変えない（押した所と離した所が、パネルと下のボックスに分かれないように）
  $('#align-bar')?.classList.toggle('pass', !!(e.metaKey || e.ctrlKey || e.shiftKey));
}
for (const t of ['keydown', 'keyup', 'mousemove']) document.addEventListener(t, passAlignBar, true);
window.addEventListener('blur', () => document.hasFocus() || passAlignBar({}));
// 選んだ範囲の上（入らなければ下）に置く
export function positionAlignBar() {
  const el = $('#align-bar');
  if (!el || el.hidden) return;
  const frame = $('#frame');
  const win = frame.contentWindow;
  const r = S.sbAlignMode ? sbUnionRect() : isMixSel() ? unionRect([selectionViewRect(), sbUnionRect()].filter(Boolean)) : selectionViewRect();
  if (!r || !S.view || !win) return;
  const fr = frame.getBoundingClientRect();
  const { s, offX, offY } = S.view;
  const k = S.ppu * s;
  const bx = fr.left + offX + r.x * k - win.scrollX;
  const by = fr.top + offY + r.y * k - win.scrollY;
  const bh = r.h * k;
  const pw = el.offsetWidth;
  const ph = el.offsetHeight;
  let y = by - ph - 8;
  if (y < fr.top + 4) y = Math.min(by + bh + 8, fr.bottom - ph - 4);
  const x = Math.max(fr.left + 4, Math.min(bx, fr.right - pw - 4));
  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(Math.max(fr.top + 4, y))}px`;
}
// 中央揃え（横・縦）の画像で、画像の周りに生じた余り（画像の余白の内側で、画像が埋めていない所）を、薄い赤で示す。
// 中央に置いたことが見えないと、余白を 0 にしても隙間が残る理由が分からないため。編集画面だけ（書き出しには出ない）
export function markImageSlack(doc) {
  const sec = doc?.querySelector('section.slide');
  if (!sec) return;
  sec.querySelectorAll('.img-slack').forEach((x) => x.remove());
  const slide = curSlide();
  if (!slide || freeOnly()) return;
  const eps = 0.02;
  const put = (r) => {
    if (r.w < eps || r.h < eps) return;
    const el = doc.createElement('div');
    el.className = 'img-slack';
    Object.assign(el.style, { position: 'absolute', pointerEvents: 'none', zIndex: '5', background: 'rgba(239, 68, 68, .3)' });
    sec.append(el);
    placeIn(el, r);
  };
  for (const e of slide.elements || []) {
    if (e.type !== 'image' || e.fit !== 'contain' || !e.cell) continue;
    const b = findBox(e.path);
    if (!b || b.free) continue;
    const { rect: R, cell: C } = e;
    if (e.valign === 'middle' && C.h - R.h > eps) {
      put({ x: C.x, y: C.y, w: C.w, h: R.y - C.y });
      put({ x: C.x, y: R.y + R.h, w: C.w, h: C.y + C.h - (R.y + R.h) });
    }
    if (e.align === 'center' && C.w - R.w > eps) {
      put({ x: C.x, y: R.y, w: R.x - C.x, h: R.h });
      put({ x: R.x + R.w, y: R.y, w: C.x + C.w - (R.x + R.w), h: R.h });
    }
  }
}

// 揃えたあとの形を、プレビューの上に点線で見せる（kind が null なら消す）
function showAlignPreview(kind) {
  const sec = $('#frame').contentDocument?.querySelector('section.slide');
  if (!sec) return;
  sec.querySelectorAll('.align-prev').forEach((x) => x.remove());
  const st = kind && S.alignState?.[kind];
  if (!st) return;
  const s = S.view?.s || 1;
  for (const { b, plan } of st.items || []) {
    const el = sec.ownerDocument.createElement('div');
    el.className = 'align-prev';
    el.style.position = 'absolute';
    el.style.pointerEvents = 'none';
    el.style.zIndex = '30';
    sec.append(el);
    placeIn(el, plan ? plan.rect : b.rect, b.rotate || 0);
    el.style.outline = plan ? `${2 / s}px dashed #16a34a` : `${2 / s}px dashed #dc2626`;
    el.style.background = plan ? 'rgba(22, 163, 74, .10)' : 'rgba(220, 38, 38, .08)';
  }
}

