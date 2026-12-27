// 画像のスケールバー。画像のボックスに次のように書く（位置と長さは、元画像の画素で決める）
//   scalebar:
//     calib: { px: 412.5, len: 10, unit: µm }  # 較正：元画像で 412.5 画素が 10 µm
//     x: 0.05        # バーの左端（トリミングした範囲の幅に対する割合。左端 0、右端 1）
//     y: 0.92        # バーの高さ（トリミングした範囲の高さに対する割合。上端 0、下端 1）
//     frame: crop    # x・y がトリミングした範囲の中の割合であること（無ければ、トリミングする前の元画像の中の割合。古い書き方）
//     len: 5         # 長さ（unit の単位）
//     unit: µm
//     px: 200        # 較正していないときの、バーの長さ（元画像の画素）
//     color: black   # black / white
//     glow: 3        # 光彩の大きさ（pt）。0 で無し。省略すると、黒は 3、白は 0
//     width: 2.5     # 線の太さ（pt）
//     size: 10       # 文字の大きさ（pt）
//     gap: 3         # 文字と線の間（pt）
//     bold: true     # 文字を太字にする
//     dx: 0          # 文字を線の中央から横にずらす量（pt、右が正）

const FACTOR = { pm: 1e-12, nm: 1e-9, 'µm': 1e-6, um: 1e-6, 'μm': 1e-6, mm: 1e-3, cm: 1e-2, m: 1 };
const LADDER = ['nm', 'µm', 'mm'];

export const SB_DEFAULT = { width: 3, size: 10, glow: 3, gap: 3 };

export function unitFactor(u) {
  return FACTOR[String(u || '').trim()] ?? null;
}

// "10 µm" "0.5um" → { len: 10, unit: 'µm' }（読めなければ null）
export function parseLen(s) {
  const m = /^\s*([0-9]*\.?[0-9]+)\s*([a-zA-Zµμ]+)\s*$/.exec(String(s ?? ''));
  if (!m) return null;
  const unit = m[2] === 'um' || m[2] === 'μm' ? 'µm' : m[2];
  if (unitFactor(unit) == null) return null;
  return { len: +m[1], unit };
}

export function fmtLen(len, unit) {
  const v = Math.round(len * 1000) / 1000;
  return `${v} ${unit}`;
}

// 元画像の 1 画素が何メートルか（較正が無ければ null）
// 較正の画素数は元画像の画素なので整数（前に小数で書いたもの（80.6 など）も、整数に丸めて使う）
export function calibPx(calib) {
  return calib && calib.px > 0 ? Math.max(1, Math.round(calib.px)) : null;
}
export function metersPerPx(calib) {
  const px = calibPx(calib);
  if (!px || !(calib.len > 0)) return null;
  const f = unitFactor(calib.unit);
  return f == null ? null : (calib.len * f) / px;
}

// バーの長さ（元画像の画素）
export function barPx(sb) {
  const mpp = metersPerPx(sb.calib);
  const f = unitFactor(sb.unit);
  if (mpp && f != null && sb.len > 0) return (sb.len * f) / mpp;
  return sb.px > 0 ? sb.px : null;
}

// 画素の長さを、切りのよい長さ（1・2・5 × 10ⁿ）にする。単位は、数が 1〜999 になるものを nm・µm・mm から選ぶ
export function niceLen(px, calib) {
  const mpp = metersPerPx(calib);
  if (!mpp) return null;
  const meters = px * mpp;
  const e = Math.floor(Math.log10(meters));
  const base = 10 ** e;
  const cands = [1, 2, 5, 10].map((k) => k * base);
  let best = cands[0];
  for (const c of cands) if (Math.abs(Math.log(c / meters)) < Math.abs(Math.log(best / meters))) best = c;
  let unit = LADDER.find((u) => best / FACTOR[u] < 999.5) || 'mm';
  if (best / FACTOR[unit] < 1 && unit !== 'nm') unit = LADDER[LADDER.indexOf(unit) - 1];
  const len = Math.round((best / FACTOR[unit]) * 1e6) / 1e6;
  return { len, unit };
}

// 色と光彩（黒は白い光彩、白は黒い光彩）
export function sbStyle(sb) {
  const white = sb.color === 'white';
  const g = sb.glow ?? (white ? 0 : SB_DEFAULT.glow);
  return {
    color: white ? '#ffffff' : '#000000',
    glow: Number(g) > 0 ? { color: white ? '#000000' : '#ffffff', size: Number(g), opacity: 1 } : null,
    width: Number(sb.width ?? SB_DEFAULT.width),
    size: Number(sb.size ?? SB_DEFAULT.size),
    gap: Number(sb.gap ?? SB_DEFAULT.gap),
    bold: !!sb.bold,
    dx: Number(sb.dx ?? 0),
    hideText: !!sb.hide_text,
  };
}

