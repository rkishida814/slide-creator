// カーソルをプレビューの上（スライドの外側の余白も含む）に 0.3 秒止めると、近くに薄い虫眼鏡を出す。乗せると小さなバーになり、ドラッグで図を拡大・縮小する。
// 同時に、カーソルの左上にページのアイコンも出す。乗せると「前のページ」「次のページ」のボタンになり、続けて押せる。
// その左の「▾」を押すと、サムネイル付きのページの一覧を開く。
// 右上には道具のアイコンを出す。乗せると、矩形選択（乗せると、下に固定ボックスも選ぶもの）・テキストボックス・画像ボックス・線（乗せると、下に直線・矢印・曲線）・
// ボックスの線の表示・フリーレイアウトモードのボタンになる
// 虫眼鏡のバーの端には、グループを選んでいるときだけ、子の動かし方（等間隔 ⇔ 個別）を切り替えるボタンも出す
// 左下には、固定ボックス（分割の中のボックス）を選んでいるときだけ、分割のアイコンを出す。乗せると、分割（マス目）・線で分割・統合のボタンになる
// 拡大の中心は、カーソルを止めた場所（図の上の点）。ドラッグ中もバーは動かさない
import { S, $, h, findBox } from './state.js';
import { zoomBy, stepPage, pageBeside } from './preview.js';
import { evenAxes, groupOfSel, setTool, toggleEven } from './canvas-ops.js';
import { pageList } from './page-list.js';
import { openSplitGrid } from './history-split.js';
import { toggleFreeLayout } from './free-layout.js';

const WAIT = 300; // 止めてから出すまで（ミリ秒）
const STILL = 3; // この距離（px）までの揺れは、止まっているとみなす
const AWAY = 40; // 虫眼鏡からこの距離（px）より離れたら消す
const CLOSE = 500; // バーから離れて折りたたんだあと、カーソルが遠くにあるときに消すまで（ミリ秒）
const TRACK = 130; // バーの長さ（px）
const SIZE = { w: 28, open: 28 + TRACK + 74, h: 28 };

const ZOOM_HTML = '<span class="zp-icon" title="拡大・縮小"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/><path d="M11 8v6"/><path d="M8 11h6"/></svg></span><span class="zp-track"><span class="zp-line"></span><span class="zp-knob"></span></span><span class="zp-val"></span>';
const svg = (d) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
const TOOL_ICON = `<span class="zp-icon">${svg('M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-8 8l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 8-8z')}</span>`;
// つまみの位置と倍率の表示を、いまの倍率に合わせる
const showZoom = (p, z) => {
  p.querySelector('.zp-knob').style.left = `${(Math.log(z) / Math.log(8)) * 100}%`;
  p.querySelector('.zp-val').textContent = `${Math.round(z * 100)}%`;
};

let el = null;
let pg = null; // ページのアイコン（乗せると、前・次のページのボタンになる）
const PG = { w: 28, open: 92, h: 28 };
let list = null; // 開いているページの一覧
let tl = null; // 道具のアイコン
const TL = { w: 28, open: 28, h: 28 }; // open は、ボタンを並べたあとに数で決める
let sp = null; // 分割のアイコン
const SP = { w: 28, open: 95, h: 28 };
// 等間隔：同じ間隔に並んだ 3 つの棒と、両側への矢印。個別：1 つの四角と、両側への矢印
const EVEN_ICON = svg('M5 4v10M12 4v10M19 4v10M4 19h16M6.5 16.5L4 19l2.5 2.5M17.5 16.5L20 19l-2.5 2.5');
const EACH_ICON = svg('M8 4h8v10H8zM4 19h16M6.5 16.5L4 19l2.5 2.5M17.5 16.5L20 19l-2.5 2.5');
const EVEN_W = 34;
const pops = () => [el, pg, tl, sp].filter((p) => p && !p.hidden);
const onPop = () => pops().some((p) => p.matches(':hover'));
let at = null; // 止めた場所：プレビューの中の位置 x・y と、図の上の点 c
let last = null; // 最後に「動いた」とみなした位置（図の外に出た・ボタンを押している間は null）
let ready = false; // 止まっていれば出してよいか（キーを押したあとは、次にカーソルを動かすまで出さない）
let cur = null; // いまのプレビューの document
let waiting = null;
let closing = null;
let dragging = false;
let folded = false; // 折りたたんだ直後（CLOSE のあいだは、カーソルが遠くても消さない）

