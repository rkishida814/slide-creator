// インライン文字入力・リッチテキスト制御・書式サポートパネル
import { moveByTab } from './app.js';
import { markCopiedText, clearCopyMark, drawCopyMark } from './copy-mark.js';
import { ARROW_DEFAULT, LINE_LABEL, SHAPE_LABEL, alignNow, dashOf } from '../src/core/layout.js';
import { dashArray } from '../src/core/linegeom.js';
import { DEFAULT_FONT, DEFAULT_FONT_JA, JA_CHARS, glowOf, textCSS } from '../src/core/html.js';
import { richToHTML, paragraphs, bulletType, underlineHTML, paraSpaceOf, glowTag, gradSpan } from '../src/core/richtext.js';
import { defaultPadding, imagePadding, backgroundPadding, isBgTree, parseBox, convert } from '../src/core/units.js';
import { isGraphSrc } from './graph.js';
import { setProp } from './edit.js';
import { DEFAULT_SIZE, h, S, normColor, numEl, usedColors, candColors, anyColorBtn, trackPicker, row, status, $, findBox, selectEl, curSlide, btn, checkEl, H_OPTS, V_OPTS, FONT_OPTS, JA_FONT_OPTS } from './state.js';
import { loadImage } from './loader.js';
import { select, setSel, renderPreview, isLeaf, placeIn, frameEl, isVertical } from './preview.js';
import { refitImageHeights, fitTextBelow, unfitTextBelow, SPLIT_SIDES, setSplitSide } from './autofit.js';
import { isImageBox } from './free-layout.js';
import { pref, setPref } from './editor-prefs.js';
import { arrowEl, setLineKind, HEAD_OPTS, HEAD_SIZE_OPTS, isFreeText, rotField } from './canvas-ops.js';
import { plain, redo, undo, edit, editOne, fileChanged, editMany } from './history-split.js';
import { pickImageFile, pasteSelection, copySelection, pickBtn, setBoxImage, adjMenuContent, turnImage, padValue, setGraphFixed, INSET_LABEL, insetPairs } from './props.js';
import { ALIGN_ICONS, textFormat } from './align.js';
import { textNext, textNextPairs, isTextKey, borderNext } from './last-style.js';
import { gradField, paintCSS } from './gradient-ui.js';
import { isGrad, solidOf } from '../src/core/gradient.js';
import { sbSelList, buildSbSupport, fitSupportLabels } from './scalebar-ui.js';

// ▾ のメニューが画面の下にはみ出すときは、上に開く。上にも入りきらなければ、広いほうに開いてスクロールできるようにする
function fitMenu(menu) {
  menu.style.top = menu.style.bottom = menu.style.maxHeight = menu.style.overflowY = '';
  const r = menu.getBoundingClientRect();
  const below = innerHeight - r.top - 8;
  if (r.height <= below) return;
  const host = menu.offsetParent?.getBoundingClientRect();
  const above = host ? host.top - 8 : 0;
  if (above > below) {
    menu.style.top = 'auto';
    menu.style.bottom = '100%';
  }
  const room = Math.max(above, below);
  if (r.height > room) {
    menu.style.maxHeight = `${Math.max(120, room)}px`;
    menu.style.overflowY = 'auto';
  }
}

