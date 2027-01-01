// 選んだボックスをまとめて、縦横比を保ったまま拡大・縮小する（外周の線のドラッグと、右下のつまみで広げるとき）
// 広げる分は余白から取る：空きのボックスと、文字のボックスの文字に要らない分。ほかの画像は縮めない。
// 分割の中に選んだ範囲を含む分割がさらに入っているときも、外側から順に大きさを決めるので、組み方によらず同じ結果になる
import { S, findBox, curSlide, status } from './state.js';
import { isGraphSrc } from './graph.js';
import { fileChanged, within } from './history-split.js';
import { textNeed, textNeedW } from './autofit.js';
import { applyView, selectionViewRect } from './preview.js';
import { renderProps } from './props.js';
import { isEmptySpace, writeSplitItems, scaleImagePads, collectRiders, placeRiders, resolveEdgeOp, pxToUnit } from './canvas-ops.js';

const EPS = 1e-6;
const len = (b, dir) => (dir === 'rows' ? b.rect.h : b.rect.w);
const start = (b, dir) => (dir === 'rows' ? b.rect.y : b.rect.x);
const kidsOf = (b) => curSlide().boxes.filter((x) => x.parent === b.path);

// 選んだ範囲に写真（グラフと、引き伸ばす画像を除く）があるか。あれば、片方の向きだけ変えると写真のまわりに隙間ができるか、写真が切れる
export function hasPhoto(paths) {
  return paths.map(findBox).some((b) => b && b.kind === 'image' && !b.free && !isGraphSrc(String(b.node?.image ?? '')) && (b.node?.fit ?? b.inherited?.fit) !== 'stretch');
}

// 選んだボックスを、その向きに分けている分割ごとの範囲（i〜j 番目）にまとめる。内側から数えて lv 段目までの分割を入れる
function groupsAt(sel, dir, lv) {
  const groups = new Map();
  let deepest = 0;
  for (const s0 of sel) {
    const chain = [];
    for (let c = s0, A = findBox(c.parent); A; c = A, A = A.parent ? findBox(A.parent) : null) {
      if (A.kind === 'split' && A.node?.split === dir && A.src) chain.push({ A, c });
    }
    if (!chain.length) return null;
    deepest = Math.max(deepest, chain.length);
    for (const { A, c } of chain.slice(0, lv + 1)) {
      const kids = kidsOf(A);
      const k = kids.findIndex((x) => x.path === c.path);
      if (k < 0 || kids.length !== (A.node.children || []).length) return null;
      const g = groups.get(A.path) || { A, kids, i: k, j: k, dir };
      g.i = Math.min(g.i, k);
      g.j = Math.max(g.j, k);
      groups.set(A.path, g);
    }
  }
  return { groups: [...groups.values()].sort((a, b) => a.A.depth - b.A.depth), deepest };
}

// ボックスを縮められる限りの長さ（中身がちょうど入る長さ）。paths にある分割は、あとで自分の番で計るので 0
function minLen(b, dir, paths) {
  if (paths.has(b.path) || isEmptySpace(b)) return 0;
  const L = len(b, dir);
  if (b.kind === 'split') {
    const kids = kidsOf(b);
    if (!kids.length) return L;
    if (b.node?.split !== dir) return Math.min(L, Math.max(...kids.map((k) => minLen(k, dir, paths))));
    // 同じ向きの分割：長さで書いた部分は縮まず、比で書いた部分は同じ割合で縮む
    const r = Array.isArray(b.node.ratio) && b.node.ratio.length === kids.length ? b.node.ratio : null;
    let fixed = L;
    let flex = 0;
    let part = 0;
    kids.forEach((k, n) => {
      const l = len(k, dir);
      if (r && typeof r[n] === 'string') return;
      fixed -= l;
      flex += l;
      if (l > EPS) part = Math.max(part, minLen(k, dir, paths) / l);
    });
    return Math.min(L, fixed + flex * part);
  }
  if (b.kind === 'text') return Math.min(L, (dir === 'rows' ? textNeed(b) : textNeedW(b)) ?? L);
  return L;
}

