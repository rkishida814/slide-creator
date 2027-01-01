// slide-creator ブラウザ版 エントリポイント（キーボード操作・ツールバー配線・起動）
import { hasObjects } from '../src/core/objects.js';
import { flushFreeType } from './free-type.js';
import { buildPPTX, finishPPTX } from '../src/core/pptx.js';
import { toUnit } from '../src/core/units.js';
import { isGraphSrc } from './graph.js';
import { FolderSource, UrlSource, MemorySource } from './source.js';
import { parse, setProp, replaceNode, getJS } from './edit.js';
import { VERSION } from './version.js';
import { curSlide, S, findBox, status, $ } from './state.js';
import { openSource, anyDirty, rebuild } from './loader.js';
import { select, applyView, isLeaf, setSel, alignFree, selectionViewRect, setZoom, onZoomKey, renderPreview } from './preview.js';
import './autofit.js';
import { finishCurve, setTool, nudgeFree, removeFree, splitDelete, groupSelCheck, canMakeGroup, isFreeText, evenAxes, makeGroup, addGroupChild, leaveGroup, toggleEven } from './canvas-ops.js';
import { redo, undo, fileChanged, within, openSplitGrid, mergeSelection, dupPlan, duplicateRow, removeSelection } from './history-split.js';
import { openGraphEdit, cropDialog, copySelection, pasteSelection, renderProps } from './props.js';
import { startInline, caretAtEnd, caretAtStart, armInline, beginTyping, isArmed, edFocused, releaseFit } from './inline-support.js';
import { clearCopyMark } from './copy-mark.js';
import './align.js';
import { markSel, nudgeMark, removeMark } from './mark-ui.js';
import { sbSelList, sbNudge } from './scalebar-ui.js';
import { canMoveObjs, nudgeObjs, removeObjs, isMixSel } from './objsel.js';
import { setPref } from './editor-prefs.js';
import { isImageBox, pickIntoBox } from './free-layout.js';
import { pickPPTX } from './import-pptx.js';
import { save, exitBgEdit, IDB, exportPPTX, exportPDF, exportPNG, setLayer, initReopen } from './layers-export.js';

// 画像のあるボックスで、画像を見ながらトリミングする画面を開く
export function openImageCrop(b) {
  if (isGraphSrc(b.node?.image)) return openGraphEdit(b);
  const el = curSlide().elements.find((x) => x.path === b.path && x.type === 'image');
  return cropDialog(b, b.node, el);
}
// プレビューの外（サポートパネルなど）を押したのが、直前のプレビューのクリックと同じ位置ですぐ後なら、ダブルクリックとして扱う
export function dblFromLast(e) {
  const c = S.lastClick;
  if (!c || e.button !== 0) return false;
  if (Date.now() - c.t > 500 || Math.hypot(e.screenX - c.x, e.screenY - c.y) > 6) return false;
  S.lastClick = null;
  const b = c.path && findBox(c.path);
  if (!b || S.layer !== 'main') return false;
  const empty = (b.node || {}).image == null;
  if (empty && !isImageBox(b)) return false;
  e.preventDefault();
  e.stopPropagation();
  if (empty) {
    pickIntoBox(b.path);
    return true;
  }
  openImageCrop(b);
  return true;
}
document.addEventListener('mousedown', dblFromLast, true);
// マウスの位置が、書く欄の文字の上（文字の行の範囲）にあるか
export function onGlyph(ed, e) {
  if (!ed.textContent.trim()) return false;
  // 段落の div の枠（横いっぱい）を拾わないよう、文字のノードごとに、文字が占める範囲だけを見る
  const D = ed.ownerDocument;
  const walker = D.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
  const r = D.createRange();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.nodeValue.trim()) continue;
    r.selectNodeContents(n);
    for (const q of r.getClientRects()) {
      if (q.width > 0 && e.clientX >= q.left - 2 && e.clientX <= q.right + 2 && e.clientY >= q.top - 2 && e.clientY <= q.bottom + 2) return true;
    }
  }
  return false;
}


