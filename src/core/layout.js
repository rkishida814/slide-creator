// 配置の計算。layout.yaml（テンプレート展開済み）を受け取り、各ノードの枠と、
// 描く要素（rect / image / text）の絶対座標をキャンバスの単位で返す。
// ファイルやブラウザに依存しない（ブラウザ版でもそのまま使う）。
import { spinOf, covers, subCrop } from './spin.js';
import { assertUnit, toUnit, convert, parseBox, defaultPadding, imagePadding, graphOut, isBgTree, imageAdjOf, imageTurnOf, backgroundPadding } from './units.js';
import { cutMarksOf } from './cutout.js';
import { barPx, sbStyle, fmtLen, sbNatXY } from './scalebar.js';
import { absNode, hasObjects, objectFrame } from './objects.js';
import { paragraphs, parseRich } from './richtext.js';
import { ptsBounds, shapeGeom, shapePts } from './linegeom.js';

// 親から子へ引き継ぐ設定
const INHERIT = ['align', 'valign', 'fit', 'font', 'line_height', 'para_space'];
const H_ALIGN = ['left', 'center', 'right'];
const V_ALIGN = ['top', 'middle', 'bottom'];
const FITS = ['contain', 'cover', 'stretch'];

export function nodeKind(node) {
  if (node == null) return 'empty';
  if (typeof node === 'string') return 'text';
  if (node.split) return 'split';
  if (node.grid) return 'grid';
  if (node.image != null) return 'image';
  if (node.text != null || hasObjects(node)) return 'text';
  return 'empty';
}

/**
 * @param {object} doc  展開済みの文書
 * @param {object} env  { imageSize(src) => {w,h} | null }
 */
export function layoutDoc(doc, env) {
  if (!doc || !doc.canvas) throw new Error('canvas がありません');
  const unit = assertUnit(doc.canvas.unit || 'cm');
  const W = toUnit(doc.canvas.width, unit);
  const H = toUnit(doc.canvas.height, unit);
  if (!(W > 0 && H > 0)) throw new Error('canvas の width / height が不正です');
  const minDpi = doc.check?.min_dpi ?? 150;
  const issues = [];
  // PowerPoint のスライドは 1 辺 56 インチ（142.24 cm）まで
  const maxIn = 56;
  for (const [name, v] of [['幅', W], ['高さ', H]]) {
    const inch = v / { in: 1, cm: 2.54, mm: 25.4, pt: 72, px: 96 }[unit];
    if (inch > maxIn) issues.push({ level: 'warn', path: 'canvas', msg: `${name} ${(inch * 2.54).toFixed(1)} cm は、PowerPoint のスライドの上限 142.24 cm を超える。PPTX は PowerPoint で正しく開けないおそれがある（PDF にはエクスポートできる）` });
  }
  const slides = (doc.slides || []).map((slide, i) => {
    const id = slide.id || `s${i + 1}`;
    const ctx = { unit, minDpi, env, boxes: [], bgBoxes: {}, elements: [], borders: [], objects: [], issues: [], ids: new Set(), slideId: id };
    const inh = pickInherit(doc.defaults || {}, {});
    pushBackground(slide.background ?? doc.background, { x: 0, y: 0, w: W, h: H }, id, ctx);
    walk(slide.root, { x: 0, y: 0, w: W, h: H }, inh, `${id}`, ctx, 0, null);
    flushBorders(ctx);
    for (const o of ctx.objects) layoutObjects(o, inh, ctx);
    // 自由な位置の要素は、分割の木の上に重ねる（後に書いたものほど上）
    (slide.free || []).forEach((f, k) => layoutFree(f, k, inh, ctx));
    return { id, rect: { x: 0, y: 0, w: W, h: H }, boxes: ctx.boxes, bgBoxes: ctx.bgBoxes, elements: ctx.elements, issues: ctx.issues };
  });
  const ids = slides.map((s) => s.id);
  const dup = ids.filter((x, i) => ids.indexOf(x) !== i);
  if (dup.length) throw new Error(`スライドの id が重複: ${dup.join(', ')}`);
  return { unit, width: W, height: H, font: doc.defaults?.font, slides, issues };
}

