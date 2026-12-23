// 画像のボックスの縦横比を、トリミングした範囲の縦横比に合わせる（トリミング画面の「ボックスの縦横比をトリミングに合わせる」）
import { imagePadding, parseBox } from '../src/core/units.js';
import { isGraphSrc } from './graph.js';
import { S, curSlide, findBox } from './state.js';
import { fitImageBelow, growDown, roomAlong, splitOffEnd, pathMoves } from './autofit.js';
import { sizeCtrl, resizeAlong } from './props.js';
import { alignPlan } from './align.js';
import { editMany, round2 } from './history-split.js';
import { rebuild } from './loader.js';

const lenOf = (b, dir) => (dir === 'rows' ? b.rect.h : b.rect.w);

// 固定する側（fixed：'w' 幅 / 'h' 高さ）を保ったまま、トリミングした範囲がちょうど収まるボックスの、もう一方の長さ（画像の余白を含む）。
// 決められないとき（グラフ・読めない画像など）は null。グラフは、ボックスの形に合わせて描き直され、縦横比がボックスに従うので対象にしない
export function boxLenForCrop(b, fixed) {
  if (!b || b.kind !== 'image' || !b.src || isGraphSrc(String(b.node?.image ?? ''))) return null;
  const nat = S.imageSizes.get(String(b.node?.image));
  if (!nat) return null;
  const [l, t, r, bt] = Array.isArray(b.node.crop) && b.node.crop.length === 4 ? b.node.crop.map(Number) : [0, 0, 1, 1];
  const aspect = ((r - l) * nat.w) / ((bt - t) * nat.h);
  const pad = parseBox(imagePadding(b.node, b.node.fit ?? b.inherited?.fit), S.layout.unit);
  const padW = pad.l + pad.r;
  const padH = pad.t + pad.b;
  const inner = fixed === 'w' ? b.rect.w - padW : b.rect.h - padH;
  if (!(aspect > 0) || !(inner > 0)) return null;
  // 0.01 の単位に丸める（この単位で layout.yaml に書くため）
  return fixed === 'w' ? Math.ceil((inner / aspect + padH) * 100 - 1e-6) / 100 : Math.floor((inner * aspect + padW) * 100 + 1e-6) / 100;
}

// b が行×列のマス目の中にあるか（1 つだけの大きさは変えられない）
function inGrid(b, c) {
  for (let x = b; x && x.path !== c?.child.path; x = x.parent ? findBox(x.parent) : null) if (x !== b && x.kind === 'grid') return true;
  return false;
}

// 縮める。周りのボックスを切らずに詰められなければ、このボックスだけを分けて、余りを空きのボックスにする
function shrink(b, dir, need, needs) {
  const c = sizeCtrl(b, dir);
  let r = null;
  if (c && !inGrid(b, c)) {
    if (dir === 'rows') r = fitImageBelow(b, true, need, needs);
    else {
      const extra = [];
      const over = b.rect.w - need;
      const d = c.child.path === b.path ? over : Math.min(over, Math.floor(roomAlong(c.child, dir, extra, needs) * 100) / 100);
      if (d >= 0.01) r = resizeAlong(c, dir, lenOf(c.child, dir) - d, extra);
    }
  }
  if (r) return r;
  S.mergeHist = true;
  return splitOffEnd(b, dir, need);
}

// 伸ばす。空きのボックスを縮めて場所を作る。足りなければ何も変えずに null
function grow(b, dir, need) {
  const c = sizeCtrl(b, dir);
  if (!c || inGrid(b, c)) return null;
  const d = need - lenOf(b, dir);
  if (dir === 'rows') {
    // growDown は、空きが足りないと使える分だけ伸ばすので、全部伸ばせるときだけ使う
    const plan = growDown(b, d, true);
    if (plan && plan.h >= need - 0.005) return growDown(b, d);
  }
  const plan = alignPlan({ rect: { ...b.rect, [dir === 'rows' ? 'h' : 'w']: need } }, b, dir === 'rows' ? 'h' : 'w');
  return plan && plan.run ? plan.run() : null;
}

function resizeFree(b, dir, need) {
  const out = dir === 'rows' ? b.rect.y + need > S.layout.height + 0.005 : b.rect.x + need > S.layout.width + 0.005;
  if (need > lenOf(b, dir) && out) return null;
  return editMany(b, [[dir === 'rows' ? 'h' : 'w', round2(need)]]);
}

// path のボックス（all を渡せば、all(box) が真のボックスすべて）を合わせる。
// きっかけになったトリミングと合わせて 1 回として記録する（⌘Z 1 回で戻る）。
// 戻り値：{ total: 対象の数, failed: 合わせられなかったボックスのパス }
export async function fitBoxesToCrop(path, fixed, all = null) {
  const dir = fixed === 'w' ? 'rows' : 'cols';
  let cur = path;
  const image = String(findBox(path)?.node?.image ?? '');
  // 大きさを変えるとパスが変わることがある。1 つのときは変わった先を追い、すべてのときは毎回探し直す
  const targets = () => (all ? curSlide().boxes.filter(all) : [findBox(cur)].filter((b) => b && String(b.node?.image ?? '') === image))
    .map((b) => ({ b, need: boxLenForCrop(b, fixed) }))
    .filter((x) => x.need != null);
  const tried = new Set();
  const total = targets().length;
  // 合わせているあいだは、描き直したあとの自動の書き換え（高さ合わせなど）を止める。順番に行う書き換えと重なるため
  S.boxFitting = true;
  try {
    for (let n = 0; n < total * 4; n++) {
      const list = targets();
      const next = list.find(({ b, need }) => Math.abs(need - lenOf(b, dir)) >= 0.01 && !tried.has(`${b.path}:${lenOf(b, dir).toFixed(2)}:${need.toFixed(2)}`));
      if (!next) break;
      const { b, need } = next;
      tried.add(`${b.path}:${lenOf(b, dir).toFixed(2)}:${need.toFixed(2)}`);
      const needs = new Map(list.map((x) => [x.b.path, x.need]));
      pathMoves.last = null;
      S.mergeHist = true;
      let r = b.free ? resizeFree(b, dir, need) : need < lenOf(b, dir) ? shrink(b, dir, need, needs) : grow(b, dir, need);
      const moved = pathMoves.last;
      if (r && r.then) r = await r;
      S.mergeHist = false;
      if (moved && b.path === cur) cur = moved(cur);
    }
  } finally {
    S.mergeHist = false;
    S.boxFitting = false;
  }
  const failed = targets().filter(({ b, need }) => Math.abs(need - lenOf(b, dir)) >= 0.02).map(({ b }) => b.path);
  // 止めていた自動の書き換えを、ここで行う
  await rebuild();
  return { total, failed };
}
