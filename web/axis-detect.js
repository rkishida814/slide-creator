// 固定したグラフの PNG から、縦軸・横軸の線の位置を読み取る（固定したときに軸の位置を記録していない図のため）。
// 画素を行・列ごとに見て、地の色と違う画素が長く途切れずに続く所を線とみなす。
// 返すのは、図の幅・高さに対する余白の割合 { l, r, t, b }。軸の線が見つからなければ null
export function detectAxes({ data, width: w, height: h }) {
  const ink = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const a = data[i * 4 + 3] / 255;
    const lum = (data[i * 4] * 0.3 + data[i * 4 + 1] * 0.59 + data[i * 4 + 2] * 0.11) * a + 255 * (1 - a);
    ink[i] = lum < 128 ? 1 : 0;
  }
  // 1 行（1 列）の中で、いちばん長く続く線の始まりと終わり
  const run = (n, at) => {
    let best = [0, 0];
    let s = -1;
    for (let i = 0; i <= n; i++) {
      if (i < n && ink[at(i)]) {
        if (s < 0) s = i;
      } else if (s >= 0) {
        if (i - s > best[1] - best[0]) best = [s, i];
        s = -1;
      }
    }
    return best;
  };
  const cols = Array.from({ length: w }, (_, x) => run(h, (y) => y * w + x));
  const rows = Array.from({ length: h }, (_, y) => run(w, (x) => y * w + x));
  const long = (rs, n) => rs.map((r, i) => ({ i, r })).filter(({ r }) => r[1] - r[0] > n * 0.35);
  const vs = long(cols, h);
  const hs = long(rows, w);
  // 続いた線（太さのある線）の真ん中
  const mid = (list, i, dir) => {
    let j = i;
    while (list.some((o) => o.i === j + dir)) j += dir;
    return (i + j + 1) / 2;
  };
  // 縦軸の下端と横軸の左端が出会う組を探す（いちばん左の縦線・いちばん下の横線を優先する）。
  // 角に目盛りがあると、線は目盛りの分だけ外へ長く続くので、外側へは多めに許す
  const near = Math.max(4, Math.min(w, h) * 0.02);
  const tick = Math.min(w, h) * 0.08;
  const between = (d, a, b) => d >= a && d <= b;
  for (const v of vs) {
    for (const u of [...hs].reverse()) {
      if (!between(v.r[1] - u.i, -near, tick) || !between(v.i - u.r[0], -near, tick)) continue;
      return { l: mid(vs, v.i, 1) / w, r: 1 - u.r[1] / w, t: v.r[0] / h, b: 1 - mid(hs, u.i, -1) / h };
    }
  }
  // 縦軸の線が無い図：いちばん下の横線を横軸とし、その左端を縦軸の位置とみなす
  const u = hs[hs.length - 1];
  if (!u) return null;
  let top = 0;
  while (top < h && rows[top][1] === rows[top][0]) top++;
  // 端の目盛りの太さの半分だけ、線の端は軸の端より外にある
  const c = mid(hs, u.i, -1);
  const half = u.i + 1 - c;
  return { l: (u.r[0] + half) / w, r: 1 - (u.r[1] - half) / w, t: top / h, b: 1 - c / h };
}
