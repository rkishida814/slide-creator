// 編集履歴（undo/redo）・分割・統合・行複製・削除・マス目分割
import { hasObjects } from '../src/core/objects.js';
import { toUnit, parseBox, backgroundPadding } from '../src/core/units.js';
import { regroup, swapTargets } from '../src/core/regroup.js';
import { parse, stringify, setProp, replaceNode, getJS, YAML } from './edit.js';
import { S, findBox, freeOnly, status, curSlide, $, h, isPageFree } from './state.js';
import { saveLastUse, writePrefs } from './editor-prefs.js';
import { rebuild } from './loader.js';
import { setSel, applyView, isLeaf, selectionRect } from './preview.js';
import { removeFree } from './canvas-ops.js';
import { noteUse } from './last-style.js';
import { withoutWholeMarks } from './align.js';
import { renderProps, keepOneFlexible, commonAncestor, writtenNode, stripIds } from './props.js';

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
    const ok = (p) => findBox(p) && (!freeOnly() || isPageFree(findBox(p)));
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
    return status('これ以上元に戻せません');
  }
  S.autoFitTried?.clear(); // 戻したあとに同じ操作をし直したときも、高さを合わせ直す
  S.histNav = true;
  S.pendingFit = null;
  restoreHistory(S.histI - 1).then(() => status('元に戻しました')).finally(() => (S.undoing = false));
}

