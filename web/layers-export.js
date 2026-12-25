// レイヤー切替・背景編集・保存・PPTX/PNG/PDF書き出し・前回のフォルダ
import { renderHTML, loadUsedFonts, measureUnderlines, hasImageUnderline, measureTextBgs, hasTextBg } from '../src/core/html.js';
import { buildPPTX, finishPPTX, bakeKey } from '../src/core/pptx.js';
import { drawSpun } from '../src/core/spin.js';
import { PER_INCH, parseBox, isBgTree, applyLum } from '../src/core/units.js';
import { FolderSource, download } from './source.js';
import { setProp, getJS } from './edit.js';
import { S, realSlide, findBox, status, h, btn, curSlide, fmt, fieldset, $, CONV_RE } from './state.js';
import { rebuild, showLoad, heicBlob, openSource } from './loader.js';
import { isLeaf, realLeafAt, leafAt, setSel, renderPreview, select, selectionRect, overlaps } from './preview.js';
import { within, edit, plain, fileChanged } from './history-split.js';
import { readSubLayout, commonAncestor, renderProps, renderMulti, sizeFields, multiSizeFields, paddingRow } from './props.js';

// ---------------------------------------------------------------- 選択対象（主レイヤー・背景・既存レイアウト）
// S.layer: 'main'（ふつうのボックス）/ 'bg'（クリックしたボックスの背景）/ 'block'（取り込んだレイアウトの塊）
// 既存レイアウト：取り込み元の印（from_layout）があるボックスの組か、
// フォルダの中の layout.yaml（取り込み元）と分割の形が同じボックスの組を、塊ごと選ぶ

// 分割の形。上下・左右と、子の並び（中身の種類は見ない。取り込んだ後に文字や画像を直しても同じ形になる）
function shapeSig(n) {
  if (!n || typeof n !== 'object') return 'L';
  if (n.split) return `${n.split}(${(n.children || []).map(shapeSig).join(',')})`;
  if (n.grid) return `grid(${(n.items || []).map(shapeSig).join(',')})`;
  return 'L';
}

async function loadImportSigs() {
  if (S.importSigs) return;
  const sigs = [];
  for (const f of S.layoutFiles) {
    try {
      const sub = await readSubLayout(f);
      for (const sl of sub.slides || []) {
        const g = shapeSig(sl.root);
        if (g.includes('(')) sigs.push([g, f]);
      }
    } catch {
      // 読めない layout.yaml は飛ばす
    }
  }
  S.importSigs = sigs;
}

export function refreshAutoBlocks() {
  S.autoBlocks = new Map();
  const s = realSlide();
  if (!s || !S.importSigs) return;
  for (const b of s.boxes) {
    if (b.node?.from_layout) continue;
    const g = shapeSig(b.node);
    const hit = S.importSigs.find(([x]) => x === g);
    if (hit) S.autoBlocks.set(b.path, hit[1]);
  }
}

function blockFile(b) {
  return b?.node?.from_layout || S.autoBlocks.get(b?.path) || null;
}

function findReal(path) {
  return realSlide()?.boxes.find((b) => b.path === path) || null;
}

// b を含む、いちばん外側の取り込んだ塊（無ければ null）
function blockOf(b) {
  let top = null;
  for (let x = b; x; x = x.parent ? findReal(x.parent) : null) if (blockFile(x)) top = x;
  return top;
}

export function blockRoots() {
  return (realSlide()?.boxes || []).filter((b) => blockFile(b) && blockOf(b) === b);
}

export function blockLeafPaths(block) {
  return realSlide().boxes.filter((b) => isLeaf(b) && within(b, block)).map((b) => b.path);
}

export function blocksLeaves(leaves) {
  const out = new Set();
  for (const l of leaves) {
    const blk = blockOf(l);
    if (blk) for (const p of blockLeafPaths(blk)) out.add(p);
  }
  return [...out];
}

// 背景で、クリックしたボックスのどの背景を選ぶか：自分か外側の枠で、背景を分けているもの。無ければ自分
export function bgHostOf(b) {
  for (let x = b; x; x = x.parent ? findReal(x.parent) : null) if (isBgTree(x.node?.background)) return x;
  return b;
}

