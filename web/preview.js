// プレビュー描画・マウスイベント・選択/ホバー表示・座標変換
import { lineNext } from './last-style.js';
import { installZoomPop } from './zoom-pop.js';
import { installFreeType, syncFreeType, fixFreeType, freeTypeBusy } from './free-type.js';
import { renderHTML } from '../src/core/html.js';
import { imagePadding, parseBox } from '../src/core/units.js';
import { isGraphSrc } from './graph.js';
import { setProp, getJS } from './edit.js';
import { sbRelXY } from '../src/core/scalebar.js';
import { $, S, selectEl, status, curSlide, h, flushHeldCommits, findBox, freeOnly, realSlide, isPageFree } from './state.js';
import { markGraphBusy } from './loader.js';
import { textNeed, fitTextBelow, growDown, freeFitSize, freeFitPairs, fitImageBelow, imageHasGap, pruneThinEmpty } from './autofit.js';
import { setTool, oldMax, resizeKind, resizePlan, flattenForSel, splitEdgeAt, linkedEdges, onFreeEdge, isFreeText, curveClick, lineTarget, snapToEdges, rotHandleAt, vertexAt, groupParentOf, evenPlanOf, groupChildrenOf, showGhost, railGuides, curvePoint, lineEndCursor, edgeDelta, edgeGuide, lineDir, lineCut, lineBoxes, lineGuide, rotatedPts, resizeFactor, resizedRect, pxToUnit, slidePlan, slideWhyNot, evenMovesFor, childRail, isEmptyGroupText, clampFree, railDelta, straightEnd, arrowEl, movedPts, applyResize, applySlide, moveSplitEdges, splitAtLines, addFree, moveFree, writeEven, moveFreeGroup, groupMultiSelect, measureOverflow, rotHandle, freeAt } from './canvas-ops.js';
import { closeSplitGrid, fileChanged, within, rowSwapPlan, rowDropTarget, edit, round2, swapRows, editMany, canRemove } from './history-split.js';
import { renderProps, hasFiles, imageDropTarget, dropImage, sizeCtrl, snapCoverHeights, commonAncestor, selectionUnit } from './props.js';
import { offsetsIn, caretInScript, finishInline, positionSupport, edFocused, isArmed, armInline, startInline, placeCaret, releaseFit, syncSupport } from './inline-support.js';
import { positionAlignBar, markImageSlack, syncAlignBar, passAlignBar } from './align.js';
import { edgeScale, edgeFactor, scaledRect, applyScale, scalePlan, stuckMsg } from './scale-sel.js';
import { installMarkEdit, drawMarkSel } from './mark-ui.js';
import { installSbEdit, sbWriteFiles, drawSbSel } from './scalebar-ui.js';
import { refreshAutoBlocks, blockRoots, pickAt, bgHoverAt, blocksLeaves, blockLeafPaths, switchBgHost, bgOwnerOf, bgHostOf, hasOwnBg } from './layers-export.js';
import { installObjSel, isMixSel, alignBaseKey } from './objsel.js';
import { drawCopyMark } from './copy-mark.js';
import { isShape, shapeTool, drawnShape, ghostShape, addShape, onHead, shapeZoneAt, shapeCursor, startShape, moveShape, commitShape, drawShapeHandles } from './shape.js';
import { axisAt, hoverAxis, axisDrag, moveAxis, showAxisLines, applyAxis } from './graph-axis.js';
import { isImageBox, imageBoxSpot, pickIntoBox, placeImageBox } from './free-layout.js';
import { dblFromLast, onGlyph, openImageCrop, onKey, syncDupBtn } from './app.js';

export function renderSlideTabs() {
  const el = $('#slide-tabs');
  el.innerHTML = '';
  const slides = S.layout?.slides || [];
  if (!slides.length) return;
  const sel = selectEl([...slides.map((s, i) => [s.id, `${i + 1}ページ`]), ['__add', '＋ 新規ページを追加'], ['__dup', '＋ このページを複製して追加'], ...(slides.length > 1 ? [['__del', '－ このページを削除']] : [])], S.slideId, (v) => {
    if (v === '__add' || v === '__dup' || v === '__del') {
      sel.value = S.slideId;
      return v === '__del' ? deleteSlide() : addSlide(v === '__dup');
    }
    showPage(v);
  });
  sel.className = 'page-select';
  el.append(sel);
}
// ページを開く。縮尺と、見ている位置はそのまま
function showPage(id) {
  S.slideId = id;
  S.bgEdit = null;
  if (S.layer === 'block') refreshAutoBlocks();
  setSel([]);
  renderPreview();
  renderProps();
}
// いまのページから d だけ先（負なら前）のページの id。無ければ null
export function pageBeside(d) {
  const slides = S.layout?.slides || [];
  const i = slides.findIndex((s) => s.id === S.slideId);
  return (i >= 0 && slides[i + d]?.id) || null;
}
export function stepPage(d) {
  const id = pageBeside(d);
  if (id) openPage(id);
}
// 図の上のボタンや一覧から、ページを開く
export function openPage(id) {
  // 設定欄に入力の途中なら、いまのページに書き込んでから移る
  const ae = document.activeElement;
  if (ae && ae !== document.body && ae !== $('#frame')) ae.blur();
  showPage(id);
  const sel = $('.page-select');
  if (sel) sel.value = id;
}

// ページを足す（dup：いまのページを複製する。でなければ、何も無いページ）。いまのページのすぐ後ろに入れて、そのページを開く
function addSlide(dup) {
  const doc = S.files['layout.yaml']?.doc;
  const list = getJS(doc, ['slides']);
  if (!Array.isArray(list)) return status('layout.yaml に slides がありません', true);
  const ids = new Set(list.map((x) => String(x?.id)));
  let n = list.length + 1;
  while (ids.has(`s${n}`)) n++;
  const id = `s${n}`;
  const i = list.findIndex((x) => String(x?.id) === S.slideId);
  const at = i < 0 ? list.length : i + 1;
  const src = i >= 0 ? JSON.parse(JSON.stringify(list[i])) : null;
  const slide = dup && src ? { ...src, id } : { id, root: {} };
  doc.getIn(['slides']).items.splice(at, 0, doc.createNode(slide));
  S.slideId = id;
  setSel([]);
  return fileChanged('layout.yaml').then(() => status(`${at + 1}ページ目に${dup ? '複製したページ' : '新規ページ'}を追加しました（⌘Z で元に戻せます）`));
}

// いまのページを消す
const deleteSlide = () => deletePages([S.slideId]);
// ページをまとめて消す（すべてのページは消さない）。いまのページが残るならそのまま、消えるなら、その前の残ったページ（無ければ後ろ）を開く。消したら true
export async function deletePages(ids) {
  // 設定欄に入力の途中なら、書き込んでから消す
  const ae = document.activeElement;
  if (ae && ae !== document.body && ae !== $('#frame')) ae.blur();
  const doc = S.files['layout.yaml']?.doc;
  const idsOf = () => (getJS(S.files['layout.yaml']?.doc, ['slides']) || []).map((x) => String(x?.id));
  if (!Array.isArray(getJS(doc, ['slides']))) return status('layout.yaml に slides がありません', true);
  const all = idsOf();
  const nums = all.flatMap((id, i) => (ids.includes(id) ? [i + 1] : []));
  if (!nums.length || nums.length < ids.length) return status('layout.yaml の slides にないページは削除できません', true);
  if (nums.length >= all.length) return status(all.length === 1 ? '最後の 1 ページは削除できません' : 'すべてのページは削除できません', true);
  const what = nums.length === 1 ? `${nums[0]}ページ目` : `${nums.length}ページ（${nums.join('、')}ページ目）`;
  if (!confirm(`${what}を削除しますか？（⌘Z で元に戻せます）`)) return;
  setSel([]); // 書いている途中の文字は、ページがあるうちに書き込む
  const now = idsOf();
  const cur = now.indexOf(S.slideId);
  if (ids.includes(S.slideId)) {
    S.slideId = now.slice(0, cur).reverse().find((id) => !ids.includes(id)) || now.slice(cur).find((id) => !ids.includes(id));
    S.bgEdit = null;
  }
  const items = S.files['layout.yaml'].doc.getIn(['slides']).items;
  for (let i = now.length - 1; i >= 0; i--) if (ids.includes(now[i])) items.splice(i, 1);
  await fileChanged('layout.yaml');
  status(`${nums.length === 1 ? `${nums[0]}ページ目` : `${nums.length}ページ`}を削除しました（⌘Z で元に戻せます）`);
  return true;
}

const FRAME_CSS = `
.graph-busy::after { content: ''; position: absolute; inset: 0; pointer-events: none; z-index: 5;
  background: linear-gradient(90deg, #1a73e8 50%, transparent 0) repeat-x, linear-gradient(90deg, #1a73e8 50%, transparent 0) repeat-x,
    linear-gradient(0deg, #1a73e8 50%, transparent 0) repeat-y, linear-gradient(0deg, #1a73e8 50%, transparent 0) repeat-y;
  background-size: 12px 2px, 12px 2px, 2px 12px, 2px 12px;
  background-position: 0 0, 0 100%, 0 0, 100% 0;
  animation: graph-busy .5s linear infinite; }
@keyframes graph-busy { to { background-position: 12px 0, -12px 100%, 0 -12px, 100% 12px; } }
html { background: #dfe3e8; }
.ied { outline: none; cursor: text; }
.ied.vert { cursor: vertical-text; }
.ied.armed { caret-color: transparent; }
.txt { cursor: default; }
body.hov-edge, body.hov-edge * { cursor: move !important; }
body.axis-l, body.axis-l * { cursor: ew-resize !important; }
body.axis-b, body.axis-b * { cursor: ns-resize !important; }
.axh { position: absolute; pointer-events: none; z-index: 12; box-sizing: border-box; background: rgba(234, 88, 12, .14); }
.axh.no { background: rgba(107, 114, 128, .14); }
body.axis-no, body.axis-no * { cursor: not-allowed !important; }
.axl { position: absolute; left: 0; top: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; z-index: 14; animation: axl .8s ease-in-out infinite alternate; }
.axl line { stroke: #2563eb; stroke-width: var(--w); }
.axl line.mine { stroke: #ea580c; stroke-width: calc(var(--w) * 1.5); }
@keyframes axl { from { opacity: 1; } to { opacity: .25; } }
body.hov-text, body.hov-text * { cursor: text !important; }
body.hov-text.hov-vert, body.hov-text.hov-vert * { cursor: vertical-text !important; }
body.shp-c, body.shp-c * { cursor: var(--shp-c) !important; }
body.tool-on, body.tool-on * { cursor: crosshair !important; caret-color: transparent !important; }
body.tool-on .ftype, body.tool-on .ftype * { caret-color: auto !important; }
.ftype { z-index: 8; pointer-events: none; }
.ftype.on { pointer-events: auto; cursor: text; }
.ftype > div { outline: none; width: max-content; min-width: 2px; }
.ftype .pa + .pa { margin-top: var(--ps); }
body.bgedit .txt, body.bgedit .img:not(.bg) { opacity: .25; }
body { background: transparent !important; overflow: auto; margin: 0; }
.zoom-space { position: absolute; left: 0; top: 0; pointer-events: none; }
section.slide { position: absolute; left: 0; top: 0; box-shadow: 0 1px 6px rgba(0,0,0,.25); }
.sel, .drop, .hov, .grab { position: absolute; pointer-events: none; display: none; }
.hov { z-index: 9; }
.gempty { position: absolute; pointer-events: none; z-index: 7; background: rgba(37, 99, 235, .12); }
.sel { z-index: 10; }
.grpsel { position: absolute; pointer-events: none; display: none; z-index: 9; }
.rotk { position: absolute; pointer-events: none; display: none; z-index: 13; }
.rotk-bar { position: absolute; left: 50%; background: rgba(37, 99, 235, .8); transform: translateX(-50%); }
.rotk-knob { position: absolute; left: 50%; transform: translateX(-50%); border-radius: 50%; background: #fff; border-style: solid; border-color: #2563eb; pointer-events: auto; cursor: grab; }
.drop { z-index: 11; }
.grab { z-index: 12; }
.ants { position: absolute; left: 0; top: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; z-index: 14; }
.ants path { fill: none; stroke-width: var(--w); }
.ants .base { stroke: rgba(255, 255, 255, .85); }
.ants .run { stroke: var(--c); stroke-dasharray: var(--dash) var(--gap); animation: ants .5s linear infinite; }
@keyframes ants { to { stroke-dashoffset: var(--run); } }
.rsz { position: absolute; display: none; z-index: 13; background: #fff; border-style: solid; border-color: #2563eb; box-sizing: border-box; cursor: nwse-resize; }
`;