// 自由な位置の要素。テキストボックス {x, y, w, h, text, …}（ふつうのボックスと同じ設定が書ける）と、
// 線 {arrow: [x1, y1, x2, y2, …]（2 点以上の点の列）, curve: true（点を通る曲線）, width（pt）, color,
//      head: end | start | both | none（none は直線）, head_size: sm | med | lg（矢じりの大きさ。PowerPoint の小・中・大）,
//      dash: 点線の間隔（pt。書かなければ実線）, glow}
export const ARROW_DEFAULT = { width: 3, color: '#000000', head: 'end', head_size: 'med' };
export const lineKindOf = (f) => (f?.curve ? 'curve' : (f?.head ?? ARROW_DEFAULT.head) === 'none' ? 'line' : 'arrow');
export const LINE_LABEL = { arrow: '矢印', line: '直線', curve: '曲線' };
// 図形 {shape: rect | arrow（ブロック矢印）, x, y, w, h, rotate, fill: 塗りの色（書かなければ塗らない）, border: { width, color, dash },
//      dir: right | left | up | down（ブロック矢印の向き）, head: 矢じりの長さ, shaft: 軸の幅}。文字・画像は入らない
export const SHAPE_LABEL = { arrow: 'ブロック矢印', rect: '四角' };
export const SHAPE_FILL = '#4472C4'; // 初めて描く図形の塗り
// ボックスの中身に重ねた要素（objects）。スライドの上の位置に直して、自由な位置の要素と同じに描く。
// ボックスには in（元のボックスのパス）と frame（割合の基準）を付ける
function layoutObjects({ node, rect, path, src }, inh, ctx) {
  const disp = ctx.elements.find((e) => e.type === 'image' && e.path === path && !e.background && !e.icon)?.rect;
  const frame = objectFrame(disp, rect, node.objects_ratio);
  node.objects.forEach((o, k) => {
    if (!o || typeof o !== 'object') return;
    const n0 = ctx.boxes.length;
    const f = absNode(o, frame);
    if (src) f.__src = { file: src.file, path: [...src.path, 'objects', k], mode: src.mode };
    layoutFree(f, k, inh, ctx, f.id ? `${ctx.slideId}/${f.id}` : `${path}/obj${k}`);
    if (ctx.boxes[n0]) Object.assign(ctx.boxes[n0], { in: path, frame });
  });
}
function layoutFree(f, k, inh, ctx, path = f.id ? `${ctx.slideId}/${f.id}` : `${ctx.slideId}/free${k}`) {
  const u = ctx.unit;
  if (f.arrow != null) {
    const a = Array.isArray(f.arrow) ? f.arrow.map((v) => toUnit(v, u)) : [];
    if (a.length < 4 || a.length % 2 || a.some((v) => !Number.isFinite(v))) {
      ctx.issues.push({ level: 'error', path, msg: 'arrow は [x1, y1, x2, y2, …]（始点から終点までの点）' });
      return;
    }
    const pts = [];
    for (let i = 0; i < a.length; i += 2) pts.push([a[i], a[i + 1]]);
    const curve = !!f.curve && pts.length > 2;
    const [x1, y1] = pts[0];
    const [x2, y2] = pts[pts.length - 1];
    const width = Number(f.width ?? ARROW_DEFAULT.width);
    const head = ['end', 'both', 'none', 'start'].includes(f.head) ? f.head : ARROW_DEFAULT.head;
    const headSize = ['sm', 'med', 'lg'].includes(f.head_size) ? f.head_size : ARROW_DEFAULT.head_size;
    const g = f.glow ? (f.glow === true ? {} : f.glow) : null;
    const glow = g ? { color: g.color ?? '#ffff00', size: Number(g.size ?? 6), opacity: Number(g.opacity ?? 1) } : null;
    // 選ぶための範囲（線の太さと矢じりの分だけ広げる）と、描く範囲（光彩の分も広げる）
    const m = convert(width * (headSize === 'lg' ? 3 : 2), 'pt', u);
    const mg = m + (glow ? convert(glow.size * 1.5, 'pt', u) : 0);
    const B = ptsBounds(pts, curve);
    const bb = (e) => ({ x: B.x - e, y: B.y - e, w: B.w + 2 * e, h: B.h + 2 * e });
    const box = { path, id: f.id || null, kind: 'arrow', line: lineKindOf(f), rect: bb(m), depth: 1, parent: null, src: f.__src || null, template: null, free: true };
    Object.defineProperties(box, { node: { value: f }, inherited: { value: inh }, style: { value: inh } });
    ctx.boxes.push(box);
    ctx.elements.push({ type: 'arrow', path, rect: bb(mg), pts, curve, x1, y1, x2, y2, width, wu: convert(width, 'pt', u), dash: dashOf(f.dash), dashU: convert(dashOf(f.dash) || 0, 'pt', u), color: f.color ?? ARROW_DEFAULT.color, head, headSize, glow, glowU: glow ? convert(glow.size, 'pt', u) : 0 });
    return;
  }
  const rect = { x: toUnit(f.x ?? 0, u), y: toUnit(f.y ?? 0, u), w: toUnit(f.w ?? 5, u), h: toUnit(f.h ?? 2, u) };
  if (f.shape != null) {
    if (!Object.hasOwn(SHAPE_LABEL, f.shape)) return void ctx.issues.push({ level: 'error', path, msg: `shape は rect か arrow（"${f.shape}"）` });
    if (!(rect.w > 0 && rect.h > 0)) return void ctx.issues.push({ level: 'error', path, msg: '図形の w・h は 0 より大きくする' });
    const len = (v) => (v == null ? NaN : toUnit(v, u));
    const geom = shapeGeom(f.shape, f.dir, rect, len(f.head), len(f.shaft));
    const deg = Number(f.rotate) || 0;
    const box = { path, id: f.id || null, kind: 'shape', geom, rect, depth: 1, parent: null, src: f.__src || null, template: null, free: true, ...(deg ? { rotate: deg } : {}) };
    Object.defineProperties(box, { node: { value: f }, inherited: { value: inh }, style: { value: inh } });
    ctx.boxes.push(box);
    const bd = borderEl(f.border, rect, path, 'box', ctx);
    const el = { type: 'shape', path, rect, geom, pts: shapePts(rect, geom), fill: f.fill && f.fill !== 'none' ? f.fill : null, border: bd?.border ?? null, wu: bd?.wu ?? 0, dashU: bd?.dashU ?? 0, ...shapeGlow(f.glow, ctx) };
    if (deg) Object.assign(el, { rot: deg, rotC: { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 } });
    ctx.elements.push(el);
    return;
  }
  const n0 = ctx.boxes.length;
  const e0 = ctx.elements.length;
  walk(f, rect, inh, path, ctx, 1, null);
  flushBorders(ctx);
  if (ctx.boxes[n0]) ctx.boxes[n0].free = true;
  // rotate（度、時計回り）：ボックスの真ん中を中心に、中の要素（文字・背景・画像）をまとめて回す
  const rot = Number(f.rotate) || 0;
  if (rot && ctx.boxes[n0]) {
    const C = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
    ctx.boxes[n0].rotate = rot;
    for (const e of ctx.elements.slice(e0)) {
      e.rot = rot;
      e.rotC = C;
    }
  }
}

