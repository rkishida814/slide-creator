// 画像の背景の削除。なぞった線（印）から、消す範囲を決める。元の画像は変えない。
//   image_cutout: [{ mode, width, spread, pts }, …]（描いた順）
//     mode   … remove（ここは背景。消す）/ keep（ここは残す）/ edge（またいで消さない境界の線。片側が背景、反対側が残す部分）
//     width  … 筆の太さ（画像の幅に対する割合）。edge では使わない
//     spread … 似た色へ広げる強さ（0〜100）。0 なら、なぞった所だけ
//     pts    … [x, y, x, y, …]。元の画像（回転・反転する前）の中の割合
// 決め方：印の画素から、色の近い隣へ順に広げる。どこまで広がるかは、途中でいちばん大きかった色の違いで決まる。
//   印の色だけでなく、途中で通った色との違いも数える（中間の色に置いた印から、暗い背景を渡って、明るい対象へ届くのを防ぐ）。
//   「消す」と「残す」が出会った所は、色の違いの小さいほうが取る。境界の線は越えない。
//   境界の線は、近くにある画像の輪郭に合わせてから使う（cutEdge）。先に「消す」が届いた側を背景とし、反対側を「残す」、
//   背景の側を「消す」の印として、もう一度広げる（線の端やすき間を回り込んで、反対側の対象まで消えるのを防ぐ）。
// ファイルに依存しない。
export const CUT_MAX = 1000; // 計算に使う画像の、長い辺の画素数
export const CUT_MODES = ['remove', 'keep', 'edge'];
const AROUND = [[3, 0], [-3, 0], [0, 3], [0, -3], [2, 2], [2, -2], [-2, 2], [-2, -2]];
const HOLD = 20; // 境界の線から決めた「残す」が、1 度に越えられる色の違いの限度
const TOP = 200; // 色の違いの段階の数（TOP が、広げる限度）

// 使える印だけを返す。無ければ null
export function cutMarksOf(node) {
  const list = Array.isArray(node?.image_cutout) ? node.image_cutout : [];
  const ok = list.filter((m) => m && CUT_MODES.includes(m.mode) && Array.isArray(m.pts) && m.pts.length >= (m.mode === 'edge' ? 4 : 2) && m.pts.length % 2 === 0 && m.pts.every((v) => Number.isFinite(v)));
  // 「消す」が無ければ、何も消えない
  return ok.some((m) => m.mode === 'remove') ? ok : null;
}

