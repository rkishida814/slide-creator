// プレビュー上のスケールバー選択・移動・書式パネル・整列
import { setProp } from './edit.js';
import { sbStyle, barPx, metersPerPx, SB_DEFAULT, sbNatXY, sbRelXY, sbPeer, sbPeerX, sbPeerWhy } from '../src/core/scalebar.js';
import { findBox, freeOnly, S, $, h, curSlide, status, numEl, selectEl, isPageFree } from './state.js';
import { canvasPoint, placeIn, applyView, setSel, hover } from './preview.js';
import { fileChanged, plain } from './history-split.js';
import { noteSb, noteSbSpot, sbSpotAt } from './last-style.js';
import { renderProps } from './props.js';
import { pickAt } from './layers-export.js';
import { supportPos, closeSupport, restoreSupportPos, positionSupport, openAvoidTarget } from './inline-support.js';
import { ALIGN_DIR, dirEdge, alignDelta } from './align.js';
import { objOrder, alignBaseKey } from './objsel.js';

// ---------------------------------------------------------------- スケールバー（プレビューの上で選ぶ・動かす・揃える）
// 選んだスケールバーは、画像のボックスのパスで S.sbSel に持つ（押した順。最初のものが揃える基準）
export function sbHasBar(p) {
  const b = findBox(p);
  return !!(b && b.src && b.node?.scalebar && typeof b.node.scalebar === 'object');
}
export function sbSelList() {
  return (S.sbSel || []).filter(sbHasBar);
}
function sbSec() {
  return $('#frame').contentDocument?.querySelector('section.slide');
}
// バーと数値を合わせた範囲（キャンバスの単位）。描いた要素の位置から測る
export function sbRect(p) {
  const sec = sbSec();
  if (!sec || !S.view) return null;
  const els = sec.querySelectorAll(`[data-sb="${CSS.escape(p)}"]`);
  if (!els.length) return null;
  const sr = sec.getBoundingClientRect();
  const k = S.view.s * S.ppu;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const el of els) {
    const r = el.getBoundingClientRect();
    x0 = Math.min(x0, r.left);
    y0 = Math.min(y0, r.top);
    x1 = Math.max(x1, r.right);
    y1 = Math.max(y1, r.bottom);
  }
  return { x: (x0 - sr.left) / k, y: (y0 - sr.top) / k, w: (x1 - x0) / k, h: (y1 - y0) / k };
}
// バーの線だけの範囲（数値の文字を含まない。キャンバスの単位）。揃えるときの基準
export function sbLineRect(p) {
  const e = curSlide()?.elements.find((x) => x.type === 'scalebar' && x.path === p);
  return e ? { x: Math.min(e.x1, e.x2), y: e.y - e.wu / 2, w: Math.abs(e.x2 - e.x1), h: e.wu } : null;
}
function sbImageEl(p) {
  return curSlide()?.elements.find((x) => x.type === 'image' && x.path === p) || null;
}
export function sbUnionRect() {
  const rs = sbSelList().map(sbRect).filter(Boolean);
  if (!rs.length) return null;
  const x0 = Math.min(...rs.map((r) => r.x));
  const y0 = Math.min(...rs.map((r) => r.y));
  const x1 = Math.max(...rs.map((r) => r.x + r.w));
  const y1 = Math.max(...rs.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
// マウスの下のスケールバー（画像のボックスのパス）。少し外側（4px）まで当たりとする
export function sbHit(e) {
  const sec = sbSec();
  if (!sec || !S.view) return null;
  const pad = 4 / (S.view.s * S.ppu);
  const p = canvasPoint(e);
  let best = null;
  for (const path of new Set([...sec.querySelectorAll('[data-sb]')].map((x) => x.dataset.sb))) {
    if (!sbHasBar(path) || (freeOnly() && !isPageFree(findBox(path)))) continue;
    const r = sbRect(path);
    if (!r) continue;
    if (p.x < r.x - pad || p.x > r.x + r.w + pad || p.y < r.y - pad || p.y > r.y + r.h + pad) continue;
    if (!best || r.w * r.h < best.a) best = { path, a: r.w * r.h };
  }
  return best?.path || null;
}
// 動かせる範囲：バーと数値の範囲が、画像（表示している部分）の中に収まる範囲
export function sbRange(p) {
  const R = sbRect(p);
  const im = sbImageEl(p);
  if (!R || !im) return null;
  const I = im.rect;
  return {
    R,
    lx: Math.min(0, I.x - R.x), hx: Math.max(0, I.x + I.w - (R.x + R.w)),
    ly: Math.min(0, I.y - R.y), hy: Math.max(0, I.y + I.h - (R.y + R.h)),
  };
}
// 選んだ印（最初に選んだもの＝揃える基準は濃く）と、マウスを乗せた印
export function drawSbSel() {
  const sec = sbSec();
  if (!sec) return;
  S.sbSel = sbSelList();
  sec.querySelectorAll('.sbsel').forEach((x) => x.remove());
  const s = S.view?.s || 1;
  const pad = 3 / (s * S.ppu);
  const baseKey = objOrder().length > 1 ? alignBaseKey() : null;
  S.sbSel.forEach((p) => {
    const r = sbRect(p);
    if (!r) return;
    const m = sec.ownerDocument.createElement('div');
    m.className = 'sbsel';
    m.dataset.p = p;
    Object.assign(m.style, { position: 'absolute', pointerEvents: 'none', zIndex: '31' });
    sec.append(m);
    placeIn(m, { x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: r.h + 2 * pad });
    m.style.outline = baseKey === `s:${p}` ? `${2.5 / s}px solid rgba(37, 99, 235, .95)` : `${1.5 / s}px solid rgba(37, 99, 235, .75)`;
    m.style.background = 'rgba(37, 99, 235, .06)';
  });
}
function sbHover(p) {
  const sec = sbSec();
  if (!sec) return;
  let el = sec.querySelector('.sbhov');
  if (!p || (S.sbSel || []).includes(p)) {
    if (el) el.style.display = 'none';
    return;
  }
  if (!el) {
    el = sec.ownerDocument.createElement('div');
    el.className = 'sbhov';
    Object.assign(el.style, { position: 'absolute', pointerEvents: 'none', zIndex: '31' });
    sec.append(el);
  }
  const r = sbRect(p);
  const s = S.view?.s || 1;
  const pad = 3 / (s * S.ppu);
  placeIn(el, r && { x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: r.h + 2 * pad });
  el.style.outline = `${1.5 / s}px solid rgba(22, 163, 74, .75)`;
  el.style.background = 'rgba(22, 163, 74, .06)';
}
// スケールバーを動かした分（キャンバスの単位）を、画像の中の位置（割合）に直して書く。⌘Z 1 回で戻るよう 1 回として記録する
async function sbMoveWrite(moves) {
  await sbWriteFiles(sbMoveSet(moves));
}
// 書き込むだけで、描き直さない。書き換えたファイルを返す
export function sbMoveSet(moves) {
  if (S.support) S.support.hold = false; // バーを動かしたら、パネルは重なりを避けてよい
  if (moves.length) noteSbSpot(sbSpotAt(curSlide(), moves[0].path, moves[0].dx, moves[0].dy)); // 次に付けるスケールバーの位置
  const files = new Set();
  const r4 = (v) => Math.round(v * 10000) / 10000;
  for (const { path, dx, dy } of moves) {
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) continue;
    const b = findBox(path);
    const im = sbImageEl(path);
    if (!b || !b.src || !im) continue;
    const sb = b.node.scalebar;
    const [l, t, r, bt] = im.crop;
    const doc = S.files[b.src.file].doc;
    // 画像全体の中の割合で動かし、トリミングした範囲の中の割合に直して書く
    const n = sbNatXY(sb, b.node.crop);
    const o = sbRelXY(n.x + (dx / im.rect.w) * (r - l), n.y + (dy / im.rect.h) * (bt - t), b.node.crop);
    for (const k of ['x', 'y', 'frame']) setProp(doc, b.src.path, ['scalebar', k], o[k]);
    files.add(b.src.file);
  }
  return files;
}
// 矢印キーで動かす。書き込んで描き直している間に押した分はためておき、終わってからまとめて動かす。
// 前の矢印キーから 1 秒以内なら、前の書き換えと合わせて 1 回として記録する（⌘Z 1 回で戻る）
export async function sbNudge(dx, dy) {
  const n = (S.sbNudge ||= { dx: 0, dy: 0, busy: false, t: 0 });
  n.dx += dx;
  n.dy += dy;
  if (n.busy) return;
  n.busy = true;
  try {
    while (Math.abs(n.dx) > 1e-9 || Math.abs(n.dy) > 1e-9) {
      const items = sbSelList().map((p) => ({ path: p, rg: sbRange(p) })).filter((x) => x.rg);
      if (!items.length) break;
      const ddx = Math.max(Math.max(...items.map((x) => x.rg.lx)), Math.min(Math.min(...items.map((x) => x.rg.hx)), n.dx));
      const ddy = Math.max(Math.max(...items.map((x) => x.rg.ly)), Math.min(Math.min(...items.map((x) => x.rg.hy)), n.dy));
      n.dx = 0;
      n.dy = 0;
      if (Math.abs(ddx) < 1e-9 && Math.abs(ddy) < 1e-9) {
        status('これ以上移動できません（画像の端に到達）');
        break;
      }
      if (Date.now() - n.t < 1000) S.mergeHist = true;
      await sbMoveWrite(items.map((x) => ({ path: x.path, dx: ddx, dy: ddy })));
      n.t = Date.now();
    }
  } finally {
    n.busy = false;
  }
}
export async function sbWriteFiles(files) {
  let first = true;
  for (const f of files) {
    if (!first) S.mergeHist = true;
    first = false;
    await fileChanged(f);
  }
  S.mergeHist = false;
}
// 選んだスケールバーすべての設定を書く（[[キー, 値], ...]）
async function sbSetAll(pairs) {
  if (S.support) S.support.hold = true; // パネルで値を変えているあいだは、バーの大きさが変わってもパネルを動かさない
  const was = plain(findBox(sbSelList()[0])?.node.scalebar);
  if (was) noteSb({ ...was, ...Object.fromEntries(pairs) }, was); // 次に付けるスケールバーの既定値
  const files = new Set();
  for (const p of sbSelList()) {
    const b = findBox(p);
    for (const [k, v] of pairs) setProp(S.files[b.src.file].doc, b.src.path, ['scalebar', k], v);
    files.add(b.src.file);
  }
  await sbWriteFiles(files);
}
// プレビューの上の操作：クリックで選ぶ（⌘クリックで足す・外す。画像をまたいでよい）、ドラッグで動かす（画像の中だけ）。
// ふつうのボックスの操作より先に受け取る
export function installSbEdit(doc) {
  let drag = null;
  let eatClick = false; // スケールバーを押したあとの click は、下の画像を選ぶ処理に渡さない
  const shiftEls = (p, dx, dy) => {
    const t = dx || dy ? `${dx * S.ppu}px ${dy * S.ppu}px` : '';
    for (const el of sbSec()?.querySelectorAll(`[data-sb="${CSS.escape(p)}"], .sbsel[data-p="${CSS.escape(p)}"]`) || []) el.style.translate = t;
  };
  const finish = async () => {
    const d = drag;
    drag = null;
    if (!d) return;
    doc.body.style.cursor = '';
    if (!d.moved || (!d.dx && !d.dy)) return;
    await sbMoveWrite(d.items.map((it) => ({ path: it.path, dx: d.dx, dy: d.dy })));
  };
  doc.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || S.tool || S.layer !== 'main') return;
    const p = sbHit(e);
    const meta = e.metaKey || e.ctrlKey;
    if (!p) {
      // スケールバーでない所を押した：スケールバーの選択を外して、ふつうの操作へ
      // ⌘クリックでボックス・線を足すときは、スケールバーの選択を残す
      if ((S.sbSel || []).length && !(meta && pickAt(e))) {
        S.sbSel = [];
        setTimeout(applyView);
      }
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    eatClick = true;
    const ae = document.activeElement;
    if (ae && ae !== document.body && ae !== $('#frame')) ae.blur();
    let sel = sbSelList();
    if (meta) sel = sel.includes(p) ? sel.filter((x) => x !== p) : [...sel, p];
    else if (!sel.includes(p)) sel = [p];
    S.sbSel = sel;
    S.mkSel = null;
    if ((S.sel || []).length) {
      setSel(meta ? [...S.sel] : []);
      renderProps();
    }
    hover(null);
    sbHover(null);
    applyView();
    if (meta || !sel.includes(p)) return;
    // 選んでいるもの全部を、同じだけ動かす（どれも自分の画像からはみ出さない範囲）
    const items = sel.map((q) => ({ path: q, rg: sbRange(q) })).filter((x) => x.rg);
    drag = {
      x: e.clientX, y: e.clientY, p0: canvasPoint(e), items, moved: false, dx: 0, dy: 0,
      lx: Math.max(...items.map((x) => x.rg.lx)), hx: Math.min(...items.map((x) => x.rg.hx)),
      ly: Math.max(...items.map((x) => x.rg.ly)), hy: Math.min(...items.map((x) => x.rg.hy)),
    };
  }, true);
  doc.addEventListener('mousemove', (e) => {
    if (drag) {
      e.stopImmediatePropagation();
      if (e.buttons === 0) return finish();
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) <= 2) return;
      drag.moved = true;
      doc.body.style.cursor = 'move';
      const p = canvasPoint(e);
      drag.dx = Math.max(drag.lx, Math.min(drag.hx, p.x - drag.p0.x));
      drag.dy = Math.max(drag.ly, Math.min(drag.hy, p.y - drag.p0.y));
      for (const it of drag.items) shiftEls(it.path, drag.dx, drag.dy);
      return;
    }
    if (e.buttons || S.tool || S.layer !== 'main') return sbHover(null);
    const p = sbHit(e);
    sbHover(p);
    if (!p) return;
    e.stopImmediatePropagation();
    hover(null);
    doc.body.style.cursor = 'move';
  }, true);
  doc.addEventListener('mouseup', (e) => {
    if (!drag) return;
    e.stopImmediatePropagation();
    finish();
  }, true);
  doc.addEventListener('click', (e) => {
    if (!eatClick) return;
    eatClick = false;
    e.stopImmediatePropagation();
  }, true);
  doc.addEventListener('mouseleave', () => sbHover(null));
}

