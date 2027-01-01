// ページの一覧（小さなサムネイル付き）。ページのボタンの「▾」から開く。
// 元の画像は大きいので、縮めた写しを画像ごとに一度だけ作って使い回す。サムネイルは、一覧の見えている所のページだけ描く
import { S, h } from './state.js';
import { renderHTML } from '../src/core/html.js';
import { deletePages, openPage } from './preview.js';

const W = 132; // サムネイルの幅（px）
const PIX = 400; // 縮めた写しの幅（画素）
const small = new Map(); // 元の画像の URL → 縮めた写しの URL（Promise）
let queue = Promise.resolve();

async function shrink(url) {
  try {
    const bmp = await createImageBitmap(await (await fetch(url)).blob(), { resizeWidth: PIX, resizeQuality: 'medium' });
    const cv = document.createElement('canvas');
    cv.width = bmp.width;
    cv.height = bmp.height;
    cv.getContext('2d').drawImage(bmp, 0, 0);
    bmp.close();
    const b = await new Promise((r) => cv.toBlob(r, 'image/webp', 0.8));
    return b ? URL.createObjectURL(b) : url;
  } catch {
    return url; // 縮められない形式（SVG など）は、元のまま使う
  }
}
// 1 枚ずつ順に作る（一度にたくさん読み込んで、画面を重くしないように）
function smallOf(url) {
  if (!small.has(url)) {
    const p = queue.then(() => shrink(url));
    queue = p;
    small.set(url, p);
  }
  return small.get(url);
}
// もう使っていない画像の写しを捨てる
function prune() {
  const live = new Set(S.imageURLs.values());
  for (const [url, p] of small) {
    if (live.has(url)) continue;
    small.delete(url);
    p.then((u) => u !== url && URL.revokeObjectURL(u));
  }
}

async function draw(box, id) {
  const layout = S.layout;
  const opts = (srcURL) => ({ slides: [id], srcURL });
  const urls = new Set();
  renderHTML(layout, opts((src) => {
    const u = S.imageURLs.get(src);
    if (u) urls.add(u);
    return '';
  }));
  const got = new Map(await Promise.all([...urls].map(async (u) => [u, await smallOf(u)])));
  if (!box.isConnected) return; // その間に一覧を閉じた
  const k = W / (layout.width * S.ppu);
  const f = document.createElement('iframe');
  f.tabIndex = -1;
  f.srcdoc = renderHTML(layout, opts((src) => got.get(S.imageURLs.get(src)) || ''))
    .replace('</style>', `html { overflow: hidden; }\nsection.slide { transform-origin: 0 0; transform: scale(${k}); }\n</style>`);
  box.append(f);
}

const TRASH = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg>';

// 一覧の要素を作る。onPick：ページを選んだあとと、削除したあとに呼ぶ。
// 返す要素の picking()：削除するページを選択しているか。removePicked()：選択したページを削除する
export function pageList(onPick) {
  prune();
  const slides = S.layout.slides;
  const el = h('div', 'page-list');
  const grid = h('div', 'pl-grid');
  const foot = h('div', 'pl-foot');
  const count = h('span', 'pl-count');
  const del = h('button', 'pl-del');
  del.type = 'button';
  del.innerHTML = TRASH;
  foot.append(count, del);
  el.append(grid, foot);
  const picked = new Set();
  const items = new Map();
  let from = -1; // 直前に選択したページ（Shift クリックの始まり）
  const sync = () => {
    for (const [id, it] of items) it.classList.toggle('picked', picked.has(id));
    const all = picked.size >= slides.length;
    count.textContent = all ? 'すべてのページは削除できません' : picked.size ? `${picked.size}ページを選択中` : '削除するページを選択';
    del.disabled = !picked.size || all;
    del.title = '選択したページを削除';
  };
  const toggle = (i, range) => {
    const id = slides[i].id;
    if (range && from >= 0) for (let k = Math.min(from, i); k <= Math.max(from, i); k++) picked.add(slides[k].id);
    else if (!picked.delete(id)) picked.add(id);
    from = i;
    sync();
  };
  el.picking = () => picked.size > 0;
  el.removePicked = async () => {
    if (!del.disabled && (await deletePages([...picked]))) onPick();
  };
  del.addEventListener('click', el.removePicked);
  const io = new IntersectionObserver((es) => {
    for (const e of es) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      draw(e.target, e.target.dataset.id);
    }
  }, { root: grid, rootMargin: '100px' });
  slides.forEach((s, i) => {
    const it = h('div', `pl-item${s.id === S.slideId ? ' on' : ''}`);
    it.title = `${i + 1}ページ`;
    const box = h('div', 'pl-thumb');
    box.dataset.id = s.id;
    Object.assign(box.style, { width: `${W}px`, height: `${(W * S.layout.height) / S.layout.width}px` });
    const chk = h('span', 'pl-check');
    chk.title = '選択';
    it.append(box, chk, h('span', 'pl-no', String(i + 1)));
    it.addEventListener('click', (e) => {
      if (e.target === chk || e.metaKey || e.ctrlKey || e.shiftKey || picked.size) return toggle(i, e.shiftKey);
      if (s.id !== S.slideId) openPage(s.id);
      onPick();
    });
    items.set(s.id, it);
    grid.append(it);
    io.observe(box);
  });
  sync();
  return el;
}
