// テキスト・画像の余白自動調整・スペース計算
import { toUnit, defaultPadding, imagePadding, parseBox } from '../src/core/units.js';
import { isGraphSrc } from './graph.js';
import { setProp, replaceNode, getJS } from './edit.js';
import { curSlide, S, findBox, $, h, status, row } from './state.js';
import { setSel, applyView, isLeaf } from './preview.js';
import { isEmptySpace, isBlankLeaf, groupMates } from './canvas-ops.js';
import { plain, round2, round4, writeEntries, editMany, edit, FRAME_KEYS, frameOf, CONTENT_KEYS, fileChanged, within, editOne, removeFromParent } from './history-split.js';
import { renderProps, writtenNode, sizeCtrl, commonAncestor, resizeSelectionCross, resizeAlong, snapCoverHeights } from './props.js';

// 上下（左右）の分割の中の、並ぶ向きの長さが THIN_EMPTY に満たない空きのボックスを消す（いくつもの処理が、余りや縮めた残りとして作るため）。
// 消した長さは、同じ並びの中のほかの空きのボックスに足す（隣を先に）。空きでないボックスの大きさは変えない。
// 同じ並びにほかの空きが無ければ、消さずに残す。分割の中が 1 つになれば、分割をやめてその中身にする。
// きっかけになった変更と合わせて 1 回として記録する（⌘Z 1 回で戻る）。1 回に 1 つだけ消す（描き直して、また次を探す）
const THIN_EMPTY = '0.5cm';
export function pruneThinEmpty() {
  const slide = curSlide();
  if (!slide) return false;
  const u = S.layout.unit;
  const thin = toUnit(THIN_EMPTY, u);
  for (const p of slide.boxes) {
    if (p.kind !== 'split' || !p.src || p.src.mode !== 'direct') continue;
    const dir = p.node?.split;
    if (dir !== 'rows' && dir !== 'cols') continue;
    const kids = slide.boxes.filter((b) => b.parent === p.path);
    const n = kids.length;
    if (n < 2 || n !== (p.node.children || []).length) continue;
    const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
    const i = kids.findIndex((b) => isBlankLeaf(b) && b.src && S.inline?.path !== b.path && L(b) < thin - 1e-6);
    if (i < 0) continue;
    const doc = S.files[p.src.file].doc;
    const written = getJS(doc, [...p.src.path, 'children']);
    if (!Array.isArray(written) || written.length !== n) continue;
    const ratio = Array.isArray(p.node.ratio) && p.node.ratio.length === n ? plain(p.node.ratio) : Array(n).fill(1);
    let k = null;
    kids.forEach((b, j) => {
      if (k == null && typeof ratio[j] === 'number' && ratio[j] > 0) k = L(b) / ratio[j];
    });
    // 消した長さは、同じ並びの中の空きのボックスが受け取る（隣を先に。無ければいちばん後ろの空き、それも無ければいちばん前の空き）。
    // 空きでないボックスの大きさは変えない（間にあるボックスはずれるだけ）。並びにほかの空きが無ければ、消さずに残す
    const emp = kids.map((b, t) => (t !== i && isBlankLeaf(b) ? t : -1)).filter((t) => t >= 0);
    if (!emp.length) continue;
    const j = emp.includes(i - 1) ? i - 1 : emp.includes(i + 1) ? i + 1 : emp.filter((t) => t > i).pop() ?? emp[0];
    const add = L(kids[i]) + toUnit(p.node.gap ?? 0, u);
    const r2 = [...ratio];
    if (typeof r2[j] === 'string' || !k) r2[j] = `${round2(L(kids[j]) + add)}${u}`;
    else r2[j] = round4(r2[j] + add / k);
    const nodes = written.filter((_, t) => t !== i);
    let rs = r2.filter((_, t) => t !== i);
    // 比率の部分が無くなると、余った長さがどの部分にも割り当てられない帯になる。そのときは受け取った部分を残り全部（1）にする
    if (rs.every((x) => typeof x === 'string')) rs = rs.map((x, t) => (t === (j > i ? j - 1 : j) ? 1 : x));
    // 選んでいるボックスのパスを、消したあとの形に合わせる
    const pre = `${p.path}.`;
    const remap = (x) => {
      if (!x.startsWith(pre)) return x;
      const rest = x.slice(pre.length).split('.');
      const t = +rest[0];
      if (t === i) return null;
      rest[0] = String(t > i ? t - 1 : t);
      if (nodes.length === 1) return [p.path, ...rest.slice(1)].join('.');
      return pre + rest.join('.');
    };
    const sel = (S.sel || []).map(remap).filter(Boolean);
    S.mergeHist = !!(S.hist && S.hist.length > 1);
    const done = writeEntries(p, nodes.map((nd, t) => ({ node: nd, ratio: rs[t] })));
    Promise.resolve(done).then(() => {
      setSel(sel.filter((x) => findBox(x)));
      applyView();
      renderProps();
    });
    return true;
  }
  return false;
}

// テキストのボックスを文字の高さに合わせ、下に余った部分を別のボックス（空き）にする。
// すでにそうしてあれば（上下の分割で、このボックスの高さが長さで決まっていて、すぐ下が空きのボックス）、高さだけ合わせ直す
// dry：書き換えずに、合わせる必要があるかだけを調べる（要るなら { h：文字のボックスの新しい高さ }）。
// 書いている途中の文字（まだ書き込んでいない）で調べるので、空のボックスも対象にする
export function fitTextBelow(path, doc, dry = false) {
  const box = findBox(path);
  // 画像の余白を別のボックスにする（split_target: image）画像のボックス
  if (box && box.src && !box.free && box.kind === 'image' && box.node?.split_target === 'image') return dry ? undefined : fitImageSplit(box, doc);
  if (!box || !box.src || !(box.kind === 'text' || (dry && box.kind === 'empty'))) return;
  const node = box.node || {};
  // 自由な位置のテキストボックスは、幅と高さを文字に合わせ、4 辺の余白を設定の値にする（下に空きのボックスは作らない）
  if (box.free) {
    if (dry || node.image_box || node.fixed_size || !String(node.text ?? '').trim()) return; // 画像ボックスと、大きさを固定したボックスは、文字で大きさを変えない
    const f = freeFitSize(box, doc);
    if (!f) return;
    // きっかけになった変更（文字の大きさなど）と合わせて 1 回として記録する（⌘Z 1 回で両方戻る）
    S.mergeHist = true;
    editMany(box, freeFitPairs(box, f));
    return true;
  }
  if (node.split_below === false || (!dry && !String(node.text ?? '').trim())) return;
  // 上・右・左に生じた余白を別のボックスにする（split_side）。書いている途中の見せ方（dry）は下のときだけ
  const side = SPLIT_SIDES.includes(node.split_side) ? node.split_side : null;
  // 余白を削除して隣のボックスを詰める（既定。split_mode: box のときだけ別のボックスにする）
  if (node.split_mode !== 'box') {
    if (dry) return;
    const sd = side || 'bottom';
    if (sd === 'bottom' && (box.style?.valign || 'top') !== 'top') return;
    const need = sd === 'right' || sd === 'left' ? textNeedW(box, doc) : textNeed(box, doc);
    if (!need) return;
    // 文字が入りきらないときは、下を押し下げて伸ばす（下のときだけ）
    if (sd === 'bottom' && need > box.rect.h + 0.01) return growDown(box, need - box.rect.h) || undefined;
    return closeGap(box, sd, need);
  }
  if (side) return dry ? undefined : fitTextSide(box, side, doc);
  const v = box.style?.valign || 'top';
  if (v !== 'top') return; // 中央・下に揃えた文字は、下に余白を作らない
  const el = [...doc.querySelectorAll('.txt')].find((x) => x.dataset.path === path);
  if (!el || !el.firstElementChild) return;
  const u = S.layout.unit;
  const textH = el.firstElementChild.getBoundingClientRect().height / (S.ppu * S.view.s);
  const pad = parseBox(node.padding ?? defaultPadding('text'), u);
  const need = Math.ceil((textH + pad.t + pad.b) * 100) / 100;
  return fitBoxHeight(box, need, toUnit('0.5cm', u), dry);
}

