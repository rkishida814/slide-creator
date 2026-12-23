// コピーしたものの印：Excel のセルのコピーのように、回る点線で囲む。
// ボックスのコピーは緑（ボックスの枠）、文字だけのコピーは青（選んだ文字の領域）
import { $, S, findBox } from './state.js';
import { unionRect } from './preview.js';
import { writtenNode } from './props.js';
import { offsetsIn, rangeAt } from './inline-support.js';

const SVG = 'http://www.w3.org/2000/svg';
const plainOf = (ed) => ed.textContent.replace(/\u200b/g, '');
const edOf = (path) => [...($('#frame').contentDocument?.querySelectorAll('.txt') || [])].find((x) => x.dataset.path === path)?.firstElementChild;
const sigOf = (paths) => JSON.stringify(paths.map((p) => {
  const b = findBox(p);
  return b ? writtenNode(b) : null;
}));

// ボックスをコピーした（paths：コピーしたボックス）
export function markCopiedBoxes(paths) {
  S.copyMark = { kind: 'box', slide: S.slideId, paths: [...paths], sig: sigOf(paths) };
  drawCopyMark();
}
// 書く欄 ed で選んでいる文字をコピーした
export function markCopiedText(ed) {
  S.copyMark = { kind: 'text', slide: S.slideId, path: S.inline?.path, pos: offsetsIn(ed), sig: plainOf(ed) };
  drawCopyMark();
}
export function clearCopyMark() {
  S.copyMark = null;
  drawCopyMark();
}

// 印を描く（描き直し・拡大・選択の変更・文字の入力のたびに呼ぶ）。コピーした元が変わっていたら、印を消す（コピーした内容は残る）
export function drawCopyMark() {
  const sec = $('#frame')?.contentDocument?.querySelector('section.slide');
  if (!sec) return;
  const m = S.copyMark;
  let shapes = null;
  if (m && m.slide === S.slideId && S.layer === 'main') {
    shapes = m.kind === 'box' ? boxShapes(m) : textShapes(m, sec);
    if (!shapes) S.copyMark = null;
  }
  let el = sec.querySelector('svg.ants');
  if (!shapes) return el?.remove();
  if (!el) {
    el = sec.ownerDocument.createElementNS(SVG, 'svg');
    el.setAttribute('class', 'ants');
    sec.append(el);
  }
  const s = S.view?.s || 1;
  el.style.setProperty('--w', `${2 / s}px`);
  el.style.setProperty('--dash', `${6 / s}px`);
  el.style.setProperty('--gap', `${4 / s}px`);
  el.style.setProperty('--run', `${-10 / s}px`);
  el.style.setProperty('--c', m.kind === 'box' ? '#16a34a' : '#2563eb');
  el.innerHTML = shapes.map(({ d, rot }) => `<g${rot ? ` transform="rotate(${rot.deg} ${rot.x} ${rot.y})"` : ''}><path class="base" d="${d}"/><path class="run" d="${d}"/></g>`).join('');
}

const rectPath = (r) => `M${r.x} ${r.y}H${r.x + r.w}V${r.y + r.h}H${r.x}Z`;
const scaled = (r, k) => ({ x: r.x * k, y: r.y * k, w: r.w * k, h: r.h * k });
const rotOf = (b) => (b.rotate ? { deg: b.rotate, x: (b.rect.x + b.rect.w / 2) * S.ppu, y: (b.rect.y + b.rect.h / 2) * S.ppu } : null);

function boxShapes(m) {
  const bs = m.paths.map(findBox);
  if (bs.some((b) => !b) || sigOf(m.paths) !== m.sig) return null;
  // 分割の中の並びは、全体を 1 つの枠で囲む。自由な位置の要素は 1 つずつ囲む
  if (!bs[0].free) return [{ d: rectPath(scaled(unionRect(bs.map((b) => b.rect)), S.ppu)) }];
  return bs.map((b) => ({ d: rectPath(scaled(b.rect, S.ppu)), rot: rotOf(b) }));
}

function textShapes(m, sec) {
  const box = findBox(m.path);
  const ed = edOf(m.path);
  if (!box || !ed || !m.pos || plainOf(ed) !== m.sig) return null;
  const range = rangeAt(ed, m.pos);
  if (!range) return null;
  // 回したボックスは、回さない形で測り、囲む線を回す
  const host = ed.parentElement;
  const tf = host.style.transform;
  if (box.rotate) host.style.transform = 'none';
  const lines = lineRects(ed, range);
  const o = sec.getBoundingClientRect();
  if (box.rotate) host.style.transform = tf;
  const s = S.view?.s || 1;
  const pad = 1.5;
  const ls = lines.map((l) => ({ x0: (l.x0 - pad - o.left) / s, x1: (l.x1 + pad - o.left) / s, y0: (l.y0 - pad - o.top) / s, y1: (l.y1 + pad - o.top) / s }));
  return ls.length ? outlines(ls).map((d) => ({ d, rot: rotOf(box) })) : null;
}

// 選んだ文字の範囲を、行ごとの長方形にする
function lineRects(ed, range) {
  const D = ed.ownerDocument;
  const w = D.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
  const q = D.createRange();
  const out = [];
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (!range.intersectsNode(n)) continue;
    q.selectNodeContents(n);
    if (n === range.startContainer) q.setStart(n, range.startOffset);
    if (n === range.endContainer) q.setEnd(n, range.endOffset);
    for (const r of q.getClientRects()) {
      if (r.width < 0.5) continue;
      const l = out[out.length - 1];
      if (l && Math.min(l.y1, r.bottom) - Math.max(l.y0, r.top) > Math.min(l.y1 - l.y0, r.height) / 2) {
        Object.assign(l, { x0: Math.min(l.x0, r.left), x1: Math.max(l.x1, r.right), y0: Math.min(l.y0, r.top), y1: Math.max(l.y1, r.bottom) });
      } else out.push({ x0: r.left, x1: r.right, y0: r.top, y1: r.bottom });
    }
  }
  return out;
}

// 行の長方形をつないだ、欠けた長方形のような形の輪郭。横に重ならない行・大きく離れた行は、別の形にする
function outlines(lines) {
  const groups = [];
  for (const l of lines) {
    const g = groups[groups.length - 1];
    const p = g?.[g.length - 1];
    if (p && Math.min(p.x1, l.x1) > Math.max(p.x0, l.x0) && l.y0 - p.y1 < p.y1 - p.y0) {
      const mid = (p.y1 + l.y0) / 2;
      p.y1 = mid;
      g.push({ ...l, y0: mid });
    } else groups.push([{ ...l }]);
  }
  return groups.map((g) => {
    const right = g.flatMap((l) => [[l.x1, l.y0], [l.x1, l.y1]]);
    const left = [...g].reverse().flatMap((l) => [[l.x0, l.y1], [l.x0, l.y0]]);
    return `M${[...right, ...left].map((p) => p.join(' ')).join('L')}Z`;
  });
}