// 1 つの向きの計画。side：広げる分を取り、縮めた分を返す側（'after' 右・下／'before' 左・上／'auto' 右・下に余白があればそちら、無ければ左・上）
// give：縮めた分の返し方（'near' 隣が空きなら広げ、無ければ空きを作る／'stretch' 隣を伸ばす／'new' いつも空きを作る／
// 'end' 余裕のあるいちばん近いボックスを広げ、無ければ並びの端に空きを作る。間のボックスは詰める）
function planAt(sel, dir, side, give, lv) {
  const at = groupsAt(sel, dir, lv);
  if (!at) return null;
  const { groups, deepest } = at;
  const paths = new Set(groups.map((g) => g.A.path));
  const room = (a) => a.some((x) => x.room > 0.01);
  for (const g of groups) {
    const spare = (n) => ({ n, room: Math.max(0, len(g.kids[n], dir) - minLen(g.kids[n], dir, paths)) });
    g.after = [];
    g.before = [];
    for (let n = g.j + 1; n < g.kids.length; n++) g.after.push(spare(n));
    for (let n = g.i - 1; n >= 0; n--) g.before.push(spare(n));
  }
  // 並んだ分割の向きがばらばらにならないよう、側は全体で 1 つに決める
  const one = side !== 'auto' ? side : groups.every((g) => room(g.after) || !room(g.before)) ? 'after' : 'before';
  for (const g of groups) {
    g.side = one;
    g.take = side === 'auto' ? [...g.after, ...g.before] : g[one];
    const own = g[one];
    const holds = own.length && [...paths].some((p) => within(p, g.kids[own[0].n].path)); // 隣に、選んだボックスの続きが入っている
    if (holds) g.back = own[0].n;
    else if (give === 'end') g.back = own.find((x) => x.room > 0.01)?.n;
    else if (own.length && (give === 'stretch' || (give === 'near' && isEmptySpace(g.kids[own[0].n])))) g.back = own[0].n;
    g.freshAt = give === 'end' ? (one === 'after' ? g.kids.length : 0) : one === 'after' ? g.j + 1 : g.i;
  }
  return { dir, sel, groups, deepest };
}
// 広げるときの計画と、縮めるときの計画。どの段の分割で受けるかは、並びのそろい方と隣り合い方が保たれるものを選ぶ
function axisPlan(sel, dir, grow, shrink) {
  const all = (o) => {
    const out = [];
    for (let lv = 0, deepest = 1; lv < deepest; lv++) {
      const p = planAt(sel, dir, o.side, o.give, lv);
      if (!p) return [];
      deepest = p.deepest;
      out.push(p);
    }
    return out;
  };
  const ups = all(grow);
  if (!ups.length) return null;
  for (const p of ups) p.fmax = maxFactor(p);
  const up = ups.reduce((a, b) => (b.fmax > a.fmax + 0.005 ? b : a));
  let down = null;
  for (const p of all(shrink)) {
    const sim = simulate(p, 0.8);
    if (!sim) continue;
    p.bad = Math.max(0, drift(p, sim, 0.8) - TOL) * 1000 + sim.filter((x) => x.fresh > 0.01).length;
    if (!down || p.bad < down.bad) down = p;
  }
  return { dir, up, down, fmax: up.fmax };
}

// 計画どおりにしたときの、ボックスの位置と長さ
function placeOf(sim, dir) {
  const by = new Map(sim.map((x) => [x.g.A.path, x]));
  const memo = new Map();
  const at = (b) => {
    if (memo.has(b.path)) return memo.get(b.path);
    const P = b.parent ? findBox(b.parent) : null;
    let r = { s: start(b, dir), l: len(b, dir) };
    if (P) {
      const p = at(P);
      const x = by.get(P.path);
      if (x) {
        const n = x.g.kids.findIndex((k) => k.path === b.path);
        r = { s: p.s + start(x.g.kids[0], dir) - start(P, dir) + (x.g.freshAt <= n ? x.fresh : 0), l: x.items[n].len };
        for (let m = 0; m < n; m++) r.s += x.items[m].len;
      } else if (P.kind === 'split' && P.node?.split === dir) {
        const k = p.l / Math.max(EPS, len(P, dir));
        r = { s: p.s + (r.s - start(P, dir)) * k, l: r.l * k };
      } else r = { s: p.s + r.s - start(P, dir), l: r.l + p.l - len(P, dir) };
    }
    memo.set(b.path, r);
    return r;
  };
  return at;
}
// 端がそろっていた・隣り合っていたボックスどうしの、ずれの最大
const TOL = 0.06;
function drift(plan, sim, f) {
  const { dir, sel } = plan;
  const at = placeOf(sim, dir);
  const ends = sel.flatMap((b) => {
    const p = at(b);
    return [[start(b, dir), p.s], [start(b, dir) + len(b, dir), p.s + p.l]];
  }).sort((a, b) => a[0] - b[0]);
  let worst = 0;
  for (let i = 0; i < ends.length; i++) {
    for (let j = i + 1; j < ends.length && ends[j][0] - ends[i][0] < 0.1; j++) {
      worst = Math.max(worst, Math.abs(ends[j][1] - ends[i][1] - (ends[j][0] - ends[i][0]) * f));
    }
  }
  return worst;
}