// b か、その外側のうち、背景が付いているいちばん内側のボックス（どこにも無ければ b）。
// 背景モードで開くのはこのボックス。例：背景を付けたボックスに文字を入れて、文字の下に余白のボックスができたとき、
// 文字のボックスではなく、外側の背景を開く
export function bgOwnerOf(b) {
  for (let x = b; x; x = x.parent ? findReal(x.parent) : null) if (hasOwnBg(x)) return x;
  return b;
}

// 背景モードでマウスを乗せたときに示すもの（クリックしたときに開く・選ぶものと同じ）。
// もっと内側の背景が付いたボックスがあればそのボックス、無ければ、開いている背景の枠。背景と関係のない中身のボックスは示さない
export function bgHoverAt(e) {
  const r = realLeafAt(e);
  const owner = r ? bgOwnerOf(bgHostOf(r)) : null;
  if (owner && owner.path !== S.bgEdit && hasOwnBg(owner)) return owner;
  return leafAt(e);
}

// ボックス x に背景が付いているか。中身の無い背景（{}。内部の印 __src などだけのもの）や、
// 背景を編集するために書き直した、分けていない空の木（{ background: {} }）は、背景なしとみなす
export function hasOwnBg(x) {
  const filled = (o) => o != null && !(typeof o === 'object' && !Array.isArray(o) && !Object.keys(o).some((k) => !k.startsWith('__')));
  const bg = x?.node?.background;
  if (!filled(bg)) return false;
  if (isBgTree(bg) && !bg.split && !bg.grid) return filled(bg.background);
  return true;
}

// クリックした点で選ぶもの
//   主レイヤー：いちばん内側のボックス
//   背景：いま開いている背景の枠。その外なら、クリックしたボックス（背景を開き直す）
//   既存レイアウト：取り込んだ塊
export function pickAt(e) {
  const b = leafAt(e);
  if (S.layer === 'block') return b ? blockOf(b) : null;
  if (S.layer === 'bg') {
    if (b) return b;
    const r = realLeafAt(e);
    return r ? bgHostOf(r) : null;
  }
  return b;
}

export async function setLayer(v) {
  if (v === S.layer) return;
  const prev = S.layer;
  const prevSel = (S.sel || []).map(findBox).filter(Boolean);
  if (S.bgEdit) await leaveBgHost(v, []);
  else {
    S.layer = v;
    setSel([]);
  }
  if (v === 'bg') {
    // 選んでいたボックスがあれば、その背景から始める
    let host = null;
    if (prevSel.length) host = prev === 'block' ? blockOf(prevSel[0]) : prevSel.length === 1 ? prevSel[0] : commonAncestor(prevSel);
    host = host && findReal(host.path);
    if (host) host = bgOwnerOf(host);
    if (host && host.src?.mode === 'direct') return enterBgHost(host);
  }
  if (v === 'block') {
    await loadImportSigs();
    refreshAutoBlocks();
  }
  renderPreview();
  renderProps();
  if (v === 'bg') status('ボックスをクリックすると、そのボックスの背景を選びます。');
  else if (v === 'block') status(blockRoots().length ? '取り込んだレイアウトをクリックすると、塊ごと選びます。' : 'このスライドには、取り込んだレイアウトが見つかりません。');
  else status('');
}

export function renderBlockProps(el) {
  const boxes = (S.sel || []).map(findBox).filter(Boolean);
  const blk = boxes.length ? blockOf(boxes[0]) : null;
  if (!blk) {
    el.append(h('h2', null, '既存レイアウト'));
    el.append(h('p', 'note', '取り込んだレイアウトをクリックすると、その塊ごと選びます。⌘ドラッグで、別の塊と入れ替えます。'));
    return;
  }
  // 塊の中のボックスを全部選んだのと同じ欄を出し、取り込み元を書き添える
  if (boxes.length > 1) renderMulti(el);
  else {
    S.layer = 'main';
    S.keepPanel = null;
    try {
      renderProps();
    } finally {
      S.layer = 'block';
    }
  }
  const meta = el.querySelector('p.meta');
  const src = h('p', 'meta', `取り込み元：${blockFile(blk)}`);
  if (meta) meta.after(src);
  else el.prepend(src);
}

