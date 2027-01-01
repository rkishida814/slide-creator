// 左の設定欄・コピー＆ペースト・グラフ連携・画像補正・レイアウト取込・トリミング連携
import { resolveDoc } from '../src/core/resolve.js';
import { LINE_LABEL, SHAPE_LABEL, alignDefault, alignNow } from '../src/core/layout.js';
import { isGrad, solidOf } from '../src/core/gradient.js';
import { paintCSS } from './gradient-ui.js';
import { PER_INCH, toUnit, convert, defaultPadding, imagePadding, backgroundPadding, parseBox, graphOut, isBgTree, applyLum, imageTurnOf, turnCrop } from '../src/core/units.js';
import { isGraphSrc, editGraph } from './graph.js';
import { parse, stringify, setProp, replaceNode, getJS, YAML, toSlide } from './edit.js';
import { scaleLengths, canvasFactors } from '../src/core/resize-canvas.js';
import { openCrop } from './crop.js';
import { noteSb, noteSbSpot, sbNext, sbSpotNext } from './last-style.js';
import { forgetCuts, openCut, prepareCut } from './cutout.js';
import { cutMarksOf } from '../src/core/cutout.js';
import { spinOf, coverCrop, drawSpun, spinVec, normDeg } from '../src/core/spin.js';
import { importLayout, placeImported, joinPath, dirOf } from '../src/core/import.js';
import { sbStyle, metersPerPx, barPx, unitFactor, fmtLen, sbPeer, sbCrop, sbNatXY, sbRelXY } from '../src/core/scalebar.js';
import { isMixSel } from './objsel.js';
import { markSel } from './mark-ui.js';
import { sbSelList } from './scalebar-ui.js';
import { groupCrop, imageBoxSize } from './free-layout.js';
import { groupItems, readingOrder, translateGroup } from '../src/core/box-translate.js';
import { hasObjects, objectFrame } from '../src/core/objects.js';
import { pref, setPref } from './editor-prefs.js';
import { $, S, findBox, freeOnly, h, fmt, numEl, refreshColorList, normColor, status, row, checkEl, fieldset, btn, curSlide, textEl, h2, selectEl, H_OPTS, V_OPTS, fmtRatio, parseRatio, parseLen, fmtList, parseList, graphKey, FIT_OPTS, CONV_RE, HEIC_RE, colorEl } from './state.js';
import { rebuild, graphJob, isGraphBusy } from './loader.js';
import { selectionRect, alignFree, overlaps, isLeaf, setSel, applyView, leafAt, select } from './preview.js';
import { fitBoxesToCrop, imageView } from './boxfit.js';
import { setSplitBelowMany, imageHasGap, fitImagesBelow, splitOffEnd, fitImageBelow, freeFitSize } from './autofit.js';
import { arrowFields, groupMates, isFreeText, isEmptySpace } from './canvas-ops.js';
import { edit, round2, fileChanged, splitEntries, round4, within, plain, retryAfterTranspose, pickSelection, replaceSelection, writeEntries, setChildCount, editMany, withImageAlign } from './history-split.js';
import { startInline } from './inline-support.js';
import { markCopiedBoxes } from './copy-mark.js';
import { resetAxis } from './graph-axis.js';
import { plotHeightOf, plotWidthOf, alignPlan } from './align.js';
import { renderBgProps, renderBlockProps } from './layers-export.js';

// ---------------------------------------------------------------- 設定欄

// 名前の列の幅を、画面に出ている名前のうち最も長いものに合わせる（入力欄の左端を全部揃える）
function fitLabels() {
  // 項目名の列の幅は、「スライド全体」と「選択中のボックス」の欄で別々に、いちばん長い項目名に合わせる
  for (const el of [$('#global'), $('#node')]) {
    if (!el) continue;
    el.style.setProperty('--label-w', 'max-content');
    const ws = [...el.querySelectorAll('.row > label')].map((l) => l.getBoundingClientRect().width);
    el.style.setProperty('--label-w', `${Math.ceil(Math.max(40, ...ws))}px`);
  }
}

// 設定欄を作り直す。テキストの欄（とその大きさの欄）を使っている最中なら、作り直した欄に、選んでいた範囲（先頭から何文字目か）と
// カーソルを写す（打った文字や大きさを書き込むと、ボックスを文字の高さに合わせるために描き直すことがあり、そのたびに欄が作り直されるため。
//   ボックスを直すとボックスの場所が変わることがあるので、古い欄は戻さず、新しい欄に移る）
export function renderProps() {
  const act = document.activeElement;
  const nums = () => [...$('#node').querySelectorAll('input[type=number]')];
  const numAct = act && act.tagName === 'INPUT' && act.type === 'number' && $('#node').contains(act)
    ? { i: nums().indexOf(act), v: act.value, live: act._liveVal }
    : null;
  const oldWrap = act?.closest?.('.rich-wrap');
  const inUse = oldWrap && $('#node').contains(oldWrap) ? oldWrap : null;
  let pos = null;
  let toSize = false;
  if (inUse) {
    const oldEd = inUse.querySelector('.rich');
    toSize = act.classList.contains('rich-size');
    const sel = getSelection();
    const r = sel.rangeCount && oldEd.contains(sel.getRangeAt(0).startContainer) ? sel.getRangeAt(0) : inUse._getSaved?.();
    if (r && oldEd.contains(r.startContainer) && oldEd.contains(r.endContainer)) {
      const off = (node, o) => {
        const x = document.createRange();
        x.setStart(oldEd, 0);
        x.setEnd(node, o);
        return x.toString().length;
      };
      pos = { start: off(r.startContainer, r.startOffset), end: off(r.endContainer, r.endOffset) };
    }
  }
  renderPropsInner();
  // 数の欄に打っている途中で描き直したら、作り直した同じ欄にカーソルと打った値を戻す
  if (numAct && !act.isConnected && numAct.i >= 0) {
    const n = nums()[numAct.i];
    if (n) {
      if (n.value !== numAct.v) n.value = numAct.v;
      n._liveVal = numAct.live;
      n.focus({ preventScroll: true });
    }
  }
  if (!inUse || inUse.isConnected) return;
  const nw = $('#node').querySelector('.rich-wrap');
  if (!nw) return;
  const ed = nw.querySelector('.rich');
  // 先頭から n 文字目の位置（文字の節と、その中の位置）。節の境目では、範囲の始まりは次の節の頭に、終わりは前の節の末尾に置く
  const at = (n, isStart) => {
    const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
    let last = null;
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      if (isStart ? n < t.nodeValue.length : n <= t.nodeValue.length) return [t, n];
      n -= t.nodeValue.length;
      last = t;
    }
    return last ? [last, last.nodeValue.length] : [ed, ed.childNodes.length];
  };
  let r = null;
  if (pos) {
    r = document.createRange();
    r.setStart(...at(pos.start, pos.start < pos.end));
    r.setEnd(...at(pos.end, false));
  }
  if (toSize) {
    // 大きさの欄を使っていたら、その欄にカーソルを戻し、選んでいた範囲を覚えさせる
    nw._setSaved?.(r);
    nw.querySelector('.rich-size')?.focus();
    return;
  }
  ed.focus();
  if (r) {
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }
}

function renderPropsInner() {
  renderGlobal();
  queueMicrotask(fitLabels);
  if (S.keepPanel && S.keepPanel === S.selected) {
    S.keepPanel = null;
    return;
  }
  S.keepPanel = null;
  const el = $('#node');
  el.innerHTML = '';
  if (!S.layout) return;
  if (S.layer === 'bg') return renderBgProps(el);
  if (S.layer === 'block') return renderBlockProps(el);
  if (isMixSel()) {
    el.append(h('h2', null, '選択中の要素'), h('p', 'meta', `ボックス・線 ${S.sel.length} 個、スケールバー ${sbSelList().length} 個`));
    return;
  }
  if ((S.sel || []).length > 1) return renderMulti(el);
  const mk = markSel();
  if (mk) return void el.append(markFields(mk.box, mk.box.node)); // 画像上の四角を選んでいるとき
  const box = S.selected ? findBox(S.selected) : null;
  el.append(h('h2', null, '選択中のボックス'));
  if (!box) {
    el.append(h('p', 'note', 'プレビューでボックスをクリックすると選択し、ここに設定が表示されます。ドラッグすると、長方形の範囲で複数のボックスを選択します。'));
    return;
  }
  const node = box.node || {};
  const inh = box.inherited || {};
  const u = S.layout.unit;
  // 中身の無いボックスは、初めから文字のボックスとして扱う
  const kind = box.kind === 'empty' ? 'text' : box.kind;
  if (box.kind === 'arrow') el.append(h('p', 'meta', `${LINE_LABEL[box.line]}　${fmt(box.rect.w)} × ${fmt(box.rect.h)} ${u}`));
  if (!box.src) return;
  const mode = box.src.mode;
  if (mode === 'shared') el.append(h('p', 'warn', 'このボックスはテンプレートの一部です。変更は、このテンプレートを使用するすべてのスライドに適用されます。'));

  if (box.kind === 'arrow') {
    el.append(arrowFields(box));
    return;
  }
  if (box.kind === 'shape') {
    el.append(h('p', 'meta', SHAPE_LABEL[box.geom.kind]), freeSizeLine(box), glowLine(box.node?.glow, (v) => edit(box, 'glow', v)), h('p', 'note', '塗りと枠線は、図形の横の書式パネルで変更できます。'));
    return;
  }
  // ボックスの大きさ（幅・高さ）だけを 1 行で出す。文字・画像・余白などは、プレビューのボックスと書式パネルで変える
  el.append(box.free ? freeSizeLine(box) : sizeFields(box, true));
  if (box.free && box.kind === 'text' && !node.image_box) {
    const c = checkEl(' サイズを文字に合わせる', !node.fixed_size, (v) => edit(box, 'fixed_size', v ? undefined : true));
    c.title = 'オン：ボックスの幅と高さを文字に合わせて自動調整。オフ：幅と高さを固定';
    el.append(c);
  }
  // 背景色と枠線（太さ・色）を 1 行で。色は色の見本から選ぶ
  const bg = node.background;
  const bgColor = typeof bg === 'string' ? bg : bg && typeof bg === 'object' && !isBgTree(bg) && !bg.image ? bg.color : null;
  const line = h('div', 'box-line');
  line.append(h('span', null, '背景色'), swatchEl(bgColor, (v) => edit(box, 'background', v || undefined)));
  line.append(h('span', 'box-gap'), h('span', null, '枠線'));
  line.append(
    numEl(node.border?.width ?? 0, '', (v) => edit(box, 'border', +v > 0 ? { ...plain(node.border || {}), width: +v, color: node.border?.color || '#333333' } : undefined)),
    h('span', null, 'pt'),
    swatchEl(node.border?.width ? node.border.color || '#333333' : null, (v) => edit(box, 'border', v ? { ...plain(node.border || {}), width: node.border?.width || 1, color: v } : undefined)),
  );
  el.append(line);
  if (Array.isArray(node.image_marks) && node.image_marks.length) el.append(markFields(box, node));
}
// 図形・画像上の四角の光彩を 1 行で（書かない項目は、白・6 pt・不透明）
function glowLine(glow, write) {
  const line = h('div', 'box-line');
  const g = glow ? (glow === true ? {} : plain(glow)) : null;
  const set = (o) => write({ color: '#ffffff', size: 6, opacity: 1, ...g, ...o });
  line.append(checkEl(' 光彩', !!g, (on) => (on ? set({}) : write(undefined))));
  if (g) line.append(numEl(g.size ?? 6, '', (v) => +v > 0 && set({ size: +v })), h('span', null, 'pt'), swatchEl(g.color ?? '#ffffff', (v) => set({ color: v || '#ffffff' })));
  return line;
}
// テキストボックスの幅・高さを 1 行で
function freeSizeLine(box) {
  const line = h('div', 'box-line');
  const r = box.rect;
  line.append(
    h('span', null, '幅'), numEl(round2(r.w), '', (v) => +v > 0 && edit(box, 'w', +v)),
    h('span', null, '高さ'), numEl(round2(r.h), '', (v) => +v > 0 && edit(box, 'h', +v)),
    h('span', null, S.layout.unit),
  );
  return line;
}
// 色の見本だけの色の欄（16 進数の文字の欄は出さない）。色が無いときは薄く出し、× で外せる
function swatchEl(value, onCommit) {
  const wrap = h('span', 'swatch');
  const c = document.createElement('input');
  c.type = 'color';
  c.setAttribute('list', refreshColorList());
  const norm = normColor(value);
  c.value = norm || '#ffffff';
  // グラデーションは見本だけを出す（変えるのは書式パネル）。ここで色を選ぶと、1 色に置き換わる
  const grad = isGrad(value);
  if (grad) {
    c.value = normColor(solidOf(value));
    c.classList.add('sw-grad');
    c.style.backgroundImage = paintCSS(value);
    c.title = 'グラデーション（書式パネルで変更）。ここで色を選択すると単色に変更';
  } else if (!norm) c.classList.add('sw-none');
  c.onchange = () => onCommit(c.value);
  wrap.append(c);
  if (norm || grad) {
    const x = h('button', 'swatch-x', '×');
    x.type = 'button';
    x.onclick = () => onCommit(null);
    wrap.append(x);
  }
  return wrap;
}

// 内側の余白。上・右・下・左の 4 つを 1 行で
// 余白の 4 つの値 a（上・右・下・左）を、ボックス box の padding に書く値にする。
// 決まった余白と同じなら書かない。テキストのボックスで 0 にしたときは、0 と書いて残す
export function padValue(box, a) {
  // 背景の枠には、決まった余白が無い
  const def = S.layer === 'bg' ? null : defaultPadding(box.kind);
  const u = S.layout.unit;
  const defV = def ? def.map((x) => Math.round(toUnit(x, u) * 1000) / 1000) : null;
  const out = a.every((y) => y === a[0]) ? a[0] : a;
  if (defV ? a.every((y, k) => y === defV[k]) : out === 0) return undefined;
  return out;
}

// ボックスの枠線を文字の余白の内側に引く（background_inset）。背景の余白を書いていない背景は、一緒に動かないように、今の余白を書いて残す
export const INSET_LABEL = 'ボックスの枠線を文字の余白の内側に表示';
export function insetPairs(b, on) {
  const pairs = [['background_inset', on || undefined]];
  if (b.node?.background != null && b.node.background_padding == null) {
    const p = backgroundPadding(b.node, b.kind, S.layout.unit);
    const v = [p.t, p.r, p.b, p.l].map((x) => Math.round(x * 1000) / 1000);
    pairs.push(['background_padding', v.every((x) => x === v[0]) ? v[0] : v]);
  }
  return pairs;
}
// 余白の欄。targets（省略すると box だけ）の 1 つずつに、同じ余白を書く。値は box のものを出す
export function paddingRow(box, node, targets) {
  const list = targets || [box];
  // テキストのボックスで余白を書いていないときは、決まった余白（上下左右に 0.2 cm）を出す（背景の枠には無い）
  const bgMode = S.layer === 'bg';
  const def = bgMode ? null : defaultPadding(box.kind);
  const u = S.layout.unit;
  const defV = def ? def.map((x) => Math.round(toUnit(x, u) * 1000) / 1000) : null;
  const p = node.padding ?? defV;
  let v;
  if (Array.isArray(p)) v = p.length === 2 ? [p[0], p[1], p[0], p[1]] : [p[0], p[1], p[2], p[3]];
  else v = [p ?? 0, p ?? 0, p ?? 0, p ?? 0];
  const writeAll = (key, valueOf) => {
    const files = new Set();
    try {
      for (const t of list) {
        if (!t.src) continue;
        setProp(S.files[t.src.file].doc, t.src.path, key, valueOf(t));
        files.add(t.src.file);
      }
    } catch (e) {
      return status(`変更できません: ${e.message}`, true);
    }
    return Promise.all([...files].map((f) => fileChanged(f)));
  };
  const write = () => {
    const a = v.map((y) => +y || 0);
    writeAll('padding', (t) => padValue(t, a));
  };
  // ふだんは、上下と左右を 1 つずつの欄で同時に変える（ほかの 2 つの組の行と同じ並べ方）
  const pairIn = (ks) => {
    const same = v[ks[0]] === v[ks[1]];
    return numEl(same ? v[ks[0]] ?? 0 : '', same ? '0' : 'Custom', (x) => {
      for (const k of ks) v[k] = x === '' ? 0 : +x;
      write();
    }, 0.5);
  };
  const pair = pairLine(['余白（上下）', pairIn([0, 2])], ['余白（左右）', pairIn([1, 3])]);
  // 上・右・下・左を別々に変える欄は、折りたたんでおく（上下・左右がそろっていないときは開く）
  const four = h('span', 'in pad4');
  [['↑', '上'], ['→', '右'], ['↓', '下'], ['←', '左']].forEach(([icon, title], k) => {
    const ic = h('span', 'pad-ic', icon);
    ic.title = title;
    const inp = numEl(v[k] ?? 0, '0', (x) => {
      v[k] = x === '' ? 0 : +x;
      write();
    }, 0.5);
    four.append(ic, inp);
  });
  const det = document.createElement('details');
  det.className = 'pad-detail';
  det.open = S.padOpen || v[0] !== v[2] || v[1] !== v[3];
  det.ontoggle = () => (S.padOpen = det.open);
  const sum = document.createElement('summary');
  sum.textContent = '上・右・下・左を個別に設定';
  det.append(sum, four);
  const r = fullRow(pair);
  const rd = row('', det);
  // 文字・画像のボックスの背景には、別に背景の余白（background_padding）があるので、ここで変えるのは枠線だけ
  const leafs = list.every((t) => ['text', 'image', 'empty'].includes(t.kind));
  const inset = leafs
    ? checkEl(INSET_LABEL, !!node.background_inset, async (x) => {
      for (const t of list) if (t.src) for (const [k, y] of insetPairs(t, x)) setProp(S.files[t.src.file].doc, t.src.path, k, y);
      for (const f of new Set(list.filter((t) => t.src).map((t) => t.src.file))) await fileChanged(f);
    })
    : checkEl('背景にも余白を適用', !!node.background_inset, (x) => writeAll('background_inset', () => x || undefined));
  const r2 = row('', inset);
  const both = h('div');
  // 背景の枠では、余白の分だけ背景が縮むので、「背景ごと余白を設ける」は出さない
  both.append(r, rd, ...(bgMode ? [] : [r2]));
  return both;
}