// 点線の間隔（pt）。書いていない・0 以下は実線（null）
export const dashOf = (v) => (Number(v) > 0 ? Number(v) : null);
// 枠線（border・image_border）。r の端を中心に、太さの半分ずつ内と外に広がる。太さが 0 なら無し
// 図形・画像上の四角の光彩（書かない項目は、白・6 pt・不透明）。無ければ {}
function shapeGlow(v, ctx) {
  if (!v) return {};
  const g = v === true ? {} : v;
  const size = Number(g.size ?? 6);
  return size > 0 ? { glow: { color: g.color ?? '#ffffff', size, opacity: Number(g.opacity ?? 1) }, glowU: convert(size, 'pt', ctx.unit) } : {};
}
function borderEl(b, r, path, of, ctx) {
  if (!b || typeof b !== 'object') return null;
  const width = Number(b.width ?? 1);
  if (!(width > 0) || !(r.w > 0 && r.h > 0)) return null;
  const dash = dashOf(b.dash);
  return { type: 'rect', path, rect: r, fill: null, of, border: { color: b.color ?? '#000000', width, dash }, wu: convert(width, 'pt', ctx.unit), dashU: dash ? convert(dash, 'pt', ctx.unit) : 0 };
}
// 枠線は、隣のボックスの画像・背景に外側の半分が隠れないように、木を描き終えてから上に重ねる
function flushBorders(ctx) {
  ctx.elements.push(...ctx.borders);
  ctx.borders.length = 0;
}

function pickInherit(node, base) {
  const out = { ...base };
  for (const k of INHERIT) {
    if (node[k] == null) continue;
    out[k] = k === 'font' ? { ...(base.font || {}), ...node.font } : node[k];
  }
  return out;
}