// テキストの上・右・左に生じた余白を別のボックスにする。上は高さ、右・左は幅を文字に合わせ、余った側を空きのボックスにする。
// すでにそうしてあれば（分割の中で、このボックスの長さが長さで決まっていて、余白の側の隣が空きのボックス）、長さだけ合わせ直す
export const SPLIT_SIDES = ['top', 'right', 'left'];
// needIn：合わせる長さ（画像のときに渡す）。渡さなければ文字の高さ・幅を測る
function fitTextSide(box, side, doc, needIn = null, minRest = null) {
  const u = S.layout.unit;
  const rows = side === 'top';
  const dir = rows ? 'rows' : 'cols';
  const L = (b) => (rows ? b.rect.h : b.rect.w);
  const need = needIn ?? (rows ? textNeed(box, doc) : textNeedW(box, doc));
  if (!need) return;
  const path = box.path;
  const parent = box.parent ? findBox(box.parent) : null;
  const sibs = parent ? curSlide().boxes.filter((b) => b.parent === parent.path) : [];
  const i = sibs.findIndex((b) => b.path === path);
  const j = side === 'right' ? i + 1 : i - 1;
  const ratio0 = parent && Array.isArray(parent.node?.ratio) && parent.node.ratio.length === sibs.length ? parent.node.ratio : null;
  const ours = parent && parent.kind === 'split' && parent.node.split === dir && parent.src && ratio0
    && typeof ratio0[i] === 'string' && sibs[j] && isBlankLeaf(sibs[j]);
  if (ours) {
    // 隣の空きのボックスが無くならない範囲で、長さを合わせる
    const cap = Math.floor((L(box) + L(sibs[j])) * 0.95 * 100) / 100;
    const len = Math.min(need, cap);
    if (Math.abs(toUnit(ratio0[i], u) - len) < 0.01) return;
    const ratio = [...ratio0];
    ratio[i] = `${len}${u}`;
    S.mergeHist = true;
    return edit(parent, 'ratio', ratio);
  }
  // 余りが minRest（文字は 0.5 cm）に満たないときは分けない
  if (L(box) - need < (minRest ?? toUnit('0.5cm', u))) return;
  S.mergeHist = true;
  const { file, path: ypath, mode } = box.src;
  const ydoc = S.files[file].doc;
  let pn = writtenNode(box);
  if (typeof pn === 'string') pn = { text: pn };
  const content = Object.fromEntries(Object.entries(pn).filter(([k]) => !FRAME_KEYS.includes(k)));
  const len = `${need}${u}`;
  const children = side === 'right' ? [content, {}] : [{}, content];
  const ratio = side === 'right' ? [len, 1] : [1, len];
  if (mode === 'direct') {
    const keep = frameOf(pn);
    replaceNode(ydoc, ypath, { ...keep, split: dir, ratio, children });
  } else {
    for (const k of CONTENT_KEYS) setProp(ydoc, ypath, k, null);
    for (const k of Object.keys(content)) if (!CONTENT_KEYS.includes(k)) setProp(ydoc, ypath, k, null);
    setProp(ydoc, ypath, 'split', dir);
    setProp(ydoc, ypath, 'ratio', ratio);
    setProp(ydoc, ypath, 'children', children);
  }
  // 選択と書く欄は、文字の入ったボックスに移す
  const np = `${path}.${side === 'right' ? 0 : 1}`;
  if (S.inline?.path === path) S.inline.path = np;
  setSel((S.sel || []).map((x) => (x === path ? np : x)));
  return fileChanged(file);
}
// 画像の下・上・右・左に生じた余白を別のボックスにする（split_target: image）。ボックスの高さ・幅を画像（と画像の余白）に合わせ、余った側を空きのボックスにする
function fitImageSplit(box, doc) {
  const node = box.node || {};
  if (node.split_below === false) return;
  const side = SPLIT_SIDES.includes(node.split_side) ? node.split_side : 'bottom';
  const need = side === 'bottom' || side === 'top' ? imageNeed(box) : imageNeedW(box);
  if (!need) return;
  if (node.split_mode === 'close') return closeGap(box, side, need);
  // 画像も、余りが細い空きのボックスの大きさ（0.5 cm）以上のときだけ分ける（細い空きは作らない。作っても片付けるので、行ったり来たりする）
  const minRest = toUnit(THIN_EMPTY, S.layout.unit);
  if (side === 'bottom') return fitBoxHeight(box, need, minRest);
  return fitTextSide(box, side, doc, need, minRest);
}
// 余白を削除して隣接するボックスを詰める：ボックスの高さ（上・下）・幅（右・左）を need に縮め、
// その側で隣り合うボックス（同じ分割の中）を、空いた分だけ伸ばして隙間を埋める。
// 下に隣のボックスが無いとき（列のいちばん下など）は、段ごと縮めて下の段を上に詰める。詰められなければ何もしない
function closeGap(box, side, need) {
  const rows = side === 'top' || side === 'bottom';
  const dir = rows ? 'rows' : 'cols';
  const L = (b) => (rows ? b.rect.h : b.rect.w);
  let d = L(box) - need;
  if (d < 0.01) return;
  // 下で、列のいちばん下など：段ごと縮めて下の段を上に詰める（段の中のほかのボックスを切らない範囲で）。
  // 同じ段のほかの列に余りが無くて段ごと縮められないときは、画像と同じく、この列だけを縮めて下の段を上に詰める
  if (side === 'bottom') {
    const c = sizeCtrl(box, 'rows');
    const par = box.parent ? findBox(box.parent) : null;
    const direct = par && par.kind === 'split' && par.node?.split === 'rows' && c && c.child.path === box.path && c.i + 1 < c.kids.length;
    if (c && !direct) {
      S.mergeHist = true;
      const fr0 = fitRowBelow(box, c, need);
      const atEnd = c.child.path === box.path && c.i === c.kids.length - 1;
      const r = fr0 === null ? fitColumnBelow(box, need) : fr0 === undefined && atEnd ? fitColumnBelow(box, need) : fr0;
      if (r) return r;
      S.mergeHist = false;
    }
  }
  // 外側へたどり、その側に隣のボックスがある分割を探す。見つけたら、たどってきたボックスを d だけ縮め、隣を d だけ伸ばす
  for (let b = box; b && b.parent; ) {
    const parent = findBox(b.parent);
    if (!parent || parent.kind !== 'split' || !parent.src) break;
    if (parent.node?.split === dir) {
      const kids = curSlide().boxes.filter((x) => x.parent === parent.path);
      if (kids.length !== (parent.node.children || []).length) break;
      const i = kids.findIndex((x) => x.path === b.path);
      const step = side === 'bottom' || side === 'right' ? 1 : -1;
      let j = i + step;
      // 隣が中身のあるボックス（画像など）なら、伸ばさずにそのまま寄せる：その先でいちばん近い空きのボックスが、空いた分を受け取る
      // （画像のボックスを伸ばすと、画像は真ん中に置き直されて、ほとんど動かない）。空きが無ければ、隣を伸ばす
      if (i >= 0 && kids[j] && !isEmptySpace(kids[j])) {
        for (let t = j + step; t >= 0 && t < kids.length; t += step) if (isEmptySpace(kids[t])) { j = t; break; }
      }
      if (i >= 0 && kids[j]) {
        // 外側のボックスを縮めるときは、その中のほかのボックスを切らない分だけにする（同じ段に並ぶほかの列など）。
        // 上と左右は、外側のボックスを縮めない（中のボックスを切らずに縮められるかを確かめられないため）
        const extra = [];
        if (b !== box) {
          if (side !== 'bottom') return;
          const room = Math.floor(roomBelow(b, extra) * 100) / 100;
          if (room < 0.01) return;
          d = Math.min(d, room);
        }
        const u = S.layout.unit;
        const ratio = Array.isArray(parent.node.ratio) && parent.node.ratio.length === kids.length ? plain(parent.node.ratio) : Array(kids.length).fill(1);
        let k = null;
        kids.forEach((x, n) => {
          if (k == null && typeof ratio[n] === 'number' && ratio[n] > 0) k = L(x) / ratio[n];
        });
        const change = (n, dd) => {
          if (typeof ratio[n] === 'string' || !k) ratio[n] = round2(L(kids[n]) + dd) + u;
          else ratio[n] = round4(ratio[n] + dd / k);
        };
        change(i, -d);
        change(j, d);
        S.mergeHist = true;
        for (const [sp, rt] of extra) setProp(S.files[sp.src.file].doc, sp.src.path, 'ratio', rt);
        return edit(parent, 'ratio', ratio);
      }
    }
    b = parent;
  }
}

