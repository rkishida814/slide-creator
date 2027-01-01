// フリーレイアウトモード（自由な位置の要素だけを扱い、固定ボックスは背景とみなす）と、
// 画像ボックス（自由な位置に置く、画像を入れるための空のボックス。layout.yaml では free: の image_box: true）の道具
import { imagePadding, parseBox } from '../src/core/units.js';
import { coverCrop } from '../src/core/spin.js';
import { setPref } from './editor-prefs.js';
import { isGraphSrc } from './graph.js';
import { S, $, curSlide, findBox, status, isPageFree } from './state.js';
import { applyView, setSel } from './preview.js';
import { addFree, besideSpot, groupIdOf, groupMates, groupParentOf, isFreeText, setTool } from './canvas-ops.js';
import { round2, plain } from './history-split.js';
import { loadImage } from './loader.js';
import { pickImageFile, renderProps, setBoxImage } from './props.js';
import { armInline, startInline } from './inline-support.js';
import { markImageSlack } from './align.js';

// ---- フリーレイアウトモード。入／切は layout.yaml の editor.free_layout に書く（editor-prefs.js）
export function toggleFreeLayout() {
  if (!S.files['layout.yaml']?.doc || S.layer !== 'main') return;
  const on = !S.freeLayout;
  if (on) {
    if (S.tool === 'line' || S.tool === 'pickAll') setTool(null);
    // 固定ボックスの選択（その中のスケールバーも）を外す。書いている途中の文字は、ここで書き込まれる
    S.sbSel = (S.sbSel || []).filter((p) => isPageFree(findBox(p)));
    setSel((S.sel || []).filter((p) => isPageFree(findBox(p))));
  }
  S.freeLayout = on;
  setPref('free_layout', on);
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
  const boxes = (curSlide()?.boxes || []).filter(isImageBox);
  const best = besideSpot(p, boxes, boxes, side / 2);
  if (best) return best;
  const fit = (v, max) => Math.max(0, Math.min(max - side, v - side / 2));
  return { rect: { x: fit(p.x, W), y: fit(p.y, H), w: side, h: side }, ref: null };
}
export async function placeImageBox(p) {
  const { rect: r, ref } = imageBoxSpot(p);
  const item = { image_box: true, x: round2(r.x), y: round2(r.y), w: round2(r.w), h: round2(r.h) };
  if (ref) {
    for (const k of ['padding', 'image_padding', 'fit']) if (ref.node?.[k] != null) item[k] = plain(ref.node[k]);
    // 隣のボックスと同じグループの子にする（隣がまだグループに入っていなければ、隣が親になる）
    item.group = groupIdOf(groupParentOf(ref) || ref);
  }
  await addFree(item);
  // クリックで選んだときと同じく、そのまま文字も打てる状態にする
  startInline({ focus: false });
  $('#frame').focus({ preventScroll: true });
  armInline();
}
// 空の画像ボックスに画像 src を入れるときの大きさ（[[項目, 値], …]）。左上はそのままで、いまの大きさに収まるように、縦横比を画像に合わせる。
// グラフはボックスの形に合わせて描くので、大きさを変えない。グループに入っているボックスも、並びが崩れるので変えない（余白が出てもよい）
export async function imageBoxSize(box, src) {
  if (isGraphSrc(src) || groupMates(box).length) return [];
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
// グループの子の画像ボックスに画像 src を入れるときのトリミング：親の画像と同じ範囲（画像に対する割合）。
// 親がトリミングしていない・親に画像が無い・どちらかがグラフのときは undefined（トリミングしない）
export async function groupCrop(box, src) {
  const n = isImageBox(box) ? groupParentOf(box)?.node : null;
  if (!n?.image || !Array.isArray(n.crop) || n.crop.length !== 4 || isGraphSrc(String(n.image)) || isGraphSrc(src)) return undefined;
  await loadImage(src);
  const nat = S.imageSizes.get(src);
  // 親の画像を中で回しているときは、範囲が画像の外に出ていることがあるので、中に収める（角度は、画像ごとのものなので写さない）
  return nat?.w ? coverCrop(plain(n.crop).map(Number), nat, 0).map((v) => Math.round(v * 1e5) / 1e5) : undefined;
}
// 空の画像ボックスのダブルクリック：ファイルを選んで画像を入れる
export async function pickIntoBox(path) {
  const src = await pickImageFile();
  const b = src && findBox(path);
  if (!b) return;
  await setBoxImage(b, [['image', src]]);
  if (S.pickMsg) status(S.pickMsg);
}
