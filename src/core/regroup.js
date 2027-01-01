// 統合・削除・複製・行の入れ替え・コピー・貼り付けを、見えているボックスの位置だけから行う。ファイルに依存しない。
// 分割の木を、ボックスの一覧（atoms）に開き、位置を変えてから、木に組み直す。
// 元の木の入れ子の形には頼らないので、見た目の並びが同じなら、どういう順に分割してあっても結果は同じになる（SPEC.md の共通の決まり 1・2）。
//
// 木の部分（tree）：{ key, rect, inner（余白の内側）, node（YAML に書く中身）, look（テンプレートを展開した設定）,
//                    empty（見た目が空きか）, dir: 'rows' | 'cols' | 'grid' | null, fixed: [長さで固定した部分か], kids: [部分] }
// dir が null のものは、中を開かない
const INHERIT = ['align', 'valign', 'fit', 'font', 'line_height', 'para_space'];
const META = ['id', 'from_layout'];
const round4 = (x) => Math.round(x * 10000) / 10000;
const AX = { rows: ['y', 'h'], cols: ['x', 'w'] };
const other = (d) => (d === 'rows' ? 'cols' : 'rows');
const right = (r) => r.x + r.w;
const bottom = (r) => r.y + r.h;

const union = (as) => {
  const x = Math.min(...as.map((a) => a.rect.x));
  const y = Math.min(...as.map((a) => a.rect.y));
  return { x, y, w: Math.max(...as.map((a) => right(a.rect))) - x, h: Math.max(...as.map((a) => bottom(a.rect))) - y };
};
const hits = (q, r, tol) => q.x < right(r) - tol && right(q) > r.x + tol && q.y < bottom(r) - tol && bottom(q) > r.y + tol;
const sameRect = (q, r, tol) => ['x', 'y', 'w', 'h'].every((k) => Math.abs(q[k] - r[k]) <= tol);

// 枠そのものに、中を開くと失われるもの（背景・枠線）が付いているか
const framed = (look) => look.background != null || look.border != null;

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

// 木を、ボックスの一覧に開く。背景・枠線の付いた枠は、1 つのものとして扱う（中だけを選んでいるときは blocked。force なら開く）。
// 余白だけの付いた枠は、中の一部だけを選んでいるときに開く（中のボックスの位置は、組み直すときに余白として残す）
function collect(tree, selected, force) {
  const atoms = [];
  const groups = [];
  let blocked = false;
  const anySel = (t) => (t.kids ? t.kids.some(anySel) : selected.has(t.key));
  const allSel = (t) => (t.kids ? t.kids.every(allSel) : selected.has(t.key));
  const open = (t, push, fix, top) => {
    const look = t.look && typeof t.look === 'object' ? t.look : {};
    const sel = anySel(t);
    const part = sel && !allSel(t);
    const padded = !sameRect(t.rect, t.inner || t.rect, 1e-6);
    const can = t.dir && t.kids?.length && (top || part || !padded) && (top || !framed(look) || (force && part));
    if (!can) {
      if (part) blocked = true;
      // 大きさの無い空きは、見えず選べもしないので残さない
      if (!sel && t.empty && (t.rect.w <= 1e-3 || t.rect.h <= 1e-3)) return;
      atoms.push({ rect: t.rect, node: withStyle(t.node, look, push), sel, fix, empty: !!t.empty });
      return;
    }
    const from = atoms.length;
    const down = { ...push };
    if (!top) for (const k of INHERIT) if (look[k] != null) down[k] = k === 'font' ? { ...(push.font || {}), ...look.font } : look[k];
    t.kids.forEach((c, i) => open(c, down, t.dir === 'grid' ? {} : { ...fix, [t.dir]: !!t.fixed?.[i] }, false));
    const meta = Object.fromEntries(META.filter((k) => t.node?.[k] != null).map((k) => [k, t.node[k]]));
    if (!top) groups.push({ set: new Set(atoms.slice(from)), node: withStyle(t.node, look, push), meta, inner: t.inner || t.rect });
  };
  open(tree, {}, {}, true);
  return { atoms, groups, blocked };
}

