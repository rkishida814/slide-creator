// 画像の背景の削除：消した画像を作る・覚えることと、「背景の削除」の画面（トリミングの画面から開く）。
// 消す範囲の決め方は src/core/cutout.js
import { CUT_MAX, cutAlpha, cutEdge, cutKey, cutMarksOf, cutMask, cutPrepare } from '../src/core/cutout.js';
import { S } from './state.js';
import { restZoom } from './zoom-pop.js';

const $ = (s) => document.querySelector(s);
const loadImg = (url) => new Promise((res, rej) => {
  const im = new Image();
  im.onload = () => res(im);
  im.onerror = () => rej(new Error('画像を読み込めません'));
  im.src = url;
});
const canvasOf = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });

// 計算用に縮めた画像の色（最後に使った 3 枚分を覚える）
const prepared = new Map();
function prepare(url, im) {
  if (prepared.has(url)) return prepared.get(url);
  const k = Math.min(1, CUT_MAX / Math.max(im.naturalWidth, im.naturalHeight));
  const w = Math.max(1, Math.round(im.naturalWidth * k));
  const h = Math.max(1, Math.round(im.naturalHeight * k));
  const g = canvasOf(w, h).getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  g.drawImage(im, 0, 0, w, h);
  const P = cutPrepare(g.getImageData(0, 0, w, h).data, w, h);
  prepared.set(url, P);
  if (prepared.size > 3) prepared.delete(prepared.keys().next().value);
  return P;
}
// 残す濃さを、不透明度にした小さい画像
function alphaCanvas(P, marks) {
  const a = cutAlpha(cutMask(P, marks), P.w, P.h);
  const cv = canvasOf(P.w, P.h);
  const g = cv.getContext('2d');
  const d = g.createImageData(P.w, P.h);
  for (let i = 0; i < a.length; i++) d.data[i * 4 + 3] = a[i];
  g.putImageData(d, 0, 0);
  return cv;
}

// 背景を消した画像を作り、S.imageURLs・S.imageSizes に入れる（もとの画像を読み終えてから呼ぶ）。鍵を返す
const making = new Map();
export function prepareCut(src, marks) {
  const key = cutKey(src, marks);
  if (S.imageURLs.has(key)) return Promise.resolve(key);
  const url = S.imageURLs.get(src);
  const id = `${url}\u0000${key}`;
  if (!making.has(id)) making.set(id, (async () => {
    try {
      if (!url) throw new Error(S.imageErrors.get(src) || '画像を読み込めません');
      const im = await loadImg(url);
      const cv = canvasOf(im.naturalWidth, im.naturalHeight);
      const g = cv.getContext('2d');
      g.drawImage(im, 0, 0);
      g.globalCompositeOperation = 'destination-in';
      g.imageSmoothingQuality = 'high';
      g.drawImage(alphaCanvas(prepare(url, im), marks), 0, 0, cv.width, cv.height);
      const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
      if (!blob) throw new Error('背景を削除した画像を作成できません');
      if (S.imageURLs.get(src) !== url) return key; // 作っている間に、別のフォルダを開いた・画像を替えた
      S.imageURLs.set(key, URL.createObjectURL(blob));
      S.imageSizes.set(key, { w: im.naturalWidth, h: im.naturalHeight });
      S.imageErrors.delete(key);
    } catch (e) {
      S.imageSizes.set(key, null);
      S.imageErrors.set(key, e.message);
    } finally {
      making.delete(id);
    }
    return key;
  })());
  return making.get(id);
}
// ボックスの木の中の、背景を消す画像 [src, 印] を集める
export function collectCuts(node, out) {
  if (!node || typeof node !== 'object') return out;
  const marks = node.image != null ? cutMarksOf(node) : null;
  if (marks) out.push([String(node.image), marks]);
  (node.children || []).forEach((c) => collectCuts(c, out));
  (node.items || []).forEach((c) => collectCuts(c, out));
  (node.objects || []).forEach((c) => collectCuts(c, out));
  return out;
}
const drop = (k) => {
  const u = S.imageURLs.get(k);
  if (u) URL.revokeObjectURL(u);
  S.imageURLs.delete(k);
  S.imageSizes.delete(k);
  S.imageErrors.delete(k);
};
const isCut = (k) => k.includes('\u0000cut:');
// 使っていないものは、⌘Z で戻すときのために新しい 8 枚だけ残して捨てる
export function pruneCuts(used) {
  const idle = [...S.imageURLs.keys()].filter((k) => isCut(k) && !used.has(k));
  idle.slice(0, Math.max(0, idle.length - 8)).forEach(drop);
}
// 画像のファイルが書き直されたとき：その画像から作ったものを捨てる
export function forgetCuts(src) {
  [...S.imageSizes.keys()].filter((k) => k.startsWith(`${src}\u0000cut:`)).forEach(drop);
}

