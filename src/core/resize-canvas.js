// スライドの大きさ（canvas）を変えるとき、図全体を相似に拡大・縮小する（写真・余白・文字・線の太さ・光彩・スケールバーのすべて）。
//   横の長さは幅の比（kx）、縦の長さは高さの比（ky）で変える。余白とポイントで決めるものは、短い辺の比（km）で変える。
//   縦横比が同じなら 3 つは等しく、見た目は元と同じ形になる。縦横比が違えば、どのボックスもスライドの中で占める割合を保つ
//   フォントサイズ（スケールバーの数値・グラフの文字の倍率も）と、文字に付く光彩・段落の間隔は、kt 倍にする（1 なら pt のまま）
//   余白（文字・画像・背景）は、変えたあとの値を 0.05 cm 刻みに丸める（roundPad）
//   書いていない項目は既定の値（余白 0.2 cm、線 3 pt など）で描かれるので、変えた後の値を書き込む
// YAML の文書（Document）をその場で書き換える（コメントと書き方を残す）。ファイルに依存しない。
import { convert, roundPad, PAD_DEFAULT } from './units.js';
import { ARROW_DEFAULT } from './layout.js';
import { SB_DEFAULT } from './scalebar.js';
import { shapeUpright } from './linegeom.js';

const r3 = (v) => +v.toFixed(3);
// ポイントの値。縮めてから元の大きさに戻したときの丸めの差（16.001 など）は、0.1 pt 刻みの値に直す
const rp = (v) => (Math.abs(v - Math.round(v * 10) / 10) < 0.0025 ? Math.round(v * 10) / 10 : r3(v));
const r4 = (v) => +v.toFixed(4);
// 数値（キャンバスの単位）と、"3cm" のような単位付きの長さを k 倍にする。読めない値はそのまま
function scaled(v, k, unitK) {
  if (typeof v === 'number') return r4(v * k * unitK);
  const m = typeof v === 'string' && v.trim().match(/^(-?[\d.]+)\s*(cm|mm|in|pt|px)?$/);
  if (!m) return v;
  return m[2] ? `${r4(+m[1] * k)}${m[2]}` : r4(+m[1] * k * unitK);
}
// 余白を k 倍にして、切りのよい値に丸める。unit は、数値だけのときの単位（変えたあとのキャンバスの単位）
function scaledPad(v, k, unitK, unit) {
  const r = scaled(v, k, unitK);
  if (typeof r === 'number') return roundPad(r, unit);
  const m = typeof r === 'string' && r.match(/^([\d.]+)(cm|mm|in|pt|px)$/);
  return m ? `${roundPad(+m[1], m[2])}${m[2]}` : r;
}
// 文字の中の飾りの、ポイントの値（<size 18>・<space 6>・<glow size="6">・<u img w="2">）を k 倍にする
function scaledText(t, k) {
  return t
    .replace(/<(size|space)\s+([\d.]+)(\s*(?:pt)?\s*)>/gi, (_, tag, n, rest) => `<${tag} ${rp(+n * k)}${rest}>`)
    .replace(/<glow(\s[^>]*)?>/gi, (m, a = '') => (/\bsize\s*=/i.test(a) ? m.replace(/(\bsize\s*=\s*"?)([\d.]+)/i, (_, p, n) => p + r3(+n * k)) : `<glow${a} size="${r3(6 * k)}">`))
    .replace(/<u\s[^>]*\bimg\s*=[^>]*>/gi, (m) => (/\bw\s*=/i.test(m) ? m.replace(/(\bw\s*=\s*"?)([\d.]+)/i, (_, p, n) => p + r3(+n * k)) : m.replace(/>$/, ` w="${r3(2 * k)}">`)));
}

const SKIP = new Set(['crop', 'image_cutout', 'canvas', 'check', 'editor']); // 割合で決めるもの・ここで変えないもの
const PADS = new Set(['padding', 'image_padding', 'background_padding']);
const BOTH = new Set(['plot_height', 'plot_width', 'graph_fixed_plot', 'graph_fixed_plot_w', 'graph_fixed_margins', 'graph_fixed_out']);
const AXIS = new Set(['left', 'left_out', 'bottom', 'bottom_out']);
const POINTS = new Set(['icon_size', 'para_space', 'graph_scale']);
const isGraph = (s) => /\.ya?ml$/i.test(String(s ?? ''));

/**
 * @param YAML  yaml ライブラリ
 * @param doc   YAML の文書（layout.yaml か、テンプレートのファイル）
 * @param o     { kx, ky, km：倍率, kt：フォントサイズの倍率（省略すると km）, unitK：数値だけに掛ける、単位の換算（単位を変えるとき）, unit：変えたあとの単位 }
 * @param main  layout.yaml か（文字の大きさの既定を書き込む）
 */
export function scaleLengths(YAML, doc, { kx = 1, ky = 1, km = 1, unitK = 1, kt = km, unit = 'cm' }, main = true) {
  const resize = Math.abs(km - 1) > 1e-9;
  const setNode = (node, v) => {
    if (v === node.value) return;
    node.value = v;
    delete node.source;
    delete node.format;
    delete node.minFractionDigits;
  };
  // node（値か、値の並び）を、番号ごとの倍率 kOf(i) で書き換える
  const put = (node, kOf, onlyStr = false, fn = scaled) => {
    if (YAML.isScalar(node)) {
      if (!onlyStr || typeof node.value === 'string') setNode(node, fn(node.value, kOf(0), unitK, unit));
    } else if (YAML.isSeq(node)) node.items.forEach((x, i) => YAML.isScalar(x) && put(x, () => kOf(i), onlyStr, fn));
  };
  // ポイントの値。書いていなければ、既定の値 def の k 倍を書く
  const pt = (map, key, def, k = km) => {
    if (!resize || k === 1) return;
    const v = map.get(key) ?? def;
    if (v == null || !Number.isFinite(+v)) return;
    const n = map.get(key, true);
    if (YAML.isScalar(n)) setNode(n, rp(+v * k));
    else map.set(key, rp(+v * k));
  };
  const glow = (map, k = km) => {
    if (!resize || k === 1) return;
    const g = map.get('glow', true);
    if (YAML.isMap(g)) pt(g, 'size', 6, k);
    else if (YAML.isScalar(g) && g.value) map.set('glow', doc.createNode({ size: rp(6 * k) }, { flow: true }));
  };
  const font = (f) => {
    pt(f, 'size', undefined, kt);
    glow(f, kt);
  };
  const setLen = (map, key, v) => map.set(key, doc.createNode(v));

  // place：'node'（ボックス）/ 'slide' / 'free'（自由な位置の要素）/ 'fill'（差し込む設定）/ null（そのほか）
  const walk = (node, place, key) => {
    if (!YAML.isMap(node)) return;
    const dir = node.get('split');
    const js = resize && (place === 'node' || place === 'free' || place === 'object') ? node.toJSON() : null;
    for (const p of [...node.items]) {
      const k = String(YAML.isScalar(p.key) ? p.key.value : p.key);
      const v = p.value;
      if (v == null || SKIP.has(k)) continue;
      if (key === 'fill' || key === 'templates') walk(v, key === 'fill' ? 'fill' : 'node', null); // 項目名は、差し込み口の id・テンプレートの名前
      else if (k === 'font' && YAML.isMap(v)) font(v);
      else if ((k === 'border' || k === 'image_border') && YAML.isMap(v)) {
        pt(v, 'width', 1);
        pt(v, 'dash');
      }
      else if (k === 'image_marks') {
        // 位置とサイズは画像に対する割合なので、枠線の太さだけを変える
        for (const m of YAML.isSeq(v) ? v.items : []) {
          if (!YAML.isMap(m)) continue;
          glow(m);
          const bd = m.get('border', true);
          if (!YAML.isMap(bd)) continue;
          pt(bd, 'width', 1);
          pt(bd, 'dash');
        }
      }
      else if (k === 'scalebar') {
        if (!YAML.isMap(v)) continue;
        for (const x of ['width', 'gap']) pt(v, x, SB_DEFAULT[x]);
        pt(v, 'size', SB_DEFAULT.size, kt);
        pt(v, 'dx');
        pt(v, 'glow', v.get('color') === 'white' ? null : SB_DEFAULT.glow);
      } else if (k === 'text') {
        if (resize && kt !== 1 && YAML.isScalar(v) && typeof v.value === 'string') setNode(v, scaledText(v.value, kt));
      } else if (YAML.isMap(v)) walk(v, k === 'root' || k === 'background' ? 'node' : null, k);
      else if (PADS.has(k)) put(v, () => km, false, resize ? scaledPad : scaled);
      else if (BOTH.has(k)) put(v, () => km);
      else if (POINTS.has(k)) pt(node, k, undefined, k === 'icon_size' ? km : kt);
      else if (k === 'ratio') put(v, () => (dir === 'cols' ? kx : dir === 'rows' ? ky : km), true); // 数値は比率なので変えない
      else if (k === 'gap') put(v, (i) => (dir === 'cols' ? kx : dir === 'rows' ? ky : YAML.isSeq(v) ? (i ? kx : ky) : km));
      else if (key === 'text_bg' && k === 'margin') put(v, () => km);
      else if (key === 'graph_axis' && AXIS.has(k)) put(v, () => km);
      else if (place === 'free' && (k === 'x' || k === 'w')) put(v, () => kx);
      else if (place === 'free' && (k === 'y' || k === 'h')) put(v, () => ky);
      else if (place === 'free' && node.get('shape') != null && (k === 'head' || k === 'shaft')) {
        // ブロック矢印：矢じりの長さは矢印の向き、軸の幅はそれに直角な向きの倍率で変える
        const up = shapeUpright(node.get('dir'));
        put(v, () => (up === (k === 'head') ? ky : kx));
      }
      else if (place === 'free' && k === 'arrow') put(v, (i) => (i % 2 ? ky : kx));
      else if (YAML.isSeq(v) && (k === 'children' || k === 'items' || k === 'free' || k === 'slides' || k === 'objects')) {
        v.items.forEach((x, i) => {
          // 文字だけで書いたボックスは、余白を書けるように { text: … } にする
          if (resize && YAML.isScalar(x) && x.value != null && k !== 'slides') v.items[i] = x = doc.createNode({ text: String(x.value) }, { flow: true });
          walk(x, k === 'free' ? 'free' : k === 'objects' ? 'object' : k === 'slides' ? 'slide' : 'node', null);
        });
      }
    }
    if (!js) return;
    if ((place === 'free' || place === 'object') && js.arrow != null) {
      if (js.width != null) pt(node, 'width');
      else node.set('width', r3(ARROW_DEFAULT.width * km));
      pt(node, 'dash');
      glow(node);
      return;
    }
    if (place === 'object' && js.shape != null) return void glow(node);
    if (place === 'free') {
      if (js.shape != null) return void glow(node);
      if (js.w == null) setLen(node, 'w', r4(5 * unitK * kx));
      if (js.h == null) setLen(node, 'h', r4(2 * unitK * ky));
    }
    // 既定の余白（PAD_DEFAULT）で描かれているもの
    if (js.split || js.grid || js.use) return;
    if (js.padding == null && (js.text != null || js.background_inset || js.background_padding === 'auto' || js.id != null)) setLen(node, 'padding', scaledPad(PAD_DEFAULT, km));
    if ((js.image != null ? isGraph(js.image) : js.background_padding === 'auto') && js.image_padding == null && js.fit !== 'cover') setLen(node, 'image_padding', scaledPad(PAD_DEFAULT, km));
  };
  // テンプレートのファイルは、根がボックスになっている
  walk(doc.contents, main ? null : 'node', null);
  if (main && resize && kt !== 1 && doc.getIn(['defaults', 'font', 'size']) == null) doc.setIn(['defaults', 'font', 'size'], rp(24 * kt));
}

// 大きさ・単位の変わり方から、倍率を決める。from・to：{ width, height, unit }。content が false なら、中身の実際の長さは変えない
export function canvasFactors(from, to, content = true) {
  const unitK = convert(1, from.unit, to.unit);
  const k = (a, b) => (content ? b / (a * unitK) : 1);
  const kx = k(from.width, to.width);
  const ky = k(from.height, to.height);
  return { kx, ky, km: k(Math.min(from.width, from.height), Math.min(to.width, to.height)), unitK, unit: to.unit };
}