function build() {
  el = h('div', 'zoom-pop');
  el.hidden = true;
  el.innerHTML = ZOOM_HTML;
  const track = el.querySelector('.zp-track');
  track.style.width = `${TRACK}px`;
  // 押しても、書いている欄やプレビューからフォーカスを奪わない（矢印キーなどの操作が続けられるように）
  el.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  el.addEventListener('mouseenter', () => {
    enter(el);
    sync();
  });
  el.addEventListener('mouseleave', () => fold(el));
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
    if (!el.matches(':hover')) fold(el);
  };
  track.addEventListener('pointerup', end);
  track.addEventListener('pointercancel', end);
  track.addEventListener('lostpointercapture', end);
  const even = h('span', 'zp-even');
  even.addEventListener('click', async () => {
    const root = groupOfSel();
    if (!root) return;
    await toggleEven(root);
    syncEven();
  });
  el.append(even);
  document.body.append(el);
  pg = h('div', 'zoom-pop page-pop');
  pg.hidden = true;
  pg.innerHTML = `<span class="zp-icon">${svg('M8 7l-5 5 5 5M16 7l5 5-5 5')}</span><span class="pp-list" title="ページの一覧"><svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><path d="M5 8h14l-7 9z"/></svg></span><span class="pp-btn" data-d="-1" title="前のページ">${svg('M15 5l-7 7 7 7')}</span><span class="pp-btn" data-d="1" title="次のページ">${svg('M9 5l7 7-7 7')}</span>`;
  pg.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  pg.addEventListener('mouseenter', () => enter(pg));
  pg.addEventListener('mouseleave', () => fold(pg));
  for (const b of pg.querySelectorAll('.pp-btn')) {
    b.addEventListener('click', () => {
      stepPage(+b.dataset.d);
      syncPages();
    });
  }
  pg.querySelector('.pp-list').addEventListener('click', () => (list ? closeList() : openList()));
  document.body.append(pg);

  // 道具：上の帯の同じボタンを押したのと同じ動きにする
  tl = h('div', 'zoom-pop page-pop tool-pop');
  tl.hidden = true;
  const line = (kind) => () => {
    const sel = $('#line-kind');
    sel.value = kind;
    sel.dispatchEvent(new Event('change'));
  };
  // 矩形選択：点線の四角だけ（中に文字を描くと、テキストボックスのアイコンと紛らわしい）
  const pick = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="2.5" y="2.5" width="19" height="19" stroke-dasharray="2.6 2.83" stroke-dashoffset="1.3"/></svg>';
  const pickAll = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="2.5" y="2.5" width="19" height="19" stroke-dasharray="2.6 2.83" stroke-dashoffset="1.3"/><path d="M7 7h10v10H7zM12 7v10"/></svg>';
  const tools = [
    // 乗せると、下に、固定ボックスもいっしょに選ぶ矩形選択を出す
    ['矩形選択：テキストボックス・画像ボックス・線・スケールバー（ドラッグで触れた順に選択）', pick, () => S.layer === 'main' && setTool('pickFree'), [
      ['矩形選択：固定ボックスも対象', pickAll, () => S.layer === 'main' && !S.freeLayout && setTool('pickAll'), null, 'pickAll'],
    ], 'pick'],
    ['テキストボックス（カーソル位置に文字を入力）', svg('M5 7V5h14v2M12 5v14M9 19h6'), () => $('#btn-add-text').click()],
    ['画像ボックス（クリック位置に空の画像ボックスを配置）', svg('M4 5h16v14H4zM4 16l5-5 4 4 2.5-2.5L20 17M15.5 9h.01'), () => S.layer === 'main' && setTool('image'), null, 'image'],
    // 線は直線のアイコン 1 つにまとめ、乗せると下に 3 種を出す（アイコンそのものを押すと、絵のとおり直線）
    ['', svg('M5 19L19 5'), line('line'), [
      ['直線', svg('M5 19L19 5'), line('line')],
      ['矢印', svg('M5 19L19 5M10 5h9v9'), line('arrow')],
      ['曲線（クリックで点を追加、ダブルクリックで終了）', svg('M4 17C8 3 13 21 20 7'), line('curve')],
      ['ブロック矢印（ドラッグでサイズを指定）', svg('M3 9.5h9V5l9 7-9 7v-4.5H3z'), line('blockArrow')],
      ['四角（ドラッグでサイズを指定）', svg('M4 6h16v12H4z'), line('rect')],
    ]],
    // 点線の刻みを、角と交点に必ず線が来るようにそろえる
    ['ボックスの線を表示', '<svg viewBox="0 0 18 18" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.3" stroke-dasharray="2 1.5" stroke-dashoffset="0.35"><path d="M1.35 2h15.3M1.35 9h15.3M1.35 16h15.3M2 1.35v15.3M9 1.35v15.3M16 1.35v15.3"/></svg>', () => {
      $('#chk-outline').click();
      syncTools();
    }, null, 'outline'],
    ['フリーレイアウトモード（オンの間、固定ボックスを背景として扱い、自由配置の要素のみを配置・移動）', svg('M12 3v18M3 12h18M9.5 5.5L12 3l2.5 2.5M9.5 18.5L12 21l2.5-2.5M5.5 9.5L3 12l2.5 2.5M18.5 9.5L21 12l-2.5 2.5'), () => {
      toggleFreeLayout();
      syncTools();
    }, null, 'free'],
  ];
  tl.innerHTML = TOOL_ICON;
  const toolBtn = (cls, [title, icon, run, , id]) => {
    const b = h('span', cls);
    if (id) b.dataset.tool = id;
    b.title = title;
    b.innerHTML = icon;
    b.addEventListener('click', (e) => {
      e.stopPropagation(); // 下に出した線の種類を押したとき、元のアイコンの分まで動かさない
      run();
      if (S.tool) hideZoomPop(); // 道具を選んだら、図の上の操作の邪魔にならないように消す
    });
    return b;
  };
  for (const t of tools) {
    const b = toolBtn('pp-btn', t);
    if (t[3]) {
      const sub = h('span', 'pp-sub');
      sub.append(...t[3].map((x) => toolBtn('pp-item', x)));
      b.classList.add('has-sub');
      b.append(sub);
      // 下に入りきらないときは、上に出す
      b.addEventListener('mouseenter', () => b.classList.toggle('up', b.getBoundingClientRect().bottom + sub.offsetHeight > innerHeight - 4));
    }
    tl.append(b);
  }
  TL.open = tools.length * 31 + 2;
  tl.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  tl.addEventListener('mouseenter', () => enter(tl));
  tl.addEventListener('mouseleave', () => fold(tl));
  document.body.append(tl);

  // 分割：上の帯の同じボタンと同じ動き。押せるかどうかも、上の帯のボタンに合わせる
  sp = h('div', 'zoom-pop page-pop tool-pop split-pop');
  sp.hidden = true;
  sp.innerHTML = `<span class="zp-icon">${svg('M4 4h16v16H4zM12 4v16M12 12h8')}</span>`;
  const splits = [
    ['btn-split', '分割（「行 × 列」を選択）', svg('M4 4h16v16H4zM9.3 4v16M14.7 4v16M4 12h16'), () => openSplitGrid(sp.getBoundingClientRect())],
    ['btn-split-line', '線で分割（分割位置を横または縦にドラッグ）', svg('M4 5h16v14H4zM12 1.5v21'), () => $('#btn-split-line').click()],
    ['btn-merge', '統合（選択したボックスを統合）', svg('M3 4v16M21 4v16M3 12h6M6.5 9.5L9 12l-2.5 2.5M21 12h-6M17.5 9.5L15 12l2.5 2.5'), () => $('#btn-merge').click()],
  ];
  for (const [id, title, icon, run] of splits) {
    const b = h('span', 'pp-btn');
    b.dataset.for = id;
    b.title = title;
    b.innerHTML = icon;
    b.addEventListener('click', () => {
      if ($(`#${id}`).disabled) return;
      run();
      hideZoomPop(); // 押したら、続きの操作の邪魔にならないように消す
    });
    sp.append(b);
  }
  sp.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  sp.addEventListener('mouseenter', () => enter(sp));
  sp.addEventListener('mouseleave', () => fold(sp));
  document.body.append(sp);
}
// グループの動かし方のボタン。グループを選んでいないときは出さない。出したら true
function syncEven() {
  const b = el.querySelector('.zp-even');
  const root = groupOfSel();
  b.hidden = !root;
  if (!root) return false;
  const on = evenAxes(root).length > 0;
  b.classList.toggle('on', on);
  b.innerHTML = on ? EVEN_ICON : EACH_ICON;
  b.title = on ? 'グループの子の移動方法：等間隔（等間隔のまま間隔を変更）。クリックで個別に切り替え' : 'グループの子の移動方法：個別（ドラッグした子のみ移動）。クリックで等間隔に切り替え';
  return true;
}
// 固定ボックス（分割の中のボックス）を選んでいるか
const fixedSel = () => (S.sel || []).map(findBox).some((b) => b && !b.free);
function syncSplits() {
  for (const b of sp.querySelectorAll('.pp-btn')) b.classList.toggle('off', $(`#${b.dataset.for}`).disabled);
}
// 乗せたら開く。ほかのアイコンで開いていたものは折りたたむ
function enter(p) {
  if (p !== pg && picking()) return;
  clearTimeout(closing);
  if (p !== pg) closeList();
  for (const q of pops()) q.classList.toggle('open', q === p);
}
function syncTools() {
  const set = (id, cls, on) => tl.querySelector(`[data-tool="${id}"]`).classList.toggle(cls, on);
  const main = S.layer === 'main';
  for (const id of ['pick', 'image', 'free']) set(id, 'off', !main);
  set('pickAll', 'off', !main || !!S.freeLayout);
  set('outline', 'on', !!$('#chk-outline').checked);
  set('free', 'on', main && !!S.freeLayout);
}
// 一覧は、ボタンのすぐ下（下が狭ければ上）に開く。ボタンの中の要素にして、一覧の上にいる間は「乗せている」とみなす
function openList() {
  list = pageList(() => {
    closeList();
    fold(pg);
  });
  const r = pg.getBoundingClientRect();
  const M = 8;
  const below = innerHeight - r.bottom - M;
  const above = r.top - M;
  const up = below < 260 && above > below;
  Object.assign(list.style, { maxHeight: `${Math.min(460, up ? above : below)}px`, [up ? 'bottom' : 'top']: '100%', left: '0' });
  pg.append(list);
  const w = list.offsetWidth;
  const x = Math.max(M, Math.min(innerWidth - M - w, r.left));
  list.style.left = `${x - r.left - pg.clientLeft}px`;
  const grid = list.querySelector('.pl-grid');
  const on = list.querySelector('.on');
  if (on) grid.scrollTop = on.offsetTop - (grid.clientHeight - on.offsetHeight) / 2;
}
// 一覧で削除するページを選択しているか。選択している間は、カーソルが離れても一覧を閉じない
const picking = () => !!list?.picking();
function closeList() {
  list?.remove();
  list = null;
}
// 移る先のページが無いボタンは、押せない見た目にする（ボタンは動かさない。続けて押している途中で、別のボタンに替わらないように）
function syncPages() {
  for (const b of pg.querySelectorAll('.pp-btn')) b.classList.toggle('off', !pageBeside(+b.dataset.d));
}
function sync() {
  showZoom(el, S.zoom || 1);
}
export function hideZoomPop() {
  folded = false;
  clearTimeout(waiting);
  clearTimeout(closing);
  dragging = false;
  if (!el) return;
  closeList();
  for (const p of pops()) {
    p.hidden = true;
    p.classList.remove('open');
  }
}
// 離れたら、すぐアイコンに折りたたむ（バーをドラッグしている間は、外に出ても開いたまま）
function fold(p) {
  if (dragging) return;
  if (picking()) {
    folded = true;
    return;
  }
  folded = true;
  // 一覧を開いているときは、少し外れただけで閉じないように、待ってから折りたたむ
  if (p === pg && list) {
    clearTimeout(closing);
    closing = setTimeout(() => {
      if (pg.matches(':hover') || picking()) return;
      closeList();
      fold(pg);
    }, CLOSE);
    return;
  }
  p.classList.remove('open');
  hideSoon();
}
// プレビューの中の位置 x・y が、出ているアイコンの近くか
function near(x, y) {
  const fr = $('#frame').getBoundingClientRect();
  return pops().some((p) => {
    const r = p.getBoundingClientRect();
    return Math.hypot(Math.max(r.left - fr.left - x, x - (r.right - fr.left), 0), Math.max(r.top - fr.top - y, y - (r.bottom - fr.top), 0)) <= AWAY;
  });
}
function hideSoon() {
  clearTimeout(closing);
  closing = setTimeout(() => {
    if (picking()) return;
    folded = false;
    if (dragging || onPop() || (last && near(last.x, last.y))) return;
    hideZoomPop();
    arm(); // 消えたときにカーソルが図の上で止まっていれば、また待つ
  }, CLOSE);
}
// 止まっている場所で、出すのを待ち始める
function arm() {
  clearTimeout(waiting);
  if (ready && last && cur) waiting = setTimeout(() => last && (show(cur, last.x, last.y) || arm()), WAIT); // 出せなければ、止まっているあいだ、出せるようになるのを待つ
}
function onKey(e) {
  if (list && ['Meta', 'Control', 'Shift', 'Alt'].includes(e.key)) return; // ⌘クリック・Shift クリックで選択できるように
  // ページを選択しているときの Delete と Esc は、一覧の操作にする（図のボックスには効かせない）
  if (picking() && ['Delete', 'Backspace', 'Escape'].includes(e.key)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key !== 'Escape') return e.repeat ? undefined : list.removePicked();
  }
  hideZoomPop();
  ready = false;
}