// ---- 画面
const HINTS = {
  remove: '背景をクリックまたはドラッグすると、連続する類似色の領域を削除します（青色の領域が削除対象）',
  keep: '保持する部分をクリックまたはドラッグすると、連続する類似色の領域を復元します',
  edge: '背景との境界をドラッグすると、線が近くの輪郭に吸着します。片側を背景、反対側を保持領域として扱います',
};
const NAMES = { remove: '削除', keep: '保持', edge: '境界線' };
const INK = { remove: '#e11d48', keep: '#16a34a', edge: '#facc15' };

// url：もとの画像、turn：スライドでの回転・反転、crop：トリミングの範囲（点線で見せる。無ければ null）。
// 印の並び（無ければ []）を返す。「戻る」なら null
export async function openCut({ src, url, turn, crop, marks: marks0 }) {
  const im = await loadImg(url);
  const P = prepare(url, im);
  const dlg = $('#cut-dialog');
  const view = $('#cut-view');
  const stage = $('#cut-stage');
  const base = $('#cut-base');
  const ink = $('#cut-ink');
  const ring = $('#cut-ring');
  const widthIn = $('#cut-width');
  const spreadIn = $('#cut-spread');
  const zoomIn = $('#cut-zoom');
  const doneChk = $('#cut-result');
  $('#cut-src').textContent = src;
  let marks = structuredClone(marks0 || []);
  let mode = 'remove';
  let zoom = 1;
  let stroke = null;
  let alpha = null;
  const hist = [];
  const fwd = [];
  doneChk.checked = false;
  zoomIn.value = '100';
  spreadIn.value = String([...marks].reverse().find((m) => m.mode !== 'edge')?.spread ?? 15);

  // 表示用の画像（長い辺 1800 画素まで）
  const k = Math.min(1, 1800 / Math.max(im.naturalWidth, im.naturalHeight));
  const W = Math.max(1, Math.round(im.naturalWidth * k));
  const H = Math.max(1, Math.round(im.naturalHeight * k));
  base.width = ink.width = W;
  base.height = ink.height = H;
  // スライドと同じ向きに見せる。印は、元の画像の向きで持つ
  const face = (g) => g.setTransform(turn?.h ? -1 : 1, 0, 0, turn?.v ? -1 : 1, turn?.h ? W : 0, turn?.v ? H : 0);
  const layer = canvasOf(W, H);
  const drawBase = () => {
    const g = base.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    face(g);
    const L = layer.getContext('2d');
    L.globalCompositeOperation = 'source-over';
    L.clearRect(0, 0, W, H);
    L.imageSmoothingQuality = 'high';
    if (doneChk.checked) {
      L.drawImage(im, 0, 0, W, H);
      if (alpha) {
        L.globalCompositeOperation = 'destination-in';
        L.drawImage(alpha, 0, 0, W, H);
      }
      g.drawImage(layer, 0, 0);
      return;
    }
    g.drawImage(im, 0, 0, W, H);
    if (!alpha) return;
    L.fillStyle = '#2563eb';
    L.fillRect(0, 0, W, H);
    L.globalCompositeOperation = 'destination-out';
    L.drawImage(alpha, 0, 0, W, H);
    g.globalAlpha = 0.6;
    g.drawImage(layer, 0, 0);
    g.globalAlpha = 1;
  };
  const drawInk = () => {
    const g = ink.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    if (doneChk.checked && !stroke) return;
    face(g);
    g.lineCap = g.lineJoin = 'round';
    const px = W / (stage.clientWidth || W); // 画面の 1 px
    for (const m of [...marks, ...(stroke ? [stroke] : [])]) {
      const w = m.mode === 'edge' ? 2.5 * px : Math.max(2 * px, m.width * W);
      // 境界の線は、引き終えたら、画像の輪郭に合わせた位置（計算に使う線）で見せる
      const pts = m.mode === 'edge' && m !== stroke ? cutEdge(P, m.pts).line.flatMap(([x, y]) => [(x + 0.5) / P.w, (y + 0.5) / P.h]) : m.pts;
      const path = () => {
        g.beginPath();
        g.moveTo(pts[0] * W, pts[1] * H);
        if (pts.length === 2) g.lineTo(pts[0] * W + 0.01, pts[1] * H);
        for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i] * W, pts[i + 1] * H);
        g.stroke();
      };
      g.strokeStyle = m.mode === 'edge' ? '#000' : '#fff';
      g.lineWidth = w + 2 * px;
      path();
      g.strokeStyle = INK[m.mode];
      g.lineWidth = w;
      path();
    }
    if (crop && !doneChk.checked) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      const [l, t, r, b] = crop;
      const box = [l * W, t * H, (r - l) * W, (b - t) * H];
      g.lineWidth = 1.5 * px;
      g.strokeStyle = '#000';
      g.strokeRect(...box);
      g.setLineDash([6 * px, 5 * px]);
      g.strokeStyle = '#fff';
      g.strokeRect(...box);
      g.setLineDash([]);
    }
  };
  const compute = () => {
    const ok = cutMarksOf({ image_cutout: marks });
    alpha = ok ? alphaCanvas(P, ok) : null;
    drawBase();
    drawInk();
  };
  const sync = () => {
    $('#cut-undo').disabled = !hist.length;
    $('#cut-redo').disabled = !fwd.length;
    $('#cut-clear').disabled = !marks.length;
    for (const b of dlg.querySelectorAll('[data-cut]')) b.classList.toggle('on', b.dataset.cut === mode);
    widthIn.disabled = spreadIn.disabled = mode === 'edge';
    $('#cut-width-v').textContent = `${widthIn.value} px`;
    $('#cut-spread-v').textContent = spreadIn.value === '0' ? 'ドラッグした範囲のみ' : spreadIn.value;
    const none = marks.length && !marks.some((m) => m.mode === 'remove');
    $('#cut-hint').textContent = none && mode !== 'remove' ? '「削除」で背景をクリックすると、背景を削除します' : HINTS[mode];
  };
  const change = (next) => {
    hist.push(marks);
    fwd.length = 0;
    marks = next;
    compute();
    sync();
  };
  const step = (from, to) => {
    if (!from.length || stroke) return;
    to.push(marks);
    marks = from.pop();
    compute();
    sync();
  };
  const setMode = (m) => {
    mode = m;
    ring.hidden = true;
    sync();
  };

  // 大きさ：100% で画面に収まる。at（画面の座標 x・y）の下の点を動かさずに拡大・縮小する。
  // at に画像の中の割合 fx・fy があれば、その点が x・y に来るようにする（端で止まって点がずれても、続けて動かすうちに戻る）
  const fitW = () => Math.min(window.innerWidth * 0.86, (window.innerHeight * 0.6 * W) / H, 1400);
  const setZoom = (z, at) => {
    const r0 = stage.getBoundingClientRect();
    const v = view.getBoundingClientRect();
    const p = at || { x: v.left + v.width / 2, y: v.top + v.height / 2 };
    const fx = p.fx ?? (r0.width ? (p.x - r0.left) / r0.width : 0.5);
    const fy = p.fy ?? (r0.height ? (p.y - r0.top) / r0.height : 0.5);
    zoom = Math.min(8, Math.max(1, z));
    const w = fitW();
    view.style.width = `${Math.ceil(w)}px`;
    view.style.height = `${Math.ceil((w * H) / W)}px`;
    stage.style.width = `${w * zoom}px`;
    stage.style.height = `${(w * zoom * H) / W}px`;
    const r1 = stage.getBoundingClientRect();
    view.scrollLeft += r1.left + fx * r1.width - p.x;
    view.scrollTop += r1.top + fy * r1.height - p.y;
    zoomIn.value = String(Math.round(zoom * 100));
    $('#cut-zoom-v').textContent = `${Math.round(zoom * 100)}%`;
    ring.hidden = true;
    drawInk();
  };

  const r4 = (v) => Math.round(v * 1e4) / 1e4;
  const at = (e) => {
    const r = stage.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    return [r4(turn?.h ? 1 - x : x), r4(turn?.v ? 1 - y : y)];
  };
  stage.onpointerdown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    stage.setPointerCapture?.(e.pointerId);
    stroke = { mode, ...(mode === 'edge' ? {} : { width: Math.max(0.0001, r4(+widthIn.value / stage.clientWidth)), spread: +spreadIn.value }), pts: at(e) };
    drawInk();
  };
  stage.onpointermove = (e) => {
    const r = stage.getBoundingClientRect();
    ring.hidden = mode === 'edge';
    Object.assign(ring.style, { width: `${widthIn.value}px`, height: `${widthIn.value}px`, left: `${e.clientX - r.left}px`, top: `${e.clientY - r.top}px` });
    if (!stroke) return;
    const q = at(e);
    const n = stroke.pts.length;
    if (Math.hypot((q[0] - stroke.pts[n - 2]) * stage.clientWidth, (q[1] - stroke.pts[n - 1]) * stage.clientHeight) < 2) return;
    stroke.pts.push(...q);
    drawInk();
  };
  stage.onpointerleave = () => (ring.hidden = true);
  stage.onpointerup = () => {
    const m = stroke;
    stroke = null;
    if (!m) return;
    if (m.mode === 'edge' && m.pts.length < 4) return drawInk(); // 線になっていない
    // 印を先に見せてから計算する
    drawInk();
    change([...marks, m]);
  };
  stage.onpointercancel = () => {
    stroke = null;
    drawInk();
  };
  view.onwheel = (e) => {
    if (!(e.altKey || e.ctrlKey || e.metaKey) || !e.deltaY) return;
    e.preventDefault();
    const px = Math.max(-120, Math.min(120, e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 100 : 1)));
    // つまむ操作（ctrl として届く）は、広げると拡大。option＋ホイールは、プレビューと同じ向き
    setZoom(zoom * Math.exp(e.ctrlKey ? -px * 0.01 : -px * 0.0015), { x: e.clientX, y: e.clientY });
  };
  zoomIn.oninput = () => setZoom(+zoomIn.value / 100);
  widthIn.oninput = sync;
  // 色のしきい値：直前の印（削除・保持）に、その場で効かせる。次の印にも使う
  let before = null;
  spreadIn.oninput = () => {
    const last = marks[marks.length - 1];
    if (last && last.mode === mode && mode !== 'edge') {
      before ||= marks;
      marks = [...marks.slice(0, -1), { ...last, spread: +spreadIn.value }];
      compute();
    }
    sync();
  };
  spreadIn.onchange = () => {
    if (before) {
      hist.push(before);
      fwd.length = 0;
      before = null;
    }
    sync();
  };
  doneChk.onchange = () => {
    drawBase();
    drawInk();
  };
  for (const b of dlg.querySelectorAll('[data-cut]')) b.onclick = () => setMode(b.dataset.cut);
  $('#cut-undo').onclick = () => step(hist, fwd);
  $('#cut-redo').onclick = () => step(fwd, hist);
  $('#cut-clear').onclick = () => change([]);

  // キーは、後ろの画面（トリミング・プレビュー）に渡さない
  const onKey = (e) => {
    if (e.isComposing) return;
    const mod = e.metaKey || e.ctrlKey;
    let hit = true;
    if (mod && e.key.toLowerCase() === 'z') e.shiftKey ? step(fwd, hist) : step(hist, fwd);
    else if (mod && e.key.toLowerCase() === 'y') step(fwd, hist);
    else if (mod && ['+', '=', ';'].includes(e.key)) setZoom(zoom * 1.25);
    else if (mod && e.key === '-') setZoom(zoom / 1.25);
    else if (mod && e.key === '0') setZoom(1);
    else if (e.key === 'Enter' && e.target.value !== 'cancel') {
      // Enter は「完了」。直前に押したボタン（削除・保持など）にフォーカスが残っていても効かせる（Tab で「戻る」に合わせたときだけ、「戻る」にする）
      if (!e.repeat && !stroke) dlg.close('ok');
    } else hit = false;
    if (hit) e.preventDefault();
    e.stopPropagation();
  };
  const onResize = () => setZoom(zoom);
  return new Promise((resolve) => {
    dlg.returnValue = '';
    dlg.showModal();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    const stopZoom = restZoom({
      dialog: dlg,
      view,
      stage,
      zoom: () => zoom,
      setZoom,
      tools: Object.keys(NAMES).map((m) => ({ label: NAMES[m], title: HINTS[m], color: INK[m], run: () => setMode(m), on: () => mode === m })),
    });
    setZoom(1);
    setMode('remove');
    compute();
    dlg.onclose = () => {
      stopZoom();
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
      resolve(dlg.returnValue === 'ok' ? marks : null);
    };
  });
}