// スケールバーのサポートパネル：トリミング画面と同じ設定（長さ・色・光彩・文字・太字・線の太さ・数値とバーの間）。
// 選んだスケールバーすべてに書く。欄の値は最初に選んだもの
export function buildSbSupport(paths, key) {
  const prevPos = supportPos(key);
  closeSupport();
  const b0 = findBox(paths[0]);
  const sb = b0.node.scalebar;
  const st = sbStyle(sb);
  const el = h('div', 'support support-sb');
  const head = h('div', 'support-head');
  head.append(h('span', 'grip', '⋮⋮'), h('span', 'support-title', paths.length > 1 ? `スケールバー（${paths.length} 個）` : 'スケールバー'));
  const body = h('div', 'support-body');
  const line = (...kids) => {
    const d = h('div', 'support-line');
    d.append(...kids);
    return d;
  };
  const num = (v, onCommit, step = 0.5) => {
    const i = numEl(v, '', onCommit, step);
    i.className = 'support-num';
    return i;
  };
  const chk = (on, onChange) => {
    const i = document.createElement('input');
    i.type = 'checkbox';
    i.checked = on;
    i.onchange = () => onChange(i.checked);
    return i;
  };
  const UNITS = ['pm', 'nm', 'µm', 'mm', 'cm', 'm'];
  const unit = selectEl(UNITS.map((u) => [u, u]), sb.unit || 'µm', (v) => {
    if (+len.value > 0) sbSetAll([['len', +len.value], ['unit', v]]);
  });
  const len = num(sb.len ?? '', (v) => +v > 0 && sbSetAll([['len', +v], ['unit', unit.value]]), 'any');
  const glowSize = num(st.glow?.size ?? SB_DEFAULT.glow, (v) => +v > 0 && glow.checked && sbSetAll([['glow', Math.max(0.5, +v)]]));
  const glow = chk(!!st.glow, (on) => sbSetAll([['glow', on ? Math.max(0.5, +glowSize.value || SB_DEFAULT.glow) : 0]]));
  // 光彩の既定：黒は有り、白は無し（トリミング画面と同じ）
  const color = selectEl([['black', '黒'], ['white', '白']], sb.color === 'white' ? 'white' : 'black', (v) => {
    glow.checked = v === 'black';
    glowSizeBox.hidden = !glow.checked;
    sbSetAll([['color', v], ['glow', glow.checked ? Math.max(0.5, +glowSize.value || SB_DEFAULT.glow) : 0]]);
  });
  const size = num(st.size, (v) => +v > 0 && sbSetAll([['size', +v]]));
  const bold = chk(st.bold, (on) => sbSetAll([['bold', on]]));
  const hideBtn = h('button', `sb-toggle${st.hideText ? ' on' : ''}`, 'テキストを非表示');
  hideBtn.type = 'button';
  hideBtn.title = 'スケールバーのテキスト（数値と単位）の表示／非表示';
  hideBtn.onclick = () => {
    const next = !hideBtn.classList.contains('on');
    hideBtn.classList.toggle('on', next);
    sbSetAll([['hide_text', next ? true : undefined]]);
  };
  const width = num(st.width, (v) => +v > 0 && sbSetAll([['width', +v]]));
  const gap = num(st.gap, (v) => Number.isFinite(+v) && sbSetAll([['gap', +v]]));
  const lab = (t, cls = '') => h('span', `pad-title ${cls}`, t);
  // 光彩サイズは、光彩にチェックが入っているときだけ出す
  const glowSizeBox = h('span', 'sb-glow-size');
  glowSizeBox.append(lab('光彩サイズ', 'pad-gap'), glowSize, h('span', 'pad-unit', 'pt'));
  glowSizeBox.hidden = !glow.checked;
  glow.addEventListener('change', () => (glowSizeBox.hidden = !glow.checked));
  body.append(
    line(len, unit, color, hideBtn),
    line(lab('光彩'), glow, glowSizeBox),
    line(lab('文字'), size, h('span', 'pad-unit', 'pt'), lab('太字', 'pad-gap'), bold),
    line(lab('バーの太さ'), width, h('span', 'pad-unit', 'pt'), lab('数値–バー間距離', 'pad-gap'), gap, h('span', 'pad-unit', 'pt')),
  );
  // 別のページと同じ位置にする（1 回だけ写す。連動はしない）。使えないページは、理由を添えてグレーにする
  const pages = sbPageMatches();
  if (pages.length) {
    const sel = selectEl([['', '選択…'], ...pages.map((m) => [m.page, `${m.page}ページ${!m.moves.length ? `（${m.whys}）` : m.moves.length < m.total ? `（${m.total} 個中 ${m.moves.length} 個）` : ''}`])], '', (v) => v && sbMatchPage(+v));
    pages.forEach((m, i) => (sel.options[i + 1].disabled = !m.moves.length));
    sel.title = '選択したページの同じ場所にある画像と、スケールバーの位置を揃える（1 回のみ適用。バーの長さが異なる場合、画像の右側のバーは右端、左側のバーは左端を基準に配置。画像サイズが同じ場合のみ使用可能）';
    body.append(line(lab('位置の参照ページ'), sel));
  }
  mountSupport(el, head, body, key, prevPos, () => sbUnionRect());
}
// パネルを置き、畳む・開く・動かす仕組みを付ける（線のパネルと同じ動き）。rectFn は、パネルを避けて置く範囲
function mountSupport(el, head, body, key, prevPos, rectFn) {
  const pen = h('button', 'support-pen');
  pen.type = 'button';
  pen.title = '書式（ホバーで展開）';
  pen.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M14 6l4 4"/></svg>';
  pen.onmousedown = (e) => e.preventDefault();
  el.classList.add('collapsed');
  el.append(pen, head, body);
  document.body.append(el);
  S.support = { path: key, el, rect: rectFn, ctl: { detach() {}, commit() {} }, moved: false };
  restoreSupportPos(prevPos);
  // 同じボックスのパネルを作り直すとき（描き直したなど）は、開いていれば開いたまま作る（× で畳むまで）。
  // 別のボックスを選んだときは畳む（prevPos は、同じボックスのパネルがあったときだけある）
  if (S.supportOpen && prevPos) {
    el.classList.remove('collapsed');
    S.support.open = true;
  } else S.supportOpen = false;
  el.onmouseenter = () => {
    if (!el.classList.contains('collapsed')) return;
    const anchor = el.getBoundingClientRect();
    el.classList.remove('collapsed');
    if (S.support) S.support.open = true;
    S.supportOpen = true;
    const r = el.getBoundingClientRect();
    if (r.right > innerWidth - 4) el.style.left = `${Math.max(4, Math.round(innerWidth - 4 - r.width))}px`;
    if (r.bottom > innerHeight - 4) el.style.top = `${Math.max(4, Math.round(innerHeight - 4 - r.height))}px`;
    openAvoidTarget(el, anchor); // 広げた範囲がバーに重なるなら、広げる向きを変える
  };
  const fold = () => {
    el.classList.add('collapsed');
    if (S.support) S.support.open = S.support.hold = false;
    S.supportOpen = false;
    positionSupport();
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
    fold();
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

// スケールバーを揃える：上・下・左・右の端、真ん中。最初に選んだものに合わせる。
// 揃えるのはバーの線どうし（数値の文字は数えない。文字を隠したバーと出しているバーでも、線が揃うように）。文字は線と一緒に動く。
// 真ん中は、左右と上下のうち、ずれの少ない向きの真ん中を合わせる。動かすと画像からはみ出すものがあれば、その向きは使えない
const SB_ALIGN_KINDS = ['top', 'bottom', 'left', 'right', 'center'];
export function sbAlignState() {
  const ps = sbSelList();
  const out = {};
  if (ps.length < 2 || S.layer !== 'main') return out;
  const A = sbLineRect(ps[0]);
  if (!A) return out;
  // rg：画像からはみ出さずに動かせる範囲（文字も含めて測る。ドラッグで動かせる範囲と同じ）
  const items = ps.slice(1).map((p) => ({ path: p, R: sbLineRect(p), rg: sbRange(p) })).filter((x) => x.R && x.rg);
  const cx = (r) => r.x + r.w / 2;
  const cy = (r) => r.y + r.h / 2;
  const sumX = items.reduce((s, x) => s + Math.abs(cx(A) - cx(x.R)), 0);
  const sumY = items.reduce((s, x) => s + Math.abs(cy(A) - cy(x.R)), 0);
  const eps = 1e-6;
  for (const kind of SB_ALIGN_KINDS) {
    const its = items.map((x) => {
      const R = x.R;
      let dx = 0;
      let dy = 0;
      if (ALIGN_DIR[kind]) {
        // 押した向きに動いて揃う端で合わせる（その向きに動かないものは動かさない）
        const e = dirEdge(A, R, kind, eps);
        const d = e ? alignDelta(A, R, e) : 0;
        if (ALIGN_DIR[kind][1] === 'x') dx = d;
        else dy = d;
      } else if (sumX <= sumY) dx = cx(A) - cx(R);
      else dy = cy(A) - cy(R);
      const N = { x: R.x + dx, y: R.y + dy, w: R.w, h: R.h };
      const { lx, hx, ly, hy } = x.rg;
      const inside = dx >= lx - eps && dx <= hx + eps && dy >= ly - eps && dy <= hy + eps;
      const none = Math.abs(dx) < eps && Math.abs(dy) < eps;
      return { path: x.path, R, N, dx, dy, ok: inside || none, none };
    });
    out[kind] = { ok: its.length > 0 && its.every((x) => x.ok) && its.some((x) => !x.none), items: its };
  }
  return out;
}
export function showSbAlignPreview(kind) {
  const sec = sbSec();
  if (!sec) return;
  sec.querySelectorAll('.align-prev').forEach((x) => x.remove());
  const st = kind && S.sbAlignState?.[kind];
  if (!st) return;
  const s = S.view?.s || 1;
  const pad = 3 / (s * S.ppu); // 線は細いので、印は少し外側に出す
  for (const it of st.items) {
    if (it.none) continue;
    const el = sec.ownerDocument.createElement('div');
    el.className = 'align-prev';
    Object.assign(el.style, { position: 'absolute', pointerEvents: 'none', zIndex: '32' });
    sec.append(el);
    placeIn(el, { x: it.N.x - pad, y: it.N.y - pad, w: it.N.w + 2 * pad, h: it.N.h + 2 * pad });
    el.style.outline = it.ok ? `${2 / s}px dashed #16a34a` : `${2 / s}px dashed #dc2626`;
    el.style.background = it.ok ? 'rgba(22, 163, 74, .10)' : 'rgba(220, 38, 38, .08)';
  }
}
export async function runSbAlign(kind) {
  const st = sbAlignState()[kind];
  if (!st?.ok) return;
  await sbMoveWrite(st.items.map((it) => ({ path: it.path, dx: it.dx, dy: it.dy })));
}

// 設定をそろえる：サポートパネルの項目（長さ・色・光彩・文字・太字・線の太さ・数値とバーの間・テキストの表示）を、最初に選んだバーと同じにする。
// 長さは、両方とも較正してあるときだけ合わせる（較正していないバーは、長さの数字だけを変えると誤った表示になるため）。
// 長さが変わるときは、画像の右半分にあるバーは右端を、左半分にあるバーは左端を動かさない
const SB_LOOK = ['color', 'glow', 'size', 'bold', 'width', 'gap', 'hide_text'];
function sbFormatPlan() {
  const [p0, ...rest] = sbSelList();
  const a = p0 && findBox(p0)?.node.scalebar;
  if (!a) return { items: [], skip: [] };
  const look = (sb) => JSON.stringify({ ...sbStyle(sb), dx: 0 });
  const skip = [];
  const items = rest.map((path) => {
    const b = findBox(path);
    const sb = b.node.scalebar;
    const pairs = look(a) === look(sb) ? [] : SB_LOOK.map((k) => [k, a[k]]);
    if (a.len > 0 && a.unit && (sb.len !== a.len || sb.unit !== a.unit)) {
      const im = sbImageEl(path);
      const L = sbLineRect(path);
      const now = barPx(sb);
      const next = barPx({ ...sb, len: a.len, unit: a.unit });
      const w = L && now > 0 ? (L.w * next) / now : 0;
      if (!metersPerPx(a.calib) || !metersPerPx(sb.calib)) skip.push('未較正');
      else if (!im || !L || w > im.rect.w) skip.push('バーが画像からはみ出す');
      else {
        const I = im.rect;
        const x = Math.max(I.x, Math.min(I.x + I.w - w, L.x + L.w / 2 > I.x + I.w / 2 ? L.x + L.w - w : L.x));
        const n = sbNatXY(sb, b.node.crop);
        const o = sbRelXY(n.x + ((x - L.x) / I.w) * (im.crop[2] - im.crop[0]), n.y, b.node.crop);
        pairs.push(['len', a.len], ['unit', a.unit], ...Object.entries(o));
      }
    }
    return { b, pairs };
  }).filter((x) => x.pairs.length);
  return { items, skip };
}
export function sbFormatState() {
  const { items, skip } = sbFormatPlan();
  return items.length ? { ok: true } : { ok: false, why: skip.length ? `長さを揃えられません（${[...new Set(skip)].join('、')}）` : '設定はすでに揃っています' };
}
export async function runSbFormat() {
  const { items, skip } = sbFormatPlan();
  if (!items.length) return;
  const files = new Set();
  for (const { b, pairs } of items) {
    for (const [k, v] of pairs) setProp(S.files[b.src.file].doc, b.src.path, ['scalebar', k], v);
    files.add(b.src.file);
  }
  await sbWriteFiles(files);
  status(`スケールバー ${items.length} 個の設定を、最初に選択したバーに統一しました（⌘Z で元に戻せます）${skip.length ? `。長さは ${skip.length} 個揃えていません（${[...new Set(skip)].join('、')}）` : ''}`);
}

// 別のページの、同じ場所の画像のバーと位置を合わせる：ページごとに、選んだバーそれぞれの動く量と、動かせない理由を求める
function sbPageMatches() {
  const cur = curSlide();
  const mine = sbSelList().map((p) => ({ path: p, L: sbLineRect(p), I: sbImageEl(p)?.rect, rg: sbRange(p) })).filter((m) => m.L && m.I && m.rg);
  return (S.layout?.slides || []).map((slide, i) => ({ slide, page: i + 1 })).filter((x) => x.slide.id !== cur?.id).map(({ slide, page }) => {
    const items = mine.map((m) => {
      const peer = sbPeer(slide, m.I);
      let why = sbPeerWhy({ w: m.I.w, h: m.I.h, len: m.L.w }, peer);
      if (why) return { path: m.path, why };
      const dx = m.I.x + sbPeerX(peer, m.L.w) - m.L.x;
      const dy = m.I.y + peer.y - (m.L.y + m.L.h / 2);
      if (Math.abs(dx) < 1e-3 && Math.abs(dy) < 1e-3) why = 'すでに同じ位置';
      else if (dx < m.rg.lx - 1e-3 || dx > m.rg.hx + 1e-3 || dy < m.rg.ly - 1e-3 || dy > m.rg.hy + 1e-3) why = '文字が画像からはみ出す';
      return { path: m.path, dx, dy, why };
    });
    const moves = items.filter((x) => !x.why);
    const whys = [...new Set(items.filter((x) => x.why).map((x) => x.why))].join('、');
    return { page, moves, total: items.length, whys };
  });
}
async function sbMatchPage(page) {
  const m = sbPageMatches().find((x) => x.page === page);
  if (!m || !m.moves.length) return;
  await sbMoveWrite(m.moves);
  const rest = m.total - m.moves.length;
  status(`スケールバー ${m.moves.length} 個を、${page}ページと同じ位置に揃えました（⌘Z で元に戻せます）${rest ? `。${rest} 個は移動していません（${m.whys}）` : ''}`);
}

// パネルの中の名前の列の幅を、いちばん長い名前に合わせる
// パネルの行のラベルの幅を、いちばん長いラベルに合わせる（入力欄の左端を揃える。畳んだ中のラベルは開いたときに測る）
export function fitSupportLabels() {
  const el = S.support?.el;
  if (!el) return;
  let w = 0;
  for (const l of el.querySelectorAll('.support-fonts .row > label:not(.chk), .support-more[open] .row > label:not(.chk)')) w = Math.max(w, l.scrollWidth);
  if (w) el.style.setProperty('--label-w', `${Math.ceil(w) + 8}px`);
}