// スケールバーの位置（x, y）。frame: crop のときは、トリミングした範囲（crop）の中の割合（左上 0、右下 1）。
// frame が無い古い書き方は、トリミングする前の画像全体の中の割合
export function sbCrop(crop) {
  const c = Array.isArray(crop) && crop.length === 4 ? crop.map(Number) : [0, 0, 1, 1];
  return c[0] < c[2] && c[1] < c[3] ? c : [0, 0, 1, 1];
}
// 画像全体の中の割合に直す
export function sbNatXY(sb, crop) {
  const x = Number(sb?.x ?? 0.05);
  const y = Number(sb?.y ?? 0.92);
  if (sb?.frame !== 'crop') return { x, y };
  const [l, t, r, b] = sbCrop(crop);
  return { x: l + x * (r - l), y: t + y * (b - t) };
}
// 画像全体の中の割合を、トリミングした範囲の中の割合に直す（5 桁に丸める。画面の 1 画素ずつ動かしたときにずれないように）
export function sbRelXY(x, y, crop) {
  const [l, t, r, b] = sbCrop(crop);
  const r5 = (v) => Math.round(v * 100000) / 100000;
  return { x: r5((x - l) / (r - l)), y: r5((y - t) / (b - t)), frame: 'crop' };
}

// ---- 別のページの、同じ場所にある画像のスケールバーと位置を合わせる
// スライド（配置を計算したもの）の中で、範囲 rect と同じ場所にある画像と、そのバー。
// 「同じ場所」は、重なりが、小さいほうの面積の半分を超える画像のうち、重なりがいちばん大きいもの。
// 返す値：{ w, h（画像の大きさ）, x, y（画像の左上から、線の左端・線の真ん中まで）, len（線の長さ） }。画像かバーが無ければ null
export function sbPeer(slide, rect) {
  let best = null;
  for (const e of slide?.elements || []) {
    if (e.type !== 'image' || e.background || e.icon) continue;
    const w = Math.min(e.rect.x + e.rect.w, rect.x + rect.w) - Math.max(e.rect.x, rect.x);
    const h = Math.min(e.rect.y + e.rect.h, rect.y + rect.h) - Math.max(e.rect.y, rect.y);
    if (w <= 0 || h <= 0 || w * h <= 0.5 * Math.min(e.rect.w * e.rect.h, rect.w * rect.h)) continue;
    if (!best || w * h > best.a) best = { a: w * h, e };
  }
  const bar = best && slide.elements.find((e) => e.type === 'scalebar' && e.path === best.e.path);
  if (!bar) return null;
  const I = best.e.rect;
  return { w: I.w, h: I.h, x: Math.min(bar.x1, bar.x2) - I.x, y: bar.y - I.y, len: Math.abs(bar.x2 - bar.x1) };
}
// 長さ len のバーを peer と同じ位置に置くときの、線の左端（画像の左上から）。バーの長さは違ってよい。
// peer のバーの真ん中が画像の右半分にあれば右端どうし、左半分にあれば左端どうしを合わせる（長さが同じなら、どちらでも同じ）
export function sbPeerX(peer, len) {
  return peer.x + peer.len / 2 > peer.w / 2 ? peer.x + peer.len - len : peer.x;
}
// ---- 新しいバーを、直前のバーと同じ所に置く
// 画像（大きさ w・h）の中の位置 x・y（左上から、線の左端・線の真ん中まで。線の長さ len）を、近いほうの辺からの距離で表す。
// 画像の大きさやバーの長さが違っても、同じ隅から同じだけ離れた所に置けるように。線が画像の外に出ていれば null
export function sbSpotOf({ w, h, x, y, len }) {
  if (x < -0.01 * w || x + len > 1.01 * w || y < 0 || y > h) return null;
  const right = x + len / 2 > w / 2;
  const bottom = y > h / 2;
  return { right, dx: Math.max(0, right ? w - x - len : x), bottom, dy: bottom ? h - y : y };
}
// 大きさ w・h の画像で、長さ len のバーを spot に置くときの x・y（画像からはみ出すときは、中に収める）
export function sbSpotXY(spot, { w, h, len }) {
  const x = spot.right ? w - spot.dx - len : spot.dx;
  const y = spot.bottom ? h - spot.dy : spot.dy;
  return { x: Math.max(0, Math.min(x, w - len)), y: Math.max(0, Math.min(y, h)) };
}
// 位置を合わせられない理由（合わせられるなら null）。画像の大きさが違うと、合わせても揃わないので使えない。
// 差が 2% 未満なら同じとみなす（段の高さの、わずかな丸めの差があるため）
export function sbPeerWhy(mine, peer) {
  const same = (a, b) => Math.abs(a - b) < 0.02 * Math.max(a, b);
  if (!peer) return '同じ場所にバーがない';
  if (!same(mine.w, peer.w) || !same(mine.h, peer.h)) return '画像の大きさが違う';
  const x = sbPeerX(peer, mine.len);
  if (x < -0.02 * mine.w || x + mine.len > 1.02 * mine.w) return 'バーが画像からはみ出す';
  return null;
}