// ---------------------------------------------------------------- 背景の編集
// ボックスの背景だけを、中身のボックスの分割とは別に分ける。
// 背景は layout.yaml の background に、ボックスと同じ形の木（split / ratio / children、葉は { background: 背景 }）で書く

function hostBox() {
  return S.bgEdit ? findReal(S.bgEdit) : null;
}

function bgEditBtn(box) {
  const b = btn('背景を編集', () => enterBgHost(box));
  // テンプレートの中のボックスは、背景を分けられない（書き先が 1 つに決まらないため）
  if (box.src?.mode !== 'direct') {
    b.disabled = true;
    b.title = 'テンプレートの一部のボックスでは使えません';
  }
  return b;
}

// box の背景を開く（選択対象を「背景」にする）
async function enterBgHost(box) {
  if (box.src?.mode !== 'direct') {
    status('テンプレートの一部のボックスは、背景を分けられません。', true);
    return false;
  }
  const bg = (box.node || {}).background;
  S.layer = 'bg';
  S.bgEdit = box.path;
  setSel([`${box.path}/bg`]);
  // 1 つの背景（や背景なし）は、分けていない木（葉 1 つ）に書き直してから編集する。見た目は変わらない
  if (!isBgTree(bg)) await edit(box, 'background', bg == null ? {} : { background: plain(bg) });
  else await rebuild();
  status('背景を選んでいます。分割・統合・削除をすると、背景の枠を分けたり、まとめたり、消したりします。中身のボックスは変わりません。');
  return true;
}

// 開いている背景を閉じる。分けていない木（葉 1 つ）は、もとの 1 つの背景の書き方に戻す
async function leaveBgHost(nextLayer, nextSel) {
  const host = hostBox();
  S.bgEdit = null;
  S.layer = nextLayer;
  setSel(nextSel);
  if (host?.src) {
    const t = getJS(S.files[host.src.file].doc, [...host.src.path, 'background']);
    // 余白を付けた背景は、1 つの背景の書き方では書けないので、木のまま残す（戻すと余白が消えていた）
    if (isBgTree(t) && !t.split && !t.grid && t.padding == null) {
      const v = t.background == null || (typeof t.background === 'object' && !Object.keys(t.background).length) ? undefined : t.background;
      return edit(host, 'background', v);
    }
  }
  return rebuild();
}

// 背景の編集を終えて、主レイヤーに戻る
export async function exitBgEdit() {
  const hp = S.bgEdit;
  await leaveBgHost('main', hp ? [hp] : []);
  status('');
}

// 背景で、別のボックスをクリックしたとき：いまの背景を閉じ、そのボックスの背景を開いて、クリックした位置の枠を選ぶ
// 開くのは、クリックしたボックスか、その外側のうち、背景が付いているいちばん内側のボックス（bgOwnerOf）
export async function switchBgHost(box, pt) {
  box = bgOwnerOf(box);
  const path = box.path;
  if (box.src?.mode !== 'direct') return status('テンプレートの一部のボックスは、背景を分けられません。', true);
  if (S.bgEdit) await leaveBgHost('bg', []);
  const host = findReal(path);
  if (!host || !(await enterBgHost(host))) return;
  const hit = curSlide().boxes.filter((b) => isLeaf(b) && pt.x >= b.rect.x && pt.x <= b.rect.x + b.rect.w && pt.y >= b.rect.y && pt.y <= b.rect.y + b.rect.h);
  hit.sort((a, b) => b.depth - a.depth);
  if (hit[0]) select(hit[0].path);
}