export function onKey(e) {
  if ((e.metaKey || e.ctrlKey) && e.code === 'KeyS') {
    e.preventDefault();
    flushFreeType();
    save();
    return;
  }
  // トリミングなどの画面を開いているあいだのキーは、後ろのスライドの操作にしない
  if (document.querySelector('dialog[open]')) return;
  const tag = (e.target.tagName || '').toLowerCase();
  const mod = e.metaKey || e.ctrlKey;
  // 書く欄でカーソルを出して書いているか（選んだだけの状態なら、キーはボックスの操作にする）
  const writing = e.target.isContentEditable && !isArmed(e.target);
  // ⌘Z・⌘⇧Z：文字を打つ欄で、打ちかけ（まだ書き込んでいない）なら、その欄の中の取り消しにする。
  // それ以外（選択肢・チェック・色・ボタン、打ちかけでない欄）では、アプリの「元に戻す」「やり直す」にする
  if (mod && (e.code === 'KeyZ' || e.code === 'KeyY') && !writing) {
    const typing = (tag === 'textarea' || (tag === 'input' && /^(text|number|search|url|email|tel|password|)$/.test(e.target.type || ''))) && e.target.value !== e.target.dataset.v0;
    if (typing) return;
    e.preventDefault();
    e.target.blur?.();
    if (e.shiftKey || e.code === 'KeyY') redo();
    else undo();
    return;
  }
  if (e.key === 'Tab' && writing && !mod && !e.altKey) return tabKey(e);
  if (['input', 'textarea', 'select'].includes(tag) || writing) return;
  // 曲線を引いている途中：Enter で確定、Esc でやめる
  if (S.curveDraw && (e.key === 'Enter' || e.key === 'Escape')) {
    e.preventDefault();
    if (e.key === 'Enter') return finishCurve();
    return setTool(null);
  }
  if (mod && (e.code === 'KeyZ' || e.code === 'KeyY')) {
    e.preventDefault();
    if (e.shiftKey || e.code === 'KeyY') redo();
    else undo();
    return;
  }
  if (S.layer === 'bg' && mod && (e.code === 'KeyC' || e.code === 'KeyV')) return;
  // 設定欄などの文字を選んでいるときの ⌘C は、ふつうの文字のコピーにする（ボックスのコピーにしない）
  const tsel = e.target.ownerDocument === document ? window.getSelection() : null;
  if (mod && e.code === 'KeyC' && tsel && !tsel.isCollapsed && String(tsel).trim()) return;
  if (mod && e.code === 'KeyC' && (S.sel || []).length) {
    e.preventDefault();
    copySelection();
    return;
  }
  if (mod && e.code === 'KeyV' && ((S.sel || []).length || S.clip?.free)) {
    if (!S.clip) {
      if (isArmed(e.target)) return; // コピーしてあるのは文字：ブラウザの貼り付けで、選んだボックスの文頭に入れる
      e.preventDefault();
      return status('先にコピーしてください（ボックスを選択して ⌘C）', true);
    }
    e.preventDefault();
    pasteSelection();
    return;
  }
  // テキストボックスの道具：縦線が出るまで（マウスが図の外）に打った文字を、選んでいるボックスに入れない
  if (S.tool === 'text' && !mod && e.key.length === 1) return e.preventDefault();
  // 選んだだけの状態（カーソルを出していない）での操作
  const one1 = S.layer === 'main' && (S.sel || []).length === 1 && S.selected ? findBox(S.selected) : null;
  // 矢印キー：自由な位置の要素を少しずつ動かす（Shift を押しながらだと大きく。グループの子は、等間隔なら間隔をそろえたまま動かす。⌥ を押しながらだと、その子だけを動かす）
  const dirK = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  // 自由な位置の要素を含めて、いくつも選んでいるとき：まとめて動かす
  if (!mod && dirK && canMoveObjs()) {
    e.preventDefault();
    const step = toUnit(e.shiftKey ? '1cm' : '0.02cm', S.layout.unit);
    return nudgeObjs(dirK[0] * step, dirK[1] * step);
  }
  // スライドの外側からの矩形選択の途中：Esc で中止する（選択は変えない）
  if (e.key === 'Escape' && S.marginPick) {
    e.preventDefault();
    S.marginPick = false;
    return;
  }
  // 画像上の四角を選んでいるとき：矢印キーで動かす、Delete で削除、Esc で選択を外す
  if (!mod && markSel()) {
    if (dirK) {
      e.preventDefault();
      const step = toUnit(e.shiftKey ? '1cm' : '0.02cm', S.layout.unit);
      return nudgeMark(dirK[0] * step, dirK[1] * step);
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      if (!e.repeat) removeMark();
      return;
    }
    if (e.key === 'Escape') return select(null);
  }
  // スケールバーを選んでいるとき：矢印キーで、画面の 1 画素ずつ動かす（Shift で 10 画素）。画像からはみ出さない範囲。押し続けた分は ⌘Z 1 回で戻る。
  // 画素より細かく動かすと、文字は画素にそろえて描かれるので 2 回に 1 回しか動かず、線と交互に動いて見える。画素ちょうどなら両方が毎回同じだけ動く
  if (S.layer === 'main' && !mod && dirK && sbSelList().length) {
    e.preventDefault();
    const step = (e.shiftKey ? 10 : 1) / ((S.view?.s || 1) * S.ppu * (window.devicePixelRatio || 1));
    return sbNudge(dirK[0] * step, dirK[1] * step);
  }
  if (one1 && !mod && dirK && one1.free && one1.src) {
    e.preventDefault();
    const step = toUnit(e.shiftKey ? '1cm' : '0.02cm', S.layout.unit);
    return nudgeFree(one1, dirK[0] * step, dirK[1] * step, e.altKey);
  }
  // 固定ボックスを 1 つ選択中（文字カーソルが出ていないとき）：矢印キーでその向きに隣接する固定ボックスへ選択を移す
  if (one1 && !mod && !e.altKey && !e.shiftKey && dirK && !one1.free) {
    if (!edFocused()) {
      e.preventDefault();
      const next = neighborBox(one1, dirK[0], dirK[1]);
      if (next) {
        select(next.path);
        // クリックで選んだときと同じ「選んだだけの状態」にし、移動先ですぐ文字入力・Enter・F2 ができるようにする
        startInline({ focus: false });
        $('#frame')?.focus({ preventScroll: true });
        armInline();
      }
      return;
    }
  }
  if (one1 && !mod && !e.altKey) {
    // 文字を打つと、カーソルを出して、文頭から入れる（上書きはしない）。Enter・F2 は、末尾にカーソルを出すだけ
    // （ボタンなどにキーの入力が向いているときは打たない。プレビューか画面の地の部分に向いているときだけ）
    const armed = isArmed(e.target);
    const onBody = armed || e.target === e.target.ownerDocument?.body || e.target === e.target.ownerDocument?.documentElement || e.target === $('#frame');
    // 置いたばかりのテキストボックス：書く欄は描き直しが終わってからできる。それまでに打った文字は覚えておき、できた欄に入れる
    if (!S.inline && S.nextFrame && one1.free && !['arrow', 'shape'].includes(one1.kind) && !e.isComposing && onBody && e.key.length === 1) {
      e.preventDefault();
      S.fitPending = true;
      S.typeQueue.push(['text', e.key]);
      return;
    }
    if (S.inline && S.inline.path === one1.path && !e.isComposing && onBody) {
      if (e.key === 'Enter' || e.key === 'F2') {
        e.preventDefault();
        return caretAtEnd();
      }
      // 書く欄で文字を待っているとき：打った文字は、ブラウザがそのまま書く欄の文頭に入れる（日本語入力の変換も始まる）
      if (armed && (e.key.length === 1 || e.key === 'Process' || e.keyCode === 229)) return beginTyping(e.target);
      if (e.key.length === 1) {
        e.preventDefault();
        caretAtStart();
        S.inline?.ed.ownerDocument.execCommand('insertText', false, e.key);
        return;
      }
      // 日本語入力：カーソルを出し、変換はその欄で続ける
      if (e.key === 'Process') return caretAtStart();
    }
  }
  if ((e.key === 'Backspace' || e.key === 'Delete') && !mod && ((S.sel || []).length || (S.layer === 'main' && sbSelList().length)) && S.layer !== 'bg') {
    e.preventDefault();
    // 押し続けた分では消さない（トリミングの画面を Backspace で閉じたあと、押したままでボックスの中身まで消えるのを防ぐ）
    if (!e.repeat) clearSelection();
    return;
  }
  if (e.key === 'Escape') {
    clearCopyMark();
    if (S.tool) return setTool(null);
    if ((S.sbSel || []).length) {
      S.sbSel = [];
      return select(null);
    }
    if (S.layer === 'bg' && !(S.sel || []).length) return exitBgEdit();
    select(null);
  }
}

