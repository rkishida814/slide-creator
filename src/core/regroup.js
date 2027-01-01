// 選んだ範囲が 1 つの組になるように、分割の木を、見えているボックスの位置だけから作り直す。ファイルに依存しない。
// 元の木の入れ子の形には頼らないので、見た目の並びが同じなら、どういう順に分割してあっても同じように扱える。
//
// 木の部分（tree）：{ key, rect, node（YAML に書く中身）, look（テンプレートを展開した設定）, dir: 'rows' | 'cols' | 'grid' | null,
//                    gap, fixed: [長さで固定した部分か], kids: [部分] }。dir が null のものと、kids が null のものは、中を開かない
import { parseBox } from './units.js';

const INHERIT = ['align', 'valign', 'fit', 'font', 'line_height', 'para_space'];
const round4 = (x) => Math.round(x * 10000) / 10000;
const AX = { rows: ['y', 'h'], cols: ['x', 'w'] };
const other = (d) => (d === 'rows' ? 'cols' : 'rows');

// 枠そのものに、見た目に出る設定（背景・枠線・余白）が付いているか。付いていれば、中を開くと見た目が変わる
function framed(look, unit) {
  if (look.background != null || look.border != null) return true;
  if (look.padding == null) return false;
  const p = parseBox(look.padding, unit);
  return [p.t, p.r, p.b, p.l].some((v) => Math.abs(v) > 1e-9);
}

// 外側の枠から受け継いでいた文字などの設定を、中身のほうに書く（中身に書いてあるものは変えない）
function withStyle(node, look, push) {
  const add = {};
  for (const [k, v] of Object.entries(push)) {
    if (k === 'font') add.font = { ...v, ...(look.font || {}) };
    else if (look[k] == null) add[k] = v;
  }
  const n = typeof node === 'string' ? { text: node } : node || {};
  return Object.keys(add).length ? { ...n, ...add } : n;
}

