// テキストボックスの道具（S.tool が 'text'）：マウスの位置に出る縦線から、そのまま文字を打つ。
// 縦線の実体は、図の上に仮に置いた書く欄。打ち始めたらその場に止め（道具は終わる）、手を止めたときにテキストボックスとして書き込む。
// 書き込むと図が描き直されるので、描き直すあいだに打った文字は S.typeQueue に覚え、できたボックスの書く欄に入れる（releaseFit）。
// 何も打たなければ、何も書き込まない
import { textCSS } from '../src/core/html.js';
import { convert, defaultPadding, parseBox, toUnit } from '../src/core/units.js';
import { DEFAULT_SIZE, S, $, curSlide, findBox } from './state.js';
import { canvasPoint, select, setSel } from './preview.js';
import { besideSpot, groupIdOf, groupParentOf, isFreeText, pushFree, setTool, showGhost } from './canvas-ops.js';
import { isImageBox } from './free-layout.js';
import { fileChanged, plain, redo, round2, undo } from './history-split.js';
import { dropTypedFont, fixJaSpans, imeFont, insertSoftBreak, offsetsIn, rangeAt, serializeRich } from './inline-support.js';
import { textNext, textNextPairs } from './last-style.js';

// いまの書く欄 { slide, at（縦線の位置）, spot（隣に置くとき：besideSpot の結果）, fixed（クリックで止めた）, started（打ち始めた）, html, pos, el, ed, composing, leave, done }
let ft = null;

// これから置くテキストボックスを、まだ何も書いていないボックスとして扱う（書式の既定値を決めるため）
const blank = () => ({ src: {}, kind: 'text', node: {}, free: true, inherited: curSlide()?.boxes[0]?.inherited || {} });
// ref：隣に置くときの、隣のテキストボックス。その書式と同じにする
function lookOf(ref) {
  if (ref) {
    const n = ref.node || {};
    const inh = ref.inherited || {};
    const font = { size: DEFAULT_SIZE, ...(inh.font || {}), ...(plain(n.font) || {}) };
    const lh = n.line_height ?? inh.line_height ?? 1.2;
    return { font, lh, ps: n.para_space ?? inh.para_space ?? 0, align: n.align ?? inh.align ?? 'left', bg: plain(n.text_bg), lineU: convert(font.size * lh, 'pt', S.layout.unit) };
  }
  const b = blank();
  const n = textNext(b) || {};
  const font = { size: DEFAULT_SIZE, ...(b.inherited.font || {}), ...(n.font || {}) };
  const lh = n.line_height ?? b.inherited.line_height ?? 1.2;
  return { font, lh, ps: n.para_space ?? b.inherited.para_space ?? 0, align: b.inherited.align || 'left', bg: n.text_bg, lineU: convert(font.size * lh, 'pt', S.layout.unit) };
}
// p が、すでにあるテキストボックスのすぐ外（スライドの短い辺の 1/8 まで。画像ボックスと同じ）なら、その隣の場所
function textSpot(p) {
  const all = (curSlide()?.boxes || []).filter(isFreeText);
  return besideSpot(p, all.filter((b) => b.kind === 'text' && !isImageBox(b)), all, Math.min(S.layout.width, S.layout.height) / 8);
}
// 隣に置くときに写さない項目（文字・場所・グループの名前など、そのボックスだけのもの）
const OWN_KEYS = ['fixed_size', 'text', 'x', 'y', 'w', 'h', 'id', 'group', 'group_even'];
const hasText = (f) => !!f.ed.textContent.replace(/[\u200b\s]/g, '');
const caretTo = (ed, r) => {
  const sel = ed.ownerDocument.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
};

