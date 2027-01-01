// 自由配置の要素の並び（画像 1 つと、その上の文字・線・四角）を、固定ボックスの変数だけで表す（SPEC.md の「コピー・貼り付け」）。
//   画像 → image・crop など ／ 長さの文字と横線 → scalebar（利用者が確認したときだけ）／ 四角 → image_marks ／ ほかの文字 1 つ → text・font・align・valign・padding
// 表せないものが 1 つでもあれば、何も変えずに、その名前を返す。ファイルにも画面にも依存しない。
import { parseLen, sbRelXY } from './scalebar.js';
import { convert } from './units.js';

const r2 = (v) => Math.round(v * 100) / 100;
const r5 = (v) => Math.round(v * 1e5) / 1e5;
// 画像そのものに付く設定（位置・サイズ・rotate・余白・枠線・背景は、ボックスのものなので写さない）
export const IMAGE_OWN_KEYS = ['image', 'crop', 'crop_rotate', 'scalebar', 'image_marks', 'image_rotate', 'image_flip', 'image_cutout', 'image_brightness', 'image_contrast', 'image_transparency', 'graph_fixed', 'graph_fixed_plot', 'graph_fixed_plot_w', 'graph_fixed_margins', 'graph_fixed_out'];
const plainOf = (t) => String(t ?? '').replace(/<[^>]*>/g, '').replace(/\u200b/g, '').trim();
const inkColor = (c) => ({ '#000000': 'black', '#000': 'black', black: 'black', '#ffffff': 'white', '#fff': 'white', white: 'white' })[String(c ?? '#000000').toLowerCase()] || null;
const quoted = (t) => `文字「${t.length > 12 ? `${t.slice(0, 12)}…` : t}」`;

// 文字が 2 つ以上あるときの理由。どれか 1 つだけを挙げず、全部を並べる
function manyTexts(words) {
  const names = words.map((q) => plainOf(q.node.text));
  const len = names.find((t) => parseLen(t));
  return `ボックスに入れられる文字は 1 つですが、${names.length} つあります：${names.slice(0, 4).map((t) => quoted(t).slice(2)).join('')}${names.length > 4 ? 'など' : ''}${len ? `。「${len}」は、すぐ下の横線と一緒にコピーすると、スケールバーに変換できます` : ''}`;
}

// 固定ボックスの設定で表せない線・図形・空のボックスの名前（文字なら null）
function shapeName(it) {
  const n = it.node;
  if (n.shape != null) return n.shape === 'rect' ? (it.rotate ? '回転した四角' : '四角') : 'ブロック矢印';
  if (n.arrow != null) return n.curve ? '曲線' : n.head === 'none' ? '線' : '矢印';
  return !plainOf(n.text) && (n.image_box || n.border || n.background) ? '空のボックス' : null;
}
const textFault = (it) => (it.rotate ? '回転した' : it.text && (it.node.border || it.node.background) ? '枠線・背景のある' : '');
const textPairs = (it) => [
  ['text', String(it.node.text)], ['font', { size: it.text.size, ...structuredClone(it.node.font || {}) }],
  ...['line_height', 'para_space'].map((k) => [k, it.text[k]]),
  ...['text_bg', 'icon', 'icon_size'].map((k) => [k, it.node[k] != null ? structuredClone(it.node[k]) : undefined]),
];

/**
 * 画像の無いコピーを、固定ボックスの中身にする。できるのは文字 1 つだけ。
 * 位置の基準になる画像が無いので、ボックスの余白は変えず、揃え方だけを写す
 * @returns { pairs } か { fails: [名前, …] }
 */
export function translateText(items) {
  const fails = items.map(shapeName).filter(Boolean);
  const words = items.filter((it) => plainOf(it.node.text));
  const bad = words.filter((q) => !q.text || textFault(q));
  for (const q of bad) fails.push(`${textFault(q)}${quoted(plainOf(q.node.text))}`);
  if (!bad.length && words.length > 1) fails.push(manyTexts(words));
  if (!fails.length && !words.length) fails.push('文字のない要素');
  if (fails.length) return { fails: [...new Set(fails)] };
  return { pairs: [...textPairs(words[0]), ['align', words[0].text.align], ['valign', words[0].text.valign]] };
}