export function renderBgProps(el) {
  const host = hostBox();
  el.append(h('h2', null, '背景を編集中'));
  el.append(h('p', 'note', 'このボックスの背景だけを分けています。中身のボックスの分割とは別です。上の「分割」「統合」「削除」を押すと、背景の枠を分けたり、まとめたり、消したりします。'));
  const done = h('div', 'actions');
  done.append(btn('背景の編集を終える', () => exitBgEdit()));
  el.append(done);
  if (!host) {
    el.append(h('p', 'note', 'プレビューでボックスをクリックすると、そのボックスの背景を選びます。'));
    return;
  }
  const boxes = (S.sel || []).map(findBox).filter(Boolean);
  const u = S.layout.unit;
  if (!boxes.length) {
    el.append(h('p', 'note', 'プレビューで背景の枠をクリックすると選択し、ここに設定が出ます。'));
    return;
  }
  if (boxes.length === 1) {
    const box = boxes[0];
    el.append(h('p', 'meta', `背景の枠　${fmt(box.rect.w)} × ${fmt(box.rect.h)} ${u}`));
    const fsSize = sizeFields(box);
    if (fsSize) el.append(fsSize);
  } else {
    const r = selectionRect();
    el.append(h('p', 'meta', `背景の枠 ${boxes.length} 個　${fmt(r.w)} × ${fmt(r.h)} ${u}`));
    const lca = commonAncestor(boxes);
    if (lca?.src) {
      const kids = curSlide().boxes.filter((b) => b.parent === lca.path);
      const all = kids.filter((k) => overlaps(k.rect, r)).length === kids.length;
      el.append(multiSizeFields(lca, r, all));
    }
  }
  // 背景は、選んだ枠の 1 つずつに同じ値を設定する（値は、いちばん上か左の枠のものを出す）
  const first = boxes[0];
  // 余白：その分だけ、背景を枠の内側に縮める
  const fsPad = fieldset(boxes.length > 1 ? '余白（選んだ枠の 1 つずつ）' : '余白');
  fsPad.append(paddingRow(first, first.node || {}, boxes));
  el.append(fsPad);
  const fsBg = fieldset(boxes.length > 1 ? '背景（選んだ枠の 1 つずつ）' : '背景');
  fsBg.append(...bgRows((first.node || {}).background, (v) => {
    const files = new Set();
    for (const b of boxes) {
      if (!b.src) continue;
      setProp(S.files[b.src.file].doc, b.src.path, 'background', v === undefined ? undefined : structuredClone(v));
      files.add(b.src.file);
    }
    for (const f of files) fileChanged(f);
  }, { rect: bgInner(first) }));
  el.append(fsBg);
}

// 背景の枠 b の、余白を除いた範囲（背景を敷く範囲）
function bgInner(b) {
  const p = parseBox(b.node?.padding, S.layout.unit);
  return { x: b.rect.x + p.l, y: b.rect.y + p.t, w: b.rect.w - p.l - p.r, h: b.rect.h - p.t - p.b };
}


// ---------------------------------------------------------------- 保存・書き出し

export async function save() {
  if (!S.source) return;
  if (S.source.memory) return saveToFolder();
  const dirty = Object.entries(S.files).filter(([, f]) => f.dirty);
  if (!dirty.length) return;
  try {
    for (const [name, f] of dirty) {
      await S.source.writeFile(name, f.text);
      f.dirty = false;
      S.saved = { ...(S.saved || {}), [name]: f.text };
    }
    $('#btn-save').disabled = true;
    status(S.source.writable ? '保存しました' : '見本はフォルダに保存できないため、ファイルをダウンロードしました');
  } catch (e) {
    status(`保存できません: ${e.message}`, true);
  }
}

// フォルダを選ばずに作ったプロジェクトの、最初の保存。保存先のフォルダを選び、メモリの中のファイル（足した画像も）を全部書く
async function saveToFolder() {
  const mem = S.source;
  let dst;
  try {
    dst = await FolderSource.pick();
  } catch (e) {
    if (e.name !== 'AbortError') status(e.message, true);
    return;
  }
  try {
    if ((await dst.exists('layout.yaml')) && !confirm(`${dst.name} にはすでに layout.yaml があります。上書きしますか？`)) return;
    for (const [path, data] of mem.files) if (!(path in S.files)) await dst.writeFile(path, data);
    for (const [name, f] of Object.entries(S.files)) {
      await dst.writeFile(name, f.text);
      f.dirty = false;
    }
    S.saved = Object.fromEntries(Object.entries(S.files).map(([k, f]) => [k, f.text]));
    S.source = dst; // 読み込んだ画像の表示（S.imageURLs）はそのまま使う
    IDB.set('lastFolder', dst.handle).catch(() => {});
    $('#project-name').textContent = dst.name;
    document.title = `${dst.name} — slide-creator`;
    $('#btn-save').disabled = true;
    status(`${dst.name} に保存しました`);
  } catch (e) {
    status(`保存できません: ${e.message}`, true);
  }
}