// 道具を選んだ・やめたとき、図を描き直したときに呼ぶ
export function syncFreeType() {
  const on = S.tool === 'text' && S.layer === 'main';
  // 書いている途中でもう一度道具を選んだ：書いた分を置いてから、次を始める
  if (on && ft?.started && ft.ed?.isConnected) commit(ft, { keep: false });
  if (!on && ft && !ft.started) drop();
  if (ft && ft.slide !== S.slideId) drop();
  if (on && !ft) {
    ft = { slide: S.slideId, at: null };
    ft.at = mousePoint();
    ft.spot = ft.at ? textSpot(ft.at) : null;
    // 選んでいたボックスの書く欄に選択範囲が残っていると、打った文字がそこに入るので外す
    $('#frame').contentDocument?.getSelection()?.removeAllRanges();
  }
  if (ft && !ft.ed?.isConnected) build(ft);
}
// いまのマウスの位置（図の上の点）。図の上に出ているアイコンの上も含む。スライドの外なら null
function mousePoint() {
  const frame = $('#frame');
  const w = frame.contentWindow;
  const r = frame.getBoundingClientRect();
  const m = S.mouseAt || (S.mouseXY && { x: S.mouseXY[0] - r.left, y: S.mouseXY[1] - r.top });
  if (!m || !S.view || m.x < 0 || m.y < 0 || m.x > r.width || m.y > r.height) return null;
  const p = canvasPoint({ pageX: m.x + w.scrollX, pageY: m.y + w.scrollY });
  return p.x >= 0 && p.y >= 0 && p.x <= S.layout.width && p.y <= S.layout.height ? p : null;
}
function drop() {
  const f = ft;
  ft = null;
  if (!f) return;
  f.done = true;
  clearTimeout(f.timer);
  f.el?.remove();
  if (f.spot) showGhost(null);
}

function build(f) {
  const doc = $('#frame').contentDocument;
  const sec = doc?.querySelector('section.slide');
  if (!sec || !S.ppu) return;
  const el = doc.createElement('div');
  el.className = 'txt ftype';
  const ed = doc.createElement('div');
  ed.contentEditable = 'true';
  ed.spellcheck = false;
  ed.innerHTML = f.html || '<div class="pa"><br></div>';
  el.append(ed);
  sec.append(el);
  Object.assign(f, { el, ed, composing: false });
  dress(f);
  hook(f, el, ed);
  place(f);
  if (f.started) showOn(f);
  focus(f);
}
// 書く欄に書式を付ける（隣に置くときは、隣のボックスの書式）
function dress(f) {
  f.look = lookOf(f.spot?.ref);
  f.el.style.cssText = '';
  for (const [k, v] of textCSS(f.look.font, f.look.lh)) f.el.style.setProperty(k, v);
  f.el.style.setProperty('--ps', `${f.look.ps}pt`);
  f.el.style.textAlign = f.look.align;
}
// 打ち始める位置を p にする（null なら出さない）。隣に置ける所なら、そこを示す
function aim(f, p) {
  const was = f.spot;
  f.at = p;
  f.spot = p ? textSpot(p) : null;
  if (f.spot?.ref.path !== was?.ref.path) dress(f);
  place(f);
}
// 縦線を at に合わせる：横は打ち始めの位置、縦は 1 行目の真ん中。ボックスがスライドの外に出ないようにする
function place(f) {
  f.el.style.display = f.at ? '' : 'none';
  if (!f.started) showGhost(f.spot ? { rect: f.spot.rect, ref: f.spot.ref.rect } : null);
  if (!f.at) return;
  const pad = parseBox(f.spot?.ref.node?.padding ?? defaultPadding('text'), S.layout.unit);
  const { width: W, height: H } = S.layout;
  const { lineU } = f.look;
  const clamp = (v, hi) => Math.max(0, Math.min(v, Math.max(0, hi)));
  const x = round2(f.spot ? f.spot.rect.x : clamp(f.at.x - pad.l, W - pad.l - pad.r - lineU));
  const y = round2(f.spot ? f.spot.rect.y : clamp(f.at.y - lineU / 2 - pad.t, H - pad.t - pad.b - lineU));
  Object.assign(f, { x, y, pad, maxW: Math.max(0.01, W - x - pad.l - pad.r) });
  Object.assign(f.el.style, { left: `${(x + pad.l) * S.ppu}px`, top: `${(y + pad.t) * S.ppu}px` });
  f.ed.style.maxWidth = `${f.maxW * S.ppu}px`;
}
// キーの入力を書く欄に向ける（設定欄の入力中なら奪わない）
function focus(f) {
  if (!f.at) return;
  const frame = $('#frame');
  const ae = document.activeElement;
  if (/^(input|textarea|select)$/i.test(ae?.tagName || '')) return;
  if (ae === frame && f.ed.ownerDocument.activeElement === f.ed) return;
  frame.focus({ preventScroll: true });
  f.ed.focus({ preventScroll: true });
  f.ed.ownerDocument.execCommand('defaultParagraphSeparator', false, 'div');
  caretTo(f.ed, rangeAt(f.ed, f.pos || { start: 0, end: 0, ps: [0, 0], pe: [0, 0] }));
}
// 打ち始めたあとの見た目：クリックできるようにし、直前の設定に文字の下地があれば敷く
function showOn(f) {
  f.el.classList.add('on');
  const bg = typeof f.look.bg === 'string' ? { color: f.look.bg } : f.look.bg;
  if (!bg?.color) return;
  const c = `color-mix(in srgb, ${bg.color} ${(bg.opacity ?? 1) * 100}%, transparent)`;
  Object.assign(f.ed.style, { background: c, boxShadow: `0 0 0 ${bg.margin != null ? `${toUnit(bg.margin, S.layout.unit) * S.ppu}px` : '.15em'} ${c}` });
}
// 打ち始めた：その場に止め、道具を終える
function begin(f) {
  if (f.started) return;
  f.started = true;
  if (f.spot) showGhost(null);
  showOn(f);
  if (S.tool === 'text') setTool(null);
}