export function renderPreview() {
  const frame = $('#frame');
  const slide = curSlide();
  if (!slide) {
    frame.srcdoc = '';
    return;
  }
  const html = renderHTML(S.layout, {
    slides: [slide.id],
    outline: S.outline || S.layer !== 'main',
    outlineBoxes: S.layer === 'bg' ? curSlide().boxes : S.layer === 'block' ? blockRoots() : undefined,
    srcURL: (src) => S.imageURLs.get(src) || '',
  }).replace('</style>', `${FRAME_CSS}${keepViewCSS(frame)}</style>`).replace('</body>', `${keepScrollJS()}</body>`);
  // プレビューに直接書いていたら、カーソルの位置を覚えておき、描き直したあとに戻す
  if (S.inline) {
    const ed = S.inline.ed;
    // カーソルが上付き・下付きの中にあったかも覚える（描き直したあと、文字数だけで戻すと、外にいたのに中に戻ることがある）
    S.inlineRestore = { path: S.inline.path, pos: isArmed(ed) ? null : offsetsIn(ed), focus: edFocused(), inScript: caretInScript(ed) };
    S.support?.ctl.detach();
    S.inline = null;
  }
  // プレビューを描き直すあいだ、キー操作（⌘Z など）がどこにも届かなくならないように、プレビューにあったカーソルをアプリに戻す
  // （プレビューに直接書いていたときは外さない。描き直したあと、書く欄にカーソルを戻す）
  if (document.activeElement === frame && !S.inlineRestore?.focus) {
    frame.blur();
    window.focus();
    S.refocusFrame = true; // 描き直したあと、キーの入力をプレビューに戻す
  }
  showShield(frame);
  // 新しいプレビューは、見えない 2 枚目の枠で作り、画像まで読み込み終わってから今の枠と差し替える。
  // （同じ枠で作り直すと、読み込み途中の一瞬、画像や選んだ枠の線が消えた状態が映り、操作のたびにちらつく）
  S.nextFrame?.remove();
  const next = document.createElement('iframe');
  next.title = frame.title;
  next.className = 'frame-next';
  S.nextFrame = next;
  next.onload = async () => {
    const d = next.contentDocument;
    const imgs = d ? [...d.images] : [];
    await Promise.race([Promise.all(imgs.map((i) => i.decode().catch(() => {}))), new Promise((r) => setTimeout(r, 1500))]);
    while (freeTypeBusy()) await new Promise((r) => setTimeout(r, 50)); // 日本語の変換中は、確定するまで差し替えない
    if (S.nextFrame !== next) return; // その間に、もっと新しい描き直しが始まった
    S.nextFrame = null;
    const old = $('#frame');
    if (old && old !== next) {
      // 描き直しが始まったあとに、今のプレビューへキーの入力が向いた（置いたばかりのテキストボックスを選んだなど）とき：
      // 向いたまま消すと、入力がどこにも届かなくなるので、新しいプレビューに引き継ぐ
      if (document.activeElement === old) {
        old.blur();
        window.focus();
        S.refocusFrame = true;
      }
      old.remove();
    }
    next.className = '';
    next.id = 'frame';
    setupFrame();
  };
  next.srcdoc = html;
  frame.after(next);
}

// 描き直したプレビューを、最初に映る瞬間から、描き直す前と同じ拡大・位置・スクロールで出す。
// （付けないと、読み込み終わって setupFrame・applyView が付けるまでの一瞬、拡大なし・左上寄せで映り、
// 矢印キーで動かすたびに画面がちらつく）
function keepViewCSS(frame) {
  const v = S.view;
  if (!v) return '';
  const sp = frame.contentDocument?.querySelector('.zoom-space');
  const w = sp ? sp.offsetWidth : 0;
  const hh = sp ? sp.offsetHeight : 0;
  return `\nsection.slide { transform-origin: 0 0; transform: translate(${v.offX}px, ${v.offY}px) scale(${v.s}); }\nbody { min-width: ${w}px; min-height: ${hh}px; }\n`;
}
function keepScrollJS() {
  const x = S.scroll?.x || 0;
  const y = S.scroll?.y || 0;
  return x || y ? `<script>scrollTo(${x}, ${y})</script>` : '';
}

// プレビューを作り直しているあいだのクリックは、どこにも届かずに捨てられる。
// ダブルクリックの 2 回目がそこに当たっても受けられるように、透明な覆いを置く（作り直したら外す）
let shieldTimer = null;
function showShield(frame) {
  let sh = $('#frame-shield');
  if (!sh) {
    sh = h('div');
    sh.id = 'frame-shield';
    Object.assign(sh.style, { position: 'fixed', zIndex: 40, background: 'transparent' });
    sh.addEventListener('mousedown', (e) => {
      e.preventDefault();
      if (dblFromLast(e)) hideShield();
    });
    document.body.append(sh);
  }
  const r = frame.getBoundingClientRect();
  Object.assign(sh.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, display: 'block' });
  clearTimeout(shieldTimer);
  shieldTimer = setTimeout(hideShield, 3000);
}
function hideShield() {
  clearTimeout(shieldTimer);
  const sh = $('#frame-shield');
  if (sh) sh.style.display = 'none';
}

// このボックスだけを選んでいるか
// 選んだ画像ボックスの中で、文字の上でも、書いている途中でもない所か（つかんで動かす所。文字は、文字の上を押すか、そのまま打って書く）
const imageGrab = (b, e) => isImageBox(b) && !(S.inline?.path === b.path && (edFocused() || onGlyph(S.inline.ed, e)));
const soleSel = (b) => (S.sel || []).length === 1 && S.selected === b.path;
// 選択。1 つならその枠の設定、2 つ以上なら比率と背景を出す
export function setSel(paths) {
  if (freeOnly()) paths = paths.filter((p) => !findBox(p) || isPageFree(findBox(p))); // フリーレイアウトモードでは、固定ボックスを選ばない
  // スケールバーといっしょに選んでいるときは、「1 つだけ選んだ」状態にしない
  const one = paths.length === 1 && !(S.sbSel || []).length;
  if (S.inline && !(one && paths[0] === S.inline.path)) finishInline();
  if (paths.length) S.mkSel = null; // 画像上の四角は、ボックスと同時には選ばない
  S.sel = paths;
  S.selected = one ? paths[0] : null;
  if (S.importFor && S.importFor !== S.selected) S.importFor = null;
}

export function select(path) {
  if (path) S.sbSel = [];
  S.mkSel = null;
  setSel(path ? [path] : []);
  applyView();
  renderProps();
}

export function setZoom(z) {
  S.zoom = z;
  $('#zoom').value = String(Math.round(z * 100));
  $('#zoom-val').textContent = `${Math.round(z * 100)}%`;
}

// 図の倍率を f 倍にする（100〜800%）。at（プレビューの中の位置）の下の点を動かさない。
// at.c（図の上の点）を渡せば、その点を at の位置に置く（続けて拡大・縮小しても、中心がずれていかない）
export function zoomBy(f, at) {
  const z0 = S.zoom || 1;
  const z = Math.max(1, Math.min(8, z0 * f));
  if (z === z0) return;
  S.extraSpace = null;
  S.zoomAt = at;
  setZoom(z);
  applyView();
}
// ⌘＋・⌘−（Windows では Ctrl）：ブラウザのページ全体の拡大の代わりに、図を拡大・縮小する（マウスが図の上に無ければ、プレビューの真ん中を中心に）。
// option＋ホイールをこのキーに変えるソフト（BetterTouchTool など）を使っていても、図が拡大・縮小する。
// トリミングなどの画面を開いているあいだは、何もしない（ページ全体も拡大しない）。⌘0 はブラウザのまま
export function onZoomKey(e) {
  if (!(e.metaKey || e.ctrlKey)) return;
  const up = ['+', '='].includes(e.key) || ['Equal', 'NumpadAdd'].includes(e.code);
  const down = ['-', '_'].includes(e.key) || ['Minus', 'NumpadSubtract'].includes(e.code);
  if (!up && !down) return;
  e.preventDefault();
  e.stopPropagation();
  if (document.querySelector('dialog[open]')) return;
  const frame = $('#frame');
  zoomBy(up ? 1.15 : 1 / 1.15, S.mouseAt || { x: frame.clientWidth / 2, y: frame.clientHeight / 2 });
}