// 固定ボックスに書いている途中の Tab：右隣（Shift+Tab は左隣）のボックスに移り、続けて書けるようにする。隣が無ければ、そのまま書き続ける。
// 変換中の Tab（候補選び）と、自由な位置のテキストボックスでは何もしない
function tabKey(e) {
  const path = S.inline?.path ?? S.inlineRestore?.path;
  const box = path && S.layer === 'main' ? findBox(path) : null;
  if (e.isComposing || e.keyCode === 229 || !box || box.free) return;
  e.preventDefault();
  const dx = e.shiftKey ? -1 : 1;
  if (S.inline && !S.fitPending && !S.moveHold) return void moveByTab(dx);
  // 描き直している途中：打った順に覚えておき、描き直したあとに移る
  if (!S.fitPending && !S.moveHold) holdTyping();
  S.typeQueue.push(['tab', dx]);
}
// 描き直しが終わるまで、打った文字を待たせる（終わらなかったときも、2 秒で入れる）
function holdTyping() {
  const t = {};
  S.moveHold = t;
  setTimeout(() => {
    if (S.moveHold !== t) return;
    S.moveHold = null;
    releaseFit();
  }, 2000);
}
// いま書いているボックスの隣へ移り、文字の末尾にカーソルを出す。移ったら true
export function moveByTab(dx) {
  const box = S.inline && findBox(S.inline.path);
  const next = box && !box.free ? neighborBox(box, dx, 0) : null;
  if (!next) return false;
  // 移ると、書いていた文字を書き込んで描き直す。そのあいだに打った文字は待たせ、描き直したあとに移った先へ入れる
  const h0 = S.hist?.[S.histI];
  const dirty = S.inlineDirty;
  holdTyping();
  select(next.path);
  startInline({ focus: true });
  if (!dirty && S.hist?.[S.histI] === h0) {
    S.moveHold = null; // 書き込むものが無く、描き直さない
    releaseFit();
  }
  return true;
}