// 文字の書式の道具（サポートパネルの書式のボタンと、文字を書く欄の操作）。
// 書く欄（ed）は、プレビューの中の文字の要素で、プレビューを描き直すたびに attach で差し替える。
// D は ed のある文書（プレビューの中の文書）。選んだ範囲・execCommand は D で扱う
//   opts.base()：ボックスの文字の大きさ（pt）
//   opts.shownSize()：文字を選んでいないときに、大きさの欄に出す値（全部の文字に付けた大きさがあれば、それ）
//   opts.onBaseSize(n) / onBoxColor(c) / onBoxToggle('bold' | 'italic')：文字を選んでいないときに、ボックス全体を変える
function textCtl(opts, onCommit) {
  const baseNow = () => opts.base() || DEFAULT_SIZE;
  // 文字を選んでいないときに、大きさの欄に出す値
  const shownSize = () => opts.shownSize?.() || baseNow();
  const bar = h('div', 'rich-bar');
  let ed = null;
  let D = document;
  let last = null;
  let timer = null;
  let composing = false;
  const commit = () => {
    clearTimeout(timer);
    if (!ed) return;
    const v = serializeRich(ed);
    if (v === last) return;
    last = v;
    return onCommit(v); // 書き込みが終わる（描き直し終わる）と解決する Promise
  };
  // 書式のボタン（PowerPoint のホームの「フォント」「段落」に似せる）
  // ボタンを押しても、テキストの欄の選択を保つ（mousedown で preventDefault）。▾ のメニューを開くときは選択を覚えておき、付けるときに戻す
  let saved = null;
  const saveSel = () => {
    if (!ed || isArmed(ed)) return;
    const sel = D.getSelection();
    if (sel.rangeCount && ed.contains(sel.getRangeAt(0).commonAncestorContainer)) saved = sel.getRangeAt(0).cloneRange();
  };
  const restoreSel = () => {
    if (!saved || !ed) return false;
    const sel = D.getSelection();
    sel.removeAllRanges();
    sel.addRange(saved);
    return true;
  };
  // カーソルのある上付き・下付きの要素（無ければ null）
  const scriptAt = (r) => {
    const n = r ? (r.startContainer.nodeType === 3 ? r.startContainer.parentElement : r.startContainer) : null;
    const sc = n?.closest?.('sup, sub');
    return sc && ed && ed.contains(sc) ? sc : null;
  };
  // x²・x₂ のボタンを、カーソルが上付き・下付きの中にあるあいだ押した状態に見せる
  const markScript = () => {
    const sc = saved && saved.collapsed ? scriptAt(saved) : null;
    bar.querySelector('.rich-sup')?.classList.toggle('on', sc?.nodeName === 'SUP');
    bar.querySelector('.rich-sub')?.classList.toggle('on', sc?.nodeName === 'SUB');
  };
  // 上付き・下付きの切り替え（カーソルだけのとき）。Chrome に任せると、外したつもりでも続きが上付き・下付きのままになるので、
  // 要素を自分で作る・分ける。カーソルの位置には幅の無い空白（書き出すときに消す）を置き、その中・後ろにカーソルを置く
  const toggleScript = (tag) => {
    if (!saved || !ed.contains(saved.startContainer)) return;
    if (D.activeElement !== ed) ed.focus({ preventScroll: true });
    restoreSel();
    const sel = D.getSelection();
    const r = sel.getRangeAt(0);
    const put = (node) => {
      const c = D.createRange();
      c.setStart(node, 1);
      c.collapse(true);
      sel.removeAllRanges();
      sel.addRange(c);
    };
    const cur = scriptAt(r);
    if (cur) {
      // 外に出る。カーソルが途中なら、そこで 2 つに分ける
      const tail = D.createRange();
      tail.setStart(r.startContainer, r.startOffset);
      tail.setEnd(cur, cur.childNodes.length);
      const frag = tail.extractContents();
      const z = D.createTextNode('\u200b');
      cur.after(z);
      if (frag.textContent.replace(/\u200b/g, '')) {
        const rest = cur.cloneNode(false);
        rest.append(frag);
        z.after(rest);
      }
      if (cur.nodeName.toLowerCase() === tag) {
        put(z);
        S.scriptLive = false;
      } else {
        // 上付きの中で x₂（またはその逆）：反対の付き方に切り替える
        const el = D.createElement(tag);
        const zz = D.createTextNode('\u200b');
        el.append(zz);
        z.after(el);
        put(zz);
        S.scriptLive = true;
      }
    } else {
      const el = D.createElement(tag);
      const z = D.createTextNode('\u200b');
      el.append(z);
      r.insertNode(el);
      put(z);
      S.scriptLive = true;
    }
    saveSel();
    markScript();
  };
  const iconBtn = (cls, html, title, fn) => {
    const b = h('button', `rich-btn ${cls}`);
    b.type = 'button';
    b.innerHTML = html;
    b.title = title;
    b.onmousedown = (e) => {
      e.preventDefault();
      fn();
    };
    return b;
  };
  const exec = (cmd) => () => {
    if (!hasSel() && (cmd === 'bold' || cmd === 'italic') && opts.onBoxToggle) return opts.onBoxToggle(cmd);
    if (!ed) return;
    // 文字を選ばずに x²・x₂ を押したとき：ここから打つ文字の上付き・下付きを、押すたびに入れる・外す
    if ((cmd === 'superscript' || cmd === 'subscript') && !hasSel()) return toggleScript(cmd === 'superscript' ? 'sup' : 'sub');
    restoreSel();
    const wasRange = hasSel();
    D.execCommand('styleWithCSS', false, false);
    D.execCommand(cmd);
    // 選んだ範囲を上付き・下付きにしたら、カーソルをその後ろ（外）に置く。続けて打つ文字は、ふつうの文字にする
    if ((cmd === 'superscript' || cmd === 'subscript') && wasRange) {
      const s = D.getSelection();
      if (s.rangeCount) {
        s.collapseToEnd();
        escapeScript(ed);
      }
    }
    commit();
  };
  // ▾ のメニュー。開くと、テキストの欄の選択を覚えておく
  const menus = [];
  const dropMenu = (title, build) => {
    const wrapM = h('span', 'rich-drop');
    const menu = h('div', 'rich-menu');
    menu.hidden = true;
    const close = () => (menu.hidden = true);
    const arrow = iconBtn('rich-arrow', '▾', title, () => {
      const open = menu.hidden;
      menus.forEach((m) => (m.hidden = true));
      // 同じパネルのほかのメニュー（画像・余白の上下左右）も閉じる
      wrapM.closest('.support')?.querySelectorAll('.rich-menu').forEach((m) => (m.hidden = true));
      if (open) {
        saveSel();
        menu.innerHTML = '';
        build(menu, close);
        menu.hidden = false;
        fitMenu(menu);
      }
    });
    menus.push(menu);
    wrapM.append(arrow, menu);
    return wrapM;
  };
  const sep = () => h('span', 'rich-sep');

  // 太字・斜体・下線・上付き・下付き
  // 文字の大きさの欄（PowerPoint のフォントサイズの欄）。文字を選んでいれば、その部分の大きさを出して、その部分だけを変える。
  // 選んでいなければ（カーソルだけ・欄の外）、ボックス全体の文字の大きさを変える
  const sizeIn = document.createElement('input');
  sizeIn.type = 'number';
  sizeIn.min = '1';
  sizeIn.step = '1';
  sizeIn.className = 'rich-size';
  sizeIn.title = 'フォントサイズ（pt）。文字の選択時は、選択部分のみ変更';
  sizeIn.value = String(shownSize());
  sizeIn.onchange = () => {
    const n = +sizeIn.value;
    if (!(n > 0)) return;
    if (hasSel()) {
      restoreSel();
      applySize(n);
      saveSel();
      sizeIn.focus(); // 続けて数字を変えられるように、大きさの欄にカーソルを戻す
    } else if (opts.onBaseSize) opts.onBaseSize(n);
  };
  // 範囲 r の始まりの文字の大きさ
  const sizeAt = (r) => {
    const n = r?.startContainer;
    if (!n || !ed || !ed.contains(n)) return shownSize();
    const sp = (n.nodeType === 1 ? n : n.parentElement)?.closest('span.fs');
    return sp && ed.contains(sp) ? +sp.dataset.size : baseNow();
  };
  // テキストの欄で選んだ範囲を覚えておき（大きさの欄を押すと欄の選択が外れるため）、大きさの欄にその大きさを出す
  const onSel = () => {
    if (!bar.isConnected || !ed || isArmed(ed)) return;
    const sel = D.getSelection();
    if (!sel.rangeCount || !ed.contains(sel.getRangeAt(0).startContainer)) return;
    saved = sel.getRangeAt(0).cloneRange();
    if (document.activeElement !== sizeIn) sizeIn.value = String(sizeAt(saved));
    tellSel();
    markScript();
    opts.onSelChange?.();
    // パネルをカーソルの右に置いているときは、カーソルが動いたら追いかける
    if (S.support?.atCaret) requestAnimationFrame(positionSupport);
  };
  // 範囲 r の最初の文字に付いている一部の色（"#RRGGBB" か "gradient(…)"）。付いていなければ null
  const colorAt = (r) => {
    if (!r) return null;
    if (!ed) return null;
    const tw = D.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
    let t = null;
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      if (!n.nodeValue.replace(/​/g, '') || !r.intersectsNode(n)) continue;
      if (n === r.startContainer && r.startOffset >= n.nodeValue.length && !r.collapsed) continue; // 選んだ範囲が、この文字の後ろから始まる
      if (n === r.endContainer && r.endOffset === 0 && !r.collapsed) continue;
      t = n;
      break;
    }
    for (let e = t?.parentElement; e && e !== ed; e = e.parentElement) {
      if (e.dataset?.grad) return e.dataset.grad;
      const raw = e.nodeName === 'FONT' ? e.getAttribute('color') : e.style?.color;
      const x = raw ? toHex6(raw) : null;
      if (x) return x === NO_COLOR.slice(1).toUpperCase() ? null : `#${x}`;
    }
    return null;
  };
  // 選んだ範囲が変わったことを、設定欄の「色」に知らせる（選んだ部分の色を出すため）
  // A の帯に、いまの色（選んだ部分の色。選んでいなければボックス全体の文字の色）を出す
  const shownColor = () => (hasSel() && colorAt(saved)) || (isGrad(opts.boxColor?.()) ? opts.boxColor() : normColor(opts.boxColor?.())) || '#000000';
  const tellSel = () => {
    const b = bar.querySelector('.rich-colorA .bar');
    if (b) b.style.background = paintCSS(shownColor());
  };
  // 文字を選んでいるか（カーソルだけなら false）
  const hasSel = () => !!(ed && saved && !saved.collapsed && ed.contains(saved.commonAncestorContainer));
  const grpSize = h('span', 'rich-group');
  grpSize.append(sizeIn, h('span', 'rich-unit', 'pt'));

  const grpFont = h('span', 'rich-group');
  grpFont.append(
    iconBtn('rich-bold', 'B', '太字', exec('bold')),
    iconBtn('rich-italic', 'I', '斜体', exec('italic')),
    // U：選んだ部分に一重線を付ける。選んだ部分がすでに全部下線なら外す
    iconBtn('rich-under', 'U', '下線（再クリックで解除）', () => applyUnderline(allUnderlined() ? null : { type: 'single' })),
    dropMenu('下線の種類', (menu, close) => {
      const pickU = (u) => {
        restoreSel();
        applyUnderline(u);
        close();
      };
      const item = (html, u) => menu.append(iconBtn('rich-item', html, '', () => pickU(u)));
      item('<u>一重線</u>', { type: 'single' });
      item('<u class="ud">二重線</u>', { type: 'double' });
      // 画像の線：太さを決めてから、Finder で画像を選ぶ。一度選んだ画像（とこの文書で使っている画像の線）は、次から候補に出す
      menu.append(h('div', 'rich-menu-label', '画像の線'));
      const wRow = h('div', 'rich-menu-row');
      const w = numEl(S.lastUnderW ?? 2, '', (v) => (S.lastUnderW = +v > 0 ? +v : 2), 0.5);
      w.min = '0.5';
      w.className = 'rich-w';
      w.oninput = () => (S.lastUnderW = +w.value > 0 ? +w.value : 2);
      wRow.append(h('span', null, '太さ'), w, h('span', null, 'pt'));
      menu.append(wRow);
      menu.append(iconBtn('rich-item', 'Finder から選択…', '', () => {
        const keep = saved;
        close();
        pickImageFile().then((path) => {
          if (!path) return;
          addUnderImg(path);
          saved = keep;
          pickU({ type: 'img', img: path, w: S.lastUnderW ?? 2 });
        });
      }));
      const cands = underImgs();
      if (cands.length) {
        const list = h('div', 'rich-imgs');
        menu.append(list);
        Promise.all(cands.map(loadImage)).then(() => {
          for (const a of cands) {
            const b = iconBtn('rich-item rich-img', '', a, () => pickU({ type: 'img', img: a, w: S.lastUnderW ?? 2 }));
            const line = h('span', 'line');
            line.style.backgroundImage = `url('${S.imageURLs.get(a) || ''}')`;
            b.append(line, h('span', 'name', a.split('/').pop()));
            list.append(b);
          }
        });
      }
    }),
    iconBtn('rich-sup', '<span>x<sup>2</sup></span>', '上付き', exec('superscript')),
    iconBtn('rich-sub', '<span>x<sub>2</sub></span>', '下付き', exec('subscript')),
  );

  // 文字の色：A の帯は、いまの色（選んだ部分の色。選んでいなければボックス全体の文字の色）。
  // A を押すと、任意の色を選ぶ画面がすぐ開く。候補の色とグラデーションは、A に乗せたときだけメニューで出す。
  // 選んだ色は、文字を選んでいればその部分、選んでいなければボックス全体に付ける。
  // メニューは離れると閉じる。メニューの中を押したら、外を押すまで開いたままにする
  // （色を選ぶ画面を開いているあいだや、グラデーションを続けて変えているあいだに、消えないように）
  let colorArrow = null;
  const colorA = iconBtn('rich-colorA', `<span class="a">A</span><span class="bar" style="background:${paintCSS(opts.boxColor?.()) || '#000000'}"></span>`, '', () => {});
  const grpColor = h('span', 'rich-group');
  const setColor = (c) => {
    if (!hasSel()) return opts.onBoxColor?.(c);
    restoreSel();
    applyColor(c);
    tellSel();
  };
  const colorDrop = dropMenu('文字の色', (menu, close) => {
    const sel = hasSel();
    const use = (c) => {
      close();
      setColor(c);
    };
    const sw = h('div', 'rich-swatches');
    for (const c of candColors()) {
      const b = iconBtn('rich-swatch', '', c, () => use(c));
      b.style.background = c;
      sw.append(b);
    }
    const row = h('div', 'rich-menu-row');
    // グラデーション：点や方向を続けて変えられるように、選んでもメニューは閉じない
    const gf = gradField({
      key: 'text', usage: 'text', value: shownColor(), onResize: () => placeColor(),
      onCommit: (v) => {
        if (!sel) return Promise.resolve(opts.onBoxColor?.(v)).then(tellSel);
        if (!restoreSel()) return;
        applyGrad(v);
        saveSel();
        tellSel();
      },
    });
    row.append(anyColorBtn(normColor(solidOf(shownColor())), use), h('span', 'grad-label', 'グラデーション'), gf.btn);
    menu.append(sw, row, gf.panel);
  });
  // ▾ は出さず、A で色のメニューを開く（A を ▾ の位置に置き、メニューを A のすぐ下に開く）
  colorArrow = colorDrop.querySelector('.rich-arrow');
  colorArrow.replaceWith(colorA);
  colorDrop.classList.add('color-drop');
  const colorMenu = colorDrop.querySelector('.rich-menu');
  let colorPinned = false; // メニューの中を押したか
  let colorTimer = null;
  // メニューが道具の並びの右端からはみ出さないよう、はみ出す分だけ左へずらす
  const placeColor = () => {
    colorMenu.style.left = '0';
    const over = colorMenu.getBoundingClientRect().right - bar.getBoundingClientRect().right;
    if (over > 0) colorMenu.style.left = `${-Math.ceil(over)}px`;
    fitMenu(colorMenu);
  };
  const openColor = () => {
    colorPinned = false;
    colorArrow.onmousedown(new MouseEvent('mousedown'));
    placeColor();
  };
  // A の上に、見えない色の欄を重ねておく。A を押すと、ブラウザの色を選ぶ画面がそのまま開く
  const colorIn = document.createElement('input');
  colorIn.type = 'color';
  colorIn.className = 'color-press';
  colorIn.onmousedown = () => {
    clearTimeout(colorTimer);
    if (colorIn.pickerOpen()) return; // もう一度押した：閉じるだけ
    saveSel();
    colorIn.value = normColor(solidOf(shownColor()));
    menus.forEach((m) => (m.hidden = true)); // 候補は、色を選ぶ画面と重ねない
  };
  colorIn.onchange = () => setColor(colorIn.value);
  trackPicker(colorIn);
  colorA.before(colorIn);
  colorMenu.addEventListener('mousedown', () => (colorPinned = true), true);
  colorDrop.addEventListener('mouseenter', () => clearTimeout(colorTimer));
  // A に乗せたら候補を出す。色を選ぶ画面が開いていれば、閉じてから出す
  colorIn.addEventListener('mouseenter', (e) => {
    const picker = [colorIn, ...colorMenu.querySelectorAll('input[type=color]')].find((c) => c.pickerOpen?.());
    if (e.buttons || (!colorMenu.hidden && !picker)) return;
    // 通り過ぎただけでは開かない。ほかのメニューを開いて使っているあいだも、開かない
    colorTimer = setTimeout(() => {
      if (picker?.pickerOpen()) picker.closePicker();
      if (colorMenu.hidden && ![...(bar.closest('.support') || bar).querySelectorAll('.rich-menu')].some((m) => !m.hidden)) openColor();
    }, 120);
  });
  colorDrop.addEventListener('mouseleave', () => {
    clearTimeout(colorTimer);
    if (!colorMenu.hidden && !colorPinned) colorTimer = setTimeout(() => !colorPinned && (colorMenu.hidden = true), 300);
  });
  grpColor.append(colorDrop);

  // 箇条書き：カーソルのある段落（選んだ段落）の行頭に「•」を付ける。もう一度押すと外す
  const bulletIcon = '<svg viewBox="0 0 20 16" width="20" height="16"><g fill="currentColor"><circle cx="2.5" cy="3" r="1.6"/><circle cx="2.5" cy="8" r="1.6"/><circle cx="2.5" cy="13" r="1.6"/></g><g stroke="currentColor" stroke-width="1.6"><path d="M7 3h12M7 8h12M7 13h12"/></g></svg>';
  const grpPara = h('span', 'rich-group');
  grpPara.append(
    iconBtn('rich-bullet', bulletIcon, '箇条書き（再クリックで解除）', () => toggleBullet()),
    dropMenu('箇条書きの種類', (menu, close) => {
      const item = (html, type) => menu.append(iconBtn('rich-item', html, '', () => {
        restoreSel();
        setBullet(type);
        close();
      }));
      item('• 通常', 'normal');
      item('不可視', 'hidden');
      opts.bulletMenuExtra?.(menu, close);
    }),
  );

  bar.append(grpFont, sep(), grpColor, sep(), grpSize, grpPara);
  // メニューの外を押したら閉じる（欄が画面から消えたら、この見張りも外す）
  const outside = (e) => {
    if (!bar.isConnected) return document.removeEventListener('mousedown', outside);
    if (!e.target.closest?.('.rich-drop, .rich-colorA')) menus.forEach((m) => (m.hidden = true));
  };
  document.addEventListener('mousedown', outside);

  // 選んだ部分をグラデーションにする。中に付いている一部の色は外す
  const applyGrad = (v) => {
    const ok = wrapSelection('span.gr', () => {
      const tmp = D.createElement('div');
      tmp.innerHTML = gradSpan(v, '');
      return tmp.firstChild;
    }, true, (frag) => {
      for (const x of frag.querySelectorAll('[style], font[color]')) {
        x.style.removeProperty('color');
        x.removeAttribute('color');
      }
    });
    if (!ok) status('色を変更する文字を選択してください', true);
  };
  const applyColor = (value) => {
    if (!ed) return;
    // 選んだ部分のグラデーションを外してから、色を付ける
    if (ed.querySelector('span.gr')) {
      wrapSelection('span.gr', () => {
        const x = D.createElement('span');
        x.className = 'gr';
        return x;
      }, true);
      for (const x of ed.querySelectorAll('span.gr:not([data-grad])')) x.removeAttribute('class');
    }
    D.execCommand('styleWithCSS', false, true);
    D.execCommand('foreColor', false, value);
    D.execCommand('styleWithCSS', false, false);
    commit();
  };

  // 選んだ範囲の段落（ed の直下の div）
  const blocksIn = (r) => {
    const out = [];
    for (const d of ed.children) if (r.intersectsNode(d)) out.push(d);
    if (!out.length) {
      // カーソルが段落の外（ed の直下の文字）にあるときは、段落に包む
      let n = r.startContainer;
      while (n && n.parentNode !== ed) n = n.parentNode;
      if (n && n !== ed) {
        const d = D.createElement('div');
        n.replaceWith(d);
        d.append(n);
        out.push(d);
      }
    }
    return out;
  };

  // 選んだ部分の文字が、全部下線の中にあるか
  const allUnderlined = () => {
    if (!ed) return false;
    const sel = D.getSelection();
    if (!sel.rangeCount) return false;
    const r = sel.getRangeAt(0);
    if (r.collapsed || !ed.contains(r.commonAncestorContainer)) return false;
    const w = D.createTreeWalker(r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer : r.commonAncestorContainer.parentNode, NodeFilter.SHOW_TEXT);
    let any = false;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!r.intersectsNode(n) || !n.nodeValue.replace(/\u200b/g, '')) continue;
      any = true;
      if (!n.parentElement.closest('u')) return false;
    }
    return any;
  };

  // 選んだ範囲を、make() で作る要素で包む（make が null なら外す）。sel は同じ種類の要素（下線・大きさ）を見分ける。
  // 選んだ範囲の中にある同じ種類の要素は外し、外側にある同じ種類の要素からは出す（一部を選んだときは、その前後に残す）。
  // keep なら、包んだあとも同じ文字を選んだままにする。clean(中身) は、包む前に中身を直す処理
  const wrapSelection = (selector, make, keep, clean) => {
    if (!ed) return false;
    const sel = D.getSelection();
    if (!sel.rangeCount) return false;
    const range = sel.getRangeAt(0);
    if (range.collapsed || !ed.contains(range.commonAncestorContainer)) return false;
    const els = [];
    for (const d of blocksIn(range)) {
      const r = D.createRange();
      r.selectNodeContents(d);
      if (d.contains(range.startContainer)) r.setStart(range.startContainer, range.startOffset);
      if (d.contains(range.endContainer)) r.setEnd(range.endContainer, range.endOffset);
      if (r.collapsed) continue;
      const frag = r.extractContents();
      for (const x of frag.querySelectorAll(selector)) x.replaceWith(...x.childNodes);
      clean?.(frag);
      const el = (make && make()) || D.createElement('span');
      el.append(frag);
      r.insertNode(el);
      for (let o = el.parentElement?.closest(selector); o && ed.contains(o); o = el.parentElement?.closest(selector)) {
        const rb = D.createRange();
        rb.setStart(o, 0);
        rb.setEndBefore(el);
        const before = o.cloneNode(false);
        before.append(rb.extractContents());
        const ra = D.createRange();
        ra.setStartAfter(el);
        ra.setEnd(o, o.childNodes.length);
        const after = o.cloneNode(false);
        after.append(ra.extractContents());
        o.replaceWith(before, ...o.childNodes, after);
      }
      els.push(el);
    }
    // 空になった要素を消す
    for (const x of ed.querySelectorAll(selector)) if (!x.textContent) x.remove();
    const nr = D.createRange();
    if (keep && els.length) {
      nr.setStartBefore(els[0]);
      nr.setEndAfter(els[els.length - 1]);
    }
    if (!make) {
      // 外したときは、包んでいた仮の要素をほどく（選択はその前後に置く）
      for (const el of els) el.replaceWith(...el.childNodes);
    }
    sel.removeAllRanges();
    if (keep && els.length && make) sel.addRange(nr);
    commit();
    return true;
  };

  // 下線を付ける（u が null なら外す）。選んだ範囲の、すでにある下線は付け替える
  const applyUnderline = (u) => {
    const ok = wrapSelection('u', u ? () => {
      const tmp = D.createElement('div');
      tmp.innerHTML = underlineHTML(u, '', (src) => S.imageURLs.get(src) || '');
      return tmp.firstChild;
    } : null);
    if (!ok) status('下線を付ける文字を選択してください', true);
  };

  // 一部の文字の大きさ（pt）。ボックスの文字の大きさと同じなら、大きさの指定を外す
  const applySize = (n) => {
    const ok = wrapSelection('span.fs', n === baseNow() ? null : () => {
      const sp = D.createElement('span');
      sp.className = 'fs';
      sp.dataset.size = String(n);
      sp.style.fontSize = `${n}pt`;
      return sp;
    }, true);
    if (!ok) status('サイズを変更する文字を選択してください', true);
  };

  // 段落の間隔を変える段落：選んだ範囲が複数の段落にまたがれば、その範囲の中の段落どうしの間（2 つ目以降の段落の前）。
  // 1 つの段落の中なら、その段落の前。ただし最初の段落の前には間隔を付けないので、最初の段落の中なら次の段落の前
  // （段落が 1 つだけのボックスなら null）。書く欄に範囲もカーソルも無ければ null（ボックス全体の段落の間隔を変える）
  const spaceTargets = () => {
    if (!ed || !saved || !ed.contains(saved.commonAncestorContainer)) return null;
    const ds = blocksIn(saved);
    if (!ds.length) return null;
    if (ds.length > 1) return ds.slice(1);
    if (ds[0] !== ed.firstElementChild) return ds;
    const next = ds[0].nextElementSibling;
    return next ? [next] : null;
  };
  // 選んだ段落の間隔（pt）。段落に書いていなければ、ボックスの段落の間隔。そろっていなければ ''
  const paraSpaceAt = () => {
    const ds = spaceTargets();
    if (!ds) return null;
    const vs = [...new Set(ds.map((d) => (d.dataset.space != null && d.dataset.space !== '' ? +d.dataset.space : opts.boxParaSpace?.() ?? 0)))];
    return vs.length === 1 ? vs[0] : '';
  };
  // 選んだ段落の間隔を n（pt）にする。ボックスの段落の間隔と同じなら、段落に書いた間隔を外す。段落を選んでいなければ false
  const applyParaSpace = (n) => {
    const ds = spaceTargets();
    if (!ds) return false;
    const box = opts.boxParaSpace?.() ?? 0;
    for (const d of ds) {
      if (n === box) delete d.dataset.space;
      else d.dataset.space = String(n);
      d.style.marginTop = d === ed.firstElementChild ? '' : `${n}pt`;
    }
    commit();
    return true;
  };

  // コピー：選んだ部分を、飾り（下付き・色・大きさ・光彩など）ごと覚える。
  // 選んだ部分を囲む飾り（段落の中で、選んだ部分の外側にある <sub> など）も含める。ボックス全体の飾り（太字・斜体・色・光彩）も一緒に覚え、
  // 貼り付ける先のボックスと違えば、貼り付けた部分に付ける
  const CLIP_TYPE = 'application/x-slide-creator-rich';
  const copyRich = (e) => {
    const sel = D.getSelection();
    if (!sel.rangeCount) return false;
    const r = sel.getRangeAt(0);
    if (r.collapsed || !ed.contains(r.commonAncestorContainer)) return false;
    let node = r.cloneContents();
    let anc = r.commonAncestorContainer;
    if (anc.nodeType !== 1) anc = anc.parentNode;
    for (let a = anc; a && a !== ed && a.parentNode !== ed; a = a.parentNode) {
      const c = a.cloneNode(false);
      c.append(node);
      node = c;
    }
    const tmp = D.createElement('div');
    tmp.append(node);
    const clip = { rich: serializeRich(tmp), font: opts.boxFont?.() || {}, plain: sel.toString() };
    S.richClip = clip;
    S.clip = null; // ⌘V で貼るのは、最後にコピーしたもの（前にコピーしたボックスではなく、この文字）
    markCopiedText(ed);
    e.clipboardData.setData('text/plain', clip.plain);
    e.clipboardData.setData(CLIP_TYPE, JSON.stringify(clip));
    e.preventDefault();
    return true;
  };
  // 貼り付け：この道具でコピーした文字なら、飾りごと入れる。ほかから来た文字は、飾りを外して入れる
  const pasteRich = (e) => {
    e.preventDefault();
    const plainIn = e.clipboardData.getData('text/plain');
    // 描き直しを待っているあいだの貼り付けは、打った文字と同じく、順に覚えておいて描き直したあとに入れる
    if (S.fitPending) {
      if (plainIn) S.typeQueue.push(['text', plainIn]);
      return;
    }
    // コピーした自由な位置のテキストボックスは、書く欄にカーソルがあっても、文字ではなくボックスとして貼る
    // （クリップボードの文字が、コピーしたときのものと同じとき。ほかで文字をコピーしたなら、ふつうの文字の貼り付け）
    if (S.clip?.free && (S.clip.plain == null || plainIn === S.clip.plain)) {
      const path = S.inline?.path;
      select(null); // 書く欄を閉じてから貼る
      if (path) setSel([path]); // 画像 1 つなら、このボックスの中に入れる
      return pasteSelection();
    }
    // コピーしたボックスを、空のボックスに貼る（クリックで書く欄が開いているので、⌘V がここに来る）
    if (S.clip && S.inline && (S.clip.plain == null || plainIn === S.clip.plain) && !ed.textContent.replace(/[\u200b\s]/g, '')) {
      const path = S.inline.path;
      select(null); // 書く欄を閉じてから貼る
      setSel([path]);
      return pasteSelection();
    }
    let clip = null;
    try {
      clip = JSON.parse(e.clipboardData.getData(CLIP_TYPE) || 'null');
    } catch {
      clip = null;
    }
    if (!clip && S.richClip && S.richClip.plain === plainIn) clip = S.richClip;
    if (!clip?.rich) return D.execCommand('insertText', false, plainIn);
    // ボックス全体の飾りのうち、貼り付ける先のボックスと違うものを、貼り付ける文字に付ける
    const src = clip.font || {};
    const tgt = opts.boxFont?.() || {};
    const hx = (c) => normColor(c)?.slice(1).toUpperCase() || null;
    let open = '';
    let close = '';
    const wrap = (o, c) => {
      open += o;
      close = c + close;
    };
    if (src.bold && !tgt.bold) wrap('<b>', '</b>');
    if (src.italic && !tgt.italic) wrap('<i>', '</i>');
    if (hx(src.color) && hx(src.color) !== (hx(tgt.color) || '000000')) wrap(`<color #${hx(src.color)}>`, '</color>');
    else if (isGrad(src.color) && src.color !== tgt.color) wrap(`<color ${src.color}>`, '</color>');
    const gs = glowOf(src);
    if (gs && JSON.stringify(gs) !== JSON.stringify(glowOf(tgt))) wrap(glowTag(gs), '</glow>');
    const url = (x) => S.imageURLs.get(x) || '';
    const paras = paragraphs(clip.rich).map((p) => {
      const head = p.match(/^(?:<space\s+[\d.]+\s*>|<li(?:\s+hidden)?>)*/i)[0];
      return { head, html: richToHTML(open + p.slice(head.length) + close, '<br class="soft">', url) };
    });
    if (paras.length === 1) {
      D.execCommand('insertHTML', false, paras[0].html || '');
    } else {
      const div = (p) => {
        const cls = { normal: ' li', hidden: ' li lih' }[bulletType(p.head)] || '';
        const sp = paraSpaceOf(p.head);
        return `<div class="pa${cls}"${sp != null ? ` data-space="${sp}" style="margin-top:${sp}pt"` : ''}>${p.html || '<br>'}</div>`;
      };
      D.execCommand('insertHTML', false, paras.map(div).join(''));
      // 段落を全部選んで置き換えたときなどに、段落の中に段落が入れ子になることがある。入れ子の段落を外に出して平らにする
      // （入れ子のままだと、書き込むときに段落の区切り（改行）が消える）
      for (let outer = ed.querySelector(':scope > div > div'); outer; outer = ed.querySelector(':scope > div > div')) {
        const host = outer.parentNode;
        const frag = D.createDocumentFragment();
        let loose = null;
        for (const c of [...host.childNodes]) {
          if (c.nodeType === 1 && (c.nodeName === 'DIV' || c.nodeName === 'P')) {
            loose = null;
            frag.append(c);
          } else {
            // 段落の外に残った文字は、元の段落の書式を写した段落に入れる
            if (!loose) {
              loose = host.cloneNode(false);
              frag.append(loose);
            }
            loose.append(c);
          }
        }
        host.replaceWith(frag);
      }
    }
    fixJaSpans(ed);
  };

  // 箇条書きにする段落：カーソルのある段落（選んだ段落）。欄にカーソルが無ければ全部の段落
  const bulletTargets = () => {
    if (!ed) return [];
    const sel = D.getSelection();
    if (isArmed(ed) || !sel.rangeCount || !ed.contains(sel.getRangeAt(0).commonAncestorContainer)) return [...ed.children];
    return blocksIn(sel.getRangeAt(0));
  };
  // ボタン：通常の箇条書きを付ける。全部が箇条書きなら外す
  const toggleBullet = () => {
    const ds = bulletTargets();
    const on = !ds.every((d) => d.classList.contains('li'));
    ds.forEach((d) => {
      d.classList.toggle('li', on);
      d.classList.remove('lih');
    });
    commit();
  };
  // ▾ のメニュー：通常か不可視にする
  const setBullet = (type) => {
    for (const d of bulletTargets()) {
      d.classList.add('li');
      d.classList.toggle('lih', type === 'hidden');
    }
    commit();
  };
  // 書く欄を差し替える（プレビューを描き直したとき）。差し替えた時点の中身を、書き込み済みの中身とする
  const attach = (el) => {
    if (D && D !== el.ownerDocument) D.removeEventListener('selectionchange', onSel);
    ed = el;
    D = el.ownerDocument;
    D.addEventListener('selectionchange', onSel);
    last = serializeRich(ed);
    saved = null;
    sizeIn.value = String(shownSize());
    ed.onfocus = () => D.execCommand('defaultParagraphSeparator', false, 'div');
    // 押してカーソルを動かしたら、x²・x₂ で入れた上付き・下付きは続けない
    ed.onmousedown = () => {
      S.scriptLive = false;
    };
    ed.onkeydown = (e) => {
      // 選んだだけの状態：キーはボックスの操作として onKey が扱う（⌘A で見えない選択を作らない）
      if (isArmed(ed)) {
        if ((e.metaKey || e.ctrlKey) && e.code === 'KeyA') e.preventDefault();
        return;
      }
      // 上付き・下付きの文字のすぐ後ろで打った文字は、x²・x₂ を押して入れたばかりのとき以外、上付き・下付きの外に入れる
      // （ブラウザは、上付き・下付きの末尾にカーソルを置くと、続きも上付き・下付きにしてしまう）
      if (!composing && !e.metaKey && !e.ctrlKey && (e.key.length === 1 || e.key === 'Process') && !S.scriptLive) escapeScript(ed);
      if (/^Arrow|^(Home|End|PageUp|PageDown)$/.test(e.key)) S.scriptLive = false;
      if (!composing && !e.isComposing && e.keyCode !== 229 && verticalArrow(e, D)) return;
      if (e.key === 'Enter' && e.shiftKey) {
        e.preventDefault();
        insertSoftBreak(ed);
      } else if (e.key === 'Escape') {
        clearCopyMark();
        // 書くのをやめて、選んだだけの状態に戻す（ボックスは選んだまま。もう一度 Esc で選択を外す）
        e.preventDefault();
        e.stopPropagation();
        commit();
        if (S.inline?.ed === ed) placeCaret(ed, { focus: false });
      } else if ((e.metaKey || e.ctrlKey) && (e.code === 'KeyZ' || e.code === 'KeyY') && !composing) {
        // ⌘Z・⌘⇧Z は、書く欄の中だけでなく、アプリの「元に戻す」「やり直す」にする
        // （書く欄は描き直すたびに作り直すので、ブラウザの書く欄の中の記録は残らない）。
        // まだ書き込んでいない文字を書き込んでから戻す（その文字の分が 1 回で戻る）
        e.preventDefault();
        S.undoing = true; // この書き込みでは、ボックスを文字の高さに合わせない
        const back = e.shiftKey || e.code === 'KeyY' ? redo : undo;
        Promise.resolve(commit()).then(back);
      }
    };
    // 日本語入力の変換中は書き込まない（描き直すと変換中の文字が壊れる）。確定したときに書き込む
    if (!ed.imeHooked) {
      ed.imeHooked = true;
      // ボックスを合わせて描き直すあいだに打った文字は、書く欄に入れずに覚えておき、描き直したあとに入れる
      ed.addEventListener('beforeinput', (e) => {
        // 選んだだけの状態で文字が入ってきたら、文頭から書き始める。文字を入れる以外（消す・書式など）は受け付けない
        if (isArmed(ed)) {
          if (/^insert(Text|CompositionText|ReplacementText|FromDictation)$/.test(e.inputType)) beginTyping(ed);
          else return e.preventDefault();
        }
        if (!(S.fitPending || S.moveHold) || composing || e.isComposing) return;
        // 消す操作も、打った順に覚える（Alfred などのスニペットは、キーワードを Backspace で消してから貼り付ける）
        const t = e.inputType;
        if (t === 'insertText' && e.data) S.typeQueue.push(['text', e.data]);
        else if (t === 'insertParagraph') S.typeQueue.push(['para']);
        else if (t === 'deleteContentBackward') S.typeQueue.push(['del']);
        else if (t === 'deleteContentForward') S.typeQueue.push(['fdel']);
        else if (t === 'insertFromPaste') return; // 貼り付けは pasteRich で覚える
        else return;
        e.preventDefault();
      });
      ed.addEventListener('compositionstart', () => {
        beginTyping(ed);
        composing = true;
        clearTimeout(timer);
      });
      ed.addEventListener('compositionend', () => {
        composing = false;
        imeFont(ed, '');
        dropTypedFont(ed);
        fixJaSpans(ed);
        clearTimeout(timer);
        timer = setTimeout(commit, 0);
      });
    }
    // 打つたびに、ボックスの高さを変える必要（下の余白を別のボックスにする・高さを合わせ直す）があるかを測り、
    // あれば、その場で書き込んで合わせる。無ければ、手を止めたときにまとめて書き込む
    ed.oninput = (e) => {
      clearTimeout(timer);
      growFreeLive(ed);
      supportAvoidTyping();
      if (S.copyMark) drawCopyMark();
      dropTypedFont(ed);
      if (composing || e.isComposing) {
        imeFont(ed, e.data); // 字が入ったあと（カーソルの場所が決まってから）、画面に出る前に決める
        return opts.onComposing?.();
      }
      fixJaSpans(ed);
      if (!S.fitPending && opts.needsFit?.()) {
        S.fitPending = true; // 描き直し終わるまでに打った文字は、待たせておく（描き直すと消えるため）
        setTimeout(() => S.fitPending && releaseFit(), 2000); // 描き直しが終わらなかったときも、打った文字を失わない
        return commit();
      }
      timer = setTimeout(() => !composing && commit(), 600);
    };
    ed.onblur = commit;
    ed.onpaste = (e) => {
      beginTyping(ed);
      return pasteRich(e);
    };
    ed.oncopy = (e) => {
      if (copyRich(e)) return;
      // 文字を選んでいない（カーソルだけ）ときの ⌘C は、ボックスごとのコピーにする（自由な位置のテキストボックスも）
      e.preventDefault();
      if (!(S.sel || []).length && S.inline) setSel([S.inline.path]);
      copySelection();
      if (S.clip?.plain) e.clipboardData.setData('text/plain', S.clip.plain);
    };
    ed.oncut = (e) => {
      if (!copyRich(e)) return;
      clearCopyMark(); // 切り取った文字は、もう無い
      D.execCommand('delete');
    };
  };
  const detach = () => {
    clearTimeout(timer);
    composing = false;
    if (D) D.removeEventListener('selectionchange', onSel);
    if (ed) {
      ed.onkeydown = ed.onmousedown = ed.oninput = ed.onblur = ed.onpaste = ed.oncopy = ed.oncut = ed.onfocus = null;
    }
    ed = null;
  };
  return {
    bar,
    attach,
    detach,
    commit,
    ed: () => ed,
    getSaved: () => saved,
    setSaved: (r) => {
      saved = r;
      sizeIn.value = String(sizeAt(r));
      tellSel();
    },
    paraSpaceAt,
    applyParaSpace,
    dropMenu,
    iconBtn,
    // ボックス全体の色・大きさが変わったとき、ボタンの表示を合わせる
    refresh: () => {
      if (document.activeElement !== sizeIn) sizeIn.value = String(sizeAt(saved));
      tellSel();
    },
  };
}