function setupFrame() {
  hideShield();
  markGraphBusy();
  const frame = $('#frame');
  const doc = frame.contentDocument;
  const sec = doc?.querySelector('section.slide');
  if (!sec) return;
  sec.style.transform = 'none';
  doc.body.classList.toggle('bgedit', S.layer === 'bg');
  if (S.tool) doc.body.style.cursor = 'crosshair';
  doc.body.classList.toggle('tool-on', !!S.tool);
  S.ppu = sec.getBoundingClientRect().width / S.layout.width; // キャンバスの単位あたりの px
  for (const cls of ['hov', 'sel', 'grpsel', 'drop', 'grab', 'rsz', 'rotk']) {
    const d = doc.createElement('div');
    d.className = cls;
    sec.append(d);
  }
  // 画像ボックスの、ほかの 3 つの角のつまみ（右下は上の .rsz）
  for (const c of ['nw', 'ne', 'sw']) {
    const d = doc.createElement('div');
    d.className = 'rsz rszc';
    d.dataset.c = c;
    d.style.cursor = c === 'nw' ? 'nwse-resize' : 'nesw-resize';
    sec.append(d);
  }
  // 拡大したときにスクロールできる広さを作る
  const space = doc.createElement('div');
  space.className = 'zoom-space';
  doc.body.append(space);
  // 書き換えて描き直しても、見ていた位置を保つ
  doc.defaultView.addEventListener('scroll', () => {
    S.scroll = { x: doc.defaultView.scrollX, y: doc.defaultView.scrollY };
    positionSupport();
    positionAlignBar();
  });
  // option（Alt）を押しながらホイール。macOS の「ナチュラルなスクロール」（既定）では、ホイールを下に回すと deltaY は負になる：下で拡大、上で縮小
  doc.addEventListener('wheel', (e) => {
    if (!e.altKey || !e.deltaY) return;
    e.preventDefault();
    const px = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 100 : 1);
    zoomBy(Math.exp(-Math.max(-120, Math.min(120, px)) * 0.0015), { x: e.clientX, y: e.clientY });
  }, { passive: false });
  doc.addEventListener('keydown', onZoomKey, true);
  installZoomPop(doc);
  installFreeType(doc);
  doc.addEventListener('mousemove', (e) => (S.mouseAt = { x: e.clientX, y: e.clientY }), true);
  doc.documentElement.addEventListener('mouseleave', () => (S.mouseAt = null));
  // クリックで 1 つ選ぶ。ドラッグで、長方形になるように複数選ぶ。
  // ⌘（cmd。Windows では Ctrl）を押しながらドラッグすると、離した先のボックスと中身を入れ替える
  let drag = null;
  let dragged = false;
  let downInEd = false; // 書いている文字の中で押した（文字をドラッグで選んでいる）
  let downEdge = ''; // 押した所が、テキストボックスの十字のカーソルの所か：縁なら 'edge'、内側なら 'in'、違えば空
  // 分割のマス目と、書式パネルの中のメニューは、プレビューのどこを押しても閉じる
  // （プレビューは iframe なので、中で押したことは、それぞれの「外側を押したら閉じる」処理に届かない）
  doc.addEventListener('mousedown', () => {
    closeSplitGrid();
    for (const m of document.querySelectorAll('.rich-menu:not([hidden])')) m.hidden = true;
  }, true);
  installObjSel(doc);
  installSbEdit(doc);
  installMarkEdit(doc);
  doc.addEventListener('mousedown', (e) => {
    downInEd = false;
    downEdge = '';
    // 設定欄の入力欄にカーソルが残っていると、⌘Z がその欄の「元に戻す」になり、ボックスの操作が戻らない。プレビューを押したら外す
    const ae = document.activeElement;
    if (ae && ae !== document.body && ae !== frame) {
      // 欄を離れたときの書き込みは、このクリックが終わってから（mouseup の後）にする
      S.holdCommit = true;
      S.heldCommits = S.heldCommits || [];
      clearTimeout(S.holdTimer);
      S.holdTimer = setTimeout(flushHeldCommits, 1500);
      ae.blur();
    }
    if (e.button !== 0) return;
    // 右下のつまみ：拡大・縮小。つまみは選んだ範囲の右下の角（分割の境界の上）にあるので、境界より先に調べる
    if (e.target.classList?.contains('rsz')) {
      e.preventDefault();
      const r0 = selectionViewRect();
      const kind = resizeKind();
      if (!r0 || !kind) return;
      const d0 = { resize: { kind, r0, plans: null, corner: e.target.dataset.c }, p0: canvasPoint(e), x: e.clientX, y: e.clientY, moving: false };
      drag = d0;
      if (kind === 'split') {
        const mk = () => {
          d0.resize.plans = { cols: resizePlan(S.sel, 'cols'), rows: resizePlan(S.sel, 'rows') };
          d0.resize.grow = scalePlan(S.sel, { side: 'auto', give: 'end' }, { side: 'auto', give: 'end' }, { side: 'after', give: 'end' });
        };
        mk();
        // 広げられる空きが入れ子の中にあるときは、同じ向きの分割をまとめてから計り直す
        if (!(d0.resize.grow?.fmax > 1.001) && (!(d0.resize.plans.cols?.fmax > 1) || !(d0.resize.plans.rows?.fmax > 1))) {
          d0.resize.pending = true;
          S.carryDrag = d0;
          const dirs = ['cols', 'rows'].filter((k) => !(d0.resize.plans[k]?.fmax > 1));
          flattenForSel(S.sel, dirs).then((ns) => {
            if (ns) {
              d0.resize.r0 = selectionViewRect() || d0.resize.r0;
              mk();
            }
            d0.resize.pending = false;
          });
        }
      }
      return;
    }
    // 回転のつまみ（テキストボックスの T 字・線の上の丸）は、背後の分割の境界より先に調べる
    if (!S.tool && e.target.classList?.contains('rotk-knob')) {
      const bx = S.selected ? findBox(S.selected) : null;
      if (bx) {
        e.preventDefault();
        const C = { x: bx.rect.x + bx.rect.w / 2, y: bx.rect.y + bx.rect.h / 2 };
        const p = canvasPoint(e);
        drag = { spin: { box: bx, C, a0: Math.atan2(p.y - C.y, p.x - C.x), rot0: bx.rotate || 0, deg: bx.rotate || 0 }, x: e.clientX, y: e.clientY, moving: false };
        doc.body.style.cursor = 'grabbing';
        return;
      }
    }
    // 選んだ図形（ブロック矢印・四角）のつまみと、内側（動かす）
    const sz = shapeZoneAt(e);
    if (sz) {
      e.preventDefault();
      if (sz.zone !== 'move') {
        drag = { shape: startShape(sz, e), x: e.clientX, y: e.clientY, moving: false };
        return;
      }
      const d0 = { box: sz.box, head: sz.head, free: { end: null }, kids: [], p0: canvasPoint(e), x: e.clientX, y: e.clientY, moving: false };
      d0.hold = setTimeout(() => drag === d0 && grabOn(d0), 200);
      drag = d0;
      return;
    }
    if (!S.tool) {
      const rot0 = rotHandleAt(e);
      if (rot0) {
        e.preventDefault();
        drag = { rotate: rot0, x: e.clientX, y: e.clientY, moving: false };
        doc.body.style.cursor = 'grabbing';
        return;
      }
    }
    // 分割の境界（並びのいちばん下・右の縁も）の上で押したら、境界を動かす。
    // 書いているボックスの縁でも動かせるよう、文字の選択より先に調べる（矢印のカーソルが出ているのに動かない、を無くす）
    if (!S.tool) {
      const edge0 = splitEdgeAt(e);
      if (edge0) {
        e.preventDefault();
        const edges = linkedEdges(edge0);
        drag = { edge: edge0, edges, scale: edgeScale(edges), x: e.clientX, y: e.clientY, moving: false };
        return;
      }
    }
    // テキストボックスの縁：書いている途中でも書くのをやめて、ボックスを選ぶ・動かす（下のふつうのボックスの操作へ）
    const fb = !S.tool && S.layer === 'main' ? pickAt(e) : null;
    // 移動の矢印（十字）のカーソルが出ている所を押したら、いつも縁と同じ扱いにする（選ぶ・動かすだけで、文字のカーソルは出さない）。
    // クリックで選んだ直後、マウスを動かしていないあいだも、カーソルは十字のまま
    const edgeHit = isFreeText(fb) && (onFreeEdge(fb, e) || imageGrab(fb, e) || doc.body.classList.contains('hov-edge'));
    downEdge = !edgeHit ? '' : onFreeEdge(fb, e) ? 'edge' : 'in';
    if (edgeHit && edFocused() && S.inline?.path === fb.path) S.inline.ed.blur();
    // 選んでいるテキストボックスの内側（縁でない所）：押した位置に文字のカーソルを出す（⌘ を押していれば複数選び）。
    // まだ選んでいなければ、下のふつうのボックスの操作へ（クリックで選ぶ・ドラッグで動かす）
    // 分割の中のボックスも、選んであれば、文字の上は同じ扱いにする（文字の無い所は、下の複数選び・動かす操作へ）
    const onText = fb && !fb.free && S.inline?.path === fb.path && onGlyph(S.inline.ed, e);
    if (fb && !edgeHit && (isFreeText(fb) || onText) && soleSel(fb) && !(e.metaKey || e.ctrlKey || e.shiftKey) && !(edFocused() && S.inline?.path === fb.path)) {
      startInline({ point: { x: e.clientX, y: e.clientY } });
      // 文字の欄の中を押したときは、ブラウザの動きを止めない（そのままドラッグすると、押した所から文字を選べる）
      if (!S.inline?.ed.contains(e.target)) e.preventDefault();
      downInEd = true;
      return;
    }
    // カーソルを出して書いているときに、その文字の中を押したら、ふつうの文字の選択（ドラッグで範囲を選ぶ）にする。
    // 選んだだけ（カーソルを出していない）のときは、ボックスの操作（動かす・選ぶ）にする
    if (!edgeHit && S.inline && S.inline.ed.contains(e.target) && edFocused()) {
      downInEd = true;
      return;
    }
    // 書いているボックスの、文字の外（余白など）を押しても、書くのをやめない（別のボックスを選ぶまで書き続ける）
    if (!edgeHit && edFocused() && S.layer === 'main' && pickAt(e)?.path === S.inline.path) {
      e.preventDefault();
      downInEd = true;
      return;
    }
    // 線を置く道具は、ドラッグした向きに置く。テキストボックスは、押した位置から文字を打つ（ドラッグしても同じ）
    if (S.tool && S.layer === 'main') {
      e.preventDefault();
      // 曲線：クリックするたびに点を足す。ダブルクリックで確定
      if (S.tool === 'arrow' && S.lineKind === 'curve') return curveClick(canvasPoint(e), e.shiftKey, e.detail >= 2);
      drag = { draw: S.tool, p0: canvasPoint(e), x: e.clientX, y: e.clientY, moving: false };
      if (S.tool === 'text') return fixFreeType(drag.p0);
      if (S.tool === 'image') return showImageSpot(drag.p0);
      if (S.tool === 'line') {
        drag.box = lineTarget(e);
        drag.p0 = canvasPoint(e);
      }
      return;
    }
    // グラフの縦軸・横軸の部分：ドラッグで軸の位置を動かす。押したまま少し待つと、そろえている線を出す（押しただけなら、ふつうのクリック）
    const ax = axisAt(e);
    // 固定したグラフの軸：ドラッグしても動かさない
    if (ax?.fixed) {
      e.preventDefault();
      drag = { axisFixed: true, x: e.clientX, y: e.clientY, moving: false };
      return;
    }
    const ad = ax && axisDrag(ax);
    if (ad) {
      e.preventDefault();
      const d0 = { axis: ad, p0: canvasPoint(e), x: e.clientX, y: e.clientY, moving: false };
      d0.hold = setTimeout(() => {
        if (drag !== d0) return;
        d0.held = true;
        showAxisLines(ad);
      }, 250);
      drag = d0;
      return;
    }
    // 背景では、いま開いている背景の枠だけをドラッグで選ぶ（別のボックスはクリックで開く）
    const b = S.layer === 'bg' ? leafAt(e) : pickAt(e);
    if (!b) return;
    e.preventDefault();
    drag = { box: b, x: e.clientX, y: e.clientY, moving: false, swap: e.metaKey || e.ctrlKey };
    // 自由な位置の要素は、ドラッグで動かす（選んだ矢印の端なら、その端だけ）
    if (b.free && !drag.swap) {
      drag.p0 = canvasPoint(e);
      drag.free = { end: b.kind === 'arrow' && S.selected === b.path ? vertexAt(b, drag.p0) : null };
    }
    // 選んでいるボックス（分割の中）を押したまま少し待ってからドラッグすると、空きのある範囲で左右か上下に動かす
    if (S.layer === 'main' && !drag.swap && !b.free && (S.sel || []).some((x) => x === b.path || within(b, findBox(x) || { path: '\0' }))) {
      const d0 = drag;
      d0.p0 = canvasPoint(e);
      d0.slideArm = setTimeout(async () => {
        if (drag !== d0 || d0.moving) return;
        d0.slide = { plans: {} };
        grabOn(d0);

        // 選んだボックス全体を、つかんだ印で囲む
        const bs = (S.sel || []).map(findBox).filter(Boolean);
        if (bs.length > 1) {
          const x0 = Math.min(...bs.map((q) => q.rect.x));
          const y0 = Math.min(...bs.map((q) => q.rect.y));
          const x1 = Math.max(...bs.map((q) => q.rect.x + q.rect.w));
          const y1 = Math.max(...bs.map((q) => q.rect.y + q.rect.h));
          showGrab({ rect: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } });
        }
      }, 250);
    }
    // 複数選んだ行（横いっぱい）の中から ⌘ドラッグを始めたら、行ごと入れ替える
    if (S.layer !== 'block' && drag.swap && !b.free && (S.sel || []).length > 1 && S.sel.includes(b.path)) drag.row = rowSwapPlan();
    // 動かす・入れ替えるボックスは、押したまま少し待つか動かし始めたら、つかんだことを色で示す
    if ((drag.free && drag.free.end == null) || (drag.swap && !drag.row)) {
      drag.p0 ||= canvasPoint(e);
      // グループ：親をつかむと全体が動く。子をつかむと、等間隔なら、親は動かさずに間隔をそろえたまま並びを広げる・縮める。
      // 個別（⌥ を押しながらのときも）なら、その子だけを、十字のレールの上で動かす
      if (drag.free && isFreeText(b)) {
        const par = groupParentOf(b);
        if (par) drag.rail = childRail(b, par);
        drag.kids = groupChildrenOf(b);
        drag.even = e.altKey ? null : evenPlanOf(b);
      }
      const d0 = drag;
      d0.hold = setTimeout(() => drag === d0 && grabOn(d0), 200);
    }
  });
  // つかんだ印：ボックスをオレンジの線で囲み、カーソルを変える
  const grabOn = (d) => {
    clearTimeout(d.hold);
    if (d.grabbed) return;
    d.grabbed = true;
    showGrab(d.box);
    if (d.rail) showGhost(railGuides(d.rail));
    doc.body.style.cursor = d.swap ? 'grabbing' : 'move';
  };
  const setShapeCursor = (c) => {
    doc.body.classList.toggle('shp-c', !!c);
    doc.body.style.setProperty('--shp-c', c || 'auto');
  };
  // 入れ子の分割をまとめるとプレビューが作り直される。そのときドラッグの途中なら、同じドラッグを続ける
  if (S.carryDrag) {
    drag = S.carryDrag;
    drag.box = findBox(S.sel?.[0]) || drag.box;
    if (drag.slide) {
      const r = selectionRect();
      if (r) showGrab({ rect: r });
      doc.body.style.cursor = 'move';
    }
  }
  doc.addEventListener('mousemove', (e) => {
    // ボタンをプレビューの外（ウィンドウの外など）で離すと mouseup が届かない。動きの中でボタンが離れていたら、そこでドラッグを終える
    if (drag && e.buttons === 0) return onUp(drag.last || e);
    if (drag) drag.last = e;
    if (!drag) {
      // 曲線を引いている途中：置いた点と、マウスの位置までの曲線を仮に描く
      if (S.curveDraw) {
        showGhost({ pts: [...S.curveDraw.pts, curvePoint(canvasPoint(e), e.shiftKey)], curve: true });
        return hover(null);
      }
      // 線で分割：マウスの下のボックスに、分ける位置の赤いガイド（横と縦）を出す
      if (S.tool === 'line') {
        const b = lineTarget(e);
        const p = snapToEdges(canvasPoint(e));
        showGhost(b ? { guides: [{ ...lineGuide(b, p, 'rows'), dash: true }, { ...lineGuide(b, p, 'cols'), dash: true }] } : null);
        return hover(null);
      }
      // 画像ボックス：押すと置かれる所を示す
      if (S.tool === 'image') {
        if (S.layer === 'main') showImageSpot(canvasPoint(e));
        return hover(null);
      }
      const knob = e.target.classList?.contains('rotk-knob');
      const sz = knob ? null : shapeZoneAt(e);
      setShapeCursor(shapeCursor(sz));
      if (sz) {
        hoverAxis(null);
        doc.body.classList.remove('hov-edge', 'hov-text', 'hov-vert');
        return hover(null);
      }
      if (!S.tool) {
        if (knob || rotHandleAt(e)) {
          doc.body.style.cursor = 'grab';
          return hover(null);
        }
        const ed = splitEdgeAt(e);
        doc.body.style.cursor = ed ? (ed.dir === 'rows' ? 'row-resize' : 'col-resize') : '';
        if (ed) {
          hoverAxis(null);
          return hover(null);
        }
      }
      const ax = axisAt(e);
      hoverAxis(ax);
      if (ax) return hover(null);
      const hb = S.layer === 'bg' ? bgHoverAt(e) : pickAt(e);
      if (!S.tool && S.layer === 'main' && hb && hb.free && hb.kind === 'arrow') {
        const vi = (S.sel || []).length === 1 && S.selected === hb.path ? vertexAt(hb, canvasPoint(e)) : null;
        doc.body.style.cursor = vi != null ? lineEndCursor(hb, vi) : 'move';
      }
      if (!S.tool && S.layer === 'main' && isShape(hb)) setShapeCursor('move');
      // テキストボックス：縁とまだ選んでいないものは移動の矢印、選んでいるものの内側は文字のカーソル
      const ft = !S.tool && S.layer === 'main' && isFreeText(hb);
      const edgeH = ft && (!soleSel(hb) || onFreeEdge(hb, e) || imageGrab(hb, e));
      doc.body.classList.toggle('hov-edge', !!edgeH);
      doc.body.classList.toggle('hov-text', !!ft && !edgeH);
      doc.body.classList.toggle('hov-vert', !!ft && isVertical(hb));
      return hover(hb);
    }
    if (drag.shape) {
      if (!drag.moving && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) <= 3) return;
      drag.moving = true;
      return moveShape(drag.shape, e);
    }
    if (drag.axisFixed) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 3) drag.moving = true;
      return;
    }
    if (drag.axis) {
      if (!drag.moving && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) <= 3) return;
      drag.moving = true;
      return moveAxis(drag.axis, canvasPoint(e), drag.p0);
    }
    if (drag.edge) {
      if (!drag.moving && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) <= 2) return;
      drag.moving = true;
      const p = canvasPoint(e);
      if (drag.scale) {
        const sp = drag.scale;
        sp.f = edgeFactor(sp, (sp.dir === 'rows' ? p.y : p.x) - drag.edge.at);
        if (sp.stuck) status(stuckMsg(sp));
        return showGhost({ rect: scaledRect(sp, sp.f) });
      }
      const dd = edgeDelta(drag.edges, drag.edge.dir === 'rows' ? p.y : p.x);
      return showGhost({ guides: drag.edges.map((x) => edgeGuide(x, x.at + dd)) });
    }
    if (drag.draw === 'line') {
      const p = canvasPoint(e);
      const dir = lineDir(drag.p0, p);
      drag.moving = !!dir;
      const at = dir && lineCut(drag.p0, p, dir);
      return showGhost(dir ? { guides: lineBoxes(drag.box, at, p, dir).map((b) => lineGuide(b, at, dir)) } : null);
    }
    // テキストボックスを回す：真ん中から見たマウスの向きの変わった分だけ回す（Shift で 15° ずつ）
    if (drag.spin) {
      drag.moving = true;
      const sp = drag.spin;
      const p = canvasPoint(e);
      let deg = sp.rot0 + ((Math.atan2(p.y - sp.C.y, p.x - sp.C.x) - sp.a0) * 180) / Math.PI;
      deg = e.shiftKey ? Math.round(deg / 15) * 15 : Math.round(deg);
      deg = ((((deg + 180) % 360) + 360) % 360) - 180;
      sp.deg = deg;
      const ppu = S.ppu;
      for (const el of doc.querySelectorAll(`[data-path="${CSS.escape(sp.box.path)}"]`)) {
        el.style.transformOrigin = `${sp.C.x * ppu - el.offsetLeft}px ${sp.C.y * ppu - el.offsetTop}px`;
        el.style.transform = deg ? `rotate(${deg}deg)` : '';
      }
      const sec = doc.querySelector('section.slide');
      for (const c of ['.sel', '.rotk']) {
        const el = sec?.querySelector(c);
        if (el) el.style.transform = deg ? `rotate(${deg}deg)` : '';
      }
      status(`回転 ${deg}°`);
      return;
    }
    // 線を回す：中心から見たマウスの向きの変わった分だけ回す（Shift で 15° ずつ）
    if (drag.rotate) {
      drag.moving = true;
      const r = drag.rotate;
      const { pts, deg } = rotatedPts(r, canvasPoint(e), e.shiftKey);
      r.pts = pts;
      status(`回転 ${deg}°`);
      return showGhost({ pts, curve: r.curve, w: r.wu, center: r.c });
    }
    if (!drag.moving && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 6) {
      clearTimeout(drag.slideArm); // つかむ前に動かし始めたら、ふつうの範囲の選択にする
      drag.moving = true;
      hover(null);
      if (drag.swap) doc.body.style.cursor = 'grabbing';
      if (drag.hold) grabOn(drag);
    }
    if (!drag.moving) return;
    if (drag.resize) {
      if (drag.resize.pending) return;
      const f = resizeFactor(drag.resize, drag.p0, canvasPoint(e));
      drag.resize.f = f;
      if (drag.resize.stuck) status(stuckMsg(drag.resize.grow));
      showGhost({ rect: drag.resize.kind === 'split' && drag.resize.grow && f > oldMax(drag.resize) + 1e-6 ? scaledRect(drag.resize.grow, f) : resizedRect(drag.resize, f) });
      return;
    }
    // 選んだボックスを、空きのある範囲で動かす（動かす向きは、最初に大きく動かした方の軸）
    if (drag.slide && drag.grabbed) {
      const p = canvasPoint(e);
      const sl = drag.slide;
      const dx = p.x - drag.p0.x;
      const dy = p.y - drag.p0.y;
      if (!sl.axis && Math.max(Math.abs(dx), Math.abs(dy)) > pxToUnit(4)) sl.axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
      if (!sl.axis || sl.pending) return;
      const sdir = sl.axis === 'x' ? 'cols' : 'rows';
      let plan = (sl.plans[sl.axis] ??= slidePlan(S.sel, sdir));
      if (!plan && !sl.flat) {
        // 空きが同じ向きの入れ子の分割の中にあるとき（[画像, [画像, 空き]] など）は、その向きの入れ子を 1 つの並びにまとめてから計り直す
        sl.flat = true;
        sl.pending = true;
        S.carryDrag = drag;
        flattenForSel(S.sel, [sdir]).then((ns) => {
          if (ns) sl.plans = {};
          sl.pending = false;
        });
        return;
      }
      for (const b of sl.shifted || []) shiftBox(b, 0, 0);
      if (!plan) {
        sl.d = 0;
        return status(`${sl.axis === 'x' ? '左右' : '上下'}に移動できません：${slideWhyNot(S.sel, sl.axis === 'x' ? 'cols' : 'rows')}`, true);
      }
      const d = Math.max(-plan.maxNeg, Math.min(plan.maxPos, sl.axis === 'x' ? dx : dy));
      sl.d = d;
      sl.shifted = plan.groups.flatMap((g) => g.kids.slice(g.i, g.j + 1));
      for (const b of sl.shifted) shiftBox(b, sl.axis === 'x' ? d : 0, sl.axis === 'y' ? d : 0);
      return;
    }
    // つかんだボックスは、文字・画像ごとマウスについて動かす
    if (drag.grabbed) {
      const p = canvasPoint(e);
      if (drag.even) {
        // 等間隔：親は動かさず、間隔をそろえたまま並び全体を広げる・縮める
        const ev = drag.even;
        ev.moves = evenMovesFor(ev, p.x - drag.p0.x, p.y - drag.p0.y);
        const by = new Map(ev.moves.map((m) => [m.b.path, m]));
        for (const b of ev.mates) shiftBox(b, by.get(b.path)?.dx || 0, by.get(b.path)?.dy || 0);
        const me = by.get(drag.box.path);
        const r0 = drag.box.rect;
        showGrab({ rect: { ...r0, x: r0.x + (me?.dx || 0), y: r0.y + (me?.dy || 0) }, rotate: drag.box.rotate });
        showGhost(railGuides(drag.rail));
        return;
      }
      const { dx, dy } = clampFree(drag.box, railDelta(drag, p.x - drag.p0.x, p.y - drag.p0.y));
      for (const b of [drag.box, ...(drag.kids || [])]) shiftBox(b, dx, dy);
      showGrab({ rect: { ...drag.box.rect, x: drag.box.rect.x + dx, y: drag.box.rect.y + dy }, rotate: drag.box.rotate });
      if (drag.rail) showGhost(railGuides(drag.rail));
    }
    if (drag.draw || drag.free) {
      const p = canvasPoint(e);
      if (drag.draw === 'text' || drag.draw === 'image') return; // 押した位置に置く
      if (drag.draw === 'arrow' && shapeTool()) return S.tool === 'arrow' ? ghostShape(drawnShape(shapeTool(), drag.p0, p, e.shiftKey)) : undefined;
      if (drag.draw === 'arrow') {
        const q = straightEnd(drag.p0, p, e.shiftKey);
        return showGhost({ pts: [[drag.p0.x, drag.p0.y], [q.x, q.y]], head: S.lineKind !== 'line' });
      }
      if (drag.box.kind !== 'arrow') return;
      const a = arrowEl(drag.box);
      return showGhost({ pts: movedPts(drag.box, p.x - drag.p0.x, p.y - drag.p0.y, drag.free.end, e.shiftKey), curve: a.curve, w: a.wu });
    }
    const t = pickAt(e);
    if (drag.swap && drag.row) {
      showDrop(rowDropTarget(drag.row, t));
    } else if (drag.swap) {
      showDrop(t && canSwap(drag.box, t) ? t : null);
    } else if (t) {
      S.dragSel = rectSelect(drag.box, settleEnd(drag.box, t, canvasPoint(e)));
      applyView();
    }
  });
  const onUp = (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (S.carryDrag === d) S.carryDrag = null;
    doc.body.style.cursor = '';
    showDrop(null);
    showGhost(null);
    clearTimeout(d.hold);
    clearTimeout(d.slideArm);
    showGrab(null);
    if (d.shape) {
      dragged = true;
      const { box, zone } = d.shape;
      if (d.moving && d.shape.now) return Promise.resolve(commitShape(d.shape)).then(() => select(box.path));
      if (zone === 'length') S.shapeEdit = box.path; // 先端のクリックも、矢じりのクリックと同じ
      return applyView();
    }
    if (d.axisFixed) {
      dragged = d.moving;
      return;
    }
    if (d.axis) {
      showAxisLines(null);
      hoverAxis(null);
      dragged = d.moving || !!d.held;
      return d.moving ? applyAxis(d.axis) : undefined;
    }
    if (d.resize) {
      dragged = true;
      if (d.moving && d.resize.f && Math.abs(d.resize.f - 1) > 1e-3) return applyResize(d.resize, d.resize.f);
      return;
    }
    if (d.slide) {
      for (const b of d.slide.shifted || []) shiftBox(b, 0, 0);
      dragged = true;
      const plan = d.slide.axis ? d.slide.plans[d.slide.axis] : null;
      if (plan && Math.abs(d.slide.d || 0) > 1e-4) return applySlide(plan, d.slide.d);
      return;
    }
    if (d.spin) {
      dragged = true;
      doc.body.style.cursor = '';
      if (!d.moving || d.spin.deg === d.spin.rot0) return applyView();
      const sp = d.spin;
      return Promise.resolve(edit(sp.box, 'rotate', sp.deg || undefined)).then(() => {
        select(sp.box.path);
        status(`${sp.deg}° 回転しました（⌘Z で元に戻せます）`);
      });
    }
    if (d.rotate) {
      dragged = true;
      status('');
      const r = d.rotate;
      if (!d.moving || !r.pts) return applyView();
      return Promise.resolve(edit(r.box, 'arrow', r.pts.flat().map(round2))).then(() => select(r.box.path));
    }
    // 動かした先に書き込むとき（自由な位置の要素を動かした・入れ替えた）は、描き直すまで動かした位置に見せておく
    const keepShift = d.moving && (d.free || (d.swap && !d.row && (() => {
      const t = pickAt(e);
      return t && t.path !== d.box.path && canSwap(d.box, t);
    })()));
    if (d.grabbed && !keepShift) for (const b of [d.box, ...(d.kids || []), ...(d.even?.mates || [])]) shiftBox(b, 0, 0);
    if (d.edge) {
      dragged = true;
      if (!d.moving) return;
      if (d.scale) return Math.abs((d.scale.f ?? 1) - 1) > 1e-3 ? applyScale(d.scale, d.scale.f) : applyView();
      const p = canvasPoint(e);
      return moveSplitEdges(d.edges, d.edge.dir === 'rows' ? p.y : p.x);
    }
    if (d.draw === 'line') {
      dragged = true;
      doc.body.style.cursor = 'crosshair';
      const dir = lineDir(d.p0, canvasPoint(e));
      if (!dir) return status('横または縦にドラッグしてください（横方向で上下に分割、縦方向で左右に分割）', true);
      const at = lineCut(d.p0, canvasPoint(e), dir);
      const bs = lineBoxes(d.box, at, canvasPoint(e), dir);
      if (!bs.length) return status('線の位置に分割できるボックスがありません', true);
      setTool(null); // ほかの道具と同じく、1 回分けたら終わる（分けられなかったときは続ける）
      return splitAtLines(bs, at, dir);
    }
    if (d.draw) {
      // クリックだけ（ドラッグしなかった）なら、決まった長さで置く
      dragged = true;
      if (d.draw === 'text') return; // 押した位置に縦線を止めてある
      if (d.draw === 'image') return S.tool === 'image' ? placeImageBox(d.p0) : undefined; // 途中で Esc を押したら置かない
      const p = canvasPoint(e);
      if (shapeTool()) return S.tool === 'arrow' ? addShape(shapeTool(), d.p0, d.moving ? p : null, e.shiftKey) : undefined; // 途中で Esc を押したら置かない
      const W = S.layout.width;
      const q = d.moving && Math.hypot(p.x - d.p0.x, p.y - d.p0.y) > W * 0.01 ? straightEnd(d.p0, p, e.shiftKey) : { x: d.p0.x + W * 0.12, y: d.p0.y };
      return addFree({ arrow: [d.p0.x, d.p0.y, q.x, q.y].map(round2), ...lineNext(S.lineKind) });
    }
    if (!d.moving && d.head) {
      // 選んでいるブロック矢印の矢じりをクリック：矢じりの形のつまみを出す
      dragged = true;
      S.shapeEdit = d.box.path;
      return applyView();
    }
    if (!d.moving) return;
    dragged = true;
    if (d.free) {
      const p = canvasPoint(e);
      if (d.box.kind === 'arrow') return Promise.resolve(moveFree(d.box, p.x - d.p0.x, p.y - d.p0.y, d.free.end, e.shiftKey)).then(() => select(d.box.path));
      if (d.even?.moves) return Promise.resolve(writeEven(d.even.moves)).then(() => select(d.box.path));
      const { dx, dy } = clampFree(d.box, railDelta(d, p.x - d.p0.x, p.y - d.p0.y));
      return Promise.resolve(moveFreeGroup(d.box, dx, dy)).then(() => select(d.box.path));
    }
    if (d.swap && d.row) {
      const t = leafAt(e);
      if (t) swapRows(d.row, t);
      return;
    }
    if (d.swap) {
      const t = pickAt(e);
      if (t && t.path !== d.box.path) {
        if (canSwap(d.box, t)) swapBoxes(d.box, t);
        else status('このボックスとは入れ替えられません。テンプレートの一部のボックスは入れ替えられません。', true);
      }
      return;
    }
    const r = S.dragSel;
    S.dragSel = null;
    if (r) setSel(S.layer === 'block' ? blocksLeaves(r.leaves) : r.leaves.map((l) => l.path));
    applyView();
    renderProps();
  };
  doc.addEventListener('mouseup', onUp);
  // クリック（mouseup の後の click）を処理し終えてから、待たせた書き込みを行う
  doc.addEventListener('mouseup', () => {
    if (S.holdCommit) setTimeout(flushHeldCommits, 0);
  });
  doc.addEventListener('mouseleave', () => {
    hover(null);
    if (!drag) hoverAxis(null);
    if ((S.tool === 'line' || S.tool === 'image') && !drag) showGhost(null);
  });
  // Finder などから画像のファイルをドラッグしてきたら、離した先のボックスに画像を置く
  doc.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    const t = imageDropTarget(e);
    e.dataTransfer.dropEffect = t ? 'copy' : 'none';
    showDrop(t);
  });
  doc.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) showDrop(null);
  });
  doc.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    showDrop(null);
    dropImage(imageDropTarget(e), [...e.dataTransfer.files]);
  });
  doc.addEventListener('click', (e) => {
    if (dragged) {
      dragged = false;
      return;
    }
    // ダブルクリック：画像のあるボックスなら、画像を見ながらトリミングする画面を開く。
    // 1 回目のクリックで描き直される（書いていた文字を書き込むなど）と、ブラウザの dblclick は届かないので、
    // 直前のクリックの時刻と位置を覚えておき、それと比べて決める。書いている文字の上なら、ふつうの語の選択にする
    // （文字のあるボックスでも、文字の無いところ＝画像の上なら、トリミングの画面を開く）
    if (S.layer === 'main') {
      const inEd0 = S.inline && S.inline.ed.contains(e.target);
      const c = S.lastClick;
      S.lastClick = { t: Date.now(), x: e.screenX, y: e.screenY, path: inEd0 ? S.inline.path : pickAt(e)?.path || null };
      if (c && c.path && Date.now() - c.t < 500 && Math.hypot(e.screenX - c.x, e.screenY - c.y) < 6) {
        const cb = findBox(c.path);
        if (cb && (cb.node || {}).image != null && !(inEd0 && onGlyph(S.inline.ed, e))) {
          S.lastClick = null;
          downInEd = false;
          return openImageCrop(cb);
        }
        // 空の画像ボックス：入れる画像を選ぶ
        if (cb && isImageBox(cb) && (cb.node || {}).image == null && !(inEd0 && onGlyph(S.inline.ed, e))) {
          S.lastClick = null;
          downInEd = false;
          return pickIntoBox(cb.path);
        }
        // 文字を書けるボックス：ダブルクリックで、押した位置にカーソルを出す（エクセルのセルと同じ）
        // （テキストボックスの縁と、文字の無いテキストボックスの十字のカーソルの所では出さない）
        if (cb && S.inline && S.inline.path === cb.path && !edFocused() && downEdge !== 'edge' && !(downEdge && !S.inline.ed.textContent.replace(/\u200b/g, '').trim())) {
          S.lastClick = null;
          downInEd = false;
          return placeCaret(S.inline.ed, { point: { x: e.clientX, y: e.clientY } });
        }
      }
    }
    // 書いている文字の中（カーソルはそのまま）。文字の中で押してボックスの外まで選んで離したときも、ほかのボックスを選ばない
    if (downInEd || (S.inline && S.inline.ed.contains(e.target) && edFocused())) {
      downInEd = false;
      return;
    }
    const b = pickAt(e);
    if (S.layer === 'block') {
      setSel(b ? blockLeafPaths(b) : []);
      applyView();
      return renderProps();
    }
    if (S.layer === 'bg' && b && !curSlide().boxes.includes(b)) return switchBgHost(b, canvasPoint(e));
    if (S.layer === 'bg') {
      // 開いている背景の中でも、クリックした位置に、別の（もっと内側の）背景が付いたボックスがあれば、そちらを開く
      const r = realLeafAt(e);
      const owner = r ? bgOwnerOf(bgHostOf(r)) : null;
      if (owner && owner.path !== S.bgEdit && hasOwnBg(owner)) return switchBgHost(owner, canvasPoint(e));
    }
    // すでに選んでいるボックスの文字の上を、もう一度クリック：押した位置にカーソルを出す（空のボックスなら、どこを押しても）。
    // テキストボックスの、十字のカーソルが出ている所では出さない（選んだだけなので、Delete で消せる）
    const inl = S.inline;
    if (b && inl && !downEdge && S.layer === 'main' && !(e.metaKey || e.ctrlKey) && (S.sel || []).length === 1 && S.selected === b.path && inl.path === b.path && !edFocused()
      && (onGlyph(inl.ed, e) || !inl.ed.textContent.replace(/\u200b/g, '').trim())) {
      return placeCaret(inl.ed, { point: { x: e.clientX, y: e.clientY } });
    }
    // ⌘クリック：ボックスを足して（選んでいれば外して）いくつも選ぶ。選んだ順を覚える（最初に選んだものが、揃えるときの基準）
    if ((e.metaKey || e.ctrlKey) && S.layer === 'main' && b) return groupMultiSelect(b);
    S.shapeEdit = b && onHead(b, canvasPoint(e)) ? b.path : null; // ブロック矢印の矢じりをクリックしたら、矢じりの形のつまみも出す
    select(b ? b.path : null);
    // ボックスを選んだだけでは、文字の上を押したときも、カーソルを出さない（選んだあとに文字を押すか、文字を打ったときに出す）。
    // 打った文字がプレビューに届くよう、プレビューにキーの入力を向ける
    if (b && S.layer === 'main') {
      startInline({ focus: false });
      frame.focus({ preventScroll: true });
      armInline();
    }
  });
  doc.addEventListener('keydown', onKey);
  for (const t of ['keydown', 'keyup', 'mousemove']) doc.addEventListener(t, passAlignBar, true);
  applyView();
  measureOverflow(doc);
  markImageSlack(doc);
  // 選んでいるボックスは、描き直したあとも書ける状態にする（書いていたなら、同じ位置にカーソルを戻す）
  let rs = S.inlineRestore;
  S.inlineRestore = null;
  // 描き直しが始まったあとに書き始めたとき（書く欄が古いプレビューにある）は、新しいプレビューで書く欄にカーソルを入れ直す
  // （押した位置に出したカーソルの位置を、そのまま新しいプレビューに写す。末尾に置き直すと、右端から書き始めることになる）
  if (!rs && S.inline && S.inline.ed.ownerDocument !== doc) {
    const oed = S.inline.ed;
    // 古いプレビューで書いていた（カーソルがあった）ときだけ、新しいプレビューでもカーソルを出す。
    // 選んだだけのとき（クリックした直後に描き直しが終わったなど）は、選んだ状態のまま書く欄を作り直す
    const pos = isArmed(oed) ? null : offsetsIn(oed);
    // Tab で隣へ移った直後は、古いプレビューからカーソルの位置を読めなくても、移った先にカーソルを出す
    rs = { path: S.inline.path, pos, focus: !!pos || !!S.moveHold, inScript: caretInScript(oed) };
    S.support?.ctl.detach();
    S.inline = null;
  }
  if (S.support && S.layer === 'main') startInline(rs && rs.path === S.support.path ? { pos: rs.pos, focus: rs.focus, inScript: rs.inScript } : { focus: false });
  // 描き直す前にプレビューにキーの入力が向いていたら戻す（そのあいだに設定欄などを使い始めていれば、そのまま）
  if (S.refocusFrame) {
    S.refocusFrame = false;
    if (S.inline && document.activeElement === document.body) {
      frame.focus({ preventScroll: true });
      armInline();
    }
  }
  syncFreeType();
  if (S.fitPending) releaseFit();
  // ⌘Z・⌘⇧Z で移ったあとは、次に自分で書き換えるまで、自動の書き換え（高さ合わせ・詰めるなど）を一切しない。
  // しないと、戻した変更を自動の処理がまた当て、新しい記録になって、戻せなくなる
  const histQuiet = !!S.histNav;
  if (histQuiet) S.pendingFit = null;
  // ボックスをトリミングに合わせている途中は、ここから下の自動の書き換えをしない（終わったあとの描き直しで行う）
  if (S.boxFitting) return;
  // 文字がボックスからはみ出していれば（ほかの操作で縮んだときなど）、下を押し下げて伸ばす。
  // 同じボックスを同じ高さで 2 度は試さない（伸ばせなかったときに繰り返さない）
  if (!histQuiet && S.layer === 'main' && !(S.pendingFit && S.pendingFit.length)) {
    S.autoFitTried ||= new Set();
    // 文字そのものは収まっていても、上下の余白の分が足りないボックスも対象にする
    const todo = [];
    for (const b of curSlide()?.boxes || []) {
      if (b.kind !== 'text' || !b.src || b.free || !String(b.node?.text ?? '').trim()) continue;
      const p = b.path;
      const need = textNeed(b, doc);
      if (!need || need <= b.rect.h + 0.02) continue;
      const key = `${p}:${need}`;
      if (S.autoFitTried.has(key)) continue;
      S.autoFitTried.add(key);
      todo.push(p);
    }
    if (todo.length) S.pendingFit = todo;
  }
  // 文字の高さに合わせ直すボックスを、1 つずつ処理する（書き換えると描き直され、ここに戻って次を処理する）
  let fitting = false;
  while (S.pendingFit && S.pendingFit.length) {
    const p = S.pendingFit.shift();
    if (fitTextBelow(p, doc)) {
      fitting = true;
      break;
    }
  }
  // スケールバーの位置を、画像全体の中の割合（古い書き方）で書いてあるものは、今の位置のまま、トリミングした範囲の中の割合に書き直す
  // （トリミングを変えても、バーが見えている範囲の中の同じ所に残るように）。⌘Z で戻したところでは書き直さない
  if (!fitting && !histQuiet && S.layer === 'main' && !(S.hist && S.histI < S.hist.length - 1)) {
    const files = new Set();
    for (const b of curSlide()?.boxes || []) {
      const sb = b.node?.scalebar;
      if (!b.src || !sb || typeof sb !== 'object' || sb.frame === 'crop' || sb.x == null || sb.y == null) continue;
      const o = sbRelXY(Number(sb.x), Number(sb.y), b.node.crop);
      const doc = S.files[b.src.file].doc;
      for (const k of ['x', 'y', 'frame']) setProp(doc, b.src.path, ['scalebar', k], o[k]);
      files.add(b.src.file);
    }
    if (files.size) {
      S.mergeHist = !!(S.hist && S.hist.length > 1);
      fitting = true;
      sbWriteFiles(files);
    }
  }
  // 上下の分割で、長さで決めた部分の合計が分割の高さを超えているもの（外側の段が縮みすぎたなど）は、
  // 分割そのものを足りない分だけ高くする（外側の段を伸ばし、下の空きのボックスを縮める）。1 つずつ処理する
  if (!fitting && !histQuiet && S.layer === 'main') {
    S.autoFitTried ||= new Set();
    for (const is of curSlide()?.issues || []) {
      if (!(is.over > 0.001) || is.dir !== 'rows') continue;
      const b = findBox(is.path);
      if (!b || !b.src) continue;
      const key = `over:${is.path}:${is.over.toFixed(3)}`;
      if (S.autoFitTried.has(key)) continue;
      S.autoFitTried.add(key);
      S.mergeHist = !!(S.hist && S.hist.length > 1);
      const r = growDown(b, Math.ceil(is.over * 100) / 100);
      if (r) {
        fitting = true;
        break;
      }
      S.mergeHist = false;
    }
  }
  // 自由な位置のテキストボックスで、文字より大きいままのもの（開いたときなど）を、文字に合わせて縮める。
  // 横には伸ばさない（幅を決めて折り返している段落を 1 行に伸ばさないため）。1 つずつ処理する
  // ⌘Z で戻したところ（やり直しが残っている）では縮めない（縮めると新しい記録になり、やり直しが消えるため）
  const undone = histQuiet || (S.hist && S.histI < S.hist.length - 1);
  if (!fitting && !undone && S.layer === 'main') {
    S.autoFitTried ||= new Set();
    for (const b of curSlide()?.boxes || []) {
      if (b.kind !== 'text' || !b.src || !b.free || b.node?.image_box || b.node?.fixed_size || !String(b.node?.text ?? '').trim()) continue;
      const f = freeFitSize(b, doc, false);
      if (!f) continue;
      // 測り直すたびに 0.01 だけ違う値になって行ったり来たりしないよう、ごく小さな差では書き換えない
      if (Math.abs(f.w - b.rect.w) < 0.03 && Math.abs(f.h - b.rect.h) < 0.03) continue;
      const key = `${b.path}:${f.w}x${f.h}`;
      if (S.autoFitTried.has(key)) continue;
      S.autoFitTried.add(key);
      // きっかけになった変更（動かす・グループにするなど）と合わせて 1 回として記録する（⌘Z 1 回で戻る）
      S.mergeHist = true;
      editMany(b, freeFitPairs(b, f));
      fitting = true;
      break;
    }
  }
  // 分割の中の画像（切らずに全体を収めるもの・グラフ除く）の幅（内側の幅）が変わったとき、
  // 操作の種類（境界線ドラッグ・幅の欄・揃えるボタン・余白変更・空き削除など）によらず、
  // 高さを画像が幅いっぱいに入る高さへ自動で合わせ直し（伸ばす・縮める）、隣の cover 画像の高さも揃える。
  // これにより左右・上下の仕様外の余白（余り）が生じないようにする。⌘Z 1 回で元の操作とまとめて戻る
  const curSlideObj = curSlide();
  const curSlideId = curSlideObj?.id ?? null;
  const imgInnerW = (b) => {
    const pad = parseBox(imagePadding(b.node), S.layout.unit);
    return b.rect.w - pad.l - pad.r;
  };
  const isAutoHeightImg = (b) => {
    if (b.kind !== 'image' || !b.src || b.free || b.node?.split_target === 'image') return false;
    if (isGraphSrc(String(b.node?.image ?? ''))) return false;
    const el = curSlideObj?.elements.find((e) => e.path === b.path && e.type === 'image');
    if (!el || (el.fit && el.fit !== 'contain') || !el.natural) return false;
    const c = sizeCtrl(b, 'rows');
    for (let x = b; c && x && x.path !== c.child.path; x = x.parent ? findBox(x.parent) : null) if (x !== b && x.kind === 'grid') return false;
    return true;
  };
  const snapshotImgW = () => {
    const map = new Map();
    for (const b of curSlideObj?.boxes || []) if (isAutoHeightImg(b)) map.set(b.path, imgInnerW(b));
    S.lastImgW = { slideId: curSlideId, map };
  };
  if (histQuiet || !S.lastImgW || S.lastImgW.slideId !== curSlideId) {
    S.imgRefitSnap = false;
    snapshotImgW();
  }
  if (!fitting && !undone && S.layer === 'main' && S.lastImgW && S.lastImgW.slideId === curSlideId) {
    S.autoFitTried ||= new Set();
    const imgs = (curSlideObj?.boxes || []).filter(isAutoHeightImg).sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
    for (const b of imgs) {
      const prevW = S.lastImgW.map.get(b.path);
      const innerW = imgInnerW(b);
      if (prevW == null || Math.abs(innerW - prevW) <= 0.005 || !(innerW > 0)) continue;
      const el = curSlideObj.elements.find((e) => e.path === b.path && e.type === 'image');
      const [c0, c1, c2, c3] = el.crop || [0, 0, 1, 1];
      const aspect = ((c2 - c0) * el.natural.w) / ((c3 - c1) * el.natural.h);
      if (!(aspect > 0)) continue;
      const pad = parseBox(imagePadding(b.node), S.layout.unit);
      const need = Math.ceil((innerW / aspect + pad.t + pad.b) * 100) / 100;
      const d = need - b.rect.h;
      if (Math.abs(d) < 0.01) continue;
      const key = `imgw:${b.path}:${innerW.toFixed(2)}`;
      if (S.autoFitTried.has(key)) continue;
      S.autoFitTried.add(key);
      S.mergeHist = true;
      const r = d > 0 ? growDown(b, d) : fitImageBelow(b, true);
      if (r) {
        S.imgRefitSnap = true;
        fitting = true;
        break;
      }
      S.mergeHist = false;
    }
    if (!fitting && S.imgRefitSnap) {
      S.imgRefitSnap = false;
      const paths = imgs.map((b) => b.path);
      snapshotImgW();
      if (paths.length) snapCoverHeights(paths, Infinity);
    }
  }
  // 分割の中のテキストのボックスで、指定した側（既定は下）に余白が残っているもの（線で分割したあと・大きさが変わったあとなど）を、
  // 設定どおりに詰める／別のボックスにする。1 つずつ処理する（同じ大きさで 2 度は試さない。入力中は除く）
  if (!fitting && !undone && S.layer === 'main') {
    S.autoFitTried ||= new Set();
    for (const b of curSlide()?.boxes || []) {
      if (b.kind !== 'text' || !b.src || b.free || b.node?.split_below === false) continue;
      if (S.inline?.path === b.path || !String(b.node?.text ?? '').trim()) continue;
      const key = `txtside:${b.path}:${b.rect.w.toFixed(2)}x${b.rect.h.toFixed(2)}`;
      if (S.autoFitTried.has(key)) continue;
      S.autoFitTried.add(key);
      if (fitTextBelow(b.path, doc)) {
        fitting = true;
        break;
      }
    }
  }
  // 上揃えの画像のボックスで、画像の下に余白が残っているもの（置いた・大きさが変わったなど）を、画像の高さまで詰める。1 つずつ処理する
  // （グラフは除く。同じボックスを同じ高さで 2 度は試さない。詰められなかったときに繰り返さないため）
  if (!fitting && !undone && S.layer === 'main') {
    S.autoFitTried ||= new Set();
    for (const b of curSlide()?.boxes || []) {
      if (b.kind !== 'image' || !b.src || b.free || isGraphSrc(String(b.node?.image ?? ''))) continue;
      // 画像の余白を別のボックスにするボックスは、詰めずに、余った側を空きのボックスにする
      if (b.node?.split_target === 'image') {
        if (b.node.split_below === false) continue;
        const k2 = `imgside:${b.path}:${b.rect.w.toFixed(2)}x${b.rect.h.toFixed(2)}`;
        if (S.autoFitTried.has(k2)) continue;
        S.autoFitTried.add(k2);
        if (fitTextBelow(b.path, doc)) {
          fitting = true;
          break;
        }
        continue;
      }
      if (b.node?.image_keep_box) continue; // 画像を差し替えたボックスは、大きさを変えない
      if ((b.node?.image_valign || b.style?.valign || b.node?.valign || 'middle') !== 'top' || !imageHasGap(b)) continue;
      const key = `img:${b.path}:${b.rect.h.toFixed(2)}`;
      if (S.autoFitTried.has(key)) continue;
      S.autoFitTried.add(key);
      // きっかけになった変更と合わせて 1 回として記録する（⌘Z 1 回で戻る）
      S.mergeHist = true;
      if (fitImageBelow(b, true)) {
        fitting = true;
        break;
      }
      S.mergeHist = false;
    }
  }
  if (!fitting && S.layer === 'main') snapshotImgW();
  // 細い空きのボックス（0.5 cm に満たないもの）を片付ける。ほかの自動の書き換えが済んでから、1 つずつ行う
  if (!fitting && !histQuiet && S.layer === 'main') fitting = !!pruneThinEmpty();
  // Tab で隣へ移っているあいだに打った文字を、描き直しが全部済んだところで入れる
  if (!fitting && S.moveHold) {
    S.moveHold = null;
    releaseFit();
  }
}