// 画像のボックスに要る幅（画像と画像の余白）。画像が無ければ null
function imageNeedW(b) {
  const el = curSlide().elements.find((e) => e.path === b.path && e.type === 'image');
  if (!el) return null;
  const pad = parseBox(imagePadding(b.node), S.layout.unit);
  return Math.ceil((el.rect.w + pad.l + pad.r) * 100) / 100;
}

// テキストのボックスに要る幅（文字を折り返さずに並べた幅と、左右の余白）。ボックスの幅を超えるときはボックスの幅
export function textNeedW(box, doc = $('#frame').contentDocument) {
  if (!box || box.kind !== 'text' || !doc || !S.view || !S.ppu) return null;
  const el = [...doc.querySelectorAll('.txt')].find((x) => x.dataset.path === box.path);
  const src = el?.firstElementChild;
  if (!src) return null;
  const px = S.ppu * S.view.s;
  const pad = parseBox((box.node || {}).padding ?? defaultPadding('text'), S.layout.unit);
  const m = src.cloneNode(true);
  m.removeAttribute('contenteditable');
  Object.assign(m.style, { position: 'absolute', left: '0', top: '0', visibility: 'hidden', pointerEvents: 'none', maxWidth: 'none', minHeight: '0', height: 'auto', width: 'max-content' });
  el.append(m);
  const w = m.getBoundingClientRect().width / px + 1 / px;
  m.remove();
  return Math.min(box.rect.w, Math.ceil((w + pad.l + pad.r) * 100) / 100);
}

// 自由な位置のテキストボックスを文字に合わせた大きさ { w, h }（余白を含む）。いまの大きさと同じなら null。
// 幅は、文字を折り返さずに並べた幅（改行したところでは折り返す）。スライドの右端を越えるときは右端までにして、そこで折り返す。
// grow が false なら、いまの幅より広げない（いまの幅で折り返している文字は、そのまま折り返す）
export function freeFitSize(box, doc, grow = true) {
  const el = [...doc.querySelectorAll('.txt')].find((x) => x.dataset.path === box.path);
  const src = el?.firstElementChild;
  if (!src || !S.view || !S.ppu) return null;
  const u = S.layout.unit;
  const px = S.ppu * S.view.s; // 画面に見えている、単位あたりの px（getBoundingClientRect は表示の拡大率を含む）
  const pad = parseBox((box.node || {}).padding ?? defaultPadding('text'), u);
  // 書いている欄を写した見えない要素で測る（書いている欄そのものは動かさない）
  const m = src.cloneNode(true);
  m.removeAttribute('contenteditable');
  Object.assign(m.style, { position: 'absolute', left: '0', top: '0', visibility: 'hidden', pointerEvents: 'none', maxWidth: 'none', minWidth: '0', minHeight: '0', height: 'auto', width: 'max-content' });
  el.append(m);
  // 回したテキストボックスは、回す前の幅で測る（getBoundingClientRect は回転を含むので、測るあいだだけ回転を外す）
  const tf0 = el.style.transform;
  el.style.transform = 'none';
  let maxInner = Math.max(0.01, S.layout.width - box.rect.x - pad.l - pad.r);
  if (!grow) maxInner = Math.min(maxInner, Math.max(0.01, box.rect.w - pad.l - pad.r));
  const innerW = Math.min(m.getBoundingClientRect().width / px + 1 / px, maxInner); // 1 px の余裕（丸めで折り返さないように）
  // CSS の幅は、表示の拡大率をかける前の px で書く（S.ppu は拡大率 1 のときの単位あたりの px）
  m.style.width = `${innerW * S.ppu}px`;
  const innerH = m.getBoundingClientRect().height / px;
  m.remove();
  el.style.transform = tf0;
  const w = Math.ceil((innerW + pad.l + pad.r) * 100) / 100;
  const h = Math.ceil((innerH + pad.t + pad.b) * 100) / 100;
  if (Math.abs(w - box.rect.w) < 0.01 && Math.abs(h - box.rect.h) < 0.01) return null;
  return { w, h };
}

// その大きさにするために書く [[項目, 値], …]。ふつうは左上を動かさない。
// 同じグループのボックスの左（上）にぴったり付いているときは、付いている辺を動かさず、左（上）へ伸ばす・縮める（重なったり離れたりしないように）
export function freeFitPairs(box, f) {
  const pairs = [['w', f.w], ['h', f.h]];
  if (box.rotate) return pairs;
  const r = box.rect;
  const near = (a, b) => Math.abs(a - b) < 0.03;
  const over = (a, al, b, bl) => a < b + bl - 0.03 && b < a + al - 0.03;
  const mates = groupMates(box).filter((m) => !m.rotate).map((m) => m.rect);
  const right = mates.find((m) => near(r.x + r.w, m.x) && over(r.y, r.h, m.y, m.h));
  const below = mates.find((m) => near(r.y + r.h, m.y) && over(r.x, r.w, m.x, m.w));
  if (right) pairs.push(['x', round2(Math.max(0, right.x - f.w))]);
  if (below) pairs.push(['y', round2(Math.max(0, below.y - f.h))]);
  return pairs;
}

// 画像のボックスの高さを、表示している画像の高さ（余白を含む）まで縮め、下に余った部分を別のボックス（空き）にする
// 画像の上下に隙間があるか（ボックスの余白の分は除く）
export function imageHasGap(box) {
  const el = curSlide().elements.find((e) => e.path === box.path && e.type === 'image');
  if (!el) return false;
  const pad = parseBox(imagePadding(box.node), S.layout.unit);
  return box.rect.h - pad.t - pad.b - el.rect.h > 0.01;
}

const L_rows = (b) => b.rect.h;

// ボックスの組み替えでパスが変わったとき、元のパスを新しいパスに直す関数を last に入れる（大きさを続けて変える処理が、同じボックスを追うため）
export const pathMoves = { last: null };