function walk(node, rect, inherited, autoPath, ctx, depth, parent) {
  const kind = nodeKind(node);
  if (typeof node === 'string') node = { text: node };
  node = node || {};
  const path = node.id ? `${ctx.slideId}/${node.id}` : autoPath;
  if (node.id) {
    if (ctx.ids.has(node.id)) ctx.issues.push({ level: 'error', path, msg: `id "${node.id}" が同じスライド内で重複` });
    ctx.ids.add(node.id);
  }
  const box = { path, id: node.id || null, kind, rect, depth, parent, src: node.__src || null, template: node.__template || null };
  ctx.boxes.push(box);

  const style = pickInherit(node, inherited);
  // 画面の設定欄で使う（JSON には出さない）
  Object.defineProperties(box, { node: { value: node }, inherited: { value: inherited }, style: { value: style } });
  // 背景を分けた木の中は、決まった余白を付けない（隙間なく敷く）
  const pad = parseBox(node.padding ?? (ctx.bg ? null : defaultPadding(kind)), ctx.unit);
  const inner = { x: rect.x + pad.l, y: rect.y + pad.t, w: rect.w - pad.l - pad.r, h: rect.h - pad.t - pad.b };
  // background_inset: true なら、背景と枠線も余白の分だけ内側に縮める。
  // 背景を分けた木の中の枠は、余白を書けば、いつもその分だけ背景を内側に縮める
  const bgRect = (node.background_inset || ctx.bg) && inner.w > 0 && inner.h > 0 ? inner : rect;
  // background_padding を書けば、背景だけはその分だけ内側に縮める（枠線は変えない）
  let fillRect = bgRect;
  if (!ctx.bg && node.background != null && node.background_padding != null) {
    const bp = backgroundPadding(node, kind, ctx.unit, node.fit || style.fit);
    fillRect = { x: rect.x + bp.l, y: rect.y + bp.t, w: rect.w - bp.l - bp.r, h: rect.h - bp.t - bp.b };
  }
  if (!(fillRect.w > 0 && fillRect.h > 0)) ctx.issues.push({ level: 'warn', path, msg: '背景の余白が大きすぎて、背景の領域がない' });
  else if (isBgTree(node.background)) layoutBgTree(node.background, fillRect, path, ctx);
  else pushBackground(node.background, fillRect, path, ctx);
  const bd = borderEl(node.border, bgRect, path, 'box', ctx);
  if (bd) (ctx.bg ? ctx.elements : ctx.borders).push(bd); // 背景を分けた木の枠線は、中身の下に描く
  if (inner.w <= 0 || inner.h <= 0) {
    // 文字・画像・空のボックス：余白が入りきらない向きは、余白が無いものとして中身を置く。
    // 中身を置かないと、文字を書く欄もできず、小さく置いたテキストボックスに入力できない
    const leaf = (kind === 'text' || kind === 'image' || kind === 'empty') && !ctx.bg && rect.w > 0 && rect.h > 0;
    if (!leaf) {
      ctx.issues.push({ level: 'error', path, msg: 'padding が大きすぎて中身の領域がない' });
      return;
    }
    if (kind === 'text' && hasBoxText(node)) ctx.issues.push({ level: 'warn', path, msg: 'padding がボックスに入りきらないので、収まらない方向の余白を省略して文字を配置しました' });
    if (inner.w <= 0) Object.assign(inner, { x: rect.x, w: rect.w });
    if (inner.h <= 0) Object.assign(inner, { y: rect.y, h: rect.h });
  }

  if (kind === 'split') return layoutSplit(node, inner, style, path, ctx, depth);
  if (kind === 'grid') return layoutGrid(node, inner, style, path, ctx, depth);
  // 画像は文字の裏に置く（画像と文字を 1 つのボックスに入れられる）。
  // 文字の無いボックス（空き・画像だけ）にも、空の文字の要素を置く（画面で、クリックしてそのまま書き込むため）
  // 画像は、文字の余白（padding）とは別の、画像の余白（image_padding）の内側に置く
  if (kind === 'image') {
    const ip = parseBox(imagePadding(node, node.fit || style.fit), ctx.unit);
    const go = graphOut(node, ip, ctx.unit); // グラフの軸を外側へ動かした分、図を余白の中へ広げる
    ip.l -= go.l;
    ip.b -= go.b;
    const ir = { x: rect.x + ip.l, y: rect.y + ip.t, w: rect.w - ip.l - ip.r, h: rect.h - ip.t - ip.b };
    if (ir.w > 0 && ir.h > 0) layoutImage(node, ir, style, path, ctx);
    else ctx.issues.push({ level: 'error', path, msg: 'image_padding が大きすぎて画像の領域がない' });
  }
  if (hasObjects(node) && !ctx.bg && kind !== 'split' && kind !== 'grid') ctx.objects.push({ node, rect, path, src: box.src });
  if (kind === 'text' || kind === 'image' || kind === 'empty') {
    if (ctx.bg && node.text == null) return; // 背景を分けた木の枠には置かない
    return layoutText(node.text == null ? { ...node, text: '' } : node, inner, style, path, ctx);
  }
}

// split: rows（上下に並べる）/ cols（左右に並べる）。
// ratio の数値は比率、"3cm" のような長さは固定長。
function layoutSplit(node, rect, style, path, ctx, depth) {
  const dir = node.split;
  if (dir !== 'rows' && dir !== 'cols') {
    ctx.issues.push({ level: 'error', path, msg: `split は rows か cols（"${dir}"）` });
    return;
  }
  const children = node.children || [];
  const n = children.length;
  if (!n) return;
  const ratio = node.ratio || children.map(() => 1);
  if (ratio.length !== n) {
    ctx.issues.push({ level: 'error', path, msg: `ratio の数（${ratio.length}）と children の数（${n}）が違う` });
    return;
  }
  const total = dir === 'rows' ? rect.h : rect.w;
  const gap = toUnit(node.gap ?? 0, ctx.unit);
  let free = total - gap * (n - 1);
  let sumRatio = 0;
  const fixed = ratio.map((r) => (typeof r === 'number' ? null : toUnit(r, ctx.unit)));
  fixed.forEach((f, i) => (f == null ? (sumRatio += ratio[i]) : (free -= f)));
  // 固定長の合計が領域を超えるときは、固定長を同じ割合で縮めて領域に収める（はみ出して隣の枠に重なることを起こさない）。
  // 比率で決めた部分は 0 になる
  let scale = 1;
  if (free < -1e-9) {
    const sumFixed = fixed.reduce((a, f) => a + (f ?? 0), 0);
    const room = Math.max(0, total - gap * (n - 1));
    scale = sumFixed > 0 ? room / sumFixed : 0;
    // over・dir：足りない長さと向き（編集画面が、外側を伸ばして直すのに使う）
    ctx.issues.push({ level: 'warn', path, over: -free, dir, msg: '固定長と gap の合計が領域を超えるため、固定長を同じ比率で縮小しました' });
  }
  let pos = dir === 'rows' ? rect.y : rect.x;
  children.forEach((child, i) => {
    const len = fixed[i] != null ? fixed[i] * scale : sumRatio > 0 ? (Math.max(free, 0) * ratio[i]) / sumRatio : 0;
    const r = dir === 'rows' ? { x: rect.x, y: pos, w: rect.w, h: len } : { x: pos, y: rect.y, w: len, h: rect.h };
    walk(child, r, style, `${path}.${i}`, ctx, depth + 1, path);
    pos += len + gap;
  });
}