// 指定した向き (dx, dy) に隣接する固定ボックス（葉）を、画面上の位置関係だけで探す
function neighborBox(box, dx, dy) {
  const slide = curSlide();
  if (!slide) return null;
  const r = box.rect;
  const eps = 0.05;
  const rcx = r.x + r.w / 2;
  const rcy = r.y + r.h / 2;
  let best = null;
  for (const b of slide.boxes || []) {
    if (b.path === box.path || b.free || !isLeaf(b)) continue;
    const c = b.rect;
    let dist;
    let overlap;
    let cross;
    let tie;
    if (dx !== 0) {
      if (dx > 0 ? c.x < r.x + r.w - eps : c.x + c.w > r.x + eps) continue;
      overlap = Math.min(r.y + r.h, c.y + c.h) - Math.max(r.y, c.y);
      if (overlap <= eps) continue;
      dist = dx > 0 ? Math.max(0, c.x - (r.x + r.w)) : Math.max(0, r.x - (c.x + c.w));
      cross = Math.abs(c.y + c.h / 2 - rcy);
      tie = c.y;
    } else {
      if (dy > 0 ? c.y < r.y + r.h - eps : c.y + c.h > r.y + eps) continue;
      overlap = Math.min(r.x + r.w, c.x + c.w) - Math.max(r.x, c.x);
      if (overlap <= eps) continue;
      dist = dy > 0 ? Math.max(0, c.y - (r.y + r.h)) : Math.max(0, r.y - (c.y + c.h));
      cross = Math.abs(c.x + c.w / 2 - rcx);
      tie = c.x;
    }
    if (!best || dist < best.dist - eps || (Math.abs(dist - best.dist) <= eps && (cross < best.cross - eps || (Math.abs(cross - best.cross) <= eps && tie < best.tie)))) {
      best = { b, dist, cross, tie };
    }
  }
  return best ? best.b : null;
}