// 複数の画像のボックスを詰める。左右に並ぶ段の画像なら、段全体を、いちばん高い画像に合わせて縮める。
// それ以外は 1 つずつ詰める（詰めるたびに描き直されるので、順に待つ）
export async function fitImagesBelow(paths, quiet = false) {
  // quiet：詰められないときの注意を出さない（トリミングのあとに自動で詰めるとき）
  const say = (msg, err) => (quiet && (err || /余白はありません/.test(msg)) ? undefined : status(msg, err));
  const boxes = paths.map(findBox).filter(Boolean);
  const lca = boxes.length > 1 ? commonAncestor(boxes) : null;
  if (lca && lca.kind === 'split' && lca.node.split === 'cols') {
    const needOf = (b) => {
      const el = curSlide().elements.find((e) => e.path === b.path && e.type === 'image');
      const pad = parseBox(imagePadding(b.node), S.layout.unit);
      return el ? el.rect.h + pad.t + pad.b : b.rect.h;
    };
    const need = Math.ceil(Math.max(...boxes.map(needOf)) * 100) / 100;
    const cur = Math.max(...boxes.map((b) => b.rect.h));
    if (cur - need < 0.01) return say('画像の上下に余白はありません。');
    let r = resizeSelectionCross(lca, 'rows', need - cur);
    if (r && r.then) r = await r;
    if (!r) return say('この段の高さは変えられないため、画像の上下の余白を詰められません。', true);
    return say('画像の上下の余白を詰めました');
  }
  // 縮められたものだけを数える（行×列のマス目の中の画像などは、ボックスの高さを変えられない）
  let done = 0;
  let tried = 0;
  for (const p of paths) {
    const b = findBox(p);
    if (!b || b.kind !== 'image' || !imageHasGap(b)) continue;
    tried++;
    let r = fitImageBelow(b, true);
    if (r && r.then) r = await r;
    if (r) done++;
  }
  if (!tried) return say('画像の上下に余白はありません。');
  if (!done) return say('このボックスの高さは変えられないため、画像の上下の余白を詰められません（行×列のマス目の中など）。', true);
  say(done < tried ? `画像の上下の余白を詰めました（${tried} 個のうち ${tried - done} 個は、高さを変えられないため詰めていません）` : '画像の上下の余白を詰めました');
}

// 縮めたら真（か、真になる Promise）、縮められなければ null。quiet なら、縮められないときの表示を出さない
// needTo：合わせる高さ（渡さなければ、表示している画像の高さと余白）。needs：画像のボックスごとの要る長さ（パス → 長さ。roomAlong に渡す）
export function fitImageBelow(box, quiet = false, needTo = null, needs = null) {
  const el = curSlide().elements.find((e) => e.path === box.path && e.type === 'image');
  if (!el) return null;
  const u = S.layout.unit;
  const pad = parseBox(imagePadding(box.node), u);
  const need = needTo ?? Math.ceil((el.rect.h + pad.t + pad.b) * 100) / 100;
  if (box.rect.h - need < 0.01) return quiet ? null : (status('画像の上下に余白はありません。'), null);
  // 空きのボックスは作らない。ボックスを縮め、空いた分はすぐ下のボックスが受け取る（下のボックスが上に伸びる）
  const c = sizeCtrl(box, 'rows');
  // 行×列のマス目の中の画像は詰めない（外側の段を縮めると、マス目全体が 1 枚の画像の分だけ縮んでしまう）
  let inGrid = false;
  for (let b = box; c && b && b.path !== c.child.path; b = b.parent ? findBox(b.parent) : null) if (b !== box && b.kind === 'grid') inGrid = true;
  const fr0 = c && !inGrid ? fitRowBelow(box, c, need, needs) : undefined;
  // 段ごと縮められない（同じ段のほかのボックスに余りが無い）ときは、この画像の列だけを縮め、すぐ下が上に伸びて埋める
  // 画像が組のいちばん下にあり、組の中に縮めた分を受け取るボックスが無いとき（見出しと画像の組の画像など）：
  // 外の列までさかのぼって詰める（その下のボックスが上に動く）
  const atEnd = c && c.child.path === box.path && c.i === c.kids.length - 1;
  const fr = fr0 === null ? fitColumnBelow(box, need) : fr0 === undefined && atEnd && !inGrid ? fitColumnBelow(box, need) ?? undefined : fr0;
  const r = c && !inGrid && (fr !== undefined ? fr : resizeAlong(c, 'rows', c.child.path === box.path ? need : L_rows(c.child) - (box.rect.h - need)));
  if (!r) {
    if (!quiet) {
      // 左右に並ぶ段の中で、段ごと縮めると、ほかのボックス（余りの無い画像・文字など）が切れる・小さくなるとき
      if (fr === null) status('この画像は、左右に並ぶ段の中にあります。段の高さは並ぶボックスで共通なので、この画像だけは縮められません。段ごと縮めると、同じ段のほかのボックス（上下に余りの無い画像や文字）が小さくなるか切れるため、詰めていません。', true);
      else status(inGrid ? 'この画像は行×列のマス目の中にあるため、ボックスの高さを変えられず、画像の上下の余白を詰められません。' : 'このボックスの高さは変えられないため、画像の上下の余白を詰められません。', true);
    }
    return null;
  }
  if (!quiet) Promise.resolve(r).then(() => status('画像の上下の余白を詰めました'));
  return r;
}