const blobToDataURL = (blob) =>
  new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = rej;
    r.readAsDataURL(blob);
  });

// 明るさ・コントラストと、トリミングの中の回転（切り抜きも）を画素に焼き込んだ画像（data URL）。PPTX に入れる画像に使う（透明度は PowerPoint の透明度で付けるので焼き込まない）。
// 画面に出している画像（TIFF・HEIC は変換済み）を元にする。JPEG は JPEG、ほかは PNG にする
async function bakedImageURL(src, e) {
  const g0 = S.graphs.get(src);
  const url = S.imageURLs.get(src) || (g0?.blob ? URL.createObjectURL(g0.blob) : await S.source.imageURL(g0?.fixed || src));
  const im = new Image();
  im.src = url;
  await im.decode();
  const cv = document.createElement('canvas');
  const [l, t, r, b] = e.spin ? e.crop : [0, 0, 1, 1];
  cv.width = Math.max(1, Math.round((r - l) * im.naturalWidth));
  cv.height = Math.max(1, Math.round((b - t) * im.naturalHeight));
  const g = cv.getContext('2d', { willReadFrequently: true });
  if (e.spin) drawSpun(g, im, e, cv.width, cv.height);
  else g.drawImage(im, 0, 0);
  if (e.adj && (e.adj.b || e.adj.c)) g.putImageData(applyLum(g.getImageData(0, 0, cv.width, cv.height), e.adj.b, e.adj.c), 0, 0);
  const jpg = /\.jpe?g$/i.test(src);
  return blobToDataURL(await new Promise((r) => cv.toBlob(r, jpg ? 'image/jpeg' : 'image/png', 0.95)));
}

export async function exportPPTX() {
  if (!S.layout) return;
  // 進み具合：文字の測定 0〜5%、画像の読み込み 5〜70%、ファイルの組み立て・圧縮 70〜100%
  const L = 'PPTX を書き出し中';
  const busy = $('#btn-export');
  busy.disabled = true;
  try {
    status('PPTX を作成中…');
    showLoad(0, '文字を測定中', L);
    const { underlines, textBgs } = await measureForPPTX();
    const nImg = S.layout.slides.reduce((n, s) => n + s.elements.filter((e) => e.type === 'image').length, 0);
    let nDone = 0;
    showLoad(0.05, nImg ? `画像 0/${nImg}` : '', L);
    const pres = await buildPPTX(window.PptxGenJS, S.layout, async (src, e) => {
      const g0 = S.graphs.get(src);
      const data = bakeKey(src, e)
        ? await bakedImageURL(src, e)
        : await blobToDataURL(g0?.blob || (await (CONV_RE.test(src) ? heicBlob(src) : S.source.readBlob(g0?.fixed || src))));
      nDone = Math.min(nImg, nDone + 1);
      showLoad(0.05 + 0.65 * (nImg ? nDone / nImg : 1), `画像 ${nDone}/${nImg}`, L);
      return { data };
    }, { underlines, textBgs });
    const blob = await finishPPTX(pres, window.JSZip, 'blob', (f, d) => showLoad(0.7 + 0.3 * f, d, L));
    const name = `${S.source.name}.pptx`;
    showLoad(1, '保存中', L);
    if (S.source.writable && !S.source.memory) {
      await S.source.writeFile(`out/${name}`, blob);
      status(`out/${name} に書き出しました`);
    } else {
      download(blob, name);
      status('ダウンロードしました');
    }
  } catch (e) {
    status(`PPTX を作れません: ${e.message}`, true);
  } finally {
    showLoad(null);
    busy.disabled = !S.layout;
  }
}

