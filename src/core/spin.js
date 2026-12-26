// トリミングの中の画像の回転（crop_rotate：度。時計回りが正）。
// トリミングの枠は水平のまま、枠の真ん中を軸に、下の画像だけを回す。縮尺は変えない。
// トリミングの画面で回すときは、欠けが出ないように、下の画像を要るだけずらす（coverCrop）。
//   crop の真ん中 … 枠の真ん中に来る、画像の中の点（割合）。crop の幅・高さ … 枠の大きさ（画像の幅・高さに対する割合）
//   回していると、枠を画像の座標に水平に置いた crop は 0〜1 の外に出ることがある（回した枠が画像の中にあればよい）
// ファイルに依存しない。nat は画像の画素の大きさ { w, h }

// -180 より大きく 180 以下の、0.1 度刻みの角度にする
export function normDeg(d) {
  const v = Math.round((((d % 360) + 360) % 360) * 10) / 10;
  return v > 180 ? Math.round((v - 360) * 10) / 10 : v;
}
// ボックスに書いた角度。書いていなければ 0。誤りは errs に足す
export function spinOf(node, errs = []) {
  const v = node?.crop_rotate;
  if (v == null || v === '') return 0;
  if (!Number.isFinite(Number(v))) {
    errs.push(`crop_rotate は角度（度）: ${JSON.stringify(v)}`);
    return 0;
  }
  return normDeg(Number(v));
}
// 画像の中の向き（割合）→ 画面の向き（割合）。spinBack はその逆
export function spinVec(x, y, nat, deg) {
  const a = (deg * Math.PI) / 180;
  const X = x * nat.w;
  const Y = y * nat.h;
  return [(X * Math.cos(a) - Y * Math.sin(a)) / nat.w, (X * Math.sin(a) + Y * Math.cos(a)) / nat.h];
}
export const spinBack = (x, y, nat, deg) => spinVec(x, y, nat, -deg);