// 左右に並ぶ段の中の画像のボックスを、ほかの列はそのままに、この列だけ need まで縮め、その下を上に詰める。
// 段（左右の分割 R）とその下に続く段（左右の分割で、列の分かれ目が R とそろっているもの、または空きのボックス）を、
// 列ごとの上下の組に組み替える。この列だけ、R の部分を縮めた分、下の段の中身が上に動き、列のいちばん下が受け取る。
// ほかの列の見た目・大きさは変わらない。画像は R の列のいちばん下にあること（列の中の上下の分割の、いちばん下で比で書いたものでもよい）。
// できなければ null
export function fitColumnBelow(box, need) {
  const slide = curSlide();
  const kidsOf = (x) => slide.boxes.filter((k) => k.parent === x.path);
  // R（左右の分割）と、その中で画像を含む列の部分 colItem を探す
  let x = box;
  let R = null;
  for (;;) {
    const par = x.parent ? findBox(x.parent) : null;
    if (!par || par.kind !== 'split') return null;
    if (par.node?.split === 'cols') {
      R = par;
      break;
    }
    const ks = kidsOf(par);
    // 上下の分割の、いちばん下でない部分：この分割の中で x を縮め、下の部分を上に動かす（いちばん下の部分が伸びて受け取る）
    if (ks[ks.length - 1]?.path !== x.path) return shrinkInRows(par, ks, x, box.rect.h - need, box);
    // 上下の分割の、いちばん下で比（数）で書いた部分なら、その分割ごと縮められる
    const rr = Array.isArray(par.node.ratio) && par.node.ratio.length === ks.length ? par.node.ratio : null;
    if (ks[ks.length - 1]?.path !== x.path || (rr && typeof rr[rr.length - 1] !== 'number')) return null;
    if (rr && rr.filter((v) => typeof v === 'number').length !== 1) return null;
    x = par;
  }
  const colItem = x;
  if (!R.src || R.src.mode !== 'direct') return null;
  let P = R.parent ? findBox(R.parent) : null;
  if (!P || P.kind !== 'split' || P.node?.split !== 'rows' || !P.src || P.src.mode !== 'direct') return null;
  const u = S.layout.unit;
  const plainRowsKey = ['split', 'ratio', 'children', 'gap', 'split_below'];
  const isPlainRows = (bx, nd, gap0) => bx && bx.kind === 'split' && bx.src?.mode === 'direct'
    && nd && typeof nd === 'object' && nd.split === 'rows' && Array.isArray(nd.children)
    && !Object.entries(nd).some(([k, v]) => v != null && !plainRowsKey.includes(k))
    && Math.abs(toUnit(nd.gap ?? 0, u) - gap0) <= 1e-6;
  // 同じ向きの入れ子になった上下の分割（画面からは見えないグループ化）があれば、外側の分割までさかのぼって 1 段の並びとして扱う
  for (;;) {
    const gp = P.parent ? findBox(P.parent) : null;
    if (!gp || gp.kind !== 'split' || gp.node?.split !== 'rows' || !gp.src || gp.src.mode !== 'direct') break;
    const gGap = toUnit(gp.node.gap ?? 0, u);
    const pNode = getJS(S.files[P.src.file].doc, P.src.path);
    if (!isPlainRows(P, pNode, gGap)) break;
    P = gp;
  }
  const doc = S.files[P.src.file].doc;
  const gapP = toUnit(P.node.gap ?? 0, u);
  const topKids = kidsOf(P);
  const topNodes = getJS(doc, [...P.src.path, 'children']);
  if (!Array.isArray(topNodes) || topNodes.length !== topKids.length) return null;
  const topRatio = Array.isArray(P.node.ratio) && P.node.ratio.length === topKids.length ? plain(P.node.ratio) : Array(topKids.length).fill(1);
  let kUnit = null;
  topKids.forEach((b, idx) => {
    if (kUnit == null && typeof topRatio[idx] === 'number' && topRatio[idx] > 0) kUnit = b.rect.h / topRatio[idx];
  });
  const flat = [];
  const expandRows = (ks, nds, rts) => {
    for (let idx = 0; idx < ks.length; idx++) {
      const kb = ks[idx];
      const nd = nds[idx];
      const sk = kidsOf(kb);
      if (isPlainRows(kb, nd, gapP) && nd.children.length === sk.length) {
        const sr = Array.isArray(nd.ratio) && nd.ratio.length === sk.length ? plain(nd.ratio) : Array(sk.length).fill(1);
        const conv = sr.map((rv, q) => (typeof rv === 'string' ? rv : kUnit ? round4(sk[q].rect.h / kUnit) : `${round2(sk[q].rect.h)}${u}`));
        expandRows(sk, nd.children, conv);
      } else {
        flat.push({ box: kb, node: nd, ratio: rts[idx] });
      }
    }
  };
  expandRows(topKids, topNodes, topRatio);
  const i = flat.findIndex((f) => f.box.path === R.path);
  if (i < 0 || i === flat.length - 1) return null;
  const cols = kidsOf(R);
  const j = cols.findIndex((k) => k.path === colItem.path);
  if (j < 0 || isBlankLeaf(cols[j])) return null;
  const d = box.rect.h - need;
  if (d < 0.01) return null;
  // R から下の段：列の分かれ目が R とそろっている左右の分割か、空きのボックス
  const bands = [];
  for (let t = i; t < flat.length; t++) {
    const bk = flat[t].box;
    const bNode = flat[t].node;
    if (isBlankLeaf(bk)) {
      bands.push({ box: bk, node: bNode, empty: true });
      continue;
    }
    if (bk.kind !== 'split' || bk.node?.split !== 'cols' || !Array.isArray(bNode?.children)) break;
    const bc = kidsOf(bk);
    if (bc.length !== cols.length || bNode.children.length !== bc.length) break;
    if (bc.some((c, q) => Math.abs(c.rect.x - cols[q].rect.x) > 0.02 || Math.abs(c.rect.w - cols[q].rect.w) > 0.02)) break;
    bands.push({ box: bk, node: bNode, kids: bc });
  }
  if (bands.length < 2) return null;
  const n = bands.length;
  const H = bands.map((bd) => bd.box.rect.h);
  // 列ごとの上下の組。いちばん下の段は残り（比 1）、ほかは長さで書く。対象の列だけ、R の部分を d だけ短くする
  const children = cols.map((c, q) => {
    const parts = bands.map((bd) => (bd.empty ? {} : bd.node.children[q]));
    const ratio = H.map((h, t) => (t === n - 1 ? 1 : `${round2(q === j && t === 0 ? h - d : h)}${u}`));
    // どの部分も空きなら、空きのまま
    if (parts.every((pt) => pt && typeof pt === 'object' && !Object.keys(pt).length)) return {};
    return { split: 'rows', ratio, children: parts };
  });
  const rowNode = flat[i].node;
  const merged = { split: 'cols', ...(rowNode.ratio ? { ratio: rowNode.ratio } : {}), ...(rowNode.gap != null ? { gap: rowNode.gap } : {}), children };
  const flatNodes = flat.map((f) => f.node);
  const ratio = flat.map((f) => f.ratio);
  const len = H.reduce((a2, b2) => a2 + b2, 0);
  // まとめた部分の長さ：まとめた中に比（数）の部分があれば、その比 1 あたりの長さで直す
  let mr = `${round2(len)}${u}`;
  for (let t = 0; t < n; t++) {
    const rv = ratio[i + t];
    if (typeof rv === 'number' && rv > 0) {
      mr = round4(len / (H[t] / rv));
      break;
    }
  }
  const nn = [...flatNodes.slice(0, i), merged, ...flatNodes.slice(i + n)];
  let nr = [...ratio.slice(0, i), mr, ...ratio.slice(i + n)];
  if (nr.every((x) => typeof x === 'string')) nr[nr.length - 1] = 1;
  setProp(doc, P.src.path, 'children', nn);
  setProp(doc, P.src.path, 'ratio', nr);
  // 選んでいるボックスのパス：R の j 番目の列の中身は、新しい組の j 番目の列の 1 つ目になる
  const preOld = `${R.path}.${j}`;
  const preNew = `${P.path}.${i}.${j}.0`;
  const remap = (pp) => (pp === preOld || pp.startsWith(`${preOld}.`) ? `${preNew}${pp.slice(preOld.length)}` : pp);
  pathMoves.last = remap;
  if (S.inline?.path) S.inline.path = remap(S.inline.path);
  setSel((S.sel || []).map(remap));
  return fileChanged(P.src.file);
}

// 上下の分割 par の中の部分 x を d だけ縮め、その下の部分を上に動かす。いちばん下の部分が d だけ伸びて受け取る。
// いちばん下の部分は、空きのボックスか、いちばん下が比で書いた空きの上下の分割（[画像, 空き] など。中身は動くだけで大きさは変わらない）であること。
// 比は、いちばん下を残り（1）、ほかを長さで書く。できなければ null
function shrinkInRows(par, ks, x, d, box) {
  if (!par.src || par.src.mode !== 'direct' || d < 0.01) return null;
  const grows = (b) => {
    if (isBlankLeaf(b)) return true;
    if (b.kind !== 'split' || b.node?.split !== 'rows') return false;
    const sk = curSlide().boxes.filter((k) => k.parent === b.path);
    const rr = Array.isArray(b.node.ratio) && b.node.ratio.length === sk.length ? b.node.ratio : null;
    if (!sk.length || (rr && (typeof rr[rr.length - 1] !== 'number' || rr.filter((v) => typeof v === 'number').length !== 1))) return false;
    if (!rr && sk.length > 1) return false;
    return grows(sk[sk.length - 1]);
  };
  const last = ks[ks.length - 1];
  if (!grows(last)) return null;
  const i = ks.findIndex((k) => k.path === x.path);
  if (i < 0 || ks[i].rect.h - d < 0.01) return null;
  const u = S.layout.unit;
  const ratio = ks.map((k, t) => (t === ks.length - 1 ? 1 : `${round2(t === i ? k.rect.h - d : k.rect.h)}${u}`));
  const doc = S.files[par.src.file].doc;
  setProp(doc, par.src.path, 'ratio', ratio);
  return fileChanged(par.src.file);
}

