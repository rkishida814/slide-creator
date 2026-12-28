// 長さの単位。キャンバスの単位（cm/mm/in/pt/px）で内部計算し、出力時に変換する。
export const PER_INCH = { in: 1, cm: 2.54, mm: 25.4, pt: 72, px: 96 };

export function assertUnit(unit) {
  if (!PER_INCH[unit]) throw new Error(`未対応の単位: ${unit}（cm, mm, in, pt, px のいずれか）`);
  return unit;
}

// 数値はキャンバスの単位とみなす。"5mm" "0.3cm" "12pt" のような文字列は変換する。
export function toUnit(value, unit) {
  if (value == null) return 0;
  if (typeof value === 'number') return value;
  const m = String(value).trim().match(/^(-?[\d.]+)\s*(cm|mm|in|pt|px)?$/);
  if (!m) throw new Error(`長さとして読めない値: ${value}`);
  const v = parseFloat(m[1]);
  const u = m[2] || unit;
  return (v / PER_INCH[u]) * PER_INCH[unit];
}

// 拡大・縮小したあとの余白を、切りのよい値に丸める（cm なら 0.05 刻み。ほかの単位では、それに近い刻み）。
// 0.397 のような半端な値を残さないため。0 でない余白は 0 にしない
const PAD_STEP = { cm: 0.05, mm: 0.5, in: 0.02, pt: 1, px: 1 };
export function roundPad(v, unit) {
  const step = PAD_STEP[unit];
  if (!step || !(v > 0)) return v;
  return +(Math.max(1, Math.round(+(v / step).toFixed(6))) * step).toFixed(4);
}

export function convert(value, from, to) {
  return (value / PER_INCH[from]) * PER_INCH[to];
}

// 文字・画像・空のボックスで padding（文字の余白）を書かないときの余白：上下左右に 0.2 cm（余白の既定は、文字・画像・グラフとも、すべてこの値）
export const PAD_DEFAULT = '0.2cm';
export const TEXT_PADDING = [PAD_DEFAULT, PAD_DEFAULT, PAD_DEFAULT, PAD_DEFAULT];
export function defaultPadding(kind) {
  return kind === 'text' || kind === 'empty' || kind === 'image' ? TEXT_PADDING : null;
}
// 画像の余白（ボックスの縁から画像までの余白）。padding（文字の余白）とは別に、image_padding に書く。書かなければ上下左右に PAD_DEFAULT
export const IMAGE_PADDING = TEXT_PADDING;
// 写真（グラフの YAML でない画像）と、「ボックスいっぱいに広げ、はみ出た部分を切る」（fit: cover）では、既定の余白を付けない
// （ボックスいっぱいに拡大する。書いた image_padding は使う）。グラフには付ける。
// fit は、親から受け継いだ値を知っていれば渡す（渡さなければ、そのボックスの fit を見る）
export function imagePadding(node, fit) {
  const photo = node?.image != null && !/\.ya?ml$/i.test(String(node.image));
  return (node && node.image_padding) ?? ((fit ?? node?.fit) === 'cover' || photo ? 0 : IMAGE_PADDING);
}

// グラフの図を、画像の余白（pad：parseBox した image_padding）の中へ広げる長さ { l, b }（軸を手で外側へ動かしたとき。graph_axis）。
// 図として固定しているあいだは、固定したときの長さ（graph_fixed_out）を使う（記録だけが変わっても、固定した絵は動かさない）
export function graphOut(node, pad, unit) {
  const ax = node?.graph_axis || {};
  const [l, b] = node?.graph_fixed != null ? node.graph_fixed_out || [0, 0] : [ax.left_out ?? 0, ax.bottom_out ?? 0];
  return { l: Math.min(pad.l, Math.max(0, toUnit(l, unit))), b: Math.min(pad.b, Math.max(0, toUnit(b, unit))) };
}

// 背景の値が「背景を分けた木」かどうか。
// 背景は "#RRGGBB"（色）、{ image, mode, color }（1 つの背景）、または
// ボックスと同じ形の木（{ split, ratio, children } と、葉の { background: 背景 }）。
// 画面の「背景を編集」で作る。中身のボックスの分割とは別に分ける
export function isBgTree(bg) {
  return !!bg && typeof bg === 'object' && !Array.isArray(bg) && bg.image == null && bg.color == null && bg.mode == null;
}

