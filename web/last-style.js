// 直前に使った設定：線の書式・文字の書式・枠線・スケールバーの見た目。同じ図（フォルダ）の中で、次に使うときの既定値にする。
// 「使った」＝ 設定を変えた、または文字を書いた。選んだだけでは変わらない。
//   線 … 新しく引く線に書く。
//   文字 … 文字も文字の設定も無いボックス（「T」で置いた直後のものも）に、初めて文字を書く・書式を変えるときに書く。
//   枠線 … 枠線の無いものに、新しく付けるときに使う。
//   スケールバー … スケールバーの無い画像に、新しく付けるときに使う（見た目と、画像のどの隅からどれだけ離れているか）。
// すでに設定のあるものは書き換えない。図のファイルには何も足さず、ブラウザに覚える。
import { ARROW_DEFAULT, dashOf, hasBoxText } from '../src/core/layout.js';
import { sbSpotOf, sbStyle } from '../src/core/scalebar.js';
import { PER_INCH } from '../src/core/units.js';
import { S } from './state.js';
import { textFormat, textFormatPairs } from './align.js';
import { plain } from './history-split.js';

const TEXT_KEYS = ['font', 'line_height', 'para_space', 'text_bg'];
const LINE_KEYS = ['width', 'color', 'dash', 'glow', 'head', 'head_size'];
const BORDER_KEYS = ['border', 'image_border'];
const top = (k) => (Array.isArray(k) ? k[0] : k);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const objOf = (n) => (n && typeof n === 'object' ? plain(n) : n == null ? {} : { text: String(n) });
const storeKey = (source) => (source && !source.memory ? `slide-creator.last.${source.name}` : null);

// 図を開いたとき：その図で最後に使った設定を読む
export function loadLast(source) {
  let v = null;
  try {
    v = JSON.parse(localStorage.getItem(storeKey(source)) || 'null');
  } catch {
    // 読めなければ、覚えていないことにする
  }
  S.lastUse = v && typeof v === 'object' ? v : {};
}
function remember(part) {
  const next = { ...(S.lastUse || {}), ...part };
  if (same(next, S.lastUse)) return;
  S.lastUse = next; // 履歴の段階ごとに覚えるので、中身は書き換えず、入れ替える
  saveLast();
}
export function saveLast() {
  const key = storeKey(S.source);
  try {
    if (key) localStorage.setItem(key, JSON.stringify(S.lastUse || {}));
  } catch {
    // 覚えられなくても、書き込みは続ける
  }
}

// スライド全体の文字の設定。直前の設定のうち、これと同じ項目は覚えない（全体の設定を変えたら、次のボックスもそれに従うように）
const deckText = () => {
  const d = S.files['layout.yaml']?.doc?.get?.('defaults')?.toJSON?.() || {};
  return { font: textFormat({ node: { font: d.font } }).font, line_height: d.line_height ?? 1.2, para_space: d.para_space ?? 0 };
};

// box の設定を pairs（[[項目, 値], …]）に書き換えたとき
export function noteUse(box, pairs) {
  if (!S.lastUse) return;
  const keys = pairs.map(([k]) => top(k));
  const node = objOf(box.node);
  for (const [k, v] of pairs) {
    if (!Array.isArray(k)) node[k] = v;
    else if (k.length === 2) node[k[0]] = { ...(node[k[0]] || {}), [k[1]]: v };
  }
  if (box.kind === 'arrow') {
    if (!keys.some((k) => LINE_KEYS.includes(k))) return;
    const prev = S.lastUse.line || {};
    const head = node.head ?? ARROW_DEFAULT.head;
    const line = { width: node.width, color: node.color, dash: dashOf(node.dash) ?? undefined, glow: node.glow, head_size: node.head_size, head: prev.head, curveHead: prev.curveHead };
    // 矢じりの付け方は、矢印と曲線で別に覚える（直線は、いつも矢じり無し）
    if (node.curve) line.curveHead = head;
    else if (head !== 'none') line.head = head;
    return remember({ line });
  }
  for (const k of BORDER_KEYS) {
    const b = keys.includes(k) && node[k];
    if (b && Number(b.width ?? 1) > 0) remember({ border: { width: Number(b.width ?? 1), color: b.color ?? '#000000', ...(dashOf(b.dash) ? { dash: dashOf(b.dash) } : {}) } });
  }
  if (!['text', 'empty', 'image'].includes(box.kind)) return;
  if (!keys.some((k) => TEXT_KEYS.includes(k)) && !(keys.includes('text') && hasBoxText(node))) return;
  const deck = deckText();
  const { font } = textFormat({ node, inherited: box.inherited });
  const text = { font: {} };
  for (const k of new Set([...Object.keys(font), ...Object.keys(deck.font)])) if (!same(font[k], deck.font[k])) text.font[k] = font[k] ?? false;
  for (const k of ['line_height', 'para_space']) {
    const v = node[k] ?? box.inherited?.[k] ?? deck[k];
    if (v !== deck[k]) text[k] = v;
  }
  if (node.text_bg) text.text_bg = node.text_bg;
  remember({ text });
}

