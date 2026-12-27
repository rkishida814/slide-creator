// 画像の背景の削除。なぞった線（印）から、消す範囲を決める。元の画像は変えない。
//   image_cutout: [{ mode, width, spread, pts }, …]（描いた順）
//     mode   … remove（ここは背景。消す）/ keep（ここは残す）/ edge（またいで消さない境界の線。片側が背景、反対側が残す部分）
//     width  … 筆の太さ（画像の幅に対する割合）。edge では使わない
//     spread … 似た色へ広げる強さ（0〜100）。0 なら、なぞった所だけ
//     pts    … [x, y, x, y, …]。元の画像（回転・反転する前）の中の割合
// 決め方：印の画素から、色の近い隣へ順に広げる。どこまで広がるかは、途中でいちばん大きかった色の違いで決まる。
//   印の色だけでなく、途中で通った色との違いも数える（中間の色に置いた印から、暗い背景を渡って、明るい対象へ届くのを防ぐ）。
//   「消す」と「残す」が出会った所は、色の違いの小さいほうが取る。境界の線は越えない。
//   境界の線は、先に「消す」が届いた側を背景とし、反対側を「残す」、背景の側を「消す」の印として、もう一度広げる
//   （線の端を回り込んで、反対側まで消えるのを防ぐ）。
// ファイルに依存しない。
export const CUT_MAX = 1000; // 計算に使う画像の、長い辺の画素数
export const CUT_MODES = ['remove', 'keep', 'edge'];
const AROUND = [[3, 0], [-3, 0], [0, 3], [0, -3], [2, 2], [2, -2], [-2, 2], [-2, -2]];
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

// 印の画素：mark[画素] = 印の番号 + 1（あとに描いたものが勝つ）、wall[画素] = 1（境界の線）、2（その両端をまっすぐ延ばした線。hintSides の「残す」の印だけが越えられない）
function rasterize(marks, w, h) {
  const mark = new Int32Array(w * h);
  const wall = new Uint8Array(w * h);
  marks.forEach((m, k) => {
    if (m.mode === 'edge') {
      for (const ray of rays(m.pts, w, h)) walkLine(ray, w, h, (x, y) => (wall[y * w + x] ||= 2));
      return walkLine(m.pts, w, h, (x, y) => (wall[y * w + x] = 1));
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
function grow({ w, h, lab }, mark, wall, reach, seed, near) {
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
        if (cost > 1) continue;
        // 境界の線から決めた「残す」は、線の近くだけに効かせる（離れた背景まで戻さないため）
        if (owner[p] === seed) {
          const f = from[p];
          if (Math.hypot((j % w) - (f % w), Math.floor(j / w) - Math.floor(f / w)) > near[f]) continue;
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
  return { owner, when };
}

// 境界の線ごとに、背景の側を決め、反対側の画素に「残す」の印（番号 seed）を、背景の側に「消す」の印（seed + 1）を置く。置いたら true
function hintSides(marks, g, mark, wall, isRemove, seed, near, { w, h, lab }) {
  let put = false;
  for (const m of marks) {
    if (m.mode !== 'edge') continue;
    const line = [];
    walkLine(m.pts, w, h, (x, y) => line.push([x, y]));
    const sides = [[], []];
    const D = 4; // 向きを測る画素の間隔
    line.forEach(([x, y], i) => {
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
    // 向かい合う画素のうち、「消す」が先に届いたほうを数える
    const at = sides.map((s) => new Map(s.map(([p, i, o]) => [i * 4 + o, p])));
    const t = (p) => (p != null && isRemove[g.owner[p]] ? g.when[p] : Infinity);
    let score = 0;
    for (const k of new Set([...at[0].keys(), ...at[1].keys()])) {
      const a = t(at[0].get(k));
      const b = t(at[1].get(k));
      if (a !== b) score += a < b ? 1 : -1;
    }
    if (!score) continue; // どちらにも届いていない
    // 線のうち、両側（前後 10 画素の平均）がほぼ同じ色の所は、輪郭から外れた所とみて印を置かない（線の端の先に背景が残るのを防ぐ）。
    // 線の全体がそうなら、色では分からない境を示した線なので、全体に置く
    const mean = sides.map((s) => {
      const sum = line.map(() => [0, 0, 0, 0]);
      for (const [p, i] of s) for (let v = Math.max(0, i - 10); v <= Math.min(line.length - 1, i + 10); v++) {
        for (let c = 0; c < 3; c++) sum[v][c] += lab[p * 3 + c];
        sum[v][3]++;
      }
      return sum;
    });
    let flat = line.map((_, i) => Math.hypot(...[0, 1, 2].map((c) => mean[0][i][c] / mean[0][i][3] - mean[1][i][c] / mean[1][i][3])) < 3);
    if (flat.every(Boolean)) flat = flat.map(() => false);
    // 両側に置くと、線が途切れている所では、線をそのまま延ばした所で分かれる
    [[score > 0 ? 1 : 0, seed], [score > 0 ? 0 : 1, seed + 1]].forEach(([k, id]) => sides[k].forEach(([p, i]) => {
      if (mark[p] || flat[i]) return;
      mark[p] = id;
      near[p] = line.length / 4;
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
  const { mark, wall } = rasterize(marks, w, h);
  const isRemove = [false, ...marks.map((m) => m.mode === 'remove'), false, true];
  const reach = [0, ...marks.map((m) => Math.min(100, Math.max(0, Number(m.spread) || 0)))];
  const seed = marks.length + 1;
  reach[seed] = reach[seed + 1] = Math.max(...marks.map((m, i) => (m.mode === 'remove' ? reach[i + 1] : 0)));
  const near = new Float32Array(n); // 境界の線から決めた「残す」の印の画素が、効く距離（線の長さの 4 分の 1）
  let g = grow(P, mark, wall, reach, seed, near);
  // 境界の線は、消える範囲を減らすだけにする：線の両側の印を置く前に「消す」が届く範囲（「残す」が無いとした場合）を、限りにする
  let first = g.owner;
  if (marks.some((m) => m.mode === 'edge') && marks.some((m) => m.mode === 'keep')) {
    first = grow(P, mark.map((v) => (isRemove[v] ? v : 0)), wall, reach, seed, near).owner;
  }
  if (marks.some((m) => m.mode === 'edge') && hintSides(marks, g, mark, wall, isRemove, seed, near, P)) g = grow(P, mark, wall, reach, seed, near);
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