// padding: 数値 / [上下, 左右] / [上, 右, 下, 左]
export function parseBox(value, unit) {
  if (value == null) return { t: 0, r: 0, b: 0, l: 0 };
  if (!Array.isArray(value)) {
    const v = toUnit(value, unit);
    return { t: v, r: v, b: v, l: v };
  }
  const a = value.map((x) => toUnit(x, unit));
  if (a.length === 2) return { t: a[0], r: a[1], b: a[0], l: a[1] };
  if (a.length === 4) return { t: a[0], r: a[1], b: a[2], l: a[3] };
  throw new Error(`padding の形が不正: ${JSON.stringify(value)}`);
}

// 背景の余白（ボックスの縁から背景までの長さ）{ t, r, b, l }。background_padding に書く。
//   auto … 文字の余白と画像の余白の、辺ごとに小さいほうに合わせる（どちらも、書いていなければ決まった余白。中に分割のあるボックスでは 0）
//   数値・配列 … その長さ
//   書いていない … 0。background_inset: true なら文字の余白と同じ
export function backgroundPadding(node, kind, unit, fit) {
  const v = node?.background_padding;
  const text = () => parseBox(node?.padding ?? defaultPadding(kind), unit);
  if (v == null) return node?.background_inset ? text() : parseBox(0, unit);
  if (v !== 'auto') return parseBox(v, unit);
  if (!defaultPadding(kind)) return parseBox(0, unit);
  const a = text();
  const b = parseBox(imagePadding(node, fit), unit);
  return { t: Math.min(a.t, b.t), r: Math.min(a.r, b.r), b: Math.min(a.b, b.b), l: Math.min(a.l, b.l) };
}

// 画像の補正（PowerPoint の「修整」の明るさ/コントラストと「透明度」に当たる）。
//   image_brightness … 明るさ（%、-100〜100。0 で元のまま）
//   image_contrast   … コントラスト（%、-100〜100。0 で元のまま）
//   image_transparency … 透明度（%、0〜100。0 で不透明）
// 返すのは { b, c, a }（割合。-1〜1、-1〜1、0〜1）。どれも 0 なら null。errs に誤りを足す
export const ADJ_KEYS = ['image_brightness', 'image_contrast', 'image_transparency'];
export function imageAdjOf(node, errs = []) {
  const get = (k, lo, hi) => {
    const v = node?.[k];
    if (v == null || v === '') return 0;
    const n = Number(v);
    if (!Number.isFinite(n) || n < lo || n > hi) {
      errs.push(`${k} は ${lo}〜${hi} の数（%）: ${JSON.stringify(v)}`);
      return 0;
    }
    return n / 100;
  };
  const b = get('image_brightness', -100, 100);
  const c = get('image_contrast', -100, 100);
  const a = get('image_transparency', 0, 100);
  return b || c || a ? { b, c, a } : null;
}
// 画像の回転・反転。image_rotate: 180（180 度回す）、image_flip: true（左右を反転する）。
// 返すのは { h, v }（左右・上下を裏返すか）。どちらも無ければ null。errs に誤りを足す。crop は、回転・反転した後の画像の中の割合
export function imageTurnOf(node, errs = []) {
  const rot = node?.image_rotate;
  if (rot != null && ![0, 180].includes(Number(rot))) errs.push(`image_rotate は 0 か 180: ${JSON.stringify(rot)}`);
  const v = Number(rot) === 180;
  const h = v !== (node?.image_flip === true);
  return h || v ? { h, v } : null;
}
// トリミングの範囲を、左右・上下に裏返した画像の中の範囲に直す
export function turnCrop([l, t, r, b], turn) {
  return [turn?.h ? 1 - r : l, turn?.v ? 1 - b : t, turn?.h ? 1 - l : r, turn?.v ? 1 - t : b];
}
// 明るさ b・コントラスト c（割合）を、画素の値（0〜1）の直線の変換 v → slope × v + intercept にする（結果は 0〜1 に収める）。
//   コントラスト：中間の灰色（0.5）を中心に、正なら 1 / (1 - c) 倍に広げ、負なら (1 + c) 倍に縮める
//   明るさ：全体に b を足す（+40% なら、黒が 40% の灰色になる）
// 画面（SVG のフィルター）・PNG・PDF・PPTX（画素に焼き込む）で同じ式を使う
export function lumMap(b = 0, c = 0) {
  const slope = c >= 0 ? 1 / (1 - Math.min(c, 0.99)) : 1 + c;
  return { slope, intercept: 0.5 * (1 - slope) + b };
}
// ImageData の画素に明るさ・コントラストを焼き込む（透明度はそのまま）
export function applyLum(img, b, c) {
  const { slope, intercept } = lumMap(b, c);
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) lut[i] = Math.round(Math.max(0, Math.min(1, slope * (i / 255) + intercept)) * 255);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = lut[d[i]];
    d[i + 1] = lut[d[i + 1]];
    d[i + 2] = lut[d[i + 2]];
  }
  return img;
}