// その場所で出してよいか（スライドの外側の余白でも出す）：道具を使っている間・カーソルを入れて書いている文字の上・つかんで動かせるものの上では出さない
function allowed(doc, x, y) {
  if (S.tool || S.curveDraw || !S.view || document.querySelector('dialog[open]')) return false;
  const ae = doc.activeElement;
  if (document.activeElement === $('#frame') && ae?.isContentEditable && !ae.classList.contains('armed')) {
    const q = ae.getBoundingClientRect();
    if (x >= q.left && x <= q.right && y >= q.top && y <= q.bottom) return false;
  }
  if (!doc.querySelector('section.slide')) return false;
  const c = doc.body.classList;
  if (doc.body.style.cursor || ['axis-l', 'axis-b', 'axis-no'].some((k) => c.contains(k))) return false;
  const t = doc.elementFromPoint(x, y);
  return !t?.closest?.('.rsz, .rotk-knob');
}

// カーソルの右下（入らない・パネルやつまみに重なるなら、左下・右上・左上）に虫眼鏡を、左上にページのアイコンを、右上に道具のアイコンを、固定ボックスを選んでいるときは左下に分割のアイコンを出す。どれか出したら true。
function show(doc, x, y) {
  if (!allowed(doc, x, y)) return false;
  if (!el) build();
  const fr = $('#frame').getBoundingClientRect();
  const X = fr.left + x;
  const Y = fr.top + y;
  const panels = [...document.querySelectorAll('#align-bar, .support, #split-grid')].map((p) => p.getBoundingClientRect()).filter((p) => p.width);
  // 選んだ範囲の右下のつまみ・回転のつまみ・線と図形と画像上の四角のつまみも、隠さない
  for (const k of doc.querySelectorAll('.rsz, .rotk-knob, svg.lnh circle, svg.shh rect, svg.shh circle, svg.mkh .grip')) {
    const r = k.getBoundingClientRect();
    if (r.width) panels.push({ left: fr.left + r.left, right: fr.left + r.right, top: fr.top + r.top, bottom: fr.top + r.bottom });
  }
  const gap = 14;
  placeZoom(doc, x, y, X, Y, fr, panels, gap);
  if (pageBeside(-1) || pageBeside(1)) placePill(pg, PG, -1, X, Y, fr, panels, gap);
  placePill(tl, TL, 1, X, Y, fr, panels, gap);
  if (fixedSel()) {
    placePill(sp, SP, -1, X, Y, fr, panels, gap, true);
    syncSplits();
  }
  syncPages();
  syncTools();
  return pops().length > 0;
}
// アイコンを置く。side：-1 はカーソルの左、1 は右。below：下（でなければ上）。その角に入らない・重なるなら、同じ側の真横・反対の上下、それも無理なら反対側。
// 図の隅などで、そこもほかのアイコンで埋まっていれば、アイコン 1 つ分ずつ横に離す。
// 場所は、アイコンの大きさだけで決める（開いたときの幅では決めない。開く場所が狭いだけで、アイコンが離れた所へ動かないように）。
// 開く向きは、ほかのものに重ならない向きを選び、どちらも重なるなら、開いている間だけ上に重ねる。
// 置いたら { toLeft（左へ開くか） }、置けなければ null を返す
function placePill(p, size, side, X, Y, fr, panels, gap, below = false) {
  const tops = [Y - gap - size.h, Y - size.h / 2, Y + gap];
  if (below) tops.reverse();
  const hit = (c) => (r) => c.left < r.right && r.left < c.right && c.top < r.bottom && r.top < c.bottom;
  const cursor = { left: X - 4, right: X + 4, top: Y - 4, bottom: Y + 4 }; // カーソルの真上には置かない
  const win = { left: 0, top: 0, right: document.documentElement.clientWidth, bottom: innerHeight };
  const spots = [0, 1, 2, 3].flatMap((n) => [[side, n], [-side, n]]);
  for (const [sd, n] of spots) {
    const x = Math.max(fr.left, Math.min(fr.right - size.w, sd < 0 ? X - gap - size.w : X + gap)) + sd * n * (size.w + 4);
    for (const top of tops) {
      const box = { left: x, right: x + size.w, top, bottom: top + size.h };
      if (box.left < fr.left || box.right > fr.right || box.top < fr.top || box.bottom > fr.bottom || [cursor, ...panels].some(hit(box))) continue;
      const opened = [sd < 0, sd > 0].map((toLeft) => {
        const left = toLeft ? box.right - size.open : x;
        return { toLeft, left, right: left + size.open, top, bottom: box.bottom };
      });
      const within = (r) => opened.filter((q) => q.left >= r.left && q.right <= r.right);
      const can = within(fr).length ? within(fr) : within(win);
      const q = can.find((c) => ![cursor, ...panels].some(hit(c))) || can[0] || opened[0];
      Object.assign(p.style, { top: `${top}px`, left: q.toLeft ? 'auto' : `${q.left}px`, right: q.toLeft ? `${win.right - q.right}px` : 'auto' });
      p.hidden = false;
      panels.push(box);
      return { toLeft: q.toLeft };
    }
  }
  return null;
}
// 虫眼鏡を置く
function placeZoom(doc, x, y, X, Y, fr, panels, gap) {
  const put = placePill(el, syncEven() ? { ...SIZE, open: SIZE.open + EVEN_W } : SIZE, 1, X, Y, fr, panels, gap, true);
  if (!put) return;
  const v = S.view;
  const win = doc.defaultView;
  at = { x, y, c: { x: (win.scrollX + x - v.offX) / v.s, y: (win.scrollY + y - v.offY) / v.s } };
  el.classList.toggle('left', put.toLeft);
}