// 選んだボックス（複数も）の中身を消して、空のテキストボックスにする。ボックスの大きさ・余白・背景・枠線・文字の設定は残す
const CLEAR_KEYS = ['image', 'image_padding', 'image_border', 'image_brightness', 'image_contrast', 'image_transparency', 'image_rotate', 'image_flip', 'crop', 'crop_rotate', 'image_cutout', 'image_align', 'image_valign', 'image_keep_box', 'image_marks', 'objects', 'objects_ratio', 'scalebar', 'fit', 'split', 'children', 'ratio', 'gap', 'grid', 'items', 'icon', 'icon_size', 'text_bg', 'from_layout'];
function clearSelection() {
  if (S.layer === 'main' && sbSelList().length) return removeObjs(emptyBoxes); // スケールバー（いっしょに選んだボックス・線も）
  const one = S.selected ? findBox(S.selected) : null;
  // グループのテキストボックスに文字があるときは、文字だけを消し、ボックスは残す
  if (one?.free && (S.sel || []).length === 1 && !splitDelete([one]).empty.length) return removeFree(one); // 自由な位置の要素は、要素ごと消す
  // 自由な位置の要素だけをいくつも選んでいたら、まとめて消す（後ろの番号から消して、番号がずれないようにする）
  const frees = (S.sel || []).map(findBox).filter(Boolean);
  if (frees.length && frees.every((b) => b.free && b.src)) {
    const files = new Set();
    const { empty, drop } = splitDelete(frees);
    for (const b of empty) {
      setProp(S.files[b.src.file].doc, b.src.path, 'text', '');
      files.add(b.src.file);
    }
    for (const b of [...drop].sort((a, c) => c.src.path[c.src.path.length - 1] - a.src.path[a.src.path.length - 1])) {
      S.files[b.src.file].doc.deleteIn(b.src.path);
      files.add(b.src.file);
    }
    if (drop.length) setSel([]); // 消すと、後ろの要素の番号がずれるため
    const msg = [empty.length ? `${empty.length} 個のテキストボックスの内容を削除しました（ボックスも削除するには、再度 Delete）` : '', drop.length ? `${drop.length} 個を削除しました（⌘Z で元に戻せます）` : ''].filter(Boolean).join('。');
    return Promise.all([...files].map((f) => fileChanged(f))).then(() => status(msg));
  }
  const targets = emptyTargets((S.sel || []).map(findBox).filter(Boolean));
  if (!targets.length) return;
  const files = emptyBoxes(targets);
  const sel = S.sel;
  return Promise.all([...files].map((f) => fileChanged(f))).then(() => {
    setSel(sel.filter((p) => findBox(p)));
    applyView();
    renderProps();
    status(targets.length > 1 ? `${targets.length} 個のボックスの内容を削除しました` : 'ボックスの内容を削除しました');
  });
}
// 選んだボックス（分割の枠なら、中のボックス全部）のうち、中身があるもの
function emptyTargets(boxes) {
  const leaves = [...new Set(boxes.flatMap((b) => curSlide().boxes.filter((x) => isLeaf(x) && within(x, b))))];
  return leaves.filter((b) => b.src && !(b.kind === 'text' && String(b.node?.text ?? '') === '' && !hasObjects(b.node)));
}
// 中身を消して空のボックスにする。描き直しは、返したファイルについて呼び出し側で行う
function emptyBoxes(boxes) {
  const targets = emptyTargets(boxes);
  const files = new Set();
  for (const b of targets) {
    const { file, path, mode } = b.src;
    const doc = S.files[file].doc;
    if (mode === 'direct') {
      let cur = getJS(doc, path);
      if (typeof cur === 'string') cur = {};
      const keep = cur && typeof cur === 'object' ? Object.fromEntries(Object.entries(cur).filter(([k]) => !CLEAR_KEYS.includes(k) && k !== 'text')) : {};
      replaceNode(doc, path, { ...keep, text: '' });
    } else {
      // 型の値を打ち消すため、ほかの種類の中身は null にする
      for (const k of CLEAR_KEYS) setProp(doc, path, k, null);
      setProp(doc, path, 'text', '');
    }
    files.add(file);
  }
  return files;
}


