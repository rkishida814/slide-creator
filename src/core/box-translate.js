// 自由配置の要素の並びを、固定ボックスの中身にする（SPEC.md の「自由配置の要素を固定ボックスに貼り付ける」）。
// 要素が何を表すかは判定しない。種類・数で断らない。ファイルにも画面にも依存しない。
// 要素は { node：設定, rect：スライドの上の範囲, rotate, line：線の点の列, image：{ rect, … }（表示している画像）, text：{ inner, align, valign, w, h, size, line_height, para_space } }
import { parseBox } from './units.js';
import { relNode } from './objects.js';

const r2 = (v) => Math.round(v * 100) / 100;
// 画像そのものに付く設定（位置・サイズ・rotate・余白・背景は、ボックスのものなので写さない）
export const IMAGE_OWN_KEYS = ['image', 'crop', 'crop_rotate', 'scalebar', 'image_marks', 'image_rotate', 'image_flip', 'image_cutout', 'image_brightness', 'image_contrast', 'image_transparency', 'graph_fixed', 'graph_fixed_plot', 'graph_fixed_plot_w', 'graph_fixed_margins', 'graph_fixed_out'];
const plainOf = (t) => String(t ?? '').replace(/<[^>]*>/g, '').replace(/\u200b/g, '').trim();
const union = (rs) => {
  const x = Math.min(...rs.map((r) => r.x));
  const y = Math.min(...rs.map((r) => r.y));
  return { x, y, w: Math.max(...rs.map((r) => r.x + r.w)) - x, h: Math.max(...rs.map((r) => r.y + r.h)) - y };
};

// 線は点の範囲、回した要素は回したあとの範囲
function boundsOf(it) {
  if (it.line?.length) {
    const xs = it.line.map((p) => p[0]);
    const ys = it.line.map((p) => p[1]);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  }
  if (!it.rotate) return it.rect;
  const a = (it.rotate * Math.PI) / 180;
  const { x, y, w, h } = it.rect;
  const W = Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a));
  const H = Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a));
  return { x: x + (w - W) / 2, y: y + (h - H) / 2, w: W, h: H };
}
// 見えている範囲。文字は、文字の塊だけ（縁と背景があれば、ボックス全体）
function inkOf(it) {
  const t = it.text;
  if (!t || it.rotate || it.node.border || it.node.background || it.node.image != null) return boundsOf(it);
  const at = (x, room, k) => x + (k === 'center' || k === 'middle' ? room / 2 : k === 'right' || k === 'bottom' ? room : 0);
  return { x: at(t.inner.x, t.inner.w - t.w, t.align), y: at(t.inner.y, t.inner.h - t.h, t.valign), w: t.w, h: t.h };
}

// 上の行から、左から右の順に並べる。上下の中心が、行の先頭の範囲に入っているものを、同じ行とみなす
export function readingOrder(list, rectOf) {
  const rest = [...list].sort((a, b) => rectOf(a).y - rectOf(b).y);
  const out = [];
  while (rest.length) {
    const top = rectOf(rest[0]);
    const row = rest.filter((q, i) => {
      const r = rectOf(q);
      const c = r.y + r.h / 2;
      return !i || (c >= top.y && c <= top.y + top.h);
    });
    for (const q of row) rest.splice(rest.indexOf(q), 1);
    out.push(...row.sort((a, b) => rectOf(a).x - rectOf(b).x));
  }
  return out;
}

// n 個のボックスに入れる組に分ける。返すのは、並びの順の [要素, …] の並び
export function groupItems(items, n) {
  if (n <= 1) return [items];
  const rs = items.map(boundsOf);
  const area = (r) => r.w * r.h;
  const set = items.map((_, i) => i);
  const find = (i) => (set[i] === i ? i : (set[i] = find(set[i])));
  // 中心が、自分より大きい要素の中にあるものは、その要素（いくつもあれば、いちばん小さいもの）と同じ組
  rs.forEach((r, i) => {
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    let best = -1;
    rs.forEach((q, j) => {
      if (j === i || items[j].line || area(q) < area(r) || (area(q) === area(r) && j > i)) return;
      if (cx < q.x || cx > q.x + q.w || cy < q.y || cy > q.y + q.h) return;
      if (best < 0 || area(q) < area(rs[best])) best = j;
    });
    if (best >= 0) set[find(i)] = find(best);
  });
  const byRoot = new Map();
  items.forEach((it, i) => byRoot.set(find(i), [...(byRoot.get(find(i)) || []), i]));
  let groups = [...byRoot.values()].map((ix) => ({ ix, r: union(ix.map((i) => rs[i])) }));
  const gap = (a, b) => Math.hypot(Math.max(a.x - b.x - b.w, b.x - a.x - a.w, 0), Math.max(a.y - b.y - b.h, b.y - a.y - a.h, 0));
  const mid = (a, b) => Math.hypot(a.x + a.w / 2 - b.x - b.w / 2, a.y + a.h / 2 - b.y - b.h / 2);
  while (groups.length > n) {
    const g = groups.reduce((a, b) => (area(b.r) < area(a.r) ? b : a));
    const near = groups.filter((q) => q !== g).reduce((a, b) => {
      const d = gap(g.r, b.r) - gap(g.r, a.r);
      return d < -1e-6 || (d <= 1e-6 && mid(g.r, b.r) < mid(g.r, a.r)) ? b : a;
    });
    const ix = [...near.ix, ...g.ix].sort((a, b) => a - b); // 重なりの順を保つ
    groups = [...groups.filter((q) => q !== g && q !== near), { ix, r: union([near.r, g.r]) }];
  }
  return readingOrder(groups, (g) => g.r).map((g) => g.ix.map((i) => items[i]));
}