// プレビューを作り直すたびに呼ぶ
export function installZoomPop(doc) {
  // ページのボタンやボックスの線の表示を押して描き直したときは、続けて押せるように、乗せている間は残す
  if ([el, pg, tl].some((p) => p && !p.hidden && p.matches(':hover'))) syncPages();
  else hideZoomPop();
  cur = doc;
  arm(); // カーソルを止めている間に描き直しても、出るように
  doc.addEventListener('mousemove', (e) => {
    const x = e.clientX;
    const y = e.clientY;
    if (dragging) return;
    if (e.buttons) {
      last = null;
      return hideZoomPop();
    }
    if (pops().length) {
      if (folded || near(x, y)) {
        last = { x, y };
        return;
      }
      hideZoomPop();
    }
    if (last && Math.hypot(x - last.x, y - last.y) <= STILL) return;
    last = { x, y };
    ready = true;
    arm();
  }, true);
  doc.addEventListener('mousedown', () => {
    hideZoomPop();
    last = null;
  }, true);
  // ボタンを離した・ホイールを回し終えたあとは、カーソルを動かさなくても、また待つ
  const again = (e) => {
    if (picking()) return;
    hideZoomPop();
    if (e.buttons) return;
    last = { x: e.clientX, y: e.clientY };
    ready = true;
    arm();
  };
  doc.addEventListener('mouseup', again, true);
  doc.addEventListener('wheel', again, { capture: true, passive: true });
  doc.addEventListener('keydown', onKey, true);
  doc.documentElement.addEventListener('mouseleave', () => {
    clearTimeout(waiting);
    last = null;
    if (pops().length) hideSoon();
  });
}
window.addEventListener('resize', hideZoomPop);
document.addEventListener('keydown', onKey, true);