// 複数のボックスを選んだとき。共通の外側の分割について、選んだ部分どうしの比率と、まとめた背景を設定する
export function renderMulti(el) {
  const boxes = S.sel.map(findBox).filter(Boolean);
  const r = selectionRect();
  const u = S.layout.unit;
  el.append(h('h2', null, '選択中のボックス'), h('p', 'meta', `${boxes.length} 個　${fmt(r.w)} × ${fmt(r.h)} ${u}`));
  // テキストボックスだけを選んでいれば、最初に選んだボックスの左端・上端に、ほかのボックスを合わせるボタンを出す
  if (boxes.length > 1 && boxes.every(isFreeText)) {
    const base = boxes[0];
    const name = String(base.node?.text ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, 20) || '（文字なし）';
    const fsA = fieldset('位置揃え');
    fsA.append(h('p', 'meta', `最初に選択したボックス「${name}」に、他の${boxes.length - 1} 個を揃えます（最初のボックスは固定）`));
    const acts = h('div', 'actions');
    acts.append(btn('左端揃え', () => alignFree(boxes, 'x')), btn('上端揃え', () => alignFree(boxes, 'y')));
    fsA.append(acts);
    el.append(fsA);
  }
  const lca = commonAncestor(boxes);
  if (!lca || !lca.src) return;
  const kids = curSlide().boxes.filter((b) => b.parent === lca.path);
  const covered = kids.map((k, i) => [k, i]).filter(([k]) => overlaps(k.rect, r));
  const all = covered.length === kids.length;
  if (lca.src.mode === 'shared') el.append(h('p', 'warn', 'このボックスはテンプレートの一部です。変更は、このテンプレートを使用するすべてのスライドに適用されます。'));
  el.append(multiSizeFields(lca, r, all));

  // 選んだ部分どうしの比率。同じ向きに分けた組が入れ子になっていても、外側の並びに展開して、選んだ部分の数だけ出す
  const ent = lca.kind === 'split' ? splitEntries(lca, new Set(S.sel), { expandAll: true }) || splitEntries(lca, new Set(S.sel)) : null;
  if (ent && ent.i1 - ent.i0 + 1 >= 2) {
    const { entries, i0, i1 } = ent;
    // 長さで固定した部分（"3cm" など）があれば、いまの長さを比にして、全部を比で表す
    const fixed = entries.some((e) => typeof e.ratio !== 'number');
    const ratio = entries.map((e) => (fixed ? round2(e.len) : round4(e.ratio)));
    const parts = [];
    for (let i = i0; i <= i1; i++) {
      if (i > i0) parts.push(h('span', 'ratio-sep', ':'));
      const t = textEl(String(ratio[i]), '1', (x) => {
        const pv = parseFloat(x);
        if (!(pv > 0)) return status('比は 0 より大きい数値で入力してください', true);
        ratio[i] = pv;
        setRatioEntries(lca, entries, ratio);
      });
      t.className = 'ratio-in';
      parts.push(t);
    }
    const fs = fieldset(lca.node.split === 'rows' ? '上下の比率' : '左右の比率');
    fs.append(h2(...parts));
    el.append(fs);
  }

  // テキストのボックスを選んでいれば、「テキストの下に生じた余白を別のボックスにする」を 1 つずつに設定する
  const texts = boxes.filter((b) => b.kind === 'text' && b.src);
  if (texts.length) {
    const fsT = fieldset('テキスト（選択したボックスに個別適用）');
    const on = texts.every((b) => (b.node || {}).split_below !== false);
    fsT.append(row('', checkEl('テキストの下の余白を別のボックスに分割', on, (x) => setSplitBelowMany(texts.map((b) => b.path), x))));
    el.append(fsT);
  }
  // 画像のボックスを選んでいて、上下に隙間のあるものがあれば、まとめて詰めるボタンを出す
  const gapImgs = boxes.filter((b) => b.kind === 'image' && b.src && imageHasGap(b));
  if (gapImgs.length) {
    const fsI = fieldset('画像（選択したボックスに個別適用）');
    const acts = h('div', 'actions');
    acts.append(btn('画像の上下の余白を削除', () => fitImagesBelow(gapImgs.map((b) => b.path))));
    fsI.append(acts);
    el.append(fsI);
  }
  // 横の位置・縦の位置を、選んだボックス（テキスト・画像）の 1 つずつに設定する（値は、いちばん上か左のボックスのものを出す）
  const posBoxes = boxes.filter((b) => (b.kind === 'text' || b.kind === 'image' || b.kind === 'empty') && b.src)
    .sort((a, b) => curSlide().boxes.indexOf(a) - curSlide().boxes.indexOf(b));
  if (posBoxes.length) {
    const f0 = posBoxes[0];
    const cur = (key) => alignNow(f0.kind, f0.node, f0.inherited, key);
    const setAll = (key, v) => {
      const files = new Set();
      for (const b of posBoxes) {
        for (const [k, x] of withImageAlign(b, [[key, v]])) setProp(S.files[b.src.file].doc, b.src.path, k, x);
        files.add(b.src.file);
      }
      for (const f of files) fileChanged(f);
    };
    const fsP = fieldset('位置（選択したボックスに個別適用）');
    fsP.append(fullRow(pairLine(
      ['横の位置', selectEl(H_OPTS, cur('align'), (v) => setAll('align', v))],
      ['縦の位置', selectEl(V_OPTS, cur('valign'), (v) => setAll('valign', v))],
    )));
    el.append(fsP);
  }
  // 余白は、選んだボックスの 1 つずつに同じ値を設定する（値は、いちばん上か左のボックスのものを出す）
  const slideBoxes = curSlide().boxes;
  const leaves = boxes.filter((b) => b.src).sort((a, b) => slideBoxes.indexOf(a) - slideBoxes.indexOf(b));
  if (leaves.length) {
    const fsPad = fieldset('余白（選択したボックスに個別適用）');
    fsPad.append(paddingRow(leaves[0], leaves[0].node || {}, leaves));
    el.append(fsPad);
  }
  const outerPad = all && lca.node?.padding != null && JSON.stringify(lca.node.padding) !== '0';
  const fsBg = fieldset(outerPad ? '外側の枠の余白・背景（選択範囲全体）' : '背景（選択範囲全体）');
  if (all) {
    // 外側の枠に余白が残っているときだけ、その余白も出す（クリックでは選べない枠のため）
    if (outerPad) fsBg.append(paddingRow(lca, lca.node || {}));
    fsBg.append(...bgRows(lca.node.background, (v) => edit(lca, 'background', v)));
  } else if (lca.kind === 'split') {
    fsBg.append(...bgRows(undefined, (v) => v && groupWithBackground(lca, kids, covered[0][1], covered[covered.length - 1][1], v)));
  } else {
    fsBg.append(h('p', 'note', '格子の一部のセルには、共通の背景を設定できません。'));
  }
  el.append(fsBg);
}

// 複数選んだときの、選んだ範囲全体の幅と高さ。
// 外側の分割の並ぶ向きで一部を選んだときは、選んだ部分を、合計がその長さになるように長さで固定する（中の比は保つ）。
// それ以外の向き（と、分割の全部を選んだとき）は、外側の枠そのものの大きさを変える
export function multiSizeFields(lca, r, all) {
  const u = S.layout.unit;
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const fs = fieldset('ボックスのサイズ（選択範囲全体）');
  const dimInput = (dir) => {
    const cur = dir === 'rows' ? r.h : r.w;
    if (lca.kind === 'split' && lca.node.split === dir && !all) {
      return numEl(r3(cur), '', (v) => +v > 0 && setRangeLength(lca, +v));
    }
    // 選んだボックスだけを伸び縮みさせる（上・左のボックスは動かさない）
    if (lca.kind === 'split' && lca.node.split !== dir) {
      return numEl(r3(cur), '', (v) => +v > 0 && resizeSelectionCross(lca, dir, +v - cur));
    }
    // 格子の一部のセルを選んだときは、値を出すだけ
    const c = lca.kind === 'grid' && !all ? null : sizeCtrl(lca, dir);
    if (!c) {
      // 外側で分けられていない向きは、値を出すだけ
      const i = numEl(r3(cur), '', () => {});
      i.disabled = true;
      return i;
    }
    const n = c.kids.length;
    const ratio = Array.isArray(c.p.node.ratio) && c.p.node.ratio.length === n ? [...c.p.node.ratio] : Array(n).fill(1);
    return numEl(r3(cur), '', (v) => {
      if (!(+v > 0)) return;
      ratio[c.i] = `${+v}${u}`;
      keepOneFlexible(ratio, c.i);
      edit(c.p, 'ratio', ratio);
    });
  };
  fs.append(fullRow(pairLine(['幅', dimInput('cols'), u], ['高さ', dimInput('rows'), u])));
  return fs;
}

// 左右に並ぶ部分（lca）にまたがって選んだボックスの高さ（上下に並ぶときは幅）を delta だけ変える。
// 1 つ目の部分では resizeAlong で外側まで伸ばし（下のボックスとやり取りする）、ほかの部分では、選んだボックスを同じだけ伸ばす
export function resizeSelectionCross(lca, dir, delta) {
  if (Math.abs(delta) < 1e-6) return;
  const u = S.layout.unit;
  const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
  const leaves = (S.sel || []).map(findBox).filter(Boolean);
  const cs = [];
  const seen = new Set();
  for (const l of leaves) {
    const c = sizeCtrl(l, dir);
    if (!c || seen.has(c.child.path)) continue;
    seen.add(c.child.path);
    cs.push(c);
  }
  if (!cs.length) return status('この範囲のサイズは変更できません。', true);
  // 選んだボックスが、それぞれの部分の中で上下（左右）に分けた一部なら、部分ごとに伸ばす
  const inside = cs.every((c) => c.p.path !== lca.path && within(c.p, lca));
  if (!inside) {
    const c = sizeCtrl(lca, dir);
    if (!c) return status('この範囲のサイズは変更できません。', true);
    return resizeAlong(c, dir, L(c.child) + delta);
  }
  const extra = [];
  for (const c of cs.slice(1)) {
    const sibs = curSlide().boxes.filter((b) => b.parent === c.p.path);
    const ratio = Array.isArray(c.p.node.ratio) && c.p.node.ratio.length === sibs.length ? plain(c.p.node.ratio) : Array(sibs.length).fill(1);
    ratio[c.i] = `${round2(L(c.child) + delta)}${u}`;
    extra.push([c.p, ratio]);
  }
  return resizeAlong(cs[0], dir, L(cs[0].child) + delta, extra);
}

// 分割 lca の中の選んだ部分を、合計の長さが total になるように長さで固定する
function setRangeLength(lca, total) {
  const r = splitEntries(lca, new Set(S.sel));
  if (!r) return retryAfterTranspose(lca, () => status('配置を変更しました。長さを再入力してください。')) || status('この範囲のサイズは変更できません。', true);
  const { entries, i0, i1, gap, u } = r;
  const part = entries.slice(i0, i1 + 1);
  const sum = part.reduce((a, e) => a + e.len, 0);
  const inner = total - gap * (part.length - 1);
  if (!(inner > 0) || !(sum > 0)) return status('この長さには設定できません。', true);
  const list = entries.map((e, i) => (i >= i0 && i <= i1 ? { ...e, ratio: `${round2((e.len * inner) / sum)}${u}` } : { ...e }));
  // 全部が長さで固定になると、空いた長さを受け取る部分が無くなるので、選んでいない隣を比率に戻す
  if (list.every((e) => typeof e.ratio === 'string')) {
    const j = i1 + 1 < list.length ? i1 + 1 : i0 - 1;
    if (j >= 0) list[j].ratio = 1;
  }
  if (entries.length === curSlide().boxes.filter((b) => b.parent === lca.path).length) {
    // 並びの組み替えが無いときは比率だけを書き換え、選択はそのまま
    return edit(lca, 'ratio', list.map((e) => e.ratio));
  }
  return writeEntries(lca, list);
}

// 並び lca に、展開した部分の一覧 entries と比率 ratio を書き戻す。
// 入れ子の組を展開したときは並びが組み替わるので、同じ範囲のボックスを選び直す
function setRatioEntries(lca, entries, ratio) {
  const kids = curSlide().boxes.filter((b) => b.parent === lca.path);
  if (entries.length === kids.length) return edit(lca, 'ratio', ratio);
  const { file, path } = lca.src;
  const doc = S.files[file].doc;
  setProp(doc, path, 'children', entries.map((e) => e.node));
  setProp(doc, path, 'ratio', ratio);
  return fileChanged(file).then(() => {
    // 比率を変えると位置が変わるので、選んでいた部分（並びの中の同じ番号）を選び直す
    const R = findBox(lca.path);
    if (!R) return;
    const nk = curSlide().boxes.filter((b) => b.parent === R.path);
    const picked = nk.filter((b, i) => entries[i] && entries[i].sel);
    const leaves = curSlide().boxes.filter((b) => isLeaf(b) && picked.some((p) => within(b, p)));
    setSel(leaves.map((b) => b.path));
    applyView();
    renderProps();
  });
}

export function commonAncestor(boxes) {
  const chain = (b) => {
    const c = [];
    for (let x = b; x; x = x.parent ? findBox(x.parent) : null) c.unshift(x);
    return c;
  };
  const chains = boxes.map(chain);
  let lca = null;
  for (let d = 0; ; d++) {
    const c = chains[0][d];
    if (!c || !chains.every((ch) => ch[d] && ch[d].path === c.path)) break;
    lca = c;
  }
  return lca;
}

// 分割の一部の部分に背景を付ける。その部分をまとめて 1 つの分割にし、まとめた分割に背景を付ける
// 選んだ範囲を、置き換えの単位（1 つのボックスか、ある分割の連続した部分）として捉える
//   { kind: 'node', box }           … その 1 つのボックス（または分割全体）
//   { kind: 'range', lca, i0, i1 }  … 分割 lca の i0〜i1 番目の部分
export function selectionUnit() {
  const boxes = (S.sel || []).map(findBox).filter(Boolean);
  if (!boxes.length) return null;
  if (boxes.length === 1) return { kind: 'node', box: boxes[0] };
  const lca = commonAncestor(boxes);
  if (!lca) return null;
  const r = selectionRect();
  const kids = curSlide().boxes.filter((b) => b.parent === lca.path);
  const covered = kids.map((k, i) => [k, i]).filter(([k]) => overlaps(k.rect, r));
  if (covered.length === kids.length || lca.kind !== 'split') return { kind: 'node', box: lca };
  return { kind: 'range', lca, kids, i0: covered[0][1], i1: covered[covered.length - 1][1] };
}

// YAML に書いてあるとおりの中身（use でテンプレートを呼ぶ枠は展開しない）
export function writtenNode(box) {
  if (box.src?.mode === 'direct') {
    const v = getJS(S.files[box.src.file].doc, box.src.path);
    if (v !== undefined) return structuredClone(toSlide(box.src.path, v) ?? {});
  }
  return plain(box.node || {});
}

// 貼り付けた先で id が重ならないように、中の id を外す
export function stripIds(n) {
  if (Array.isArray(n)) return n.map(stripIds);
  if (!n || typeof n !== 'object') return n;
  const out = {};
  for (const [k, v] of Object.entries(n)) if (k !== 'id') out[k] = stripIds(v);
  return out;
}

// コピーする要素の設定と、スライドの上の位置（固定ボックスに貼り付けるときに使う。box-translate.js）
function clipItem(b, n) {
  const els = curSlide().elements.filter((e) => e.path === b.path);
  const im = els.find((e) => e.type === 'image' && !e.background && !e.icon);
  const tx = els.find((e) => e.type === 'text');
  const it = { node: structuredClone(n), rect: { ...b.rect }, rotate: b.rotate || 0, line: els.find((e) => e.type === 'arrow')?.pts ?? null, image: im ? { rect: { ...im.rect }, crop: [...im.crop], natural: { ...im.natural } } : null, text: null };
  if (tx && String(tx.text).trim()) {
    const p = parseBox(n.padding ?? defaultPadding('text'), S.layout.unit);
    const inner = { x: b.rect.x + p.l, y: b.rect.y + p.t, w: b.rect.w - p.l - p.r, h: b.rect.h - p.t - p.b };
    const f = freeFitSize(b, $('#frame').contentDocument) || b.rect; // 折り返さずに並べた大きさ
    const g = freeFitSize(b, $('#frame').contentDocument, false) || b.rect; // 今の幅で折り返した大きさ
    const wrapped = f.w > b.rect.w + 0.03;
    it.text = { inner, align: tx.align, valign: tx.valign, w: Math.min(inner.w, g.w - p.l - p.r), h: g.h - p.t - p.b, wrapped, size: tx.font.size, line_height: tx.line_height, para_space: tx.para_space };
  }
  return it;
}

