// PPTX からインポート：ファイルを選び、スライドを縮小した絵を見ながら選んで取り込む（読み取りは src/core/pptx-import.js）
import { openPPTX, withFiles } from '../src/core/pptx-import.js';
import { layoutDoc } from '../src/core/layout.js';
import { renderHTML } from '../src/core/html.js';
import { PER_INCH, convert } from '../src/core/units.js';
import { MemorySource } from './source.js';
import { parse, setProp, replaceNode, getJS, stringify } from './edit.js';
import { S, $, h, status } from './state.js';
import { openSource } from './loader.js';
import { setSel } from './preview.js';
import { fileChanged } from './history-split.js';
import { tiffToPng } from './tiff.js';

const W = 200; // 縮小した絵の幅（px）
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' };
let job = null; // 開いているファイル { zip, deck, base, checks, thumbs, queue, io }

export function pickPPTX() {
  const input = $('#pptx-file');
  input.value = '';
  input.onchange = () => input.files[0] && openDialog(input.files[0]);
  input.click();
}

const extOf = (p) => p.slice(p.lastIndexOf('.') + 1).toLowerCase();
const loadImg = (url) => new Promise((res, rej) => {
  const im = new Image();
  im.onload = () => res(im);
  im.onerror = () => rej(new Error('画像を読めません'));
  im.src = url;
});
async function toPng(blob) {
  const bmp = await createImageBitmap(blob);
  const cv = document.createElement('canvas');
  cv.width = bmp.width;
  cv.height = bmp.height;
  cv.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close();
  return new Promise((r) => cv.toBlob(r, 'image/png'));
}
// 取り込む画像の中身と拡張子。TIFF・BMP は PNG に変える
async function fileData(zip, f) {
  if (f.svg) return { blob: new Blob([f.svg], { type: MIME.svg }), ext: 'svg' };
  const ext = extOf(f.part);
  const raw = await zip.file(f.part).async('blob');
  if (/^tiff?$/.test(ext)) return { blob: await tiffToPng(raw), ext: 'png' };
  if (ext === 'bmp') return { blob: await toPng(new Blob([raw], { type: 'image/bmp' })), ext: 'png' };
  return { blob: new Blob([raw], { type: MIME[ext] }), ext };
}
const idOf = (f) => f.part || f.svg;

// 画像の、縮めた写しと元の大きさ。同じ画像は 1 度だけ作り、1 枚ずつ順に読む（大きい画像を一度に広げないように）
function thumbOf(j, f) {
  const id = idOf(f);
  if (!j.thumbs.has(id)) {
    const p = j.queue.then(async () => {
      if (job !== j) return null;
      let url = null;
      try {
        const { blob, ext } = await fileData(j.zip, f);
        url = URL.createObjectURL(blob);
        const im = await loadImg(url);
        const size = { w: im.naturalWidth || 1, h: im.naturalHeight || 1 };
        if (ext === 'svg' || size.w <= 500) return { url, size };
        const cv = document.createElement('canvas');
        cv.width = 500;
        cv.height = Math.max(1, Math.round((500 * size.h) / size.w));
        cv.getContext('2d').drawImage(im, 0, 0, cv.width, cv.height);
        const small = await new Promise((r) => cv.toBlob(r, 'image/webp', 0.8));
        URL.revokeObjectURL(url);
        return { url: URL.createObjectURL(small), size };
      } catch {
        if (url) URL.revokeObjectURL(url);
        return null;
      }
    });
    j.queue = p;
    j.thumbs.set(id, p);
  }
  return j.thumbs.get(id);
}