// ---------------------------------------------------------------- サポートパネル・プレビューに直接書く
// ボックスを 1 つ選ぶと、プレビューのボックスにそのまま文字を書ける（クリックした位置にカーソルを置く）。
// 選んでいるあいだ、ボックスに重ならない近くに、文字の書式のパネル（サポートパネル）を出す。ドラッグで動かせ、選択を外すと消える。
// 文字は、書いている途中は layout.yaml にだけ書き、プレビューは描き直さない（描き直すと書く欄が作り直されるため）。
// 書き終えたとき（選択を外したとき・別のボックスを選んだとき）に描き直し、文字の高さにボックスを合わせる

// 一度 Finder で選んだ画像の線の画像（次から候補に出す）。layout.yaml に覚えておき、この文書で使っている画像の線も候補にする
function underImgs() {
  const saved = pref('under_images', []);
  const used = new Set();
  for (const f of Object.values(S.files)) {
    for (const m of String(f.text || '').matchAll(/<u\s[^>]*img\s*=\s*\\?"([^"\\]+)\\?"/gi)) used.add(m[1]);
  }
  return [...new Set([...saved.filter((p) => S.assets.includes(p) || used.has(p)), ...used])];
}
function addUnderImg(path) {
  setPref('under_images', [path, ...pref('under_images', []).filter((p) => p !== path)].slice(0, 20));
}

// Shift+Enter：段落の中の改行（<br class="soft">）を差し込み、カーソルをその直後に置く
export function insertSoftBreak(ed) {
  const D = ed.ownerDocument;
  const sel = D.getSelection();
  if (!sel.rangeCount) return;
  const r = sel.getRangeAt(0);
  r.deleteContents();
  const br = D.createElement('br');
  br.className = 'soft';
  const z = D.createTextNode('​'); // 行末の改行を見えるようにするゼロ幅の文字（書き出すときに外す）
  r.insertNode(z);
  r.insertNode(br);
  const nr = D.createRange();
  nr.setStart(z, 1);
  nr.collapse(true);
  sel.removeAllRanges();
  sel.addRange(nr);
  ed.dispatchEvent(new Event('input'));
}

// 自由な位置のテキストボックス：打っているあいだも、ボックスの幅で折り返さずに右へ伸ばす（スライドの右端で折り返す）。
// 書き込むと、ボックスがこの幅になる（freeFitSize）。回したボックスは、伸ばすと回す中心がずれるので、書き込むまで今の幅のまま
function growFreeLive(ed) {
  const b = S.inline?.ed === ed ? findBox(S.inline.path) : null;
  if (!b || !isFreeText(b) || isImageBox(b) || b.node?.fixed_size || b.rotate) return; // 画像ボックスと、大きさを固定したボックスは、文字で大きさを変えない
  const pad = parseBox((b.node || {}).padding ?? defaultPadding('text'), S.layout.unit);
  const max = Math.max(0.01, S.layout.width - b.rect.x - pad.l - pad.r);
  Object.assign(ed.style, { width: 'max-content', minWidth: '100%', maxWidth: `${max * S.ppu}px` });
  const px = S.ppu * (S.view?.s || 1);
  const r = ed.getBoundingClientRect();
  placeIn(frameEl('sel'), { ...b.rect, w: Math.max(b.rect.w, r.width / px + pad.l + pad.r), h: Math.max(b.rect.h, r.height / px + pad.t + pad.b) });
}

// ブラウザは、日本語の字を消したすぐ後に打った字に、消した字のフォントを <font face> や style で付ける（英数字も日本語用のフォントで出る）。
// 書く欄の中では字ごとのフォントを使わない（英数字は英語用、日本語は日本語用に決まる）ので、付いたものは外す。
// 変換中にも呼ぶので、要素は消さずに指定だけを外す
export function dropTypedFont(ed) {
  for (const el of ed.querySelectorAll('font[face], [style*="font-family"]')) {
    el.removeAttribute('face');
    if (el.style.fontFamily) {
      el.style.removeProperty('font-family');
      el.style.removeProperty('line-height'); // 日本語用の span の行の高さ（0）も一緒に付く
    }
  }
}

// 変換中の字（data）に英数字があれば、カーソルのある日本語用の span を英語用のフォントにする（日本語の字は、英語用のフォントに無いので日本語用で出る）。
// 変換中に要素を組み直すと変換が壊れるので、フォントだけを変え、確定したら（data が空）戻す
export function imeFont(ed, data) {
  const cur = ed.ownerDocument.getSelection()?.anchorNode;
  const sp = (cur?.nodeType === 3 ? cur.parentElement : cur)?.closest?.('span.j');
  const latin = /[\u0021-\u024F]/.test(data || '');
  for (const x of ed.querySelectorAll('span.j.ime')) if (!latin || x !== sp) x.classList.remove('ime');
  if (latin && sp && ed.contains(sp)) sp.classList.add('ime');
}

// 書く欄の日本語の字だけを <span class="j">（日本語用のフォント）に入れ直す。
// 日本語の字のすぐ後ろで半角の字を打つと、ブラウザはその字を span.j の中に入れるので、日本語用のフォントで表示されてしまう。
// 打つたびに確かめ、ずれていれば組み直してカーソルを同じ位置に戻す（ずれていなければ何もしない）
export function fixJaSpans(ed) {
  const D = ed.ownerDocument;
  const ja = new RegExp(JA_CHARS.source);
  const allJa = new RegExp(`^(?:${JA_CHARS.source})$`);
  const w = D.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
  let bad = false;
  for (let t = w.nextNode(); t && !bad; t = w.nextNode()) {
    const v = t.nodeValue.replace(/\u200B/g, '');
    if (!v) continue;
    const inJ = t.parentElement?.closest('span.j') && ed.contains(t.parentElement.closest('span.j'));
    bad = inJ ? !allJa.test(v) : ja.test(v);
  }
  if (!bad) return;
  const pos = offsetsIn(ed);
  for (const sp of [...ed.querySelectorAll('span.j')]) sp.replaceWith(...sp.childNodes);
  ed.normalize();
  const texts = [];
  const w2 = D.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
  for (let t = w2.nextNode(); t; t = w2.nextNode()) if (ja.test(t.nodeValue)) texts.push(t);
  for (const t of texts) {
    const frag = D.createDocumentFragment();
    for (const part of t.nodeValue.split(new RegExp(`(${JA_CHARS.source})`))) {
      if (!part) continue;
      if (allJa.test(part)) {
        const sp = D.createElement('span');
        sp.className = 'j';
        sp.textContent = part;
        frag.append(sp);
      } else frag.append(D.createTextNode(part));
    }
    t.replaceWith(frag);
  }
  if (pos) {
    const sel = D.getSelection();
    sel.removeAllRanges();
    sel.addRange(rangeAt(ed, pos));
  }
}

// 書く欄の中の範囲 ↔ 先頭から何文字目か（プレビューを描き直したあと、同じ位置にカーソルを戻すため）
export function offsetsIn(ed) {
  // 入れ替えで消えた古いプレビューの中の欄は、選択範囲を取れない（null）
  const sel = ed.ownerDocument.getSelection();
  if (!sel || !sel.rangeCount || !ed.contains(sel.getRangeAt(0).startContainer)) return null;
  const r = sel.getRangeAt(0);
  const off = (node, o) => {
    const x = ed.ownerDocument.createRange();
    x.setStart(ed, 0);
    x.setEnd(node, o);
    return x.toString().length;
  };
  // 何段落目の何文字目か（空の段落にカーソルがあるときも、その段落に戻せるように）
  const para = (node, o) => {
    let p = node;
    while (p && p.parentNode !== ed) p = p.parentNode;
    if (!p) return null;
    const x = ed.ownerDocument.createRange();
    x.setStart(p, 0);
    x.setEnd(node, o);
    const i = [...ed.children].indexOf(p); // 段落は要素（div）。要素でなければ、段落の中の位置は使わない
    return i < 0 ? null : [i, x.toString().length];
  };
  return { start: off(r.startContainer, r.startOffset), end: off(r.endContainer, r.endOffset), ps: para(r.startContainer, r.startOffset), pe: para(r.endContainer, r.endOffset) };
}
export function rangeAt(ed, pos) {
  const D = ed.ownerDocument;
  const at = (n, isStart) => {
    const w = D.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
    let last = null;
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      if (isStart ? n < t.nodeValue.length : n <= t.nodeValue.length) return [t, n];
      n -= t.nodeValue.length;
      last = t;
    }
    return last ? [last, last.nodeValue.length] : [ed.lastElementChild || ed, 0];
  };
  // 段落の中の位置で戻す（段落の数が同じときだけ。違えば、全体の何文字目かで戻す）
  const inPara = (pp) => {
    const p = pp && ed.children[pp[0]];
    if (!p) return null;
    const w = D.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let n = pp[1];
    let last = null;
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      if (n <= t.nodeValue.length) return [t, n];
      n -= t.nodeValue.length;
      last = t;
    }
    return last ? [last, last.nodeValue.length] : [p, 0];
  };
  const r = D.createRange();
  const a = pos.ps && inPara(pos.ps);
  const b = pos.pe && inPara(pos.pe);
  if (a && b) {
    r.setStart(...a);
    r.setEnd(...b);
    return r;
  }
  r.setStart(...at(pos.start, pos.start < pos.end));
  r.setEnd(...at(pos.end, false));
  return r;
}