// 新しく引く線に書く設定（既定と同じ値は書かない）。kind は line / arrow / curve
export function lineNext(kind) {
  const l = S.lastUse?.line || {};
  const out = {};
  for (const k of ['width', 'color', 'dash', 'glow']) if (l[k] != null && l[k] !== ARROW_DEFAULT[k]) out[k] = l[k];
  const head = kind === 'line' ? 'none' : kind === 'curve' ? l.curveHead ?? 'none' : l.head ?? ARROW_DEFAULT.head;
  if (head !== ARROW_DEFAULT.head) out.head = head;
  if (head !== 'none' && l.head_size && l.head_size !== ARROW_DEFAULT.head_size) out.head_size = l.head_size;
  return out;
}

// 文字も文字の設定も無いボックスか
function isFresh(b) {
  if (!b?.src || S.layer !== 'main' || !['text', 'empty', 'image'].includes(b.kind)) return false;
  const n = objOf(b.node);
  return !hasBoxText(n) && !Object.keys(n.font || {}).length && ['line_height', 'para_space', 'text_bg'].every((k) => n[k] == null);
}
// そのボックスに初めて文字を書くときの設定 { font, line_height, para_space, text_bg }。使わないときは null
export function textNext(b) {
  const t = S.lastUse?.text;
  if (!t || !isFresh(b)) return null;
  const deck = deckText();
  const font = { ...deck.font, ...t.font };
  for (const k of Object.keys(font)) if (font[k] === false) delete font[k];
  return { font, line_height: t.line_height ?? deck.line_height, para_space: t.para_space ?? deck.para_space, ...(t.text_bg ? { text_bg: t.text_bg } : {}) };
}
// それを b に書くための [[項目, 値], …]（受け継ぐ値と同じなら書かない）
export function textNextPairs(b) {
  const node = textNext(b);
  return node ? textFormatPairs({ node }, b) : [];
}
export const isTextKey = (k) => TEXT_KEYS.includes(top(k));
// スケールバーの見た目（長さ・較正・文字の横のずれは、画像ごとのものなので覚えない）
const SB_KEYS = ['color', 'glow', 'size', 'width', 'gap', 'bold', 'hide_text'];
const sbLookOf = (sb) => Object.fromEntries(SB_KEYS.filter((k) => sb?.[k] != null).map((k) => [k, sb[k]]));
// スケールバーを before（無かったなら null）から sb に変えたとき。見た目を変えた・新しく付けたときだけ覚える
export function noteSb(sb, before) {
  if (!S.lastUse || !sb) return;
  const scalebar = sbLookOf(sb);
  if (before && same({ ...sbStyle(scalebar) }, { ...sbStyle(sbLookOf(before)) })) return;
  remember({ scalebar });
}
export const sbNext = () => S.lastUse?.scalebar || null;
// スケールバーの位置（近い辺からの距離。pt）。置いた・動かしたときに覚える
export function noteSbSpot(spot) {
  if (!S.lastUse || !spot) return;
  const r2 = (v) => Math.round(v * 100) / 100;
  remember({ sbSpot: { ...spot, dx: r2(spot.dx), dy: r2(spot.dy) } });
}
// スライドの上のバーの位置。mx・my は、これから動かす量（スライドの単位）
export function sbSpotAt(slide, path, mx = 0, my = 0) {
  const bar = slide?.elements.find((e) => e.type === 'scalebar' && e.path === path);
  const im = slide?.elements.find((e) => e.type === 'image' && e.path === path);
  if (!bar || !im) return null;
  const pt = (v) => (v / PER_INCH[S.layout.unit]) * 72;
  return sbSpotOf({ w: pt(im.rect.w), h: pt(im.rect.h), x: pt(Math.min(bar.x1, bar.x2) + mx - im.rect.x), y: pt(bar.y + my - im.rect.y), len: pt(Math.abs(bar.x2 - bar.x1)) });
}
// 新しいバーを置く位置：最後に置いた・動かしたバーと同じ所。まだ覚えていなければ、同じページ、無ければ近いページのバーに合わせる。どこにも無ければ null
export function sbSpotNext(slide, skip) {
  if (S.lastUse?.sbSpot) return S.lastUse.sbSpot;
  const all = S.layout?.slides || [];
  const at = all.indexOf(slide);
  for (const s of [...all].sort((a, b) => Math.abs(all.indexOf(a) - at) - Math.abs(all.indexOf(b) - at))) {
    for (const e of [...s.elements].reverse()) {
      const spot = e.type === 'scalebar' && !(s === slide && e.path === skip) && sbSpotAt(s, e.path);
      if (spot) return spot;
    }
  }
  return null;
}
export const borderNext = () => S.lastUse?.border || { width: 1, color: '#000000' };