// 枠を画像の座標で見た（傾いた枠を囲む）幅・高さの半分（割合）
function halfOf([l, t, r, b], nat, deg) {
  const a = (deg * Math.PI) / 180;
  const c = Math.abs(Math.cos(a));
  const s = Math.abs(Math.sin(a));
  const w = (r - l) * nat.w;
  const h = (b - t) * nat.h;
  return [(w * c + h * s) / 2 / nat.w, (w * s + h * c) / 2 / nat.h];
}
// deg 度回したとき、枠が画像で埋まるか（欠けがないか）
export function covers(crop, nat, deg, tol = 1e-5) {
  const [hx, hy] = halfOf(crop, nat, deg);
  const cx = (crop[0] + crop[2]) / 2;
  const cy = (crop[1] + crop[3]) / 2;
  return hx <= Math.min(cx, 1 - cx) + tol && hy <= Math.min(cy, 1 - cy) + tol;
}
// deg 度回したとき、枠を画像のどこかに置けば欠けなく収まるか（枠の大きさだけで決まる）
export function fits(crop, nat, deg, tol = 1e-5) {
  const [hx, hy] = halfOf(crop, nat, deg);
  return hx <= 0.5 + tol && hy <= 0.5 + tol;
}
// want にいちばん近い、枠が収まる角度（0.1 度刻み）。180 度まで探しても無ければ null
export function nearestSpin(crop, nat, want) {
  for (let i = 0; i <= 1800; i++) {
    for (const s of i ? [1, -1] : [1]) {
      const d = normDeg(want + (s * i) / 10);
      if (fits(crop, nat, d)) return d;
    }
  }
  return null;
}
// つまみのドラッグ。startSpin で始め、カーソルが回った分 delta（度）を spinBy に渡すと、st.ang が新しい角度になる。
// 枠が収まるあいだはカーソルと同じだけ回る。収まらない角度に来たら、そこから SPIN_PLAY 度ぶん動かした所で、
// その向きで次に収まる角度へ飛ぶ。飛んだ先からは、またカーソルと同じだけ回る。
// 収まる角度の幅がごく狭いときに続けて飛んでしまわないよう、同じ向きに続けて飛ぶには、前に飛んでから SPIN_AGAIN 度ぶん要る
export const SPIN_PLAY = 3;
export const SPIN_AGAIN = 20;
export const startSpin = (ang) => ({ ang, rest: 0, over: 0, dir: 0, since: 0 });
export function spinBy(st, delta, crop, nat, snap = false) {
  // 0.1 度ずつ進める（速く動かしても、飛ぶ所を見落とさない）
  st.rest += delta * 10;
  while (Math.abs(st.rest) >= 1 - 1e-9) {
    const s = Math.sign(st.rest);
    st.rest -= s;
    if (st.over * s < 0) st.over = 0; // 向きを変えたら、すぐ戻り始める
    st.since += 1;
    const next = normDeg(st.ang + s / 10);
    if (snap) {
      // 15 度ごと：次の 15 の倍数までの分だけ動かしたら、そこへ（収まらない倍数は飛ばす）
      st.over += s;
      const k = s > 0 ? Math.floor(st.ang / 15 + 1e-6) + 1 : Math.ceil(st.ang / 15 - 1e-6) - 1;
      if (Math.abs(st.over) < Math.abs(k * 15 - st.ang) * 10 - 1e-6) continue;
      for (let i = 0; i < 24; i++) {
        const d = normDeg((k + s * i) * 15);
        if (!fits(crop, nat, d)) continue;
        st.ang = d;
        break;
      }
      st.over = 0;
      continue;
    }
    if (fits(crop, nat, next)) {
      st.ang = next;
      st.over = 0;
      continue;
    }
    st.over += s;
    if (Math.abs(st.over) < SPIN_PLAY * 10 || (st.dir === s && st.since < SPIN_AGAIN * 10)) continue;
    for (let i = 2; i < 3600; i++) {
      const d = normDeg(st.ang + (s * i) / 10);
      if (!fits(crop, nat, d)) continue;
      st.ang = d;
      st.dir = s;
      st.since = 0;
      break;
    }
    st.over = 0;
  }
  return st.ang;
}
// 角度を保って、欠けが出ない所まで枠を動かす。画像より大きくて収まらないときは、縦横比を保って縮める
export function coverCrop(crop, nat, deg) {
  const [hx, hy] = halfOf(crop, nat, deg);
  const k = Math.min(1, 0.5 / hx, 0.5 / hy);
  const w = (crop[2] - crop[0]) * k;
  const h = (crop[3] - crop[1]) * k;
  const cx = Math.min(Math.max((crop[0] + crop[2]) / 2, hx * k), 1 - hx * k);
  const cy = Math.min(Math.max((crop[1] + crop[3]) / 2, hy * k), 1 - hy * k);
  return [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
}
// 枠 crop の一部 sub（画面での位置を、crop と同じ水平の座標で表したもの）を、それ自身の真ん中を軸にした crop に直す
export function subCrop(crop, sub, nat, deg) {
  const cx = (crop[0] + crop[2]) / 2;
  const cy = (crop[1] + crop[3]) / 2;
  const [dx, dy] = spinBack((sub[0] + sub[2]) / 2 - cx, (sub[1] + sub[3]) / 2 - cy, nat, deg);
  const w = (sub[2] - sub[0]) / 2;
  const h = (sub[3] - sub[1]) / 2;
  return [cx + dx - w, cy + dy - h, cx + dx + w, cy + dy + h];
}
// 回して切り抜いた絵を、canvas（g）の左上 w × h に描く。e は画像の要素（crop・spin・turn）。
// この関数は文字列にして Chrome のページの中でも使うので、ほかの関数を呼ばない
export function drawSpun(g, im, e, w, h) {
  const W = im.naturalWidth;
  const H = im.naturalHeight;
  const [l, t, r, b] = e.crop;
  const cw = (r - l) * W;
  const ch = (b - t) * H;
  g.save();
  g.scale(w / cw, h / ch);
  g.translate(cw / 2, ch / 2);
  g.rotate(((e.spin || 0) * Math.PI) / 180);
  g.translate((-(l + r) / 2) * W, (-(t + b) / 2) * H);
  if (e.turn) g.transform(e.turn.h ? -1 : 1, 0, 0, e.turn.v ? -1 : 1, e.turn.h ? W : 0, e.turn.v ? H : 0);
  g.drawImage(im, 0, 0, W, H);
  g.restore();
}