// 自由な位置のテキストボックス・線をコピーする（選んだものだけ。いくつでも）。
// 親と子をいっしょに選んでいれば、親子の関係（子の group: 親の id）も保つ
function copyFree(boxes) {
  const all = [...boxes];
  // 書いた順（重なりの順）を保つ
  const order = (b) => Number(String(b.path).match(/free(\d+)$/)?.[1] ?? 0);
  all.sort((a, b) => order(a) - order(b));
  const nodes = all.map((b) => {
    const n = writtenNode(b);
    return typeof n === 'string' ? { text: n } : n;
  });
  const plainText = nodes.map((n) => (typeof n.text === 'string' ? n.text.replace(/<[^>]*>/g, '') : '')).filter((t) => t.trim()).join('\n') || '（slide-creator のテキストボックス）';
  S.clip = { free: nodes, items: all.map((b, i) => clipItem(b, nodes[i])), slide: S.slideId, plain: plainText, count: nodes.length };
  navigator.clipboard?.writeText(plainText).catch(() => {
    if (S.clip?.plain === plainText) S.clip.plain = null;
  });
  status('');
  markCopiedBoxes(all.map((b) => b.path));
}

// コピーした自由な位置の要素を、いまのページに貼り付ける。同じページなら少しずらす。
// id は、いまのページで使っていない名前に付け替え、グループの子の group もそれに合わせる
export async function pasteFree() {
  const i = S.layout.slides.findIndex((x) => x.id === S.slideId);
  const doc = S.files['layout.yaml']?.doc;
  if (i < 0 || !doc) return;
  const nodes = structuredClone(S.clip.free);
  const used = new Set(curSlide().boxes.map((b) => b.id).filter(Boolean));
  const fresh = (old) => {
    const base = String(old).replace(/\d+$/, '') || 'g';
    let k = 1;
    while (used.has(`${base}${k}`)) k++;
    used.add(`${base}${k}`);
    return `${base}${k}`;
  };
  const map = new Map();
  for (const n of nodes) if (n.id != null) map.set(String(n.id), fresh(n.id));
  const shift = S.clip.slide === S.slideId ? toUnit('0.5cm', S.layout.unit) : 0;
  S.clip.slide = S.slideId; // 続けて貼ると、さらにずらす
  if (shift) S.clip.free = S.clip.free.map((n) => moveNode(n, shift));
  for (const n of nodes) {
    if (n.id != null) n.id = map.get(String(n.id));
    // 親を一緒にコピーしていない子は、グループから外す
    if (n.group != null) {
      if (map.has(String(n.group))) n.group = map.get(String(n.group));
      else delete n.group;
    }
  }
  const put = nodes.map((n) => moveNode(n, shift));
  const list = doc.getIn(['slides', i, 'free'], true);
  let seq = list;
  if (!YAML.isSeq(seq)) {
    seq = doc.createNode([]);
    doc.setIn(['slides', i, 'free'], seq);
    seq = doc.getIn(['slides', i, 'free'], true);
  }
  const k0 = seq.items.length;
  for (const n of put) {
    const node = doc.createNode(n);
    node.flow = true;
    seq.items.push(node);
  }
  await fileChanged('layout.yaml');
  // 貼り付けたもの（free の k0 番目から後ろ）を選ぶ（id を持つものは、パスが id になる）
  setSel(curSlide().boxes.filter((b) => b.free && b.src?.path?.[2] === 'free' && b.src.path[3] >= k0).map((b) => b.path));
  applyView();
  renderProps();
  status(`${put.length} 個を貼り付けました（⌘Z で元に戻せます）`);
}
// 自由な位置の要素を d だけ右下にずらした写し
function moveNode(n, d) {
  if (!d) return n;
  const o = { ...n };
  if (Array.isArray(o.arrow)) o.arrow = o.arrow.map((v) => round2(Number(v) + d));
  else {
    if (o.x != null) o.x = round2(Number(o.x) + d);
    if (o.y != null) o.y = round2(Number(o.y) + d);
  }
  return o;
}

export function copySelection() {
  if (isMixSel()) return status('スケールバーを含めて選択しているときは、コピーできません', true);
  const frees = (S.sel || []).map(findBox).filter(Boolean);
  if (frees.length && frees.every((b) => b.free)) return copyFree(frees);
  if (frees.some((b) => b.free)) return status('自由配置の要素と通常のボックスは、同時にコピーできません', true);
  const r = selectionRect();
  let node = frees.length ? pickSelection() : null;
  if (node == null) return;
  if (typeof node === 'string') node = { text: node };
  // クリップボードにも中の文字を入れておく。空のボックスに書いている途中の ⌘V（文字の貼り付けになる）で、
  // クリップボードの文字がこれと同じなら、ボックスごと貼り付ける
  const texts = [];
  const walk = (n) => {
    if (typeof n === 'string') return texts.push(n);
    if (!n || typeof n !== 'object') return;
    if (typeof n.text === 'string' && n.text.trim()) texts.push(n.text);
    (n.children || []).forEach(walk);
    (n.items || []).forEach(walk);
  };
  walk(node);
  const plain = texts.map((t) => t.replace(/<[^>]*>/g, '')).join('\n') || '（slide-creator のボックス）';
  S.clip = { node: stripIds(node), w: r.w, h: r.h, count: (S.sel || []).length, plain };
  navigator.clipboard?.writeText(plain).catch(() => {
    if (S.clip?.plain === plain) S.clip.plain = null; // クリップボードに書けなかった。⌘V では比べずにボックスを貼る
  });
  status('');
  markCopiedBoxes(S.sel);
}
// コピーした自由配置の要素を、選んでいる固定ボックスの中身にする（SPEC.md の「自由配置の要素を固定ボックスに貼り付ける」）。
// 要素の種類・数では断らない。固定ボックスを選んでいなければ null（ページに貼り付ける）
function pasteIntoBox() {
  const fixed = freeOnly() ? [] : (S.sel || []).map(findBox).filter((b) => b && !b.free);
  if (!fixed.length) return null;
  const stop = (why) => status(`貼り付けできません：${why}`, true) || true;
  if (S.layer !== 'main') return stop('主レイヤー以外の編集中です');
  if (fixed.some((b) => !['empty', 'text', 'image'].includes(b.kind) || b.src?.mode !== 'direct')) return stop('テンプレートの一部のボックスには、貼り付けられません');
  return putGroups(fixed);
}
async function putGroups(fixed) {
  const u = S.layout.unit;
  const boxes = readingOrder(fixed, (b) => b.rect);
  const groups = groupItems(freshGroups(S.clip.items), boxes.length);
  const todo = groups.map((items, i) => {
    const b = boxes[i];
    const el = curSlide().elements.find((e) => e.path === b.path && e.type === 'image' && !e.background && !e.icon);
    const fit = b.node?.fit ?? b.inherited?.fit;
    const box = { rect: b.rect, node: b.node, frame: objectFrame(el?.rect, b.rect, hasObjects(b.node) ? b.node.objects_ratio : null), imagePadding: imagePadding({ ...b.node, image: 'x' }, fit) };
    return { b, had: b.node?.image != null, ...translateGroup(items, box, u) };
  });
  // 全部を 1 回で書き込んでから、画像を入れたボックスの高さを合わせる（⌘Z 1 回で全部戻る）
  const files = new Set();
  for (const t of todo) {
    const doc = S.files[t.b.src.file].doc;
    for (const [k, v] of withImageAlign(t.b, t.pairs)) setProp(doc, t.b.src.path, k, v);
    if (t.image && t.had) setProp(doc, t.b.src.path, 'image_keep_box', true);
    files.add(t.b.src.file);
  }
  // 高さを合わせると分割が組み替わり、ボックスの場所（パス）が変わることがある。書き込んだ中身で探し直す
  const sigOf = (n) => JSON.stringify(['image', 'crop', 'text', 'objects'].map((k) => n?.[k] ?? null));
  for (const t of todo) t.sig = sigOf(getJS(S.files[t.b.src.file].doc, t.b.src.path));
  const locate = () => {
    const used = new Set();
    return todo.map((t) => {
      const b = curSlide().boxes.find((x) => !x.free && x.src && !used.has(x.path) && sigOf(getJS(S.files[x.src.file].doc, x.src.path)) === t.sig);
      if (b) used.add(b.path);
      return b;
    });
  };
  setSel(todo.map((t) => t.b.path));
  for (const f of files) await fileChanged(f);
  for (let i = 0; i < todo.length; i++) {
    if (!todo[i].image || todo[i].had) continue;
    const b = locate()[i];
    if (!b || b.kind !== 'image' || !imageHasGap(b)) continue;
    S.mergeHist = true;
    try {
      await fitImageBelow(b, true);
    } finally {
      S.mergeHist = false;
    }
  }
  const now = locate().filter(Boolean).map((b) => b.path);
  if (now.length === 1) {
    select(now[0]);
    startInline({ focus: false });
  } else {
    setSel(now);
    applyView();
    renderProps();
  }
  const rest = boxes.length - todo.length;
  status(`${todo.length > 1 || rest ? `${todo.length} 個のボックス` : 'ボックス'}の中に貼り付けました${rest ? `（残りの ${rest} 個は変更していません）` : ''}（⌘Z で元に戻せます）`);
  return true;
}
// 貼り付ける要素の写し。id は現在のページで使っていない名前に付け替え、グループの子の group もそれに合わせる
function freshGroups(items) {
  const used = new Set(curSlide().boxes.map((b) => b.id).filter(Boolean));
  const map = new Map();
  for (const { node } of items) {
    if (node.id == null) continue;
    let k = 1;
    while (used.has(`g${k}`)) k++;
    used.add(`g${k}`);
    map.set(String(node.id), `g${k}`);
  }
  return items.map((it) => {
    const node = structuredClone(it.node);
    if (node.id != null) node.id = map.get(String(node.id));
    if (node.group != null) {
      if (map.has(String(node.group))) node.group = map.get(String(node.group));
      else delete node.group;
    }
    return { ...it, node };
  });
}

// 選んだボックスだけを、コピーした中身に置き換える（SPEC.md の「コピー・貼り付け」）
export function pasteSelection() {
  if (S.clip?.free) return pasteIntoBox() || pasteFree();
  const boxes = (S.sel || []).map(findBox).filter(Boolean);
  if (!boxes.length || !S.clip) return;
  const r = selectionRect();
  const same = (a, b) => Math.abs(a - b) <= Math.max(a, b) * 0.005;
  const unit = S.layout.unit;
  const less = (a, b) => a < b && !same(a, b);
  if (boxes.length > 1 && (less(r.w, S.clip.w) || less(r.h, S.clip.h))) {
    return status(`選択した範囲が小さいので貼り付けられません（コピーしたもの ${fmt(S.clip.w)} × ${fmt(S.clip.h)} ${unit}、選択中 ${fmt(r.w)} × ${fmt(r.h)} ${unit}）`, true);
  }
  // 貼り付け先のほうが大きければ、コピーしたときの大きさで左上に置き、残り（右・下）は空のボックスにする
  let put = structuredClone(S.clip.node);
  delete put.id;
  if (less(S.clip.w, r.w)) put = { split: 'cols', ratio: [round4(S.clip.w), round4(r.w - S.clip.w)], children: [put, {}] };
  if (less(S.clip.h, r.h)) put = { split: 'rows', ratio: [`${round2(S.clip.h)}${unit}`, 1], children: [put, {}] };
  if (boxes.length > 1) return replaceSelection(put)?.then(() => status('貼り付けました'));
  const box = boxes[0];
  if (!box.src || box.src.mode !== 'direct') return status('テンプレートの一部には貼り付けられません。', true);
  const doc = S.files[box.src.file].doc;
  const cur = getJS(doc, box.src.path);
  // 貼り付け先の id は残す（CLI やテンプレートの fill が使う名前のため）
  if (cur && typeof cur === 'object' && cur.id) put = { id: cur.id, ...put };
  replaceNode(doc, box.src.path, put);
  setSel([]);
  return fileChanged(box.src.file).then(() => status('貼り付けました'));
}

function groupWithBackground(lca, kids, i0, i1, bg) {
  if (lca.src.mode !== 'direct') return status('テンプレートの一部なので、この範囲に共通の背景を設定できません。', true);
  const doc = S.files[lca.src.file].doc;
  const path = lca.src.path;
  const n = kids.length;
  const children = getJS(doc, [...path, 'children']);
  if (!Array.isArray(children) || children.length !== n) return status('この範囲には共通の背景を設定できません。', true);
  const ratio = Array.isArray(lca.node.ratio) && lca.node.ratio.length === n ? [...lca.node.ratio] : Array(n).fill(1);
  const sub = children.slice(i0, i1 + 1);
  const subR = ratio.slice(i0, i1 + 1);
  const u = S.layout.unit;
  const gap = toUnit(lca.node.gap ?? 0, u);
  let outer;
  if (subR.every((x) => typeof x === 'number')) outer = subR.reduce((a, x) => a + x, 0);
  else if (subR.every((x) => typeof x === 'string')) outer = `${Math.round((subR.reduce((a, x) => a + toUnit(x, u), 0) + gap * (sub.length - 1)) * 1000) / 1000}${u}`;
  else return status('比率と長さが混ざった範囲には、共通の背景を設定できません。', true);
  const group = { split: lca.node.split, ...(lca.node.gap != null ? { gap: lca.node.gap } : {}), ratio: subR, children: sub, background: bg };
  children.splice(i0, sub.length, group);
  ratio.splice(i0, sub.length, outer);
  setProp(doc, path, 'children', children);
  setProp(doc, path, 'ratio', ratio);
  setSel([]);
  // まとめた後も同じ範囲を選んだままにする（続けて色や画像を変えられるように）
  const groupPath = `${lca.path}.${i0}`;
  return fileChanged(lca.src.file).then(() => {
    const inside = (b) => b && (b.path === groupPath || (b.parent && inside(findBox(b.parent))));
    const leaves = curSlide().boxes.filter((b) => isLeaf(b) && inside(b));
    if (leaves.length > 1) {
      setSel(leaves.map((b) => b.path));
      applyView();
      renderProps();
    }
  });
}

// スライド全体の設定（全スライド共通）。用紙の寸法は cm で持ち、書き込むときに YAML の単位に直す
const PAPERS = [
  ['A0 縦', 84.1, 118.9],
  ['A0 横', 118.9, 84.1],
  ['A1 縦', 59.4, 84.1],
  ['A1 横', 84.1, 59.4],
  ['B0 縦', 103, 145.6],
  ['B0 横', 145.6, 103],
  ['B1 縦', 72.8, 103],
  ['B1 横', 103, 72.8],
  // PowerPoint の標準の大きさ。違う大きさにすると、ほかの PowerPoint に挿入したとき、文字も写真も拡大・縮小される
  ['4:3 のスライド', 25.4, 19.05],
  ['16:9 のスライド', 33.867, 19.05],
];
const RATIOS = [
  ['16:9', 16 / 9],
  ['4:3', 4 / 3],
  ['1:1', 1],
  ['3:4', 3 / 4],
  ['9:16', 9 / 16],
  ['A判・B判の縦（1:√2）', 1 / Math.SQRT2],
  ['A判・B判の横（√2:1）', Math.SQRT2],
];
let scaleContent = true; // スライドの大きさを変えるとき、中身も同じ割合で変える
const lockRatio = () => pref('lock_ratio', true);
const scaleFont = () => pref('scale_font', false); // そのとき、テキストのフォントサイズも同じ割合で変える