// 大きさを書いていない要素は、描いているとおりの大きさを書く
// s：貼り付けたあとの縮尺。文字サイズは変えないので、折り返していない文字は、縮めても元の大きさを保つ（1 文字ずつに折り返さないため）
const sized = (it, s = 1) => {
  if (it.line) return it.node;
  let { x, y, w, h } = it.rect;
  if (s < 1 && it.text && !it.text.wrapped && !it.rotate && it.node.image == null) {
    const k = { center: 0.5, right: 1 }[it.text.align] ?? 0;
    const m = { middle: 0.5, bottom: 1 }[it.text.valign] ?? 0;
    x -= (w / s - w) * k;
    y -= (h / s - h) * m;
    w /= s;
    h /= s;
  }
  return { ...it.node, x, y, w, h };
};

// 組の下になる画像：いちばん大きい画像で、ほかの画像の中心が、全部その中にあるもの。無ければ（画像が横に並んでいるなど）null
function baseImage(items) {
  const images = items.filter((it) => it.node.image != null);
  if (!images.length) return null;
  const area = (it) => it.rect.w * it.rect.h;
  const im = images.reduce((a, b) => (area(b) > area(a) ? b : a));
  if (im.rotate || im.node.background != null) return null;
  const { x, y, w, h } = im.rect;
  const on = ({ rect: r }) => r.x + r.w / 2 >= x && r.x + r.w / 2 <= x + w && r.y + r.h / 2 >= y && r.y + r.h / 2 <= y + h;
  return images.every(on) ? im : null;
}

/**
 * 1 組を、1 つのボックスの設定にする
 * @param box { rect, node, frame }：frame は、いまのボックスの objects の基準（重ねた要素も画像も無ければ、ボックス全体）
 * @returns { pairs: [[設定, 値], …], image: 画像を入れたか }
 */
export function translateGroup(items, box, unit) {
  const old = Array.isArray(box.node?.objects) ? structuredClone(box.node.objects) : [];
  const im = baseImage(items);
  if (im) {
    const n = im.node;
    const F = im.image?.rect || im.rect;
    const rest = items.flatMap((it) => {
      if (it !== im) return [it];
      if (!plainOf(n.text)) return [];
      // 画像のボックスに書いてあった文字は、同じ位置の文字の要素にする
      const keep = ['text', 'font', 'align', 'valign', 'padding', 'line_height', 'para_space', 'text_bg', 'icon', 'icon_size'];
      return [{ ...it, node: { ...Object.fromEntries(keep.filter((k) => n[k] != null).map((k) => [k, structuredClone(n[k])])), fixed_size: true } }];
    });
    const ext = union([F, ...rest.map(inkOf)]);
    const some = (v) => (v > 0.05 ? r2(v) : 0);
    const over = [some(F.y - ext.y), some(ext.x + ext.w - F.x - F.w), some(ext.y + ext.h - F.y - F.h), some(F.x - ext.x)];
    // はみ出す分は、組の全体がボックスに入る縮尺で測る
    const pad = parseBox(box.imagePadding ?? 0, unit);
    const sw = (box.rect.w - pad.l - pad.r) / ext.w;
    const sh = (box.rect.h - pad.t - pad.b) / ext.h;
    const s = Math.max(0.01, box.node?.image != null ? Math.min(sw, sh) : sw);
    over.forEach((v, i) => (over[i] = v * s));
    return {
      image: true,
      pairs: [
        ...IMAGE_OWN_KEYS.map((k) => [k, n[k] != null ? structuredClone(n[k]) : undefined]),
        ...['image_align', 'image_valign', 'image_keep_box', 'objects_ratio'].map((k) => [k, undefined]),
        ...(n.image_border || n.border ? [['image_border', structuredClone(n.image_border || n.border)]] : []),
        ...(over.some(Boolean) ? [['image_padding', [pad.t + over[0], pad.r + over[1], pad.b + over[2], pad.l + over[3]].map(r2)]] : []),
        ['objects', rest.length ? rest.map((it) => relNode(sized(it, s), F, unit)) : undefined],
      ],
    };
  }
  const it = items[0];
  if (items.length === 1 && it.text && plainOf(it.node.text) && it.node.image == null && !it.rotate && !it.node.border && !it.node.background && !old.length && !plainOf(box.node?.text)) {
    return { image: false, pairs: [
      ['text', String(it.node.text)], ['font', { size: it.text.size, ...structuredClone(it.node.font || {}) }],
      ...['line_height', 'para_space'].map((k) => [k, it.text[k]]),
      ...['text_bg', 'icon', 'icon_size'].map((k) => [k, it.node[k] != null ? structuredClone(it.node[k]) : undefined]),
      ['align', it.text.align], ['valign', it.text.valign],
    ] };
  }
  // 互いの位置を保って、基準の中央に置く。入りきらなければ縮める
  const F = box.frame;
  const B = union(items.map(boundsOf));
  const s = Math.min(1, B.w > 0 ? F.w / B.w : 1, B.h > 0 ? F.h / B.h : 1);
  const from = { x: B.x + B.w / 2 - F.w / (2 * s), y: B.y + B.h / 2 - F.h / (2 * s), w: F.w / s, h: F.h / s };
  const list = [...old, ...items.map((q) => relNode(sized(q, s), from, unit))];
  return { image: false, pairs: [['objects', list], ...(box.node?.image == null && !old.length ? [['objects_ratio', Math.round((F.w / F.h) * 1e5) / 1e5]] : [])] };
}