$('#btn-open').onclick = async () => {
  try {
    const src = await FolderSource.pick();
    // layout.yaml が無いフォルダは、聞かずに新しく作る
    if (!(await src.exists('layout.yaml'))) await src.writeFile('layout.yaml', await (await fetch('../templates/init.yaml')).text());
    IDB.set('lastFolder', src.handle).catch(() => {});
    openSource(src);
  } catch (e) {
    if (e.name !== 'AbortError') status(e.message, true);
  }
};
// フォルダを選ばずに新しく作る。保存するときに保存先のフォルダを選ぶ
$('#btn-new').onclick = async () => {
  try {
    const tpl = await (await fetch('../templates/init.yaml')).text();
    openSource(new MemorySource('新しいスライド', { 'layout.yaml': tpl }));
  } catch (e) {
    status(e.message, true);
  }
};
// PowerPoint のファイルを選び、取り込むスライドを選ぶ
$('#btn-import-pptx').onclick = pickPPTX;
// 「フォルダを開く」の下の一覧は、どれかを押したら閉じる（マウスを外して乗せ直すと、また出る）
const openMenu = $('.open-menu');
openMenu.addEventListener('click', () => openMenu.classList.add('shut'));
openMenu.addEventListener('mouseleave', () => openMenu.classList.remove('shut'));
// 左の設定欄を畳む・開く（開いたときは既定で畳んである）
$('#btn-aside').onclick = () => {
  const a = $('aside');
  const c = a.classList.toggle('collapsed');
  $('#btn-aside').title = c ? '設定パネルを表示' : '設定パネルを非表示';
  $('#btn-aside').textContent = c ? '»' : '«';
  applyView();
};
$('#btn-save').onclick = save;
// 書き出す形式は、前回選んだものを layout.yaml に覚えておく。閉じているときは短い名前（PPTX / PDF / PNG）だけ出し、開いたときに説明を出す
const exportKind = $('#export-kind');
const showExportFull = () => {
  for (const o of exportKind.options) o.textContent = o.dataset.full || o.textContent;
};
const showExportShort = () => {
  for (const o of exportKind.options) o.textContent = o.selected ? (o.dataset.short || o.textContent) : (o.dataset.full || o.textContent);
};
showExportShort();
exportKind.addEventListener('mousedown', showExportFull);
exportKind.addEventListener('focus', showExportFull);
exportKind.addEventListener('blur', showExportShort);
exportKind.onchange = () => {
  setPref('export_kind', exportKind.value);
  showExportShort();
};
$('#btn-export').onclick = () => ({ pptx: exportPPTX, pdf: exportPDF, png: exportPNG })[$('#export-kind').value]?.();
$('#btn-split').onclick = () => openSplitGrid();
$('#btn-merge').onclick = () => mergeSelection();
// 「複製して追加」ボタン：自由な位置のテキストボックスを 1 つ選んでいるときは、グループ追加（子なら、グループ離脱）にする
function dupMode(one) {
  if (S.layer !== 'main' || isMixSel()) return null;
  // グループのテキストボックスを、同じ並びでいくつも選んでいるときは、等間隔モードの切り替え
  if ((S.sel || []).length > 1) {
    const bs = S.sel.map(findBox).filter(Boolean);
    const ok = groupSelCheck(bs);
    if (typeof ok === 'object' && ok.axis) return 'even';
    return canMakeGroup(bs) ? 'make' : null;
  }
  if (!isFreeText(one) || (S.sel || []).length !== 1) return null;
  return one.node?.group ? 'leave' : 'group';
}
function evenSel() {
  const ok = groupSelCheck((S.sel || []).map(findBox).filter(Boolean));
  return typeof ok === 'object' && ok.axis ? ok : null;
}
export function syncDupBtn(one) {
  // テキストボックスを 2 つ以上選んでいるときだけ、「左端を合わせる」「上端を合わせる」を出す
  const sb = (S.sel || []).map(findBox).filter(Boolean);
  const canAlign = S.layer === 'main' && !isMixSel() && sb.length > 1 && sb.every(isFreeText);
  $('#btn-align-x').hidden = !canAlign;
  $('#btn-align-y').hidden = !canAlign;
  const b = $('#btn-dup');
  if (!b.dataset.label) {
    b.dataset.label = b.textContent;
    b.dataset.tip = b.title;
  }
  const m = dupMode(one);
  const ev = m === 'even' ? evenSel() : null;
  const evOn = !!(ev && evenAxes(ev.root).length);
  b.classList.toggle('on', evOn);
  b.textContent = { make: 'グループ化', group: 'グループ追加', leave: 'グループ離脱', even: evOn ? '等間隔モード：オン' : '等間隔モード' }[m] || b.dataset.label;
  b.title = {
    even: evOn ? '個別移動に切り替え（ドラッグした子のみ移動）' : 'グループの間隔を現在の平均に統一（親は固定）。以後、子のドラッグで等間隔のまま間隔を変更',
    group: '下・右・上・左の順に、空いている場所に子のテキストボックスを追加（文字は複製。移動は親の左上を基準に上下左右のみ）',
    leave: 'このテキストボックスのグループを解除',
    make: '選択したテキストボックスをグループ化（最上部のボックスが親。親の移動で全体が移動）',
  }[m] || b.dataset.tip;
  b.disabled = !(m || dupPlan());
}
$('#btn-dup').onclick = () => {
  const one = S.selected ? findBox(S.selected) : null;
  const m = dupMode(one);
  if (m === 'make') return makeGroup((S.sel || []).map(findBox).filter(Boolean));
  if (m === 'group') return addGroupChild(one);
  if (m === 'leave') return leaveGroup(one);
  if (m === 'even') {
    const ev = evenSel();
    return ev && toggleEven(ev.root);
  }
  return duplicateRow();
};
$('#btn-delete').onclick = () => removeSelection();
$('#btn-align-x').onclick = () => alignFree((S.sel || []).map(findBox).filter(Boolean), 'x');
$('#btn-align-y').onclick = () => alignFree((S.sel || []).map(findBox).filter(Boolean), 'y');
$('#btn-add-text').onclick = () => setTool('text');
$('#btn-add-arrow').onclick = () => setTool('arrow');
// 画面の上のマウスの位置（書式パネルを、マウスの下から逃がさずに動かすため）
document.addEventListener('mousemove', (e) => (S.mouseXY = [e.clientX, e.clientY]), { passive: true });
// 線の種類（矢印・直線・曲線）を選んだら、その線を引く道具にする
$('#line-kind').onchange = () => {
  S.lineKind = $('#line-kind').value;
  if (S.tool === 'arrow') S.tool = null;
  setTool('arrow');
};
$('#btn-split-line').onclick = () => setTool('line');
// 虫眼鏡：選んだボックスを左上に寄せ、いまの縦横比のまま、縦か横がプレビューいっぱいになるまで拡大する（つまみもそこまで動く）
$('#btn-zoom-fit').onclick = () => {
  const r = S.dragSel?.rect || selectionViewRect();
  const slide = curSlide();
  if (!r || !slide || !S.ppu) return;
  const frame = $('#frame');
  const m = 24;
  const fw = frame.clientWidth;
  const fh = frame.clientHeight;
  const R = slide.rect;
  const base = Math.min((fw - 2 * m) / (R.w * S.ppu), (fh - 2 * m) / (R.h * S.ppu));
  const z = Math.min((fw - 2 * m) / (r.w * S.ppu * base), (fh - 2 * m) / (r.h * S.ppu * base));
  setZoom(Math.max(1, Math.min(8, z)));
  S.scrollTarget = { x: r.x, y: r.y };
  applyView();
};
$('#zoom').oninput = (e) => {
  S.extraSpace = null;
  setZoom(+e.target.value / 100);
  applyView();
};
$('#layer').onchange = (e) => setLayer(e.target.value);
// 「ボックスの線を表示」の入り切りは、layout.yaml に覚え、次に開いたときも同じにする
$('#chk-outline').onchange = (e) => {
  S.outline = e.target.checked;
  setPref('outline', S.outline);
  renderPreview();
};
document.addEventListener('keydown', onZoomKey, true);
document.addEventListener('keydown', onKey);
// 文字を打つ欄の、カーソルを入れた時点（または書き込んだ時点）の値。⌘Z で、打ちかけかどうかを見分ける
document.addEventListener('focusin', (e) => {
  if (e.target.matches?.('input, textarea')) e.target.dataset.v0 = e.target.value;
});
document.addEventListener('change', (e) => {
  if (e.target.matches?.('input, textarea')) e.target.dataset.v0 = e.target.value;
});
window.addEventListener('resize', () => applyView());
window.addEventListener('beforeunload', (e) => {
  if (anyDirty()) e.preventDefault();
});
// 左上に、いま動いているバージョンを出す。公開されている最新（version.js をキャッシュを使わずに読み直したもの）と違えば、
// 古いと知らせ、押すと読み込み直す
function showVersion() {
  const el = $('#version');
  if (!el) return;
  el.textContent = VERSION;
  el.title = '現在のバージョン';
  // 開いたときだけでなく、2 分ごとと、タブに戻ったときにも確かめる（開いたままのページが、公開された新しい版に気づくように）
  if (!showVersion.timer) {
    showVersion.timer = setInterval(() => !el.classList.contains('old') && showVersion(), 120000);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && !el.classList.contains('old') && showVersion());
  }
  fetch(new URL('version.js', import.meta.url), { cache: 'no-store' })
    .then((r) => (r.ok ? r.text() : ''))
    .then((t) => {
      const latest = t.match(/VERSION = '([^']*)'/)?.[1];
      if (!latest || latest === VERSION) return;
      el.textContent = `${VERSION} ← 最新は ${latest}`;
      el.title = 'クリックで再読み込みし、最新版に更新（未保存の変更がある場合は、先に保存してください）';
      el.classList.add('old');
      // Chrome の読み込み直しは、ページ本体しか新しくせず、app.js などはキャッシュの古いものを使う。
      // このページが読み込んだ同じサイトのファイルを、キャッシュを使わずに取り直してから読み込み直す
      el.onclick = async () => {
        el.textContent = '最新版を読み込み中…';
        const urls = new Set([location.href, ...performance.getEntriesByType('resource').map((x) => x.name)]);
        await Promise.all([...urls].filter((u) => u.startsWith(location.origin)).map((u) => fetch(u, { cache: 'reload' }).catch(() => {})));
        location.reload();
      };
    })
    .catch(() => {});
}

initReopen();
showVersion();
window.slideCreator = { state: S, openSource, UrlSource, buildPPTX, finishPPTX, parse, rebuild, setSel, removeSelection, mergeSelection, curSlide }; // 開発者ツールからの確認用
// 開発用：URL に ?demo を付けると examples/demo を開く（画面にボタンは出さない）
if (new URLSearchParams(location.search).has('demo')) openSource(new UrlSource('../examples/demo/', 'demo'));