// grid: rows × cols の同じ大きさのセル。items は行ごと（order: col なら列ごと）に詰める。
function layoutGrid(node, rect, style, path, ctx, depth) {
  const g = node.grid;
  const rows = g.rows || 1;
  const cols = g.cols || 1;
  const gapv = g.gap ?? node.gap ?? 0;
  const [rg, cg] = Array.isArray(gapv) ? gapv.map((v) => toUnit(v, ctx.unit)) : [toUnit(gapv, ctx.unit), toUnit(gapv, ctx.unit)];
  const items = node.items || [];
  if (items.length > rows * cols) {
    ctx.issues.push({ level: 'warn', path, msg: `items が ${items.length} 個あり、セル ${rows * cols} 個を超えた分は配置されません` });
  }
  const cw = (rect.w - cg * (cols - 1)) / cols;
  const ch = (rect.h - rg * (rows - 1)) / rows;
  const byCol = g.order === 'col';
  for (let k = 0; k < Math.min(items.length, rows * cols); k++) {
    const r = byCol ? k % rows : Math.floor(k / cols);
    const c = byCol ? Math.floor(k / rows) : k % cols;
    const cell = { x: rect.x + c * (cw + cg), y: rect.y + r * (ch + rg), w: cw, h: ch };
    walk(items[k], cell, style, `${path}.${k}`, ctx, depth + 1, path);
  }
}

// 揃え方の既定値。画像だけのボックスは中央、文字のあるボックス（文字の裏に画像を置いたものも）は左上。
// 揃え方の設定は、ボックスの文字と画像の両方に効くので、文字のあるボックスでは画像も文字と同じ既定にする
export function hasBoxText(node) {
  return typeof node?.text === 'string' && node.text.replace(/<[^>]*>/g, '').replace(/\u200b/g, '').trim() !== '';
}
export function alignDefault(kind, node, key) {
  const imageOnly = kind === 'image' && !hasBoxText(node);
  if (key === 'align') return imageOnly ? 'center' : 'left';
  return imageOnly ? 'middle' : 'top';
}
// 設定欄に出す揃え方。画像だけのボックスで、画像だけの位置（image_align・image_valign）があれば、見えているとおりにそれを出す
export function alignNow(kind, node, inh, key) {
  const own = kind === 'image' && !hasBoxText(node) ? node?.[`image_${key}`] : null;
  return own ?? node?.[key] ?? inh?.[key] ?? alignDefault(kind, node, key);
}

