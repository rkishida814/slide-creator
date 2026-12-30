// 編集履歴（undo/redo）・分割・統合・行複製・削除・マス目分割
import { toUnit, parseBox, backgroundPadding } from '../src/core/units.js';
import { parse, stringify, setProp, replaceNode, getJS, YAML } from './edit.js';
import { S, findBox, freeOnly, status, curSlide, $, h } from './state.js';
import { saveLastUse, writePrefs } from './editor-prefs.js';
import { rebuild } from './loader.js';
import { setSel, applyView, isLeaf, selectionRect, overlaps } from './preview.js';
import { removeFree } from './canvas-ops.js';
import { noteUse } from './last-style.js';
import { renderProps, keepOneFlexible, commonAncestor, selectionUnit, writtenNode, stripIds } from './props.js';

// ---------------------------------------------------------------- 編集

export function fileChanged(file) {
  S.histNav = false;
  // 自分で書き換えたとき（自動で高さを合わせた書き換えでないとき）は、「一度試した」記録を消す
  if (!S.mergeHist) S.autoFitTried?.clear();
  writePrefs();
  const f = S.files[file];
  f.text = stringify(f.doc);
  f.dirty = f.text !== S.saved?.[file];
  pushHistory();
  return rebuild();
}

// 書き換えるたびに、全てのファイルの中身を記録する（⌘Z で戻り、⌘⇧Z でやり直す）
function snapshot() {
  const snap = Object.fromEntries(Object.entries(S.files).map(([k, f]) => [k, f.text]));
  // 直前に使った設定も、その段階のものを覚える（⌘Z で設定の変更を戻したら、次の既定値も戻す）
  Object.defineProperty(snap, 'lastUse', { value: S.lastUse, enumerable: false });
  return snap;
}

export function pushHistory() {
  // 自動でボックスを文字の高さに合わせた書き換えは、きっかけになった変更と合わせて 1 回として記録する（⌘Z 1 回で両方戻る）
  if (S.mergeHist && S.histI > 0 && S.histI === S.hist.length - 1) {
    S.mergeHist = false;
    S.hist[S.histI] = snapshot();
    return;
  }
  S.mergeHist = false;
  S.hist = (S.hist || []).slice(0, (S.histI ?? -1) + 1);
  // 書き換える前の段階に、そのときの選択を覚えておく（⌘Z で戻したとき、選択も戻すため）。
  // 書き換えの途中で選択を変えていることがあるので、最後に描き終えたときの選択を使う
  if (S.hist[S.histI]) setHistSel(S.hist[S.histI], S.selStable ?? S.sel, S.sbStable ?? S.sbSel, S.orderStable ?? S.objOrder);
  S.hist.push(snapshot());
  if (S.hist.length > 300) S.hist.shift();
  S.histI = S.hist.length - 1;
}

// 履歴の段階に、選択を覚えさせる（ファイルの中身と混ざらないよう、列挙されない値にする）
function setHistSel(snap, sel, bars, order) {
  for (const [k, v] of [['sel', sel], ['sbSel', bars], ['objOrder', order]]) Object.defineProperty(snap, k, { value: [...(v || [])], writable: true, configurable: true, enumerable: false });
}
function restoreHistory(i) {
  // いまの段階の選択を覚えてから移る（やり直したとき、選択も戻すため）
  if (S.hist[S.histI]) setHistSel(S.hist[S.histI], S.sel, S.sbSel, S.objOrder);
  const snap = S.hist[i];
  if (S.support) S.support.stale = true;
  S.histI = i;
  for (const [k, text] of Object.entries(snap)) S.files[k] = { text, doc: parse(text), dirty: text !== S.saved?.[k] };
  S.keepPanel = null;
  if (snap.lastUse) {
    S.lastUse = snap.lastUse;
    saveLastUse();
  }
  writePrefs();
  if (snap.sel) {
    S.sbSel = snap.sbSel;
    S.objOrder = snap.objOrder;
    setSel(snap.sel);
  }
  return rebuild().then((r) => {
    // 戻した形に無いボックスは、選択から外す
    // （フリーレイアウトモードでは、固定ボックスも外す）
    const ok = (p) => findBox(p) && (!freeOnly() || findBox(p).free);
    if (snap.sel && [...(S.sel || []), ...(S.sbSel || [])].some((p) => !ok(p))) {
      S.sbSel = (S.sbSel || []).filter(ok);
      setSel((S.sel || []).filter(ok));
      applyView();
      renderProps();
    }
    return r;
  });
}

export function undo() {
  if (!S.hist || S.histI <= 0) {
    S.undoing = false;
    return status('これ以上は戻せません');
  }
  S.autoFitTried?.clear(); // 戻したあとに同じ操作をし直したときも、高さを合わせ直す
  S.histNav = true;
  S.pendingFit = null;
  restoreHistory(S.histI - 1).then(() => status('元に戻しました')).finally(() => (S.undoing = false));
}

export function redo() {
  if (!S.hist || S.histI >= S.hist.length - 1) {
    S.undoing = false;
    return status('これ以上はやり直せません');
  }
  S.autoFitTried?.clear();
  S.histNav = true;
  S.pendingFit = null;
  restoreHistory(S.histI + 1).then(() => status('やり直しました')).finally(() => (S.undoing = false));
}

// 揃え方を選んだら、文字と画像の両方に効くように、画像だけの位置（トリミングのときに書いたもの）を外す
export function withImageAlign(box, pairs) {
  const more = ['align', 'valign'].filter((k) => pairs.some(([x]) => x === k) && box.node?.[`image_${k}`] != null && !pairs.some(([x]) => x === `image_${k}`));
  return [...pairs, ...more.map((k) => [`image_${k}`, undefined])];
}
// 背景を新しく付けたら、背景の余白は、文字と画像の余白の小さいほうに合わせる（auto）。背景を外したら、背景の余白も外す。
// すでに背景のあるボックスでは変えない
function withBgPad(box, pairs) {
  const bg = pairs.find(([k]) => k === 'background');
  if (!bg || S.layer === 'bg' || pairs.some(([k]) => k === 'background_padding')) return pairs;
  const n = box.node || {};
  if (bg[1] == null) return n.background_padding != null ? [...pairs, ['background_padding', undefined]] : pairs;
  return n.background == null && isLeaf(box) ? [...pairs, ['background_padding', 'auto']] : pairs;
}
// 選んだ枠の設定を 1 つ変える
export const editOne = (box, key, value) => edit(box, key, value);
export function edit(box, key, value) {
  if (['align', 'valign', 'background'].includes(key)) return editMany(box, [[key, value]]);
  const { file, path } = box.src;
  try {
    setProp(S.files[file].doc, path, key, value);
  } catch (e) {
    return status(`書き換えられません: ${e.message}`, true);
  }
  noteUse(box, [[key, value]]);
  return fileChanged(file);
}

export function editMany(box, pairs) {
  const { file, path } = box.src;
  // 画像を別のもの（または無し）に替えたら、前の画像の「図として固定」（graph_fixed）を外す。
  // 外さないと、前のグラフの固定 PNG を出し続けて、新しい画像が表示されない
  const n0 = box.node && typeof box.node === 'object' ? box.node : {};
  const img = pairs.find(([k]) => k === 'image');
  if (img && n0.graph_fixed != null && String(img[1] ?? '') !== String(n0.image ?? '') && !pairs.some(([k]) => k === 'graph_fixed')) {
    pairs = [...pairs, ['graph_fixed', undefined]];
  }
  // スケールバーも外す。較正と位置は前の画像のものなので、残すと、新しい画像に誤った長さのバーが出る
  if (img && n0.scalebar != null && String(img[1] ?? '') !== String(n0.image ?? '') && !pairs.some(([k]) => k === 'scalebar')) {
    pairs = [...pairs, ['scalebar', undefined]];
  }
  // 回転・反転・画像だけの位置も、前の画像に付けたものなので外す
  if (img && String(img[1] ?? '') !== String(n0.image ?? '')) {
    for (const x of ['image_rotate', 'image_flip', 'crop_rotate', 'image_cutout', 'image_align', 'image_valign', 'image_keep_box']) if (n0[x] != null && !pairs.some(([k]) => k === x)) pairs = [...pairs, [x, undefined]];
  }
  // トリミングを外したら、その中の回転も外す（全体のままでは欠けが出る）
  if (n0.crop_rotate != null && pairs.some(([k, v]) => k === 'crop' && v === undefined) && !pairs.some(([k]) => k === 'crop_rotate')) pairs = [...pairs, ['crop_rotate', undefined]];
  pairs = withBgPad(box, withImageAlign(box, pairs));
  for (const [k, v] of pairs) setProp(S.files[file].doc, path, k, v);
  noteUse(box, pairs);
  return fileChanged(file);
}

