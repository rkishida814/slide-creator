// カーソルを図の上に 0.8 秒止めると、近くに薄い虫眼鏡を出す。乗せると小さなバーになり、ドラッグで図を拡大・縮小する。
// 拡大の中心は、カーソルを止めた場所（図の上の点）。ドラッグ中もバーは動かさない
import { S, $, h } from './state.js';
import { zoomBy } from './preview.js';

const WAIT = 800; // 止めてから出すまで（ミリ秒）
const STILL = 3; // この距離（px）までの揺れは、止まっているとみなす
const AWAY = 40; // 虫眼鏡からこの距離（px）より離れたら消す
const CLOSE = 500; // バーから離れて消すまで（ミリ秒）
const TRACK = 130; // バーの長さ（px）
const SIZE = { w: 28, open: 28 + TRACK + 74, h: 28 };

let el = null;
let at = null; // 止めた場所：プレビューの中の位置 x・y と、図の上の点 c
let last = null; // 最後に「動いた」とみなした位置
let waiting = null;
let closing = null;
let dragging = false;

function build() {
  el = h('div', 'zoom-pop');
  el.hidden = true;
  el.innerHTML = '<span class="zp-icon" title="拡大・縮小"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/><path d="M11 8v6"/><path d="M8 11h6"/></svg></span><span class="zp-track"><span class="zp-line"></span><span class="zp-knob"></span></span><span class="zp-val"></span>';
  const track = el.querySelector('.zp-track');
  track.style.width = `${TRACK}px`;
  // 押しても、書いている欄やプレビューからフォーカスを奪わない（矢印キーなどの操作が続けられるように）
  el.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  el.addEventListener('mouseenter', () => {
    clearTimeout(closing);
    el.classList.add('open');
    sync();
  });
  el.addEventListener('mouseleave', () => hideSoon());
  // 倍率は比で割りふる（どこでも、同じ長さを動かせば同じ割合だけ大きくなる）
  const set = (e) => {
    const r = track.getBoundingClientRect();
    const t = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    zoomBy(8 ** t / (S.zoom || 1), at);
    sync();
  };
  track.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    track.setPointerCapture(e.pointerId);
    dragging = true;
    set(e);
  });
  track.addEventListener('pointermove', (e) => dragging && set(e));
  const end = () => {
    if (!dragging) return;
    dragging = false;
    if (!el.matches(':hover')) hideSoon();
  };
  track.addEventListener('pointerup', end);
  track.addEventListener('pointercancel', end);
  track.addEventListener('lostpointercapture', end);
  document.body.append(el);
}
function sync() {
  const z = S.zoom || 1;
  el.querySelector('.zp-knob').style.left = `${(Math.log(z) / Math.log(8)) * 100}%`;
  el.querySelector('.zp-val').textContent = `${Math.round(z * 100)}%`;
}
export function hideZoomPop() {
  clearTimeout(waiting);
  clearTimeout(closing);
  dragging = false;
  if (!el) return;
  el.hidden = true;
  el.classList.remove('open');
}
function hideSoon() {
  clearTimeout(closing);
  closing = setTimeout(() => dragging || el.matches(':hover') || hideZoomPop(), CLOSE);
}

// その場所で出してよいか：図の外・道具を使っている間・文字を書いている間・つかんで動かせるものの上では出さない
function allowed(doc, x, y) {
  if (S.tool || S.curveDraw || !S.view || document.querySelector('dialog[open]')) return false;
  const ae = doc.activeElement;
  if (document.activeElement === $('#frame') && ae?.isContentEditable && !ae.classList.contains('armed')) return false;
  const r = doc.querySelector('section.slide')?.getBoundingClientRect();
  if (!r || x < r.left || x > r.right || y < r.top || y > r.bottom) return false;
  const c = doc.body.classList;
  if (doc.body.style.cursor || ['hov-edge', 'axis-l', 'axis-b', 'axis-no'].some((k) => c.contains(k))) return false;
  const t = doc.elementFromPoint(x, y);
  return !t?.closest?.('.rsz, .rotk-knob');
}

// カーソルの右下（入らない・パネルやつまみに重なるなら、左下・右上・左上）に出す。どこにも出せなければ出さない
function show(doc, x, y) {
  if (!allowed(doc, x, y)) return;
  if (!el) build();
  const fr = $('#frame').getBoundingClientRect();
  const X = fr.left + x;
  const Y = fr.top + y;
  const panels = [...document.querySelectorAll('#align-bar, .support')].map((p) => p.getBoundingClientRect()).filter((p) => p.width);
  // 選んだ範囲の右下のつまみ・回転のつまみも、隠さない
  for (const k of doc.querySelectorAll('.rsz, .rotk-knob')) {
    const r = k.getBoundingClientRect();
    if (r.width) panels.push({ left: fr.left + r.left, right: fr.left + r.right, top: fr.top + r.top, bottom: fr.top + r.bottom });
  }
  const gap = 14;
  for (const [left, up] of [[false, false], [true, false], [false, true], [true, true]]) {
    const x0 = left ? X - gap - SIZE.open : X + gap;
    const y0 = up ? Y - gap - SIZE.h : Y + gap;
    const x1 = x0 + SIZE.open;
    const y1 = y0 + SIZE.h;
    if (x0 < fr.left || y0 < fr.top || x1 > fr.right || y1 > fr.bottom) continue;
    if (panels.some((p) => x0 < p.right && p.left < x1 && y0 < p.bottom && p.top < y1)) continue;
    const v = S.view;
    const win = doc.defaultView;
    at = { x, y, c: { x: (win.scrollX + x - v.offX) / v.s, y: (win.scrollY + y - v.offY) / v.s } };
    el.classList.toggle('left', left);
    Object.assign(el.style, { top: `${y0}px`, left: left ? 'auto' : `${x0}px`, right: left ? `${document.documentElement.clientWidth - x1}px` : 'auto' });
    el.hidden = false;
    return;
  }
}

// プレビューを作り直すたびに呼ぶ
export function installZoomPop(doc) {
  hideZoomPop();
  doc.addEventListener('mousemove', (e) => {
    const x = e.clientX;
    const y = e.clientY;
    if (dragging) return;
    if (e.buttons) {
      last = { x, y };
      return hideZoomPop();
    }
    if (el && !el.hidden) {
      const fr = $('#frame').getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const dx = Math.max(r.left - fr.left - x, x - (r.right - fr.left), 0);
      const dy = Math.max(r.top - fr.top - y, y - (r.bottom - fr.top), 0);
      if (el.classList.contains('open') || Math.hypot(dx, dy) <= AWAY) return;
      hideZoomPop();
    }
    if (last && Math.hypot(x - last.x, y - last.y) <= STILL) return;
    last = { x, y };
    clearTimeout(waiting);
    waiting = setTimeout(() => show(doc, x, y), WAIT);
  });
  for (const t of ['mousedown', 'keydown', 'wheel']) doc.addEventListener(t, hideZoomPop, { capture: true, passive: true });
  doc.documentElement.addEventListener('mouseleave', () => {
    clearTimeout(waiting);
    last = null;
    if (el && !el.hidden) hideSoon();
  });
}
window.addEventListener('resize', hideZoomPop);
document.addEventListener('keydown', hideZoomPop, true);
