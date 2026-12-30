// フリーレイアウトモード（自由な位置の要素だけを扱い、固定ボックスは背景とみなす）と、
// 画像ボックス（自由な位置に置く、画像を入れるための空のボックス。layout.yaml では free: の image_box: true）の道具
import { imagePadding, parseBox } from '../src/core/units.js';
import { stringify } from './edit.js';
import { isGraphSrc } from './graph.js';
import { S, $, curSlide, findBox, status } from './state.js';
import { applyView, setSel } from './preview.js';
import { addFree, isFreeText, setTool } from './canvas-ops.js';
import { round2, plain } from './history-split.js';
import { anyDirty, loadImage } from './loader.js';
import { pickImageFile, renderProps, setBoxImage } from './props.js';
import { armInline, startInline } from './inline-support.js';
import { markImageSlack } from './align.js';

// ---- フリーレイアウトモード。layout.yaml の editor.free_layout に書き、開いたときに読む
const KEY = ['editor', 'free_layout'];
const readFlag = (doc) => doc?.getIn?.(KEY) === true;
export function loadFreeLayout() {
  S.freeLayout = readFlag(S.files['layout.yaml']?.doc);
}
function writeFlag() {
  const f = S.files['layout.yaml'];
  f.doc.setIn(KEY, S.freeLayout);
  f.text = stringify(f.doc);
  f.dirty = f.text !== S.saved?.['layout.yaml'];
}
// ⌘Z・⌘⇧Z で移ったとき：モードは編集の内容ではないので、いまのモードのままにする
export function keepFreeLayout() {
  if (readFlag(S.files['layout.yaml']?.doc) !== !!S.freeLayout) writeFlag();
}
export function toggleFreeLayout() {
  if (!S.files['layout.yaml']?.doc || S.layer !== 'main') return;
  const on = !S.freeLayout;
  if (on) {
    if (S.tool === 'line' || S.tool === 'pickAll') setTool(null);
    // 固定ボックスの選択（その中のスケールバーも）を外す。書いている途中の文字は、ここで書き込まれる
    S.sbSel = (S.sbSel || []).filter((p) => findBox(p)?.free);
    setSel((S.sel || []).filter((p) => findBox(p)?.free));
  }
  S.freeLayout = on;
  writeFlag();
  // ⌘Z の 1 回に数えず、いまの段階の中身として覚える
  const snap = S.hist?.[S.histI];
  if (snap) snap['layout.yaml'] = S.files['layout.yaml'].text;
  $('#btn-save').disabled = !anyDirty();
  applyView();
  renderProps();
  markImageSlack($('#frame').contentDocument);
  status(on ? 'フリーレイアウトモード：オン（固定ボックスは背景として扱います）' : 'フリーレイアウトモード：オフ');
}

// ---- 画像ボックス
// 画像ボックスとして置いたもの（空でも）と、画像を入れた自由な位置のボックス
export const isImageBox = (b) => isFreeText(b) && (!!b.node?.image_box || b.kind === 'image');

// 位置 p で押したときに置く場所 { rect, ref }。
// ふつうは、スライドの短い辺の 1/4 の正方形（p が真ん中。スライドからはみ出さない）。
// p が、すでにある画像ボックスのすぐ外（正方形の半分の長さまで）なら、その隣に、同じ大きさで置く（ref：そのボックス）。
// 隣がスライドからはみ出す・ほかの画像ボックスに重なるときは、隣には置かない
export function imageBoxSpot(p) {
  const { width: W, height: H } = S.layout;
  const side = Math.min(W, H) / 4;
  const eps = 0.02;
  const boxes = (curSlide()?.boxes || []).filter(isImageBox);
  const inside = (r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
  let best = null;
  if (!boxes.some((b) => inside(b.rect))) {
    for (const b of boxes) {
      if (b.rotate) continue;
      const r = b.rect;
      for (const [dx, dy, dist] of [[1, 0, p.x - r.x - r.w], [-1, 0, r.x - p.x], [0, 1, p.y - r.y - r.h], [0, -1, r.y - p.y]]) {
        const q = { ...r, x: r.x + dx * r.w, y: r.y + dy * r.h };
        if (dist < 0 || dist > side / 2 || !inside(q) || (best && best.dist <= dist)) continue;
        if (q.x < -eps || q.y < -eps || q.x + q.w > W + eps || q.y + q.h > H + eps) continue;
        if (boxes.some(({ rect: o }) => q.x < o.x + o.w - eps && o.x < q.x + q.w - eps && q.y < o.y + o.h - eps && o.y < q.y + q.h - eps)) continue;
        best = { rect: q, ref: b, dist };
      }
    }
  }
  if (best) return best;
  const fit = (v, max) => Math.max(0, Math.min(max - side, v - side / 2));
  return { rect: { x: fit(p.x, W), y: fit(p.y, H), w: side, h: side }, ref: null };
}
export async function placeImageBox(p) {
  const { rect: r, ref } = imageBoxSpot(p);
  const item = { image_box: true, x: round2(r.x), y: round2(r.y), w: round2(r.w), h: round2(r.h) };
  for (const k of ['padding', 'image_padding']) if (ref?.node?.[k] != null) item[k] = plain(ref.node[k]);
  await addFree(item);
  // クリックで選んだときと同じく、そのまま文字も打てる状態にする
  startInline({ focus: false });
  $('#frame').focus({ preventScroll: true });
  armInline();
}
// 空の画像ボックスに画像 src を入れるときの大きさ（[[項目, 値], …]）。左上はそのままで、いまの大きさに収まるように、縦横比を画像に合わせる。
// グラフはボックスの形に合わせて描くので、大きさを変えない
export async function imageBoxSize(box, src) {
  if (isGraphSrc(src)) return [];
  await loadImage(src);
  const nat = S.imageSizes.get(src);
  if (!nat?.w || !nat.h) return [];
  const pad = parseBox(imagePadding({ ...box.node, image: src }, box.node?.fit ?? box.inherited?.fit), S.layout.unit);
  const iw = box.rect.w - pad.l - pad.r;
  const ih = box.rect.h - pad.t - pad.b;
  if (!(iw > 0 && ih > 0)) return [];
  const k = Math.min(iw / nat.w, ih / nat.h);
  return [['w', round2(nat.w * k + pad.l + pad.r)], ['h', round2(nat.h * k + pad.t + pad.b)]];
}
// 空の画像ボックスのダブルクリック：ファイルを選んで画像を入れる
export async function pickIntoBox(path) {
  const src = await pickImageFile();
  const b = src && findBox(path);
  if (!b) return;
  await setBoxImage(b, [['image', src]]);
  if (S.pickMsg) status(S.pickMsg);
}