async function drawThumb(j, box, i) {
  try {
    const s = await j.deck.slide(i, { unit: 'cm' });
    const got = new Map(await Promise.all([...s.files].map(async ([k, f]) => [k, await thumbOf(j, f)])));
    if (job !== j) return;
    const sizeOf = (k) => got.get(k)?.size || null;
    const layout = layoutDoc({ canvas: j.canvas, slides: [{ id: 's1', root: {}, ...withFiles(s, (k) => k, sizeOf) }] }, { imageSize: sizeOf });
    const f = document.createElement('iframe');
    f.tabIndex = -1;
    f.srcdoc = renderHTML(layout, { srcURL: (k) => got.get(k)?.url || '' })
      .replace('</style>', `html { overflow: hidden; }\nsection.slide { transform-origin: 0 0; transform: scale(${W / ((layout.width * 96) / PER_INCH.cm)}); }\n</style>`);
    box.append(f);
  } catch (e) {
    box.textContent = `表示できません（${e.message}）`;
  }
}

function message(text, err = false) {
  $('#px-msg').textContent = text;
  $('#px-msg').classList.toggle('err', err);
}

async function openDialog(file) {
  let zip;
  let deck;
  status('PPTX を読み込み中…');
  try {
    zip = await window.JSZip.loadAsync(file);
    deck = await openPPTX(zip);
    if (!deck.slides.length) throw new Error('スライドがありません');
    status('');
  } catch (e) {
    // パスワード付きのファイルと古い形式（.ppt）は、zip ではない
    return status(/zip/i.test(e.message) ? 'PPTX を開けません（パスワード付き・古い .ppt 形式・壊れたファイルは読めません）' : `PPTX を開けません: ${e.message}`, true);
  }
  const cm = (v) => +(v / 360000).toFixed(4);
  const base = file.name.replace(/\.[^.]*$/, '').normalize('NFC').replace(/[\\/:*?"<>|#%\x00-\x1f]/g, '_').replace(/^[\s.]+|[\s.]+$/g, '') || 'pptx';
  const j = (job = { zip, deck, base, canvas: { width: cm(deck.width), height: cm(deck.height), unit: 'cm' }, checks: [], thumbs: new Map(), queue: Promise.resolve() });
  $('#px-name').textContent = file.name;
  $('#px-pick').hidden = false;
  $('#px-report').hidden = true;
  $('#px-cancel').textContent = 'キャンセル';
  $('#px-ok').hidden = false;
  message('');
  const list = $('#px-list');
  list.replaceChildren();
  list.scrollTop = 0;
  j.io = new IntersectionObserver((es) => {
    for (const e of es) {
      if (!e.isIntersecting) continue;
      j.io.unobserve(e.target);
      drawThumb(j, e.target, +e.target.dataset.i);
    }
  }, { root: list, rootMargin: '150px' });
  deck.slides.forEach((s, i) => {
    const it = h('label', 'px-item');
    const box = h('div', 'px-thumb');
    box.dataset.i = i;
    Object.assign(box.style, { width: `${W}px`, height: `${(W * deck.height) / deck.width}px` });
    const ck = document.createElement('input');
    ck.type = 'checkbox';
    ck.checked = true;
    ck.onchange = count;
    const cap = h('span');
    cap.append(ck, ` ${i + 1}${s.hidden ? '（非表示スライド）' : ''}`);
    it.append(box, cap);
    list.append(it);
    j.checks.push(ck);
  });
  // 追加できるのは、書き込めるスライドを開いているときだけ
  const canAdd = !!(S.source?.writable && S.layout && !S.error);
  const [toNew, toAdd] = document.querySelectorAll('input[name="px-dest"]');
  toNew.checked = true;
  toAdd.disabled = !canAdd;
  $('#px-add-label').classList.toggle('off', !canAdd);
  $('#px-add-label').title = canAdd ? 'スライドの大きさが違うときは、縦横比を保って、収まる大きさに拡大・縮小する' : 'スライドを開いているときに選べる';
  $('#pptx-dialog').showModal();
  for (const b of list.querySelectorAll('.px-thumb')) j.io.observe(b);
  count();
}

function count() {
  const n = job.checks.filter((c) => c.checked).length;
  $('#px-count').textContent = `${job.checks.length} 枚のうち ${n} 枚を選択中`;
  $('#px-ok').disabled = !n;
}
const checkAll = (v) => {
  job.checks.forEach((c) => (c.checked = v));
  count();
};
$('#px-all').onclick = () => checkAll(true);
$('#px-none').onclick = () => checkAll(false);
let busy = false;
$('#px-cancel').onclick = () => $('#pptx-dialog').close();
$('#pptx-dialog').addEventListener('cancel', (e) => busy && e.preventDefault());
$('#pptx-dialog').addEventListener('close', () => {
  const j = job;
  job = null;
  j?.io.disconnect();
  $('#px-list').replaceChildren();
  for (const p of j?.thumbs.values() || []) p.then((t) => t && URL.revokeObjectURL(t.url));
});

async function sameBlob(a, b) {
  if (a.size !== b.size) return false;
  const [x, y] = (await Promise.all([a.arrayBuffer(), b.arrayBuffer()])).map((v) => new Uint8Array(v));
  return x.every((v, i) => v === y[i]);
}

// 選んだスライドを読み、画像を dst に書く。返すのは layout.yaml に書けるスライド（id なし）と、取り込めなかった物の説明
async function readSlides(j, picks, dst, opts) {
  const names = new Map(); // 画像 → { name, size }
  const used = new Set();
  const slides = [];
  const notes = [];
  let shapeNo = 0;
  for (const [n, i] of picks.entries()) {
    message(`取り込み中… ${n + 1} / ${picks.length} 枚`);
    const s = await j.deck.slide(i, opts);
    const own = new Map(s.notes);
    for (const f of s.files.values()) {
      const id = idOf(f);
      if (!names.has(id)) {
        let got = null;
        let size = null;
        try {
          got = await fileData(j.zip, f);
          const url = URL.createObjectURL(got.blob);
          try {
            const im = await loadImg(url);
            size = { w: im.naturalWidth || 1, h: im.naturalHeight || 1 };
          } finally {
            URL.revokeObjectURL(url);
          }
        } catch {
          got = null; // 壊れた画像・読めない TIFF
        }
        if (!got) names.set(id, null);
        else {
          const stem = `${j.base}_images/${f.svg ? `shape${++shapeNo}` : f.part.replace(/^.*\//, '').replace(/\.[^.]*$/, '')}`;
          // 同じ名前のファイルがあれば、中身が同じならそれを使い、違えば別の名前にする（前からあるファイルは書き換えない）
          for (let k = 1; ; k++) {
            const name = `${stem}${k > 1 ? `-${k}` : ''}.${got.ext}`;
            if (used.has(name)) continue;
            const there = await dst.exists(name);
            if (there && !(await sameBlob(await dst.readBlob(name), got.blob))) continue;
            if (!there) await dst.writeFile(name, got.blob);
            used.add(name);
            names.set(id, { name, size });
            break;
          }
        }
      }
    }
    const of = (k) => names.get(idOf(s.files.get(k)));
    const lost = (k) => k && !of(k);
    // 読めなかった画像は、空の画像ボックス（文字があれば文字だけ）にする
    const drop = ({ image, crop, fit, image_padding, image_rotate, image_flip, image_brightness, image_contrast, image_transparency, image_border, ...rest }) => rest;
    const nLost = s.free.filter((f) => lost(f.image)).length + (lost(s.background?.image) ? 1 : 0);
    if (nLost) own.set('画像を読めなかった', nLost);
    const ready = { ...s, free: s.free.map((f) => (lost(f.image) ? drop(f) : f)), background: lost(s.background?.image) ? '#FFFFFF' : s.background };
    slides.push({ root: {}, ...withFiles(ready, (k) => of(k).name, (k) => of(k).size) });
    notes.push(own);
  }
  return { slides, notes, files: [...used] };
}

async function importNew(j, picks) {
  const src = new MemorySource(j.base);
  const got = await readSlides(j, picks, src, { unit: 'cm' });
  const doc = parse((await (await fetch('../templates/init.yaml')).text()).replace(/^(canvas:.*?)\s+#.*$/m, '$1')); // 大きさの説明（4:3）は、違う大きさになるので外す
  for (const k of ['width', 'height', 'unit']) setProp(doc, ['canvas'], k, j.canvas[k]);
  replaceNode(doc, ['slides'], got.slides.map((s, i) => ({ id: `s${i + 1}`, ...s })));
  await src.writeFile('layout.yaml', stringify(doc));
  await openSource(src);
  if (S.source !== src) return null; // 保存していない変更を捨てずにやめた
  return { notes: got.notes, first: 1, msg: `${picks.length} 枚を取り込みました。「保存」を押すと、保存先のフォルダを選び、画像も一緒に書き出します` };
}

async function importAdd(j, picks) {
  const { unit, width, height } = S.layout;
  const [w, hh] = [j.deck.width, j.deck.height].map((v) => convert(v / 914400, 'in', unit));
  let k = Math.min(width / w, height / hh);
  if (Math.abs(k - 1) < 0.002) k = 1;
  const source = S.source;
  const got = await readSlides(j, picks, source, { unit, k, ox: (width - w * k) / 2, oy: (height - hh * k) / 2 });
  const doc = S.files['layout.yaml'].doc;
  const list = getJS(doc, ['slides']) || [];
  // 文書の既定の書式（太字など）が、取り込んだ文字に付かないようにする
  const dflt = getJS(doc, ['defaults'])?.font || {};
  for (const s of got.slides) for (const f of s.free) if (f.font) for (const p of ['bold', 'italic', 'glow']) if (dflt[p] && !f.font[p]) f.font[p] = false;
  const ids = new Set(list.map((x, i) => String(x?.id ?? `s${i + 1}`)));
  const at = S.layout.slides.findIndex((s) => s.id === S.slideId) + 1 || list.length;
  let n = list.length;
  got.slides.forEach((s, i) => {
    do n++; while (ids.has(`s${n}`));
    ids.add(`s${n}`);
    const id = `s${n}`;
    doc.getIn(['slides']).items.splice(at + i, 0, doc.createNode({ id, root: {} }));
    replaceNode(doc, ['slides', at + i], { id, ...s });
    if (!i) S.slideId = id;
  });
  S.assets = [...new Set([...(S.assets || []), ...got.files])];
  setSel([]);
  await fileChanged('layout.yaml');
  return { notes: got.notes, first: at + 1, msg: `${at + 1}ページ目から ${picks.length} 枚を追加しました（⌘Z で戻せます）` };
}

$('#px-ok').onclick = async () => {
  const j = job;
  if (!j || busy) return;
  const picks = j.checks.flatMap((c, i) => (c.checked ? [i] : []));
  const add = document.querySelector('input[name="px-dest"]:checked').value === 'add';
  busy = true;
  $('#px-ok').disabled = $('#px-cancel').disabled = true;
  try {
    const r = await (add ? importAdd : importNew)(j, picks);
    if (!r) return message('');
    status(r.msg);
    const lines = r.notes.flatMap((m, i) => (m.size ? [[r.first + i, [...m].map(([t, n]) => (n > 1 ? `${t}（${n} か所）` : t))]] : []));
    if (!lines.length) return $('#pptx-dialog').close();
    // そのまま取り込めなかった物を、ページごとに知らせる
    const box = $('#px-report');
    const ul = h('ul');
    for (const [p, ts] of lines) ul.append(h('li', '', `${p}ページ目：${ts.join('、')}`));
    box.replaceChildren(h('p', '', `${r.msg}。次の物は、そのままの形では取り込めませんでした。`), ul);
    box.hidden = false;
    $('#px-pick').hidden = $('#px-ok').hidden = true;
    $('#px-cancel').textContent = '閉じる';
    message('');
  } catch (e) {
    message(`取り込めません: ${e.message}`, true);
  } finally {
    busy = false;
    $('#px-ok').disabled = $('#px-cancel').disabled = false;
  }
};