function renderGlobal() {
  const el = $('#global');
  el.innerHTML = '';
  if (!S.layout) return;
  const doc = S.files['layout.yaml'].doc;
  const c = getJS(doc, ['canvas']) || {};
  const unit = c.unit || 'cm';
  const W = +c.width;
  const H = +c.height;
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const fromCm = (v) => r3((v / 2.54) * PER_INCH[unit]);
  const toCm = (v) => (v / PER_INCH[unit]) * 2.54;
  const set = async (pairs) => {
    const to = { width: W, height: H, unit, ...Object.fromEntries(pairs) };
    const o = canvasFactors({ width: W, height: H, unit }, to, scaleContent && !pairs.some(([k]) => k === 'unit'));
    if (!scaleFont()) o.kt = 1;
    const same = [o.kx, o.ky, o.unitK].every((k) => Math.abs(k - 1) < 1e-9);
    for (const [k, v] of pairs) setProp(doc, ['canvas'], k, v);
    if (same) return fileChanged('layout.yaml');
    // 中身の長さを変える。別のファイルのテンプレートの中の長さも同じ割合にする（⌘Z 1 回で戻る）
    const files = ['layout.yaml', ...Object.keys(S.files).filter((f) => f.startsWith('templates/'))];
    for (const f of files) scaleLengths(YAML, S.files[f].doc, o, f === 'layout.yaml');
    for (const f of files.slice(1)) {
      S.files[f].text = stringify(S.files[f].doc);
      S.files[f].dirty = S.files[f].text !== S.saved?.[f];
    }
    await fileChanged('layout.yaml');
    if (scaleContent && !pairs.some(([k]) => k === 'unit')) status(`図を ${Math.round(o.km * 1000) / 10}% にしました。テキストのフォントサイズは${scaleFont() ? '同じ比率で変更しました' : '変更なし'}（⌘Z で元に戻せます）`);
  };

  // 枠を編集しているあいだは折りたたむ。選ぶ枠が変わったときだけ開閉を決め直し、それ以外は利用者の開閉を保つ
  const selKey = (S.sel || []).join('|');
  if (S.globalFor !== selKey) {
    S.globalOpen = !selKey; // 1 つでも複数でも、ボックスを選んでいるあいだは折りたたむ
    S.globalFor = selKey;
  }
  const fold = document.createElement('details');
  fold.open = S.globalOpen;
  fold.ontoggle = () => {
    // 描き直して画面から外れた欄の知らせ（遅れて届く）は無視する
    if (!fold.isConnected) return;
    S.globalOpen = fold.open;
    fitLabels();
  };
  const sum = document.createElement('summary');
  sum.append(h('h2', null, 'スライド全体'), h('span', 'sum-size', `${fmt(W)} × ${fmt(H)} ${unit}`));
  const body = h('div');
  fold.append(sum, body);
  el.append(fold);

  const wIn = numEl(c.width ?? '', '', (v) => {
    if (!(+v > 0)) return;
    set(lockRatio() ? [['width', +v], ['height', r3((+v * H) / W)]] : [['width', +v]]);
  });
  const hIn = numEl(c.height ?? '', '', (v) => {
    if (!(+v > 0)) return;
    set(lockRatio() ? [['height', +v], ['width', r3((+v * W) / H)]] : [['height', +v]]);
  });
  // 打っている途中の値で中身を変えないよう、打ち終えて確定したとき（Enter か、欄の外を押したとき）だけ反映する
  wIn.oninput = null;
  hIn.oninput = null;
  const unitIn = selectEl([['cm', 'cm'], ['mm', 'mm'], ['in', 'in'], ['pt', 'pt'], ['px', 'px']], unit, (nu) => {
    const k = PER_INCH[nu] / PER_INCH[unit];
    set([['width', r3(W * k)], ['height', r3(H * k)], ['unit', nu]]);
  });

  const ratioHit = RATIOS.findIndex(([, v]) => Math.abs(v / (W / H) - 1) < 0.003);
  const ratioOpts = [...(ratioHit < 0 ? [['', `ユーザー設定（${(W / H).toFixed(3)} : 1）`]] : []), ...RATIOS.map(([l], i) => [String(i), l])];
  const ratioIn = selectEl(ratioOpts, ratioHit >= 0 ? String(ratioHit) : '', (v) => {
    if (v === '') return;
    // 幅を保ち、高さを比に合わせる
    set([['height', r3(W / RATIOS[+v][1])]]);
  });

  const lockIn = checkEl('縦横比を固定', lockRatio(), (v) => setPref('lock_ratio', v));

  const contentIn = checkEl('内容も拡大・縮小', scaleContent, (v) => {
    scaleContent = v;
    fontIn.querySelector('input').disabled = !v;
  });
  contentIn.title = 'オン：スライドサイズの変更時に、写真・余白・線の太さも同じ比率で変更。オフ：スライドの枠のみ変更';
  const fontIn = checkEl('フォントサイズも拡大・縮小', scaleFont(), (v) => setPref('scale_font', v));
  fontIn.title = 'オン：スライドサイズの変更時に、フォントサイズも写真と同じ比率で変更。オフ：フォントサイズ（pt）を固定';
  fontIn.querySelector('input').disabled = !scaleContent;

  const paperHit = PAPERS.findIndex(([, w, hh]) => Math.abs(w - toCm(W)) < 0.05 && Math.abs(hh - toCm(H)) < 0.05);
  const paperOpts = [...(paperHit < 0 ? [['', 'ユーザー設定']] : []), ...PAPERS.map(([l, w, hh], i) => [String(i), `${l}（${w} × ${hh} cm）`])];
  const paperIn = selectEl(paperOpts, paperHit >= 0 ? String(paperHit) : '', (v) => {
    if (v === '') return;
    const [, w, hh] = PAPERS[+v];
    set([['width', fromCm(w)], ['height', fromCm(hh)]]);
  });

  body.append(
    row('幅', h2(wIn, unit)),
    row('高さ', h2(hIn, unit)),
    row('単位', unitIn),
    row('縦横比', ratioIn),
    row('', lockIn),
    row('用紙', paperIn),
    row('', contentIn),
    row('', fontIn),
  );
  body.append(...bgRows(getJS(doc, ['background']), (v) => {
    setProp(doc, [], 'background', v);
    fileChanged('layout.yaml');
  }));
  const acts = h('div', 'actions');
  acts.append(btn('縦横を入れ替え', () => set([['width', H], ['height', W]])));
  body.append(acts);
  for (const i of S.layout.issues || []) el.append(h('p', 'warn', i.msg));
}

// そのボックスの幅（左右に分ける分割）・高さ（上下に分ける分割）を決めている分割と、その中の何番目か
// 同じ並びの部分がすべて長さで固定になると、空いた長さを受け取る部分が無くなり、隙間が残る。
// そうなるときは、書き換えた部分の隣（最後の部分なら 1 つ前）を比率に戻し、残りの長さを受け取らせる
export function keepOneFlexible(ratio, i) {
  if (!ratio.every((x) => typeof x === 'string')) return;
  const j = i + 1 < ratio.length ? i + 1 : i - 1;
  if (j >= 0) ratio[j] = 1;
}

export function sizeCtrl(box, dir) {
  for (let b = box; b && b.parent; b = findBox(b.parent)) {
    const p = findBox(b.parent);
    if (p && p.kind === 'split' && p.node?.split === dir && p.src) {
      const kids = curSlide().boxes.filter((x) => x.parent === p.path);
      const i = kids.findIndex((x) => x.path === b.path);
      if (i >= 0 && kids.length === (p.node.children || []).length) return { p, kids, i, child: b };
    }
  }
  return null;
}

// ボックスの大きさ。長さで指定すると、その長さに固定する（同じ並びのほかの部分は、残りを比率で分ける）
// compact：長さで指定する幅・高さの 1 行だけを出す（見出しと、長さ・比率の切り替えを出さない）
export function sizeFields(box, compact = false) {
  const u = S.layout.unit;
  const mode = S.sizeMode || 'len';
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const fs = fieldset(compact ? null : 'ボックスのサイズ');
  if (!compact) fs.append(row('サイズの指定', selectEl([['len', '長さで指定'], ['ratio', '比率で指定']], mode, (v) => {
    S.sizeMode = v;
    renderProps();
  })));
  let shared = false;
  const dimInput = (dir) => {
    const lenOf = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
    const c = sizeCtrl(box, dir);
    if (!c && S.layer === 'bg' && box.src) {
      // 背景の枠で、分けていない向き：背景の長さ（枠から余白を引いた長さ）を出し、変えると、左（上）はそのままに、右（下）の余白で合わせる
      const p = parseBox(box.node?.padding, u);
      const near = dir === 'rows' ? p.t : p.l;
      const far = dir === 'rows' ? p.b : p.r;
      const frame = lenOf(box);
      return numEl(r3(frame - near - far), '', (v) => {
        const nf = frame - near - +v;
        if (!(+v > 0) || nf < -1e-6) return status(`背景の長さは、0 より大きく、枠の長さ（${fmt(frame - near)} ${u}）以下にしてください。`, true);
        const a = [p.t, p.r, p.b, p.l].map((x) => Math.round(x * 1000) / 1000);
        a[dir === 'rows' ? 2 : 1] = Math.round(Math.max(0, nf) * 1000) / 1000;
        return edit(box, 'padding', padValue(box, a));
      });
    }
    if (!c) {
      // 外側で分けられていない向き：縮めるときだけ書ける（ボックスを分けて、残りを空きのボックスにする）
      return numEl(r3(lenOf(box)), '', (v) => {
        if (!(+v > 0)) return;
        if (+v >= lenOf(box) - 0.01) return status(dir === 'rows' ? 'このボックスの高さは、これ以上拡大できません（下に空きのボックスがありません）。' : 'このボックスの幅は、これ以上拡大できません（右に空きのボックスがありません）。', true);
        return splitOffEnd(box, dir, +v);
      });
    }
    if (c.p.src.mode === 'shared') shared = true;
    const n = c.kids.length;
    const ratio = Array.isArray(c.p.node.ratio) && c.p.node.ratio.length === n ? [...c.p.node.ratio] : Array(n).fill(1);
    const write = (v) => {
      ratio[c.i] = v;
      keepOneFlexible(ratio, c.i);
      edit(c.p, 'ratio', ratio);
    };
    // 長さで指定：上（左）のボックスはそのままにし、増えた分・減った分は、すぐ下（右）のボックスとやり取りする
    if (mode === 'len') return numEl(r3(lenOf(c.child)), '', (v) => +v > 0 && (resizeAlong(c, dir, +v) ?? write(`${+v}${u}`)));
    let val = ratio[c.i];
    if (typeof val === 'string') {
      // 長さで決めている部分を比率で表すときは、比率で決めているほかの部分を基準にする
      const j = c.kids.findIndex((k, ix) => ix !== c.i && typeof ratio[ix] === 'number' && ratio[ix] > 0);
      val = j >= 0 ? r3((lenOf(c.child) / lenOf(c.kids[j])) * ratio[j]) : 1;
    }
    return numEl(val, '', (v) => +v > 0 && write(+v));
  };
  const unitTxt = mode === 'len' ? u : '';
  if (compact) {
    const line = h('div', 'box-line');
    const ms = selectEl([['len', '長さ'], ['ratio', '比']], mode, (v) => {
      S.sizeMode = v;
      renderProps();
    });
    line.append(ms, h('span', null, '幅'), dimInput('cols'), h('span', null, '高さ'), dimInput('rows'));
    if (unitTxt) line.append(h('span', null, unitTxt));
    return line;
  }
  fs.append(fullRow(pairLine(['幅', dimInput('cols'), unitTxt], ['高さ', dimInput('rows'), unitTxt])));
  if (shared) fs.append(h('p', 'warn', 'このサイズは、同じテンプレートを使用するすべてのスライドで共通です。'));
  return fs;
}

// ボックス（c.child）の長さを v にする。上（左）のボックスは動かさず、増減の分は、すぐ下（右）のボックスとやり取りする。
// いちばん下（右）なら外側へたどり、外側の並びで、すぐ下（右）のボックスとやり取りする（途中の枠は一緒に伸び縮みする）。
// 扱えない形（格子の中など）なら null を返す
export function resizeAlong(c, dir, v, extra = [], dry = false) {
  const u = S.layout.unit;
  const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
  const delta = v - L(c.child);
  if (Math.abs(delta) < 1e-6) return true;
  const writes = [];
  let x = c.child;
  let q = c.p;
  let first = true;
  while (q) {
    if (q.kind === 'split' && q.node?.split === dir && q.src) {
      const sibs = curSlide().boxes.filter((b) => b.parent === q.path);
      const i = sibs.findIndex((b) => b.path === x.path);
      if (i < 0) return null;
      const ratio = Array.isArray(q.node.ratio) && q.node.ratio.length === sibs.length ? plain(q.node.ratio) : Array(sibs.length).fill(1);
      let k = null;
      sibs.forEach((b, j) => {
        if (k == null && typeof ratio[j] === 'number' && ratio[j] > 0) k = L(b) / ratio[j];
      });
      const change = (j, d) => {
        if (typeof ratio[j] === 'string' || !k) ratio[j] = `${round2(L(sibs[j]) + d)}${u}`;
        else ratio[j] = round4(ratio[j] + d / k);
      };
      const inner = first;
      if (first) ratio[i] = `${round2(v)}${u}`;
      else change(i, delta);
      first = false;
      writes.push([q, ratio]);
      let addEmpty = null; // 縮めた分を受け取る空きのボックスを、この並びの末尾に足す
      const commit = () => {
        if (dry) return true;
        const files = new Set();
        if (addEmpty) {
          const doc = S.files[addEmpty.src.file].doc;
          const seq = doc.getIn([...addEmpty.src.path, 'children'], true);
          if (addEmpty.src.mode === 'direct' && YAML.isSeq(seq)) seq.add(doc.createNode({}));
          else setProp(doc, addEmpty.src.path, 'children', [...plain(addEmpty.node.children || []), {}]);
        }
        for (const [qq, r] of [...extra, ...writes]) {
          setProp(S.files[qq.src.file].doc, qq.src.path, 'ratio', r);
          files.add(qq.src.file);
        }
        // 描き直しを待てるよう、終わったら true になる Promise を返す
        return Promise.all([...files].map((f) => fileChanged(f))).then(() => true);
      };
      // 縮めるとき：下（右）のボックスの大きさは変えない（上・左へずれる）。空いた分は、この並びのいちばん下（右）の空きのボックス（中がすべて空きの分割枠も含む）が受け取る
      if (delta < 0) {
        let j = -1;
        for (let t = sibs.length - 1; t > i; t--) if (isEmptySpace(sibs[t])) { j = t; break; }
        if (j >= 0) {
          change(j, -delta);
          return commit();
        }
      }
      // 下（右）に空きのボックスが無いとき：空いた分を、新しい空きのボックスにして並びの末尾に置く
      if (delta < 0 && inner && (q.node.children || []).length === sibs.length) {
        ratio.push(ratio.some((x) => typeof x === 'number' && x > 0) && k ? round4(-delta / k) : 1);
        addEmpty = q;
        return commit();
      }
      // 伸ばすとき：下（右）のボックスは押し下げ、その分は、下のほうの空きのボックス（中がすべて空きの分割枠も含む）から取る。
      // この並びの空きで足りなければ、この並びごと伸ばし、外側の並びの空きから取る
      if (delta > 0) {
        const empties = sibs.map((b, j) => [b, j]).filter(([b, j]) => j > i && isEmptySpace(b));
        const room = empties.reduce((a, [b]) => a + L(b), 0);
        if (room >= delta - 1e-6) {
          let need = delta;
          for (let t = empties.length - 1; t >= 0 && need > 1e-6; t--) {
            const [b, j] = empties[t];
            const take = Math.min(L(b), need);
            change(j, -take);
            need -= take;
          }
          return commit();
        }
      }
    } else if (!(q.kind === 'split' && q.src)) {
      return null;
    }
    // いちばん下（右）か、向きの違う並び：外側へたどる
    x = q;
    q = q.parent ? findBox(q.parent) : null;
  }
  if (!dry) status(dir === 'rows' ? '下に空きのボックスが不足しているので、この高さには設定できません。' : '右に空きのボックスが不足しているので、この幅には設定できません。', true);
  // 変えられなかった。null ではなく false にする（長さの欄は null のとき別の書き方をするため）
  return false;
}

function findTemplateName(box) {
  for (let b = box; b; b = b.parent ? findBox(b.parent) : null) if (b.template) return b.template;
  return null;
}

function splitFields(box, node) {
  const fs = fieldset('分割');
  const n = (node.children || []).length;
  fs.append(
    row('向き', selectEl([['rows', '上下'], ['cols', '左右']], node.split, (v) => edit(box, 'split', v))),
    row('分割数', numEl(n, '', (v) => setChildCount(box, 'children', +v))),
    row('長さの比', textEl(fmtRatio(box, node), Array(n).fill(1).join(', '), (v) => {
      const r = parseRatio(v, n);
      if (r === null) return status(`比は 0 より大きい数値を ${n} 個、「,」区切りで入力してください`, true);
      return edit(box, 'ratio', r);
    }), '各部分の長さの比（「,」区切り。例：1, 2）'),
    row('部分の間隔', textEl(node.gap ?? '', '0', (v) => edit(box, 'gap', parseLen(v)))),
  );
  return fs;
}

function gridFields(box, node) {
  const fs = fieldset('格子');
  const g = node.grid || {};
  const cells = (g.rows || 1) * (g.cols || 1);
  const items = (node.items || []).length;
  fs.append(
    row('行 × 列', h2(numEl(g.rows || 1, '', (v) => edit(box, ['grid', 'rows'], Math.max(1, +v))), '×', numEl(g.cols || 1, '', (v) => edit(box, ['grid', 'cols'], Math.max(1, +v))))),
    row('セルの間隔', textEl(fmtList(g.gap ?? node.gap), '0', (v) => edit(box, ['grid', 'gap'], parseList(v))), '1 つの値で縦横共通、2 つの値で「行の間隔, 列の間隔」'),
    row('配置順', selectEl([['', '行方向'], ['col', '列方向']], g.order || '', (v) => edit(box, ['grid', 'order'], v || undefined))),
  );
  const info = h('div', 'note', `配置済み${items} 個／セル ${cells} 個`);
  fs.append(info);
  if (items !== cells) {
    const acts = h('div', 'actions');
    acts.append(btn(`内容の数をセル数（${cells}）に合わせる`, () => setChildCount(box, 'items', cells)));
    fs.append(acts);
  }
  return fs;
}