// 位置を変えたボックス。from は元のボックス（新しく足したものには無い）
const place = (a, rect, extra = {}) => ({ ...a, rect, from: a.from || a, ...extra });
const blank = (rect) => ({ rect, node: {}, sel: false, fix: {}, empty: true, added: true });

// ボックスの一覧を、region をちょうど占める木に組む。できなければ null
function assemble(atoms, groups, region, first, { unit, tol }) {
  const usedMeta = new Set();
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
    const out = [[...bands[0]]];
    gaps.forEach((g, i) => {
      if (Math.abs(g - gap) <= tol) out.push([...bands[i + 1]]);
      else out[out.length - 1].push(...bands[i + 1]);
    });
    return { bands: out, gap };
  };
  // 中身の範囲 inner が region より小さければ、その差を余白にする（位置と大きさを変えないため）
  const padOf = (reg, inner) => {
    const v = [inner.y - reg.y, right(reg) - right(inner), bottom(reg) - bottom(inner), inner.x - reg.x].map((x) => (x > tol ? round4(x) : 0));
    return v.some((x) => x > 0) ? { padding: v } : {};
  };
  // 元の枠のうち、中のボックスがそろって、形を変えずに残っているもの
  const intact = (as, reg) => {
    for (const g of groups) {
      if (g.set.size !== as.length || !as.every((a) => !a.edited && !a.added && g.set.has(a.from || a))) continue;
      const o = (as[0].from || as[0]).rect;
      const dx = as[0].rect.x - o.x;
      const dy = as[0].rect.y - o.y;
      const moved = (q) => ({ ...q, x: q.x + dx, y: q.y + dy });
      if (!as.every((a) => sameRect(a.rect, moved((a.from || a).rect), 1e-6))) continue;
      const inner = moved(g.inner);
      if (inner.x < reg.x - tol || inner.y < reg.y - tol || right(inner) > right(reg) + tol || bottom(inner) > bottom(reg) + tol) continue;
      const { padding, ...rest } = g.node;
      return { ...rest, ...padOf(reg, inner) };
    }
    return null;
  };
  // 分け方 bands が、元の枠をいくつ割ってしまうか（少ないほうを選び、元の組み方をなるべく残す）
  const breaks = (as, bands) => {
    const at = new Map();
    bands.forEach((b, i) => b.forEach((a) => at.set(a.from || a, i)));
    return groups.filter((g) => {
      const on = [...g.set].filter((a) => at.has(a));
      return on.length < as.length && new Set(on.map((a) => at.get(a))).size > 1;
    }).length;
  };
  const metaOf = (as) => {
    const old = new Set(as.filter((a) => !a.added).map((a) => a.from || a));
    const g = groups.find((x) => Object.keys(x.meta).length && !usedMeta.has(x) && old.size === x.set.size && [...old].every((a) => x.set.has(a)));
    if (!g) return {};
    usedMeta.add(g);
    return g.meta;
  };
  const build = (as, reg, dir, top = false) => {
    if (!top) {
      const same = intact(as, reg);
      if (same) return same;
    }
    const u = union(as);
    const pad = padOf(reg, u);
    if (as.length === 1) return pad.padding || top ? { split: dir, ...pad, children: [as[0].node] } : as[0].node;
    const ways = [dir, other(dir)].map((d) => ({ d, c: cut(as, d) })).filter((w) => w.c);
    if (!ways.length) return null;
    if (ways.length > 1) {
      for (const w of ways) w.n = breaks(as, w.c.bands);
      if (ways[1].n < ways[0].n) ways.reverse();
    }
    const { d, c } = ways[0];
    const [p, l] = AX[d];
    const [q, m] = AX[other(d)];
    const meta = top ? {} : metaOf(as);
    const children = [];
    const ratio = [];
    for (const b of c.bands) {
      const v = union(b);
      const child = build(b, { [p]: v[p], [l]: v[l], [q]: u[q], [m]: u[m] }, other(d));
      if (child === null) return null;
      children.push(child);
      const fixed = b.some((a) => a.fix?.[d] && Math.abs(a.rect[l] - v[l]) <= tol);
      ratio.push(fixed ? `${round4(v[l])}${unit}` : round4(Math.max(0, v[l])));
    }
    // 全部を長さで固定しない（枠の大きさが変わったときに、伸び縮みする部分を残す。空きがあれば空き、無ければ最後）
    if (!ratio.some((r) => typeof r === 'number' && r > 0)) {
      let i = ratio.length - 1;
      c.bands.forEach((b, j) => {
        if (b.every((a) => a.empty)) i = j;
      });
      ratio[i] = 1;
    }
    return { ...meta, split: d, ratio, ...(c.gap ? { gap: `${round4(c.gap)}${unit}` } : {}), ...pad, children };
  };
  return build(atoms, region, first, true);
}