// 背景を消した画像を引く鍵。同じ画像・同じ印なら同じ
export function cutKey(src, marks) {
  let a = 0x811c9dc5;
  let b = 0x1b873593;
  for (const c of JSON.stringify(marks.map((m) => [m.mode, m.width ?? 0, m.spread ?? 0, m.pts]))) {
    const v = c.charCodeAt(0);
    a = Math.imul(a ^ v, 16777619);
    b = Math.imul(b ^ v, 2654435761) + 1;
  }
  return `${src}\u0000cut:${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}

// 画素（RGBA）を、広げる計算に使う色（明るさと色みの 3 つの値。差がおよそ見た目の違いになる）に直す。細かいざらつきは 3×3 の平均でならす
export function cutPrepare(rgba, w, h) {
  const n = w * h;
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) lut[i] = i <= 10 ? i / 3294.6 : ((i / 255 + 0.055) / 1.055) ** 2.4;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const raw = new Float32Array(n * 3);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const R = lut[rgba[j]];
    const G = lut[rgba[j + 1]];
    const B = lut[rgba[j + 2]];
    const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
    const y = f(0.2126 * R + 0.7152 * G + 0.0722 * B);
    const z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
    // 影やむらで変わりやすい明るさより、色みの違いを重く見る
    raw[i * 3] = 0.8 * (116 * y - 16);
    raw[i * 3 + 1] = 2 * 500 * (x - y);
    raw[i * 3 + 2] = 2 * 200 * (y - z);
  }
  const lab = new Float32Array(n * 3);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(w - 1, x + 1);
      let a = 0;
      let b = 0;
      let c = 0;
      for (let v = y0; v <= y1; v++) for (let u = x0; u <= x1; u++) {
        const k = (v * w + u) * 3;
        a += raw[k];
        b += raw[k + 1];
        c += raw[k + 2];
      }
      const m = (y1 - y0 + 1) * (x1 - x0 + 1);
      const k = (y * w + x) * 3;
      lab[k] = a / m;
      lab[k + 1] = b / m;
      lab[k + 2] = c / m;
    }
  }
  return { w, h, lab };
}

// 折れ線の上の画素を 1 つずつ fn(x, y) に渡す（斜めにはつながる。上下左右に広がるものは、この線を越えられない）
function walkLine(pts, w, h, fn) {
  const px = (i) => [Math.floor(Math.min(0.999999, Math.max(0, pts[i])) * w), Math.floor(Math.min(0.999999, Math.max(0, pts[i + 1])) * h)];
  let [x, y] = px(0);
  fn(x, y);
  for (let i = 2; i < pts.length; i += 2) {
    const [x1, y1] = px(i);
    const dx = Math.abs(x1 - x);
    const dy = -Math.abs(y1 - y);
    const sx = x < x1 ? 1 : -1;
    const sy = y < y1 ? 1 : -1;
    let e = dx + dy;
    while (x !== x1 || y !== y1) {
      const e2 = 2 * e;
      if (e2 >= dy) { e += dy; x += sx; }
      if (e2 <= dx) { e += dx; y += sy; }
      fn(x, y);
    }
  }
}

// 折れ線の両端を、端の向き（端から 15 画素ほどの間の向き）のまま、画像の端まで延ばした線
function rays(pts, w, h) {
  const P = [];
  for (let i = 0; i < pts.length; i += 2) P.push([pts[i] * w, pts[i + 1] * h]);
  return [P, [...P].reverse()].map((q) => {
    const a = q[0];
    const b = q.find((p) => Math.hypot(p[0] - a[0], p[1] - a[1]) >= 15) || q[q.length - 1];
    const dx = a[0] - b[0];
    const dy = a[1] - b[1];
    if (!Math.hypot(dx, dy)) return null;
    const t = Math.min(dx ? ((dx > 0 ? w : 0) - a[0]) / dx : Infinity, dy ? ((dy > 0 ? h : 0) - a[1]) / dy : Infinity);
    return [a[0] / w, a[1] / h, (a[0] + dx * t) / w, (a[1] + dy * t) / h];
  }).filter(Boolean);
}

// 境界の線を、近くにある画像の輪郭に合わせる。{ line: 線の画素 [x, y] の並び, flat: 線の両側がほぼ同じ色の所か, plain: 線の全体がそうか } を返す
//   線の各点から、線に直角な向きに SNAP 画素までの範囲で、両側の色がいちばん違う位置を探す。隣どうしの位置が飛ばないように、線の全体でまとめて選ぶ。
//   輪郭が見つからない所は、なぞったままの位置になる
const SNAP = 10;
const traced = new WeakMap(); // 画像の色 → 線の座標 → 結果
export function cutEdge(P, pts) {
  const { w, h, lab } = P;
  if (!traced.has(P)) traced.set(P, new Map());
  const memo = traced.get(P);
  const key = pts.join();
  if (memo.has(key)) return memo.get(key);
  const raw = [];
  walkLine(pts, w, h, (x, y) => raw.push([x, y]));
  const n = raw.length;
  // 手のぶれで向きが乱れないように、前後 12 画素で線の向きを測る
  const normal = (line, i, D) => {
    const a = line[Math.max(0, i - D)];
    const b = line[Math.min(line.length - 1, i + D)];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return len ? [-(b[1] - a[1]) / len, (b[0] - a[0]) / len] : [0, 0];
  };
  const at = (x, y) => Math.min(h - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x)));
  const gap = (x, y, [nx, ny], o) => {
    const a = at(x + nx * o, y + ny * o) * 3;
    const b = at(x - nx * o, y - ny * o) * 3;
    return Math.hypot(lab[a] - lab[b], lab[a + 1] - lab[b + 1], lab[a + 2] - lab[b + 2]);
  };
  const K = 2 * SNAP + 1;
  const back = [];
  let sum = new Float64Array(K);
  for (let i = 0; i < n; i++) {
    const [x, y] = raw[i];
    const v = normal(raw, i, 12);
    const next = new Float64Array(K);
    const from = new Int8Array(K);
    for (let c = 0; c < K; c++) {
      const o = c - SNAP;
      let top = -Infinity;
      if (!i) top = 0;
      else for (let d = -1; d <= 1; d++) {
        const p = c + d;
        if (p < 0 || p >= K) continue;
        const t = sum[p] - (d ? 3 : 0);
        if (t > top) { top = t; from[c] = d; }
      }
      next[c] = top + Math.min(25, gap(x + v[0] * o, y + v[1] * o, v, 2)) - 0.3 * Math.abs(o);
    }
    back.push(from);
    sum = next;
  }
  let c = sum.indexOf(Math.max(...sum));
  const moved = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    const v = normal(raw, i, 12);
    const o = c - SNAP;
    moved[i] = [(Math.min(w - 1, Math.max(0, raw[i][0] + v[0] * o)) + 0.5) / w, (Math.min(h - 1, Math.max(0, raw[i][1] + v[1] * o)) + 0.5) / h];
    c += back[i][c];
  }
  const line = [];
  walkLine(moved.flat(), w, h, (x, y) => {
    const q = line[line.length - 1];
    if (!q || q[0] !== x || q[1] !== y) line.push([x, y]);
  });
  // 前後 10 画素の平均の色で、両側を比べる
  const side = [1, -1].map((s) => line.map(([x, y], i) => {
    const v = normal(line, i, 4);
    return at(x + v[0] * 3 * s, y + v[1] * 3 * s) * 3;
  }));
  const flat = line.map((_, i) => {
    const d = [0, 0, 0];
    const a = Math.max(0, i - 10);
    const b = Math.min(line.length - 1, i + 10);
    for (let v = a; v <= b; v++) for (let k = 0; k < 3; k++) d[k] += lab[side[0][v] + k] - lab[side[1][v] + k];
    const one = Math.hypot(...[0, 1, 2].map((k) => lab[side[0][i] + k] - lab[side[1][i] + k]));
    return Math.min(one, Math.hypot(...d) / (b - a + 1)) < 3;
  });
  const out = { line, flat, plain: flat.every(Boolean) };
  if (memo.size > 60) memo.clear();
  memo.set(key, out);
  return out;
}

// 印の画素：mark[画素] = 印の番号 + 1（あとに描いたものが勝つ）、wall[画素] = 1（境界の線）、2（両側が同じ色の線の、両端をまっすぐ延ばした線。hintSides の「残す」の印だけが越えられない）
function rasterize(marks, P) {
  const { w, h } = P;
  const mark = new Int32Array(w * h);
  const wall = new Uint8Array(w * h);
  marks.forEach((m, k) => {
    if (m.mode === 'edge') {
      const e = cutEdge(P, m.pts);
      if (e.plain) for (const ray of rays(m.pts, w, h)) walkLine(ray, w, h, (x, y) => (wall[y * w + x] ||= 2));
      for (const [x, y] of e.line) wall[y * w + x] = 1;
      return;
    }
    const r = Math.max(0, ((Number(m.width) || 0) * w) / 2 - 0.5);
    const R = Math.ceil(r);
    walkLine(m.pts, w, h, (cx, cy) => {
      for (let v = Math.max(0, cy - R); v <= Math.min(h - 1, cy + R); v++) {
        for (let u = Math.max(0, cx - R); u <= Math.min(w - 1, cx + R); u++) {
          if ((u - cx) ** 2 + (v - cy) ** 2 <= r * r + 0.3) mark[v * w + u] = k + 1;
        }
      }
    });
  });
  return { mark, wall };
}

// 印から広げる。owner：画素を取った印の番号 + 1（どれも届かなければ 0）、when：届いた順番
function grow({ w, h, lab }, mark, wall, reach, opt) {
  const { seed } = opt;
  const n = w * h;
  const owner = new Int32Array(n);
  const from = new Int32Array(n); // 広がりの元になった印の画素（色を比べる相手）
  const far = new Int32Array(n); // ここまでの道で、印の色からいちばん離れた色の画素
  const best = new Uint8Array(n).fill(255);
  const done = new Uint8Array(n);
  const when = new Int32Array(n);
  const q = Array.from({ length: TOP + 1 }, () => []);
  for (let i = 0; i < n; i++) if (mark[i]) {
    owner[i] = mark[i];
    from[i] = i;
    far[i] = i;
    best[i] = 0;
    q[0].push(i);
  }
  let no = 0;
  const diff = (i, j) => Math.hypot(lab[i * 3] - lab[j * 3], lab[i * 3 + 1] - lab[j * 3 + 1], lab[i * 3 + 2] - lab[j * 3 + 2]);
  for (let lv = 0; lv <= TOP; lv++) {
    const list = q[lv];
    for (let c = 0; c < list.length; c++) {
      const p = list[c];
      if (done[p] || best[p] !== lv) continue;
      done[p] = 1;
      when[p] = ++no;
      const lim = reach[owner[p]];
      if (!(lim > 0) || wall[p] === 1 || (wall[p] && owner[p] === seed)) continue; // 線の上に置いた印からは広げない（線の両側に広がってしまうため）
      const x = p % w;
      for (let d = 0; d < 4; d++) {
        const j = d === 0 ? (x > 0 ? p - 1 : -1) : d === 1 ? (x < w - 1 ? p + 1 : -1) : d === 2 ? p - w : p + w;
        if (j < 0 || j >= n || done[j] || wall[j] === 1) continue;
        // 輪郭の段差：隣だけでなく、3 画素以内の、もう取った画素とも比べる（ぼけた輪郭を、少しずつ登って越えないように）
        let step = diff(p, j);
        const jx = j % w;
        const jy = (j - jx) / w;
        for (const [dx, dy] of AROUND) {
          const u = jx + dx;
          const v = jy + dy;
          if (u < 0 || v < 0 || u >= w || v >= h) continue;
          const k = v * w + u;
          if (done[k] && owner[k] === owner[p] && wall[k] !== 1) step = Math.max(step, diff(k, j));
        }
        // それに、印の色・途中で通った色との違いを足す
        const cost = (step + 0.6 * Math.max(diff(from[p], j), diff(far[p], j))) / lim;
        if (owner[p] === seed && opt.sure[j] < opt.limit) continue;
        if (cost > 1 || (owner[p] === seed && cost * lim > HOLD)) continue;
        // 境界の線から決めた「残す」は、線の近くだけに効かせる（離れた背景まで戻さないため）
        if (owner[p] === seed) {
          const f = from[p];
          if (Math.hypot((j % w) - (f % w), Math.floor(j / w) - Math.floor(f / w)) > opt.near[f]) continue;
        }
        const nl = Math.max(lv, Math.round(cost * TOP));
        if (nl >= best[j]) continue;
        best[j] = nl;
        owner[j] = owner[p];
        from[j] = from[p];
        far[j] = diff(from[p], j) > diff(from[p], far[p]) ? j : far[p];
        q[nl].push(j);
      }
    }
    q[lv] = null;
  }
  return { owner, when, best };
}

// 境界の線ごとに、背景の側を決め、反対側の画素に「残す」の印（番号 seed）を、背景の側に「消す」の印（seed + 1）を置く。
// rest：まだ印を置いていない線。one なら、「消す」がいちばん先に届いた線だけに置く。置いた線を rest から外し、置いたら true
function hintSides(rest, one, g, mark, wall, isRemove, opt, P, g0) {
  const { seed } = opt;
  const { w, h } = P;
  const hit = [];
  for (const m of rest) {
    const { line, flat, plain } = cutEdge(P, m.pts);
    const sides = [[], []];
    const D = 4; // 向きを測る画素の間隔
    line.forEach(([x, y], i) => {
      if (flat[i] && !plain) return; // 両側が同じ色の所は、輪郭から外れた所とみて使わない
      const a = line[Math.max(0, i - D)];
      const b = line[Math.min(line.length - 1, i + D)];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!len) return;
      const nx = -(b[1] - a[1]) / len;
      const ny = (b[0] - a[0]) / len;
      [1, -1].forEach((s, k) => {
        for (const o of [2, 3]) {
          const u = Math.round(x + nx * o * s);
          const v = Math.round(y + ny * o * s);
          if (u >= 0 && v >= 0 && u < w && v < h && wall[v * w + u] !== 1) sides[k].push([v * w + u, i, o]);
        }
      });
    });
    // 「消す」が先に届いた側を背景とする（あとから反対側へ回り込んだ分に左右されないように、早く届いた 5 画素で比べる）
    const [a, b] = sides.map((s) => s.map(([p]) => (isRemove[g.owner[p]] ? g.when[p] : Infinity)).sort((x, y) => x - y)[Math.min(4, s.length - 1)] ?? Infinity);
    const when = Math.min(a, b);
    const score = a === b ? 0 : a < b ? 1 : -1;
    if (score) hit.push({ m, sides, score, when, plain, reach: plain ? line.length / 4 : Infinity });
  }
  hit.sort((a, b) => a.when - b.when);
  let put = false;
  for (const { m, sides, score, plain, reach } of one ? hit.slice(0, 1) : hit) {
    rest.splice(rest.indexOf(m), 1);
    // 線が無いとした場合に、「消す」が反対側へ届き始める段階。それより先に届く所は、背景とみて「残す」を広げない
    if (!plain) {
      const lv = (score > 0 ? sides[1] : sides[0]).map(([p]) => (isRemove[g0.owner[p]] ? g0.best[p] : 255)).sort((a, b) => a - b);
      const turn = lv[Math.floor(lv.length * 0.2)] * 0.7;
      opt.limit = Math.min(opt.limit, turn);
    }
    [[score > 0 ? 1 : 0, seed], [score > 0 ? 0 : 1, seed + 1]].forEach(([k, id]) => sides[k].forEach(([p]) => {
      if (mark[p] || (id === seed && opt.sure[p] < opt.limit)) return;
      mark[p] = id;
      opt.near[p] = reach;
      put = true;
    }));
  }
  return put;
}

/**
 * 消す画素を決める。
 * @param P     cutPrepare の結果
 * @param marks cutMarksOf の結果
 * @returns Uint8Array（1 = 消す）
 */
export function cutMask(P, marks) {
  const { w, h, lab } = P;
  const n = w * h;
  const out = new Uint8Array(n);
  if (!marks) return out;
  const { mark, wall } = rasterize(marks, P);
  const isRemove = [false, ...marks.map((m) => m.mode === 'remove'), false, true];
  const reach = [0, ...marks.map((m) => Math.min(100, Math.max(0, Number(m.spread) || 0)))];
  const seed = marks.length + 1;
  reach[seed] = reach[seed + 1] = Math.max(...marks.map((m, i) => (m.mode === 'remove' ? reach[i + 1] : 0)));
  // 境界の線から決めた「残す」の印（seed）の広げ方：
  //   near  … 効く距離（印の画素ごと）
  //   sure  … 線の両側に印を置く前に「消す」が届いた段階。limit より先に届いた所へは「残す」を広げない（確かな背景とみる）
  const opt = { seed, near: new Float32Array(n), sure: new Uint8Array(n).fill(255), limit: 0 };
  let g = grow(P, mark, wall, reach, opt);
  const g0 = g;
  for (let i = 0; i < n; i++) if (isRemove[g.owner[i]]) opt.sure[i] = g.best[i];
  opt.limit = 255;
  // 境界の線は、消える範囲を減らすだけにする：線の両側の印を置く前に「消す」が届く範囲（「残す」が無いとした場合）を、限りにする
  let first = g.owner;
  if (marks.some((m) => m.mode === 'edge') && marks.some((m) => m.mode === 'keep')) {
    first = grow(P, mark.map((v) => (isRemove[v] ? v : 0)), wall, reach, opt).owner;
  }
  // 先に 1 本だけ側を決めて広げ直し、そのあとで残りの線を決める（線のすき間から対象に入った「消す」で、ほかの線の側を取り違えないように）
  const rest = marks.filter((m) => m.mode === 'edge');
  for (const one of [true, false]) if (rest.length && hintSides(rest, one, g, mark, wall, isRemove, opt, P, g0)) g = grow(P, mark, wall, reach, opt);
  for (let i = 0; i < n; i++) out[i] = isRemove[g.owner[i]] && isRemove[first[i]] ? 1 : 0;
  // 境界の線の上の画素は、両側のうち、色の近いほうに入れる
  const side = [];
  for (let i = 0; i < n; i++) {
    if (wall[i] !== 1 || mark[i]) continue;
    const x = i % w;
    const y = (i - x) / w;
    let d0 = Infinity;
    let d1 = Infinity;
    for (let v = Math.max(0, y - 2); v <= Math.min(h - 1, y + 2); v++) for (let u = Math.max(0, x - 2); u <= Math.min(w - 1, x + 2); u++) {
      const j = v * w + u;
      if (wall[j] === 1) continue;
      const d = Math.hypot(lab[i * 3] - lab[j * 3], lab[i * 3 + 1] - lab[j * 3 + 1], lab[i * 3 + 2] - lab[j * 3 + 2]);
      if (out[j]) d1 = Math.min(d1, d);
      else d0 = Math.min(d0, d);
    }
    if (d1 < d0) side.push(i);
  }
  for (const i of side) out[i] = 1;
  // 消した範囲の中に残った、ごみのような小さい点も消す（「残す」が届いた所は残す）
  if (reach.some((v, k) => v > 0 && isRemove[k])) {
    const small = Math.max(8, n * 0.0005);
    const seen = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (out[i] || seen[i]) continue;
      const list = [i];
      let kept = false;
      seen[i] = 1;
      for (let c = 0; c < list.length; c++) {
        const p = list[c];
        if ((g.owner[p] && !isRemove[g.owner[p]]) || wall[p] === 1) kept = true;
        const x = p % w;
        for (const j of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) if (j >= 0 && j < n && !out[j] && !seen[j]) {
          seen[j] = 1;
          list.push(j);
        }
      }
      if (!kept && list.length <= small) for (const p of list) out[p] = 1;
    }
  }
  return out;
}

// 残す濃さ（0〜255）。縁を 1 画素分なめらかにし、背景の色が縁に残らないように、わずかに内側へ寄せる
export function cutAlpha(mask, w, h) {
  const a = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (mask[i]) continue;
    let s = 0;
    for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) {
      const X = Math.min(w - 1, Math.max(0, x + u));
      const Y = Math.min(h - 1, Math.max(0, y + v));
      s += mask[Y * w + X] ? 0 : 1;
    }
    a[i] = Math.max(0, (s / 9 - 0.4) / 0.6) * 255;
  }
  return a;
}