// 画像の選択肢：フォルダの画像と HEIC
function imageOpts(cur) {
  return [...new Set([...S.assets, ...(S.heics || []), ...(cur ? [String(cur)] : [])])].map((a) => [a, a.split('/').pop()]);
}
function withImage(v, fn) {
  return fn(v);
}

// グラフを固定する（いま描けている画像を PNG に保存し、graph-app に描かせずにそれを使う）／固定を外す
export async function setGraphFixed(box, on) {
  const src = String(box.node?.image || '');
  if (!on) {
    S.graphFailSig = null; // 前に描けなかった図でも、もう一度描かせる
    await editMany(box, [['graph_fixed', undefined], ['graph_fixed_plot', undefined], ['graph_fixed_plot_w', undefined], ['graph_fixed_margins', undefined], ['graph_fixed_out', undefined]]);
    return status('固定を解除しました。graph-app で再描画します（保存した PNG のファイルは削除していません）');
  }
  if (!S.source?.writable) return status('固定は、フォルダを開いている場合のみ使用できます（PNG ファイルを保存するため）', true);
  const r = S.graphs.get(graphKey(src, box.path));
  if (isGraphBusy(box.path)) return status('グラフを描画中なので、まだ固定できません。青い点線の枠が消えてから、再度クリックしてください', true);
  if (!r?.blob || r.fixed) {
    // 描けなかった図（graph-app に届かなかったときなど）：もう一度描かせる
    S.graphFailSig = null;
    rebuild();
    return status('グラフを描画できていなかったので、再描画を開始しました。青い点線の枠が消えてから、再度クリックしてください', true);
  }
  // 名前：LP_XRD.yaml → LP_XRD.fixed.png。同じ YAML をほかのボックスで固定していれば、番号を付ける
  const used = new Set((S.layout?.slides || []).flatMap((sl) => sl.boxes).filter((b) => b.path !== box.path && b.node?.graph_fixed).map((b) => String(b.node.graph_fixed)));
  const base = src.replace(/\.ya?ml$/i, '');
  let name = `${base}.fixed.png`;
  for (let i = 2; used.has(name); i++) name = `${base}.fixed-${i}.png`;
  // PNG の中に graph.yaml を入れておく（graph-app の「セッションを読込」にこの PNG を渡すと、元のグラフとして開ける）
  let png = r.blob;
  try {
    png = await pngWithText(r.blob, 'graph-yaml', await S.source.readText(src));
  } catch {
    /* 入れられなければ、画像だけ保存する */
  }
  try {
    await S.source.writeFile(name, png);
  } catch (e) {
    return status(`${name} に保存できません：${e.message}`, true);
  }
  S.imageSizes.delete(name);
  S.imageURLs.delete(name);
  forgetCuts(name);
  // 固定した図のプロット（軸で囲まれた部分）の高さ・幅と 4 辺の余白も記録する（同じ列・段の未固定グラフの軸位置合わせの基準にするため）
  const ph = plotHeightOf(box);
  const pw = plotWidthOf(box);
  const L = r.layout;
  const fm = L && r.ptPerPx > 0
    ? [L.ml, L.mr, L.mt, L.mb].map((v) => `${round2(convert(v * r.ptPerPx, 'pt', S.layout.unit))}${S.layout.unit}`)
    : undefined;
  // 軸を外側へ動かすために図を広げていたら、その長さも（固定した絵の置き場所を保つため）
  const out = graphOut(box.node, parseBox(imagePadding(box.node), S.layout.unit), S.layout.unit);
  await editMany(box, [
    ['graph_fixed', name],
    ['graph_fixed_plot', ph != null ? `${round2(ph)}${S.layout.unit}` : undefined],
    ['graph_fixed_plot_w', pw != null ? `${round2(pw)}${S.layout.unit}` : undefined],
    ['graph_fixed_margins', fm],
    ['graph_fixed_out', out.l > 0 || out.b > 0 ? [out.l, out.b].map((v) => `${round2(v)}${S.layout.unit}`) : undefined],
  ]);
  status(`グラフを固定しました（${name.split('/').pop()} に保存）。再描画しないため、すぐに表示されます。ボックスのサイズを変更しても再描画せず、同じグループの軸の位置揃えも行いません`);
}

// PNG に文字を入れる（iTXt。圧縮なし、UTF-8）。IHDR のすぐ後ろに置く
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(u8) {
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
async function pngWithText(blob, keyword, text) {
  const src = new Uint8Array(await blob.arrayBuffer());
  const enc = new TextEncoder();
  const body = new Uint8Array([...enc.encode(keyword), 0, 0, 0, 0, 0, ...enc.encode(text)]);
  const type = enc.encode('iTXt');
  const chunk = new Uint8Array(12 + body.length);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, body.length);
  chunk.set(type, 4);
  chunk.set(body, 8);
  const forCrc = new Uint8Array(4 + body.length);
  forCrc.set(type, 0);
  forCrc.set(body, 4);
  dv.setUint32(8 + body.length, crc32(forCrc));
  // 先頭 8 バイトの印と IHDR（長さ 13 → 25 バイト）の後ろに入れる
  const at = 8 + 25;
  const out = new Uint8Array(src.length + chunk.length);
  out.set(src.subarray(0, at), 0);
  out.set(chunk, at);
  out.set(src.subarray(at), at + chunk.length);
  return new Blob([out], { type: 'image/png' });
}

// YAML の図の幅（graph-app の px）。書いていなければ graph-app の既定
export function graphFigWidth(doc) {
  const FIG_DEFAULT = { scatter: 380, bar: 410, box: 410, stacked: 400 };
  return Number(doc?.style?.vals?.['fig-width']) || FIG_DEFAULT[doc?.chart] || 400;
}

// グラフを graph-app の画面で直す。完了したら YAML のファイルを書き換え、このボックスは自動でそろえないようにする
export async function openGraphEdit(box) {
  const src = String(box.node?.image || '');
  if (!S.source?.writable) {
    // 書き戻せないときは、トリミングの画面を開く
    status('グラフの編集は、フォルダを開いている場合のみ使用できます（YAML ファイルに保存するため）。トリミング画面を開きます', true);
    const el = curSlide().elements.find((x) => x.path === box.path && x.type === 'image');
    return cropDialog(box, box.node, el);
  }
  let doc;
  try {
    doc = YAML.parse(await S.source.readText(src));
  } catch (e) {
    return status(`${src} を読み込めません：${e.message}`, true);
  }
  // 編集画面の図の幅は YAML の図の幅（fig-width）のまま。graph-app は図の幅によらず同じ大きさで画面に出すので、
  // 幅を変えると文字の大きさ・線の太さの数値の見え方が変わってしまう。高さだけボックスの形に合わせる
  const want = S.graphs.get(graphKey(src, box.path))?.want;
  const fw = graphFigWidth(doc);
  const fh = want?.w > 0 ? Math.round((fw * want.h) / want.w) : undefined;
  // 図の 1px がスライドの何 pt か（graph-app の文字の大きさの欄に、スライドでの大きさを書き添えるため）。
  // 描いた大きさ（want）があればそれから、固定したグラフ（描いていない）は図の幅がボックスの幅になる倍率で
  const gel = curSlide().elements.find((x) => x.path === box.path && x.type === 'image');
  const gc = gel && (gel.cell || gel.rect);
  const boxPt = gc?.w > 0 ? convert(gc.w, S.layout.unit, 'pt') : 0;
  const ptPerPx = boxPt > 0 ? boxPt / (want?.w > 0 ? want.w : fw) : undefined;
  // 同じ組のほかのグラフ（YAML ごとに 1 つ）。完了したとき、文字・線の設定を写す
  const g = S.graphGroupOf?.get(box.path);
  const peerSrcs = g ? [...new Set((curSlide()?.boxes || []).filter((b) => b.path !== box.path && S.graphGroupOf.get(b.path) === g).map((b) => String(b.node?.image || '')).filter((x) => x && x !== src))] : [];
  let r;
  try {
    r = await editGraph(doc, { width: fw, height: fh, ptPerPx, title: src, fixed: box.node?.graph_fixed != null, plotAligned: box.node?.plot_height != null || box.node?.plot_width != null, shareLabel: peerSrcs.length ? '同じグループの他のグラフにも、文字・線の設定を適用' : '' });
  } catch (e) {
    return status(`グラフを編集できません：${e.message}`, true);
  }
  if (!r) return;
  if (r.switchTo === 'crop') {
    const el = curSlide().elements.find((x) => x.path === box.path && x.type === 'image');
    return cropDialog(box, box.node, el);
  }
  try {
    await S.source.writeFile(src, r.yaml);
  } catch (e) {
    return status(`${src} に保存できません：${e.message}`, true);
  }
  const copied = [], failed = [];
  if (r.share && peerSrcs.length) {
    for (const ps of peerSrcs) {
      try {
        const pd = YAML.parse(await S.source.readText(ps));
        copyGraphStyle(r.doc, pd);
        await S.source.writeFile(ps, graphYamlText(pd));
        copied.push(ps.split('/').pop());
      } catch (e) {
        failed.push(`${ps.split('/').pop()}（${e.message}）`);
      }
    }
  }
  const others = (curSlide()?.boxes || []).filter((b) => b.path !== box.path && String(b.node?.image || '') === src).length;
  S.mergeHist = false;
  // 直した内容を反映するため、固定を外す。以前の版が書いた graph_auto は使わないので消す
  // 「ボックスいっぱいに合わせる」で閉じたときは、プロットの高さ・幅の記録（plot_height・plot_width）も消す
  const unset = [['graph_fixed', undefined], ['graph_fixed_plot', undefined], ['graph_fixed_plot_w', undefined], ['graph_fixed_margins', undefined], ['graph_fixed_out', undefined], ['graph_auto', undefined], ...(r.fitBox ? [['plot_height', undefined], ['plot_width', undefined]] : [])].filter(([k]) => box.node?.[k] !== undefined);

  if (unset.length) await editMany(box, unset);
  else await rebuild();
  // 編集画面で「図として固定」が入っていたとき：描き直し終わるのを待って、その図で固定する
  if (r.fix) {
    await graphJob?.catch(() => {});
    const b2 = findBox(box.path);
    if (b2) await setGraphFixed(b2, true);
    return;
  }
  status(`${src} を保存しました${copied.length ? `。${copied.join('、')} にも文字・線の設定を適用しました` : ''}${failed.length ? `。適用できなかったグラフ：${failed.join('、')}` : ''}${others ? `。同じ YAML を使用する他の${others} 個のボックスも変更されます` : ''}。YAML の変更は ⌘Z では元に戻せません`, failed.length > 0);
}

// 同じ組のグラフで共通にする設定（文字・線・図の幅）。図の幅も同じにすると、倍率が同じになり文字の大きさがそろう。
// 種類（chart）が違うグラフには、どの種類にもある項目だけ写す。元のグラフに無い項目（既定値のまま）は、写す先からも消す
// xlabel-font-size・xlabel-font は、どの種類でも横軸名（graph-app で 4 種類の意味をそろえた。棒グラフ・箱ひげ図の群の名前は group-font-size）
const GRAPH_SHARE_COMMON = ['fig-width', 'font-size', 'axis-width', 'axis-font', 'label-font-size', 'label-font', 'xlabel-font-size', 'xlabel-font', 'ylabel-label-offset', 'ylabel-axis-offset'];
const GRAPH_SHARE_KIND = {
  scatter: ['marker-size', 'marker-edge-width', 'line-width', 'errbar-width', 'xlabel-label-offset', 'sig-scale', 'sig-gap'],
  bar: ['group-font-size', 'sglabel-font-size', 'xlabel-offset', 'sglabel-offset', 'xtitle-offset', 'bar-edge-lw', 'eb-linewidth', 'cap-size', 'dot-size', 'dot-stroke-lw', 'bar-width', 'sig-scale', 'sig-gap', 'y2label-font-size', 'y2label-axis-offset'],
  box: ['group-font-size', 'sglabel-font-size', 'xlabel-offset', 'sglabel-offset', 'xtitle-offset', 'bar-edge-lw', 'eb-linewidth', 'cap-size', 'dot-size', 'dot-stroke-lw', 'bar-width', 'sig-scale', 'sig-gap', 'dbox-lw', 'y2label-font-size', 'y2label-axis-offset'],
  stacked: ['xlabel-label-offset'],
};
function copyGraphStyle(from, to) {
  const same = from?.chart === to?.chart || (['bar', 'box'].includes(from?.chart) && ['bar', 'box'].includes(to?.chart));
  const keys = [...GRAPH_SHARE_COMMON, ...(same ? GRAPH_SHARE_KIND[from.chart] || [] : [])];
  const fv = from?.style?.vals || {};
  to.style = to.style || {};
  const tv = (to.style.vals = to.style.vals || {});
  for (const k of keys) {
    if (fv[k] !== undefined) tv[k] = fv[k];
    else delete tv[k];
  }
  return to;
}
// graph-app と同じ書き方（数の並びは 1 行）で YAML にする
function graphYamlText(doc) {
  const d = new YAML.Document(doc);
  YAML.visit(d, { Seq(_, n) { if (n.items.every((i) => YAML.isScalar(i))) n.flow = true; } });
  return d.toString({ lineWidth: 0 });
}

// グラフ（graph-app の YAML）の「そろえる組」。同じ組のグラフどうしで、文字・線の大きさ（倍率）と軸の位置をそろえる
function graphGroupRow(box, node) {
  const cur = node.graph_group != null ? String(node.graph_group) : '';
  const names = [...new Set((curSlide()?.boxes || []).map((b) => b.node?.graph_group).filter((g) => g != null && String(g) !== 'none').map(String))].sort();
  const fresh = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').find((c) => !names.includes(c)) || `G${names.length + 1}`;
  const opts = [['', '自動（同じ列・行のグラフ）'], ['none', 'なし（このグラフのみ）'], ...names.map((g) => [g, `グループ${g}`]), ['__new', `新規グループ（グループ${fresh}）`]];
  const sel = selectEl(opts, cur, (v) => edit(box, 'graph_group', v === '' ? undefined : v === '__new' ? fresh : v));
  // いま同じ組になっているほかのグラフ
  const g = S.graphGroupOf?.get(box.path);
  const label = (b) => String(b.node?.image || b.path).split('/').pop();
  const peers = g ? (curSlide()?.boxes || []).filter((b) => b.path !== box.path && S.graphGroupOf.get(b.path) === g).map(label) : [];
  const note = cur === 'none' ? '他のグラフとは揃えません' : peers.length ? `同じグループのグラフ：${peers.join('、')}` : '同じグループの他のグラフはありません';
  const wrap = h('div');
  const fixed = node.graph_fixed != null;
  wrap.append(checkEl('図として固定', fixed, (x) => setGraphFixed(box, x)));
  if (fixed) wrap.append(h('div', 'note', `図（${String(node.graph_fixed).split('/').pop()}）を使用しています。再描画しないため、すぐに表示されます。ボックスのサイズを変更しても再描画せず、軸の位置揃えも行いません`));
  wrap.append(row('軸を揃えるグループ', sel, note));
  const acts = h('div', 'actions');
  acts.append(btn('graph-app で編集…', () => openGraphEdit(box)));
  if (node.graph_axis && !fixed) acts.append(btn('軸の位置を自動に戻す', () => resetAxis(box)));
  wrap.append(acts);
  return wrap;
}

// 「画像の上下の余白を詰める」：差し替えのときに付けた「大きさを変えない」印を外してから詰める（⌘Z 1 回で戻る）
async function trimImageBox(box) {
  const kept = box.node?.image_keep_box != null;
  if (kept) await editMany(box, [['image_keep_box', undefined]]);
  const b = findBox(box.path);
  if (!b || !imageHasGap(b)) return; // 印を外したことで、もう詰まっている
  S.mergeHist = kept;
  try {
    await fitImageBelow(b);
  } finally {
    S.mergeHist = false;
  }
}
// 画像上の四角（image_marks）の設定。位置とサイズは、トリミングする前の画像に対する %
function markFields(box, node) {
  const wrap = h('div');
  const marks = Array.isArray(node.image_marks) ? plain(node.image_marks) : [];
  const write = (list) => editMany(box, [['image_marks', list.length ? list : undefined]]);
  const set = (i, o) => write(marks.map((m, k) => (k === i ? Object.fromEntries(Object.entries({ ...m, ...o }).filter(([, v]) => v !== undefined)) : m)));
  const num = (i, k) => numEl(Math.round(marks[i][k] * 1000) / 10, '', (v) => Number.isFinite(+v) && v !== '' && (k === 'x' || k === 'y' || +v > 0) && set(i, { [k]: Math.round(+v * 1000) / 1e5 }), 0.5);
  const line = (...parts) => {
    const d = h('div', 'box-line');
    d.append(...parts.map((p) => (typeof p === 'string' ? h('span', null, p) : p)));
    return d;
  };
  marks.forEach((m, i) => {
    const bd = m.border || {};
    wrap.append(
      h('h2', null, marks.length > 1 ? `画像上の四角 ${i + 1}` : '画像上の四角'),
      line('横', num(i, 'x'), '縦', num(i, 'y'), '%'),
      line('幅', num(i, 'w'), '高さ', num(i, 'h'), '%'),
      line('枠線', numEl(bd.width ?? (m.border ? 1 : 0), '', (v) => +v >= 0 && set(i, { border: { ...bd, width: +v } }), 0.5), 'pt', swatchEl(bd.color ?? '#000000', (v) => set(i, { border: { width: 1, ...bd, color: v || '#000000' } })), btn('四角を削除', () => write(marks.filter((_, k) => k !== i)))),
      glowLine(m.glow, (v) => set(i, { glow: v })),
    );
  });
  return wrap;
}
function imageFields(box, node, inh) {
  const fs = fieldset(null);
  const opts = imageOpts(node.image);
  const srcIn = h2(
    selectEl(opts, String(node.image), (v) => withImage(v, (p) => setBoxImage(box, [['image', p]]))),
    pickBtn((path) => setBoxImage(box, [['image', path]])),
  );
  const el = S.layout && curSlide().elements.find((e) => e.path === box.path && e.type === 'image');
  fs.append(
    row('画像', srcIn),
    row('画像の表示方法', selectEl(FIT_OPTS, node.fit ?? inh.fit ?? 'contain', (v) => edit(box, 'fit', v))),
    row('横の位置', selectEl(H_OPTS, alignNow(box.kind, node, inh, 'align'), (v) => edit(box, 'align', v))),
    row('縦の位置', selectEl(V_OPTS, alignNow(box.kind, node, inh, 'valign'), (v) => edit(box, 'valign', v))),
  );
  if (isGraphSrc(node.image)) fs.append(graphGroupRow(box, node));
  const acts = h('div', 'actions');
  // 画像の上下に隙間があるときだけ、詰めるボタンを出す
  if (el && imageHasGap(box)) acts.append(btn('画像の上下の余白を削除', () => trimImageBox(box)));
  fs.append(acts);
  return fs;
}