// 倍率 f のときの、各分割の部分の長さ。余白が足りなければ null
function simulate(plan, f) {
  const { dir, groups } = plan;
  const inPlan = new Set(groups.map((g) => g.A.path));
  const now = new Map(); // 長さの変わった部分の path → 新しい長さ
  const out = [];
  for (const g of groups) {
    // 外側の分割で、この分割の入っている部分の長さが変わっていれば、それに合わせる
    let cont = len(g.A, dir);
    let prop = false;
    for (let x = g.A; x; ) {
      if (now.has(x.path)) {
        const o = len(x, dir);
        cont = prop ? (cont * now.get(x.path)) / o : cont + now.get(x.path) - o;
        break;
      }
      const P = x.parent ? findBox(x.parent) : null;
      if (P && P.kind === 'split' && P.node?.split === dir && !inPlan.has(P.path)) prop = true;
      x = P;
    }
    const items = g.kids.map((k, n) => ({ orig: n, len: len(k, dir) }));
    let extra = cont - len(g.A, dir);
    for (let n = g.i; n <= g.j; n++) {
      const k = g.kids[n];
      let l = items[n].len * f;
      // 文字の大きさは変えないので、文字が入る高さより低くしない
      if (dir === 'rows' && f < 1 && k.kind === 'text') l = Math.max(l, Math.min(items[n].len, textNeed(k) || 0));
      extra += items[n].len - l;
      items[n].len = l;
    }
    let fresh = 0;
    if (extra < -EPS) {
      let need = -extra;
      for (const t of g.take) {
        const x = Math.min(need, t.room);
        items[t.n].len -= x;
        need -= x;
      }
      if (need > 1e-4) return null;
    } else if (extra > EPS) {
      if (g.back != null) items[g.back].len += extra;
      else fresh = extra;
    }
    items.forEach((it) => now.set(g.kids[it.orig].path, it.len));
    out.push({ g, items, fresh });
  }
  return out;
}
function maxFactor(plan) {
  let lo = 1;
  let hi = 20;
  for (let n = 0; n < 40; n++) {
    const m = (lo + hi) / 2;
    const sim = simulate(plan, m);
    if (sim && drift(plan, sim, m) <= TOL) lo = m;
    else hi = m;
  }
  return lo;
}

