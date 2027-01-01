// 共有状態 S・共通定数・基本クエリ・フォーム部品
import { cutKey, cutMarksOf } from '../src/core/cutout.js';
import { FONTS, JA_FONTS } from '../src/core/html.js';
import { isGraphSrc } from './graph.js';
import { round2 } from './history-split.js';
import { toHex6, NO_COLOR } from './inline-support.js';
import { gradColors, isGrad } from '../src/core/gradient.js';

// グラフはボックスの大きさで描くので、同じ YAML でもボックスごとに別の絵になる。画像の表（大きさ・URL）はボックスごとの鍵で引く
export const graphKey = (src, path) => `${src}\u0000${path}`;
// 固定の PNG（graph_fixed）が、その画像（graph.yaml）から作ったものか。名前で見分ける
export const fixedMatches = (fx, src) => {
  const base = String(src).replace(/\.ya?ml$/i, '');
  return fx === `${base}.fixed.png` || new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.fixed-\\d+\\.png$`).test(fx);
};
export const LAYOUT_ENV = {
  imageKey: (src, path, node) => {
    if (isGraphSrc(src)) return graphKey(src, path);
    const marks = cutMarksOf(node);
    return marks ? cutKey(src, marks) : src;
  },
  // まだ描いていないグラフは、仮の大きさで置く
  imageSize: (k) => S.imageSizes.get(k) ?? (k.includes('\u0000') && !S.imageErrors.has(k) ? { w: 1000, h: 1000 } : null),
};

export const $ = (s) => document.querySelector(s);
export const IMAGE_RE = /\.(png|jpe?g|gif|svg|webp|tiff?)$/i;
// Chrome が表示できないので、読み込むときに変換する画像（HEIC は JPEG に、TIFF は PNG に）
export const CONV_RE = /\.(heic|heif|tiff?)$/i;

// HEIC（iPhone の写真）。layout.yaml には HEIC のまま書く。ブラウザでは表示できないので、プレビューと書き出しのときだけメモリの中で JPEG に変える（フォルダには何も書かない）
export const HEIC_RE = /\.(heic|heif)$/i;

export const S = {
  typeQueue: [], // ボックスを合わせて描き直すあいだに打った文字
  fitPending: false,
  source: null,
  files: {}, // 'layout.yaml' / 'templates/x.yaml' → { text, doc, dirty }
  assets: [],
  layout: null,
  error: null,
  slideId: null,
  selected: null, // 1 つだけ選んでいるときの path
  lineKind: 'line', // 線の道具で引くもの（line 直線 / arrow 矢印 / curve 曲線）
  curveDraw: null, // 曲線を引いている途中：{ pts: クリックした点 }
  sel: [], // 選択中のボックスの path（複数のこともある）
  edgeMode: null, // 複数選択時の境界・外周ドラッグの動作（null: 外周はスライド・内側は隣で比率 / 'slide' / 'scale' / 'ratio' / 'margin'）
  zoom: 1,
  outline: true,
  freeLayout: false, // フリーレイアウトモード（layout.yaml の editor.free_layout）
  prefs: {}, // 編集画面の設定（layout.yaml の editor。editor-prefs.js）
  imageSizes: new Map(),
  graphs: new Map(), // グラフの YAML の場所 → graph-app に描かせた画像 { blob, url, w, h, layout, want }
  graphMsg: '', // グラフを描くときの知らせ
  graphFailSig: null, // 描けなかったときのグラフの中身と大きさ（同じなら頼み直さない）
  imageURLs: new Map(),
  imageErrors: new Map(), // 読めなかった画像の場所 → 理由
  heicJpegs: new Map(), // HEIC の場所 → メモリの中で変えた JPEG
  layoutFiles: [], // 取り込めるレイアウト（サブフォルダの layout.yaml）
  importFor: null, // 「レイアウトを取り込む」の欄を開いているボックスの path
  overflow: [],
  view: null,
  bgEdit: null, // 背景を編集しているボックスの path（このあいだ、プレビューで選ぶのは背景の枠）
  layer: 'main', // 選択対象：main（主レイヤー）/ bg（背景）/ block（既存レイアウト）
  importSigs: null, // 取り込み元の layout.yaml の分割の形（既存レイアウトを見分ける）
  autoBlocks: new Map(), // 取り込み元と分割の形が同じボックスの path → 取り込み元
};


// ---------------------------------------------------------------- 表示

export function realSlide() {
  return S.layout?.slides.find((s) => s.id === S.slideId) || null;
}

// いま選べる枠の一覧を持つスライド。背景の編集中は、そのボックスの背景を分けた枠だけを選べる
export function curSlide() {
  const s = realSlide();
  if (!s || S.layer !== 'bg') return s;
  return { ...s, boxes: (S.bgEdit && s.bgBoxes?.[S.bgEdit]) || [] };
}

// フリーレイアウトモードで編集しているか（固定ボックスは、選ぶ・画像を置く・分けるなどの対象にしない）
export const freeOnly = () => !!S.freeLayout && S.layer === 'main';
// ページに置いた自由配置の要素か（ボックスの中身に重ねた要素は、固定ボックスの一部なので含めない）
export const isPageFree = (b) => !!b?.free && !b.in;

export function findBox(path) {
  const s = curSlide();
  return s?.boxes.find((b) => b.path === path) || null;
}


const KIND_LABEL = { empty: '空き', split: '分割', grid: '格子', image: '画像', text: 'テキスト', arrow: '矢印' };
const KIND_OPTS = [['text', 'テキスト'], ['image', '画像'], ['layout', 'レイアウトをインポート…']];
export const FIT_OPTS = [['contain', '画像全体を表示'], ['cover', 'ボックス全体に表示（はみ出し部分を切り取り）'], ['stretch', '引き伸ばし（縦横比を変更）']];
export const H_OPTS = [['left', '左'], ['center', '中央'], ['right', '右']];
export const FONT_OPTS = FONTS.map((f) => [f, f]);
export const JA_FONT_OPTS = JA_FONTS.map((f) => [f, f]);
export const DEFAULT_SIZE = 24; // 文字の大きさの既定（pt）
export const V_OPTS = [['top', '上'], ['middle', '中央'], ['bottom', '下']];


export function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
export function h2(...parts) {
  const d = h('span', 'in');
  d.append(...parts);
  return d;
}
export function fieldset(title) {
  const f = h('fieldset');
  if (title) f.append(h('legend', null, title));
  return f;
}
export function row(label, input, hint) {
  const r = h('div', 'row');
  const wrap = input.classList?.contains('in') ? input : h2(input);
  r.append(h('label', null, label), wrap);
  if (hint) r.append(h('div', 'hint', hint));
  return r;
}
export function textEl(value, placeholder, onCommit) {
  const i = document.createElement('input');
  i.type = 'text';
  i.value = value;
  i.placeholder = placeholder;
  i.onchange = () => onCommit(i.value.trim());
  return i;
}
// 数の欄。打っている途中でも、手を止めたら（0.35 秒）書き込む。矢印（▲▼）でもすぐ書き込む。
// 書き込んだ値と同じなら、欄を離れたときに書き直さない。
// プレビューを押して欄を離れたときは、押したクリック（ボックスを選ぶ）が終わってから書き込む
// （先に書き込むとプレビューの描き直しが始まり、そのクリックが届かず、もう一度押す必要があった）
export function numEl(value, placeholder, onCommit, step = 'any') {
  const i = document.createElement('input');
  i.type = 'number';
  i.step = step;
  i.value = value;
  i.placeholder = placeholder;
  i._liveVal = i.value;
  const commit = () => {
    clearTimeout(i._t);
    const v = i.value;
    if (v === '' || !Number.isFinite(+v) || v === i._liveVal) return;
    i._liveVal = v;
    if (S.holdCommit) S.heldCommits.push(() => onCommit(v));
    else onCommit(v);
  };
  i.oninput = () => {
    clearTimeout(i._t);
    i._t = setTimeout(commit, 350);
  };
  i.onchange = commit;
  i._commit = commit;
  return i;
}
// プレビューを押しているあいだに来た書き込みを、クリックが終わってから行う
export function flushHeldCommits() {
  clearTimeout(S.holdTimer);
  S.holdCommit = false;
  const q = S.heldCommits || [];
  S.heldCommits = [];
  for (const f of q) f();
}
export function selectEl(opts, value, onChange) {
  const s = document.createElement('select');
  for (const [v, l] of opts) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = l;
    s.append(o);
  }
  s.value = value ?? '';
  s.onchange = () => onChange(s.value);
  return s;
}
export function checkEl(label, value, onChange) {
  const l = h('label', 'chk');
  const i = document.createElement('input');
  i.type = 'checkbox';
  i.checked = !!value;
  i.onchange = () => onChange(i.checked);
  l.append(i, label);
  return l;
}
export function colorEl(value, onCommit) {
  const wrap = h('span', 'in');
  const c = document.createElement('input');
  c.type = 'color';
  // 色を選ぶ画面に、このスライドで使っている色を候補として出す
  c.setAttribute('list', refreshColorList());
  const norm = normColor(value);
  c.value = norm || '#000000';
  const t = textEl(value ?? '', '（なし）', (v) => onCommit(v));
  c.oninput = () => (t.value = c.value);
  c.onchange = () => onCommit(c.value);
  wrap.append(c, t);
  return wrap;
}

// いまのスライドで使っている色（多く使っている順。"#RRGGBB"）。文字の色・一部の文字の色・文字の下地・光彩・背景・枠線
export function usedColors() {
  const count = new Map();
  const add = (c) => {
    if (isGrad(c)) return gradColors(c).forEach(add);
    const x = c && typeof c === 'string' ? toHex6(c) : null;
    if (x && x !== NO_COLOR.slice(1).toUpperCase()) count.set(x, (count.get(x) || 0) + 1);
  };
  eachPaint(add);
  return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([x]) => `#${x}`);
}
// いまのスライドで使っているグラデーション（"gradient(…)"）を、使っている所の数だけ並べたもの
export function usedGrads() {
  const out = [];
  eachPaint((c) => isGrad(c) && out.push(c));
  return out;
}
// いまのスライドの、色を付けられる所すべての値を add に渡す
function eachPaint(add) {
  const s = realSlide();
  if (!s) return;
  for (const e of s.elements || []) {
    if (e.type === 'text') {
      add(e.font?.color);
      add(e.font?.glow?.color);
      add(e.text_bg?.color);
      for (const m of String(e.text).matchAll(/<color\s+(#?[0-9a-fA-F]{6}|gradient\([^()<>]*\))\s*>/gi)) add(m[1]);
    } else if (e.type === 'arrow') {
      add(e.color);
    } else if (e.type === 'rect' || e.type === 'shape') {
      add(e.fill);
      add(e.border?.color);
    }
  }
}

// 色を選ぶ所に並べる候補：このスライドで使っている色（多く使っている順）のあとに、決まった色
export const candColors = () => [...new Set([...usedColors(), '#000000', '#FFFFFF', '#FF0000', '#0070C0', '#FFC000', '#00B050'].map((c) => (c.startsWith('#') ? c : `#${c}`).toUpperCase()))];
// 色の欄 c の「色を選ぶ画面」の開け閉め。開いているときにもう一度 c を押したら、閉じるだけにする（開き直さない）。
//   c.pickerOpen()  … 開いているか
//   c.closePicker() … 閉じる。選びかけていた色は、画面の外を押して閉じたときと同じく、決めた色にする
// 押した瞬間にブラウザが先に画面を閉じるので、押す直前まで開いていたかを、開いているあいだ見張って覚えておく
export function trackPicker(c) {
  const isOpen = () => {
    try {
      return c.matches(':open');
    } catch {
      return false; // :open を知らないブラウザでは、押すたびに開く
    }
  };
  let seen = false;
  let was = false;
  let dirty = false;
  let timer = null;
  const watch = () => {
    clearInterval(timer);
    seen = isOpen();
    if (seen) timer = setInterval(() => !(seen = isOpen()) && clearInterval(timer), 50);
  };
  c.pickerOpen = () => seen || isOpen();
  c.closePicker = () => {
    clearInterval(timer);
    seen = false;
    if (isOpen()) {
      const v = c.value;
      c.type = 'text'; // 種類を変えると、ブラウザは開いている画面を閉じる
      c.type = 'color';
      c.value = v;
    }
    if (dirty) c.dispatchEvent(new Event('change', { bubbles: true }));
  };
  c.addEventListener('input', () => (dirty = true));
  c.addEventListener('change', () => (dirty = false), true);
  c.addEventListener('pointerdown', () => (was = c.pickerOpen()));
  c.addEventListener('click', (e) => {
    if (was) {
      was = false;
      e.preventDefault();
      return c.closePicker();
    }
    setTimeout(watch, 0);
  });
  return c;
}
// 「任意の色」のボタン。見た目はボタンで、どこを押しても、重ねてある色の欄を押したことになる（1 回押すだけで色を選ぶ画面が開く）
export function anyColorBtn(value, onPick) {
  const w = h('span', 'any-color');
  const c = document.createElement('input');
  c.type = 'color';
  c.value = value;
  c.title = 'カラーピッカーを開く';
  const chip = h('i');
  chip.style.background = value;
  c.oninput = () => (chip.style.background = c.value);
  c.onchange = () => onPick(c.value);
  trackPicker(c);
  w.append(chip, '任意の色…', c);
  return w;
}

// 色の入力欄の候補（<datalist>）を、いまのスライドの色に作り直し、その id を返す
export function refreshColorList() {
  let dl = document.getElementById('used-colors');
  if (!dl) {
    dl = document.createElement('datalist');
    dl.id = 'used-colors';
    document.body.append(dl);
  }
  dl.replaceChildren(...usedColors().map((c) => Object.assign(document.createElement('option'), { value: c.toLowerCase() })));
  return dl.id;
}
export function btn(label, fn) {
  const b = h('button', null, label);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
export function normColor(v) {
  if (!v) return null;
  const s = String(v).replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(s)) return `#${s}`;
  if (/^[0-9a-f]{3}$/i.test(s)) return `#${s.split('').map((c) => c + c).join('')}`;
  return null;
}
export const fmt = (v) => (+v).toFixed(2).replace(/\.?0+$/, '');
export function fmtList(v) {
  if (v == null) return '';
  return Array.isArray(v) ? v.join(', ') : String(v);
}
export function parseLen(s) {
  if (s === '') return undefined;
  return /^-?[\d.]+$/.test(s) ? +s : s;
}
// 分割の比の欄。長さで固定した部分（"3cm" など）があれば、いまの長さを比にして見せる
export function fmtRatio(box, node) {
  const r = node.ratio;
  if (!Array.isArray(r) || r.every((x) => typeof x === 'number')) return fmtList(r);
  const kids = curSlide().boxes.filter((b) => b.parent === box.path);
  if (kids.length !== r.length) return fmtList(r);
  return kids.map((b) => round2(node.split === 'rows' ? b.rect.h : b.rect.w)).join(', ');
}
// 比は数だけを受け付ける（単位を付けても長さには固定しない）。空なら外す（同じ比）。書けていなければ null
export function parseRatio(s, n) {
  if (!s.trim()) return undefined;
  const parts = s.split(/[,\s]+/).filter(Boolean).map((x) => parseFloat(x));
  if (parts.length !== n || parts.some((x) => !(x > 0))) return null;
  return parts;
}
export function parseList(s) {
  if (s === '') return undefined;
  const parts = s.split(/[,\s]+/).filter(Boolean).map(parseLen);
  return parts.length === 1 ? parts[0] : parts;
}


// ---------------------------------------------------------------- 全体

export function status(msg, isErr = false) {
  // ヘッダーのレイアウトを揺らさないよう、プレビュー上の一時メッセージ（#toast）のみで知らせる
  const t = $('#toast');
  if (!t) return;
  clearTimeout(status.timer);
  if (!msg || msg === '読み込み中…') {
    t.hidden = true;
    return;
  }
  t.textContent = msg;
  t.className = isErr ? 'toast err' : 'toast';
  t.hidden = false;
  status.timer = setTimeout(() => (t.hidden = true), isErr ? 5000 : 2200);
}