// ---------------------------------------------------------------- 画像の補正（明るさ/コントラスト・透明度）
// PowerPoint の「修整」「透明度」と同じく、段階を縮小画像の一覧から選ぶ。細かい値は数の欄で決める。
// 書くのは image_brightness・image_contrast・image_transparency（%。units.js の imageAdjOf）
const LUM_STEPS = [-40, -20, 0, 20, 40];
const ALPHA_STEPS = [0, 15, 30, 50, 65, 80, 95];
export const pct = (v) => (v > 0 ? `+${v}%` : v < 0 ? `−${-v}%` : '0%');
const adjNum = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const adjThumbBases = new Map(); // 画像の URL と切り抜き → 縮小画像の画素（ImageData）

// 縮小画像の元：画面に出している画像を、切り抜いた範囲で、縦 46px ほどに縮める
async function adjThumbBase(el) {
  const url = S.imageURLs.get(el.key ?? el.src);
  if (!url) return null;
  const k = `${url}\u0000${el.crop.join(',')}\u0000${JSON.stringify(el.turn ?? null)}\u0000${el.spin || 0}`;
  if (adjThumbBases.has(k)) return adjThumbBases.get(k);
  const im = new Image();
  im.src = url;
  await im.decode();
  const [l, t, r, b] = turnCrop(el.crop, el.turn); // 裏返す前の画像の中の範囲
  const sw = (r - l) * im.naturalWidth;
  const sh = (b - t) * im.naturalHeight;
  let th = 46;
  let tw = Math.round((th * sw) / sh);
  if (tw > 72) {
    tw = 72;
    th = Math.max(8, Math.round((tw * sh) / sw));
  }
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, tw);
  cv.height = Math.max(1, th);
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  if (el.spin) drawSpun(g, im, el, cv.width, cv.height);
  else if (el.turn) g.setTransform(el.turn.h ? -1 : 1, 0, 0, el.turn.v ? -1 : 1, el.turn.h ? cv.width : 0, el.turn.v ? cv.height : 0);
  if (!el.spin) g.drawImage(im, l * im.naturalWidth, t * im.naturalHeight, sw, sh, 0, 0, cv.width, cv.height);
  const data = g.getImageData(0, 0, cv.width, cv.height);
  adjThumbBases.set(k, data);
  return data;
}
// 縮小画像に補正をかけて描く（透明度は市松模様の上に重ねる）
function drawAdjThumb(cv, base, b, c, a) {
  cv.width = base.width;
  cv.height = base.height;
  const g = cv.getContext('2d');
  const img = applyLum(new ImageData(new Uint8ClampedArray(base.data), base.width, base.height), b / 100, c / 100);
  if (!a) return g.putImageData(img, 0, 0);
  for (let y = 0; y < cv.height; y += 6) for (let x = 0; x < cv.width; x += 6) {
    g.fillStyle = ((x + y) / 6) % 2 ? '#d1d5db' : '#ffffff';
    g.fillRect(x, y, 6, 6);
  }
  const tmp = document.createElement('canvas');
  tmp.width = cv.width;
  tmp.height = cv.height;
  tmp.getContext('2d').putImageData(img, 0, 0);
  g.globalAlpha = 1 - a / 100;
  g.drawImage(tmp, 0, 0);
}

// 書式パネルの「明るさ/コントラスト ▾」「透明度 ▾」のメニューの中身。kind：'lum'（明るさ/コントラスト）か 'alpha'（透明度）
// onDone：値を書き込んだあとに呼ぶ（メニューの中身を、新しい値で作り直すため）
export function adjMenuContent(kind, box, el, onDone = () => {}) {
  const node = box.node || {};
  const B = adjNum(node.image_brightness);
  const C = adjNum(node.image_contrast);
  const A = adjNum(node.image_transparency);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) * 10) / 10));
  const setLum = (b, c) => Promise.resolve(editMany(box, [['image_brightness', b || undefined], ['image_contrast', c || undefined]])).then(onDone);
  const setOne = (k, v, lo, hi) => Promise.resolve(edit(box, k, clamp(v, lo, hi) || undefined)).then(onDone);
  const wrap = h('div', 'adj');
  const cells = []; // [canvas, b, c, a]
  const cell = (title, on, onClick, b, c, a) => {
    const x = h('button', `adj-cell${on ? ' on' : ''}`);
    x.type = 'button';
    x.title = title;
    const cv = h('canvas');
    x.append(cv);
    x.onmousedown = (ev) => ev.preventDefault();
    x.onclick = onClick;
    cells.push([cv, b, c, a]);
    return x;
  };
  const grid = h('div', 'adj-grid');
  if (kind === 'lum') {
    // 横に明るさ、縦にコントラスト（PowerPoint と同じ並び）
    wrap.append(h('div', 'rich-menu-label', `明るさ/コントラスト（現在：明るさ ${pct(B)}・コントラスト ${pct(C)}）`));
    grid.style.gridTemplateColumns = `repeat(${LUM_STEPS.length}, auto)`;
    for (const c of LUM_STEPS) for (const b of LUM_STEPS) grid.append(cell(`明るさ: ${pct(b)}  コントラスト: ${pct(c)}`, b === B && c === C, () => setLum(b, c), b, c, A));
    wrap.append(grid,
      row('明るさ', numEl(B, '0', (v) => setOne('image_brightness', v, -100, 100), 1), '−100〜100 %'),
      row('コントラスト', numEl(C, '0', (v) => setOne('image_contrast', v, -100, 100), 1), '−100〜100 %'));
    if (B || C) {
      const acts = h('div', 'actions');
      acts.append(btn('元に戻す（0%・0%）', () => setLum(0, 0)));
      wrap.append(acts);
    }
  } else {
    wrap.append(h('div', 'rich-menu-label', `透明度（現在：${A}%）`));
    grid.style.gridTemplateColumns = `repeat(${ALPHA_STEPS.length}, auto)`;
    for (const a of ALPHA_STEPS) grid.append(cell(`透明度: ${a}%`, a === A, () => setOne('image_transparency', a, 0, 100), B, C, a));
    wrap.append(grid, row('透明度', numEl(A, '0', (v) => setOne('image_transparency', v, 0, 100), 1), '0〜100 %（0 で不透明）'));
  }
  // 縮小画像は、画像を読んでから描く
  adjThumbBase(el).then((base) => {
    if (base) for (const [cv, b, c, a] of cells) drawAdjThumb(cv, base, b, c, a);
  }).catch(() => {});
  return wrap;
}

// ---------------------------------------------------------------- レイアウトを取り込む
// サブフォルダの layout.yaml の 1 枚の、ボックスの木を写す。写した後はこの文書の普通のボックスになる
export async function readSubLayout(file) {
  const sub = parse(await S.source.readText(file)).toJS() || {};
  const templates = {};
  for (const f of await S.source.list(joinPath(dirOf(file), 'templates'), 0)) {
    if (/\.ya?ml$/.test(f)) templates[f.split('/').pop().replace(/\.ya?ml$/, '')] = parse(await S.source.readText(f)).toJS();
  }
  return resolveDoc(sub, templates);
}

function importFields(box) {
  const fs = fieldset('レイアウトをインポート');
  if (!S.layoutFiles.length) {
    fs.append(h('p', 'note', 'サブフォルダに、インポートできる layout.yaml がありません（例：fig_intro/layout.yaml）。'));
    const acts0 = h('div', 'actions');
    acts0.append(btn('キャンセル', () => { S.importFor = null; renderProps(); }));
    fs.append(acts0);
    return fs;
  }
  const opts = S.layoutFiles.map((f) => [f, f.replace(/\/layout\.ya?ml$/, '')]);
  let file = opts[0][0];
  let page = null;
  const pageRow = h('div');
  const loadPages = async () => {
    pageRow.innerHTML = '';
    page = null;
    try {
      const sub = await readSubLayout(file);
      const ids = (sub.slides || []).map((x, i) => x.id || `s${i + 1}`);
      if (ids.length > 1) {
        page = ids[0];
        pageRow.append(row('ページ', selectEl(ids.map((id, i) => [id, `${i + 1}ページ（${id}）`]), page, (v) => { page = v; })));
      }
    } catch (e) {
      pageRow.append(h('p', 'warn', `読み込めません: ${e.message}`));
    }
  };
  fs.append(
    row('レイアウト', selectEl(opts, file, (v) => { file = v; loadPages(); })),
    pageRow,
    h('p', 'note', 'レイアウトの内容（分割・比率・文字・画像）を、このボックスに複製します。複製後は通常のボックスとして編集できます（元のファイルとは連動しません）。'),
  );
  const acts = h('div', 'actions');
  acts.append(btn('インポート', () => doImport(box, file, page)), btn('キャンセル', () => { S.importFor = null; renderProps(); }));
  fs.append(acts);
  loadPages();
  return fs;
}

async function doImport(box, file, page) {
  if (!box.src || box.src.mode !== 'direct') return status('インポート先は、layout.yaml に直接記述したボックスのみです（テンプレート内は不可）', true);
  try {
    const sub = await readSubLayout(file);
    const node = box.node && typeof box.node === 'object' ? box.node : {};
    const pad = parseBox(node.padding, S.layout.unit);
    const rect = { w: box.rect.w - pad.l - pad.r, h: box.rect.h - pad.t - pad.b };
    const usedIds = curSlide().boxes.filter((b) => b.id && b.path !== box.path).map((b) => b.id);
    const { node: imported, scale, dropped } = importLayout(sub, { slide: page, dir: dirOf(file), unit: S.layout.unit, rect, usedIds });
    const target = Object.fromEntries(Object.entries(plain(node) || {}).filter(([k]) => typeof k === 'string'));
    // 取り込み元の印を残す（選択対象「既存レイアウト」で、塊ごと選ぶため）
    imported.from_layout = file;
    replaceNode(S.files[box.src.file].doc, box.src.path, placeImported(target, imported));
    S.importFor = null;
    await fileChanged(box.src.file);
    const msg = [`${file} をインポートしました（倍率 ${+(scale * 100).toFixed(1)}%）`];
    if (dropped.length) msg.push(`このスライドで重複する id を削除しました: ${dropped.join(', ')}`);
    status(msg.join('。'));
  } catch (e) {
    status(`インポートできません: ${e.message}`, true);
  }
}

// 画像を 180 度回す（'rotate'）・左右に反転する（'flip'）。もう一度押すと戻る。見えている部分をその場で裏返し、大きさと、スケールバーの位置は変えない
export function turnImage(box, kind) {
  const n = box.node || {};
  const el = curSlide()?.elements.find((e) => e.path === box.path && e.type === 'image' && !e.background && !e.icon);
  const step = { h: true, v: kind === 'rotate' };
  const r5 = (v) => Math.round(v * 1e5) / 1e5;
  const pairs = [kind === 'rotate' ? ['image_rotate', Number(n.image_rotate) === 180 ? undefined : 180] : ['image_flip', n.image_flip === true ? undefined : true]];
  const c0 = sbCrop(n.crop);
  // 「ボックスいっぱいに広げる」で片側だけが切れているときは、裏返すと反対側が見えてしまうので、見えている範囲をトリミングとして書く
  const uneven = (a, z) => Math.abs(el.crop[a] - c0[a] - (c0[z] - el.crop[z])) > 1e-4;
  const c = el && (uneven(0, 2) || ((step.v || el.spin) && uneven(1, 3))) ? el.crop : c0;
  const full = c.every((v, i) => Math.abs(v - (i < 2 ? 0 : 1)) < 1e-6);
  const next = full ? undefined : turnCrop(c, step).map(r5);
  if (next || n.crop != null) pairs.push(['crop', next]);
  if (c !== c0 && n.scalebar && typeof n.scalebar === 'object') {
    const p = sbNatXY(n.scalebar, n.crop);
    // 回しているときは、c は画像の中の点が軸なので、画面で見えている位置に直してから比べる
    let cs = c;
    if (el.spin) {
      const mid = (q, i) => (q[i] + q[i + 2]) / 2;
      const [dx, dy] = [mid(c, 0) - mid(c0, 0), mid(c, 1) - mid(c0, 1)];
      const [sx, sy] = spinVec(dx, dy, el.natural, el.spin);
      cs = [c[0] + sx - dx, c[1] + sy - dy, c[2] + sx - dx, c[3] + sy - dy];
    }
    for (const [k, v] of Object.entries(sbRelXY(p.x, p.y, cs))) pairs.push([['scalebar', k], v]);
  }
  // 画像上の四角は、画像の同じ場所を囲んだままにする
  if (Array.isArray(n.image_marks)) pairs.push(['image_marks', plain(n.image_marks).map((m) => ({ ...m, x: step.h ? r5(1 - m.x - m.w) : m.x, y: step.v ? r5(1 - m.y - m.h) : m.y }))]);
  // 左右反転では、トリミングの中の回転の向きも逆になる
  if (n.crop_rotate != null) pairs.push(['crop_rotate', (kind === 'flip' ? normDeg(-spinOf(n)) : spinOf(n)) || undefined]);
  return editMany(box, pairs);
}
// 裏返した画像の URL（トリミング画面で、スライドと同じ向きに見せるため）。使い終わったら URL.revokeObjectURL で捨てる
async function turnedURL(url, turn) {
  const im = new Image();
  im.src = url;
  await im.decode();
  const cv = document.createElement('canvas');
  cv.width = im.naturalWidth;
  cv.height = im.naturalHeight;
  const g = cv.getContext('2d');
  g.setTransform(turn.h ? -1 : 1, 0, 0, turn.v ? -1 : 1, turn.h ? cv.width : 0, turn.v ? cv.height : 0);
  g.drawImage(im, 0, 0);
  return URL.createObjectURL(await new Promise((r) => cv.toBlob(r, 'image/webp', 0.95)));
}