// 画像のボックスの高さを、画像が幅いっぱいに入る高さ（画像の高さと上下の余白）に合わせ直す（伸ばす・縮める）。
// 余白を変えたあとに使う。ボックスの幅は変えない。「切らずに全体を収める」の画像だけ。⌘Z 1 回で、余白の変更と合わせて戻る
export async function refitImageHeights(paths, snapAny = false) {
  for (const p of paths) {
    const b = findBox(p);
    const el = b && curSlide().elements.find((e) => e.path === p && e.type === 'image');
    // グラフ（yaml）は、ボックスの形に合わせて描き直され、縦横比がボックスに従う。高さを合わせ直すと、描き直したグラフに合わせてまた縮み、消えるまで続くので、対象にしない
    if (!b || !el || !b.src || isGraphSrc(String(b.node?.image ?? '')) || (el.fit && el.fit !== 'contain') || !el.natural) continue;
    const [c0, c1, c2, c3] = el.crop || [0, 0, 1, 1];
    const aspect = ((c2 - c0) * el.natural.w) / ((c3 - c1) * el.natural.h);
    const pad = parseBox(imagePadding(b.node), S.layout.unit);
    const innerW = b.rect.w - pad.l - pad.r;
    if (!(aspect > 0) || !(innerW > 0)) continue;
    const need = Math.ceil((innerW / aspect + pad.t + pad.b) * 100) / 100;
    const d = need - b.rect.h;
    if (Math.abs(d) < 0.01) continue;
    S.mergeHist = true;
    try {
      let r = d > 0 ? growDown(b, d) : fitImageBelow(b, true);
      if (r && r.then) r = await r;
    } finally {
      S.mergeHist = false;
    }
  }
  // 並ぶ「ボックスいっぱいに広げる」の画像の高さも、隣の画像に合わせる
  await snapCoverHeights(paths, snapAny ? Infinity : 0.02);
}

// 画像のボックスに要る高さ（画像と余白）。画像が無ければ null
function imageNeed(b) {
  const el = curSlide().elements.find((e) => e.path === b.path && e.type === 'image');
  if (!el) return null;
  const pad = parseBox(imagePadding(b.node), S.layout.unit);
  return Math.ceil((el.rect.h + pad.t + pad.b) * 100) / 100;
}
// 画像のボックスが段（左右の並び）のいちばん下にあるとき、段ごと縮めて下の段を上に詰める。
// 段の中のどのボックスも切らずに縮められる分だけ縮める（画像は画像の高さまで、列のいちばん下の空きは 0.05cm まで）。
// 当てはまらない形なら undefined、当てはまるが縮められなければ null
function fitRowBelow(box, c, need, needs = null) {
  let row = null;
  const par = box.parent ? findBox(box.parent) : null;
  if (par && par.kind === 'split' && par.node?.split === 'cols') row = par; // 段の中に、画像のボックスが直接並ぶ
  else if (c.child.path === box.path && c.i === c.kids.length - 1) {
    const r = c.p.parent ? findBox(c.p.parent) : null; // 段の中の列（上下の分割）の、いちばん下
    if (r && r.kind === 'split' && r.node?.split === 'cols') row = r;
  }
  if (!row || !row.src) return undefined;
  const cr = sizeCtrl(row, 'rows');
  if (!cr) return undefined;
  // 高さが変わるのは cr.child（段そのもの、または段を含む外側のボックス）。その中のどのボックスも切らない分だけ縮める
  const extra = [];
  let d = Math.min(box.rect.h - need, roomBelow(cr.child, extra, needs));
  d = Math.floor(d * 100) / 100;
  if (d < 0.01) return null;
  return resizeAlong(cr, 'rows', cr.child.rect.h - d, extra);
}

// ボックス b の高さを下から縮めるとき、中のどのボックスも切らずに縮められる量。
// 空きは 0.05 cm まで、画像は画像（と余白）の高さまで縮められる。上下の分割は、いちばん下の部分が縮む
// （その分割の比を、上の部分は長さ・いちばん下は残り、に書き直すものを extra に足す）。左右の分割は、並ぶどれもが縮められる量。
// 文字・格子などは縮められない（0）
function roomBelow(b, extra, needs = null) {
  return roomAlong(b, 'rows', extra, needs);
}
// 縦（rows）か横（cols）に縮めるときの、中のどのボックスも切らずに縮められる量。同じ向きの分割は、いちばん下（右）の部分が縮む
// needs（パス → 長さ）に入っている画像のボックスは、表示している画像の大きさの代わりに、その長さまで縮められる
export function roomAlong(b, dir, extra, needs = null) {
  const u = S.layout.unit;
  const L = (x) => (dir === 'rows' ? x.rect.h : x.rect.w);
  if (isBlankLeaf(b)) return Math.max(0, L(b) - toUnit('0.05cm', u));
  if (b.kind === 'image' && b.src) {
    const n = needs?.get(b.path) ?? (dir === 'rows' ? imageNeed(b) : imageNeedW(b));
    return n == null ? 0 : Math.max(0, L(b) - n);
  }
  if (b.kind === 'text' && b.src) {
    const n = dir === 'rows' ? textNeed(b) : textNeedW(b);
    return n == null ? 0 : Math.max(0, L(b) - n);
  }
  if (b.kind !== 'split' || !b.src) return 0;
  const ks = curSlide().boxes.filter((x) => x.parent === b.path);
  if (!ks.length || ks.length !== (b.node.children || []).length) return 0;
  if (b.node.split !== dir) return Math.min(...ks.map((k) => roomAlong(k, dir, extra, needs)));
  const r = roomAlong(ks[ks.length - 1], dir, extra, needs);
  if (r > 0) extra.push([b, ks.map((k, j) => (j === ks.length - 1 ? 1 : `${round2(L(k))}${u}`))]);
  return r;
}

// ボックスを d だけ下に伸ばす。上下の分割の中で、このボックスより下にある空きのボックスを近い順に縮めて、
// 間にあるボックスを下にずらす。その分割の中の空きで足りなければ、分割そのものを伸ばし、外側の分割で同じことをする。
// どこにも空きが足りなければ何もしない（null）。dry なら書き換えずに { h } を返す
export function growDown(box, d, dry = false) {
  const u = S.layout.unit;
  const MIN = toUnit('0.05cm', u);
  const levels = [];
  let grow = d;
  for (let b = box; ; ) {
    const c = sizeCtrl(b, 'rows');
    // 外側まで探しても空きが足りなければ、使える空きの分だけ伸ばす
    if (!c || !c.p.src) return b !== box && grow < d - 0.01 ? growDown(box, d - grow, dry) : null;
    const { p, kids, i } = c;
    const lens = kids.map((k) => k.rect.h);
    // 分割の中で、どの部分にも割り当てられていない高さ（下の空きの比が 0 のときなど）を先に使う
    const bottom = Math.max(...kids.map((k) => k.rect.y + k.rect.h));
    const free = Math.max(0, p.rect.y + p.rect.h - bottom);
    lens[i] += grow;
    let left = Math.max(0, grow - free);
    // 下のボックスの中（貼り付けなどで入れ子になった上下の分割の中）の空きも使う
    for (let j = i + 1; j < kids.length && left > 1e-6; j++) {
      const r = takeSpace(kids[j], left, MIN);
      lens[j] -= r.taken;
      left -= r.taken;
      levels.push(...r.edits);
    }
    levels.push({ p, kids, i, lens, direct: c.child.path === box.path });
    if (left <= 1e-6) break;
    grow = left; // この分割そのものを、足りない分だけ伸ばす
    b = p;
  }
  if (dry) return { h: box.rect.h + d };
  return writeRowLevels(levels);
}

// 上下の分割の、部分ごとの新しい高さ（lens）を書き込む。中身のある部分は長さで書き（外側の大きさが変わっても高さを保つ）、
// 空きの部分は比で書く（残りを受け持つ）。空きが無ければ、いちばん下の部分を残りの全部にする
function writeRowLevels(levels) {
  const u = S.layout.unit;
  S.mergeHist = true;
  const files = new Set();
  for (const { p, kids, lens } of levels) {
    let ratio = kids.map((k, j) => (isBlankLeaf(k) ? round4(lens[j]) : `${round2(lens[j])}${u}`));
    if (ratio.every((x) => typeof x === 'string')) ratio[ratio.length - 1] = 1;
    // 空きの比がすべて 0 だと、余った高さがどの部分にも割り当てられず、ボックスの無い帯になる。そのときは空きに 1 を書く
    else if (ratio.every((x) => typeof x === 'string' || x <= 0)) ratio = ratio.map((x) => (typeof x === 'string' ? x : 1));
    setProp(S.files[p.src.file].doc, p.src.path, 'ratio', ratio);
    files.add(p.src.file);
  }
  return Promise.all([...files].map((f) => fileChanged(f)));
}