function layoutImage(node, rect, style, path, ctx) {
  const src = node.image;
  const fit = node.fit || style.fit || 'contain';
  let align = style.align || alignDefault('image', node, 'align');
  let valign = style.valign || alignDefault('image', node, 'valign');
  // 画像の余白を、上と下（左と右）で違う値に書いたときは、揃え方を書いていなければ、余白の小さい側に寄せる
  // （上の余白を 0 にしたら、画像がボックスの上端に付く）。揃え方を書いていれば、それに従う
  // （中央に置いて生じた余りは、編集画面で薄い赤で示す）
  if (node.image_padding != null) {
    const ip = parseBox(node.image_padding, ctx.unit);
    if (node.valign == null && Math.abs(ip.t - ip.b) > 1e-6) valign = ip.t < ip.b ? 'top' : 'bottom';
    if (node.align == null && Math.abs(ip.l - ip.r) > 1e-6) align = ip.l < ip.r ? 'left' : 'right';
  }
  if (!FITS.includes(fit)) ctx.issues.push({ level: 'error', path, msg: `fit は ${FITS.join('/')}（"${fit}"）` });
  // 画像だけの位置（文字の位置は変えない）。トリミングで残した部分を、その場に残すために書く
  align = node.image_align ?? align;
  valign = node.image_valign ?? valign;
  checkAlign(align, valign, path, ctx);
  // 画像を引く鍵。ふつうは場所そのもの。ボックスごとに別の絵になるもの（グラフ）は、env.imageKey がボックスごとの鍵を返す
  const key = ctx.env.imageKey ? ctx.env.imageKey(src, path, node) : src;
  // 背景の削除：消した画像は画面（web）が作る。作れない所（コマンド）では、元の画像のまま描いて知らせる
  const cutout = !!cutMarksOf(node);
  if (cutout && !ctx.env.imageKey) ctx.issues.push({ level: 'warn', path, msg: `背景の削除（image_cutout）は、画面からのエクスポートのみ対応。元の画像のまま描画します: ${src}` });
  const nat = ctx.env.imageSize(key);
  if (!nat) {
    ctx.issues.push({ level: 'error', path, msg: `画像が読み込めない: ${src}` });
    ctx.elements.push({ type: 'missing', path, rect, src, key });
    return;
  }
  let [l, t, r, b] = node.crop || [0, 0, 1, 1];
  // トリミングの中の回転。回しているときは、crop が 0〜1 の外に出ていてもよい（spin.js）
  const spinErrs = [];
  const spin = spinOf(node, spinErrs);
  for (const m of spinErrs) ctx.issues.push({ level: 'error', path, msg: m });
  if (!(l < r && t < b && (spin || (0 <= l && r <= 1 && 0 <= t && b <= 1)))) {
    ctx.issues.push({ level: 'error', path, msg: `crop は [左, 上, 右, 下] の割合（0〜1、左<右、上<下）: ${JSON.stringify(node.crop)}` });
    [l, t, r, b] = [0, 0, 1, 1];
  }
  if (spin && !covers([l, t, r, b], nat, spin, 2e-4)) ctx.issues.push({ level: 'warn', path, msg: `画像を ${spin} 度回転すると、トリミングの枠に余白が生じます: ${src}` });
  const crop0 = [l, t, r, b];
  const srcW = (r - l) * nat.w; // 切り抜き後の画素数
  const srcH = (b - t) * nat.h;
  const imgAspect = srcW / srcH;
  const boxAspect = rect.w / rect.h;
  let disp = { ...rect };
  if (fit === 'contain') {
    if (imgAspect > boxAspect) disp.h = rect.w / imgAspect;
    else disp.w = rect.h * imgAspect;
    disp.x = rect.x + offset(rect.w - disp.w, align, H_ALIGN);
    disp.y = rect.y + offset(rect.h - disp.h, valign, V_ALIGN);
  } else if (fit === 'cover') {
    // 枠いっぱいに表示し、はみ出す分をさらに切り抜く（どちら側を残すかは align / valign）
    if (imgAspect > boxAspect) {
      const keep = (r - l) * (boxAspect / imgAspect);
      const cut = (r - l) - keep;
      l = l + offset(cut, align, H_ALIGN);
      r = l + keep;
    } else {
      const keep = (b - t) * (imgAspect / boxAspect);
      const cut = (b - t) - keep;
      t = t + offset(cut, valign, V_ALIGN);
      b = t + keep;
    }
  }
  const dispIn = disp.w / perInch(ctx.unit);
  const dpi = ((r - l) * nat.w) / dispIn;
  if (dpi < ctx.minDpi) {
    ctx.issues.push({ level: 'warn', path, msg: `画像の解像度が低い: ${Math.round(dpi)} dpi（基準 ${ctx.minDpi}）${src}` });
  }
  // 補正（明るさ・コントラスト・透明度）
  const adjErrs = [];
  const adj = imageAdjOf(node, adjErrs);
  const turn = imageTurnOf(node, adjErrs);
  for (const m of adjErrs) ctx.issues.push({ level: 'error', path, msg: m });
  ctx.elements.push({ type: 'image', path, src, key, rect: disp, cell: rect, fit, align, valign, crop: spin ? subCrop(crop0, [l, t, r, b], nat, spin) : [l, t, r, b], ...(spin ? { spin } : {}), natural: nat, dpi: Math.round(dpi), ...(adj ? { adj } : {}), ...(turn ? { turn } : {}), ...(cutout && ctx.env.imageKey ? { cutout } : {}) });
  const bd = ctx.bg ? null : borderEl(node.image_border, disp, path, 'image', ctx);
  if (bd) ctx.borders.push(bd);
  // 画像上の四角（image_marks）：元画像に対する割合の位置を、表示している画像の位置に直して描く。表示していない部分は切る
  (Array.isArray(node.image_marks) ? node.image_marks : []).forEach((m, i) => {
    const v = [m?.x, m?.y, m?.w, m?.h].map(Number);
    if (!v.every(Number.isFinite) || !(v[2] > 0 && v[3] > 0)) return void ctx.issues.push({ level: 'error', path, msg: 'image_marks は {x, y, w, h}（元画像に対する割合）' });
    const px = (u) => Math.min(disp.x + disp.w, Math.max(disp.x, disp.x + ((u - l) / (r - l)) * disp.w));
    const py = (u) => Math.min(disp.y + disp.h, Math.max(disp.y, disp.y + ((u - t) / (b - t)) * disp.h));
    const q = { x: px(v[0]), y: py(v[1]) };
    q.w = px(v[0] + v[2]) - q.x;
    q.h = py(v[1] + v[3]) - q.y;
    if (!(q.w > 0 && q.h > 0)) return;
    const geom = shapeGeom('rect', undefined, q, NaN, NaN);
    const be = borderEl(m.border, q, path, 'mark', ctx);
    ctx.elements.push({ type: 'shape', path, mark: i, rect: q, geom, pts: shapePts(q, geom), fill: m.fill && m.fill !== 'none' ? m.fill : null, border: be?.border ?? null, wu: be?.wu ?? 0, dashU: be?.dashU ?? 0, ...shapeGlow(m.glow, ctx) });
  });
  // スケールバー：元画像の画素の位置を、表示している画像の位置に直して描く
  const sb = node.scalebar;
  if (sb && typeof sb === 'object') {
    const px = barPx(sb);
    if (!px) {
      ctx.issues.push({ level: 'warn', path, msg: 'scalebar の長さが決まらない（較正の calib か、画素の px が要る）' });
      return;
    }
    const X = (u) => disp.x + ((u / nat.w - l) / (r - l)) * disp.w;
    const Y = (v) => disp.y + ((v / nat.h - t) / (b - t)) * disp.h;
    const st = sbStyle(sb);
    // 位置は、書いたトリミングの範囲（crop。収め方で切る前）の中の割合
    const sp = sbNatXY(sb, node.crop);
    const x0 = sp.x * nat.w;
    const y0 = sp.y * nat.h;
    const u = ctx.unit;
    const sizeU = convert(st.size, 'pt', u);
    const bx1 = X(x0);
    const bx2 = X(x0 + px);
    // 線が、表示している画像の外にあるバーは描かない（隣のボックスに重なり、マウスを乗せると印が出たり、書き出しに混ざったりするため）
    const ex = disp.w * 0.001;
    const ey = disp.h * 0.001;
    if (bx2 < disp.x - ex || bx1 > disp.x + disp.w + ex || Y(y0) < disp.y - ey || Y(y0) > disp.y + disp.h + ey) return;
    const wu = convert(st.width, 'pt', u);
    const label = st.hideText ? '' : (sb.len > 0 && sb.unit ? fmtLen(sb.len, sb.unit) : String(sb.label ?? ''));
    ctx.elements.push({
      type: 'scalebar', path, x1: bx1, x2: bx2, y: Y(y0),
      rect: label
        ? { x: bx1, y: Y(y0) - sizeU * 1.2 - convert(st.gap + st.width, 'pt', u), w: bx2 - bx1, h: sizeU * 1.2 + convert(st.gap + st.width * 1.5, 'pt', u) }
        : { x: bx1, y: Y(y0) - wu / 2, w: bx2 - bx1, h: wu },
      gapU: convert(st.gap, 'pt', u),
      dxU: convert(st.dx, 'pt', u),
      label,
      color: st.color, glow: st.glow, width: st.width, size: st.size, bold: st.bold,
      wu, sizeU, glowU: st.glow ? convert(st.glow.size, 'pt', u) : 0,
    });
  }
}