export async function cropDialog(box, node, el) {
  const nat = S.imageSizes.get(String(node.image));
  if (!nat) return status(`画像を読み込めません：${S.imageErrors.get(String(node.image)) || '原因不明'}`, true);
  const cell = el?.cell || box.rect;
  const sbc = scalebarCtx(box);
  const turn = imageTurnOf(node);
  const url0 = S.imageURLs.get(String(node.image));
  // 背景の印 marks を当てた画像の URL（スライドと同じ向き）
  const made = [];
  const cutURL = async (marks) => {
    const ok = cutMarksOf({ image_cutout: marks });
    const u = (ok && S.imageURLs.get(await prepareCut(String(node.image), ok))) || url0;
    if (!turn || !u) return u;
    made.push(await turnedURL(u, turn));
    return made[made.length - 1];
  };
  const marks0 = plain(node.image_cutout) || [];
  const url = await cutURL(marks0);
  const result = await openCrop({
    src: String(node.image),
    url,
    rawURL: url0,
    natural: nat,
    crop: node.crop || [0, 0, 1, 1],
    cellAspect: cell.w / cell.h,
    // 「ボックスいっぱいに広げる」にしたときの枠（既定の余白を付けない）の縦横比
    coverAspect: (() => {
      const p = parseBox(imagePadding(node, 'cover'), S.layout.unit);
      return (box.rect.w - p.l - p.r) / (box.rect.h - p.t - p.b);
    })(),
    // はみ出た部分のどちら側を切るか（揃え方）
    align: el?.align ?? node.align ?? box.inherited?.align ?? alignDefault('image', node, 'align'),
    valign: el?.valign ?? node.valign ?? box.inherited?.valign ?? alignDefault('image', node, 'valign'),
    // 画像を収める枠の大きさ（pt）。他画像のスケールに合わせるときと、スケールバーの文字の大きさに使う
    cellPt: { w: (cell.w / PER_INCH[S.layout.unit]) * 72, h: (cell.h / PER_INCH[S.layout.unit]) * 72 },
    coverPt: (() => {
      const p = parseBox(imagePadding(node, 'cover'), S.layout.unit);
      return { w: ((box.rect.w - p.l - p.r) / PER_INCH[S.layout.unit]) * 72, h: ((box.rect.h - p.t - p.b) / PER_INCH[S.layout.unit]) * 72 };
    })(),
    fit: node.fit ?? box.inherited?.fit ?? 'contain',
    fitOpts: FIT_OPTS,
    scalebar: node.scalebar ?? null,
    sbLast: sbNext(),
    sbSpot: sbSpotNext(curSlide(), box.path),
    ...sbc,
    otherImages: otherImageBoxes(box).length,
    cropFrom: cropFromList(box),
    // グラフは描き直されるので、回転の対象にしない
    rotate: isGraphSrc(node.image) ? undefined : spinOf(node),
    // グラフは、ボックスの形に合わせて描き直されるので、ボックスをトリミングに合わせることはできない
    boxFitOpt: !isGraphSrc(node.image),
    // 自由な位置の画像は、いつも「幅・高さを変える」で開く。グループに入っているものは、並びが崩れないように「変えない」で開く
    boxFitFixed: !box.free ? null : groupMates(box).length ? 'none' : 'wh',
    graphSwitch: isGraphSrc(node.image),
    // 背景の削除（グラフは描き直されるので、対象にしない）
    cutout: isGraphSrc(node.image) ? undefined : { marks: marks0, url: cutURL, edit: (marks, crop) => openCut({ src: String(node.image), url: url0, turn, crop, marks }) },
  });
  made.forEach((u) => URL.revokeObjectURL(u));
  if (!result) return;
  if (result.switchTo === 'graph') return openGraphEdit(box);
  const pairs = [['crop', result.crop === 'clear' ? undefined : result.crop]];
  if (result.rotate !== undefined && (result.rotate || node.crop_rotate != null)) pairs.push(['crop_rotate', result.rotate || undefined]);
  if (result.cutout && JSON.stringify(result.cutout) !== JSON.stringify(marks0)) pairs.push(['image_cutout', result.cutout.length ? result.cutout : undefined]);
  if (result.fit !== (node.fit ?? box.inherited?.fit ?? 'contain')) pairs.push(['fit', result.fit]);
  if (result.scalebar !== undefined && JSON.stringify(result.scalebar) !== JSON.stringify(node.scalebar ?? null)) {
    pairs.push(['scalebar', result.scalebar ?? undefined]);
    const was = plain(node.scalebar);
    noteSb(result.scalebar, was);
    if (result.scalebar && !(was && was.x === result.scalebar.x && was.y === result.scalebar.y)) noteSbSpot(result.sbSpot);
  }
  // このスライドのほかのスケールバーにも、同じ見た目（色・光彩・文字・線・間隔）を書く
  if (result.sbAll && result.sbLook) {
    const lk = result.sbLook;
    for (const o of curSlide().boxes) {
      if (o.path === box.path || !o.src || !o.node?.scalebar || typeof o.node.scalebar !== 'object') continue;
      const doc = S.files[o.src.file].doc;
      for (const k of ['color', 'glow', 'size', 'width', 'gap', 'bold', 'dx', 'hide_text']) setProp(doc, o.src.path, ['scalebar', k], lk[k]);
    }
  }
  // このスライドのほかの画像にも、同じトリミングの大きさ（画像に対する幅・高さの割合）を書く。位置（左上）はそれぞれのまま。
  // はみ出すときだけ、収まるところまで左上を戻す。トリミングの中の回転の角度も、それぞれのまま
  if (result.cropAll) {
    const c = result.crop === 'clear' ? [0, 0, 1, 1] : result.crop;
    const w = Math.min(1, c[2] - c[0]);
    const h = Math.min(1, c[3] - c[1]);
    const r3 = (v) => Math.round(v * 1000) / 1000;
    for (const o of otherImageBoxes(box)) {
      const doc = S.files[o.src.file].doc;
      const oc = Array.isArray(o.node.crop) && o.node.crop.length === 4 ? o.node.crop.map(Number) : [0, 0, 1, 1];
      const deg = spinOf(o.node);
      const onat = S.imageSizes.get(String(o.node.image));
      if (deg && onat) {
        setProp(doc, o.src.path, 'crop', coverCrop([oc[0], oc[1], oc[0] + w, oc[1] + h], onat, deg).map((v) => Math.round(v * 1e5) / 1e5));
        continue;
      }
      const l = Math.min(Math.max(0, oc[0]), 1 - w);
      const t = Math.min(Math.max(0, oc[1]), 1 - h);
      const full = w >= 0.9995 && h >= 0.9995;
      setProp(doc, o.src.path, 'crop', full ? undefined : [r3(l), r3(t), r3(l + w), r3(t + h)]);
    }
  }
  // トリミングする前の、画像の見えている位置とトリミング（切ったあと、残した部分をその場に残すため）
  const cropPaths = [box.path, ...(result.cropAll ? otherImageBoxes(box).map((o) => o.path) : [])];
  const before = new Map();
  for (const p of cropPaths) {
    const el = curSlide().elements.find((e) => e.path === p && e.type === 'image');
    const b = findBox(p);
    if (el && b) before.set(p, { disp: el.rect, cell: el.cell, crop: Array.isArray(b.node?.crop) && b.node.crop.length === 4 ? b.node.crop.map(Number) : [0, 0, 1, 1] });
  }
  const views = result.boxFit === 'wh' ? new Map(cropPaths.map((p) => [p, imageView(findBox(p))])) : null;
  if (views?.get(box.path)) views.get(box.path).mul = result.boxScale || 1;
  await editMany(box, pairs);
  if (result.scalebar && !curSlide().elements.some((e) => e.type === 'scalebar' && e.path === box.path)) {
    status('スケールバーがトリミング範囲外のため、スライドに表示されません（表示するには、トリミング画面でバーを範囲内に移動してください）');
  }
  if (!result.boxFit || result.boxFit === 'none') {
    await keepCroppedInPlace(cropPaths, before);
    await snapCoverHeights(cropPaths);
    return;
  }
  // ボックスの縦横比をトリミングに合わせる（ほかの画像にもトリミングを適用したなら、それらも）
  // 別のグループに入っている画像は、並びが崩れるので、ボックスは変えない（トリミングだけを当てる）
  const mates = new Set(groupMates(box).map((b) => b.path));
  const isOther = (b) => b.kind === 'image' && b.src?.mode === 'direct' && b.node && typeof b.node === 'object' && b.node.image != null && (mates.has(b.path) || !groupMates(b).length);
  const { total, failed, reduced } = await fitBoxesToCrop(box.path, result.boxFit, result.cropAll ? (b) => b.path === box.path || isOther(b) : null, views);
  // 合わせられなかった画像は、トリミングだけを当てたときと同じ扱いにする
  await keepCroppedInPlace(failed.filter((p) => cropPaths.includes(p)), before);
  if (!failed.length) {
    if (reduced) status('スライドに収まるサイズに縮小しました');
    return;
  }
  const side = { w: '高さ', h: '幅', wh: '幅・高さ' }[result.boxFit];
  status(`トリミングは適用しましたが、${total > 1 ? `${total} 個のうち ${failed.length} 個の` : ''}ボックスは${side}をトリミングに合わせられませんでした（拡大に必要な空きボックスが不足しているか、格子内にあります）。`, true);
}

// 並ぶ画像の大きさがわずかに違うとき、「ボックスいっぱいに広げる（cover）」の画像のボックスを、隣の（cover でない）画像に合わせる。
// 左右に並ぶ（上端がそろっている）画像は高さを、上下に並ぶ（左端がそろっている）画像は幅を合わせる。
// cover の画像は、ボックスの大きさを変えても隙間ができないため（ほかの画像の較正に合わせて拡大縮小したときの、較正のわずかなずれで、大きさがずれるのを防ぐ）。
// 「わずか」は、画像の大きさに対する差の割合が maxRel（既定 2%）未満のとき
export async function snapCoverHeights(paths, maxRel = 0.02) {
  const fitOf = (b) => b.node?.fit ?? b.inherited?.fit ?? 'contain';
  const near = (u, v) => Math.abs(u - v) > 0.005 && Math.abs(u - v) < maxRel * Math.max(u, v);
  const peersOf = (b, ax) =>
    curSlide().boxes.filter((x) => x.kind === 'image' && x.path !== b.path && x.src && (ax === 'h' ? Math.abs(x.rect.y - b.rect.y) < 0.01 && near(x.rect.h, b.rect.h) : Math.abs(x.rect.x - b.rect.x) < 0.01 && near(x.rect.w, b.rect.w)));
  for (const p0 of paths) {
    for (const ax of ['h', 'w']) {
      const b = findBox(p0);
      if (!b || b.kind !== 'image' || !b.src) continue;
      // 合わせる組：[基準（cover でない）, 合わせる（cover）]
      let pair = null;
      if (fitOf(b) === 'cover') {
        const a = peersOf(b, ax).find((x) => fitOf(x) !== 'cover');
        if (a) pair = [a, b];
      } else {
        const c = peersOf(b, ax).find((x) => fitOf(x) === 'cover');
        if (c) pair = [b, c];
      }
      if (!pair) continue;
      const plan = alignPlan(pair[0], pair[1], ax);
      if (!plan || plan.none) continue;
      S.mergeHist = true;
      try {
        let r = plan.run();
        if (r && r.then) r = await r;
        if (r && r.file) await fileChanged(r.file);
      } finally {
        S.mergeHist = false;
      }
    }
  }
}

// トリミングで片側だけを切ったとき、残した部分が、切る前と同じ所に見えるようにする。
// 切る前に画像がマスの上端（下端・左端・右端）についていて、下だけ（上だけ・右だけ・左だけ）を切り、詰められずにマスに余りが残ったら、
// 画像だけの上寄せ（下寄せ・左寄せ・右寄せ）を書く（文字の位置は変えない）。そうしないと、低くなった画像がマスの真ん中に寄り、上端が隣とそろわなくなる。
// 寄せを自分で書いてある画像は変えない。⌘Z 1 回でトリミングと合わせて戻る
async function keepCroppedInPlace(paths, before) {
  const eps = 0.005;
  for (const p of paths) {
    const b = findBox(p);
    const old = before.get(p);
    const el = curSlide().elements.find((e) => e.path === p && e.type === 'image');
    if (!b || !old || !el || !b.src) continue;
    const c = Array.isArray(b.node?.crop) && b.node.crop.length === 4 ? b.node.crop.map(Number) : [0, 0, 1, 1];
    const o = old.crop;
    const D = old.disp;
    const C = old.cell;
    const pairs = [];
    const gapV = el.cell.h - el.rect.h > 0.01;
    const gapH = el.cell.w - el.rect.w > 0.01;
    if (gapV && b.node?.valign == null && b.node?.image_valign == null) {
      const cutT = c[1] - o[1] > 1e-4;
      const cutB = o[3] - c[3] > 1e-4;
      if (cutB && !cutT && Math.abs(D.y - C.y) < eps) pairs.push(['image_valign', 'top']);
      else if (cutT && !cutB && Math.abs(D.y + D.h - (C.y + C.h)) < eps) pairs.push(['image_valign', 'bottom']);
    }
    if (gapH && b.node?.align == null && b.node?.image_align == null) {
      const cutL = c[0] - o[0] > 1e-4;
      const cutR = o[2] - c[2] > 1e-4;
      if (cutR && !cutL && Math.abs(D.x - C.x) < eps) pairs.push(['image_align', 'left']);
      else if (cutL && !cutR && Math.abs(D.x + D.w - (C.x + C.w)) < eps) pairs.push(['image_align', 'right']);
    }
    if (!pairs.length) continue;
    S.mergeHist = true;
    try {
      await editMany(b, pairs);
    } finally {
      S.mergeHist = false;
    }
  }
}

// トリミング画面で選べる、同じスライドのほかの画像のトリミング（同じ範囲・収め方は 1 つにまとめる）。{ label, crop, fit }
function cropFromList(box) {
  const seen = new Set();
  const out = [];
  for (const o of (curSlide()?.boxes || []).filter((x) => x.path !== box.path && x.kind === 'image' && x.node?.image != null)) {
    const c = Array.isArray(o.node.crop) && o.node.crop.length === 4 ? o.node.crop.map(Number) : null;
    if (!c) continue;
    const fit = o.node.fit ?? o.inherited?.fit ?? 'contain';
    const rotate = spinOf(o.node);
    const key = JSON.stringify([c, fit, rotate]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label: String(o.node.image), crop: c, fit, rotate });
  }
  const short = shortNames((curSlide()?.boxes || []).filter((o) => o.node?.image != null).map((o) => String(o.node.image)));
  for (const x of out) x.label = short.get(x.label) || x.label;
  return out;
}

// 同じスライドの、ほかの画像のボックス（layout.yaml に直接書いたもの）
function otherImageBoxes(box) {
  return (curSlide()?.boxes || []).filter((o) => o.path !== box.path && o.kind === 'image' && o.src?.mode === 'direct' && o.node && typeof o.node === 'object' && o.node.image != null);
}

// 較正の線の 1 画素ほどのずれで別の候補に分かれないように、差が 3% までのものは同じとみなす
const SAME_SCALE = 1.03;
// 値 key の差が 3% までのものを 1 つにまとめる（小さい順）
function nearGroups(list, key) {
  const groups = [];
  for (const x of [...list].sort((a, b) => a[key] - b[key])) {
    const g = groups[groups.length - 1];
    if (g && x[key] / g[0][key] <= SAME_SCALE) g.push(x);
    else groups.push([x]);
  }
  return groups;
}
const middleOf = (g) => g[Math.floor((g.length - 1) / 2)];
// 画素数のばらつきは ± で書く（大きく違うときは範囲で書く）
function spreadText(px) {
  const [lo, hi] = [Math.min(...px), Math.max(...px)];
  const mid = middleOf([...px].sort((a, b) => a - b));
  return lo === hi ? `${lo}` : hi / lo > 1.3 ? `${lo}〜${hi}` : `${mid}±${Math.max(hi - mid, mid - lo)}`;
}
const namesText = (name, g) => `（${name}${g.length > 1 ? ` など ${g.length} 個` : ''}）`;
// ページ slide の、較正した画像のスケール（スライドの上で 1 m が何 pt か）の一覧。skip は除く画像のパス。
// 縮尺の差の小さい画像は 1 つにまとめ、真ん中の縮尺の画像を代表にする
function scaleItems(slide, skip) {
  const u = S.layout.unit;
  const short = shortNames(slide.boxes.filter((o) => o.node?.image != null).map((o) => String(o.node.image)));
  const all = [];
  for (const o of slide.boxes) {
    if (o.path === skip || !o.node?.scalebar?.calib) continue;
    const sb = plain(o.node.scalebar);
    const mpp = metersPerPx(sb.calib);
    const e = slide.elements.find((x) => x.type === 'image' && x.path === o.path);
    if (!mpp || !e?.natural?.w) continue;
    const src = String(o.node.image);
    all.push({ ptPerMeter: ((e.rect.w / PER_INCH[u]) * 72) / ((e.crop[2] - e.crop[0]) * e.natural.w) / mpp, mpp, sb, src, name: short.get(src) || src });
  }
  const bar = (x) => (x.sb.len > 0 && unitFactor(x.sb.unit) ? x.sb : x.sb.calib); // バーの長さ（無ければ、較正に使った長さ）
  const pixels = (len, x) => Math.round((len.len * unitFactor(len.unit)) / x.mpp);
  return nearGroups(all, 'ptPerMeter').map((g) => {
    const rep = middleOf(g);
    // 代表の画像のバーの長さが、それぞれの元画像で何 pixels か
    const len = bar(rep);
    return {
      ptPerMeter: rep.ptPerMeter,
      label: `${fmtLen(len.len, len.unit)} = ${spreadText(g.map((x) => pixels(len, x)))} pixels${namesText(rep.name, g)}`,
      title: g.map((x) => `${x.src}：${fmtLen(bar(x).len, bar(x).unit)} = ${pixels(bar(x), x)} pixels`).join('\n'),
    };
  });
}