// ボックス b の中で、いちばん上の空きのボックスに amount を足す（上下の分割の中も探す）。足せなければ null
function giveSpace(b, amount) {
  if (!b) return null;
  if (isBlankLeaf(b)) return { edits: [] };
  if (b.kind !== 'split' || !b.src || b.node?.split !== 'rows') return null;
  const kids = curSlide().boxes.filter((x) => x.parent === b.path);
  if (kids.length !== (b.node.children || []).length) return null;
  for (let j = 0; j < kids.length; j++) {
    const r = giveSpace(kids[j], amount);
    if (!r) continue;
    const lens = kids.map((k) => k.rect.h);
    lens[j] += amount;
    return { edits: [...r.edits, { p: b, kids, lens }] };
  }
  return null;
}

// 文字より高くなっている段を、文字（と余白）の高さまで縮め、余った分を下の空きのボックスに渡す（下のボックスは上にずれる）。
// 段の中が、段の高さいっぱいのテキストのボックス（上揃え）だけのときに限る。縮められなければ null
function shrinkToText(box, dry = false) {
  const c = sizeCtrl(box, 'rows');
  if (!c || !c.p.src) return null;
  const row = c.child;
  const leaves = curSlide().boxes.filter((b) => isLeaf(b) && within(b, row));
  let need = 0;
  for (const l of leaves) {
    if (isBlankLeaf(l)) continue;
    if (l.kind !== 'text' || Math.abs(l.rect.h - row.rect.h) > 0.01) return null;
    if ((l.style?.valign || 'top') !== 'top' || l.node?.split_below === false) return null;
    const n = textNeed(l);
    if (!n) return null;
    need = Math.max(need, n);
  }
  const slack = row.rect.h - need;
  if (!(need > 0) || slack <= 0.02) return null;
  for (let j = c.i + 1; j < c.kids.length; j++) {
    const r = giveSpace(c.kids[j], slack);
    if (!r) continue;
    if (dry) return { h: need };
    const lens = c.kids.map((k) => k.rect.h);
    lens[c.i] -= slack;
    lens[j] += slack;
    return writeRowLevels([...r.edits.map((e) => (e.p.path === c.kids[j].path ? { ...e, lens: e.lens } : e)), { p: c.p, kids: c.kids, lens }]);
  }
  return null;
}

// ボックス b の中の空きのボックスを、上から順に、合わせて amount まで縮める。
// 縮めた量と、書き換える上下の分割（{ p, kids, lens }）を返す。左右の分割の中は使わない
function takeSpace(b, amount, MIN) {
  const none = { taken: 0, edits: [] };
  if (amount <= 1e-6 || !b) return none;
  if (isBlankLeaf(b)) return { taken: Math.min(Math.max(0, b.rect.h - MIN), amount), edits: [] };
  // 左右の分割（空きの列の組など）：どの列からも同じ高さを取れる分だけ取る（列の高さは分割の高さなので、列の中の上下の分割を縮める）
  if (b.kind === 'split' && b.src && b.node?.split === 'cols') {
    const cols = curSlide().boxes.filter((x) => x.parent === b.path);
    if (!cols.length || cols.length !== (b.node.children || []).length) return none;
    let t = amount;
    for (const c of cols) t = Math.min(t, takeSpace(c, amount, MIN).taken);
    if (t <= 1e-6) return none;
    return { taken: t, edits: cols.flatMap((c) => takeSpace(c, t, MIN).edits) };
  }
  if (b.kind !== 'split' || !b.src || b.node?.split !== 'rows') return none;
  const kids = curSlide().boxes.filter((x) => x.parent === b.path);
  if (kids.length !== (b.node.children || []).length) return none;
  const lens = kids.map((k) => k.rect.h);
  let left = amount;
  const edits = [];
  for (let j = 0; j < kids.length && left > 1e-6; j++) {
    const r = takeSpace(kids[j], left, MIN);
    lens[j] -= r.taken;
    left -= r.taken;
    edits.push(...r.edits);
  }
  if (amount - left > 1e-6) edits.push({ p: b, kids, lens });
  return { taken: amount - left, edits };
}

// テキストのボックスが文字を収めるのに要る高さ（余白を含む）。測れなければ null
export function textNeed(box, doc = $('#frame').contentDocument) {
  if (!box || box.kind !== 'text' || !doc || !S.view || !S.ppu) return null;
  const el = [...doc.querySelectorAll('.txt')].find((x) => x.dataset.path === box.path);
  if (!el || !el.firstElementChild) return null;
  const u = S.layout.unit;
  const textH = el.firstElementChild.getBoundingClientRect().height / (S.ppu * S.view.s);
  const pad = parseBox((box.node || {}).padding ?? defaultPadding('text'), u);
  return Math.ceil((textH + pad.t + pad.b) * 100) / 100;
}

// ボックスの高さを need にする。すでに上下の分割で高さが長さで決まり、すぐ下が空きなら、高さだけ合わせ直す。
// そうでなければ、上下に分けて下を空きにする（余りが minRest に満たないときは分けない）
// 上下（左右）に分けた中にないボックスを、高さ（幅）len に縮める：ボックスを上下（左右）に分け、
// 上（左）を元の中身（長さ len で固定）、下（右）を空きのボックスにする。縮められなければ null
export function splitOffEnd(box, dir, len) {
  if (!box || !box.src || box.free || !isLeaf(box)) return null;
  const L = dir === 'rows' ? box.rect.h : box.rect.w;
  if (!(len > 0) || L - len < 0.01) return null;
  const u = S.layout.unit;
  const { file, path: ypath, mode } = box.src;
  const ydoc = S.files[file].doc;
  let pn = writtenNode(box);
  if (typeof pn === 'string') pn = { text: pn };
  const content = Object.fromEntries(Object.entries(pn || {}).filter(([k]) => !FRAME_KEYS.includes(k)));
  const ratio = [`${round2(len)}${u}`, 1];
  const children = [content, {}];
  if (mode === 'direct') {
    const keep = frameOf(pn);
    replaceNode(ydoc, ypath, { ...keep, split: dir, ratio, children });
  } else {
    for (const k of CONTENT_KEYS) setProp(ydoc, ypath, k, null);
    for (const k of Object.keys(content)) if (!CONTENT_KEYS.includes(k)) setProp(ydoc, ypath, k, null);
    setProp(ydoc, ypath, 'split', dir);
    setProp(ydoc, ypath, 'ratio', ratio);
    setProp(ydoc, ypath, 'children', children);
  }
  // 選択は、中身の入ったボックス（分けた上側・左側）に移す
  const path = box.path;
  pathMoves.last = (x) => (x === path ? `${path}.0` : x);
  if (S.inline?.path === path) S.inline.path = `${path}.0`;
  setSel((S.sel || []).map((x) => (x === path ? `${path}.0` : x)));
  return fileChanged(file).then(() => true);
}