// 背景を分けた木。ボックスと同じ配置の計算で、背景だけを描く。
// 分けた枠は slide.bgBoxes[ボックスの path] に入れる（画面の「背景を編集」で選ぶ枠）。中身のボックスの一覧には入れない
function layoutBgTree(tree, rect, host, ctx) {
  const sub = { ...ctx, boxes: [], bg: true };
  walk(tree, rect, {}, `${host}/bg`, sub, 0, null);
  ctx.bgBoxes[host] = sub.boxes;
}

// 背景。色だけなら "#RRGGBB"。画像を使うときは
//   { image: 画像のファイル, mode: stretch | cover, color: 下地の色 }
//   mode: stretch（既定）… 縦横比を変えて、ボックスいっぱいに広げる
//         cover … 縦横比を保ってボックスいっぱいに広げ、はみ出しを中央から切る
//   cover 以外の mode は stretch として描く
function pushBackground(bg, rect, path, ctx) {
  if (!bg) return;
  if (typeof bg !== 'object') {
    ctx.elements.push({ type: 'rect', path, rect, fill: bg });
    return;
  }
  if (bg.color) ctx.elements.push({ type: 'rect', path, rect, fill: bg.color });
  if (!bg.image) return;
  const nat = ctx.env.imageSize(bg.image);
  if (!nat) {
    ctx.issues.push({ level: 'error', path, msg: `背景の画像が読み込めない: ${bg.image}` });
    return;
  }
  // 背景の画像のトリミング：crop: [左, 上, 右, 下]（元画像に対する割合）。残した範囲を、mode に従って広げる
  const c0 = Array.isArray(bg.crop) && bg.crop.length === 4 && bg.crop.every((v) => typeof v === 'number') ? bg.crop : [0, 0, 1, 1];
  const cw = c0[2] - c0[0];
  const ch = c0[3] - c0[1];
  if (!(cw > 0 && ch > 0)) {
    ctx.issues.push({ level: 'error', path, msg: `背景の crop の範囲がない: ${JSON.stringify(bg.crop)}` });
    return;
  }
  let crop = [...c0];
  if (bg.mode === 'cover') {
    // 枠いっぱいに広げ、はみ出しを中央から切る（トリミングで残した範囲の中で）
    const ia = (cw * nat.w) / (ch * nat.h);
    const ba = rect.w / rect.h;
    if (ia > ba) {
      const keep = ba / ia;
      crop = [c0[0] + (cw * (1 - keep)) / 2, c0[1], c0[0] + (cw * (1 + keep)) / 2, c0[3]];
    } else {
      const keep = ia / ba;
      crop = [c0[0], c0[1] + (ch * (1 - keep)) / 2, c0[2], c0[1] + (ch * (1 + keep)) / 2];
    }
  }
  const dpi = Math.min(((crop[2] - crop[0]) * nat.w) / (rect.w / perInch(ctx.unit)), ((crop[3] - crop[1]) * nat.h) / (rect.h / perInch(ctx.unit)));
  ctx.elements.push({ type: 'image', path, src: bg.image, rect, cell: rect, crop, natural: nat, dpi: Math.round(dpi), background: true });
}