// トリミング画面のスケールバーに渡すもの：スライドでの 1 画素あたりの大きさ（pt）と、同じスライドのほかのスケールバーの設定
function scalebarCtx(box) {
  const slide = curSlide();
  const e = slide?.elements.find((x) => x.type === 'image' && x.path === box.path);
  const u = S.layout.unit;
  const ptPerNatural = e ? ((e.rect.w / PER_INCH[u]) * 72) / ((e.crop[2] - e.crop[0]) * e.natural.w) : null;
  // 見た目と長さが同じで、較正の差が小さいバーは 1 つにまとめ、真ん中の較正の画像を代表にする（位置と文字の横のずれの違いは問わない。テキスト非表示なら、文字の設定の違いも問わない）
  const looks = new Map();
  for (const o of (slide?.boxes || []).filter((o) => o.path !== box.path && o.node?.scalebar && typeof o.node.scalebar === 'object')) {
    const sb = plain(o.node.scalebar);
    const st = sbStyle(sb);
    const mpp = metersPerPx(sb.calib);
    const key = JSON.stringify([{ ...st, dx: 0, ...(st.hideText ? { size: 0, bold: false, gap: 0 } : {}) }, sb.len, sb.unit, !!mpp]);
    if (!looks.has(key)) looks.set(key, []);
    looks.get(key).push({ sb, st, mpp: mpp || 1, src: String(o.node.image || o.path) });
  }
  const groups = [...looks.values()].flatMap((list) => nearGroups(list, 'mpp'));
  const short = shortNames((slide?.boxes || []).filter((o) => o.node?.image != null).map((o) => String(o.node.image)));
  // 名前には、長さと、候補どうしで違う見た目だけを書く
  const words = groups.map(([{ sb, st }]) => [sb.color === 'white' ? '白' : '黒', st.glow ? `光彩 ${st.glow.size} pt` : '光彩なし', `線 ${st.width} pt`, st.hideText ? 'テキスト非表示' : `文字 ${st.size} pt`, ...(st.hideText ? ['', ''] : [st.bold ? '太字' : '太字なし', `数値–バー間 ${st.gap} pt`])]);
  const differ = [0, 1, 2, 3, 4, 5].filter((k) => new Set(words.map((l) => l[k]).filter(Boolean)).size > 1);
  const barText = (sb) => (sb.len > 0 && sb.unit ? fmtLen(sb.len, sb.unit) : '長さなし');
  const sbPresets = groups.map((g, i) => {
    const rep = middleOf(g);
    const px = g.map((x) => barPx(x.sb)).filter((v) => v > 0).map(Math.round);
    const len = barText(rep.sb) + (px.length ? ` = ${spreadText(px)} pixels` : '');
    return {
      label: [len, ...differ.map((k) => words[i][k]).filter(Boolean)].join('・') + namesText(short.get(rep.src) || rep.src, g),
      title: g.map(({ sb, src }) => `${src}：${barText(sb)}${barPx(sb) ? ` = ${Math.round(barPx(sb))} pixels` : ''}`).join('\n'),
      sb: rep.sb,
    };
  });
  // 較正した、ほかの画像のスケール。このページを先頭に、ほかのページは、較正した画像のあるものだけ
  const scaleRefs = (S.layout.slides || []).map((s, i) => (s.id === slide?.id ? { label: 'このページ', items: scaleItems(s, box.path), here: true } : { label: `${i + 1}ページ`, items: scaleItems(s) }))
    .filter((p) => p.here || p.items.length)
    .sort((a, b) => !!b.here - !!a.here);
  // ほかのページの、同じ場所の画像のバー（位置を合わせる相手。大きさは pt）
  const pt = (v) => (v / PER_INCH[u]) * 72;
  const sbPages = (S.layout.slides || []).map((s, i) => ({ s, label: `${i + 1}ページ` })).filter((x) => x.s.id !== slide?.id).map(({ s, label }) => {
    const p = e && sbPeer(s, e.rect);
    return { label, peer: p ? { w: pt(p.w), h: pt(p.h), x: pt(p.x), y: pt(p.y), len: pt(p.len) } : null };
  });
  return { ptPerNatural, sbPresets, sbPages, scaleRefs };
}
// 画像の名前から、区別に要らない部分を除いた短い名前。{ 名前: 短い名前 }
// 名前を _ で区切り、半分を超える名前に出てくる区切りを除く（拡張子も除く）
function shortNames(list) {
  const base = (x) => String(x).split('/').pop().replace(/\.[^.]+$/, '');
  const names = [...new Set(list.map(base))];
  const count = new Map();
  for (const n of names) for (const t of new Set(n.split('_'))) count.set(t, (count.get(t) || 0) + 1);
  const out = new Map();
  for (const x of list) {
    const n = base(x);
    const keep = n.split('_').filter((t) => names.length < 3 || count.get(t) <= names.length / 2);
    out.set(x, keep.length ? keep.join('_') : n);
  }
  return out;
}

function wrapWhole(text, f) {
  let t = text;
  if (f.italic) t = `<i>${t}</i>`;
  if (f.bold) t = `<b>${t}</b>`;
  return t;
}

// 揃え方（横）と（縦）を 1 行に
function alignRow(box, node, inh, hDflt, vDflt) {
  // ほかの行と同じく、名前の列と入力の列に分ける（入力の左端を揃える）
  return fullRow(pairLine(
    ['揃え方（横）', selectEl(H_OPTS, node.align ?? inh.align ?? hDflt, (v) => edit(box, 'align', v))],
    ['揃え方（縦）', selectEl(V_OPTS, node.valign ?? inh.valign ?? vDflt, (v) => edit(box, 'valign', v))],
  ));
}

// 1 行に 2 つの組（名前・入力欄・単位）を並べる。1 つ目の名前は、ほかの行と同じ名前の列に置き、
// 1 つ目の入力欄は、ほかの行の入力欄と左端をそろえる。2 つ目の名前と入力欄は、同じ行の右半分に置く
function pairLine(a, b) {
  const line = h('span', 'in pair-line');
  const group = (ctl, unit) => {
    const g = h('span', 'pair');
    g.append(ctl);
    if (unit) g.append(h('span', 'pair-unit', unit));
    return g;
  };
  line.append(group(a[1], a[2]), h('label', 'pair-label', b[0]), group(b[1], b[2]));
  line._rowLabel = a[0];
  return line;
}
function fullRow(line) {
  return row(line._rowLabel || '', line);
}

// 文字の下地（text_bg）：付けるか・色・透明度（%）の 1 行
function textBgRows(box, node, edit) {
  const raw = node.text_bg;
  const cur = raw && typeof raw === 'object' ? plain(raw) : raw ? { color: String(raw) } : null;
  const on = !!cur?.color;
  const write = (patch) => {
    const next = { ...(cur || {}), ...patch };
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    return edit(box, 'text_bg', next);
  };
  const chk = document.createElement('input');
  chk.type = 'checkbox';
  chk.checked = on;
  chk.onchange = () => (chk.checked ? write({ color: S.lastTextBg || '#ffff00' }) : edit(box, 'text_bg', undefined));
  const c = document.createElement('input');
  c.type = 'color';
  c.setAttribute('list', refreshColorList());
  c.value = normColor(cur?.color) || S.lastTextBg || '#ffff00';
  c.onchange = () => {
    S.lastTextBg = c.value;
    return write({ color: c.value });
  };
  const t = numEl(on ? Math.round((1 - Number(cur.opacity ?? 1)) * 100) : 0, '', (v) => {
    const x = Math.min(100, Math.max(0, +v || 0));
    return write({ color: cur?.color || c.value, opacity: x ? Math.round((1 - x / 100) * 100) / 100 : undefined });
  }, 5);
  t.className = 'tb-alpha';
  t.disabled = !on;
  return [row('下地', h2(chk, c, h('span', null, '透明度'), t, '%'))];
}

// ---------------------------------------------------------------- 部品

// 「ファイルから選ぶ…」：Finder で画像を選び、layout.yaml と同じフォルダに写してから使う
export function pickBtn(onPicked) {
  const b = btn('ファイルから選択…', async () => {
    const path = await pickImageFile();
    if (!path) return;
    await onPicked(path);
    if (S.pickMsg) status(S.pickMsg); // 描き直しで消えないよう、書き換えの後に出す
  });
  b.className = 'pick-btn';
  return b;
}

export async function pickImageFile() {
  if (!S.source?.writable) {
    status('画像は、フォルダを開いている場合のみ追加できます', true);
    return null;
  }
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/gif,image/svg+xml,image/webp,image/heic,image/heif,.heic,.heif,image/tiff,.tif,.tiff,.yaml,.yml';
  const file = await new Promise((res) => {
    input.onchange = () => res(input.files[0] || null);
    input.addEventListener('cancel', () => res(null));
    input.click();
  });
  if (!file) return null;
  return importImageFile(file);
}

// 画像のファイルを layout.yaml と同じフォルダに写し、そのパスを返す（Finder から選んだもの・ドラッグしてきたもの）
async function importImageFile(file) {
  const name = file.name.replace(/[\\/:*?"<>|]/g, '_');
  const path = name;
  // 同じ名前の画像がフォルダにあれば、上書きする（名前に _1 などを付けた別のファイルは作らない）。
  // 中身も同じなら、書き直さずにそのまま使う
  const existed = await S.source.exists(path);
  if (existed) {
    const old = await S.source.readBlob(path);
    if (old.size === file.size && (await old.arrayBuffer().then((a) => new Uint8Array(a).join())) === (await file.arrayBuffer().then((a) => new Uint8Array(a).join()))) {
      S.pickMsg = ''; // すでにフォルダにある画像なので、知らせることは無い
      return path;
    }
  }
  try {
    await S.source.writeFile(path, file);
  } catch (e) {
    status(`画像をフォルダに追加できません: ${e.message}`, true);
    return null;
  }
  // 上書きした画像は、読み込み直す（古い中身の大きさ・表示を使わない）
  if (existed) {
    const u = S.imageURLs.get(path);
    if (u && u.startsWith('blob:') && CONV_RE.test(path)) URL.revokeObjectURL(u);
    S.imageURLs.delete(path);
    forgetCuts(path);
    S.imageSizes.delete(path);
    S.heicJpegs.delete(path);
    S.graphs.delete(path);
  }
  if (HEIC_RE.test(path)) {
    if (!S.heics.includes(path)) S.heics.push(path);
  } else if (!S.assets.includes(path)) S.assets.push(path);
  S.pickMsg = existed ? `フォルダの画像 ${path} を上書きしました（この画像を使用している他のボックスも変更されます）` : `画像 ${path} をフォルダに追加しました`;
  return path;
}

// ボックスに画像を置く（pairs は image・crop の書き換え）。ボックスの大きさ・分け方は変えない
// （以前は、文字の高さに縮めたテキストのボックスなら下の空きのボックスと 1 つにしていたが、勝手にほかのボックスと
// まとめないため、やめた。大きくしたいときは、境界をドラッグする）
// 画像の無いボックスに置いたあと、画像の上下に余白があれば、そのまま詰める（置いた書き換えと合わせて 1 回として記録する。⌘Z 1 回で両方戻る）。
// すでにある画像を差し替えたときは、ボックスの大きさを変えない。あとからも自動で詰めないよう、image_keep_box を書いておく（「画像の上下の余白を詰める」を押せば外れる）
// 空の画像ボックス（image_box）に入れたときは、ボックスの縦横比を画像に合わせる
export async function setBoxImage(box, pairs) {
  // グループの子に、初めて画像を入れる・トリミングを外して差し替えるとき：親の画像と同じトリミングにする
  const put = box.free && pairs.find(([k, v]) => k === 'image' && v)?.[1];
  if (put && (box.node?.image == null || pairs.some(([k, v]) => k === 'crop' && v === undefined))) {
    const crop = await groupCrop(box, String(put));
    if (crop) pairs = [...pairs.filter(([k]) => k !== 'crop'), ['crop', crop]];
  }
  if (box.node?.image != null && pairs.some(([k, v]) => k === 'image' && v)) return editMany(box, [...pairs, ['image_keep_box', true]]);
  const src = box.free && box.node?.image_box && pairs.find(([k, v]) => k === 'image' && v)?.[1];
  if (src) return editMany(box, [...pairs, ...(await imageBoxSize(box, String(src)))]);
  const r = await editMany(box, pairs);
  if (!pairs.some(([k, v]) => k === 'image' && v)) return r;
  const b = findBox(box.path);
  if (b && b.kind === 'image' && b.src && imageHasGap(b)) {
    S.mergeHist = true;
    try {
      await fitImageBelow(b, true);
    } finally {
      S.mergeHist = false;
    }
  }
  return r;
}

// ドラッグしているものにファイルが入っているか
export function hasFiles(e) {
  return [...(e.dataTransfer?.types || [])].includes('Files');
}

// ドラッグしてきた画像を置ける、マウスの下のボックス（空・文字・画像のボックス。文字のボックスでは文字の裏に置く）
export function imageDropTarget(e) {
  if (S.layer !== 'main') return null;
  const b = leafAt(e);
  return b && b.src && ['empty', 'text', 'image'].includes(b.kind) ? b : null;
}

export async function dropImage(box, files) {
  if (!box) return status(freeOnly() ? 'フリーレイアウトモードでは、画像は、画像ボックスまたはテキストボックス上にドロップしてください' : S.layer === 'main' ? '画像は、空・文字・画像のボックス上にドロップしてください' : '画像のドラッグは、通常の編集画面でのみ使用できます', true);
  const file = files.find((f) => f.type.startsWith('image/') || CONV_RE.test(f.name) || isGraphSrc(f.name));
  if (!file) return status('画像ファイルではありません（png・jpeg・gif・svg・webp・heic・tiff と、graph-app のグラフの YAML に対応）', true);
  if (!S.source?.writable) return status('画像は、フォルダを開いている場合のみ追加できます', true);
  const path = await importImageFile(file);
  if (!path) return;
  const pairs = [['image', path]];
  if ((box.node || {}).crop != null) pairs.push(['crop', undefined]);
  try {
    await setBoxImage(box, pairs);
  } catch (e) {
    return status(`画像を配置できません: ${e.message}`, true);
  }
  // 画像を置いたボックスを選ぶ（続けてトリミング・余白などを変えられるように）
  if (S.layer === 'main' && findBox(box.path)) {
    select(box.path);
    startInline({ focus: false });
  }
  status(S.pickMsg || `画像 ${path} を配置しました`);
}

// プレビューの外に落としたファイルを、ブラウザがそのまま開いて編集中の画面から離れないようにする
window.addEventListener('dragover', (e) => hasFiles(e) && e.preventDefault());
window.addEventListener('drop', (e) => hasFiles(e) && e.preventDefault());


// 背景の欄。値は "#RRGGBB"（色）か { image, mode: stretch | cover, color }
// 画像の背景は、既定では縦横比を変えてボックスいっぱいに広げる
const BG_OPTS = [['', 'なし'], ['color', '色'], ['image', '画像']];
const BG_MODE_OPTS = [['stretch', '引き伸ばし（縦横比を変更）'], ['cover', 'ボックス全体に表示（はみ出し部分を切り取り）']];
// opts.rect：背景を敷く枠（トリミングの画面で、枠の縦横比に合わせるため）
function bgRows(cur, write, opts = {}) {
  const kind = !cur ? '' : typeof cur !== 'object' ? 'color' : cur.image ? 'image' : cur.color ? 'color' : '';
  const rows = [
    row('背景', selectEl(BG_OPTS, kind, (v) => {
      if (v === '') return write(undefined);
      if (v === 'color') return write(typeof cur === 'string' ? cur : cur?.color || '#ffffff');
      const keep = typeof cur === 'object' && cur ? cur : {};
      const image = (typeof cur === 'object' && cur?.image) || S.assets[0];
      if (image) return write({ ...keep, image });
      pickImageFile().then((path) => (path ? write({ ...keep, image: path }) : renderProps()));
    })),
  ];
  if (kind === 'color') rows.push(row('色', colorEl(typeof cur === 'string' ? cur : cur.color, (v) => write(v || undefined))));
  if (kind === 'image') {
    const opts = imageOpts(cur.image);
    rows.push(row('画像', h2(selectEl(opts, cur.image, (v) => withImage(v, (p) => write({ ...cur, image: p }))), pickBtn((path) => write({ ...cur, image: path })))));
    rows.push(row('表示方法', selectEl(BG_MODE_OPTS, cur.mode === 'cover' ? 'cover' : 'stretch', (v) => {
      const { mode: _m, tile: _t, ...rest } = cur;
      write(v === 'cover' ? { ...rest, mode: v } : rest);
    })));
    // トリミング：画像のボックスと同じく、残す範囲の左端・上端・右端・下端（元画像に対する割合）
    const base = plain(cur);
    const crop = Array.isArray(base.crop) && base.crop.length === 4 ? base.crop : [0, 0, 1, 1];
    const setCrop = (c) => {
      const { crop: _c, ...rest } = base;
      return write(c ? { ...rest, crop: c } : rest);
    };
    const acts = h('div', 'actions');
    acts.append(btn('トリミング…', async () => {
      const nat = S.imageSizes.get(String(base.image));
      if (!nat) return status(`画像を読み込めません：${S.imageErrors.get(String(base.image)) || '原因不明'}`, true);
      const r = opts.rect;
      const result = await openCrop({
        src: String(base.image),
        url: S.imageURLs.get(String(base.image)),
        natural: nat,
        crop,
        cellAspect: r && r.h > 0 ? r.w / r.h : nat.w / nat.h,
        fit: base.mode === 'cover' ? 'cover' : 'stretch',
        fitOpts: BG_MODE_OPTS,
      });
      if (!result) return;
      const curFit = base.mode === 'cover' ? 'cover' : 'stretch';
      const { crop: _c, ...keep } = base;
      let next = keep;
      if (result.fit !== curFit) {
        const { mode: _m, tile: _t, ...rest } = keep;
        next = result.fit === 'cover' ? { ...rest, mode: 'cover' } : rest;
      }
      return write(result.crop === 'clear' ? next : { ...next, crop: result.crop });
    }));
    if (base.crop) acts.append(btn('トリミングを解除', () => setCrop(null)));
    rows.push(acts);
  }
  return rows;
}