// 選んだボックスが入っているグループ全体を囲む長方形（少し外側に広げる）。グループでなければ null
function groupRectOfSel() {
  const bs = (S.sel || []).map(findBox).filter(Boolean);
  if (!bs.length || !bs.every(isFreeText)) return null;
  const roots = [...new Map(bs.map((b) => groupParentOf(b) || b).map((r) => [r.path, r])).values()];
  const all = roots.flatMap((r) => {
    const kids = groupChildrenOf(r);
    return kids.length ? [r, ...kids] : [];
  });
  if (!all.length) return null;
  const pad = pxToUnit(4);
  const vr = all.map(visRect);
  const x0 = Math.min(...vr.map((r) => r.x)) - pad;
  const y0 = Math.min(...vr.map((r) => r.y)) - pad;
  const x1 = Math.max(...vr.map((r) => r.x + r.w)) + pad;
  const y1 = Math.max(...vr.map((r) => r.y + r.h)) + pad;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
// 最初のボックスの左端（axis 'x'）か上端（'y'）に、ほかのボックスの同じ端を合わせる（回したボックスは、見た目の端）。1 回の操作として記録する
export function alignFree(boxes, axis) {
  const [base, ...rest] = boxes;
  const v = visRect(base)[axis];
  const files = new Set();
  for (const b of rest) {
    const to = round2(b.rect[axis] + v - visRect(b)[axis]);
    if (Math.abs(b.rect[axis] - to) < 1e-6) continue;
    setProp(S.files[b.src.file].doc, b.src.path, axis, to);
    files.add(b.src.file);
  }
  if (!files.size) return status(axis === 'x' ? '左端は、すでに揃っています' : '上端は、すでに揃っています');
  const sel = S.sel;
  return Promise.all([...files].map((f) => fileChanged(f))).then(() => {
    setSel(sel.filter((p) => findBox(p)));
    applyView();
    renderProps();
    status(`${axis === 'x' ? '左端' : '上端'}を揃えました（⌘Z で元に戻せます）`);
  });
}
// rot（度）：回したテキストボックスの印は、ボックスの真ん中を中心に同じ角度で回す
export function placeIn(el, rect, rot = 0) {
  if (!el) return;
  el.style.display = rect ? 'block' : 'none';
  if (!rect) return;
  const ppu = S.ppu;
  Object.assign(el.style, { left: `${rect.x * ppu}px`, top: `${rect.y * ppu}px`, width: `${rect.w * ppu}px`, height: `${rect.h * ppu}px`, transformOrigin: 'center', transform: rot ? `rotate(${rot}deg)` : '' });
}

// グループの、文字の無いテキストボックス：何も見えなくなるので、ある所を青く示す（選んでいるものは、選んだ印が出るので除く）。書き出しには出ない
function markEmptyGroup(sec, s) {
  for (const el of sec.querySelectorAll('.gempty')) el.remove();
  if (S.layer !== 'main') return;
  for (const b of curSlide().boxes) {
    if (!isEmptyGroupText(b) || (S.sel || []).includes(b.path)) continue;
    const el = sec.ownerDocument.createElement('div');
    el.className = 'gempty';
    el.dataset.path = b.path; // ドラッグ中、ほかのボックスといっしょにずれるように（shiftBox）
    sec.append(el);
    placeIn(el, b.rect, b.rotate || 0);
    el.style.outline = `${1.5 / s}px dashed rgba(37, 99, 235, .7)`;
  }
}
export function frameEl(cls) {
  return $('#frame').contentDocument?.querySelector(`section.slide .${cls}`);
}

// 選んでいないボックスにマウスを乗せたら、緑で示す（選んだボックスの青と区別する）
export function hover(box) {
  const el = frameEl('hov');
  if (!el) return;
  const show = box && !(S.sel || []).includes(box.path) && !(S.layer === 'block' && blockLeafPaths(box).every((p) => S.sel.includes(p)));
  placeIn(el, show ? box.rect : null, show ? box.rotate || 0 : 0);
  const s = S.view?.s || 1;
  // 乗せたときの印は、選んだときより弱くする（線を細く薄く、塗りはごく薄く）
  el.style.outline = `${1.5 / s}px solid rgba(22, 163, 74, .7)`;
  el.style.background = 'rgba(22, 163, 74, .05)';
}

function showDrop(box) {
  const el = frameEl('drop');
  if (!el) return;
  placeIn(el, box ? box.rect : null, box?.rotate || 0);
  const s = S.view?.s || 1;
  el.style.outline = `${3 / s}px dashed #ea580c`;
  el.style.background = 'rgba(234, 88, 12, .12)';
}

// 画像ボックスの道具で、p を押したときに置かれる所を示す
function showImageSpot(p) {
  const { rect, ref } = imageBoxSpot(p);
  showGhost({ rect, ref: ref?.rect });
}

// つかんだボックス（動かす・入れ替える）を示す。box が null なら消す
function showGrab(box) {
  const el = frameEl('grab');
  if (!el) return;
  placeIn(el, box ? box.rect : null, box?.rotate || 0);
  const s = S.view?.s || 1;
  el.style.outline = `${2.5 / s}px solid #ea580c`;
  el.style.background = 'rgba(234, 88, 12, .08)';
}

// ボックスの中身（文字・画像・背景・枠線、内側のボックスのものも）を、描き直さずに dx, dy（キャンバスの単位）だけずらして見せる。0, 0 で戻す
export function shiftBox(box, dx, dy) {
  const sec = $('#frame').contentDocument?.querySelector('section.slide');
  if (!sec || !S.ppu) return;
  // style.translate は transform とは別に効く（要素がもともと持つ transform を消さない）。S.ppu は拡大率 1 のときの単位あたりの px
  const t = dx || dy ? `${dx * S.ppu}px ${dy * S.ppu}px` : '';
  for (const el of sec.querySelectorAll('[data-path]')) {
    const p = el.dataset.path;
    if (p === box.path || p.startsWith(`${box.path}/`)) el.style.translate = t;
  }
}

// 入れ替えられるのは、どちらも YAML にそのまま書かれたボックスで、外側と内側の関係にないもの
function canSwap(a, b) {
  if (!a || !b || a.path === b.path || !a.src || !b.src || a.free || b.free) return false;
  if (a.depth === 0 || b.depth === 0) return false;
  if (a.src.file !== b.src.file || a.src.mode !== 'direct' || b.src.mode !== 'direct') return false;
  const pre = (x, y) => x.length <= y.length && x.every((v, i) => v === y[i]);
  return !pre(a.src.path, b.src.path) && !pre(b.src.path, a.src.path);
}

// 中身を入れ替える。ボックスの位置と大きさ（外側の比率）はそのまま
function swapBoxes(a, b) {
  const file = a.src.file;
  const doc = S.files[file].doc;
  const na = doc.getIn(a.src.path, true) ?? doc.createNode({});
  const nb = doc.getIn(b.src.path, true) ?? doc.createNode({});
  doc.setIn(a.src.path, nb);
  doc.setIn(b.src.path, na);
  setSel([]);
  return fileChanged(file);
}

export const isLeaf = (b) => b.kind !== 'split' && b.kind !== 'grid';

export function unionRect(rs) {
  const x = Math.min(...rs.map((r) => r.x));
  const y = Math.min(...rs.map((r) => r.y));
  const x2 = Math.max(...rs.map((r) => r.x + r.w));
  const y2 = Math.max(...rs.map((r) => r.y + r.h));
  return { x, y, w: x2 - x, h: y2 - y };
}

// 2 つの長方形が重なるか。固定長の合計が枠を少し超えて、隣のボックスとわずかに重なることがあるので、
// スライドの幅の 0.05% 未満の重なりは、重なりとみなさない（端のボックスを含めて選ぶと、下の空きまで巻き込んでいた）
export function overlaps(q, r) {
  const e = Math.max(1e-6, (S.layout?.width || 0) * 0.0005);
  return q.x < r.x + r.w - e && q.x + q.w > r.x + e && q.y < r.y + r.h - e && q.y + q.h > r.y + e;
}

// 2 つのボックスを含む長方形を作り、その長方形にかかるボックスが入るまで広げる。
// 広げる先は、2 つのボックスを両方含む、いちばん小さい組の中のボックスだけにする
// （ほかの組のボックスが、固定長の合計が領域を超えるなどで少しはみ出して重なっていても、巻き込まない）
function rectSelect(a, b) {
  const lca = a.path === b.path ? a : commonAncestor([a, b]);
  const leaves = curSlide().boxes.filter((l) => isLeaf(l) && !l.free && (!lca || within(l, lca)));
  // 選んだ範囲に少しかかるだけのボックスは入れない。段ごとに比率がわずかに違うと、隣の列の端が 0.0x cm 重なり、
  // 右の空きまで巻き込んでいた。重なりが、そのボックスの幅（高さ）の 1/4 と画面の 8px の小さい方に満たなければ、重なりとみなさない
  const hits = (q, r) => {
    if (!overlaps(q, r)) return false;
    const ox = Math.min(q.x + q.w, r.x + r.w) - Math.max(q.x, r.x);
    const oy = Math.min(q.y + q.h, r.y + r.h) - Math.max(q.y, r.y);
    return ox >= Math.min(q.w * 0.25, pxToUnit(8)) && oy >= Math.min(q.h * 0.25, pxToUnit(8));
  };
  let r = unionRect([a.rect, b.rect]);
  for (let k = 0; k < 50; k++) {
    const inc = leaves.filter((l) => hits(l.rect, r));
    const r2 = unionRect(inc.map((l) => l.rect));
    const same = Math.abs(r2.x - r.x) + Math.abs(r2.y - r.y) + Math.abs(r2.w - r.w) + Math.abs(r2.h - r.h) < 1e-6;
    r = r2;
    if (same) return { rect: r, leaves: inc };
  }
  return { rect: r, leaves: leaves.filter((l) => hits(l.rect, r)) };
}

// 範囲選択の終点：隣のボックスの端に少し入っただけなら（画像の右下まで引いて、少し行き過ぎたなど）、手前のボックスを終点とする
function settleEnd(a, t, p) {
  if (!a || !t || a === t || !isLeaf(t) || t.free) return t;
  const leafAt = (x, y) => curSlide().boxes.find((l) => isLeaf(l) && !l.free && x >= l.rect.x && x <= l.rect.x + l.rect.w && y >= l.rect.y && y <= l.rect.y + l.rect.h && l !== t);
  const r = t.rect;
  const c = { x: a.rect.x + a.rect.w / 2, y: a.rect.y + a.rect.h / 2 };
  const tol = (len) => Math.min(pxToUnit(20), len * 0.2);
  const e = pxToUnit(1);
  let x = p.x;
  let y = p.y;
  if (c.x < r.x && p.x - r.x < tol(r.w)) x = r.x - e;
  else if (c.x > r.x + r.w && r.x + r.w - p.x < tol(r.w)) x = r.x + r.w + e;
  if (c.y < r.y && p.y - r.y < tol(r.h)) y = r.y - e;
  else if (c.y > r.y + r.h && r.y + r.h - p.y < tol(r.h)) y = r.y + r.h + e;
  if (x === p.x && y === p.y) return t;
  return leafAt(x, y) || t;
}

export function selectionRect() {
  const bs = (S.sel || []).map(findBox).filter(Boolean);
  return bs.length ? unionRect(bs.map((b) => b.rect)) : null;
}
// 文字が縦向きに見えるボックスか（横向きから 45° を超えて回っている）。文字のカーソルを横向きの形にする
export function isVertical(b) {
  const a = Math.abs((b?.rotate || 0) % 180);
  return a > 45 && a < 135;
}
// 回したボックスの見た目の範囲（回した四角を囲む、傾いていない四角）
export function visRect(b) {
  const r = b.rect;
  if (!b?.rotate) return r;
  const a = (b.rotate * Math.PI) / 180;
  const c = Math.abs(Math.cos(a));
  const sn = Math.abs(Math.sin(a));
  const w = r.w * c + r.h * sn;
  const h = r.w * sn + r.h * c;
  return { x: r.x + r.w / 2 - w / 2, y: r.y + r.h / 2 - h / 2, w, h };
}
// 選んだ印の範囲。1 つなら回す前の四角（印ごと回す）、複数なら回した見た目の範囲を囲む
export function selectionViewRect() {
  const bs = (S.sel || []).map(findBox).filter(Boolean);
  if (bs.length === 1) return bs[0].rect;
  return bs.length ? unionRect(bs.map(visRect)) : null;
}

// 拡大・位置合わせ。拡大は、いま見えている左上の点を動かさずに右下へ広げる。拡大したらスクロールで全体を見られる
export function applyView() {
  const frame = $('#frame');
  const doc = frame.contentDocument;
  const sec = doc?.querySelector('section.slide');
  const slide = curSlide();
  if (!sec || !slide) return;
  const win = doc.defaultView;
  const R = slide.rect;
  const ppu = S.ppu;
  const m = 24;
  const fw = frame.clientWidth;
  const fh = frame.clientHeight;
  const base = Math.min((fw - 2 * m) / (R.w * ppu), (fh - 2 * m) / (R.h * ppu));
  const s = base * (S.zoom || 1);
  const W = R.w * ppu * s;
  const H = R.h * ppu * s;
  // 収まる向きは中央に、はみ出す向きは余白 m から並べる
  const offX = W + 2 * m <= fw ? (fw - W) / 2 : m;
  const offY = H + 2 * m <= fh ? (fh - H) / 2 : m;
  sec.style.transformOrigin = '0 0';
  sec.style.transform = `translate(${offX}px, ${offY}px) scale(${s})`;
  const prev = S.view;
  let sx = S.scroll?.x || 0;
  let sy = S.scroll?.y || 0;
  const t = S.scrollTarget;
  if (t) {
    // 虫眼鏡：選んだボックスの左上を、プレビューの左上（余白 m）に置く。右下の端のボックスでも寄せられるよう、スクロールできる広さを足す
    sx = offX + t.x * ppu * s - m;
    sy = offY + t.y * ppu * s - m;
    S.extraSpace = { w: sx + fw, h: sy + fh };
    S.scrollTarget = null;
  }
  const at = S.zoomAt;
  S.zoomAt = null;
  const space = doc.querySelector('.zoom-space');
  const ex = S.extraSpace || { w: 0, h: 0 };
  if (space) Object.assign(space.style, { width: `${Math.max(fw, W + 2 * m, ex.w)}px`, height: `${Math.max(fh, H + 2 * m, ex.h)}px` });
  if (!t && at && prev) {
    // option＋ホイール：マウスの下の点（スライドの上の位置）を、拡大の前後で同じ場所に置く
    const c = at.c || { x: (sx + at.x - prev.offX) / prev.s, y: (sy + at.y - prev.offY) / prev.s };
    sx = c.x * s + offX - at.x;
    sy = c.y * s + offY - at.y;
  } else if (!t && prev && Math.abs(prev.s - s) > 1e-9) {
    // 見えている左上の点（スライドの上の位置）を、拡大の前後で同じ場所に置く
    // 左上の角がまだ見えているとき（100% から広げるときなど）は、左上の角から右下へ広げる
    const px = (sx - prev.offX) / prev.s;
    const py = (sy - prev.offY) / prev.s;
    sx = px > 0 ? px * s + offX : 0;
    sy = py > 0 ? py * s + offY : 0;
  }
  win.scrollTo(sx, sy);
  S.scroll = { x: win.scrollX, y: win.scrollY };
  S.view = { s, offX, offY, r: { x: 0, y: 0 } };
  const selRect = S.dragSel?.rect || selectionViewRect();

  markEmptyGroup(sec, s);
  const selEl = sec.querySelector('.sel');
  // 複数選んだときは、全部を囲む枠は描かない（1 つずつの枠を出す。囲む枠は、間の範囲まで選んだように見える）
  const baseKey = alignBaseKey();
  const mix = isMixSel();
  const manySel = !S.dragSel && (mix || (S.sel || []).filter((p) => findBox(p)).length > 1);
  placeIn(selEl, manySel ? null : selRect, (S.sel || []).length === 1 && S.selected && !S.dragSel ? findBox(S.selected)?.rotate || 0 : 0);
  // 選んだ印：中身が見えるよう、線は少し透かし、塗りはごく薄くする
  selEl.style.outline = `${2 / s}px solid rgba(37, 99, 235, .5)`;
  selEl.style.background = 'rgba(37, 99, 235, .035)';
  // ⌘クリックで複数選んだときは、1 つずつにも枠を出す（最初に選んだもの＝揃える基準は濃く）
  sec.querySelectorAll('.msel').forEach((x) => x.remove());
  const msel = S.dragSel ? [] : (S.sel || []).map(findBox).filter(Boolean);
  if (msel.length > 1 || (mix && msel.length)) {
    msel.forEach((b, n) => {
      const m = doc.createElement('div');
      m.className = 'msel';
      Object.assign(m.style, { position: 'absolute', pointerEvents: 'none', zIndex: '29' });
      sec.append(m);
      placeIn(m, b.rect, b.rotate || 0);
      m.style.outline = (mix ? baseKey === `b:${b.path}` : n === 0) ? `${2.5 / s}px solid rgba(37, 99, 235, .9)` : `${1.5 / s}px solid rgba(37, 99, 235, .6)`;
    });
  }
  // 回したテキストボックス：選んだ枠も同じ角度で回して見せる。上の真ん中に、回すための T 字のつまみを出す
  const one0 = (S.sel || []).length === 1 && S.selected ? findBox(S.selected) : null;
  const rot0 = one0 && !S.dragSel ? one0.rotate || 0 : 0;
  selEl.style.transformOrigin = 'center';
  selEl.style.transform = rot0 ? `rotate(${rot0}deg)` : '';
  const rk = sec.querySelector('.rotk');
  if (rk) {
    const showK = one0 && one0.src && (isFreeText(one0) || isShape(one0)) && S.layer === 'main' && !S.dragSel;
    placeIn(rk, showK ? one0.rect : null);
    if (showK) {
      if (!rk.firstChild) rk.innerHTML = '<div class="rotk-bar"></div><div class="rotk-knob" title="ドラッグで回転（Shift で 15° 単位）"></div>';
      const bar = 22 / s;
      const kd = 12 / s;
      Object.assign(rk.style, { transformOrigin: 'center', transform: rot0 ? `rotate(${rot0}deg)` : '' });
      Object.assign(rk.firstChild.style, { top: `${-bar}px`, height: `${bar}px`, width: `${1.5 / s}px` });
      Object.assign(rk.lastChild.style, { top: `${-bar - kd}px`, width: `${kd}px`, height: `${kd}px`, borderWidth: `${1.5 / s}px`, boxSizing: 'border-box' });
    }
  }
  // グループの印：選んだボックスがグループに入っていたら、グループ全体（親と子すべて）を点線で囲む
  const gEl = sec.querySelector('.grpsel');
  const gr = S.layer === 'main' && !S.dragSel ? groupRectOfSel() : null;
  placeIn(gEl, gr);
  if (gEl && gr) gEl.style.outline = `${1.5 / s}px dashed rgba(37, 99, 235, .8)`;
  // 右下のつまみ：斜めにドラッグして、選んだボックスを縦横比を保って拡大・縮小する
  for (const rz of sec.querySelectorAll('.rsz')) {
    const c = rz.dataset.c; // 右下のほかは、画像ボックスを 1 つ選んだときだけ
    const ok = !S.dragSel && selRect && S.layer === 'main' && !edFocused() && resizeKind() && (!c || isImageBox(one0));
    rz.style.display = ok ? 'block' : 'none';
    if (ok) {
      const z = 11 / s;
      // 回したボックスでは、回した後の右下の角に置く
      let cx = selRect.x + (c?.includes('w') ? 0 : selRect.w);
      let cy = selRect.y + (c?.includes('n') ? 0 : selRect.h);
      if (rot0) {
        const a = (rot0 * Math.PI) / 180;
        const mx = selRect.x + selRect.w / 2;
        const my = selRect.y + selRect.h / 2;
        const hx = cx - mx;
        const hy = cy - my;
        cx = mx + hx * Math.cos(a) - hy * Math.sin(a);
        cy = my + hx * Math.sin(a) + hy * Math.cos(a);
      }
      Object.assign(rz.style, { left: `${cx * ppu - z / 2}px`, top: `${cy * ppu - z / 2}px`, width: `${z}px`, height: `${z}px`, borderWidth: `${1.5 / s}px` });
    }
  }
  const one = S.selected ? findBox(S.selected) : null;
  $('#btn-split').disabled = !(one && one.src && isLeaf(one) && !one.free);
  $('#btn-split-line').disabled = freeOnly();
  $('#btn-zoom-fit').disabled = !(S.sel || []).length;
  $('#layer').value = S.layer;
  syncDupBtn(one);
  $('#btn-merge').disabled = !((S.sel || []).length > 1 && selectionUnit());
  drawLineHandles();
  drawShapeHandles();
  drawSbSel();
  drawMarkSel();
  drawCopyMark();
  syncSupport();
  syncAlignBar();
  S.selStable = [...(S.sel || [])];
  S.sbStable = [...(S.sbSel || [])];
  S.orderStable = [...(S.objOrder || [])];
  $('#btn-delete').disabled = !((S.sel || []).length > 1 ? selectionUnit() : one && canRemove(one));
}

// 選んだ線に、点（端・曲線の点）の白い丸と、回すつまみ（上の青い丸）を出す
function drawLineHandles() {
  const sec = $('#frame').contentDocument?.querySelector('section.slide');
  if (!sec) return;
  let el = sec.querySelector('svg.lnh');
  const one = S.layer === 'main' && (S.sel || []).length === 1 && S.selected ? findBox(S.selected) : null;
  const a = one?.kind === 'arrow' && one.src ? arrowEl(one) : null;
  if (!a) return el?.remove();
  if (!el) {
    el = sec.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
    el.setAttribute('class', 'lnh');
    sec.append(el);
  }
  el.setAttribute('viewBox', `0 0 ${S.layout.width} ${S.layout.height}`);
  Object.assign(el.style, { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none', zIndex: 13 });
  const sw = pxToUnit(1.5);
  const r = pxToUnit(4.5);
  const hd = rotHandle(one);
  el.innerHTML = `<line x1="${hd.x}" y1="${one.rect.y}" x2="${hd.x}" y2="${hd.y + r * 1.3}" stroke="#2563eb" stroke-width="${sw}"/>`
    + `<circle cx="${hd.x}" cy="${hd.y}" r="${r * 1.3}" fill="#2563eb" stroke="#fff" stroke-width="${sw}"/>`
    + a.pts.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" stroke="#2563eb" stroke-width="${sw}"/>`).join('');
}

// クリックした点を含む、いちばん内側のボックス（分割・格子の間の隙間なら null）
export function canvasPoint(e) {
  const { s, offX, offY } = S.view;
  return { x: (e.pageX - offX) / s / S.ppu, y: (e.pageY - offY) / s / S.ppu };
}
export function leafAt(e) {
  return leafIn(curSlide(), e);
}
// 背景を選んでいるときにも、中身のボックスを探す
export function realLeafAt(e) {
  return leafIn(realSlide(), e);
}
function leafIn(slide, e) {
  if (!slide || !S.view) return null;
  const { x, y } = canvasPoint(e);
  // 自由な位置の要素は、分割の枠の上に重なっているので先に探す（後に置いたものほど上）
  const fr = S.layer === 'main' ? freeAt(slide, x, y) : null;
  if (fr) return fr;
  if (freeOnly()) return null; // フリーレイアウトモード：固定ボックスは背景として扱う
  let best = null;
  for (const b of slide.boxes) {
    const q = b.rect;
    if (x >= q.x && x <= q.x + q.w && y >= q.y && y <= q.y + q.h && (!best || b.depth >= best.depth)) best = b;
  }
  return best && isLeaf(best) ? best : null;
}

