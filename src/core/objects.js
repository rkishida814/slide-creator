// ボックスの中身に重ねた要素（objects）の位置。書き方は自由配置の要素（free）と同じで、位置と大きさだけを、基準の長方形に対する割合で持つ。
// 描くときに、スライドの上の位置に直す（absNode）。書き込むときに、割合に戻す（relValue・relNode）。ファイルにも画面にも依存しない。
import { toUnit } from './units.js';

const r6 = (v) => Math.round(v * 1e6) / 1e6;
const SCALE = { w: 'w', h: 'h', head: 'w', shaft: 'w' }; // 長さだけのもの（矢じりと軸は、幅に対する割合）
const num = (v, unit) => (typeof v === 'string' && unit ? toUnit(v, unit) : Number(v));

export const hasObjects = (node) => !!node && Array.isArray(node.objects) && node.objects.length > 0;

// 基準の長方形。disp：表示している画像の範囲（無ければ null）、rect：ボックス、ratio：画像が無いときの縦横比
export function objectFrame(disp, rect, ratio) {
  if (disp && disp.w > 0 && disp.h > 0) return { ...disp };
  const k = Number(ratio) > 0 ? Number(ratio) : rect.w / rect.h;
  const w = Math.min(rect.w, rect.h * k);
  const h = w / k;
  return { x: rect.x + (rect.w - w) / 2, y: rect.y + (rect.h - h) / 2, w, h };
}
// 割合 → スライドの上の位置
export function absNode(node, f) {
  const o = { ...node };
  if (Array.isArray(o.arrow)) o.arrow = o.arrow.map((v, i) => (i % 2 ? f.y + v * f.h : f.x + v * f.w));
  if (o.x != null) o.x = f.x + Number(o.x) * f.w;
  if (o.y != null) o.y = f.y + Number(o.y) * f.h;
  for (const [k, s] of Object.entries(SCALE)) if (o[k] != null && (k === 'w' || k === 'h' || o.shape != null)) o[k] = Number(o[k]) * f[s];
  return o;
}
// スライドの上の位置 → 割合（設定 1 つ分）。位置と大きさ以外は、そのまま返す。isShape：図形か（線の head は矢じりの種類なので変えない）
export function relValue(key, v, f, unit, isShape = false) {
  if (v == null) return v;
  if (key === 'arrow' && Array.isArray(v)) return v.map((q, i) => r6(i % 2 ? (num(q, unit) - f.y) / f.h : (num(q, unit) - f.x) / f.w));
  if (key === 'x') return r6((num(v, unit) - f.x) / f.w);
  if (key === 'y') return r6((num(v, unit) - f.y) / f.h);
  if (key === 'w' || key === 'h' || (isShape && (key === 'head' || key === 'shaft'))) return r6(num(v, unit) / f[SCALE[key]]);
  return v;
}
export function relNode(node, f, unit) {
  return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, relValue(k, v, f, unit, node.shape != null)]));
}