// 選んだボックスの文字の要素を、書ける状態にする。how.point（プレビューの中の位置）か how.pos（何文字目か）にカーソルを置く
export function startInline(how = {}) {
  const sp = S.support;
  if (!sp || S.layer !== 'main') return;
  const doc = $('#frame').contentDocument;
  const el = doc && [...doc.querySelectorAll('.txt')].find((x) => x.dataset.path === sp.path);
  const ed = el?.firstElementChild;
  if (!ed) return;
  // 描き直しで書く欄を作り直したとき以外は、x²・x₂ で入れた上付き・下付きを続けない
  if (!how.inScript) S.scriptLive = false;
  if (S.inline?.ed === ed) return placeCaret(ed, how);
  ed.contentEditable = 'true';
  ed.spellcheck = false;
  ed.classList.add('ied');
  ed.classList.toggle('vert', isVertical(findBox(sp.path)));
  // 初めて文字を書くボックスは、直前に使った文字の設定で書き始める（描き直すまでのあいだの見た目）
  const next = textNext(findBox(sp.path));
  if (next) for (const [k, v] of textCSS(next.font, next.line_height)) el.style.setProperty(k, v);
  sp.ctl.attach(ed);
  S.inline = { path: sp.path, ed };
  placeCaret(ed, how);
}
export function placeCaret(ed, how) {
  const D = ed.ownerDocument;
  let r = null;
  if (how.point) {
    r = D.caretRangeFromPoint(how.point.x, how.point.y);
    if (r && !ed.contains(r.startContainer)) r = null;
    // 押した瞬間は、ボックスを動かすための仕掛けが文字の上に重なっていて、ブラウザが文字の位置を拾えないことがある。
    // そのときは、文字の位置を 1 文字ずつ測って、押した位置にいちばん近い文字の切れ目を探す
    if (!r) r = caretByRects(ed, how.point.x, how.point.y);
  }
  if (!r && how.start) r = startRange(ed);
  if (!r && how.pos) r = rangeAt(ed, how.pos);
  if (!r && (how.point || how.focus)) {
    r = D.createRange();
    r.selectNodeContents(ed.lastElementChild || ed);
    r.collapse(false);
  }
  if (how.focus === false && !how.point) {
    // 選んだだけの状態。プレビューにキーの入力が向いていれば、カーソルを見せずに書く欄で待つ
    if (armInline()) return;
    // 向いていなければ、書く欄からカーソルを外す
    if (D.activeElement === ed) ed.blur();
    if (r) {
      D.getSelection().removeAllRanges();
      D.getSelection().addRange(r);
    }
    return;
  }
  const frame = $('#frame');
  ed.classList.remove('armed');
  if (document.activeElement !== frame) frame.focus({ preventScroll: true });
  ed.focus({ preventScroll: true });
  if (r) {
    D.getSelection().removeAllRanges();
    D.getSelection().addRange(r);
    // 押した位置・末尾にカーソルを出したときと、描き直す前に上付き・下付きの外にいたときは、
    // 上付き・下付きの末尾にいても、その外から書き始める
    if (!how.pos || how.inScript === false) escapeScript(ed);
  }
  positionSupport(); // カーソルの位置に合わせてパネルを置く（ボックスが大きいとき）
  supportAvoidTyping();
}
// 押した位置（画面の座標）にいちばん近い、文字の切れ目。同じ行（縦の範囲に入る行）を先に探し、その中で横にいちばん近いところ
function caretByRects(ed, x, y) {
  const D = ed.ownerDocument;
  const walker = D.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
  const q = D.createRange();
  let best = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    for (let i = 0; i < n.nodeValue.length; i++) {
      if (n.nodeValue[i] === '\u200b') continue;
      q.setStart(n, i);
      q.setEnd(n, i + 1);
      const b = q.getBoundingClientRect();
      if (!b.width && !b.height) continue;
      const dy = y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0;
      const after = x > b.left + b.width / 2;
      const dx = Math.abs(x - (after ? b.right : b.left));
      const score = dy * 1e6 + dx;
      if (!best || score < best.score) best = { score, n, off: after ? i + 1 : i };
    }
  }
  if (!best) return null;
  const r = D.createRange();
  r.setStart(best.n, best.off);
  r.collapse(true);
  return r;
}
// カーソルが上付き・下付きの中（幅の無い空白だけの中も含む）にあるか
export function caretInScript(ed) {
  const sel = ed.ownerDocument.getSelection();
  if (!sel?.rangeCount) return false;
  const r = sel.getRangeAt(0);
  if (!ed.contains(r.startContainer)) return false;
  const n = r.startContainer.nodeType === 3 ? r.startContainer.parentElement : r.startContainer;
  const sc = n?.closest?.('sup, sub');
  return !!(sc && ed.contains(sc));
}
// 縦向きに回したテキストボックス：矢印キーを押した向きに、見た目どおりカーソルを動かす（ブラウザは、回す前の向きで動かす）。
// 文字の並ぶ向きは、右に回したものは下、左に回したものは上。Shift で選ぶ範囲を広げ、⌥・⌘ は、横書きの同じ向きと同じ単位で動かす。
// 動かしたら true。縦向きでない・矢印キーでないなら false（ブラウザに任せる）
function verticalArrow(e, D) {
  const b = S.inline && findBox(S.inline.path);
  if (e.ctrlKey || !isVertical(b)) return false;
  const cw = (((b.rotate % 360) + 360) % 360) < 180; // 右（時計回り）に回している
  const to = (cw
    ? { ArrowDown: 'right', ArrowUp: 'left', ArrowLeft: 'down', ArrowRight: 'up' }
    : { ArrowUp: 'right', ArrowDown: 'left', ArrowRight: 'down', ArrowLeft: 'up' })[e.key];
  if (!to) return false;
  e.preventDefault();
  const along = to === 'left' || to === 'right';
  const unit = along ? (e.metaKey ? 'lineboundary' : e.altKey ? 'word' : 'character') : e.metaKey ? 'documentboundary' : e.altKey ? 'paragraph' : 'line';
  D.getSelection().modify(e.shiftKey ? 'extend' : 'move', along ? to : to === 'down' ? 'forward' : 'backward', unit);
  return true;
}
// カーソルを出して書いているか（選んだだけの状態でないか）
export function edFocused() {
  const ed = S.inline?.ed;
  return !!(ed && !isArmed(ed) && ed.ownerDocument.activeElement === ed);
}
// 選んだだけの状態で、書く欄が文字を待っているか。カーソルは見せず（.armed）、キーはボックスの操作として扱う。
// 書く欄にキーの入力を向けておくのは、打ち始めの 1 文字目から日本語入力を効かせるため
// （書く欄の外で打つと、日本語入力が働かず、1 文字目だけ英字で入る）
export const isArmed = (el) => !!el?.classList?.contains('armed');
// 選んだだけの状態で、文字を待つ。プレビューにキーの入力が向いていないとき（設定欄を使っているなど）は、奪わずに false
export function armInline() {
  const ed = S.inline?.ed;
  if (!ed || !ed.isConnected || S.layer !== 'main' || S.tool || document.activeElement !== $('#frame')) return false;
  ed.classList.add('armed');
  ed.focus({ preventScroll: true });
  setCaret(ed, startRange(ed));
  S.support?.ctl.setSaved?.(null); // 書式のボタンは、ボックス全体に効く
  return true;
}
// 待っている状態から、文頭で書き始める
export function beginTyping(ed) {
  if (!isArmed(ed)) return;
  ed.classList.remove('armed');
  const r = startRange(ed);
  const sel = ed.ownerDocument.getSelection();
  const c = sel.rangeCount ? sel.getRangeAt(0) : null;
  // すでに文頭にあるカーソルは置き直さない（始まりかけた日本語の変換を切らないため）
  if (!c || !c.collapsed || c.startContainer !== r.startContainer || c.startOffset !== r.startOffset) setCaret(ed, r);
}
function setCaret(ed, r) {
  const sel = ed.ownerDocument.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}
// 文頭（最初の段落の先頭）
function startRange(ed) {
  const D = ed.ownerDocument;
  const p = ed.firstElementChild || ed;
  const r = D.createRange();
  r.setStart(D.createTreeWalker(p, NodeFilter.SHOW_TEXT).nextNode() || p, 0);
  r.collapse(true);
  return r;
}
// 選んだだけの状態から、カーソルを出す（Enter・F2 は末尾、文字を打ち始めたときは文頭）
export const caretAtEnd = () => caretFromSelected({ focus: true });
export const caretAtStart = () => caretFromSelected({ start: true });
function caretFromSelected(how) {
  if (!S.inline) return;
  // 書く欄が、入れ替えで消えた古いプレビューにあれば、いまのプレビューで作り直す
  if (!S.inline.ed.isConnected || !S.inline.ed.ownerDocument.getSelection()) {
    S.support?.ctl.detach();
    S.inline = null;
    startInline({ focus: false });
    if (!S.inline) return;
  }
  placeCaret(S.inline.ed, how);
}
// カーソルが上付き・下付きの末尾にあれば、その外（すぐ後ろ）に出す。続けて打った文字が上付き・下付きにならないように。
// Chrome は要素の後ろの位置を中の末尾に寄せてしまうので、後ろに幅の無い空白（書き出すときに消す）を置き、その後ろに出す
function escapeScript(ed) {
  const D = ed.ownerDocument;
  const sel = D.getSelection();
  if (!sel.rangeCount || !sel.isCollapsed) return;
  const r = sel.getRangeAt(0);
  const at = r.startContainer.nodeType === 3 ? r.startContainer.parentElement : r.startContainer;
  let sc = at?.closest?.('sup, sub');
  if (!sc || !ed.contains(sc)) return;
  const rest = D.createRange();
  rest.setStart(r.startContainer, r.startOffset);
  rest.setEnd(sc, sc.childNodes.length);
  if (rest.toString().replace(/\u200b/g, '')) return; // 後ろにまだ上付き・下付きの文字がある（途中にいる）
  for (let up = sc.parentElement?.closest('sup, sub'); up && ed.contains(up); up = up.parentElement?.closest('sup, sub')) sc = up;
  const z = D.createTextNode('\u200b');
  sc.after(z);
  const c = D.createRange();
  c.setStart(z, 1);
  c.collapse(true);
  sel.removeAllRanges();
  sel.addRange(c);
}

// ボックスを合わせ終えた（描き直した）。待たせていた文字を、書いている欄に入れる
export function releaseFit() {
  if (S.moveHold) return; // Tab で隣へ移っている途中：描き直しが全部済んでから入れる
  S.fitPending = false;
  const q = S.typeQueue.splice(0);
  const ed = S.inline?.ed;
  if (!ed || !q.length) return;
  beginTyping(ed); // 選んだだけの状態なら、書いている状態にする（しないと、続けて打った文字が文頭に入る）
  const D = ed.ownerDocument;
  const CMD = { para: 'insertParagraph', del: 'delete', fdel: 'forwardDelete', text: 'insertText' };
  for (const [i, [k, v]] of q.entries()) {
    if (k !== 'tab') D.execCommand(CMD[k], false, v);
    else {
      // 残りは、移った先に入れる（移ってから releaseFit が続きを処理する）
      S.typeQueue.unshift(...q.slice(i + 1));
      if (moveByTab(v)) return;
      S.typeQueue.splice(0, q.length - i - 1); // 隣が無い：いまのボックスに続ける
    }
  }
}

// 書くのを終える。書いた文字を書き込み、プレビューを描き直して、文字の高さにボックスを合わせる
export function finishInline() {
  const inl = S.inline;
  if (!inl) return;
  S.inline = null;
  const box = findBox(inl.path);
  if (box && (box.kind === 'text' || box.kind === 'empty')) S.pendingFit = [inl.path];
  const before = S.histI;
  S.support?.ctl.commit(); // S.inline を外してから書き込むので、プレビューも描き直す
  S.support?.ctl.detach();
  inl.ed.contentEditable = 'false';
  inl.ed.classList.remove('ied', 'armed');
  if (S.histI === before && S.inlineDirty) renderPreview(); // 書き込みは済んでいて、描き直しだけが残っている
  S.inlineDirty = false;
}

// 選択に合わせて、サポートパネルを出す・消す・置き直す（applyView のたびに呼ぶ）
export function syncSupport() {
  const sbs = S.layer === 'main' ? sbSelList() : [];
  if (sbs.length && (S.sel || []).length) return closeSupport(); // テキストボックス・線といっしょに選んでいる：共通の設定は無い
  if (sbs.length) {
    const key = `sb:${sbs.join('|')}`;
    if (!S.support || S.support.path !== key || S.support.stale) buildSbSupport(sbs, key);
    positionSupport();
    return keepSupportClear();
  }
  const one = S.layer === 'main' && S.selected ? findBox(S.selected) : null;
  if (one && one.src && one.kind === 'arrow') {
    if (!S.support || S.support.path !== one.path || S.support.stale) buildLineSupport(one);
    positionSupport();
    return keepSupportClear();
  }
  if (one && one.src && one.kind === 'shape') {
    if (!S.support || S.support.path !== one.path || S.support.stale) buildShapeSupport(one);
    else if (S.support.look !== shapeLook(one)) {
      // 塗り・枠線が変わったら、欄の表示も今の設定に合わせる。使っている欄があれば、作り直した同じ欄にカーソルを戻す
      const fields = () => [...S.support.el.querySelectorAll('input')];
      const at = fields().indexOf(document.activeElement);
      buildShapeSupport(one);
      if (at >= 0) fields()[at]?.focus();
    }
    syncRotField(one);
    positionSupport();
    return keepSupportClear();
  }
  if (!one || !one.src || !isLeaf(one)) return closeSupport();
  if (!S.support || S.support.path !== one.path || S.support.stale) buildSupport(one);
  syncRotField(one);
  syncGraphFixed(one);
  S.support?.el.querySelector('.rich-pads')?.syncBg?.();
  positionSupport();
  keepSupportClear();
}
// 回す角度の欄：つまみで回したあとなども、今の角度に合わせる（書いている途中の欄はそのまま）
function syncRotField(box) {
  const ri = S.support?.el.querySelector('.rich-rot input');
  if (ri && document.activeElement !== ri) {
    ri.value = String(box.rotate || 0);
    ri.dataset.v0 = ri.value;
  }
}
// 「図として固定」のチェックと PNG の名前を、今の状態に合わせる（グラフの編集画面や設定欄で変えたときも、パネルは作り直さないため）
function syncGraphFixed(box) {
  const row = S.support?.el.querySelector('.graph-fix');
  if (!row) return;
  const name = box.node?.graph_fixed;
  row.querySelector('input').checked = name != null;
  row.querySelector('.pad-unit').textContent = name != null ? String(name).split('/').pop() : '';
}
// 同じボックスのパネルを作り直すときは、前の位置（ドラッグで動かしたかどうかも）を引き継ぐ
export function supportPos(path) {
  const sp = S.support;
  if (!sp || sp.path !== path || !sp.el.style.left) return null;
  return { left: sp.el.style.left, top: sp.el.style.top, moved: sp.moved, hold: sp.hold };
}
export function restoreSupportPos(p) {
  if (!p || !S.support) return;
  S.support.el.style.left = p.left;
  S.support.el.style.top = p.top;
  S.support.moved = p.moved;
  S.support.hold = p.hold;
}
export function closeSupport() {
  if (!S.support) return;
  S.support.ctl.detach();
  S.support.el.remove();
  S.support = null;
}

// パネルを、ボックスに重ならない近くに置く（下・上・右・左の順に、入る所）。ドラッグで動かしたあとは、その位置のまま
export function positionSupport() {
  const sp = S.support;
  // 開いているあいだは動かさない（マウスの下から逃げないように）。ただし、まだ置いていない（作ったばかりの）パネルは置く
  if (!sp || ((sp.moved || sp.open) && sp.el.style.left)) return;
  const box = sp.rect ? { rect: sp.rect() } : findBox(sp.path);
  if (box && !box.rect) return;
  const frame = $('#frame');
  const win = frame.contentWindow;
  if (!box || !S.view || !win) return;
  const fr = frame.getBoundingClientRect();
  const { s, offX, offY } = S.view;
  const k = S.ppu * s;
  const bx = fr.left + offX + box.rect.x * k - win.scrollX;
  const by = fr.top + offY + box.rect.y * k - win.scrollY;
  const bw = box.rect.w * k;
  const bh = box.rect.h * k;
  const pw = sp.el.offsetWidth;
  const ph = sp.el.offsetHeight;
  const m = 10;
  const fits = (x, y) => x >= fr.left && y >= fr.top && x + pw <= fr.right && y + ph <= fr.bottom;
  const clampX = (x) => Math.max(fr.left + 4, Math.min(x, fr.right - pw - 4));
  const clampY = (y) => Math.max(fr.top + 4, Math.min(y, fr.bottom - ph - 4));
  // まず選んだボックスの上に置く。入らなければ下、右、左の順
  // 横は、書いているカーソルより右に寄せる（カーソルの位置が分からなければ、ボックスの左端から）
  const c0 = caretRect(fr);
  const ax = clampX(c0 ? c0.right + 40 : bx);
  const cands = [
    [ax, by - ph - m],
    [ax, by + bh + m],
    [bx + bw + m, clampY(by)],
    [bx - pw - m, clampY(by)],
  ];
  let pos = cands.find(([cx, cy]) => fits(cx, cy));
  sp.atCaret = !pos;
  if (!pos) {
    // ボックスの外に入る場所が無い（ボックスが大きい）ときは、カーソルの右に置く。右に入らなければ、カーソルの行の下に置く
    const c = caretRect(fr);
    const cx = c ? c.right : bx;
    const cy = c ? c.top : by;
    const ch = c ? c.height : 0;
    if (cx + 60 + pw <= fr.right) pos = [cx + 60, clampY(cy + ch / 2 - 20)];
    else pos = [clampX(cx - 20), cy + ch + m + ph <= fr.bottom ? cy + ch + m : clampY(cy - ph - m)];
  }
  const [x, y] = pos;
  sp.el.style.left = `${Math.round(x)}px`;
  sp.el.style.top = `${Math.round(y)}px`;
}