// 全部の文字に、同じ大きさを文の中の印（<size N>）で付けてあれば、その大きさ（無ければ null）。
// 行の高さをこの大きさで決め、ボックス全体に同じ大きさを付けたときと、同じ高さに表示する
function wholeSize(text) {
  const runs = paragraphs(text).flatMap(parseRich).filter((g) => !g.br && g.text.replace(/\u200b/g, '').trim());
  const n = runs[0]?.size;
  return n > 0 && runs.every((g) => g.size === n) ? n : null;
}
function layoutText(node, rect, style, path, ctx) {
  const align = style.align || 'left';
  const valign = style.valign || 'top';
  checkAlign(align, valign, path, ctx);
  const font = { size: 24, ...(style.font || {}) };
  font.size = wholeSize(node.text) ?? font.size;
  const lineHeight = style.line_height ?? 1.2;
  let textRect = rect;
  // 見出しアイコン：icon（画像のファイル）、icon_size（高さ。pt。省くと文字の大きさ）
  if (node.icon) {
    const nat = ctx.env.imageSize(node.icon);
    if (!nat) {
      ctx.issues.push({ level: 'error', path, msg: `見出しアイコンの画像が読み込めない: ${node.icon}` });
    } else {
      const pt = (v) => (v / 72) * perInch(ctx.unit); // pt → キャンバスの単位
      const ih = pt(node.icon_size ?? font.size);
      const iw = (ih * nat.w) / nat.h;
      const gap = pt(font.size * 0.3);
      const lineH = pt(font.size * lineHeight);
      let iy;
      if (valign === 'top') iy = rect.y + (lineH - ih) / 2;
      else if (valign === 'bottom') iy = rect.y + rect.h - lineH + (lineH - ih) / 2;
      else iy = rect.y + (rect.h - ih) / 2;
      const ir = { x: rect.x, y: iy, w: iw, h: ih };
      const dpi = nat.w / (iw / perInch(ctx.unit));
      ctx.elements.push({ type: 'image', path, src: node.icon, rect: ir, cell: ir, crop: [0, 0, 1, 1], natural: nat, dpi: Math.round(dpi), icon: true });
      textRect = { x: rect.x + iw + gap, y: rect.y, w: Math.max(rect.w - iw - gap, 0), h: rect.h };
    }
  }
  ctx.elements.push({
    type: 'text',
    path,
    rect: textRect,
    text: String(node.text),
    font,
    align,
    valign,
    line_height: lineHeight,
    para_space: style.para_space ?? 0,
    text_bg: hasBoxText(node) ? textBg(node, font, path, ctx) : null, // 文字が無ければ下地も描かない
  });
}

// 文字の下地（text_bg）。文字の塊にぴったりの四角に、色を敷く（背景とは別。PPTX ではテキストボックスの塗りつぶし）。
// "#RRGGBB" か {color, opacity（0〜1）, margin（文字の塊の外に広げる長さ。省くと文字の大きさの 0.15 倍）}。無ければ null
function textBg(node, font, path, ctx) {
  const tb = node && typeof node === 'object' ? node.text_bg : null;
  if (!tb) return null;
  const o = typeof tb === 'string' ? { color: tb } : tb;
  if (!o.color) return null;
  const opacity = Math.min(1, Math.max(0, Number(o.opacity ?? 1)));
  let margin = (font.size * 0.15 * perInch(ctx.unit)) / 72;
  if (o.margin != null) {
    try {
      margin = Math.max(0, toUnit(o.margin, ctx.unit));
    } catch (e) {
      ctx.issues.push({ level: 'error', path, msg: `text_bg の margin が不正: ${o.margin}` });
    }
  }
  return { color: String(o.color), opacity: Number.isFinite(opacity) ? opacity : 1, margin };
}

function checkAlign(align, valign, path, ctx) {
  if (!H_ALIGN.includes(align)) ctx.issues.push({ level: 'error', path, msg: `align は ${H_ALIGN.join('/')}（"${align}"）` });
  if (!V_ALIGN.includes(valign)) ctx.issues.push({ level: 'error', path, msg: `valign は ${V_ALIGN.join('/')}（"${valign}"）` });
}

function offset(space, a, list) {
  const i = list.indexOf(a);
  return i <= 0 ? 0 : i === 1 ? space / 2 : space;
}

function perInch(unit) {
  return { in: 1, cm: 2.54, mm: 25.4, pt: 72, px: 96 }[unit];
}