// 文字の、実際に見えている範囲。inner：余白の内側、w・h：文字の塊の大きさ
function inkRect({ inner: q, align, valign, w, h }) {
  const at = (x, room, k) => x + (k === 'center' || k === 'middle' ? room / 2 : k === 'right' || k === 'bottom' ? room : 0);
  return { x: at(q.x, q.w - w, align), y: at(q.y, q.h - h, valign), w, h };
}

/**
 * @param items [{ node, image, text, line, rect, rotate }]：コピーしたときの設定（node）と、スライドの上の位置
 *   image: { rect, crop, natural }（表示している範囲）, text: { inner, align, valign, w, h, wrapped, size, line_height, para_space }, line: 点の列
 * @returns { pairs, text, over, bar } か { fails: [名前, …] }。bar：スケールバーの候補にした文字（無ければ null）。
 *   bar があるときの pairs は、候補をスケールバーに変換した形。利用者に確かめてから使うこと
 */
export function translateFree(items, unit) {
  const fails = [];
  const images = items.filter((it) => it.node.image != null);
  if (images.length !== 1) return { fails: [images.length ? '2 つ以上の画像' : '画像のない要素'] };
  const im = images[0];
  const n0 = im.node;
  const rest = items.filter((it) => it !== im);
  const texts = items.filter((it) => plainOf(it.node.text));
  const G = im.image;
  const pairs = new Map(IMAGE_OWN_KEYS.map((k) => [k, n0[k] != null ? structuredClone(n0[k]) : undefined]));
  const bars = []; // スケールバーの候補
  const done = () => ({ pairs: [...pairs, ['image_align', undefined], ['image_valign', undefined], ['image_keep_box', undefined]], text: null, over: null, bar: bars.length ? plainOf(bars[0].lab.node.text) : null });
  if (!rest.length && !texts.length) return done();
  if (!G) return { fails: ['読み込めない画像'] };
  if (/\.ya?ml$/i.test(String(n0.image))) return { fails: ['グラフに重ねた要素'] };
  if (im.rotate) return { fails: ['回転した画像に重ねた要素'] };
  const R = G.rect;
  const [l, t, r, b] = G.crop;
  const X = (x) => l + ((x - R.x) / R.w) * (r - l); // スライドの上の位置 → 元画像に対する割合
  const Y = (y) => t + ((y - R.y) / R.h) * (b - t);
  const tol = Math.max(R.w, R.h) * 0.01;
  const inside = (q) => q.x >= R.x - tol && q.y >= R.y - tol && q.x + q.w <= R.x + R.w + tol && q.y + q.h <= R.y + R.h + tol;

  // スケールバーの候補：矢じりの無い横線と、そのすぐ上の、長さを書いた文字
  const used = new Set();
  for (const it of rest) {
    const p = it.line;
    if (!p || p.length !== 2 || it.node.curve || it.node.head !== 'none' || it.node.dash) continue;
    const [x1, x2] = [p[0][0], p[1][0]].sort((a, c) => a - c);
    const y = (p[0][1] + p[1][1]) / 2;
    const color = inkColor(it.node.color);
    if (!(x2 - x1 > 0) || Math.abs(p[0][1] - p[1][1]) > (x2 - x1) * 0.01 || !color || !inside({ x: x1, y, w: x2 - x1, h: 0 })) continue;
    const near = texts
      .filter((q) => !used.has(q) && !q.rotate && q.text && parseLen(plainOf(q.node.text)) && inkColor(q.node.font?.color) === color)
      .map((q) => [q, inkRect(q.text)])
      .filter(([, k]) => k.x < x2 && k.x + k.w > x1 && k.y + k.h / 2 < y && y - (k.y + k.h) < k.h * 1.5)
      .sort((a, c) => c[1].y - a[1].y)[0];
    if (!near) continue;
    used.add(it).add(near[0]);
    bars.push({ it, lab: near[0], ink: near[1], x1, x2, y, color });
  }
  if (bars.length > 1 || (bars.length && n0.scalebar != null)) fails.push('2 つ以上のスケールバー');
  else if (bars.length) {
    const { it, lab, ink, x1, x2, y, color } = bars[0];
    const v = parseLen(plainOf(lab.node.text));
    const pt = (u) => Math.round(convert(u, unit, 'pt') * 10) / 10;
    const width = Number(it.node.width ?? 3);
    const glowOf = (g) => (g ? Number(g === true ? 6 : g.size ?? 6) : 0);
    const dx = pt(ink.x + ink.w / 2 - (x1 + x2) / 2);
    pairs.set('scalebar', {
      calib: { px: Math.max(1, Math.round(((x2 - x1) / R.w) * (r - l) * G.natural.w)), ...v },
      ...v, ...sbRelXY(X(x1), Y(y), n0.crop), color, width, size: lab.text.size,
      gap: Math.max(0, pt(y - ink.y - ink.h) - width / 2), glow: glowOf(lab.node.font?.glow) || glowOf(it.node.glow),
      ...(lab.node.font?.bold ? { bold: true } : {}), ...(Math.abs(dx) >= 0.5 ? { dx } : {}),
    });
  }

  // 四角：元画像に対する割合で持つ
  const marks = [...(pairs.get('image_marks') || [])];
  for (const it of rest) {
    if (used.has(it)) continue;
    const n = it.node;
    if (n.shape === 'rect' && !it.rotate) {
      if (!inside(it.rect)) {
        fails.push('画像の外にある四角');
        continue;
      }
      const q = it.rect;
      marks.push({ x: r5(X(q.x)), y: r5(Y(q.y)), w: r5((q.w / R.w) * (r - l)), h: r5((q.h / R.h) * (b - t)), ...(n.fill ? { fill: n.fill } : {}), ...(n.border ? { border: structuredClone(n.border) } : {}), ...(n.glow ? { glow: structuredClone(n.glow) } : {}) });
    } else if (shapeName(it)) fails.push(shapeName(it));
  }
  if (marks.length) pairs.set('image_marks', marks);

  // 残りの文字：ボックスの文字にできるのは 1 つだけ
  const words = texts.filter((q) => !used.has(q));
  const bad = words.filter((q) => q.rotate || !q.text || (q !== im && (q.node.border || q.node.background)));
  for (const q of bad) fails.push(`${q.rotate ? '回転した' : q.text ? '枠線・背景のある' : ''}${quoted(plainOf(q.node.text))}`);
  if (!bad.length && words.length > 1) fails.push(manyTexts(words));
  if (fails.length) return { fails: [...new Set(fails)] };
  const res = done();
  const w = words[0];
  if (!w) return res;
  const T = w.text;
  const ink = inkRect(T);
  const some = (v) => (v > 0.05 ? r2(v) : 0);
  const over = { l: some(R.x - ink.x), t: some(R.y - ink.y), r: some(ink.x + ink.w - R.x - R.w), b: some(ink.y + ink.h - R.y - R.h) };
  return {
    ...res,
    over: Object.values(over).some(Boolean) ? over : null,
    text: {
      pairs: textPairs(w),
      align: T.align, valign: T.valign, wrapped: !!T.wrapped, innerW: T.inner.w,
      // 揃える側の端（中央揃えなら中央）の位置。画像の左上 0、右下 1
      ax: (T.inner.x + (T.align === 'center' ? T.inner.w / 2 : T.align === 'right' ? T.inner.w : 0) - R.x) / R.w,
      ay: (T.inner.y + (T.valign === 'middle' ? T.inner.h / 2 : T.valign === 'bottom' ? T.inner.h : 0) - R.y) / R.h,
    },
  };
}

// 文字を画像の上の同じ位置に置くための、文字の余白 [上, 右, 下, 左]。box：ボックス、disp：ボックスの中に表示している画像
export function textPadding(text, box, disp) {
  const side = (size, at, k, keep) => {
    const clamp = (v) => Math.min(Math.max(0, v), size * 0.9);
    let [a, z] = k === 'center' || k === 'middle' ? [2 * at - size, size - 2 * at] : k === 'right' || k === 'bottom' ? [0, size - at] : [at, 0];
    a = clamp(a);
    z = clamp(z);
    // 折り返している文字は、折り返す幅を変えない
    const spare = keep != null ? size - a - z - keep : 0;
    if (spare > 0) {
      if (k === 'center') [a, z] = [a + spare / 2, z + spare / 2];
      else if (k === 'right') a += spare;
      else z += spare;
    }
    return [r2(a), r2(z)];
  };
  const [pl, pr] = side(box.w, disp.x - box.x + text.ax * disp.w, text.align, text.wrapped ? text.innerW : null);
  const [pt, pb] = side(box.h, disp.y - box.y + text.ay * disp.h, text.valign, null);
  return [pt, pr, pb, pl];
}