// 返す値：{ content: { split, ratio, gap, children } } か、できないとき { reason: 'frame' | 'shape' }
export function regroup(tree, selected, { unit, tol }) {
  const atoms = [];
  const groups = [];
  let blocked = false;
  const anySel = (t) => selected.has(t.key) || !!t.kids?.some(anySel);
  const allSel = (t) => (t.kids ? t.kids.every(allSel) : selected.has(t.key));

  const open = (t, push, fix, top) => {
    const look = t.look && typeof t.look === 'object' ? t.look : {};
    const sel = anySel(t);
    const can = t.dir && t.kids?.length && (top || !framed(look, unit));
    if (!can) {
      if (sel && !allSel(t)) blocked = true;
      // 大きさの無い空きは、見えず選べもしないので残さない
      if (!sel && t.empty && look.background == null && look.border == null && (t.rect.w <= 1e-3 || t.rect.h <= 1e-3)) return;
      atoms.push({ rect: t.rect, node: withStyle(t.node, look, push), sel, fix });
      return;
    }
    const from = atoms.length;
    const down = { ...push };
    if (!top) for (const k of INHERIT) if (look[k] != null) down[k] = k === 'font' ? { ...(push.font || {}), ...look.font } : look[k];
    t.kids.forEach((c, i) => open(c, down, t.dir === 'grid' ? {} : { ...fix, [t.dir]: !!t.fixed?.[i] }, false));
    // 長さの合計が枠に足りず、終わりに何も無い場所が残っているときは、空きのボックスにして位置を保つ
    if (t.dir !== 'grid') {
      const [p, l] = AX[t.dir];
      const last = t.kids[t.kids.length - 1].rect;
      const start = last[p] + last[l] + (t.gap || 0);
      const rest = t.inner[p] + t.inner[l] - start;
      if (rest > tol) atoms.push({ rect: { ...t.inner, [p]: start, [l]: rest }, node: {}, sel: false, fix: {} });
    }
    if (!sel) groups.push({ set: new Set(atoms.slice(from)), node: withStyle(t.node, look, push) });
  };
  open(tree, {}, {}, true);
  if (blocked) return { reason: 'frame' };

  const union = (as) => {
    const x = Math.min(...as.map((a) => a.rect.x));
    const y = Math.min(...as.map((a) => a.rect.y));
    return { x, y, w: Math.max(...as.map((a) => a.rect.x + a.rect.w)) - x, h: Math.max(...as.map((a) => a.rect.y + a.rect.h)) - y };
  };

  // 向き d に、端から端まで通る切れ目で分ける。切れ目が無ければ null
  const cut = (as, d) => {
    const [p, l] = AX[d];
    const s = [...as].sort((a, b) => a.rect[p] - b.rect[p] || a.rect[l] - b.rect[l]);
    const bands = [[s[0]]];
    const gaps = [];
    let end = s[0].rect[p] + s[0].rect[l];
    for (const a of s.slice(1)) {
      if (a.rect[p] >= end - tol) {
        const g = a.rect[p] - end;
        gaps.push(g > tol ? g : 0);
        bands.push([a]);
      } else bands[bands.length - 1].push(a);
      end = Math.max(end, a.rect[p] + a.rect[l]);
    }
    if (bands.length < 2) return null;
    // 間隔の違う切れ目が混ざっているときは、いちばん広い間隔の所だけで先に分ける（1 つの分割の間隔は 1 つだけ）
    const gap = Math.max(...gaps);
    const out = [bands[0]];
    gaps.forEach((g, i) => {
      if (Math.abs(g - gap) <= tol) out.push(bands[i + 1]);
      else out[out.length - 1].push(...bands[i + 1]);
    });
    return { bands: out, gap };
  };

  // 組を作る。返す値：{ node, off（位置のずれの最大）}。先に試す向きでずれが出るときは、もう一方の向きと比べて、ずれの小さいほうを使う
  const build = (as, first, top = false) => {
    if (as.length === 1) return { node: as[0].node, off: 0 };
    // 元の組がそのまま残せるときは、書いてあるとおりに残す
    const same = top ? null : groups.find((g) => g.set.size === as.length && as.every((a) => g.set.has(a)));
    if (same) return { node: same.node, off: 0 };
    const whole = union(as);
    let best = null;
    for (const d of [first, other(first)]) {
      const c = cut(as, d);
      if (!c) continue;
      const [, l] = AX[d];
      const [q, m] = AX[other(d)];
      const made = c.bands.map((b) => build(b, other(d)));
      if (made.some((x) => x === null)) continue;
      const children = made.map((x) => x.node);
      // 分けた 1 つずつが、もう一方の向きで全体の端まで届いていなければ、その分だけ伸びてずれる
      const off = Math.max(...made.map((x) => x.off), ...c.bands.map((b) => {
        const u = union(b);
        return Math.max(u[q] - whole[q], whole[q] + whole[m] - u[q] - u[m]);
      }));
      const ratio = c.bands.map((b) => {
        const len = Math.max(0, union(b)[l]);
        const fixed = b.some((a) => a.fix?.[d] && Math.abs(a.rect[l] - len) <= tol);
        return fixed ? `${round4(len)}${unit}` : round4(len);
      });
      // 全部を長さで固定しない（枠の大きさが変わったときに、伸び縮みする部分を残す）
      if (ratio.every((r) => typeof r === 'string')) ratio[ratio.length - 1] = 1;
      else if (!ratio.some((r) => typeof r === 'number' && r > 0)) ratio[ratio.findIndex((r) => typeof r === 'number')] = 1;
      if (!best || off < best.off - 1e-6) best = { node: { split: d, ratio, ...(c.gap ? { gap: `${round4(c.gap)}${unit}` } : {}), children }, off };
      if (best.off <= tol) break;
    }
    return best;
  };

  const inSel = atoms.filter((a) => a.sel);
  const rest = atoms.filter((a) => !a.sel);
  if (!inSel.length || !rest.length) return { reason: 'shape' };
  const r = union(inSel);
  const hit = (q) => q.x < r.x + r.w - tol && q.x + q.w > r.x + tol && q.y < r.y + r.h - tol && q.y + q.h > r.y + tol;
  if (rest.some((a) => hit(a.rect))) return { reason: 'shape' };
  const first = tree.dir === 'grid' ? 'rows' : tree.dir;
  const group = build(inSel, first);
  if (!group) return { reason: 'shape' };
  const fix = {};
  for (const d of ['rows', 'cols']) fix[d] = inSel.some((a) => a.fix?.[d] && Math.abs(a.rect[AX[d][1]] - r[AX[d][1]]) <= tol);
  const content = build([...rest, { rect: r, node: group.node, fix }], first, true);
  return content ? { content: content.node } : { reason: 'shape' };
}