// 範囲 r の下を、r の左右の端の間で、端から端まで通る切れ目で区切った段の一覧（上から順）
//   fits：はみ出すボックスが無い　　free：空きだけでできていて、段の高さいっぱいにある
function bandsBelow(atoms, r, tol) {
  const over = atoms.filter((a) => a.rect.x < right(r) - tol && right(a.rect) > r.x + tol && a.rect.y >= bottom(r) - tol)
    .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  const out = [];
  for (const a of over) {
    const last = out[out.length - 1];
    if (last && a.rect.y < last.y1 - tol) {
      last.atoms.push(a);
      last.y1 = Math.max(last.y1, bottom(a.rect));
    } else out.push({ atoms: [a], y0: a.rect.y, y1: bottom(a.rect) });
  }
  for (const b of out) {
    b.fits = b.atoms.every((a) => a.rect.x >= r.x - tol && right(a.rect) <= right(r) + tol);
    b.free = b.atoms.every((a) => a.empty && Math.abs(a.rect.y - b.y0) <= tol && Math.abs(bottom(a.rect) - b.y1) <= tol);
  }
  return out;
}
const shift = (a, dy) => place(a, { ...a.rect, y: a.rect.y + dy });

// 範囲 r のボックス gone を消し、真下のボックスを、大きさを変えずに上へ詰める。何も変わらなければ null
function removeRect(atoms, gone, r, tol) {
  const rest = atoms.filter((a) => !gone.includes(a));
  const bands = bandsBelow(rest, r, tol);
  const n = bands.findIndex((b) => !b.fits);
  const move = n < 0 ? bands : bands.slice(0, n);
  if (!move.length) return gone.every((a) => a.empty) ? null : [...rest, blank(r)];
  const dy = r.y - move[0].y0;
  const end = move[move.length - 1];
  const moving = new Set(move.flatMap((b) => b.atoms));
  const still = rest.filter((a) => !moving.has(a));
  // 下の端が空き 1 つなら、つなげる。そうでなければ、新しい空きを置く
  const join = end.free && end.atoms.length === 1 ? end.atoms[0] : null;
  const list = [...moving].map((a) => (a === join ? place(a, { ...a.rect, y: a.rect.y + dy, h: a.rect.h - dy }, { edited: true, fix: { ...a.fix, rows: false } }) : shift(a, dy)));
  if (!join) list.push(blank({ x: r.x, y: end.y1 - r.h, w: r.w, h: r.h }));
  return [...still, ...list];
}