// 上下（左右）に分けた中にないボックスの、上（左）の縁を内側へドラッグしたとき：
// ボックスを上下（左右）に分け、上（左）を新しい空きのボックス（長さ len）、下（右）を元の中身にする
export function splitOffStart(box, dir, len) {
  if (!box || !box.src || box.free || !isLeaf(box)) return null;
  const L = dir === 'rows' ? box.rect.h : box.rect.w;
  if (!(len >= 0.01) || L - len < 0.01) return null;
  const u = S.layout.unit;
  const { file, path: ypath, mode } = box.src;
  const ydoc = S.files[file].doc;
  let pn = writtenNode(box);
  if (typeof pn === 'string') pn = { text: pn };
  const content = Object.fromEntries(Object.entries(pn || {}).filter(([k]) => !FRAME_KEYS.includes(k)));
  const ratio = [`${round2(len)}${u}`, 1];
  const children = [{}, content];
  if (mode === 'direct') {
    const keep = frameOf(pn);
    replaceNode(ydoc, ypath, { ...keep, split: dir, ratio, children });
  } else {
    for (const k of CONTENT_KEYS) setProp(ydoc, ypath, k, null);
    for (const k of Object.keys(content)) if (!CONTENT_KEYS.includes(k)) setProp(ydoc, ypath, k, null);
    setProp(ydoc, ypath, 'split', dir);
    setProp(ydoc, ypath, 'ratio', ratio);
    setProp(ydoc, ypath, 'children', children);
  }
  const path = box.path;
  if (S.inline?.path === path) S.inline.path = `${path}.1`;
  setSel((S.sel || []).map((x) => (x === path ? `${path}.1` : x)));
  return fileChanged(file).then(() => true);
}

function fitBoxHeight(box, need, minRest, dry = false) {
  const u = S.layout.unit;
  const path = box.path;
  const len = `${need}${u}`;
  const parent = box.parent ? findBox(box.parent) : null;
  const sibs = parent ? curSlide().boxes.filter((b) => b.parent === parent.path) : [];
  const i = sibs.findIndex((b) => b.path === box.path);
  const ratio0 = parent && Array.isArray(parent.node?.ratio) && parent.node.ratio.length === sibs.length ? parent.node.ratio : null;
  const ours = parent && parent.kind === 'split' && parent.node.split === 'rows' && parent.src && ratio0
    && typeof ratio0[i] === 'string' && sibs[i + 1] && isBlankLeaf(sibs[i + 1]);
  if (ours) {
    // 下の空きのボックスが無くならない範囲で、高さを合わせる
    const avail = box.rect.h + sibs[i + 1].rect.h;
    const cap = Math.floor(avail * 0.95 * 100) / 100;
    if (need > cap + 0.01) {
      const g = growDown(box, need - box.rect.h, dry);
      if (g) return g;
    }
    // 伸ばせなかったときも、文字が入りきらないのに縮めはしない（ボックスと下の空きを合わせた高さまでは伸ばす）
    const h = need > box.rect.h ? Math.max(box.rect.h, Math.min(need, avail)) : Math.min(need, cap);
    if (Math.abs(toUnit(ratio0[i], u) - h) < 0.01) return;
    if (dry) return { h };
    const ratio = [...ratio0];
    ratio[i] = `${h}${u}`;
    S.mergeHist = true;
    return edit(parent, 'ratio', ratio);
  }
  // 文字が入りきらないときは、下のボックスを押し下げて伸ばす（下の空きのボックスを詰める）
  if (need > box.rect.h + 0.01) return growDown(box, need - box.rect.h, dry) || undefined;
  // 余りがあれば、まず段ごと縮めて、余りを下の空きのボックスに渡す
  if (box.rect.h - need > 0.02) {
    const sh = shrinkToText(box, dry);
    if (sh) return sh;
  }
  // 余りが 0.5 cm に満たないときは分けない
  if (box.rect.h - need < minRest) return;
  if (dry) return { h: need };
  S.mergeHist = true;
  const { file, path: ypath, mode } = box.src;
  const ydoc = S.files[file].doc;
  let pn = writtenNode(box);
  if (typeof pn === 'string') pn = { text: pn };
  const content = Object.fromEntries(Object.entries(pn).filter(([k]) => !FRAME_KEYS.includes(k)));
  const children = [content, {}];
  if (mode === 'direct') {
    const keep = frameOf(pn);
    replaceNode(ydoc, ypath, { ...keep, split: 'rows', ratio: [len, 1], children });
  } else {
    for (const k of CONTENT_KEYS) setProp(ydoc, ypath, k, null);
    for (const k of Object.keys(content)) if (!CONTENT_KEYS.includes(k)) setProp(ydoc, ypath, k, null);
    setProp(ydoc, ypath, 'split', 'rows');
    setProp(ydoc, ypath, 'ratio', [len, 1]);
    setProp(ydoc, ypath, 'children', children);
  }
  // 選択は、文字の入ったボックス（分けた上側）に移す（複数選んでいるときは、そのボックスだけを置き換える）。
  // 書いている途中なら、書く欄も上側に移す（描き直したあと、同じ位置にカーソルを戻す）
  if (S.inline?.path === path) S.inline.path = `${path}.0`;
  setSel((S.sel || []).map((x) => (x === path ? `${path}.0` : x)));
  return fileChanged(file);
}

// 余白を別のボックスにする側を変える。いまの側で分けてあれば、いったん 1 つに戻してから、新しい側で分け直す（⌘Z 1 回で戻る）
export async function setSplitSide(box, side, key = 'split_side') {
  if (box.node?.split_below === false) return editOne(box, key, side);
  const path = box.path;
  const par = box.parent;
  await unfitTextBelow(box);
  const kinds = ['text', 'image'];
  const nb = kinds.includes(findBox(path)?.kind) ? findBox(path) : par && kinds.includes(findBox(par)?.kind) ? findBox(par) : null;
  if (!nb || !nb.src) return;
  const doc = S.files[nb.src.file].doc;
  setProp(doc, nb.src.path, 'split_below', undefined);
  setProp(doc, nb.src.path, key, side);
  S.pendingFit = [nb.path];
  S.mergeHist = true;
  return fileChanged(nb.src.file);
}

// 複数のテキストのボックスに「テキストの下に生じた余白を別のボックスにする」を設定する
export async function setSplitBelowMany(paths, on) {
  if (on) {
    const files = new Set();
    for (const p of paths) {
      const b = findBox(p);
      if (!b || !b.src) continue;
      setProp(S.files[b.src.file].doc, b.src.path, 'split_below', undefined);
      files.add(b.src.file);
    }
    // 描き直したあと、1 つずつ文字の高さに合わせる
    S.pendingFit = [...paths];
    for (const f of files) await fileChanged(f);
    return;
  }
  for (const p of paths) {
    const b = findBox(p);
    if (b && b.src) await unfitTextBelow(b);
  }
}

// 「テキストの下に生じた余白を別のボックスにする」を外したら、下の空きのボックスを消して元の 1 つに戻す
export function unfitTextBelow(box) {
  const parent = box.parent ? findBox(box.parent) : null;
  const sibs = parent ? curSlide().boxes.filter((b) => b.parent === parent.path) : [];
  const i = sibs.findIndex((b) => b.path === box.path);
  const { file, path } = box.src;
  setProp(S.files[file].doc, path, 'split_below', false);
  const ratio0 = parent && Array.isArray(parent.node?.ratio) ? parent.node.ratio : null;
  // 余白の側（split_side）の隣の空きのボックスを消す。下（書いていない）と右は後ろ、上と左は前
  const side = (box.node || {}).split_side;
  const dir = side === 'right' || side === 'left' ? 'cols' : 'rows';
  const j = side === 'top' || side === 'left' ? i - 1 : i + 1;
  if (parent && parent.kind === 'split' && parent.node.split === dir && ratio0 && typeof ratio0[i] === 'string' && sibs[j] && isBlankLeaf(sibs[j])) {
    const keep = parent.path;
    const before = S.sel || [];
    const p = removeFromParent(parent, [j]);
    // 1 つに戻ったときは外側の位置に、そうでなければ同じ場所を選んだままにする（ほかに選んでいるボックスはそのまま）
    setSel(before.map((x) => (x === box.path ? (sibs.length === 2 ? keep : box.path) : x)));
    return p;
  }
  return fileChanged(file);
}