// ダイアログの中の画像（view の中の stage）にも、同じ虫眼鏡を出す。zoom()：いまの倍率、setZoom(倍率, 止めた場所)：
// 止めた場所は、画面の座標 x・y と、画像の中の割合 fx・fy。閉じるときに stop() を呼ぶ。
// tools を渡すと、カーソルの右上に道具のアイコンも出す。乗せると道具のボタンになる（{ label, title, color, run, on() }：on() は、いま選んでいる道具か）
export function restZoom({ dialog, view, stage, zoom, setZoom, tools = [] }) {
  const p = h('div', 'zoom-pop');
  p.hidden = true;
  p.innerHTML = ZOOM_HTML;
  const track = p.querySelector('.zp-track');
  track.style.width = `${TRACK}px`;
  dialog.append(p);
  // 道具のアイコン
  const t = h('div', 'zoom-pop page-pop cut-pop');
  t.innerHTML = TOOL_ICON;
  const buttons = tools.map((x) => {
    const b = h('span', 'pp-btn');
    b.title = x.title;
    const dot = h('i');
    dot.style.background = x.color;
    b.append(dot, x.label);
    b.addEventListener('click', () => {
      x.run();
      down(); // 選んだら、画像の上の操作の邪魔にならないように消す
    });
    t.append(b);
    return b;
  });
  dialog.append(t);
  t.classList.add('open');
  const tSize = { w: SIZE.w, open: t.offsetWidth, h: SIZE.h };
  t.classList.remove('open');
  t.hidden = true;
  const shown = () => [p, t].filter((q) => !q.hidden);
  let spot = null; // 虫眼鏡を出したときの、止めた場所
  let pos = null; // 最後に「動いた」とみなした位置
  let wait = null;
  let shut = null;
  let drag = false;
  let kept = false; // 折りたたんだ直後（CLOSE のあいだは、カーソルが遠くても消さない）
  const close = (q) => shown().some((s) => {
    const r = s.getBoundingClientRect();
    return Math.hypot(Math.max(r.left - q.x, q.x - r.right, 0), Math.max(r.top - q.y, q.y - r.bottom, 0)) <= AWAY;
  });
  const hide = () => {
    clearTimeout(wait);
    clearTimeout(shut);
    drag = kept = false;
    for (const s of [p, t]) {
      s.hidden = true;
      s.classList.remove('open');
    }
  };
  const open = () => {
    if (!pos) return;
    const v = view.getBoundingClientRect();
    if (!stage.clientWidth || pos.x < v.left || pos.x > v.right || pos.y < v.top || pos.y > v.bottom) return;
    openZoom();
    if (!tools.length) return;
    tools.forEach((x, i) => buttons[i].classList.toggle('on', x.on()));
    // カーソルの右上に出す。画像の表示の中に入らなければ、画面の中に入る所
    const taken = p.hidden ? [] : [p.getBoundingClientRect()];
    for (const b of [v, { left: 0, top: 0, right: innerWidth, bottom: innerHeight }]) if (t.hidden) placePill(t, tSize, 1, pos.x, pos.y, b, taken, 14);
  };
  // カーソルの右下に出す。画像の表示の中に入らなければ、画面の中に入る所
  const openZoom = () => {
    const { x, y } = pos;
    const r = stage.getBoundingClientRect();
    for (const b of [view.getBoundingClientRect(), { left: 0, top: 0, right: innerWidth, bottom: innerHeight }]) {
      const put = placePill(p, SIZE, 1, x, y, b, [], 14, true);
      if (!put) continue;
      spot = { x, y, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height };
      p.classList.toggle('left', put.toLeft);
      return;
    }
  };
  const start = () => {
    clearTimeout(wait);
    wait = setTimeout(open, WAIT);
  };
  const hideLater = () => {
    clearTimeout(shut);
    shut = setTimeout(() => {
      kept = false;
      if (drag || shown().some((s) => s.matches(':hover')) || (pos && close(pos))) return;
      hide();
      if (pos) start();
    }, CLOSE);
  };
  const foldUp = () => {
    if (drag) return;
    kept = true;
    for (const s of [p, t]) s.classList.remove('open');
    hideLater();
  };
  for (const s of [p, t]) {
    s.addEventListener('mousedown', (e) => e.preventDefault());
    s.addEventListener('mouseenter', () => {
      if (drag) return;
      clearTimeout(shut);
      for (const q of [p, t]) q.classList.toggle('open', q === s);
      if (s === p) showZoom(p, zoom());
    });
    s.addEventListener('mouseleave', foldUp);
  }
  const set = (e) => {
    const r = track.getBoundingClientRect();
    setZoom(8 ** Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), spot);
    showZoom(p, zoom());
  };
  track.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    track.setPointerCapture(e.pointerId);
    drag = true;
    set(e);
  });
  track.addEventListener('pointermove', (e) => drag && set(e));
  const end = () => {
    if (!drag) return;
    drag = false;
    if (!p.matches(':hover')) foldUp();
  };
  for (const k of ['pointerup', 'pointercancel', 'lostpointercapture']) track.addEventListener(k, end);

  const move = (e) => {
    if (drag) return;
    const q = { x: e.clientX, y: e.clientY };
    if (e.buttons) {
      pos = null;
      return hide();
    }
    if (shown().length) {
      if (kept || close(q)) {
        pos = q;
        return;
      }
      hide();
    }
    if (pos && Math.hypot(q.x - pos.x, q.y - pos.y) <= STILL) return;
    pos = q;
    start();
  };
  const down = () => {
    pos = null;
    hide();
  };
  // ボタンを離した・ホイールを回し終えたあとは、カーソルを動かさなくても、また待つ
  const again = (e) => {
    hide();
    if (e.buttons) return;
    pos = { x: e.clientX, y: e.clientY };
    start();
  };
  const leave = () => {
    clearTimeout(wait);
    pos = null;
    if (shown().length) hideLater();
  };
  const on = [[view, 'pointermove', move], [view, 'pointerdown', down], [view, 'pointerup', again], [view, 'wheel', again], [view, 'pointerleave', leave], [window, 'keydown', down], [window, 'resize', down]];
  for (const [w, k, f] of on) w.addEventListener(k, f, { capture: k !== 'pointerleave', passive: true });
  return () => {
    hide();
    for (const [w, k, f] of on) w.removeEventListener(k, f, { capture: k !== 'pointerleave' });
    p.remove();
    t.remove();
  };
}