function hook(f, el, ed) {
  const later = () => {
    clearTimeout(f.timer);
    f.timer = setTimeout(() => (f.composing ? later() : commit(f, { keep: true, focus: true })), 600);
  };
  const keep = () => {
    f.html = ed.innerHTML;
    f.pos = offsetsIn(ed);
  };
  ed.addEventListener('beforeinput', (e) => {
    if (!f.done) return;
    // 書き込んで描き直しているあいだ：打った順に覚える（変換中の文字は、確定したときに覚える）
    if (f.composing || e.isComposing) return;
    const k = { insertParagraph: 'para', insertLineBreak: 'para', deleteContentBackward: 'del', deleteContentForward: 'fdel' }[e.inputType];
    if (e.inputType === 'insertText' && e.data) S.typeQueue.push(['text', e.data]);
    else if (k) S.typeQueue.push([k]);
    e.preventDefault();
  });
  ed.addEventListener('compositionstart', () => {
    f.composing = true;
    if (!f.done) begin(f);
  });
  ed.addEventListener('compositionend', (e) => {
    f.composing = false;
    if (f.done) {
      if (e.data) S.typeQueue.push(['text', e.data]);
      return;
    }
    imeFont(ed, '');
    dropTypedFont(ed);
    fixJaSpans(ed);
    keep();
    later();
  });
  ed.addEventListener('input', (e) => {
    if (f.done) return;
    begin(f);
    dropTypedFont(ed);
    if (f.composing || e.isComposing) return imeFont(ed, e.data);
    if (!ed.firstElementChild) {
      ed.innerHTML = '<div class="pa"><br></div>'; // 全部消した
      caretTo(ed, rangeAt(ed, { start: 0, end: 0, ps: [0, 0], pe: [0, 0] }));
    }
    fixJaSpans(ed);
    keep();
    later();
  });
  ed.addEventListener('paste', (e) => {
    e.preventDefault();
    const t = e.clipboardData.getData('text/plain');
    if (!t) return;
    if (f.done) S.typeQueue.push(['text', t]);
    else ed.ownerDocument.execCommand('insertText', false, t);
  });
  ed.addEventListener('keydown', (e) => {
    if (f.done || f.composing || e.isComposing || e.keyCode === 229) return;
    const mod = e.metaKey || e.ctrlKey;
    const own = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (e.key === 'Tab') return own();
    if (e.key === 'Enter' && e.shiftKey) {
      own();
      return insertSoftBreak(ed);
    }
    if (e.key === 'Escape') {
      own();
      if (hasText(f)) return commit(f, { keep: true });
      return cancel();
    }
    if (mod && (e.code === 'KeyZ' || e.code === 'KeyY')) {
      own();
      const typed = hasText(f);
      cancel(); // まだ書き込んでいない文字は、置かなかったことにする
      if (!typed) return e.shiftKey || e.code === 'KeyY' ? redo() : undo();
    }
  });
  // 上の帯や設定欄に移った：書いた分を置き、選んだ状態にする
  ed.addEventListener('blur', () => setTimeout(() => {
    if (f.done || f.leave || !f.started || f.el !== el) return;
    if (document.activeElement === $('#frame') && ed.ownerDocument.activeElement === ed) return; // ほかのアプリに移っただけ
    commit(f, { keep: true });
  }, 0));
}
function cancel() {
  drop();
  if (S.tool === 'text') setTool(null);
  $('#frame').focus({ preventScroll: true });
}