// 型から来た値を YAML に書き戻すときに、内部の印（__src など）を外す
export function plain(node) {
  if (node == null || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(plain);
  if (node.__scalar) return node.text;
  const out = {};
  for (const [k, v] of Object.entries(node)) if (!k.startsWith('__')) out[k] = plain(v);
  return out;
}

export const CONTENT_KEYS = ['split', 'children', 'ratio', 'grid', 'items', 'image', 'image_rotate', 'image_flip', 'crop', 'crop_rotate', 'image_cutout', 'image_align', 'image_valign', 'image_keep_box', 'scalebar', 'text'];

function changeKind(box, kind, imagePath) {
  const { file, path, mode } = box.src;
  const doc = S.files[file].doc;
  const fresh = {
    empty: {},
    split: { split: 'rows', children: [{}, {}] },
    grid: { grid: { rows: 2, cols: 2 }, items: [{}, {}, {}, {}] },
    image: { image: imagePath || S.assets[0] || '' },
    text: { text: '' },
  }[kind];
  if (mode === 'direct') {
    const cur = getJS(doc, path);
    const keep = cur && typeof cur === 'object' ? Object.fromEntries(Object.entries(cur).filter(([k]) => !CONTENT_KEYS.includes(k))) : {};
    replaceNode(doc, path, { ...keep, ...fresh });
  } else {
    // 型の値を打ち消すため、他の種類の中身は null にする
    for (const k of CONTENT_KEYS) setProp(doc, path, k, k in fresh ? fresh[k] : null);
  }
  return fileChanged(file);
}

// 枠を n 個に分ける。中身（と揃え方などの設定）は 1 つ目に移し、
// 枠そのものの設定（id・余白・背景・枠線）は外側に残す。表示の拡大はしない
// 外側の枠に残す設定（余白は残さない。外側の枠はクリックで選べず、見えない余白になるため）
export const FRAME_KEYS = ['id', 'background', 'background_padding', 'border'];
// 中身を分けるときに、外側の枠に残す設定。文字・画像の余白に合わせていた背景の余白は、合わせる相手が内側へ移るので、今の長さで書く
export function frameOf(node) {
  const o = Object.fromEntries(Object.entries(node && typeof node === 'object' ? node : {}).filter(([k]) => FRAME_KEYS.includes(k)));
  if (o.background_padding === 'auto') {
    const p = backgroundPadding(node, 'text', S.layout.unit);
    const a = [p.t, p.r, p.b, p.l].map((x) => Math.round(x * 1000) / 1000);
    o.background_padding = a.every((x) => x === a[0]) ? a[0] : a;
  }
  return o;
}
// 1 つだけ残った中身 child を、外側の枠の設定 keep と合わせる。背景は外側のものを使うので、余白も外側のものにする
function inFrame(child, keep) {
  const o = { ...child, ...keep };
  if (keep.background != null && keep.background_padding == null) delete o.background_padding;
  return o;
}
const MOVE_TO_CHILD = ['padding', 'background_inset'];
// at：中身（文字・画像）を入れる部分の番号
export function splitBox(box, dir, n, cols = 1, ratio = null, at = 0) {
  const R = ratio ? { ratio } : {};
  // cols > 1：分けた各段を、さらに左右に cols 個に分ける（マス目で「行 × 列」を選んだとき）
  const grid = (kids, rest) => (cols > 1 ? kids.map((k, i) => ({ split: 'cols', children: [k, ...Array.from({ length: cols - 1 }, () => rest(i))] })) : kids);
  const { file, path, mode } = box.src;
  const doc = S.files[file].doc;
  if (S.layer === 'bg') {
    // 背景の枠を分けるときは、分けた枠のそれぞれに同じ背景を写す（見た目は変わらず、あとで 1 つずつ変えられる）
    const bg = plain((box.node || {}).background);
    const leaf = () => (bg != null ? { background: structuredClone(bg) } : {});
    const children = grid(Array.from({ length: n }, leaf), leaf);
    // 枠の余白は、分けた外側に残す（分けた枠は、余白の内側に並ぶ）
    const pad = plain((box.node || {}).padding);
    replaceNode(doc, path, { split: dir, ...R, ...(pad != null ? { padding: pad } : {}), children });
    return fileChanged(file);
  }
  let pn = plain(box.node || {});
  if (typeof pn === 'string') pn = { text: pn };
  const content = Object.fromEntries(Object.entries(pn || {}).filter(([k]) => !FRAME_KEYS.includes(k) && !MOVE_TO_CHILD.includes(k)));
  const pad = pn && typeof pn === 'object' && pn.padding != null ? { padding: pn.padding } : {};
  const hasContent = box.kind !== 'empty';
  // 余白は、分けた内側のボックスの 1 つずつに写す（選べば欄に見え、そこで直せる）
  const children = grid(Array.from({ length: n }, (_, i) => ({ ...(i === at && hasContent ? content : {}), ...structuredClone(pad) })), () => structuredClone(pad));
  if (mode === 'direct') {
    const cur = getJS(doc, path);
    const keep = frameOf(cur);
    replaceNode(doc, path, { ...keep, split: dir, ...R, children });
  } else {
    for (const k of CONTENT_KEYS) setProp(doc, path, k, null);
    if (pad.padding != null) setProp(doc, path, 'padding', 0);
    setProp(doc, path, 'split', dir);
    if (ratio) setProp(doc, path, 'ratio', ratio);
    setProp(doc, path, 'children', children);
  }
  return fileChanged(file);
}

// 枠そのものを消す。分割・格子の中の枠だけが対象。
// 分割の中の枠が 1 つだけ残ったら、分割をやめて、残った枠を外側の枠の位置に置く
export function canRemove(box) {
  if (box?.free) return !!box.src;
  const parent = box.parent ? findBox(box.parent) : null;
  return !!(parent && parent.src && box.src && (parent.kind === 'split' || parent.kind === 'grid'));
}

function hasContent(box) {
  const slide = curSlide();
  const inside = (b) => b.path === box.path || (b.parent && inside(findBox(b.parent)));
  return slide.boxes.some((b) => (b.kind === 'image' || b.kind === 'text') && inside(b));
}

// ---- 分割の中の、選んだ範囲を正確に扱う
// 分割 lca の部分を、選んだボックス selSet で「全部選んだ／選んでいない」に分けて並べる。
// 一部だけ選んだ部分が同じ向きの分割なら、その中身を lca の並びに展開する（例：タイトル＋下の空き の組の、空きだけを選んだとき）。
// 返す並び：[{ node（YAML に書く中身）, ratio（比率の数か長さの文字列）, len（いまの長さ）, sel }]
export const round4 = (x) => Math.round(x * 10000) / 10000;
export const round2 = (x) => Math.round(x * 100) / 100;
export function within(b, box) {
  for (let x = b; x; x = x.parent ? findBox(x.parent) : null) if (x.path === box.path) return true;
  return false;
}
export function splitEntries(lca, selSet, opts = {}) {
  const u = S.layout.unit;
  const dir = lca.node.split;
  const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
  const slide = curSlide();
  const kids = slide.boxes.filter((b) => b.parent === lca.path);
  const n = kids.length;
  const doc = S.files[lca.src.file].doc;
  const written = lca.src.mode === 'direct' ? getJS(doc, [...lca.src.path, 'children']) : null;
  const nodes = Array.isArray(written) && written.length === n ? written : plain(lca.node.children || []);
  const ratio = Array.isArray(lca.node.ratio) && lca.node.ratio.length === n ? lca.node.ratio : Array(n).fill(1);
  const gap = toUnit(lca.node.gap ?? 0, u);
  // 比率 1 あたりの長さ
  let k = null;
  kids.forEach((b, i) => {
    if (k == null && typeof ratio[i] === 'number' && ratio[i] > 0) k = L(b) / ratio[i];
  });
  const state = (box) => {
    const ls = slide.boxes.filter((b) => isLeaf(b) && within(b, box));
    const c = ls.filter((l) => selSet.has(l.path)).length;
    return c === 0 ? 'none' : c === ls.length ? 'all' : 'part';
  };
  const out = [];
  const add = (box, node, r) => {
    const st = state(box);
    // opts.expandAll：全部選んだ組でも、同じ向きの組なら展開する（比率を部分ごとに出すため）
    const sameDir = node && typeof node === 'object' && node.split === dir && Array.isArray(node.children);
    if (st !== 'part' && !(opts.expandAll && st === 'all' && sameDir)) {
      out.push({ node, ratio: r, len: L(box), sel: st === 'all', box });
      return true;
    }
    // 一部だけ選んだ部分：同じ向きの分割で、名前・余白・背景などが付いていなければ、中身を展開する
    const nd = node && typeof node === 'object' ? node : null;
    const ok = ['split', 'ratio', 'children', 'gap', 'id', 'split_below'];
    if (!nd || nd.split !== dir || !Array.isArray(nd.children) || Object.entries(nd).some(([x, v]) => v != null && !ok.includes(x))) return false;
    if (Math.abs(toUnit(nd.gap ?? 0, u) - gap) > 1e-6) return false;
    const subs = slide.boxes.filter((b) => b.parent === box.path);
    if (subs.length !== nd.children.length) return false;
    const sr = Array.isArray(nd.ratio) && nd.ratio.length === subs.length ? nd.ratio : Array(subs.length).fill(1);
    for (let j = 0; j < subs.length; j++) {
      const r2 = typeof sr[j] === 'string' ? sr[j] : k ? round4(L(subs[j]) / k) : `${round2(L(subs[j]))}${u}`;
      if (!add(subs[j], nd.children[j], r2)) return false;
    }
    return true;
  };
  for (let i = 0; i < n; i++) if (!add(kids[i], nodes[i], ratio[i])) return null;
  const idx = out.map((e, i) => (e.sel ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return null;
  const i0 = idx[0];
  const i1 = idx[idx.length - 1];
  if (i1 - i0 + 1 !== idx.length) return null; // 選んだ部分が続いていない
  return { entries: out, i0, i1, gap, k, u };
}

// 左右（上下）に並ぶ部分が、どれも同じ位置で上下（左右）に分かれているとき、並びを組み替える。
// 例：[CA の上下の組, PCA の上下の組, ZPCA の上下の組] を左右に並べたもの
//   → [上段（CA・PCA・ZPCA を左右に）, 下段（下の空き 3 つを左右に）] を上下に並べたもの。見た目は変わらない
// 組み替えられないときは null を返す
// range（{ i0, i1 }）を渡すと、i0〜i1 番目の部分だけを 1 つの組にまとめて組み替え、ほかの部分はそのまま残す
// 例：[見出しの左右の組, 画像の左右の組, 文章] の上 2 段だけを、[左の列（見出し・画像）, 右の列] にする
function transposeSplit(lca, range = null) {
  if (!lca || lca.kind !== 'split' || !lca.src) return null;
  const D = lca.node.split;
  const P = D === 'rows' ? 'cols' : 'rows';
  const L = (b) => (P === 'rows' ? b.rect.h : b.rect.w);
  const slide = curSlide();
  const allKids = slide.boxes.filter((b) => b.parent === lca.path);
  const N = allKids.length;
  const { file, path, mode } = lca.src;
  const doc = S.files[file].doc;
  const written = mode === 'direct' ? getJS(doc, [...path, 'children']) : null;
  const allNodes = Array.isArray(written) && written.length === N ? written : plain(lca.node.children || []);
  if (allNodes.length !== N) return null;
  const allRatio = Array.isArray(lca.node.ratio) && lca.node.ratio.length === N ? plain(lca.node.ratio) : null;
  const sub = range && (range.i0 > 0 || range.i1 < N - 1);
  if (sub && (range.i0 < 0 || range.i1 >= N || range.i1 - range.i0 < 1)) return null;
  const kids = sub ? allKids.slice(range.i0, range.i1 + 1) : allKids;
  const nodes = sub ? allNodes.slice(range.i0, range.i1 + 1) : allNodes;
  const n = kids.length;
  const ok = ['split', 'ratio', 'children', 'gap', 'id', 'split_below'];
  const unit = S.layout.unit;
  const plainSplit = (nd) => nd && typeof nd === 'object' && nd.split === P && Array.isArray(nd.children) && !Object.entries(nd).some(([x, v]) => v != null && !ok.includes(x));
  // 部分 nd（ボックス b）の中身を、同じ向きの入れ子の組を開いて 1 列に並べる。[{ node, box, ratio }]。開けなければ null
  // 例：[見出し, [見出し, 空き]] → [見出し, 見出し, 空き]（入れ子の比率は、この列の比率 1 あたりの長さで直す）
  const flat = (nd, b, g0) => {
    const sb = slide.boxes.filter((x) => x.parent === b.path);
    if (sb.length !== nd.children.length) return null;
    const sr = Array.isArray(nd.ratio) && nd.ratio.length === sb.length ? nd.ratio : Array(sb.length).fill(1);
    let k = null;
    sb.forEach((x, j) => {
      if (k == null && typeof sr[j] === 'number' && sr[j] > 0) k = L(x) / sr[j];
    });
    const out = [];
    for (let j = 0; j < sb.length; j++) {
      const c = nd.children[j];
      if (plainSplit(c) && Math.abs(toUnit(c.gap ?? 0, unit) - g0) <= 1e-6) {
        const inner = flat(c, sb[j], g0);
        if (!inner) return null;
        for (const e of inner) out.push({ ...e, ratio: typeof e.ratio === 'string' ? e.ratio : k ? round4(L(e.box) / k) : `${round4(L(e.box))}${unit}` });
      } else out.push({ node: c, box: sb[j], ratio: sr[j] });
    }
    return out;
  };
  let gap0 = null;
  const flats = [];
  for (let i = 0; i < n; i++) {
    const nd = nodes[i];
    if (!plainSplit(nd)) return null;
    const g = toUnit(nd.gap ?? 0, unit);
    if (gap0 == null) gap0 = g;
    if (Math.abs(g - gap0) > 1e-6) return null;
    const f = flat(nd, kids[i], g);
    if (!f) return null;
    flats.push(f);
  }
  const m = flats[0]?.length;
  if (!m || m < 2 || flats.some((f) => f.length !== m)) return null;
  // 分かれ目の位置がそろっていること
  for (let i = 1; i < n; i++) for (let j = 0; j < m; j++) if (Math.abs(L(flats[i][j].box) - L(flats[0][j].box)) > 0.02) return null;
  const opened = flats.some((f, i) => f.length !== nodes[i].children.length);
  const r0 = opened ? flats[0].map((e) => e.ratio) : Array.isArray(nodes[0].ratio) && nodes[0].ratio.length === m ? nodes[0].ratio : null;
  const bandRatio = sub ? (allRatio || Array(N).fill(1)).slice(range.i0, range.i1 + 1) : allRatio;
  const bands = Array.from({ length: m }, (_, j) => ({
    split: D,
    ...(bandRatio ? { ratio: bandRatio } : {}),
    ...(lca.node.gap != null ? { gap: lca.node.gap } : {}),
    children: flats.map((f) => f[j].node),
  }));
  const content = { split: P, ...(r0 ? { ratio: r0 } : {}), ...(nodes[0].gap != null ? { gap: nodes[0].gap } : {}), children: bands };
  if (sub) {
    // 組み替えた組を、まとめた部分の位置に置く。組の長さは、まとめた部分の比率の和（長さで書いた部分があれば、いまの長さ）
    const u = S.layout.unit;
    const LD = (b) => (D === 'rows' ? b.rect.h : b.rect.w);
    const gap = toUnit(lca.node.gap ?? 0, u);
    const rr = allRatio || Array(N).fill(1);
    const part = rr.slice(range.i0, range.i1 + 1);
    const merged = part.every((x) => typeof x === 'number')
      ? round4(part.reduce((a, x) => a + x, 0))
      : `${round4(kids.reduce((a, b) => a + LD(b), 0) + gap * (n - 1))}${u}`;
    const children = [...allNodes.slice(0, range.i0), content, ...allNodes.slice(range.i1 + 1)];
    const ratio = [...rr.slice(0, range.i0), merged, ...rr.slice(range.i1 + 1)];
    keepOneFlexible(ratio, range.i0);
    setProp(doc, path, 'children', children);
    setProp(doc, path, 'ratio', ratio);
    return fileChanged(file);
  }
  if (mode === 'direct') {
    const cur = getJS(doc, path) || {};
    const keep = Object.fromEntries(Object.entries(cur).filter(([x]) => !CONTENT_KEYS.includes(x) && x !== 'gap'));
    replaceNode(doc, path, { ...keep, ...content });
  } else {
    setProp(doc, path, 'ratio', null);
    setProp(doc, path, 'gap', null);
    for (const [x, v] of Object.entries(content)) setProp(doc, path, x, v);
  }
  return fileChanged(file);
}

// 左右（上下）に並ぶ列の、上下（左右）の分け方の数がそろっていなくても、選んだ範囲の上端と下端（左端と右端）で
// どの列も分かれていれば、各列を「上・選んだ段・下」の 3 つに分けて、段ごとの左右の並びに組み替える。見た目は変わらない。
// 例：[[図, 空き, 空き], [図と文, 空き, 空き], [[ビーカー, 空き], 空き, 空き]] の 2 段目の空きを 3 つ選んだとき
// range（{ i0, i1 }）なら、その列だけを組み替え、ほかの列はそのまま残す。組み替えられないときは null
function bandSplit(lca, r, range = null) {
  if (!lca || lca.kind !== 'split' || !lca.src || lca.src.mode !== 'direct' || !r) return null;
  const D = lca.node.split;
  const P = D === 'rows' ? 'cols' : 'rows';
  const unit = S.layout.unit;
  const pos = (b) => (P === 'rows' ? b.rect.y : b.rect.x);
  const L = (b) => (P === 'rows' ? b.rect.h : b.rect.w);
  const top = P === 'rows' ? r.y : r.x;
  const bot = top + (P === 'rows' ? r.h : r.w);
  const tol = Math.max(0.02, (S.layout.width || 0) * 0.0005);
  const slide = curSlide();
  const allKids = slide.boxes.filter((b) => b.parent === lca.path);
  const N = allKids.length;
  const { file, path } = lca.src;
  const doc = S.files[file].doc;
  const allNodes = getJS(doc, [...path, 'children']);
  if (!Array.isArray(allNodes) || allNodes.length !== N) return null;
  const allRatio = Array.isArray(lca.node.ratio) && lca.node.ratio.length === N ? plain(lca.node.ratio) : Array(N).fill(1);
  const i0 = range ? range.i0 : 0;
  const i1 = range ? range.i1 : N - 1;
  if (i1 - i0 < 1) return null;
  const ok = ['split', 'ratio', 'children', 'gap', 'id', 'split_below'];
  const plainSplit = (nd) => nd && typeof nd === 'object' && nd.split === P && Array.isArray(nd.children) && !Object.entries(nd).some(([x, v]) => v != null && !ok.includes(x));
  // 列の中身を、同じ向きの入れ子を開いて 1 列に並べる（比率は、この列の比率 1 あたりの長さで直す）
  const flat = (nd, b, g0) => {
    const sb = slide.boxes.filter((x) => x.parent === b.path);
    if (sb.length !== nd.children.length) return null;
    const sr = Array.isArray(nd.ratio) && nd.ratio.length === sb.length ? nd.ratio : Array(sb.length).fill(1);
    let k = null;
    sb.forEach((x, j) => {
      if (k == null && typeof sr[j] === 'number' && sr[j] > 0) k = L(x) / sr[j];
    });
    const out = [];
    for (let j = 0; j < sb.length; j++) {
      const c = nd.children[j];
      if (plainSplit(c) && Math.abs(toUnit(c.gap ?? 0, unit) - g0) <= 1e-6) {
        const inner = flat(c, sb[j], g0);
        if (!inner) return null;
        for (const e of inner) out.push({ ...e, ratio: typeof e.ratio === 'string' ? e.ratio : k ? round4(L(e.box) / k) : `${round4(L(e.box))}${unit}` });
      } else out.push({ node: c, box: sb[j], ratio: sr[j] });
    }
    return out;
  };
  let gap0 = null;
  const cols = [];
  for (let i = i0; i <= i1; i++) {
    const nd = allNodes[i];
    if (!plainSplit(nd)) return null;
    const g = toUnit(nd.gap ?? 0, unit);
    if (gap0 == null) gap0 = g;
    if (Math.abs(g - gap0) > 1e-6) return null;
    const f = flat(nd, allKids[i], g);
    if (!f) return null;
    // 選んだ範囲の上端・下端で分かれているところ
    const a = f.findIndex((e) => Math.abs(pos(e.box) - top) <= tol);
    const z = f.findIndex((e) => Math.abs(pos(e.box) + L(e.box) - bot) <= tol);
    if (a < 0 || z < a) return null;
    cols.push([f.slice(0, a), f.slice(a, z + 1), f.slice(z + 1)]);
  }
  // どの列も、上・下の組があるか無いかがそろっていること
  for (const g of [0, 2]) if (new Set(cols.map((c) => c[g].length > 0)).size > 1) return null;
  const len = (es) => es.reduce((s2, e) => s2 + L(e.box), 0) + gap0 * Math.max(0, es.length - 1);
  const group = (es) => (es.length === 1 ? es[0].node : { split: P, ratio: es.map((e) => e.ratio), ...(gap0 ? { gap: `${round4(gap0)}${unit}` } : {}), children: es.map((e) => e.node) });
  const bands = [0, 1, 2].filter((g) => cols[0][g].length > 0);
  if (bands.length < 2) return null;
  const colRatio = allRatio.slice(i0, i1 + 1);
  const content = {
    split: P,
    ratio: bands.map((g) => round4(len(cols[0][g]))),
    ...(gap0 ? { gap: `${round4(gap0)}${unit}` } : {}),
    children: bands.map((g) => ({
      split: D,
      ratio: colRatio,
      ...(lca.node.gap != null ? { gap: lca.node.gap } : {}),
      children: cols.map((c) => group(c[g])),
    })),
  };
  if (range && (i0 > 0 || i1 < N - 1)) {
    const LD = (b) => (D === 'rows' ? b.rect.h : b.rect.w);
    const part = allRatio.slice(i0, i1 + 1);
    const gapD = toUnit(lca.node.gap ?? 0, unit);
    const merged = part.every((x) => typeof x === 'number')
      ? round4(part.reduce((s2, x) => s2 + x, 0))
      : `${round4(allKids.slice(i0, i1 + 1).reduce((s2, b) => s2 + LD(b), 0) + gapD * (i1 - i0))}${unit}`;
    const children = [...allNodes.slice(0, i0), content, ...allNodes.slice(i1 + 1)];
    const ratio = [...allRatio.slice(0, i0), merged, ...allRatio.slice(i1 + 1)];
    keepOneFlexible(ratio, i0);
    setProp(doc, path, 'children', children);
    setProp(doc, path, 'ratio', ratio);
  } else {
    const cur = getJS(doc, path) || {};
    const keep = Object.fromEntries(Object.entries(cur).filter(([x]) => !CONTENT_KEYS.includes(x) && x !== 'gap'));
    replaceNode(doc, path, { ...keep, ...content });
  }
  return fileChanged(file);
}

// 選んだ範囲がそのままでは扱えないとき、並びを組み替えてから、同じ範囲を選び直して fn をやり直す
// 分割 lca の部分のうち、lca と同じ向きの分割（名前・余白・背景などの付いていないもの）を開き、その中身を lca の部分として 1 段に並べる。
// 見た目（各ボックスの位置と大きさ）は変えない。比率は、lca の比率 1 あたりの長さで直す（比率の部分が無ければ長さで書く）。開くものが無ければ null
function flattenSameDir(lca) {
  if (!lca || lca.kind !== 'split' || !lca.src) return null;
  const D = lca.node.split;
  const L = (b) => (D === 'rows' ? b.rect.h : b.rect.w);
  const unit = S.layout.unit;
  const slide = curSlide();
  const kids = slide.boxes.filter((b) => b.parent === lca.path);
  const N = kids.length;
  const { file, path, mode } = lca.src;
  const doc = S.files[file].doc;
  const written = mode === 'direct' ? getJS(doc, [...path, 'children']) : null;
  const nodes = Array.isArray(written) && written.length === N ? written : plain(lca.node.children || []);
  if (nodes.length !== N) return null;
  const ratio = Array.isArray(lca.node.ratio) && lca.node.ratio.length === N ? plain(lca.node.ratio) : Array(N).fill(1);
  const gap0 = toUnit(lca.node.gap ?? 0, unit);
  let k = null;
  kids.forEach((b, i) => {
    if (k == null && typeof ratio[i] === 'number' && ratio[i] > 0) k = L(b) / ratio[i];
  });
  const ok = ['split', 'ratio', 'children', 'gap', 'split_below'];
  const conv = (b) => (k ? round4(L(b) / k) : `${round2(L(b))}${unit}`);
  const list = [];
  let opened = false;
  for (let i = 0; i < N; i++) {
    const nd = nodes[i];
    const subs = slide.boxes.filter((b) => b.parent === kids[i].path);
    const plainSame = nd && typeof nd === 'object' && nd.split === D && Array.isArray(nd.children) && nd.children.length === subs.length
      && !Object.entries(nd).some(([x, v]) => v != null && !ok.includes(x)) && Math.abs(toUnit(nd.gap ?? 0, unit) - gap0) <= 1e-6;
    if (!plainSame) {
      list.push({ node: nd, ratio: ratio[i] });
      continue;
    }
    opened = true;
    const sr = Array.isArray(nd.ratio) && nd.ratio.length === subs.length ? nd.ratio : Array(subs.length).fill(1);
    subs.forEach((b, j) => list.push({ node: nd.children[j], ratio: typeof sr[j] === 'string' ? sr[j] : conv(b) }));
  }
  if (!opened) return null;
  return writeEntries(lca, list);
}

export function retryAfterTranspose(lca, fn) {
  const r = selectionRect();
  // 全部の部分を組み替えられなければ、選んだ範囲にかかる部分だけを組み替える。
  // それもできなければ、選んだ範囲の上端と下端で、各列を「上・選んだ段・下」に分けて組み替える
  const hit = r && lca ? curSlide().boxes.filter((b) => b.parent === lca.path).map((b, i) => (overlaps(b.rect, r) ? i : -1)).filter((i) => i >= 0) : [];
  const rng = hit.length >= 2 ? { i0: hit[0], i1: hit[hit.length - 1] } : null;
  const done = transposeSplit(lca) || (rng ? transposeSplit(lca, rng) : null) || (rng ? bandSplit(lca, r, rng) : null);
  if (!done) {
    // 組み替えられないとき：同じ向きの分割が入れ子になっていれば（上下に分けた中をさらに上下に分けたなど）、
    // 1 段に平らにしてから（見た目は変わらない）、もう一度組み替える。⌘Z 1 回で全部戻る
    const fl = r ? flattenSameDir(lca) : null;
    if (!fl) return null;
    return fl.then(() => {
      const e = 0.02;
      const inside = curSlide().boxes.filter((b) => isLeaf(b) && b.rect.x >= r.x - e && b.rect.y >= r.y - e && b.rect.x + b.rect.w <= r.x + r.w + e && b.rect.y + b.rect.h <= r.y + r.h + e);
      setSel(inside.map((b) => b.path));
      S.mergeHist = true;
      const again = retryAfterTranspose(findBox(lca.path), fn);
      if (!again) S.mergeHist = false;
      return again || status('この範囲は、まとめられません。', true);
    });
  }
  return done.then(() => {
    const e = 0.02; // 組み替えで長さを丸めた分のずれを許す（transposeSplit の判定と同じ）
    const inside = curSlide().boxes.filter((b) => isLeaf(b) && b.rect.x >= r.x - e && b.rect.y >= r.y - e && b.rect.x + b.rect.w <= r.x + r.w + e && b.rect.y + b.rect.h <= r.y + r.h + e);
    setSel(inside.map((b) => b.path));
    applyView();
    renderProps();
    return fn();
  });
}

// ---- 複製して追加
// 中身の無いボックス（空き）か
function isEmptyNode(n) {
  if (n == null) return true;
  if (typeof n !== 'object' || Array.isArray(n)) return false;
  return !['text', 'image', 'split', 'grid', 'children', 'items'].some((k) => n[k] != null);
}

// 選んだ範囲が、上下の並びの中の「横いっぱいの行」になっているかを調べ、複製の段取りを返す。
// 複製した行の分だけ下のボックスを下にずらし、その分は、下のほうの空きのボックスを縮めて埋める。
// 空きが足りない（スライドからはみ出す）ときや、行全体を選んでいないときは null
// 選んだボックスが、上下の並びの中の「横いっぱいの行」になっているとき、その上下の並びを返す
function rowSplitOf(boxes, selSet) {
  const slide = curSlide();
  const full = (b) => slide.boxes.filter((x) => isLeaf(x) && within(x, b)).every((l) => selSet.has(l.path));
  const isRows = (b) => b && b.kind === 'split' && b.node?.split === 'rows' && b.src;
  const a = boxes.length === 1 ? boxes[0] : commonAncestor(boxes);
  if (!a) return null;
  if (isRows(a) && !full(a)) return a;
  let x = a;
  for (;;) {
    if (!full(x) || !x.parent) return null;
    const p = findBox(x.parent);
    if (isRows(p)) return p;
    x = p;
  }
}

// ⌘ドラッグで行を入れ替える段取り：選んだ行（横いっぱい）と、その上下の並びの部分の一覧
export function rowSwapPlan() {
  const sel = S.sel || [];
  if (!sel.length) return null;
  const boxes = sel.map(findBox).filter(Boolean);
  const selSet = new Set(sel);
  const R = rowSplitOf(boxes, selSet);
  if (!R) return null;
  const r = splitEntries(R, selSet);
  return r ? { R, r } : null;
}

// 選んだ行と、t を含む行を入れ替える（行の高さも一緒に動く）
export function swapRows(plan, t) {
  const { R, r } = plan;
  const { entries, i0, i1 } = r;
  const j = entries.findIndex((e) => e.box && within(t, e.box));
  if (j < 0) return status('この行とは入れ替えられません（同じ上下の並びの中の行に落としてください）。', true);
  if (j >= i0 && j <= i1) return;
  const block = entries.slice(i0, i1 + 1);
  const list = j > i1
    ? [...entries.slice(0, i0), entries[j], ...entries.slice(i1 + 1, j), ...block, ...entries.slice(j + 1)]
    : [...entries.slice(0, j), ...block, ...entries.slice(j + 1, i0), entries[j], ...entries.slice(i1 + 1)];
  return writeEntries(R, list).then(() => status('行を入れ替えました'));
}

// ドラッグ中、落とす先の行を示す
export function rowDropTarget(plan, t) {
  if (!t) return null;
  const e = plan.r.entries.find((x) => x.box && within(t, x.box));
  if (!e) return null;
  const k = plan.r.entries.indexOf(e);
  return k >= plan.r.i0 && k <= plan.r.i1 ? null : e.box;
}

export function dupPlan() {
  const sel = S.sel || [];
  const slide = curSlide();
  if (!sel.length || !slide) return null;
  const boxes = sel.map(findBox).filter(Boolean);
  if (!boxes.length) return null;
  const selSet = new Set(sel);
  const full = (b) => slide.boxes.filter((x) => isLeaf(x) && within(x, b)).every((l) => selSet.has(l.path));
  const isRows = (b) => b && b.kind === 'split' && b.node?.split === 'rows' && b.src;
  const R = rowSplitOf(boxes, selSet);
  // 空きが足りなければ、外側の上下の並びでも探す
  for (let anc = R; isRows(anc); anc = anc.parent ? findBox(anc.parent) : null) {
    const r = splitEntries(anc, selSet);
    if (!r) break;
    const part = r.entries.slice(r.i0, r.i1 + 1);
    const D = part.reduce((s2, e) => s2 + e.len, 0) + r.gap * part.length;
    const room = r.entries.slice(r.i1 + 1).filter((e) => isEmptyNode(e.node)).reduce((s2, e) => s2 + e.len, 0);
    if (D <= room + 1e-6) return { anc, r, D };
  }
  return partDupPlan(boxes, selSet);
}

// 行の一部（左右に並ぶうちのいくつか）を選んだとき：選んだボックスを、同じ横の位置・幅・高さで、すぐ下に新しい行として足す。
// 新しい行の、選んでいない場所は空きにする。足した高さの分は、下のほうの空きを縮めて埋める（外側の上下の並びでも探す）
function partDupPlan(boxes, selSet) {
  const slide = curSlide();
  const u = selectionUnit();
  if (!u) return null;
  const target = u.kind === 'range' ? u.lca : u.box;
  if (!target?.src) return null;
  const unit = S.layout.unit;
  const sr = selectionRect();
  const D = sr.h;
  const kidsOf = (b) => slide.boxes.filter((x) => x.parent === b.path);
  const leavesOf = (b) => slide.boxes.filter((x) => isLeaf(x) && within(x, b)).map((x) => x.path);
  const copyOf = (b) => {
    let n = writtenNode(b);
    if (typeof n === 'string') n = { text: n };
    return stripIds(n);
  };
  // 左右の余白だけを残す（上下の余白は、新しい行の高さに入れない）
  const sidePad = (b) => {
    const p = parseBox(b.node?.padding, unit);
    return p.l || p.r ? { padding: [0, round4(p.r), 0, round4(p.l)] } : {};
  };
  // b の中の、選んだ所だけを写した形（左右の並びは、ほかを空きにして位置と幅を保つ。上下の並びは、選んだ所を含む部分だけを残す）
  const skel = (b) => {
    if (b.path === target.path) {
      if (u.kind === 'node') return copyOf(b);
      const ks = kidsOf(b);
      const n = b.node;
      return {
        split: n.split,
        ...(Array.isArray(n.ratio) && n.ratio.length === ks.length ? { ratio: plain(n.ratio) } : {}),
        ...(n.gap != null ? { gap: n.gap } : {}),
        ...sidePad(b),
        children: ks.map((k, i) => (i >= u.i0 && i <= u.i1 ? copyOf(k) : {})),
      };
    }
    if (b.kind !== 'split') return null;
    const ks = kidsOf(b);
    const c = ks.find((k) => within(target, k));
    if (!c) return null;
    const inner = skel(c);
    if (!inner) return null;
    const n = b.node;
    if (n.split === 'rows') {
      const pad = sidePad(b);
      return pad.padding ? { split: 'rows', ...pad, children: [inner] } : inner;
    }
    return {
      split: 'cols',
      ...(Array.isArray(n.ratio) && n.ratio.length === ks.length ? { ratio: plain(n.ratio) } : {}),
      ...(n.gap != null ? { gap: n.gap } : {}),
      ...sidePad(b),
      children: ks.map((k) => (k === c ? inner : {})),
    };
  };
  // 選んだ所を含む上下の並びを、内側から外側へ。下に十分な空きがあるところに足す
  for (let anc = target.parent ? findBox(target.parent) : null; anc; anc = anc.parent ? findBox(anc.parent) : null) {
    if (anc.kind !== 'split' || anc.node?.split !== 'rows' || !anc.src) continue;
    const E = kidsOf(anc).find((k) => within(target, k));
    if (!E) continue;
    const r = splitEntries(anc, new Set(leavesOf(E)));
    if (!r) continue;
    const room = r.entries.slice(r.i1 + 1).filter((e) => isEmptyNode(e.node)).reduce((s2, e) => s2 + e.len, 0);
    if (D + r.gap > room + 1e-6) continue;
    const node = skel(E);
    if (!node) return null;
    return { anc, r, D: D + r.gap, copies: [{ node, ratio: `${round4(D)}${unit}`, len: D }] };
  }
  return null;
}

export function duplicateRow() {
  const plan = dupPlan();
  if (!plan) return status('複製できません（下の空きが足りません）。', true);
  const { anc, r, D } = plan;
  const { entries, i0, i1, gap, k, u } = r;
  // 複製は、元と同じ長さに固定する（中の名前は外す）
  const copies = plan.copies || entries.slice(i0, i1 + 1).map((e) => ({ node: stripIds(structuredClone(e.node ?? {})), ratio: `${round2(e.len)}${u}`, len: e.len }));
  const after = entries.slice(i1 + 1).map((e) => ({ ...e }));
  // 下のほうの空きから縮める
  let need = D;
  for (let j = after.length - 1; j >= 0 && need > 1e-6; j--) {
    const e = after[j];
    if (!isEmptyNode(e.node)) continue;
    if (e.len <= need + 1e-6) {
      need -= e.len + gap;
      e.drop = true;
      continue;
    }
    if (typeof e.ratio === 'string' || !k) e.ratio = `${round2(e.len - need)}${u}`;
    else e.ratio = round4(e.ratio - need / k);
    need = 0;
  }
  const list = [...entries.slice(0, i1 + 1), ...copies, ...after.filter((e) => !e.drop)];
  return writeEntries(anc, list).then(() => status('複製して追加しました'));
}

// 並びを分割 lca に書き戻す。1 つだけになったら、分割をやめてその 1 つを lca の位置に置く
export function writeEntries(lca, list) {
  const { file, path, mode } = lca.src;
  const doc = S.files[file].doc;
  if (list.length === 1) {
    let child = list[0].node;
    if (typeof child === 'string') child = { text: child };
    child = structuredClone(child || {});
    const cur = getJS(doc, path) || {};
    // 外側の枠に余白が残っていて、残す中身に余白が無ければ、外側の余白を引き継ぐ（見た目を変えないため）
    if (cur && cur.padding != null && child.padding == null) child.padding = cur.padding;
    if (mode === 'direct') {
      const keep = frameOf(cur);
      replaceNode(doc, path, inFrame(child, keep));
    } else {
      // テンプレートの値を打ち消すため、使わない種類の中身は null にする
      for (const x of CONTENT_KEYS) setProp(doc, path, x, x in child ? child[x] : null);
      for (const [x, v] of Object.entries(child)) if (!CONTENT_KEYS.includes(x) && !FRAME_KEYS.includes(x)) setProp(doc, path, x, v);
    }
  } else {
    setProp(doc, path, 'children', list.map((e) => e.node));
    setProp(doc, path, 'ratio', list.map((e) => e.ratio));
  }
  setSel([]);
  return fileChanged(file);
}

// 分割 lca の中の選んだ範囲を消し、消した場所を、すぐ下（右）のボックスが伸びて埋める（いちばん下なら、すぐ上が伸びる）。
// ほかのボックスの大きさは変えない
function removeInSplit(lca, selSet) {
  const r = splitEntries(lca, selSet);
  if (!r) {
    const again = retryAfterTranspose(lca, () => {
      S.confirmed = true;
      try {
        return removeSelection();
      } finally {
        S.confirmed = false;
      }
    });
    return again || status('この範囲は削除できません。', true);
  }
  // 消す範囲が組（同じ向きの分割）のいちばん下・右で、その組の外側に、見た目ですぐ下・右のボックスがあるときは、
  // 外側の並びで扱い、そのボックスを伸ばす（例：タイトルの下に分けた空きを消すと、さらに下のボックスが上に伸びる）
  const { entries, i0, i1, gap, k, u } = r;
  const rest = entries.filter((_, i) => i < i0 || i > i1);
  if (!rest.length) return status('全部は削除できません。1 つ以上残してください', true);
  if (i1 + 1 >= entries.length) {
    // 外側へたどり、同じ向きの並びで、すぐ下（右）にボックスがあるところを探す。
    // 見つかったら、消した分だけ途中の枠を縮め、そのボックスを伸ばす（途中の枠に余白などが付いていてもよい）
    const dir = lca.node.split;
    const chain = [];
    let a = lca;
    let found = null;
    while (a.parent) {
      const q = findBox(a.parent);
      if (!q || q.kind !== 'split' || q.node.split !== dir || !q.src) break;
      const sibs = curSlide().boxes.filter((b) => b.parent === q.path);
      const ia = sibs.findIndex((b) => b.path === a.path);
      chain.push({ q, sibs, ia });
      if (ia + 1 < sibs.length) {
        found = true;
        break;
      }
      a = q;
    }
    if (found) {
      const removed = entries.slice(i0, i1 + 1);
      const freed = removed.reduce((x, e) => x + e.len, 0) + gap * removed.length;
      const files = new Set();
      chain.forEach(({ q, sibs, ia }, level) => {
        const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
        const n = sibs.length;
        const ratio = Array.isArray(q.node.ratio) && q.node.ratio.length === n ? plain(q.node.ratio) : Array(n).fill(1);
        let kq = null;
        sibs.forEach((b, i) => {
          if (kq == null && typeof ratio[i] === 'number' && ratio[i] > 0) kq = L(b) / ratio[i];
        });
        const change = (i, delta) => {
          if (typeof ratio[i] === 'string' || !kq) ratio[i] = `${round2(L(sibs[i]) + delta)}${u}`;
          else ratio[i] = round4(ratio[i] + delta / kq);
        };
        change(ia, -freed);
        if (level === chain.length - 1) change(ia + 1, freed);
        setProp(S.files[q.src.file].doc, q.src.path, 'ratio', ratio);
        files.add(q.src.file);
      });
      // 消した範囲の中の部分は、比率をそのまま残す（枠が縮んだ分だけ、ちょうど収まる）
      const list = rest.map((e) => ({ ...e }));
      for (const f of files) if (f !== lca.src.file) fileChanged(f);
      return writeEntries(lca, list);
    }
  }
  const j = i1 + 1 < entries.length ? i1 + 1 : i0 - 1;
  const nb = { ...entries[j] };
  const removed = entries.slice(i0, i1 + 1);
  const freed = removed.reduce((a, e) => a + e.len, 0) + gap * removed.length;
  if (typeof nb.ratio === 'number' && k) {
    // 比率 1 あたりの長さ（k）を変えずに、空いた長さの分だけ比率を足す
    const fixedLen = removed.filter((e) => typeof e.ratio === 'string').reduce((a, e) => a + e.len, 0);
    const num = removed.filter((e) => typeof e.ratio === 'number').reduce((a, e) => a + e.ratio, 0);
    nb.ratio = round4(nb.ratio + num + (fixedLen + gap * removed.length) / k);
  } else {
    nb.ratio = `${round2(nb.len + freed)}${u}`;
  }
  const list = entries.map((e, i) => (i === j ? nb : e)).filter((_, i) => i < i0 || i > i1);
  return writeEntries(lca, list);
}

function removeBox(box) {
  if (!canRemove(box)) return;
  if (box.free) return removeFree(box);
  if (hasContent(box) && !confirm('このボックスと中身を消しますか？')) return;
  const parent = findBox(box.parent);
  if (parent.kind === 'split') return removeInSplit(parent, new Set(curSlide().boxes.filter((b) => isLeaf(b) && within(b, box)).map((b) => b.path)));
  const sibs = curSlide().boxes.filter((b) => b.parent === parent.path);
  const i = sibs.findIndex((b) => b.path === box.path);
  return removeFromParent(parent, [i]);
}

// 選択中のボックスを消す（ドラッグで複数選んだときも）
export function removeSelection() {
  const u = selectionUnit();
  if (!u) return;
  if ((S.sel || []).length < 2) {
    if (!canRemove(u.box)) return status('このボックスは削除できません（スライド全体のボックスは消せません）', true);
    return removeBox(u.box);
  }
  const lca = u.kind === 'range' ? u.lca : u.box;
  const boxes = (S.sel || []).map(findBox).filter(Boolean);
  if (boxes.some(hasContent) && !S.confirmed && !confirm('選んだボックスと中身を消しますか？')) return;
  const sel = new Set(S.sel);
  // 分割の中身を全部選んだときは、その分割ごと消す
  const all = curSlide().boxes.filter((b) => isLeaf(b) && within(b, lca)).every((l) => sel.has(l.path));
  if (all && canRemove(lca)) {
    const parent = findBox(lca.parent);
    if (parent.kind === 'split') return removeInSplit(parent, sel);
    const sibs = curSlide().boxes.filter((b) => b.parent === parent.path);
    return removeFromParent(parent, [sibs.findIndex((b) => b.path === lca.path)]);
  }
  if (lca.kind === 'split' && lca.src) return removeInSplit(lca, sel);
  return status('この範囲は削除できません。', true);
}

// ドラッグで選んだ範囲を 1 つのボックスにまとめる。選んでいないボックスは、そのまま残す。
// 内容は、選んだ中でいちばん上か左にある、内容のあるボックスのものを使う（ほかの内容は確かめずに消す。⌘Z で戻せる）
export function mergeSelection() {
  const u = selectionUnit();
  if (!u || (S.sel || []).length < 2) return;
  const slide = curSlide();
  const order = (b) => slide.boxes.indexOf(b);
  const leaves = (S.sel || []).map(findBox).filter(Boolean).sort((a, b) => order(a) - order(b));
  const filled = leaves.filter((b) => b.kind === 'image' || b.kind === 'text');
  let node = filled.length ? writtenNode(filled[0]) : S.bgEdit && leaves.length ? writtenNode(leaves[0]) : {};
  if (typeof node === 'string') node = { text: node };
  delete node.id;
  const lca = u.kind === 'range' ? u.lca : u.box;
  if (!lca.src) return status('このボックスは、まとめられません。', true);
  if (lca.kind === 'split') {
    const r = splitEntries(lca, new Set(S.sel));
    if (!r) {
      const again = retryAfterTranspose(lca, () => {
        S.confirmed = true;
        try {
          return mergeSelection();
        } finally {
          S.confirmed = false;
        }
      });
      return again || status('この範囲は、まとめられません。', true);
    }
    const { entries, i0, i1, gap, u: unit } = r;
    const part = entries.slice(i0, i1 + 1);
    const ratio = part.every((e) => typeof e.ratio === 'number')
      ? round4(part.reduce((a, e) => a + e.ratio, 0))
      : `${round2(part.reduce((a, e) => a + e.len, 0) + gap * (part.length - 1))}${unit}`;
    const list = [...entries.slice(0, i0), { node, ratio }, ...entries.slice(i1 + 1)];
    return writeEntries(lca, list).then(() => status('まとめました'));
  }
  // 格子：全部のセルを選んだときだけ、1 つにまとめる
  const kids = slide.boxes.filter((b) => b.parent === lca.path);
  if (!kids.every((kb) => within(kb, lca) && slide.boxes.filter((b) => isLeaf(b) && within(b, kb)).every((l) => S.sel.includes(l.path)))) {
    return status('格子の一部のセルは、まとめられません。', true);
  }
  return writeEntries(lca, [{ node }]).then(() => status('まとめました'));
}

// 分割・格子 parent の idx 番目の部分を消す。分割の中が 1 つだけ残ったら、分割をやめて外側の位置に置く
export function removeFromParent(parent, idx) {
  const listKey = parent.kind === 'split' ? 'children' : 'items';
  const { file, path, mode } = parent.src;
  const doc = S.files[file].doc;
  const pn = parent.node || {};
  const sibs = curSlide().boxes.filter((b) => b.parent === parent.path);
  // 書いてあるとおりの中身を使う（use でテンプレートを呼んでいる枠を、展開した形で書き直さない）
  const written = mode === 'direct' ? getJS(doc, [...path, listKey]) : null;
  const all = Array.isArray(written) && written.length === sibs.length ? written : plain(pn[listKey] || []);
  const drop = new Set(idx);
  const list = all.filter((_, k) => !drop.has(k));
  const ratio0 = Array.isArray(pn.ratio) && pn.ratio.length === sibs.length ? pn.ratio : null;
  const ratio = ratio0 ? ratio0.filter((_, k) => !drop.has(k)) : null;
  if (!list.length) return status('全部は削除できません。1 つ以上残してください', true);

  if (parent.kind === 'split' && list.length === 1) {
    // 残った 1 つを外側の位置に戻す（外側の名前・背景・枠線は残す）
    let child = list[0];
    if (typeof child === 'string') child = { text: child };
    child = child || {};
    if (mode === 'direct') {
      const cur = getJS(doc, path) || {};
      const keep = frameOf(cur);
      replaceNode(doc, path, inFrame(child, keep));
    } else {
      // テンプレートの値を打ち消すため、使わない種類の中身は null にする
      for (const k of CONTENT_KEYS) setProp(doc, path, k, k in child ? child[k] : null);
      for (const [k, v] of Object.entries(child)) if (!CONTENT_KEYS.includes(k) && !FRAME_KEYS.includes(k)) setProp(doc, path, k, v);
    }
  } else {
    setProp(doc, path, listKey, list);
    if (ratio) {
      keepOneFlexible(ratio, 0);
      setProp(doc, path, 'ratio', ratio);
    }
  }
  setSel([]);
  return fileChanged(file);
}


// split の子の数・grid のセルの数を変える
export function setChildCount(box, listKey, n) {
  const { file, path, mode } = box.src;
  const doc = S.files[file].doc;
  const node = box.node;
  n = Math.max(1, Math.min(60, n | 0));
  const seq = doc.getIn([...path, listKey], true);
  if (mode === 'direct' && YAML.isSeq(seq)) {
    while (seq.items.length < n) seq.add(doc.createNode({}));
    while (seq.items.length > n) seq.items.pop();
  } else {
    const arr = plain(node[listKey] || []).slice(0, n);
    while (arr.length < n) arr.push({});
    setProp(doc, path, listKey, arr);
  }
  if (listKey === 'children' && Array.isArray(node.ratio)) {
    const ratio = node.ratio.slice(0, n);
    while (ratio.length < n) ratio.push(1);
    setProp(doc, path, 'ratio', ratio);
  }
  return fileChanged(file);
}


// ---------------------------------------------------------------- 分割（マス目）
// 分割ボタンを押すと、下にマス目を出す。マウスを乗せた範囲の「行 × 列」に分ける（PowerPoint の表の挿入と同じ）
const SPLIT_MAX = { rows: 8, cols: 10 };
export function closeSplitGrid() {
  const pop = $('#split-grid');
  if (pop) pop.hidden = true;
}
// at：マス目を開く場所のもと（この四角の下に出す。渡さなければ上の帯のボタン）
export function openSplitGrid(at = null) {
  let pop = $('#split-grid');
  if (pop && !pop.hidden) return (pop.hidden = true);
  const box = S.selected ? findBox(S.selected) : null;
  if (!box || !box.src) return;
  if (!pop) {
    pop = h('div', 'split-grid');
    pop.id = 'split-grid';
    document.body.append(pop);
    // 外側を押したら閉じる（プレビューの中で押したときは、ここに届かないので、preview.js から閉じる）
    document.addEventListener('mousedown', (e) => {
      if (!e.target.closest?.('#split-grid, #btn-split')) closeSplitGrid();
    }, true);
  }
  pop.innerHTML = '';
  const label = h('div', 'split-label', '分割');
  const grid = h('div', 'split-cells');
  grid.style.gridTemplateColumns = `repeat(${SPLIT_MAX.cols}, 18px)`;
  const cells = [];
  const show = (r, c) => {
    label.textContent = r && c ? `${r} 行 × ${c} 列` : '分割';
    for (const x of cells) x.el.classList.toggle('on', x.r <= r && x.c <= c);
  };
  for (let r = 1; r <= SPLIT_MAX.rows; r++) {
    for (let c = 1; c <= SPLIT_MAX.cols; c++) {
      const cell = h('span', 'split-cell');
      cell.onmouseenter = () => show(r, c);
      cell.onmousedown = (e) => {
        e.preventDefault();
        pop.hidden = true;
        if (r * c > 1) splitGrid(findBox(S.selected) || box, r, c);
      };
      cells.push({ el: cell, r, c });
      grid.append(cell);
    }
  }
  grid.onmouseleave = () => show(0, 0);
  pop.append(label, grid);
  const b = at || $('#btn-split').getBoundingClientRect();
  pop.hidden = false;
  // 画面の右・下に入らなければ、入る所までずらす（下は、もとの四角の上に出す）
  const M = 8;
  const y = b.bottom + 4 + pop.offsetHeight > innerHeight - M ? b.top - 4 - pop.offsetHeight : b.bottom + 4;
  pop.style.left = `${Math.round(Math.max(M, Math.min(innerWidth - M - pop.offsetWidth, b.left)))}px`;
  pop.style.top = `${Math.round(Math.max(M, y))}px`;
}

// r 行 × c 列に分ける。1 行か 1 列なら、その向きだけに分ける。両方なら、上下に r 段に分け、各段を左右に c 個に分ける
function splitGrid(box, r, c) {
  if (!box?.src) return;
  setSel([]);
  if (r === 1) return splitBox(box, 'cols', c);
  if (c === 1) return splitBox(box, 'rows', r);
  return splitBox(box, 'rows', r, c);
}