// 縦横そろえて拡大・縮小する計画。cols・rows：それぞれの向きの { side, give }。shrink：縮めるときだけ別にする { side, give }。できなければ null
export function scalePlan(paths, cols, rows, shrink) {
  const sel = paths.map(findBox);
  if (!sel.length || sel.some((b) => !b || !b.src || b.free)) return null;
  const r0 = selectionViewRect();
  const plans = [axisPlan(sel, 'cols', cols, shrink || cols), axisPlan(sel, 'rows', rows, shrink || rows)];
  if (!r0 || plans.some((p) => !p)) return null;
  const small = Math.max(0.05, ...sel.map((b) => pxToUnit(12) / Math.max(EPS, Math.min(b.rect.w, b.rect.h))));
  const fmin = plans.every((p) => p.down) ? Math.min(1, small) : 1;
  const [tight] = [...plans].sort((a, b) => a.fmax - b.fmax);
  return { r0, plans, fmin, fmax: tight.fmax, tight: tight.dir };
}
const simOf = (p, f) => simulate(f > 1 ? p.up : p.down || p.up, f);
// つまみで縮めるとき、この計画で並びが保たれ、下のボックスとの間も開かないか（文字の高さで段がずれるときなどは、つまみの従来の縮め方に任せる）
export function canShrink(sp, f) {
  if (sp.fmin >= 1) return false;
  return sp.plans.every((p) => {
    const sim = simOf(p, f);
    if (!sim || drift(p.down || p.up, sim, f) > TOL) return false;
    if (p.dir === 'cols') return true;
    return sim.every(({ g, fresh }) => {
      if (fresh <= 0.01) return true;
      for (let x = g.A.parent && findBox(g.A.parent); x; x = x.parent && findBox(x.parent)) if (x.kind === 'split' && x.node?.split === 'rows') return false;
      return true;
    });
  });
}
// 倍率 f にしたときの、選んだ範囲
export function scaledRect(sp, f) {
  const { r0 } = sp;
  const from = (p) => {
    const sim = simOf(p, f);
    const at = sim && placeOf(sim, p.dir);
    return at ? Math.min(...p.up.sel.map((b) => at(b).s)) : p.dir === 'cols' ? r0.x : r0.y;
  };
  return { x: from(sp.plans[0]), y: from(sp.plans[1]), w: r0.w * f, h: r0.h * f };
}
export async function applyScale(sp, f) {
  const sims = sp.plans.map((p) => simOf(p, f));
  if (sims.some((s) => !s)) return applyView();
  const selBoxes = (S.sel || []).map(findBox).filter(Boolean);
  const riders = collectRiders(selBoxes);
  const files = new Set(scaleImagePads(selBoxes, f));
  // 内側の分割から書く（外側に空きを足すと、内側の場所（path）がずれるため）
  for (const { g, items, fresh } of sims.flat().sort((a, b) => b.g.A.depth - a.g.A.depth)) {
    if (fresh > 0.01) items.splice(g.freshAt, 0, { orig: null, len: fresh });
    writeSplitItems(g.A, g.kids, items);
    files.add(g.A.src.file);
  }
  await Promise.all([...files].map((x) => fileChanged(x)));
  S.mergeHist = true;
  try {
    await placeRiders(riders);
  } finally {
    S.mergeHist = false;
  }
  S.sel = (S.sel || []).filter((p) => findBox(p));
  applyView();
  renderProps();
  status(`選択した範囲を ${Math.round(f * 1000) / 10}% にしました（⌘Z で元に戻せます）`);
}

// 外周の線のドラッグを、縦横そろえた拡大・縮小として扱うか。扱うなら計画を返す
// （写真を含む選択で、「拡大・縮小」「余白を作る」「余白を詰める」のとき。ほかは、線の向きだけを変えるこれまでの動き）
export function edgeScale(edges) {
  const ops = edges.map(resolveEdgeOp);
  const op = ops[0];
  if (!op || !['scale', 'margin', 'trim'].includes(op.mode) || !['before', 'after'].includes(op.side)) return null;
  if (ops.some((o) => o.mode !== op.mode || o.side !== op.side)) return null;
  const sel = S.sel || [];
  if (sel.length < 2 || !hasPhoto(sel)) return null;
  const { dir } = edges[0];
  const main = { side: op.side, give: { scale: 'near', trim: 'stretch', margin: 'new' }[op.mode] };
  const cross = { side: 'auto', give: 'end' };
  const sp = dir === 'cols' ? scalePlan(sel, main, cross) : scalePlan(sel, cross, main);
  if (!sp) return null;
  if (op.mode === 'margin') sp.fmax = 1; // 余白を作るだけ（広げない）
  return Object.assign(sp, { dir, side: op.side, mode: op.mode });
}
// 線を d だけ動かしたときの倍率
export function edgeFactor(sp, d) {
  const L = sp.dir === 'rows' ? sp.r0.h : sp.r0.w;
  const want = (L + (sp.side === 'after' ? d : -d)) / L;
  sp.stuck = want > sp.fmax + 0.005 && sp.mode !== 'margin';
  return Math.max(sp.fmin, Math.min(sp.fmax, want));
}
export const stuckMsg = (sp) => `これ以上は拡大できません（${sp.tight === 'cols' ? '左右' : '上下'}に使用できる余白がありません）`;