// 文字を打っている（カーソルを置いた）とき、書式パネルが、打っているボックスに重なっていれば、重ならない所へ動かす。
// 開いたパネル（マウスを乗せて広げたもの）も動かす。ボックスの上・下・右・左の順に入る所を探し、
// どこにも入らない（ボックスが大きい）ときは、打っている行に重ならないよう、その行の上か下へ動かす
function supportAvoidTyping() {
  const sp = S.support;
  if (!sp || !S.inline || sp.path !== S.inline.path || !S.view) return;
  const box = findBox(sp.path);
  const frame = $('#frame');
  const win = frame?.contentWindow;
  if (!box || !box.rect || !win) return;
  const fr = frame.getBoundingClientRect();
  const { s, offX, offY } = S.view;
  const k = S.ppu * s;
  const B = { left: fr.left + offX + box.rect.x * k - win.scrollX, top: fr.top + offY + box.rect.y * k - win.scrollY };
  B.right = B.left + box.rect.w * k;
  B.bottom = B.top + box.rect.h * k;
  const pr = sp.el.getBoundingClientRect();
  const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const c = caretRect(fr);
  const line = c ? { left: B.left, right: B.right, top: c.top - 4, bottom: c.top + c.height + 4 } : null;
  if (!hit(pr, B)) return;
  const pw = pr.width;
  const ph = pr.height;
  const m = 10;
  const clampX = (x) => Math.max(fr.left + 4, Math.min(x, fr.right - pw - 4));
  const clampY = (y) => Math.max(fr.top + 4, Math.min(y, fr.bottom - ph - 4));
  const rectAt = ([x, y]) => ({ left: x, top: y, right: x + pw, bottom: y + ph });
  const fits = ([x, y]) => x >= fr.left && y >= fr.top && x + pw <= fr.right && y + ph <= fr.bottom;
  const x0 = clampX(pr.left);
  let pos = [[x0, B.top - ph - m], [x0, B.bottom + m], [B.right + m, clampY(B.top)], [B.left - pw - m, clampY(B.top)]].find((q) => fits(q) && !hit(rectAt(q), B));
  if (!pos) {
    // ボックスの外に入らない：打っている行に重なっていなければ、そのままにする
    if (!line || !hit(pr, line)) return;
    pos = [[x0, line.top - ph - m], [x0, line.bottom + m]].find((q) => fits(q) && !hit(rectAt(q), line));
    if (!pos) return;
  }
  sp.el.style.left = `${Math.round(pos[0])}px`;
  sp.el.style.top = `${Math.round(pos[1])}px`;
  sp.moved = true; // 描き直しても、この位置のままにする
}

// 書式パネルで編集している対象（ボックス・矢印・スケールバー）の、画面の上の範囲。分からなければ null
function supportTargetScreen() {
  const sp = S.support;
  if (!sp || !S.view) return null;
  const box = sp.rect ? { rect: sp.rect() } : findBox(sp.path);
  const frame = $('#frame');
  const win = frame?.contentWindow;
  if (!box || !box.rect || !win) return null;
  const fr = frame.getBoundingClientRect();
  const { s, offX, offY } = S.view;
  const k = S.ppu * s;
  const left = fr.left + offX + box.rect.x * k - win.scrollX;
  const top = fr.top + offY + box.rect.y * k - win.scrollY;
  return { left, top, right: left + box.rect.w * k, bottom: top + box.rect.h * k };
}
// 開いている書式パネルが、編集している対象に重なっていれば、対象の外（上・下・右・左のうち、いまの位置に近い所）へ動かす。
// 選び直したとき・描き直したときに、前の位置のまま開いて重なることがあるため。マウスがパネルの上にある（操作している）ときは動かさない
function keepSupportClear() {
  const sp = S.support;
  if (!sp || sp.el.classList.contains('collapsed')) return;
  // パネルの欄で値を変えたことによる描き直しでは動かさない（操作している欄がマウスの下から逃げないように）
  if (sp.hold) return;
  // マウスがパネルの上にあるとき（開いた直後に描き直して、前の位置のまま開き直したときなど）は、
  // マウスの位置をパネルの中に残す向きにだけ動かす（パネルがマウスの下から逃げて閉じないように）
  if (sp.el.matches(':hover')) {
    const mp = S.mouseXY;
    if (mp) openAvoidTarget(sp.el, { left: mp[0] - 14, top: mp[1] - 14, right: mp[0] + 14, bottom: mp[1] + 14 });
    if (mp) sp.moved = true;
    return;
  }
  const B = supportTargetScreen();
  if (!B) return;
  const r = sp.el.getBoundingClientRect();
  const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  if (!hit(r, B)) return;
  const pw = r.width;
  const ph = r.height;
  const m = 10;
  const clampX = (x) => Math.max(4, Math.min(x, innerWidth - pw - 4));
  const clampY = (y) => Math.max(4, Math.min(y, innerHeight - ph - 4));
  const at = ([x, y]) => ({ left: x, top: y, right: x + pw, bottom: y + ph });
  const fits = ([x, y]) => x >= 4 && y >= 4 && x + pw <= innerWidth - 4 && y + ph <= innerHeight - 4;
  const cands = [[clampX(r.left), B.top - ph - m], [clampX(r.left), B.bottom + m], [B.right + m, clampY(r.top)], [B.left - pw - m, clampY(r.top)]]
    .filter((c) => fits(c) && !hit(at(c), B))
    .sort((a, b) => Math.hypot(a[0] - r.left, a[1] - r.top) - Math.hypot(b[0] - r.left, b[1] - r.top));
  if (!cands.length) return;
  sp.el.style.left = `${Math.round(cands[0][0])}px`;
  sp.el.style.top = `${Math.round(cands[0][1])}px`;
  sp.moved = true;
}
// 畳んだパネル（鉛筆）を開いたとき、編集している対象に重なれば、広げる向きを変える（右下 → 右上 → 左下 → 左上）。
// マウスが乗っている鉛筆（anchor）は、パネルの中に残す（パネルがマウスの下から逃げて閉じないように）
export function openAvoidTarget(el, anchor) {
  const B = supportTargetScreen();
  if (!B || !anchor) return;
  const r = el.getBoundingClientRect();
  const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  if (!hit(r, B)) return;
  const pw = r.width;
  const ph = r.height;
  const at = ([x, y]) => ({ left: x, top: y, right: x + pw, bottom: y + ph });
  const fits = ([x, y]) => x >= 4 && y >= 4 && x + pw <= innerWidth - 4 && y + ph <= innerHeight - 4;
  const cands = [[anchor.left, anchor.top], [anchor.left, anchor.bottom - ph], [anchor.right - pw, anchor.top], [anchor.right - pw, anchor.bottom - ph]];
  let q = cands.find((c) => fits(c) && !hit(at(c), B));
  if (!q) {
    // マウスの位置を中に残したままでは、どの向きにも入らない（鉛筆が画面の端に近いなど）：
    // 対象の右・左・下・上のうち、入る所（鉛筆に近い所）に開く。マウスの下から外れるので、次にパネルに乗せるまでは畳まない
    const m = 10;
    const clampX = (x) => Math.max(4, Math.min(x, innerWidth - pw - 4));
    const clampY = (y) => Math.max(4, Math.min(y, innerHeight - ph - 4));
    q = [[B.right + m, clampY(anchor.top)], [B.left - pw - m, clampY(anchor.top)], [clampX(anchor.left), B.bottom + m], [clampX(anchor.left), B.top - ph - m]]
      .filter((c) => fits(c) && !hit(at(c), B))
      .sort((a, b) => Math.hypot(a[0] - anchor.left, a[1] - anchor.top) - Math.hypot(b[0] - anchor.left, b[1] - anchor.top))[0];
    if (!q) return;
    el.dataset.relocated = '1';
  }
  el.style.left = `${Math.round(q[0])}px`;
  el.style.top = `${Math.round(q[1])}px`;
}

// 書いている文字のカーソルの位置（画面の座標）。書いていなければ null
function caretRect(fr) {
  const ed = S.inline?.ed;
  // 描き直す前の古いプレビューにある書く欄では測らない（その文書はもう使えない）
  if (!ed || ed.ownerDocument !== $('#frame').contentDocument) return null;
  const sel = ed.ownerDocument.getSelection();
  let r = null;
  if (!isArmed(ed) && sel && sel.rangeCount && ed.contains(sel.getRangeAt(0).endContainer)) {
    const rg = sel.getRangeAt(0).cloneRange();
    rg.collapse(false);
    r = rg.getClientRects()[0] || (rg.endContainer.nodeType === 1 ? rg.endContainer.getBoundingClientRect() : rg.endContainer.parentElement?.getBoundingClientRect());
  }
  r ||= ed.getBoundingClientRect();
  return { right: fr.left + r.right, top: fr.top + r.top, height: r.height };
}

// 点線の設定：チェックと、間隔（pt）のスライダー。width()：いまの太さ、value：いまの間隔（実線は null）、
// target()：プレビューの中の線（ドラッグ中は、書き込まずに見た目だけ変える）、onCommit(間隔 か undefined)
function dashField({ value, width, target, onCommit }) {
  let v = dashOf(value);
  const wrap = h('span', 'dash-field');
  const range = document.createElement('input');
  range.type = 'range';
  range.min = '0.5';
  range.max = String(Math.max(30, v || 0));
  range.step = '0.5';
  range.title = '点線の間隔（ドラッグで変更）';
  const val = h('span', 'pad-unit');
  const show = () => {
    range.disabled = !v;
    range.value = String(v || Math.max(2, width() * 2));
    val.textContent = v ? `${v} pt` : '';
  };
  const chk = checkEl('点線', !!v, (on) => {
    v = on ? Math.min(30, Math.max(2, Math.round(width() * 4) / 2)) : null;
    show();
    onCommit(v || undefined);
  });
  range.oninput = () => {
    v = +range.value;
    val.textContent = `${v} pt`;
    const u = S.layout.unit;
    target()?.setAttribute('stroke-dasharray', dashArray(convert(width(), 'pt', u), convert(v, 'pt', u)));
  };
  range.onchange = () => onCommit(v);
  show();
  wrap.append(chk, h('span', 'pad-title pad-gap', '間隔'), range, val);
  return wrap;
}
const previewEl = (q) => $('#frame').contentDocument?.querySelector(q);

// 線（矢印・直線・曲線）のサポートパネル：種類・太さ・色・点線・矢じり・矢じりの大きさ
function buildLineSupport(box) {
  const prevPos = supportPos(box.path);
  closeSupport();
  const path = box.path;
  const cur = () => findBox(path);
  const set = (k, v) => {
    const b = cur();
    if (b) return edit(b, k, v);
  };
  const a = arrowEl(box);
  const node = box.node || {};
  const body = h('div', 'support-body');
  const line = (...kids) => {
    const d = h('div', 'support-line');
    d.append(...kids);
    return d;
  };
  const kind = selectEl(Object.entries(LINE_LABEL), box.line, (v) => {
    const b = cur();
    if (b) setLineKind(b, v);
  });
  const width = numEl(node.width ?? ARROW_DEFAULT.width, '', (v) => +v > 0 && set('width', +v), 0.5);
  width.className = 'support-num';
  const { sw, pick } = colorRow(node.color ?? ARROW_DEFAULT.color, (c) => set('color', c === ARROW_DEFAULT.color.toUpperCase() ? undefined : c));
  const gf = gradField({ key: `${path}|color`, usage: 'line', value: node.color ?? ARROW_DEFAULT.color, onCommit: (v) => set('color', v) });
  const headSel = selectEl(HEAD_OPTS, a.head, (v) => set('head', v === ARROW_DEFAULT.head ? undefined : v));
  const sizeSel = selectEl(HEAD_SIZE_OPTS, a.headSize, (v) => set('head_size', v === ARROW_DEFAULT.head_size ? undefined : v));
  sizeSel.disabled = a.head === 'none';
  body.append(
    line(h('span', 'pad-title', '種類'), kind, h('span', 'pad-title pad-gap', '太さ'), width, h('span', 'pad-unit', 'pt')),
    line(h('span', 'pad-title', '色'), sw, pick, gf.btn),
    gf.panel,
    line(dashField({
      value: node.dash,
      width: () => Number(cur()?.node?.width ?? ARROW_DEFAULT.width),
      target: () => previewEl(`svg.arw[data-path="${CSS.escape(path)}"] path`),
      onCommit: (v) => set('dash', v),
    })),
    line(h('span', 'pad-title', '矢じり'), headSel, h('span', 'pad-title pad-gap', 'サイズ'), sizeSel),
  );
  linePanel(path, prevPos, `${LINE_LABEL[box.line] || '線'}の書式`, body);
}
// 色の見本の並び：候補の色（決まった色と、このスライドで使っている色）を並べ、最後に「ほかの色」。color が無ければ、どれも選ばれていない
function colorRow(color, onPick) {
  const now = normColor(color);
  const sw = h('div', 'rich-swatches line-swatches');
  for (const c of [...new Set(['#000000', '#FFFFFF', '#FF0000', '#0070C0', '#FFC000', '#00B050', ...usedColors()].map((x) => x.toUpperCase()))]) {
    const b = h('button', 'rich-swatch');
    b.type = 'button';
    b.title = c;
    b.style.background = c;
    b.classList.toggle('on', c === now?.toUpperCase());
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => onPick(c);
    sw.append(b);
  }
  const pick = document.createElement('input');
  pick.type = 'color';
  pick.className = 'rich-color';
  pick.title = 'その他の色';
  pick.value = now || '#000000';
  pick.onchange = () => onPick(pick.value);
  return { sw, pick };
}
// 線・図形のサポートパネルの枠（鉛筆に畳む・開く・動かす）
function linePanel(path, prevPos, title, body) {
  const el = h('div', 'support support-linep');
  const head = h('div', 'support-head');
  head.append(h('span', 'grip', '⋮⋮'), h('span', 'support-title', title));
  const pen = h('button', 'support-pen');
  pen.type = 'button';
  pen.title = '書式（ホバーで展開）';
  pen.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M14 6l4 4"/></svg>';
  pen.onmousedown = (e) => e.preventDefault();
  el.classList.add('collapsed');
  el.append(pen, head, body);
  document.body.append(el);
  S.support = { path, el, ctl: { detach() {}, commit() {} }, moved: false };
  restoreSupportPos(prevPos);
  // 同じボックスのパネルを作り直すとき（描き直したなど）は、開いていれば開いたまま作る（× で畳むまで）。
  // 別のボックスを選んだときは畳む（prevPos は、同じボックスのパネルがあったときだけある）
  if (S.supportOpen && prevPos) {
    el.classList.remove('collapsed');
    S.support.open = true;
  } else S.supportOpen = false;
  const expand = () => {
    if (!el.classList.contains('collapsed')) return;
    const anchor = el.getBoundingClientRect();
    el.classList.remove('collapsed');
    if (S.support) S.support.open = true;
    S.supportOpen = true;
    const r = el.getBoundingClientRect();
    if (r.right > innerWidth - 4) el.style.left = `${Math.max(4, Math.round(innerWidth - 4 - r.width))}px`;
    if (r.bottom > innerHeight - 4) el.style.top = `${Math.max(4, Math.round(innerHeight - 4 - r.height))}px`;
    openAvoidTarget(el, anchor);
  };
  el.onmouseenter = () => {
    delete el.dataset.relocated;
    expand();
  };
  // マウスが離れても開いたままにする（× で畳む）
  const close = h('button', 'support-close', '×');
  close.type = 'button';
  close.title = '折りたたみ（再ホバーで展開）';
  close.onmousedown = (e) => e.preventDefault();
  close.onpointerdown = (e) => e.stopPropagation();
  close.onclick = () => {
    const ae = document.activeElement;
    if (ae && el.contains(ae)) ae.blur();
    el.classList.add('collapsed');
    if (S.support) S.support.open = false;
    S.supportOpen = false;
    positionSupport();
  };
  head.prepend(close);
  head.onpointerdown = (e) => {
    e.preventDefault();
    head.setPointerCapture(e.pointerId);
    const r = el.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    head.onpointermove = (ev) => {
      S.support.moved = true;
      el.style.left = `${Math.round(ev.clientX - dx)}px`;
      el.style.top = `${Math.round(ev.clientY - dy)}px`;
    };
    head.onpointerup = () => {
      head.onpointermove = head.onpointerup = null;
    };
  };
}

// 図形（ブロック矢印・四角）のサポートパネル：塗り・枠線（色・太さ・点線）・回転。
// 塗りも枠線も無い図形は見えなくなるので、最後の 1 つは外せない
const shapeLook = (b) => JSON.stringify([b.node?.fill, b.node?.border]);
function buildShapeSupport(box) {
  const prevPos = supportPos(box.path);
  closeSupport();
  const path = box.path;
  const cur = () => findBox(path);
  const fillOf = () => {
    const f = cur()?.node?.fill;
    return f && f !== 'none' ? f : null;
  };
  const bdOf = () => {
    const b = cur()?.node?.border;
    return b && typeof b === 'object' && Number(b.width ?? 1) > 0 ? { width: 1, color: '#000000', ...plain(b) } : null;
  };
  const set = (k, v) => {
    const b = cur();
    if (!b) return;
    if (v === undefined && !(k === 'fill' ? bdOf() : fillOf())) {
      status(k === 'fill' ? '枠線がないため、塗りは解除できません（図形が表示されなくなります）' : '塗りがないため、枠線は解除できません（図形が表示されなくなります）', true);
      return buildShapeSupport(b); // 欄の値を、今の設定に戻す
    }
    return edit(b, k, v);
  };
  const setBd = (patch) => {
    const next = { ...(bdOf() || borderNext()), ...patch };
    if (!next.dash) delete next.dash;
    return set('border', next.width > 0 ? next : undefined);
  };
  const body = h('div', 'support-body');
  const line = (...kids) => {
    const d = h('div', 'support-line');
    d.append(...kids);
    body.append(d);
  };
  const none = (on, k) => {
    const b = btn('なし', () => set(k, undefined));
    b.className = 'shape-none';
    b.classList.toggle('on', on);
    b.onmousedown = (e) => e.preventDefault();
    return b;
  };
  const fc = colorRow(fillOf(), (c) => set('fill', c));
  const fg = gradField({ key: `${path}|fill`, usage: 'fill', value: fillOf(), onCommit: (v) => set('fill', v) });
  line(h('span', 'pad-title', '塗り'), none(!fillOf(), 'fill'), fc.sw, fc.pick, fg.btn);
  body.append(fg.panel);
  const bc = colorRow(bdOf()?.color, (c) => setBd({ color: c }));
  const bg = gradField({ key: `${path}|border`, usage: 'ring', value: bdOf()?.color, onCommit: (v) => setBd({ color: v }) });
  line(h('span', 'pad-title', '枠線'), none(!bdOf(), 'border'), bc.sw, bc.pick, bg.btn);
  body.append(bg.panel);
  const width = numEl(bdOf()?.width ?? 0, '0', (v) => +v >= 0 && setBd({ width: +v }), 0.5);
  width.min = '0';
  width.className = 'support-num';
  width.title = '枠線の太さ。0 で枠線なし';
  line(h('span', 'pad-title', '太さ'), width, h('span', 'pad-unit', 'pt'), rotField(box));
  line(dashField({
    value: bdOf()?.dash,
    width: () => bdOf()?.width || borderNext().width,
    target: () => previewEl(`svg.shp[data-path="${CSS.escape(path)}"] polygon`),
    onCommit: (v) => setBd({ dash: v }),
  }));
  linePanel(path, prevPos, `${SHAPE_LABEL[box.geom.kind]}の書式`, body);
  S.support.look = shapeLook(box);
}