// 範囲 r のボックス src を、すぐ下に写す。真下のボックスを下へずらし、いちばん近い空きから縮める。空きが足りなければ null
function copyBelow(atoms, src, r, tol, clean) {
  const bands = bandsBelow(atoms.filter((a) => !src.includes(a)), r, tol);
  if (!bands.length) return null;
  const gap = Math.max(0, bands[0].y0 - bottom(r));
  let need = r.h + gap;
  const out = new Map(); // 置き換えるボックス → 置き換えたあとの一覧
  for (let i = 0; i < bands.length && need > tol; i++) {
    const b = bands[i];
    if (!b.free) {
      if (!b.fits) return null;
      for (const a of b.atoms) out.set(a, [shift(a, need)]);
      continue;
    }
    const h = b.y1 - b.y0;
    const c = Math.min(h, need); // この段の空きから使う高さ
    const whole = h - c <= tol;
    for (const a of b.atoms) {
      const q = a.rect;
      const list = [];
      // 左右にはみ出した空きは、使う高さの分だけを切り分けて残す
      if (q.x < r.x - tol) list.push(blank({ x: q.x, y: q.y, w: r.x - q.x, h: c }));
      if (right(q) > right(r) + tol) list.push(blank({ x: right(r), y: q.y, w: right(q) - right(r), h: c }));
      if (!whole) list.push(place(a, { ...q, y: q.y + c, h: q.h - c }, { edited: true }));
      out.set(a, list);
    }
    need -= c;
    if (whole && need > tol) need = Math.max(0, need - (bands[i + 1] ? Math.max(0, bands[i + 1].y0 - b.y1) : 0));
  }
  if (need > tol) return null;
  const dy = r.h + gap;
  const copies = src.map((a) => ({ ...a, rect: { ...a.rect, y: a.rect.y + dy }, node: clean(a.node), fix: { ...a.fix, rows: true }, sel: false, added: true }));
  return [...atoms.flatMap((a) => out.get(a) || [a]), ...copies];
}

// 範囲 r と入れ替えられる行（r と左右の端がそろう段）の一覧。[{ rect, up }]
function rowsOf(atoms, src, r, tol) {
  const rest = atoms.filter((a) => !src.includes(a));
  const side = (as, q) => {
    const bands = bandsBelow(as, q, tol);
    const n = bands.findIndex((b) => !b.fits);
    return n < 0 ? bands : bands.slice(0, n);
  };
  const flip = (q) => ({ ...q, y: -q.y - q.h });
  const row = (b) => ({ x: r.x, y: b.y0, w: r.w, h: b.y1 - b.y0 });
  const lower = side(rest, r).map((b) => ({ rect: row(b), up: false }));
  const upper = side(rest.map((a) => ({ ...a, rect: flip(a.rect) })), flip(r)).map((b) => ({ rect: flip(row(b)), up: true }));
  return [...upper, ...lower];
}
function swapRow(atoms, src, r, row, tol) {
  const t = row.rect;
  const within = (a, q) => a.rect.x >= q.x - tol && right(a.rect) <= right(q) + tol && a.rect.y >= q.y - tol && bottom(a.rect) <= bottom(q) + tol;
  const mid = row.up ? { x: r.x, w: r.w, y: bottom(t), h: r.y - bottom(t) } : { x: r.x, w: r.w, y: bottom(r), h: t.y - bottom(r) };
  return atoms.map((a) => {
    if (src.includes(a)) return shift(a, row.up ? t.y - r.y : bottom(t) - bottom(r));
    if (within(a, t)) return shift(a, row.up ? bottom(r) - bottom(t) : r.y - t.y);
    if (mid.h > tol && within(a, mid)) return shift(a, row.up ? r.h - t.h : t.h - r.h);
    return a;
  });
}

// 範囲 r の中に、選んでいないボックスが入っていないか
const solid = (src, atoms, r, tol) => !atoms.some((a) => !src.includes(a) && hits(a.rect, r, tol));