// 書いた文字を、テキストボックスとして書き込む。keep：置いたボックスを選ぶ。focus：続けて書けるようにする
function commit(f, { keep, focus: go }) {
  if (f.done) return;
  clearTimeout(f.timer);
  if (!hasText(f)) {
    // 打った文字を全部消した：書いている途中なら待ち、ほかへ移ったのなら何も置かない
    if (!go && f === ft) drop();
    return;
  }
  const px = S.ppu * S.view.s;
  const r = f.ed.getBoundingClientRect();
  const up = (v) => Math.ceil(v * 100) / 100;
  const w = up(Math.min(r.width / px + 1 / px, f.maxW) + f.pad.l + f.pad.r);
  const h = up(r.height / px + f.pad.t + f.pad.b);
  const item = { x: f.x, y: f.y, w, h, text: serializeRich(f.ed) };
  if (f.spot) {
    const { ref, side } = f.spot;
    for (const [k, v] of Object.entries(plain(ref.node) || {})) if (!OWN_KEYS.includes(k)) item[k] = v;
    // 左（上）に置くときは、隣のボックスに付いている辺をそろえる
    if (side[0] < 0) item.x = round2(Math.max(0, ref.rect.x - w));
    if (side[1] < 0) item.y = round2(Math.max(0, ref.rect.y - h));
    // 隣のボックスと同じグループの子にする（隣がまだグループに入っていなければ、隣が親になる）
    const now = S.slideId === f.slide ? findBox(ref.path) : null;
    if (isFreeText(now)) item.group = groupIdOf(groupParentOf(now) || now);
  }
  for (const [k, v] of f.spot ? [] : textNextPairs(blank())) {
    if (v === undefined) continue;
    if (Array.isArray(k)) item[k[0]] = { ...(item[k[0]] || {}), [k[1]]: v };
    else item[k] = v;
  }
  const pos = offsetsIn(f.ed);
  f.done = true;
  if (f === ft) ft = null;
  const p = pushFree(f.slide, item);
  if (!p) return f.el.remove();
  const here = keep && S.slideId === f.slide;
  if (here) {
    S.sbSel = [];
    setSel([p]);
    S.inlineRestore = { path: p, pos: go ? pos : null, focus: !!go };
    if (go) S.fitPending = true;
  }
  if (S.slideId === f.slide) S.pendingFit = [p];
  const done = fileChanged('layout.yaml');
  if (here) done.then(() => S.selected === p && select(p));
}
// 保存の前など：打ちかけの文字を書き込む
export const flushFreeType = () => ft?.started && !ft.composing && commit(ft, { keep: true, focus: true });
// 変換中は、図の描き直しを差し替えない（変換が切れるため）
export const freeTypeBusy = () => !!$('#frame')?.contentDocument?.querySelector('.ftype') && composingIn();
let composingFrame = null;
const composingIn = () => composingFrame === $('#frame')?.contentDocument;

// クリックした位置に縦線を止める（まだ打っていなければ、別の所をクリックして置き直せる）
export function fixFreeType(p) {
  if (!ft) syncFreeType();
  if (!ft?.el) return;
  ft.fixed = true;
  aim(ft, p);
  focus(ft);
}

// プレビューを作り直すたびに付ける
export function installFreeType(doc) {
  const win = doc.defaultView;
  doc.addEventListener('compositionstart', () => (composingFrame = doc), true);
  doc.addEventListener('compositionend', () => (composingFrame = null), true);
  doc.addEventListener('mousemove', (e) => {
    if (!ft?.el || ft.started || S.tool !== 'text' || !S.view) return;
    if (!ft.fixed) {
      aim(ft, canvasPoint(e));
    }
    focus(ft);
  });
  doc.documentElement.addEventListener('mouseleave', () => {
    if (!ft?.el || ft.started || ft.fixed) return;
    aim(ft, null);
  });
  // 書いている欄の中のクリック・ドラッグは、ふつうの文字の選択にする。外を押したら、その操作が済んでから書き込む
  for (const t of ['mousedown', 'mouseup', 'click', 'dblclick']) {
    win.addEventListener(t, (e) => {
      const f = ft;
      if (!f?.started || !f.el) return;
      if (f.el.contains(e.target)) return e.stopPropagation();
      if (t === 'mousedown') f.leave = true;
      if (f.leave && (t === 'mousedown' || t === 'mouseup')) setTimeout(() => commit(f, { keep: false }), t === 'mouseup' ? 0 : 1500);
    }, true);
  }
}
