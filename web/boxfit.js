// 画像のボックスの縦横比を、トリミングした範囲の縦横比に合わせる（トリミング画面の「ボックスの縦横比をトリミングに合わせる」）
import { imagePadding, parseBox } from '../src/core/units.js';
import { spinOf, spinVec } from '../src/core/spin.js';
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

const cropOf = (b) => (Array.isArray(b.node?.crop) && b.node.crop.length === 4 ? b.node.crop.map(Number) : [0, 0, 1, 1]);
// 画像の大きさを保ったまま、トリミングした範囲がちょうど収まるボックスの長さ（画像の余白を含む）
function lenAtScale(b, dir, v) {
  const nat = v && S.imageSizes.get(String(b.node?.image));
  if (!nat || !b.src) return null;
  const [l, t, r, bt] = cropOf(b);
  const pad = parseBox(imagePadding(b.node, b.node.fit ?? b.inherited?.fit), S.layout.unit);
  const len = dir === 'cols' ? (r - l) * nat.w * v.k * v.mul + pad.l + pad.r : (bt - t) * nat.h * v.k * v.mul + pad.t + pad.b;
  return Math.ceil(len * 100 - 1e-6) / 100;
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

// 画像が、いまスライドの上でどう見えているか（トリミングを書き換える前に調べ、fitBoxesToCrop の 'wh' に渡す）。
// { k: 元画像の 1 画素の長さ, x, y: トリミングした範囲の真ん中の位置, c: その真ん中（元画像に対する割合）, spin: 画像の角度, mul: 拡大縮小する倍率 }
export function imageView(b) {
  const el = b && curSlide().elements.find((e) => e.path === b.path && e.type === 'image' && !e.icon && !e.background);
  if (!el || isGraphSrc(String(b.node?.image ?? ''))) return null;
  const nat = el.natural;
  const [l, t, r, bt] = cropOf(b);
  const w = (r - l) * nat.w;
  const h = (bt - t) * nat.h;
  const C = el.cell;
  const k = el.fit === 'cover' ? Math.max(C.w / w, C.h / h) : el.fit === 'stretch' ? C.w / w : Math.min(C.w / w, C.h / h);
  const head = (v) => (v === 'left' || v === 'top' ? 0 : v === 'right' || v === 'bottom' ? 1 : 0.5);
  const mid = (at, len, size, v) => at + (len - size) * head(v) + size / 2;
  return {
    k,
    x: el.fit === 'stretch' ? C.x + C.w / 2 : mid(C.x, C.w, w * k, el.align),
    y: el.fit === 'stretch' ? C.y + C.h / 2 : mid(C.y, C.h, h * k, el.valign),
    c: [(l + r) / 2, (t + bt) / 2],
    spin: spinOf(b.node),
    mul: 1,
  };
}

// 自由な位置の画像のボックスを、トリミングした範囲と同じ大きさにする。画像の大きさと、残した部分の見えている位置は変えない。
// スライドからはみ出すときは中へずらし、それでも入らないときは縦横比を保って縮める（もともとはみ出していた分は、そのままでよい）。
// 戻り値：縮めたら true
async function fitFree(b, v) {
  const nat = S.imageSizes.get(String(b.node.image));
  const [l, t, r, bt] = cropOf(b);
  const pad = parseBox(imagePadding(b.node, b.node.fit ?? b.inherited?.fit), S.layout.unit);
  const R = b.rect;
  const X0 = Math.min(0, R.x);
  const Y0 = Math.min(0, R.y);
  const X1 = Math.max(S.layout.width, R.x + R.w);
  const Y1 = Math.max(S.layout.height, R.y + R.h);
  const iw = (r - l) * nat.w * v.k * v.mul;
  const ih = (bt - t) * nat.h * v.k * v.mul;
  const s = Math.min(1, (X1 - X0 - pad.l - pad.r) / iw, (Y1 - Y0 - pad.t - pad.b) / ih);
  const w = iw * s + pad.l + pad.r;
  const h = ih * s + pad.t + pad.b;
  // 残した範囲の真ん中が、トリミングする前に見えていた位置
  const [dx, dy] = spinVec((l + r) / 2 - v.c[0], (t + bt) / 2 - v.c[1], nat, v.spin);
  // ボックスの真ん中からのずれ。回したボックスでは、ずれも同じだけ回る（ボックスは自分の真ん中を中心に回るため）
  const ex = v.x + dx * nat.w * v.k - (R.x + R.w / 2) - (pad.l - pad.r) / 2;
  const ey = v.y + dy * nat.h * v.k - (R.y + R.h / 2) - (pad.t - pad.b) / 2;
  const a = ((b.rotate || 0) * Math.PI) / 180;
  const cx = R.x + R.w / 2 + ex * Math.cos(a) - ey * Math.sin(a);
  const cy = R.y + R.h / 2 + ex * Math.sin(a) + ey * Math.cos(a);
  const x = Math.max(X0, Math.min(X1 - w, cx - w / 2));
  const y = Math.max(Y0, Math.min(Y1 - h, cy - h / 2));
  S.mergeHist = true;
  try {
    await editMany(b, [['x', round2(x)], ['y', round2(y)], ['w', round2(w)], ['h', round2(h)]]);
  } finally {
    S.mergeHist = false;
  }
  return s < 0.999;
}

// path のボックス（all を渡せば、all(box) が真のボックスすべて）を合わせる。
// fixed：'w'（幅を固定）/ 'h'（高さを固定）/ 'wh'（幅も高さも、画像の大きさを保って範囲に合わせる。views：パス → imageView の結果）。
// きっかけになったトリミングと合わせて 1 回として記録する（⌘Z 1 回で戻る）。
// 戻り値：{ total: 対象の数, failed: 合わせられなかったボックスのパス, reduced: スライドに入るように縮めたものがあるか }
export async function fitBoxesToCrop(path, fixed, all = null, views = null) {
  const wh = fixed === 'wh';
  let cur = path;
  const image = String(findBox(path)?.node?.image ?? '');
  // 大きさを変えるとパスが変わることがある。1 つのときは変わった先を追い、すべてのときは毎回探し直す
  const boxes = () => (all ? curSlide().boxes.filter(all) : [findBox(cur)].filter((b) => b && String(b.node?.image ?? '') === image));
  // パスが変わっても同じボックスと分かる印（同じ画像の中で何番目か。画像のボックスは増えも減りもしない）
  const keyed = () => {
    const n = new Map();
    return boxes().map((b) => {
      const name = String(b.node?.image ?? '');
      n.set(name, (n.get(name) || 0) + 1);
      return { b, key: `${n.get(name)}:${name}` };
    });
  };
  const viewOf = new Map(wh ? keyed().map(({ b, key }) => [key, views?.get(b.path)]) : []);
  const targets = (dir) =>
    keyed()
      .filter(({ b }) => !(wh && b.free))
      .map(({ b, key }) => ({ b, need: wh ? lenAtScale(b, dir, viewOf.get(key)) : boxLenForCrop(b, fixed) }))
      .filter((x) => x.need != null);
  const dirs = wh ? ['cols', 'rows'] : [fixed === 'w' ? 'rows' : 'cols'];
  let total = targets(dirs[0]).length;
  let reduced = false;
  // 合わせているあいだは、描き直したあとの自動の書き換え（高さ合わせなど）を止める。順番に行う書き換えと重なるため
  S.boxFitting = true;
  try {
    if (wh) {
      for (const { b, key } of keyed()) {
        if (!b.free || !viewOf.get(key)) continue;
        total++;
        if (await fitFree(b, viewOf.get(key))) reduced = true;
      }
    }
    for (const dir of dirs) {
      const tried = new Set();
      for (let n = 0; n < total * 4; n++) {
        const list = targets(dir);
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
    }
  } finally {
    S.mergeHist = false;
    S.boxFitting = false;
  }
  const failed = [...new Set(dirs.flatMap((dir) => targets(dir).filter(({ b, need }) => Math.abs(need - lenOf(b, dir)) >= 0.02).map(({ b }) => b.path)))];
  // 止めていた自動の書き換えを、ここで行う
  await rebuild();
  return { total, failed, reduced };
}