// PNG：スライドごとに 1 枚の画像（fig1.png, fig2.png …）。まわりの余白（スライドの背景だけの部分）は切り落とす。
// 解像度は 300 dpi（長い辺が 10000 画素を超えるときは、それに収まるまで下げる）。
// 作り方：スライドの HTML を SVG（foreignObject）に入れて canvas に描く。画像とウェブフォントは、SVG の中に data URL で埋め込む
// （SVG の画像は外のファイルを読めないため）。フォントは、スライドで使う文字を含む分だけ埋め込む
const PNG_DPI = 300;
const PNG_MAX = 10000;
export async function exportPNG() {
  if (!S.layout) return;
  const L = 'PNG を書き出し中';
  const busy = $('#btn-export');
  busy.disabled = true;
  try {
    const html = renderHTML(S.layout, { srcURL: (src) => S.imageURLs.get(src) || '' });
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const sections = [...doc.querySelectorAll('section.slide')];
    // 画像を data URL に（同じ画像は 1 回だけ読む）
    const imgs = [...doc.querySelectorAll('img')];
    const cache = new Map();
    let n = 0;
    for (const im of imgs) {
      const u = im.getAttribute('src') || '';
      if (u && !u.startsWith('data:')) {
        if (!cache.has(u)) cache.set(u, await fetch(u).then((r) => r.blob()).then(blobToDataURL).catch(() => ''));
        im.setAttribute('src', cache.get(u));
      }
      showLoad((0.4 * ++n) / Math.max(1, imgs.length), `画像 ${n}/${imgs.length}`, L);
    }
    showLoad(0.4, 'フォントを埋め込み中', L);
    const fontCSS = await inlineWebFonts(doc);
    const css = [...doc.querySelectorAll('style')].map((s) => s.textContent).join('\n');
    const unit = S.layout.unit;
    const cssPx = (v) => (v / PER_INCH[unit]) * 96; // CSS の px（1 インチ = 96px）
    const Wc = cssPx(S.layout.width);
    const Hc = cssPx(S.layout.height);
    let k = PNG_DPI / 96;
    k = Math.min(k, PNG_MAX / Math.max(Wc, Hc));
    const W = Math.round(Wc * k);
    const H = Math.round(Hc * k);
    const files = [];
    for (let i = 0; i < sections.length; i++) {
      showLoad(0.45 + (0.5 * i) / sections.length, `スライド ${i + 1}/${sections.length} を描画中`, L);
      const body = new XMLSerializer().serializeToString(sections[i]);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><foreignObject x="0" y="0" width="${W}" height="${H}"><div xmlns="http://www.w3.org/1999/xhtml" style="width:${Wc}px;height:${Hc}px;transform:scale(${k});transform-origin:0 0"><style>${fontCSS}\n${css}\nhtml,body{margin:0}</style>${body}</div></foreignObject></svg>`;
      const img = new Image();
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      await img.decode();
      await new Promise((r) => setTimeout(r, 50)); // 埋め込んだフォントで描き終えるのを待つ
      const cv = document.createElement('canvas');
      cv.width = W;
      cv.height = H;
      const g = cv.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, W, H);
      g.drawImage(img, 0, 0, W, H);
      const out = trimCanvas(cv);
      files.push([`fig${i + 1}.png`, await new Promise((r) => out.toBlob(r, 'image/png'))]);
    }
    showLoad(0.97, '保存中', L);
    if (S.source.writable && !S.source.memory) {
      for (const [name, blob] of files) await S.source.writeFile(`out/${name}`, blob);
      status(`out/ に ${files.map((f) => f[0]).join(', ')} を書き出しました`);
    } else {
      for (const [name, blob] of files) download(blob, name);
      status(`${files.map((f) => f[0]).join(', ')} をダウンロードしました`);
    }
  } catch (e) {
    status(`PNG を作れません: ${e.message}`, true);
  } finally {
    showLoad(null);
    busy.disabled = !S.layout;
  }
}

// まわりの余白（背景の白だけの行と列）を切り落とした canvas を返す。何も描いていなければそのまま
function trimCanvas(cv) {
  const { width: W, height: H } = cv;
  const d = cv.getContext('2d').getImageData(0, 0, W, H).data;
  const blank = (i) => d[i] > 250 && d[i + 1] > 250 && d[i + 2] > 250;
  let top = 0, bottom = H - 1, left = 0, right = W - 1;
  const rowBlank = (y) => { for (let x = 0; x < W; x++) if (!blank((y * W + x) * 4)) return false; return true; };
  const colBlank = (x) => { for (let y = top; y <= bottom; y++) if (!blank((y * W + x) * 4)) return false; return true; };
  while (top < H && rowBlank(top)) top++;
  if (top >= H) return cv;
  while (bottom > top && rowBlank(bottom)) bottom--;
  while (left < W && colBlank(left)) left++;
  while (right > left && colBlank(right)) right--;
  const out = document.createElement('canvas');
  out.width = right - left + 1;
  out.height = bottom - top + 1;
  out.getContext('2d').drawImage(cv, left, top, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

// スライドの HTML が読み込むウェブフォント（Google Fonts）を、使う文字を含む分だけ data URL の @font-face にする
async function inlineWebFonts(doc) {
  const text = doc.body.textContent || '';
  const codes = new Set([...text].map((c) => c.codePointAt(0)));
  const inRange = (ranges) => ranges.some(([a, b]) => [...codes].some((c) => c >= a && c <= b));
  const parts = [];
  for (const l of doc.querySelectorAll('link[rel=stylesheet]')) {
    const href = l.getAttribute('href');
    if (!href || !/^https:\/\/fonts\.googleapis\.com\//.test(href)) continue;
    const cssText = await fetch(href).then((r) => r.text()).catch(() => '');
    for (const face of cssText.match(/@font-face\s*{[^}]*}/g) || []) {
      const ur = face.match(/unicode-range:\s*([^;]+);/);
      const ranges = ur
        ? ur[1].split(',').map((t) => {
            const [a, b] = t.trim().replace(/^U\+/i, '').split('-');
            if (a.includes('?')) return [parseInt(a.replace(/\?/g, '0'), 16), parseInt(a.replace(/\?/g, 'F'), 16)];
            return [parseInt(a, 16), parseInt(b || a, 16)];
          })
        : [[0, 0x10ffff]];
      if (!inRange(ranges)) continue;
      const url = face.match(/url\(([^)]+)\)/)?.[1]?.replace(/["']/g, '');
      if (!url) continue;
      const data = await fetch(url).then((r) => r.blob()).then(blobToDataURL).catch(() => null);
      if (data) parts.push(face.replace(url, data));
    }
  }
  return parts.join('\n');
}

// 画像の線（<u img=…>）の位置と、文字の下地の大きさを、隠した画面に全部のスライドを描いて測る
// （画像の線は PPTX に画像として置き、下地はテキストボックスの大きさにする）
async function measureForPPTX() {
  const ul = hasImageUnderline(S.layout);
  const tb = hasTextBg(S.layout);
  if (!ul && !tb) return { underlines: [], textBgs: [] };
  const f = document.createElement('iframe');
  f.style.cssText = 'position:fixed;left:-30000px;top:0;width:3000px;height:2000px;border:0;visibility:hidden';
  document.body.append(f);
  try {
    await new Promise((res) => {
      f.onload = res;
      f.srcdoc = renderHTML(S.layout, { srcURL: (src) => S.imageURLs.get(src) || '', waitFonts: true });
    });
    await loadUsedFonts(f.contentDocument);
    return {
      underlines: ul ? measureUnderlines(f.contentDocument, S.layout.width) : [],
      textBgs: tb ? measureTextBgs(f.contentDocument, S.layout.width) : [],
    };
  } finally {
    f.remove();
  }
}

// PDF は、このページそのものを印刷して作る。印刷のあいだだけ、アプリの画面を隠してポスターだけを出し、
// 用紙をポスターの大きさ・余白 0 にする（余白が 0 なので、日付・題名・URL・ページ番号のヘッダーとフッターは入らない）。
// 画面の中の見えない枠（iframe）を印刷すると、Chrome が枠の用紙の指定を使わず、普通の用紙と余白で印刷し、
// ヘッダーとフッターを入れていた。新しいウィンドウを開く方法は、ポップアップとして止められることがある
// 印刷のための、ポスターだけの部分（#print-root）と、印刷のときだけ効く書き方を、このページに足す。片付ける関数を返す
function mountPrint() {
  const html = renderHTML(S.layout, { srcURL: (src) => S.imageURLs.get(src) || '', waitFonts: true });
  const src = new DOMParser().parseFromString(html, 'text/html');
  const posterCSS = [...src.querySelectorAll('style')].map((s) => s.textContent).join('\n');
  // 印刷のときだけ効かせる（画面のアプリの見た目は変えない）。アプリの「* { box-sizing: border-box }」などを打ち消す
  const style = document.createElement('style');
  style.id = 'print-css';
  style.textContent = `#print-root { display: none; }
@media print {
${posterCSS}
html, body { height: auto !important; display: block !important; background: #fff !important; margin: 0 !important; padding: 0 !important; }
body > *:not(#print-root) { display: none !important; }
#print-root { display: block !important; }
#print-root *:not(section.slide > div) { box-sizing: content-box; }
}`;
  // Google Fonts を使う文字があれば、その読み込みもこのページに足す
  const links = [...src.querySelectorAll('link[rel=stylesheet]')].map((l) => {
    const n = document.createElement('link');
    n.rel = 'stylesheet';
    n.href = l.href;
    n.dataset.print = '1';
    return n;
  });
  const root = document.createElement('div');
  root.id = 'print-root';
  root.innerHTML = src.body.innerHTML;
  document.head.append(style, ...links);
  document.body.append(root);
  const title = document.title;
  // PDF の名前の既定は、ページの題名になる
  document.title = String(S.source?.name || 'slide');
  S.printing = true;
  const cleanup = () => {
    root.remove();
    style.remove();
    for (const l of links) l.remove();
    document.title = title;
    S.printing = false;
  };
  return { root, links, cleanup };
}

// ブラウザの印刷（Ctrl+P・⌘P）で印刷するときも、アプリの画面ではなく、ポスターだけを余白 0 で印刷する
window.addEventListener('beforeprint', () => {
  if (S.printing || !S.layout) return;
  const { cleanup } = mountPrint();
  window.addEventListener('afterprint', cleanup, { once: true });
});

export async function exportPDF() {
  if (!S.layout) return;
  const { root, links, cleanup } = mountPrint();
  status('印刷画面で「PDFに保存」を選んでください');
  // 進み具合：フォント 0〜30%、画像 30〜100%（読み込み終えたら印刷画面を出す）
  const L = 'PDF を準備中';
  try {
    showLoad(0, 'フォントを読み込み中', L);
    // フォントと画像を読み込み終えてから印刷する（待たないと、日本語が別のフォントで PDF に入る）
    await Promise.all(links.map((l) => new Promise((r) => { l.onload = l.onerror = r; })));
    await loadUsedFonts(document);
    const imgs = [...root.querySelectorAll('img')];
    let done = imgs.filter((i) => i.complete).length;
    const tell = () => showLoad(0.3 + 0.7 * (imgs.length ? done / imgs.length : 1), `画像 ${done}/${imgs.length}`, L);
    tell();
    await Promise.all(imgs.map((i) => (i.complete ? null : new Promise((r) => { i.onload = i.onerror = () => { done++; tell(); r(); }; }))));
    showLoad(null);
    window.addEventListener('afterprint', cleanup, { once: true });
    window.print();
  } catch (e) {
    showLoad(null);
    cleanup();
    status(`PDF を作れません: ${e.message}`, true);
  }
}

// ---------------------------------------------------------------- 前回のフォルダ

export const IDB = {
  open: () =>
    new Promise((res, rej) => {
      const r = indexedDB.open('slide-creator', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }),
  async get(k) {
    const db = await this.open();
    return new Promise((res) => {
      const q = db.transaction('kv').objectStore('kv').get(k);
      q.onsuccess = () => res(q.result);
      q.onerror = () => res(null);
    });
  },
  async set(k, v) {
    const db = await this.open();
    db.transaction('kv', 'readwrite').objectStore('kv').put(v, k);
  },
};

export async function initReopen() {
  try {
    const handle = await IDB.get('lastFolder');
    if (!handle) return;
    const b = $('#btn-reopen');
    b.textContent = `前回のフォルダを開く（${handle.name}）`;
    b.hidden = false;
    b.onclick = async () => {
      if ((await handle.requestPermission({ mode: 'readwrite' })) === 'granted') openSource(new FolderSource(handle));
    };
  } catch {
    /* 使えない環境では出さない */
  }
}