function buildSupport(box) {
  const wasOpen = !!S.supportOpen; // 開いていたら、作り直しても・別のボックスを選んでも開いたままにする
  const prevPos = supportPos(box.path);
  closeSupport();
  const path = box.path;
  const cur = () => findBox(path);
  const node = () => cur()?.node || {};
  // 文字も文字の設定も無いボックスでは、直前に使った文字の設定を見せる（書くのは、文字を書いたとき・書式を変えたとき）
  const inh = () => {
    const b = cur();
    const next = textNext(b);
    return next ? { ...(b.inherited || {}), ...next } : b?.inherited || {};
  };
  const font = () => ({ ...(inh().font || {}), ...(node().font || {}) });
  // 見えている書式：全部の文字に付けた書式があれば、それを優先する
  const shown = () => textFormat({ node: node(), inherited: inh() }).font;
  // 書式を外すときに書く値（外側から受け継いだものを外すときは false と書く）
  const offVal = (k) => (cur()?.inherited?.font?.[k] ? false : undefined);
  // 書式を変えると文字の高さが変わりうるので、描き直したあとにボックスを合わせる（文字のボックスだけ）
  const set = (k, v) => {
    // 書いている途中の文字を先に書き込む（全部の文字に付けた書式かどうかを、いまの文字で決めるため）
    const wait = Array.isArray(k) && k[0] === 'font' ? ctl.commit() : null;
    return wait ? Promise.resolve(wait).then(() => write(k, v)) : write(k, v);
  };
  const write = (k, v) => {
    const b = cur();
    if (!b) return;
    if (b.kind === 'text') S.pendingFit = [b.path];
    // 画像の余白を変えたら、選んでいる画像のボックスの高さを、画像が幅いっぱいに入る高さ（画像と上下の余白）に合わせ直す
    if (k === 'image_padding' || (Array.isArray(k) && k[0] === 'image_padding')) {
      const paths = (S.sel && S.sel.length ? S.sel : [b.path]).filter((p) => findBox(p)?.kind === 'image');
      return Promise.resolve(editOne(b, k, v)).then(() => refitImageHeights(paths));
    }
    if (isTextKey(k)) return editMany(b, [...textNextPairs(b), [k, v]]);
    return editOne(b, k, v);
  };
  const el = h('div', 'support');
  const head = h('div', 'support-head');
  head.append(h('span', 'grip', '⋮⋮'), h('span', 'support-title', '書式'));
  // 文字の書式の道具。文字を選んでいなければ、ボックス全体の大きさ・色・太字・斜体を変える
  const ctl = textCtl({
    base: () => font().size ?? DEFAULT_SIZE,
    shownSize: () => shown().size,
    boxColor: () => shown().color,
    onBaseSize: (n) => set(['font', 'size'], n),
    onBoxColor: (c) => set(['font', 'color'], c || undefined),
    onBoxToggle: (k) => set(['font', k], shown()[k] ? offVal(k) : true),
    boxFont: () => font(),
    boxParaSpace: () => node().para_space ?? inh().para_space ?? 0,
    onSelChange: () => showSpace(),
    // 箇条書きの ▾ のメニューの下に、見出しアイコン（段落の頭に置く画像）を出す
    bulletMenuExtra: (menu, close) => {
      const n = node();
      menu.append(h('div', 'rich-menu-label', '見出しアイコン'));
      const line = h('div', 'rich-menu-row');
      line.append(
        selectEl([['', 'なし'], ...[...new Set([...S.assets, ...(n.icon ? [String(n.icon)] : [])])].map((a) => [a, a.split('/').pop()])], n.icon ?? '', (v) => {
          close();
          set('icon', v || undefined);
        }),
        pickBtn((p) => {
          close();
          return set('icon', p);
        }),
      );
      menu.append(line);
      if (n.icon) {
        const sz = h('div', 'rich-menu-row');
        sz.append(h('span', null, 'サイズ'), numEl(n.icon_size ?? font().size ?? DEFAULT_SIZE, '', (v) => +v > 0 && set('icon_size', +v)), h('span', null, 'pt'));
        menu.append(sz);
      }
    },
    // 書いている文字で、ボックスの高さを変える必要があるか
    needsFit: () => {
      const inl = S.inline;
      return !!(inl && inl.path === path && inl.ed.textContent.trim() && fitTextBelow(path, inl.ed.ownerDocument, true));
    },
    // 日本語入力の変換中：描き直すと変換中の文字が壊れるので、書き込まずに、分けたあとの形を枠の線だけで先に見せる
    onComposing: () => {
      const inl = S.inline;
      if (!inl || inl.path !== path || !inl.ed.textContent.trim()) return;
      const plan = fitTextBelow(path, inl.ed.ownerDocument, true);
      const b = cur();
      if (!plan || !b) return;
      placeIn(frameEl('sel'), { ...b.rect, h: plan.h });
      const sec = inl.ed.ownerDocument.querySelector('section.slide');
      let rest = sec?.querySelector('.fit-rest');
      if (sec && !rest) {
        rest = inl.ed.ownerDocument.createElement('div');
        rest.className = 'fit-rest';
        sec.append(rest);
      }
      const s = S.view?.s || 1;
      placeIn(rest, { x: b.rect.x, y: b.rect.y + plan.h, w: b.rect.w, h: Math.max(0, b.rect.h - plan.h) });
      if (rest) Object.assign(rest.style, { position: 'absolute', pointerEvents: 'none', outline: `${1 / s}px dashed rgba(220, 0, 80, .8)` });
    },
  }, (v) => {
    const b = cur();
    if (!b) return;
    // 書いている途中は、プレビューを描き直さない（書く欄が作り直されるため）。描き直しは書き終えたときにする
    if (S.inline) {
      S.skipPreview = true;
      S.inlineDirty = true;
    }
    const empty = !v.replace(/<[^>]*>/g, '').trim() && !/<li/.test(v);
    const done = editMany(b, [...(empty ? [] : textNextPairs(b)), ['text', empty && b.kind !== 'text' ? undefined : v]]);
    if (S.undoing) return done;
    // 書いている途中でも（手を止めて書き込んだとき）、ボックスを文字の高さに合わせ、下に余った部分を別のボックスにする
    Promise.resolve(done).then(() => {
      if (S.undoing) return releaseFit();
      const inl = S.inline;
      const r = inl && inl.path === b.path && findBox(b.path)?.kind === 'text' ? fitTextBelow(b.path, inl.ed.ownerDocument) : null;
      // 書き込みと同時に描き直しが入った（書く欄を作り直している）ときは、描き直したあとに合わせる
      if (!inl && S.inlineRestore?.path === b.path) S.pendingFit = [b.path];
      // 合わせなかった（描き直さない）ときは、待たせていた文字をすぐ入れる。合わせたときは、描き直したあとに入れる
      if (!r) releaseFit();
    });
  });
  // 光彩（文字の周りをぼかした色で縁取る）。押すと付ける・外す
  const glowBtn = h('button', 'rich-btn rich-glow');
  glowBtn.type = 'button';
  glowBtn.innerHTML = '<span>A</span>';
  glowBtn.title = '光彩（再クリックで解除）';
  glowBtn.classList.toggle('on', !!shown().glow);
  glowBtn.onmousedown = (e) => {
    e.preventDefault();
    const on = !shown().glow;
    glowBtn.classList.toggle('on', on);
    set(['font', 'glow'], on ? true : offVal('glow'));
  };
  // 色の候補（このスライドで使っている色と、決まった色）を並べ、押した色を use に渡す。最後に「ほかの色」の欄
  // grad があれば、グラデーションの設定も出す { key, usage, onCommit }
  const swatchMenu = (menu, label, presets, now, use, grad) => {
    menu.append(h('div', 'rich-menu-label', label));
    const sw = h('div', 'rich-swatches');
    for (const c of [...new Set([...presets, ...usedColors()].map((x) => x.toUpperCase()))]) {
      const b = ctl.iconBtn('rich-swatch', '', c, () => use(c));
      b.style.background = c;
      sw.append(b);
    }
    const pick = document.createElement('input');
    pick.type = 'color';
    pick.className = 'rich-color';
    pick.value = normColor(now) || '#ffffff';
    pick.onchange = () => use(pick.value);
    const line = h('div', 'rich-menu-row');
    line.append(h('span', null, 'その他の色'), pick);
    menu.append(sw, line);
    if (!grad) return;
    const gf = gradField({ ...grad, value: now, onResize: () => fitMenu(menu) });
    line.append(gf.btn);
    menu.append(gf.panel);
  };
  const glowObj = () => (typeof shown().glow === 'object' ? plain(shown().glow) : {});
  const glowDrop = ctl.dropMenu('光彩の色とサイズ', (menu, close) => {
    swatchMenu(menu, '光彩の色', ['#FFFFFF', '#000000', '#FFFF00'], glowObj().color || '#ffffff', (c) => {
      close();
      glowBtn.classList.add('on');
      set(['font', 'glow'], { ...glowObj(), color: c });
    });
    // 大きさ（pt）。光彩を付けていなければ、付ける
    const sz = numEl(glowOf(shown())?.size ?? 6, '', (v) => {
      if (!(+v > 0)) return;
      glowBtn.classList.add('on');
      set(['font', 'glow'], { ...glowObj(), size: +v });
    }, 0.5);
    sz.min = '0.5';
    sz.className = 'tb-alpha';
    const line = h('div', 'rich-menu-row');
    line.append(h('span', null, 'サイズ'), sz, h('span', null, 'pt'));
    menu.append(line);
  });
  glowDrop.prepend(glowBtn);

  // 下地（文字の後ろの蛍光ペン）：ペンを押すと付ける・外す。▾ で色と透明度
  const tbCur = () => {
    const raw = node().text_bg ?? inh().text_bg;
    return raw && typeof raw === 'object' ? plain(raw) : raw ? { color: String(raw) } : null;
  };
  const tbWrite = (patch) => {
    const next = { ...(tbCur() || {}), ...patch };
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    return set('text_bg', next);
  };
  const hlBtn = ctl.iconBtn('rich-hl', '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M12 2.5l5.5 5.5-7.5 7.5H5.5V10.5z"/><path d="M5.5 10.5l5 5"/><path d="M3 18.5h5"/></svg><span class="bar"></span>', '下地（蛍光ペン。再クリックで解除）', () => {
    if (tbCur()?.color) set('text_bg', undefined);
    else tbWrite({ color: S.lastTextBg || '#ffff00' });
    showHl(!tbCur()?.color, tbCur()?.color || S.lastTextBg || '#ffff00');
  });
  const showHl = (on, color) => {
    hlBtn.classList.toggle('on', on);
    hlBtn.querySelector('.bar').style.background = normColor(color) || '#ffff00';
  };
  showHl(!!tbCur()?.color, tbCur()?.color || S.lastTextBg || '#ffff00');
  const hlDrop = ctl.dropMenu('下地の色と透明度', (menu, close) => {
    swatchMenu(menu, '下地の色', ['#FFFF00', '#00FF00', '#00FFFF', '#FF66CC', '#FFC000'], tbCur()?.color || S.lastTextBg || '#ffff00', (c) => {
      close();
      S.lastTextBg = c;
      showHl(true, c);
      tbWrite({ color: c });
    });
    const cur0 = tbCur();
    const t = numEl(cur0?.color ? Math.round((1 - Number(cur0.opacity ?? 1)) * 100) : 0, '', (v) => {
      const x = Math.min(100, Math.max(0, +v || 0));
      showHl(true, tbCur()?.color || S.lastTextBg || '#ffff00');
      tbWrite({ color: tbCur()?.color || S.lastTextBg || '#ffff00', opacity: x ? Math.round((1 - x / 100) * 100) / 100 : undefined });
    }, 5);
    t.className = 'tb-alpha';
    const line = h('div', 'rich-menu-row');
    line.append(h('span', null, '透明度'), t, h('span', null, '%'));
    menu.append(line);
    if (cur0?.color) menu.append(ctl.iconBtn('rich-item', '下地なし', '', () => {
      close();
      showHl(false, cur0.color);
      set('text_bg', undefined);
    }));
  });
  hlDrop.prepend(hlBtn);

  // 揃え方（横・縦）：いまの揃え方のアイコンを出し、押すとアイコンを並べたメニューを開く
  const ALIGN_ICONS = {
    left: '<svg viewBox="0 0 18 18" width="18" height="18" stroke="currentColor" stroke-width="1.5"><path d="M2 3.5h14M2 7.5h9M2 11.5h14M2 15.5h9"/></svg>',
    center: '<svg viewBox="0 0 18 18" width="18" height="18" stroke="currentColor" stroke-width="1.5"><path d="M2 3.5h14M4.5 7.5h9M2 11.5h14M4.5 15.5h9"/></svg>',
    right: '<svg viewBox="0 0 18 18" width="18" height="18" stroke="currentColor" stroke-width="1.5"><path d="M2 3.5h14M7 7.5h9M2 11.5h14M7 15.5h9"/></svg>',
  };
  const vIcon = (y) => `<svg viewBox="0 0 18 18" width="18" height="18" fill="none" stroke="currentColor"><rect x="1.5" y="1.5" width="15" height="15" rx="1.5" stroke-width="1.1" opacity=".55"/><path d="M4.5 ${y}h9M4.5 ${y + 3}h9" stroke-width="1.6"/></svg>`;
  const VALIGN_ICONS = { top: vIcon(5), middle: vIcon(7.5), bottom: vIcon(10) };
  const alignPick = (key, icons, opts, title, now) => {
    let cur = now;
    const d = ctl.dropMenu(title, (menu, close) => {
      menu.append(h('div', 'rich-menu-label', title));
      const line = h('div', 'rich-menu-row');
      for (const [v, label] of opts) {
        const b = ctl.iconBtn(`rich-iconopt${v === cur ? ' on' : ''}`, icons[v], label, () => {
          close();
          cur = v;
          arrow.innerHTML = `${icons[v]}<span class="arr">▾</span>`;
          set(key, v);
        });
        line.append(b);
      }
      menu.append(line);
    });
    d.classList.add('near');
    const arrow = d.querySelector('.rich-arrow');
    arrow.classList.add('rich-iconsel');
    arrow.innerHTML = `${icons[cur] || icons[opts[0][0]]}<span class="arr">▾</span>`;
    return d;
  };
  // 画像：▾ で、Finder から選ぶか、フォルダの画像を選ぶ。画像は文字の裏に置く
  const imgWrap = h('span', 'rich-drop');
  const imgBtn = h('button', 'rich-btn rich-image');
  imgBtn.type = 'button';
  imgBtn.title = '画像（文字の背面に配置）';
  imgBtn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="5" width="18" height="14" rx="1.5"/><circle cx="9" cy="10" r="1.8"/><path d="M4 18l5-5 3 3 3-4 5 6"/></svg><span class="arr">▾</span>';
  const imgMenu = h('div', 'rich-menu');
  imgMenu.hidden = true;
  // 画像を選ぶ。このボックスに画像があり、選んだ画像をこのスライドの別のボックスが使っていれば、2 つのボックスの画像を入れ換える
  // （トリミング・スケールバーも画像と一緒に移す）。画像を外したときは、メニューを開いたままにする（続けて選べるように）
  const setImage = (p) => {
    if (p) imgMenu.hidden = true;
    const b = cur();
    if (!b) return;
    const n0 = node();
    const mine = n0.image != null ? String(n0.image) : null;
    const other = p && mine && mine !== p ? curSlide().boxes.find((o) => o.path !== b.path && o.src && o.node && typeof o.node === 'object' && o.node.image != null && String(o.node.image) === p) : null;
    if (other) {
      const on = other.node;
      const od = S.files[other.src.file].doc;
      setProp(od, other.src.path, 'image', mine);
      setProp(od, other.src.path, 'crop', n0.crop != null ? plain(n0.crop) : undefined);
      setProp(od, other.src.path, 'scalebar', n0.scalebar != null ? plain(n0.scalebar) : undefined);
      for (const x of ['image_rotate', 'image_flip', 'crop_rotate', 'image_align', 'image_valign', 'image_cutout', 'image_marks']) setProp(od, other.src.path, x, n0[x] != null ? plain(n0[x]) : undefined);
      setProp(od, other.src.path, 'image_keep_box', true); // 入れ換えでも、ボックスの大きさは変えない
      setProp(od, other.src.path, 'graph_fixed', n0.graph_fixed != null ? String(n0.graph_fixed) : undefined);
      if (other.src.file !== b.src.file) fileChanged(other.src.file);
      S.mergeHist = true;
      return editMany(b, [['image', p], ['image_keep_box', true], ['crop', on.crop != null ? plain(on.crop) : undefined], ['scalebar', on.scalebar != null ? plain(on.scalebar) : undefined], ['image_rotate', on.image_rotate ?? undefined], ['image_flip', on.image_flip ?? undefined], ['crop_rotate', on.crop_rotate ?? undefined], ['image_cutout', on.image_cutout != null ? plain(on.image_cutout) : undefined], ['image_marks', on.image_marks != null ? plain(on.image_marks) : undefined], ['image_align', on.image_align ?? undefined], ['image_valign', on.image_valign ?? undefined], ['graph_fixed', on.graph_fixed != null ? String(on.graph_fixed) : undefined]]).then(() => {
        S.mergeHist = false;
        status(`${String(p).split('/').pop()} と ${mine.split('/').pop()} を入れ替えました（⌘Z で元に戻せます）`);
      });
    }
    const pairs = [['image', p]];
    if (n0.crop != null) pairs.push(['crop', undefined]);
    setBoxImage(b, pairs).then(() => (p ? status(S.pickMsg || '') : !imgMenu.hidden && fillImgMenu()));
  };
  imgBtn.onmousedown = (e) => {
    e.preventDefault();
    if (!imgMenu.hidden) return (imgMenu.hidden = true);
    // ほかのメニュー（余白の上下左右・▾ のメニュー）は閉じる
    el.querySelectorAll('.rich-menu').forEach((m) => m !== imgMenu && (m.hidden = true));
    fillImgMenu();
  };
  function fillImgMenu() {
    imgMenu.innerHTML = '';
    const item = (html, fn) => {
      const b = h('button', 'rich-btn rich-item');
      b.type = 'button';
      b.innerHTML = html;
      b.onmousedown = (ev) => {
        ev.preventDefault();
        fn();
      };
      imgMenu.append(b);
      return b;
    };
    item('Finder から選択…', () => {
      imgMenu.hidden = true;
      pickImageFile().then((p) => p && setImage(p));
    });
    if (node().image != null) item('画像を削除', () => setImage(undefined));
    const list = h('div', 'rich-imgs');
    imgMenu.append(list);
    // HEIC と未描画のグラフ YAML は、まだ画像化していないものは名前だけ出す（全部を変えると時間がかかる・YAML は <img> として読めないため）。画像化済みのものは縮小画像で出す
    const heics = (S.heics || []).filter((x) => !S.imageURLs.get(x));
    const graphs = S.assets.filter((x) => isGraphSrc(x) && !S.imageURLs.get(x));
    const imgs = [...new Set([...S.assets.filter((x) => !isGraphSrc(x) || S.imageURLs.get(x)), ...(S.heics || []).filter((x) => S.imageURLs.get(x))])];
    if (!imgs.length && !heics.length && !graphs.length) list.append(h('div', 'note', 'フォルダに画像がありません'));
    for (const [mark, arr] of [['YAML', graphs], ['HEIC', heics]]) {
      for (const a of arr) {
        const b = h('button', 'rich-btn rich-item rich-thumb');
        b.type = 'button';
        b.title = a;
        b.append(h('span', 'heic-mark', mark), h('span', 'name', a.split('/').pop()));
        b.onmousedown = (ev) => {
          ev.preventDefault();
          imgMenu.hidden = true;
          setImage(a);
        };
        list.append(b);
      }
    }
    Promise.all(imgs.map(loadImage)).then(() => {
      for (const a of imgs) {
        if (!S.imageURLs.get(a)) continue;
        const b = h('button', 'rich-btn rich-item rich-thumb');
        b.type = 'button';
        b.title = a;
        const im = document.createElement('img');
        im.src = S.imageURLs.get(a);
        b.append(im, h('span', 'name', a.split('/').pop()));
        b.onmousedown = (ev) => {
          ev.preventDefault();
          setImage(a);
        };
        list.append(b);
      }
      fitMenu(imgMenu);
    });
    imgMenu.hidden = false;
    fitMenu(imgMenu);
  }
  imgWrap.append(imgBtn, imgMenu);
  // 画像の補正：「明るさ/コントラスト ▾」「透明度 ▾」（画像のあるボックスだけ）。押すと段階の縮小画像の一覧を開く
  const adjMenus = [];
  const imgElOf = () => (S.layout && curSlide()?.elements.find((e) => e.path === path && e.type === 'image')) || null;
  const adjDrop = (kind, label, icon) => {
    const w = h('span', 'rich-drop');
    const b = h('button', 'rich-btn rich-adj');
    b.type = 'button';
    b.title = label;
    b.innerHTML = `${icon}<span class="arr">▾</span>`; // 文字は出さない（名前は title。マウスを乗せると出る）
    const menu = h('div', 'rich-menu adj-menu');
    menu.hidden = true;
    adjMenus.push(menu);
    const fill = () => {
      menu.innerHTML = '';
      const bx = cur();
      const ie = imgElOf();
      menu.append(bx && ie ? adjMenuContent(kind, bx, ie, () => !menu.hidden && fill()) : h('div', 'note', '画像が読み込まれていません'));
      fitMenu(menu);
    };
    b.onmousedown = (e) => {
      e.preventDefault();
      if (!menu.hidden) return (menu.hidden = true);
      el.querySelectorAll('.rich-menu').forEach((m) => m !== menu && (m.hidden = true));
      menu.hidden = false;
      fill();
    };
    w.append(b, menu);
    return w;
  };
  const SUN = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/></svg>';
  const CHECKER = '<svg viewBox="0 0 24 24" width="18" height="18"><rect x="3" y="3" width="18" height="18" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3 3h6v6H3zM15 3h6v6h-6zM9 9h6v6H9zM3 15h6v6H3zM15 15h6v6h-6z" fill="currentColor" opacity=".45"/></svg>';
  const adjDrops = node().image != null ? [adjDrop('lum', '明るさ/コントラスト', SUN), adjDrop('alpha', '透明度', CHECKER)] : [];
  // 画像の 180 度回転・左右反転（もう一度押すと戻る）。グラフは描き直されるので対象にしない
  const turnBtn = (kind, title, icon) => {
    const on = () => (kind === 'rotate' ? Number(node().image_rotate) === 180 : node().image_flip === true);
    const b = ctl.iconBtn('rich-turn', icon, title, () => {
      const bx = cur();
      if (bx) Promise.resolve(turnImage(bx, kind)).then(() => b.classList.toggle('on', on()));
    });
    b.classList.toggle('on', on());
    return b;
  };
  const ROT180 = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 0 1 16 0"/><path d="M16.8 9.2L20 12.4l3-3.2"/><text x="12" y="21" text-anchor="middle" font-size="8.5" font-family="Arial, sans-serif" font-weight="700" fill="currentColor" stroke="none">180°</text></svg>';
  const FLIP = '<svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M12 3v18" fill="none" stroke-dasharray="2.5 2.2"/><path d="M9.5 6.5v11H2.5z" fill="none"/><path d="M14.5 6.5v11h7z" fill="currentColor"/></svg>';
  const turnBtns = node().image != null && !isGraphSrc(node().image) ? [turnBtn('rotate', '画像を 180° 回転（再クリックで元に戻す）', ROT180), turnBtn('flip', '画像を左右反転（再クリックで元に戻す）', FLIP)] : [];
  // 枠線：▾ のメニューで、対象（画像・ボックス）と、太さ・色・点線を選ぶ。画像とボックスの枠線は別々に付けられる
  let bdOf = node().image != null ? 'image' : 'box';
  const bdKey = () => (bdOf === 'image' ? 'image_border' : 'border');
  const bdCur = () => {
    const b = node()[bdKey()];
    return b && typeof b === 'object' && Number(b.width ?? 1) > 0 ? { width: 1, color: '#000000', ...plain(b) } : null;
  };
  const bdMark = () => bdArrow.classList.toggle('on', [node().image != null && node().image_border, node().border].some((b) => b && Number(b.width ?? 1) > 0));
  const bdWrite = (patch) => {
    const next = { ...(bdCur() || borderNext()), ...patch };
    if (!next.dash) delete next.dash;
    return Promise.resolve(set(bdKey(), next.width > 0 ? next : undefined)).then(bdMark);
  };
  const borderDrop = ctl.dropMenu('枠線', function build(menu, close) {
    const again = () => {
      menu.innerHTML = '';
      build(menu, close);
      fitMenu(menu);
    };
    menu.classList.add('border-menu');
    menu.append(h('div', 'rich-menu-label', '枠線'));
    const line = (...kids) => {
      const d = h('div', 'rich-menu-row');
      d.append(...kids);
      menu.append(d);
    };
    if (node().image != null) {
      line(h('span', null, '対象'), selectEl([['image', '画像'], ['box', 'ボックス']], bdOf, (v) => {
        bdOf = v;
        again();
      }));
    }
    const w = numEl(bdCur()?.width ?? 0, '0', (v) => {
      if (!(+v >= 0)) return;
      const had = !!bdCur();
      bdWrite({ width: +v }).then(() => {
        if (had === !!bdCur() || menu.hidden) return;
        again(); // 付いた・外れたときは「枠線を外す」の有無が変わる
        menu.querySelector('input[type=number]').focus();
      });
    }, 0.5);
    w.min = '0';
    w.className = 'tb-alpha';
    w.title = '太さ。0 で枠線なし';
    line(h('span', null, '太さ'), w, h('span', null, 'pt'));
    swatchMenu(menu, '色', ['#000000', '#FFFFFF', '#FF0000', '#0070C0', '#FFC000', '#00B050'], bdCur()?.color || borderNext().color, (c) => bdWrite({ color: c }).then(again),
      { key: `${path}|${bdKey()}`, usage: 'ring', onCommit: (v) => {
        const fresh = !bdCur();
        return bdWrite({ color: v }).then(() => fresh && again());
      } });
    line(dashField({
      value: bdCur()?.dash,
      width: () => bdCur()?.width || borderNext().width,
      target: () => previewEl(`svg.bdr[data-of="${bdOf}"][data-path="${CSS.escape(path)}"] :is(rect, polygon)`),
      onCommit: (v) => {
        const fresh = !bdCur();
        bdWrite({ dash: v }).then(() => fresh && again());
      },
    }));
    if (bdCur()) menu.append(ctl.iconBtn('rich-item', '枠線なし', '', () => {
      close();
      Promise.resolve(set(bdKey(), undefined)).then(bdMark);
    }));
  });
  const bdArrow = borderDrop.querySelector('.rich-arrow');
  bdArrow.classList.add('rich-iconsel');
  borderDrop.classList.add('near');
  bdArrow.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"><rect x="4" y="4" width="16" height="16" stroke-width="3"/></svg><span class="arr">▾</span>';
  bdMark();
  // 背景色：▾ のメニューで色を選ぶ・外す。画像の背景と、分けた背景は、ここでは変えない（色で置き換えると消えてしまうため）
  const bgNow = () => node().background;
  const bgIsColor = () => {
    const b = bgNow();
    return b == null || typeof b === 'string' || (!isBgTree(b) && !b.image);
  };
  const bgColor = () => (typeof bgNow() === 'string' ? bgNow() : bgIsColor() ? bgNow()?.color : null);
  const bgDrop = ctl.dropMenu('ボックスの背景色', (menu, close) => {
    if (!bgIsColor()) {
      menu.append(h('div', 'rich-menu-label', '背景に画像または分割した背景があります。「背景を編集」で変更してください'));
      return;
    }
    swatchMenu(menu, 'ボックスの背景色', ['#FFFFFF', '#000000', '#F2F2F2', '#FFF2CC', '#DDEBF7', '#E2F0D9', '#FCE4D6'], bgColor() || '#ffffff', (c) => {
      close();
      set('background', c);
    }, { key: `${path}|background`, usage: 'fill', onCommit: (v) => set('background', v) });
    if (bgNow() != null) menu.append(ctl.iconBtn('rich-item', '背景色なし', '', () => {
      close();
      set('background', undefined);
    }));
  });
  const bgArrow = bgDrop.querySelector('.rich-arrow');
  bgArrow.classList.add('rich-iconsel');
  bgDrop.classList.add('near');
  bgArrow.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"><path d="M10 3.5l7.5 7.5-6.5 6.5-7.5-7.5z"/><path d="M4 10.5h13"/><path d="M20 13.5c1 1.5 1.5 2.3 1.5 3a1.5 1.5 0 0 1-3 0c0-.7.5-1.5 1.5-3z" fill="currentColor" stroke="none"/><rect class="bg-bar" x="3" y="20" width="18" height="3.5" stroke-width=".6"/></svg><span class="arr">▾</span>';
  // 余白：文字の余白（padding）と画像の余白（image_padding）。上下左右に同じ値。書いていなければ 0.2 cm
  const u0 = S.layout.unit;
  const padOf = (p) => {
    const b4 = parseBox(p, u0);
    return b4.t === b4.r && b4.t === b4.b && b4.t === b4.l ? Math.round(b4.t * 1000) / 1000 : '';
  };
  // 書いていないときの値（既定値と同じ値を入れたら書かない）。画像の余白の既定は画像によって違う（写真・cover は 0、ほかは 0.2 cm）
  const defOf = (key) => (key === 'padding' ? padOf(defaultPadding('text')) : padOf(imagePadding({ ...node(), image_padding: undefined })));
  const padIn = (key, cur) => {
    const i = numEl(padOf(cur), 'Custom', (v) => {
      if (v === '' || !(+v >= 0)) return;
      const n = Math.round(+v * 1000) / 1000;
      set(key, n === defOf(key) ? undefined : n);
    }, 0.1);
    i.min = '0';
    i.className = 'rich-pad';
    return i;
  };
  // 数値の欄の右の ▾：上・右・下・左を別々に変える（文字の余白には、枠線を余白の内側に引くチェックも出す）
  const padMenus = [];
  const padDrop = (key, curVal, withInset, mainIn) => {
    const wrapD = h('span', 'rich-drop');
    const btn = h('button', 'rich-btn rich-arrow', '▾');
    btn.type = 'button';
    btn.title = '上・右・下・左を個別に設定';
    const menu = h('div', 'rich-menu');
    menu.hidden = true;
    padMenus.push(menu);
    btn.onmousedown = (e) => {
      e.preventDefault();
      if (!menu.hidden) return (menu.hidden = true);
      el.querySelectorAll('.rich-menu').forEach((m) => m !== menu && (m.hidden = true));
      menu.innerHTML = '';
      const b4 = parseBox(curVal(), u0);
      const v = [b4.t, b4.r, b4.b, b4.l].map((x) => Math.round(x * 1000) / 1000);
      menu.append(h('div', 'rich-menu-label', `${{ padding: '文字の余白', image_padding: '画像の余白', background_padding: '背景の余白' }[key]}（${u0}）`));
      const line = h('div', 'rich-menu-row');
      [['↑', '上'], ['→', '右'], ['↓', '下'], ['←', '左']].forEach(([icon, title], k) => {
        const ic = h('span', 'pad-ic', icon);
        ic.title = title;
        const inp = numEl(v[k], '0', (x) => {
          v[k] = x === '' ? 0 : Math.max(0, +x);
          if (mainIn) {
            const pv = v[0] === v[1] && v[0] === v[2] && v[0] === v[3] ? String(Math.round(v[0] * 1000) / 1000) : '';
            mainIn.value = pv;
            mainIn.dataset.v0 = pv;
          }
          const b = cur();
          if (b) set(key, key === 'background_padding' ? (v.every((x) => x === v[0]) ? v[0] : v.slice()) : padValue(b, v.slice()));
        }, 0.1);
        inp.min = '0';
        inp.className = 'rich-pad';
        line.append(ic, inp);
      });
      menu.append(line);
      if (withInset) menu.append(checkEl(INSET_LABEL, !!node().background_inset, (x) => cur() && editMany(cur(), insetPairs(cur(), x))));
      menu.hidden = false;
      fitMenu(menu);
    };
    wrapD.append(btn, menu);
    return wrapD;
  };
  // 数値の欄と ▾ を 1 つの欄に見せる
  const padField = (inp, drop) => {
    const f = h('span', 'pad-field');
    f.append(inp, drop);
    return f;
  };
  const grpPad = h('span', 'rich-group rich-pads');
  const txtPadIn = padIn('padding', node().padding ?? defaultPadding('text'));
  const imgPadIn = padIn('image_padding', imagePadding(node()));
  grpPad.append(
    h('span', 'pad-title', '余白'),
    h('span', 'pad-sub', '文字'), padField(txtPadIn, padDrop('padding', () => node().padding ?? defaultPadding('text'), true, txtPadIn)),
    h('span', 'pad-sub', '画像'), padField(imgPadIn, padDrop('image_padding', () => imagePadding(node()), false, imgPadIn)),
  );
  // 背景の余白：背景のあるボックスだけに出す。鍵が閉じていれば、文字と画像の余白の小さいほうに合わせ続ける。
  // 長さを手で変えると鍵が開き、鍵を押して閉じると、また合わせる
  const bgPadNow = () => {
    const p = backgroundPadding(node(), cur()?.kind, u0, node().fit ?? inh().fit);
    return [p.t, p.r, p.b, p.l];
  };
  const bgPadIn = numEl('', 'Custom', (v) => {
    if (v === '' || !(+v >= 0)) return;
    set('background_padding', Math.round(+v * 1000) / 1000);
  }, 0.1);
  bgPadIn.min = '0';
  bgPadIn.className = 'rich-pad';
  const lock = h('button', 'rich-btn pad-lock');
  lock.type = 'button';
  lock.onmousedown = (e) => {
    e.preventDefault();
    bgPadIn.blur();
    const a = bgPadNow().map((x) => Math.round(x * 1000) / 1000);
    set('background_padding', node().background_padding === 'auto' ? (a.every((x) => x === a[0]) ? a[0] : a) : 'auto');
  };
  const bgPadBox = h('span', 'pad-bg');
  bgPadBox.append(h('span', 'pad-sub', '背景'), padField(bgPadIn, padDrop('background_padding', bgPadNow, false, bgPadIn)), lock);
  grpPad.append(bgPadBox, h('span', 'pad-unit', u0));
  // パネルは書き換えのたびには作り直さないので、背景の有無・色・余白・鍵を今の状態に合わせる
  grpPad.syncBg = () => {
    const has = bgNow() != null;
    bgPadBox.hidden = !has;
    bgArrow.classList.toggle('on', has);
    const bar = bgArrow.querySelector('.bg-bar');
    bar.setAttribute('fill', normColor(solidOf(bgColor())) || 'none');
    if (!has) return;
    if (document.activeElement !== bgPadIn) bgPadIn.value = bgPadIn.dataset.v0 = bgPadIn._liveVal = String(padOf(bgPadNow()));
    const on = node().background_padding === 'auto';
    lock.classList.toggle('on', on);
    lock.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="5" y="11" width="14" height="9.5" rx="1.5" fill="${on ? 'currentColor' : 'none'}"/><path d="${on ? 'M8 11V7.5a4 4 0 0 1 8 0V11' : 'M8 11V7.5a4 4 0 0 1 7.7-1.5'}"/></svg>`;
    lock.title = on ? '文字と画像の余白の小さい方に自動調整中（クリックで解除）' : '文字と画像の余白の小さい方に自動調整';
  };
  grpPad.syncBg();
  // 並び：1 行目 文字の飾り・色・大きさ・箇条書き・揃え方 ／ 2 行目 下地・光彩・画像（補正・回転・反転）・枠線 ／ 3 行目 余白
  const n00 = node();
  const i00 = inh();
  const k00 = cur()?.kind;
  const alignH = alignPick('align', ALIGN_ICONS, H_OPTS, '揃え方（横）', alignNow(k00, n00, i00, 'align'));
  const alignV = alignPick('valign', VALIGN_ICONS, V_OPTS, '揃え方（縦）', alignNow(k00, n00, i00, 'valign'));
  // 行ごとに入れ物を分け、行の中では折り返さない（パネルの幅は、いちばん長い行に合わせる）
  const line1 = h('div', 'rich-row');
  const line2 = h('div', 'rich-row');
  const line3 = h('div', 'rich-row');
  line1.append(...ctl.bar.children, alignH, alignV);
  line2.append(hlDrop, glowDrop, h('span', 'rich-sep'), imgWrap, ...adjDrops, ...turnBtns, h('span', 'rich-sep'), borderDrop, bgDrop);
  line3.append(grpPad);
  // 回転は余白とは別の項目：区切りの縦線を挟む
  if (isFreeText(cur())) line3.append(h('span', 'rich-sep'), rotField(cur()));
  ctl.bar.append(line1, line2, line3);
  // グラフ YAML を置いたボックスでは、「図として固定」チェックをサポートパネルに出す
  if (isGraphSrc(n00.image)) {
    const line4 = h('div', 'rich-row graph-fix');
    const fixChk = checkEl('図として固定', n00.graph_fixed != null, async (x) => {
      const b = cur();
      if (!b) return;
      await setGraphFixed(b, x);
      const nb = cur();
      if (nb && S.support?.path === nb.path) syncGraphFixed(nb); // 固定できなかったときは、チェックを元に戻す
    });
    fixChk.title = '現在のグラフを PNG に保存して固定します（再描画しないため、すぐに表示されます）';
    line4.append(fixChk, h('span', 'pad-unit', n00.graph_fixed != null ? String(n00.graph_fixed).split('/').pop() : ''));
    ctl.bar.append(line4);
  }
  document.addEventListener('mousedown', function outside(e) {
    if (!el.isConnected) return document.removeEventListener('mousedown', outside);
    if (!e.target.closest?.('.rich-drop')) {
      imgMenu.hidden = true;
      padMenus.forEach((m) => (m.hidden = true));
      adjMenus.forEach((m) => (m.hidden = true));
    }
  });

  // 行間・段落の間隔・余白の分け方（見出しを付けず、余白の行と同じ形で並べる）
  const more = h('div', 'support-more');
  const b0 = cur();
  const n0 = node();
  const f0 = font();
  const i0 = inh();
  // 段落の間隔の欄に、選んだ段落の間隔を出す
  let spaceIn = null;
  const showSpace = () => {
    if (!spaceIn || document.activeElement === spaceIn) return;
    const v = ctl.paraSpaceAt();
    spaceIn.value = String(v ?? boxSpaceShown());
  };
  // カーソルを置く前に欄に出す値：2 つ目以降の段落の前の、実際の間隔（段落に書いた <space N> を含む）。そろっていなければ ''
  const boxSpaceShown = () => {
    const box = node().para_space ?? inh().para_space ?? 0;
    const vs = [...new Set(paragraphs(node().text).slice(1).map((p) => paraSpaceOf(p) ?? box))];
    return vs.length > 1 ? '' : vs.length ? vs[0] : box;
  };
  // 段落の頭の <space N> を外した文字（最初の段落の頭のものも外す）
  const stripParaSpaces = (text) => paragraphs(text).map((p) => p.replace(/^((?:<li(?:\s+hidden)?>|<space\s+[\d.]+\s*(?:pt)?\s*>)*)/i, (m) => m.replace(/<space\s+[\d.]+\s*(?:pt)?\s*>/gi, ''))).join('\n');
  // フォントは、畳まずに書式のボタンのすぐ下に出す（選んだボックスの文字のフォント）
  // 1 行に、英語のフォントと日本語のフォントを並べる
  const fonts = h('div', 'support-line support-fonts');
  const fEn = selectEl(FONT_OPTS, f0.family ?? DEFAULT_FONT, (v) => set(['font', 'family'], v));
  const fJa = selectEl(JA_FONT_OPTS, f0.family_ja ?? DEFAULT_FONT_JA, (v) => set(['font', 'family_ja'], v));
  fEn.title = 'フォント（英語）';
  fJa.title = 'フォント（日本語）';
  fonts.append(h('span', 'pad-title', 'フォント'), h('span', 'pad-sub', '英語'), fEn, h('span', 'pad-sub', '日本語'), fJa);
  // 段落の間隔：書く欄で選んだ段落だけを変える（複数の段落を選べば、その中の段落どうしの間。1 つの段落の中なら、その段落の前）。
  // 書く欄にカーソルを置く前は、ボックス全体の段落の間隔を変える（段落ごとに書いた <space N> も外して、全部の段落をその間隔にする）
  spaceIn = numEl(boxSpaceShown(), '', (v) => {
    const n = +v > 0 ? +v : 0;
    if (ctl.applyParaSpace(n)) return;
    const b = cur();
    if (!b) return;
    const pairs = [...textNextPairs(b), ['para_space', n > 0 ? n : undefined]];
    const t = node().text;
    if (typeof t === 'string') {
      const t2 = stripParaSpaces(t);
      if (t2 !== t) pairs.push(['text', t2]);
    }
    if (b.kind === 'text') S.pendingFit = [b.path];
    return editMany(b, pairs);
  });
  spaceIn.min = '0';
  spaceIn.title = '選択した段落間の間隔（1 つの段落内の場合は、その段落の前の間隔）';
  const lhIn = numEl(n0.line_height ?? i0.line_height ?? 1.2, '', (v) => +v > 0 && set('line_height', +v), 0.05);
  lhIn.min = '0.05';
  lhIn.className = spaceIn.className = 'support-num';
  const spacing = h('div', 'support-line');
  spacing.append(h('span', 'pad-title', '行間'), lhIn, h('span', 'pad-unit', '倍'), h('span', 'pad-title pad-gap', '段落の間隔'), spaceIn, h('span', 'pad-unit', 'pt'));
  const lineOf = (...kids) => {
    const d = h('div', 'support-line');
    d.append(...kids);
    return d;
  };
  more.append(
    spacing,
    (() => {
      // 「テキストの［下・上・右・左］に生じた余白を別のボックスにする」。チェックで入り切り、プルダウンで余白の側を選ぶ
      const hasImg = n0.image != null;
      const chk = checkEl(hasImg ? '' : 'テキストの', n0.split_below !== false, (x) => {
        const b = cur();
        if (!b) return;
        if (x) {
          S.pendingFit = [b.path];
          return editOne(b, 'split_below', undefined);
        }
        return unfitTextBelow(b);
      });
      const sideSel = selectEl([['bottom', '下'], ['top', '上'], ['right', '右'], ['left', '左']], SPLIT_SIDES.includes(n0.split_side) ? n0.split_side : 'bottom', (v) => {
        const b = cur();
        if (b) return setSplitSide(b, v === 'bottom' ? undefined : v);
      });
      sideSel.className = 'support-side';
      // 余白をどうするか：テキストは「削除して隣接するボックスを詰める」が既定（split_mode: box で別のボックスにする）。画像は従来どおり別のボックスにするが既定
      const isImgTgt = hasImg && n0.split_target === 'image';
      const curMode = isImgTgt ? (n0.split_mode === 'close' ? 'close' : 'box') : (n0.split_mode === 'box' ? 'box' : 'close');
      const modeSel = selectEl([['close', '削除して間隔を詰める'], ['box', '別のボックスに分割']], curMode, (v) => {
        const b = cur();
        if (!b) return;
        const imgT = b.node?.image != null && b.node?.split_target === 'image';
        const val = imgT ? (v === 'close' ? 'close' : undefined) : (v === 'box' ? 'box' : undefined);
        return setSplitSide(b, val, 'split_mode');
      });
      modeSel.className = 'support-side';
      const tail = [h('span', 'chk-tail', 'の余白を'), modeSel];
      // 画像のあるボックスでは、テキストと画像のどちらの余白かも選ぶ（split_target: image。テキストは書かない）
      if (!hasImg) return lineOf(chk, sideSel, ...tail);
      const tgtSel = selectEl([['text', 'テキスト'], ['image', '画像']], n0.split_target === 'image' ? 'image' : 'text', (v) => {
        const b = cur();
        if (b) return setSplitSide(b, v === 'image' ? 'image' : undefined, 'split_target');
      });
      tgtSel.className = 'support-side';
      return lineOf(chk, tgtSel, h('span', 'chk-tail', 'の'), sideSel, ...tail);
    })(),
  );
  // ふだんは鉛筆のアイコンだけを小さく出し、マウスを乗せると開く。マウスが離れても開いたままにし、左上の × で畳む
  // （開いているか畳んでいるかは、別のボックスを選んでも引き継ぐ）
  const pen = h('button', 'support-pen');
  pen.type = 'button';
  pen.title = '書式（ホバーで展開）';
  pen.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M14 6l4 4"/></svg>';
  pen.onmousedown = (e) => e.preventDefault();
  el.classList.add('collapsed');
  el.append(pen, head, ctl.bar, fonts, more);
  document.body.append(el);
  requestAnimationFrame(fitSupportLabels);
  S.support = { path, el, ctl, moved: false };
  restoreSupportPos(prevPos);
  // 同じボックスのパネルを作り直すとき（描き直したなど）は、開いていれば開いたまま作る（× で畳むまで）。
  // 別のボックスを選んだときは畳む（prevPos は、同じボックスのパネルがあったときだけある）
  if (S.supportOpen && prevPos) {
    el.classList.remove('collapsed');
    S.support.open = true;
  } else S.supportOpen = false;
  const expand = () => {
    if (!el.classList.contains('collapsed')) return;
    const anchor = el.getBoundingClientRect();
    el.classList.remove('collapsed');
    S.support && (S.support.open = true);
    S.supportOpen = true;
    fitSupportLabels();
    // 開いたパネルが画面からはみ出すときは、内側に寄せる
    const r = el.getBoundingClientRect();
    if (r.right > innerWidth - 4) el.style.left = `${Math.max(4, Math.round(innerWidth - 4 - r.width))}px`;
    if (r.bottom > innerHeight - 4) el.style.top = `${Math.max(4, Math.round(innerHeight - 4 - r.height))}px`;
    openAvoidTarget(el, anchor);
  };
  el.onmouseenter = () => {
    delete el.dataset.relocated;
    expand();
  };
  // マウスが離れても開いたままにする（× で畳む）
  const close = h('button', 'support-close', '×');
  close.type = 'button';
  close.title = '折りたたみ（再ホバーで展開）';
  close.onmousedown = (e) => e.preventDefault();
  close.onpointerdown = (e) => e.stopPropagation(); // つまみのドラッグにしない
  close.onclick = () => {
    // パネルの中の欄に書いていたら、書いた値を入れてから畳む
    const a = document.activeElement;
    if (a && el.contains(a)) a.blur();
    el.querySelectorAll('.rich-menu').forEach((m) => (m.hidden = true));
    el.classList.add('collapsed');
    if (S.support) S.support.open = false;
    S.supportOpen = false;
    positionSupport();
  };
  head.prepend(close);

  // ドラッグで動かす（つまみを持って動かす）
  head.onpointerdown = (e) => {
    e.preventDefault();
    head.setPointerCapture(e.pointerId);
    const r = el.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    head.onpointermove = (ev) => {
      S.support.moved = true;
      el.style.left = `${Math.round(ev.clientX - dx)}px`;
      el.style.top = `${Math.round(ev.clientY - dy)}px`;
    };
    head.onpointerup = () => {
      head.onpointermove = head.onpointerup = null;
    };
  };
  queueMicrotask(fitSupportLabels);
}


// その <br> が ↵ の直後にあるか（間の空の文字の節は読み飛ばす）
function afterMark(br) {
  let p = br.previousSibling;
  while (p && p.nodeType === 3 && !p.nodeValue.replace(/\u200b/g, '')) p = p.previousSibling;
  return !!p?.classList?.contains('sb');
}

// 色が付いていないことを表す色（書き出すときに色の印ごと外す）
export const NO_COLOR = '#010203';
// "rgb(r, g, b)" や "#rgb" を "RRGGBB" にする
export function toHex6(c) {
  const m = String(c).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (m) return [m[1], m[2], m[3]].map((x) => (+x).toString(16).padStart(2, '0')).join('').toUpperCase();
  const s = String(c).replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(s)) return s.split('').map((x) => x + x).join('').toUpperCase();
  return /^[0-9a-f]{6}$/i.test(s) ? s.toUpperCase() : null;
}

export function serializeRich(root) {
  const TAGS = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', SUP: 'sup', SUB: 'sub' };
  const inline = (n) => {
    let out = '';
    for (const c of n.childNodes) {
      if (c.nodeType === 3) out += c.nodeValue.replace(/ /g, ' ').replace(/​/g, '');
      else if (c.nodeType === 1) {
        if (c.classList?.contains('sb')) continue;
        if (c.nodeName === 'BR') {
          // ↵ の直後の <br> と、<br class="soft">（プレビューに直接書くときの段落の中の改行）だけが段落の中の改行。
          // ほかの <br> は空の行を保つための置き物
          if (afterMark(c) || c.classList?.contains('soft')) out += '<br>';
          continue;
        }
        const t = TAGS[c.nodeName];
        // グラデーション：<span class="gr" data-grad>
        if (c.nodeName === 'SPAN' && c.dataset.grad) {
          out += `<color ${c.dataset.grad}>${inline(c)}</color>`;
          continue;
        }
        // 一部の文字の大きさ：<span class="fs" data-size>（色も付いていれば、その色も書く）
        if (c.nodeName === 'SPAN' && c.classList.contains('fs')) {
          const cc = c.style?.color ? toHex6(c.style.color) : null;
          const ct = cc && cc !== NO_COLOR.slice(1).toUpperCase() ? cc : null;
          out += `${ct ? `<color #${ct}>` : ''}<size ${+c.dataset.size}>${inline(c)}</size>${ct ? '</color>' : ''}`;
          continue;
        }
        // 一部の文字の光彩：<span class="gl" data-glow>（色も付いていれば、その色も書く）
        if (c.nodeName === 'SPAN' && c.classList.contains('gl')) {
          let g = null;
          try {
            g = JSON.parse(c.dataset.glow || 'null');
          } catch {
            g = null;
          }
          const cc = c.style?.color ? toHex6(c.style.color) : null;
          const ct = cc && cc !== NO_COLOR.slice(1).toUpperCase() ? cc : null;
          out += `${ct ? `<color #${ct}>` : ''}${g ? glowTag(g) : ''}${inline(c)}${g ? '</glow>' : ''}${ct ? '</color>' : ''}`;
          continue;
        }
        // 下線：<u>（一重線）、<u class="ud">（二重線）、<u class="ui" data-img data-w>（画像の線）
        if (c.nodeName === 'U') {
          const open = c.classList.contains('ui') ? `<u img="${c.dataset.img}" w="${c.dataset.w || 2}">` : c.classList.contains('ud') ? '<u double>' : '<u>';
          out += `${open}${inline(c)}</u>`;
          continue;
        }
        // 色：<span style="color:…">（入力欄で付けたもの）か <font color="…">
        const raw = c.nodeName === 'FONT' ? c.getAttribute('color') : c.style?.color;
        const col = raw ? toHex6(raw) : null;
        const colTag = col && col !== NO_COLOR.slice(1).toUpperCase() ? col : null;
        if (colTag) out += `<color #${colTag}>`;
        if (t) out += `<${t}>`;
        out += inline(c);
        if (t) out += `</${t}>`;
        if (colTag) out += '</color>';
      }
    }
    return out;
  };
  const paras = [];
  let pending = null;
  for (const c of root.childNodes) {
    if (c.nodeType === 1 && (c.nodeName === 'DIV' || c.nodeName === 'P')) {
      if (pending !== null) paras.push(pending);
      pending = null;
      // 最初の段落の前の間隔は効かないので書かない
      const sp = paras.length ? c.dataset?.space : null;
      paras.push((sp != null && sp !== '' ? `<space ${+sp}>` : '') + (c.classList.contains('li') ? (c.classList.contains('lih') ? '<li hidden>' : '<li>') : '') + inline(c));
    } else {
      pending = (pending ?? '') + inline({ childNodes: [c] });
    }
  }
  if (pending !== null) paras.push(pending);
  return paras.join('\n')
    .replace(/<(b|i|sup|sub)><\/\1>/g, '')
    .replace(/<u[^>]*><\/u>/g, '')
    .replace(/<size [\d.]+><\/size>/g, '')
    .replace(/<color (?:#[0-9A-F]{6}|gradient\([^()<>]*\))><\/color>/g, '')
    .replace(/<glow[^>]*><\/glow>/g, '')
    // 隣り合う同じ色はまとめる
    .replace(/<color (#[0-9A-F]{6})>((?:(?!<\/?color)[\s\S])*)<\/color><color \1>/g, '<color $1>$2');
}