// 入れ替えられる行の一覧（ドラッグ中に、落とす先を示すため）
export function swapTargets(tree, selected, { tol }) {
  const { atoms, blocked } = collect(tree, selected, false);
  const src = atoms.filter((a) => a.sel);
  if (blocked || !src.length) return [];
  const r = union(src);
  return solid(src, atoms, r, tol) ? rowsOf(atoms, src, r, tol) : [];
}

// op に従って、木 tree を組み直す。selected は選んだボックスの key
//   { type: 'group' }          選んだ範囲を、1 つの組にする（見た目は変えない）
//   { type: 'replace', node }  選んだ範囲を、node を入れた 1 つのボックスにする（統合・貼り付け）
//   { type: 'remove' }         選んだボックスを消し、真下を詰める
//   { type: 'copy', clean }    選んだボックスを、すぐ下に写す（clean は、写す中身から名前を外す処理）
//   { type: 'swap', rect }     選んだ範囲と、rect の行を入れ替える
//   { type: 'pick' }           選んだボックスだけを、1 つの中身として取り出す
// 返す値：{ content } か、できない理由 { reason: 'frame' | 'rect' | 'shape' | 'room' | 'none' | 'all' | 'row' }
export function regroup(tree, selected, op, { unit, tol }) {
  const { atoms, groups, blocked } = collect(tree, selected, op.type === 'pick');
  if (blocked) return { reason: 'frame' };
  const opt = { unit, tol };
  const src = atoms.filter((a) => a.sel);
  const rest = atoms.filter((a) => !a.sel);
  if (!src.length) return { reason: 'none' };
  const r = union(src);
  const first = tree.dir === 'grid' || !tree.dir ? 'rows' : tree.dir;
  const region = tree.inner || tree.rect;
  const done = (list) => {
    const content = assemble(list, groups, region, first, opt);
    return content ? { content } : { reason: 'shape' };
  };

  if (op.type === 'pick') {
    const holes = rest.filter((a) => hits(a.rect, r, tol)).map((a) => {
      const x = Math.max(a.rect.x, r.x);
      const y = Math.max(a.rect.y, r.y);
      return blank({ x, y, w: Math.min(right(a.rect), right(r)) - x, h: Math.min(bottom(a.rect), bottom(r)) - y });
    });
    const content = assemble([...src, ...holes], groups, r, first, opt);
    return content ? { content } : { reason: 'shape' };
  }
  const ok = solid(src, atoms, r, tol);
  if (op.type === 'remove') {
    if (!rest.length) return { reason: 'all' };
    if (ok) {
      const list = removeRect(atoms, src, r, tol);
      return list ? done(list) : { reason: 'none' };
    }
    // 長方形でないとき：下のものから 1 つずつ消す
    let list = atoms;
    let changed = false;
    for (const a of [...src].sort((p, q) => q.rect.y - p.rect.y || p.rect.x - q.rect.x)) {
      const now = list.find((x) => (x.from || x) === a);
      const next = now && removeRect(list, [now], now.rect, tol);
      if (next) {
        list = next;
        changed = true;
      }
    }
    return changed ? done(list) : { reason: 'none' };
  }
  if (!ok) return { reason: 'rect' };
  if (op.type === 'copy') {
    const list = copyBelow(atoms, src, r, tol, op.clean);
    return list ? done(list) : { reason: 'room' };
  }
  if (op.type === 'swap') {
    const row = rowsOf(atoms, src, r, tol).find((x) => sameRect(x.rect, op.rect, tol * 2));
    return row ? done(swapRow(atoms, src, r, row, tol)) : { reason: 'row' };
  }
  const node = op.type === 'group' ? assemble(src, groups, r, first, opt) : op.node;
  if (node == null) return { reason: 'shape' };
  const fix = {};
  for (const d of ['rows', 'cols']) fix[d] = src.some((a) => a.fix?.[d] && Math.abs(a.rect[AX[d][1]] - r[AX[d][1]]) <= tol);
  return done([...rest, { rect: r, node, fix, sel: true, added: true, empty: false }]);
}