export function redo() {
  if (!S.hist || S.histI >= S.hist.length - 1) {
    S.undoing = false;
    return status('これ以上やり直せません');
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
  if (['align', 'valign', 'background'].includes(key) || (Array.isArray(key) && key[0] === 'font')) return editMany(box, [[key, value]]);
  const { file, path } = box.src;
  try {
    setProp(S.files[file].doc, path, key, value);
  } catch (e) {
    return status(`変更できません: ${e.message}`, true);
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
    for (const x of ['image_rotate', 'image_flip', 'crop_rotate', 'image_cutout', 'image_align', 'image_valign', 'image_keep_box', 'image_marks']) if (n0[x] != null && !pairs.some(([k]) => k === x)) pairs = [...pairs, [x, undefined]];
  }
  // トリミングを外したら、その中の回転も外す（全体のままでは欠けが出る）
  if (n0.crop_rotate != null && pairs.some(([k, v]) => k === 'crop' && v === undefined) && !pairs.some(([k]) => k === 'crop_rotate')) pairs = [...pairs, ['crop_rotate', undefined]];
  pairs = withoutWholeMarks(n0.text, withBgPad(box, withImageAlign(box, pairs)));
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

export const CONTENT_KEYS = ['split', 'children', 'ratio', 'grid', 'items', 'image', 'image_rotate', 'image_flip', 'crop', 'crop_rotate', 'image_cutout', 'image_align', 'image_valign', 'image_keep_box', 'image_marks', 'objects', 'objects_ratio', 'scalebar', 'text'];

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

// ---- 見えているボックスの位置だけで決める操作（統合・削除・複製・行の入れ替え・コピー・貼り付け）。決まりは SPEC.md、計算は src/core/regroup.js
const REGROUP_NG = {
  frame: '選択範囲が、背景・枠線のある枠またはテンプレートの境界をまたいでいるため、実行できません。',
  rect: '選択したボックスが 1 つの長方形になっていないため、実行できません。',
  shape: '操作後の配置を縦横の分割で表せないため、実行できません。',
  all: 'すべてのボックスは削除できません。1 つ以上残してください',
  none: '空きの下に移動対象のボックスがないため、削除しても変化しません。',
  room: '複製できません（下の空きが不足しています）。',
  row: '左右の端が揃う行にドロップしてください。',
  fill: '他の箇所で使用中の、テンプレートのボックスが削除されるため、実行できません。',
};
// 中身 node の中の名前（id）
function idsIn(node, out = new Set()) {
  for (const c of [...(node?.children || []), ...(node?.items || [])]) {
    if (c && typeof c === 'object') {
      if (c.id != null) out.add(String(c.id));
      idsIn(c, out);
    }
  }
  return out;
}
// 組み直すと無くなる名前
const lostIds = (scope, content) => {
  const now = idsIn(content);
  return [...idsIn(scope.node)].filter((id) => !now.has(id));
};
// 名前 ids のどれかに、fill で中身を入れている所があるか
function filled(ids) {
  const walk = (n) => !!n && typeof n === 'object' && ((n.fill && ids.some((id) => n.fill[id] != null)) || Object.values(n).some(walk));
  return ids.length > 0 && Object.values(S.files).some((f) => f.doc && walk(f.doc.toJS()));
}
const padIn = (box) => {
  const p = box.node?.padding != null ? parseBox(box.node.padding, S.layout.unit) : { t: 0, r: 0, b: 0, l: 0 };
  return { x: box.rect.x + p.l, y: box.rect.y + p.t, w: box.rect.w - p.l - p.r, h: box.rect.h - p.t - p.b };
};
// 枠 box の中身として YAML に書いてあるもの（並びが画面と合うときだけ）。テンプレートを使うスライドの側に書くときは、展開した中身
function writtenKids(box, n) {
  const key = box.kind === 'split' ? 'children' : 'items';
  const { file, path, mode } = box.src;
  const own = mode === 'direct' || mode === 'shared' ? getJS(S.files[file].doc, path) : null;
  const list = own && typeof own === 'object' && own.use == null && Array.isArray(own[key]) ? own[key] : mode === 'direct' ? null : plain(box.node?.[key] || []);
  return Array.isArray(list) && list.length === n ? list : null;
}
// 枠 top を、regroup に渡す木にする
function boxTree(top) {
  const byParent = new Map();
  for (const b of curSlide().boxes) {
    if (b.free || !b.parent) continue;
    if (!byParent.has(b.parent)) byParent.set(b.parent, []);
    byParent.get(b.parent).push(b);
  }
  const tree = (b, written) => {
    const look = b.node && typeof b.node === 'object' ? plain(b.node) : {};
    const empty = (b.kind === 'empty' || (b.kind === 'text' && !String(look.text ?? '').trim() && !look.icon && !hasObjects(look))) && look.background == null && look.border == null;
    const t = { key: b.path, rect: b.rect, inner: b.rect, node: written, look, empty, dir: null, kids: null };
    const subs = byParent.get(b.path) || [];
    if (!subs.length) return t;
    const key = b.kind === 'split' ? 'children' : 'items';
    // テンプレートを呼ぶ枠の中は、書き込み先が違うので開かない
    const list = b === top ? writtenKids(b, subs.length) : written && typeof written === 'object' && written.use == null && Array.isArray(written[key]) && written[key].length === subs.length ? written[key] : null;
    t.kids = subs.map((c, i) => tree(c, list ? list[i] : plain(c.node)));
    if (!list) return t;
    t.dir = b.kind === 'grid' ? 'grid' : look.split;
    t.fixed = Array.isArray(look.ratio) ? look.ratio.map((x) => typeof x === 'string') : [];
    t.inner = padIn(b);
    return t;
  };
  return tree(top, null);
}
const leavesIn = (box) => curSlide().boxes.filter((b) => isLeaf(b) && !b.free && within(b, box));
const allSelected = (box) => leavesIn(box).every((l) => S.sel.includes(l.path));
// 選んだボックスを全部含む、いちばん内側の枠（1 つだけなら、そのボックス）
function selAncestor() {
  const boxes = (S.sel || []).map(findBox).filter(Boolean);
  if (!boxes.length || boxes.some((b) => b.free)) return null;
  return boxes.length === 1 ? boxes[0] : commonAncestor(boxes);
}
// 操作で組み直す枠。選んだボックスを含み、背景・枠線・余白の付いた枠と、テンプレートの境目を越えない、いちばん外側の枠
function opScope() {
  let b = selAncestor();
  if (!b) return null;
  while (b && (isLeaf(b) || allSelected(b))) {
    if (!b.parent) return b.src && !isLeaf(b) ? b : null;
    b = findBox(b.parent);
  }
  if (!b?.src) return null;
  for (;;) {
    const n = b.node || {};
    if (!b.parent || n.background != null || n.border != null || n.padding != null) return b;
    const p = findBox(b.parent);
    if (!p?.src || p.src.mode !== b.src.mode || p.src.file !== b.src.file || !writtenKids(p, curSlide().boxes.filter((x) => x.parent === p.path).length)) return b;
    b = p;
  }
}
// 枠 scope の中を、操作 op のとおりに組み直した中身。できなければ { reason }
// まず丸めの誤差だけを許し、だめなら、画面で見分けのつかないずれ（幅の 0.5% まで）も、そろっているとみなす
const tolerances = () => {
  const W = S.layout.width || 0;
  return [Math.max(0.005, W * 0.0005), W * 0.002, W * 0.005];
};
function plan(scope, op) {
  const tree = boxTree(scope);
  if (!tree.dir) return { reason: 'frame' };
  let got = null;
  for (const tol of tolerances()) {
    got = regroup(tree, new Set(S.sel), op, { unit: S.layout.unit, tol });
    if (got.content) break;
  }
  // 型の定義を書き換えるとき：ほかのスライドが使っている名前は無くせない
  if (got.content && scope.src.mode === 'shared' && filled(lostIds(scope, got.content))) return { reason: 'fill' };
  return got;
}
// 組み直した中身を書き込む
function writeContent(scope, content) {
  const { file, path, mode } = scope.src;
  const doc = S.files[file].doc;
  const { padding: add, ...body } = content;
  const extra = {};
  if (add) {
    const p = scope.node?.padding != null ? parseBox(scope.node.padding, S.layout.unit) : { t: 0, r: 0, b: 0, l: 0 };
    extra.padding = [p.t, p.r, p.b, p.l].map((v, i) => round4(v + add[i]));
  }
  if (mode === 'direct') {
    const cur = getJS(doc, path) || {};
    const keep = Object.fromEntries(Object.entries(cur).filter(([x]) => !CONTENT_KEYS.includes(x) && x !== 'gap'));
    replaceNode(doc, path, { ...keep, ...extra, ...body });
  } else {
    // テンプレートの値を打ち消すため、使わない種類の中身は null にする
    for (const x of CONTENT_KEYS) setProp(doc, path, x, x in body ? body[x] : null);
    if (body.gap != null || scope.node?.gap != null) setProp(doc, path, 'gap', body.gap ?? 0);
    if (extra.padding) setProp(doc, path, 'padding', extra.padding);
  }
  dropFill(scope, lostIds(scope, content));
  setSel([]);
  return fileChanged(file);
}
// テンプレートを使うスライドの側を書き換えたとき、無くなった名前の fill を消す（残すと、型に無い名前として読めなくなる）
function dropFill(scope, ids) {
  const { file, path, mode } = scope.src;
  if (!ids.length || (mode !== 'override' && mode !== 'fill')) return;
  const use = mode === 'fill' ? path.slice(0, path.lastIndexOf('fill')) : path;
  const doc = S.files[file].doc;
  for (const id of ids) if (doc.hasIn([...use, 'fill', id])) doc.deleteIn([...use, 'fill', id]);
}
// 操作を行う。できないときは理由を表示して null を返す
function runOp(scope, op) {
  const got = scope ? plan(scope, op) : { reason: 'all' };
  if (got.content) return writeContent(scope, got.content);
  status(REGROUP_NG[got.reason], true);
  return null;
}

// 選んだ範囲を 1 つの組にまとめてから（見た目は変えない）、同じ範囲を選び直して fn を呼ぶ
export function retryAfterTranspose(lca, fn) {
  const r = selectionRect();
  const done = lca?.src ? runOp(lca, { type: 'group' }) : null;
  if (!done) return Promise.resolve();
  return done.then(() => {
    const inside = curSlide().boxes.filter((b) => {
      const x = b.rect.x + b.rect.w / 2;
      const y = b.rect.y + b.rect.h / 2;
      return !b.free && isLeaf(b) && x > r.x + 1e-3 && x < r.x + r.w - 1e-3 && y > r.y + 1e-3 && y < r.y + r.h - 1e-3;
    });
    setSel(inside.map((b) => b.path));
    applyView();
    renderProps();
    return fn();
  });
}

// 選んだボックスが、枠 a をちょうど占めているか（余白や、使っていないマスがあれば、占めていない）
function fullySelected(a) {
  const r = selectionRect();
  return allSelected(a) && ['x', 'y', 'w', 'h'].every((k) => Math.abs(a.rect[k] - r[k]) <= tolerances()[0]);
}
// 選んだボックスだけを、並びと大きさごと取り出した中身（コピーのため）。できなければ、理由を表示して null
export function pickSelection() {
  const a = selAncestor();
  if (!a) return null;
  if (isLeaf(a) || fullySelected(a)) return writtenNode(a);
  const got = plan(a, { type: 'pick' });
  if (got.content) return got.content;
  status(REGROUP_NG[got.reason], true);
  return null;
}
// 選んだ範囲を、中身 node の 1 つのボックスに置き換える（ほかのボックスの位置と大きさは変えない）
export function replaceSelection(node) {
  const a = selAncestor();
  if (!a?.src) return null;
  if (fullySelected(a)) {
    const lost = lostIds(a, { children: [node] });
    if (a.src.mode === 'shared' && filled(lost)) return void status(REGROUP_NG.fill, true);
    dropFill(a, lost);
    return writeEntries(a, [{ node }]);
  }
  return runOp(a, { type: 'replace', node });
}

// ---- 行の入れ替え（複数選んだ中から ⌘ドラッグ）
// 段取り：選んだ範囲と左右の端がそろう行の一覧。無ければ null
export function rowSwapPlan() {
  const scope = opScope();
  if (!scope) return null;
  const tree = boxTree(scope);
  if (!tree.dir) return null;
  for (const tol of tolerances()) {
    const rows = swapTargets(tree, new Set(S.sel), { tol });
    if (rows.length) return { scope, rows };
  }
  return null;
}
// ボックス t を含む行
const rowAt = (p, t) => {
  if (!t || t.free) return null;
  const x = t.rect.x + t.rect.w / 2;
  const y = t.rect.y + t.rect.h / 2;
  return p.rows.find(({ rect: q }) => x > q.x && x < q.x + q.w && y > q.y && y < q.y + q.h) || null;
};
export function swapRows(p, t) {
  if (t && S.sel.includes(t.path)) return;
  const row = rowAt(p, t);
  if (!row) return status(REGROUP_NG.row, true);
  return runOp(p.scope, { type: 'swap', rect: row.rect })?.then(() => status('行を入れ替えました'));
}
// ドラッグ中、落とす先の行を示す
export function rowDropTarget(p, t) {
  return rowAt(p, t);
}

// ---- 複製して追加
// 複製したあとの中身。できなければ null。ボタンを押せるかを描き直すたびに調べるので、同じ選択なら覚えておいたものを使う
let dupCache = null;
export function dupPlan() {
  const key = (S.sel || []).join('\n');
  if (!key || !curSlide() || S.layer === 'bg') return null;
  if (dupCache && dupCache.layout === S.layout && dupCache.slide === S.slideId && dupCache.key === key) return dupCache.plan;
  const scope = opScope();
  const got = scope ? plan(scope, { type: 'copy', clean: stripIds }) : null;
  dupCache = { layout: S.layout, slide: S.slideId, key, plan: got?.content ? { scope, content: got.content } : null };
  return dupCache.plan;
}
export function duplicateRow() {
  const p = dupPlan();
  if (!p) return status(REGROUP_NG.room, true);
  return writeContent(p.scope, p.content).then(() => status('複製して追加しました'));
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

// 選択中のボックスを消し、真下のボックスを、大きさを変えずに上へ詰める（SPEC.md の「削除」）
export function removeSelection() {
  const boxes = (S.sel || []).map(findBox).filter(Boolean);
  if (!boxes.length || (boxes.length > 1 && boxes.some((b) => b.free))) return;
  if (boxes.length === 1) {
    if (!canRemove(boxes[0])) return status('このボックスは削除できません（スライド全体のボックスは対象外です）', true);
    if (boxes[0].free) return removeFree(boxes[0]);
  }
  const scope = opScope();
  // できないときは、確認を出す前に理由を表示する
  const got = scope ? plan(scope, { type: 'remove' }) : { reason: 'all' };
  if (!got.content) return status(REGROUP_NG[got.reason], true);
  if (boxes.some(hasContent) && !confirm(boxes.length > 1 ? '選択したボックスと内容を削除しますか？' : 'このボックスと内容を削除しますか？')) return;
  return writeContent(scope, got.content);
}

// 選んだ範囲を 1 つのボックスにまとめる（SPEC.md の「統合」）。
// 内容は、選んだ中でいちばん上（同じ高さなら左）にある、内容のあるボックスのものを使う（ほかの内容は確かめずに消す。⌘Z で戻せる）
export function mergeSelection() {
  const lca = selAncestor();
  if (!lca || (S.sel || []).length < 2) return;
  if (!lca.src) return status('このボックスは統合できません。', true);
  const leaves = S.sel.map(findBox).filter(Boolean);
  const filled = leaves.filter((b) => b.kind === 'image' || (b.kind === 'text' && String(b.node?.text ?? (typeof b.node === 'string' ? b.node : '')).trim()));
  const from = filled.length ? filled : S.bgEdit ? leaves : [];
  let node = {};
  if (from.length) {
    const e = (S.layout.width || 0) * 0.005; // 画面で見分けのつかないずれは、同じ高さとみなす
    const top = Math.min(...from.map((b) => b.rect.y));
    const box = from.filter((b) => b.rect.y <= top + e).sort((a, b) => a.rect.x - b.rect.x)[0];
    node = writtenNode(box);
    if (typeof node === 'string') node = { text: node };
    // 間の枠から受け継いでいた文字などの設定を、書いて残す
    for (const k of ['align', 'valign', 'fit', 'font', 'line_height', 'para_space']) {
      const v = box.inherited?.[k];
      if (v == null || JSON.stringify(v) === JSON.stringify(lca.style?.[k])) continue;
      if (k === 'font') node.font = { ...plain(v), ...(node.font || {}) };
      else if (node[k] == null) node[k] = plain(v);
    }
    delete node.id;
  }
  return replaceSelection(node)?.then(() => status('統合しました'));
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
  if (!list.length) return status('すべてのボックスは削除できません。1 つ以上残してください', true);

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

