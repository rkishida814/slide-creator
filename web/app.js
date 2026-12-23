// slide-creator ブラウザ版
import { resolveDoc } from '../src/core/resolve.js';
import { layoutDoc, ARROW_DEFAULT, LINE_LABEL, alignDefault, hasBoxText } from '../src/core/layout.js';
import { lineSegs, segsPath, rotatePts, distToLine, ptsBounds } from '../src/core/linegeom.js';
import { renderHTML, loadUsedFonts, measureUnderlines, hasImageUnderline, measureTextBgs, hasTextBg, FONTS, JA_FONTS, DEFAULT_FONT, DEFAULT_FONT_JA, JA_CHARS, glowOf } from '../src/core/html.js';
import { richToHTML, paragraphs, bulletType, underlineHTML, paraSpaceOf, glowTag } from '../src/core/richtext.js';
import { buildPPTX, finishPPTX } from '../src/core/pptx.js';
import { PER_INCH, toUnit, convert, defaultPadding, imagePadding, parseBox, isBgTree, applyLum, ADJ_KEYS } from '../src/core/units.js';
import { isGraphSrc, renderGraphs, editGraph } from './graph.js';
// グラフはボックスの大きさで描くので、同じ YAML でもボックスごとに別の絵になる。画像の表（大きさ・URL）はボックスごとの鍵で引く
const graphKey = (src, path) => `${src}\u0000${path}`;
// 固定の PNG（graph_fixed）が、その画像（graph.yaml）から作ったものか。名前で見分ける
const fixedMatches = (fx, src) => {
  const base = String(src).replace(/\.ya?ml$/i, '');
  return fx === `${base}.fixed.png` || new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.fixed-\\d+\\.png$`).test(fx);
};
const LAYOUT_ENV = {
  imageKey: (src, path) => (isGraphSrc(src) ? graphKey(src, path) : src),
  // まだ描いていないグラフは、仮の大きさで置く
  imageSize: (k) => S.imageSizes.get(k) ?? (k.includes('\u0000') && !S.imageErrors.has(k) ? { w: 1000, h: 1000 } : null),
};
import { FolderSource, UrlSource, MemorySource, download } from './source.js';
import { parse, stringify, setProp, replaceNode, getJS, YAML } from './edit.js';
import { openCrop } from './crop.js';
import { importLayout, placeImported, joinPath, dirOf } from '../src/core/import.js';
import { VERSION } from './version.js';
import { sbStyle, SB_DEFAULT, sbNatXY, sbRelXY, metersPerPx, barPx } from '../src/core/scalebar.js';
import { tiffToPng } from './tiff.js';

const $ = (s) => document.querySelector(s);
const IMAGE_RE = /\.(png|jpe?g|gif|svg|webp|tiff?)$/i;
// Chrome が表示できないので、読み込むときに変換する画像（HEIC は JPEG に、TIFF は PNG に）
const CONV_RE = /\.(heic|heif|tiff?)$/i;
// 画像のあるボックスで、画像を見ながらトリミングする画面を開く
function openImageCrop(b) {
  if (isGraphSrc(b.node?.image)) return openGraphEdit(b);
  const el = curSlide().elements.find((x) => x.path === b.path && x.type === 'image');
  return cropDialog(b, b.node, el);
}
// プレビューの外（サポートパネルなど）を押したのが、直前のプレビューのクリックと同じ位置ですぐ後なら、ダブルクリックとして扱う
function dblFromLast(e) {
  const c = S.lastClick;
  if (!c || e.button !== 0) return false;
  if (Date.now() - c.t > 500 || Math.hypot(e.screenX - c.x, e.screenY - c.y) > 6) return false;
  S.lastClick = null;
  const b = c.path && findBox(c.path);
  if (!b || (b.node || {}).image == null || S.layer !== 'main') return false;
  e.preventDefault();
  e.stopPropagation();
  openImageCrop(b);
  return true;
}
document.addEventListener('mousedown', dblFromLast, true);
// マウスの位置が、書く欄の文字の上（文字の行の範囲）にあるか
function onGlyph(ed, e) {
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

// HEIC（iPhone の写真）。layout.yaml には HEIC のまま書く。ブラウザでは表示できないので、プレビューと書き出しのときだけメモリの中で JPEG に変える（フォルダには何も書かない）
const HEIC_RE = /\.(heic|heif)$/i;

const S = {
  typeQueue: [], // ボックスを合わせて描き直すあいだに打った文字
  fitPending: false,
  source: null,
  files: {}, // 'layout.yaml' / 'templates/x.yaml' → { text, doc, dirty }
  assets: [],
  layout: null,
  error: null,
  slideId: null,
  selected: null, // 1 つだけ選んでいるときの path
  lineKind: 'line', // 線の道具で引くもの（line 直線 / arrow 矢印 / curve 曲線）
  curveDraw: null, // 曲線を引いている途中：{ pts: クリックした点 }
  sel: [], // 選択中のボックスの path（複数のこともある）
  edgeMode: null, // 複数選択時の境界・外周ドラッグの動作（null: 外周はスライド・内側は隣で比率 / 'slide' / 'scale' / 'ratio' / 'margin'）
  zoom: 1,
  outline: true,
  imageSizes: new Map(),
  graphs: new Map(), // グラフの YAML の場所 → graph-app に描かせた画像 { blob, url, w, h, layout, want }
  graphMsg: '', // グラフを描くときの知らせ
  graphFailSig: null, // 描けなかったときのグラフの中身と大きさ（同じなら頼み直さない）
  imageURLs: new Map(),
  imageErrors: new Map(), // 読めなかった画像の場所 → 理由
  heicJpegs: new Map(), // HEIC の場所 → メモリの中で変えた JPEG
  layoutFiles: [], // 取り込めるレイアウト（サブフォルダの layout.yaml）
  importFor: null, // 「レイアウトを取り込む」の欄を開いているボックスの path
  overflow: [],
  view: null,
  bgEdit: null, // 背景を編集しているボックスの path（このあいだ、プレビューで選ぶのは背景の枠）
  layer: 'main', // 選択対象：main（主レイヤー）/ bg（背景）/ block（既存レイアウト）
  importSigs: null, // 取り込み元の layout.yaml の分割の形（既存レイアウトを見分ける）
  autoBlocks: new Map(), // 取り込み元と分割の形が同じボックスの path → 取り込み元
};

// ---------------------------------------------------------------- 読み込み

async function openSource(source) {
  if (anyDirty() && !confirm('保存していない変更があります。捨てて開きますか？')) return;
  S.opening = true;
  showLoad(0, '');
  try {
    status('読み込み中…');
    const files = {};
    const t0 = performance.now();
    files['layout.yaml'] = mkFile(await source.readText('layout.yaml'));
    for (const f of await source.list('templates', 0)) {
      if (/\.ya?ml$/.test(f)) files[f] = mkFile(await source.readText(f));
    }
    const tLayout = performance.now();
    S.source = source;
    S.files = files;
    S.saved = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, f.text]));
    if (source.memory) for (const f of Object.values(files)) f.dirty = true; // まだどのフォルダにも保存していない
    S.hist = [];
    S.histI = -1;
    pushHistory();
    S.assets = [];
    S.heics = [];
    S.importSigs = null;
    S.layoutFiles = [];
    S.imageSizes.clear();
    S.imageURLs.clear();
    S.heicJpegs.clear();
    S.graphs.clear();
    S.slideId = null;
    setSel([]);
    $('#project-name').textContent = source.name + (source.memory ? '（未保存）' : source.writable ? '' : '（見本）');
    document.title = `${source.name} — slide-creator`;
    $('#empty').hidden = true;
    $('#btn-export').disabled = false;
    await rebuild();
    const tRebuild = performance.now();
    console.info('[slide-creator] open:', { layoutMs: Math.round(tLayout - t0), rebuildMs: Math.round(tRebuild - tLayout), totalMs: Math.round(tRebuild - t0) });
    // フォルダ全体の再帰スキャン（サブフォルダ含む）は初回表示と I/O が競合しないよう、表示後に裏で走らせる
    source.list('').then((all) => {
      if (S.source !== source) return;
      const found = all.filter((f) => (IMAGE_RE.test(f) || isGraphSrc(f)) && !f.startsWith('out/'));
      S.assets = [...new Set([...found, ...S.assets])];
      S.heics = all.filter((f) => HEIC_RE.test(f) && !f.startsWith('out/'));
      S.layoutFiles = all.filter((f) => /\/layout\.ya?ml$/.test(f) && !/(^|\/)(out|templates)\//.test(f));
    }).catch(() => {});
    if (!S.error && !S.lastImageMsg && !S.graphBusy?.size) status('');
  } catch (e) {
    status(e.message, true);
  } finally {
    S.opening = false;
    showLoad(null);
  }
}

// フォルダを開いているあいだの進み具合（frac は 0〜1。null で消す）
// 進み具合の表示（フォルダを開く・書き出す）。label は「読み込み中」「PPTX を書き出し中」など
function showLoad(frac, detail, label = '読み込み中') {
  let el = $('#load-prog');
  if (frac == null) {
    if (el) el.hidden = true;
    return;
  }
  if (!el) {
    el = h('div', 'load-prog');
    el.id = 'load-prog';
    el.append(h('div', 'lp-text'), h('div', 'lp-bar'));
    el.lastChild.append(h('div', 'lp-fill'));
    document.body.append(el);
  }
  el.hidden = false;
  const pct = Math.round(Math.max(0, Math.min(1, frac)) * 100);
  el.querySelector('.lp-text').textContent = `${label} ${pct}%${detail ? `（${detail}）` : ''}`;
  el.querySelector('.lp-fill').style.width = `${pct}%`;
}

function mkFile(text) {
  return { text, doc: parse(text), dirty: false };
}

function anyDirty() {
  return Object.values(S.files).some((f) => f.dirty);
}

function collectImages(node, out) {
  if (!node || typeof node !== 'object') return;
  if (node.image != null) out.add(String(node.image));
  if (node.background?.image) out.add(String(node.background.image));
  if (isBgTree(node.background)) collectImages(node.background, out);
  if (node.icon) out.add(String(node.icon));
  // 文字の中の画像の線（<u img="…">）
  if (typeof node.text === 'string') for (const m of node.text.matchAll(/<u\s[^>]*img\s*=\s*(?:"([^"]*)"|([^\s>]+))/gi)) out.add(m[1] ?? m[2]);
  (node.children || []).forEach((c) => collectImages(c, out));
  (node.items || []).forEach((c) => collectImages(c, out));
}

async function loadImage(src) {
  if (isGraphSrc(src) || S.imageSizes.has(src)) return;
  try {
    const url = CONV_RE.test(src) ? URL.createObjectURL(await heicBlob(src)) : await S.source.imageURL(src);
    // decode() は画面が隠れていると終わらないことがあるので、onload で待つ
    const img = await new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = rej;
      im.src = url;
    });
    S.imageURLs.set(src, url);
    S.imageSizes.set(src, { w: img.naturalWidth, h: img.naturalHeight });
    S.imageErrors.delete(src);
  } catch (e) {
    S.imageSizes.set(src, null);
    S.imageErrors.set(src, e?.name === 'NotFoundError' ? 'フォルダにありません' : e?.message || 'ブラウザで表示できない形式か、壊れたファイルです');
  }
}

// グラフ（graph-app の YAML）を、置いたボックスの大きさで graph-app に描かせる。
// 倍率 graph_scale（graph-app の 1px をスライドの何 pt にするか。既定 0.25＝目盛の文字 24px が 6pt）は、どのグラフも同じ。
// 同じ列・行に並ぶグラフは、軸の線までの余白をそろえて描かせる（graph.js）
let graphJob = null;
function prepareGraphs(resolved) {
  const run = async () => {
    const lay = layoutDoc(resolved, LAYOUT_ENV);
    const fixedScale = Number(resolved.graph_scale) > 0 ? Number(resolved.graph_scale) : null;
    const pt = (v) => convert(v, lay.unit, 'pt');
    const before = JSON.stringify([...S.graphs].map(([k, v]) => [k, v.url]));
    const fixedEntries = [];
    const liveEntries = [];
    const errs = [];
    for (const sl of lay.slides) {
      for (const e of sl.elements) {
        // 前に描けなかったグラフ（missing）も、中身が変わっていれば頼み直す
        if ((e.type !== 'image' && e.type !== 'missing') || !isGraphSrc(e.src)) continue;
        const gnode = sl.boxes.find((b) => b.path === e.path)?.node || {};
        // 固定したグラフ（graph_fixed：保存した PNG）は、graph-app に描かせず、その PNG を使う
        // ただし、固定の PNG が今の画像のもの（<画像の名前>.fixed.png・.fixed-2.png …）でなければ使わない
        // （画像を替えたのに固定の印だけ残っていると、前のグラフを出し続けてしまうため）
        const fixedName = gnode.graph_fixed && fixedMatches(String(gnode.graph_fixed), e.src) ? String(gnode.graph_fixed) : null;
        const groupName = gnode.graph_group != null ? String(gnode.graph_group) : null;
        const fixedMargins = Array.isArray(gnode.graph_fixed_margins) && gnode.graph_fixed_margins.length === 4 ? gnode.graph_fixed_margins.map((v) => toUnit(v, lay.unit)) : null;
        const entry = { src: e.src, path: e.path, key: e.key || graphKey(e.src, e.path), slide: sl.id, c: e.cell || e.rect, align: e.align, valign: e.valign, groupName, fixedName, fixedMargins, plotH: gnode.plot_height != null ? toUnit(gnode.plot_height, lay.unit) : null, plotW: gnode.plot_width != null ? toUnit(gnode.plot_width, lay.unit) : null };
        if (fixedName) fixedEntries.push(entry);
        else liveEntries.push(entry);
      }
    }
    // 固定したグラフ（graph_fixed：保存した PNG）は、YAML を読まずに固定 PNG だけを並列で読み込む（すでに読込済みならディスク I/O なし）
    const fallbackEntries = [];
    const fixedTodo = S.opening ? fixedEntries.filter((it) => !S.imageSizes.has(it.fixedName)).length : 0;
    let fixedDone = 0;
    if (S.opening && fixedTodo) showLoad(0, `固定グラフ 0 / ${fixedTodo} 枚`);
    await Promise.all(fixedEntries.map(async (it) => {
      const fx = it.fixedName;
      const key = it.key;
      const prev = S.graphs.get(key);
      if (prev?.fixed === fx && prev.url && S.imageURLs.get(fx) === prev.url && S.imageSizes.get(fx)) {
        for (const k of [key, it.src]) {
          if (S.imageURLs.get(k) !== prev.url) S.imageURLs.set(k, prev.url);
          if (!S.imageSizes.get(k)) S.imageSizes.set(k, { w: prev.w, h: prev.h });
          S.imageErrors.delete(k);
        }
        return;
      }
      await loadImage(fx);
      if (S.opening && fixedTodo) {
        fixedDone++;
        showLoad(fixedDone / fixedTodo, `固定グラフ ${fixedDone} / ${fixedTodo} 枚`);
      }
      const sz = S.imageSizes.get(fx);
      if (sz) {
        const url = S.imageURLs.get(fx);
        for (const k of [key, it.src]) {
          S.graphs.set(k, { blob: null, url, w: sz.w, h: sz.h, want: null, fixed: fx });
          S.imageURLs.set(k, url);
          S.imageSizes.set(k, sz);
          S.imageErrors.delete(k);
        }
        return;
      }
      fallbackEntries.push(it);
    }));
    // 固定されていないグラフ（および固定 PNG が読めなかったグラフ）の YAML を並列で読む
    const items = [];
    await Promise.all([...liveEntries, ...fallbackEntries].map(async (it) => {
      let text = null;
      try {
        text = await S.source.readText(it.src);
      } catch {
        errs.push(it.fixedName ? `${it.fixedName}（固定したグラフの画像も YAML も読めません）` : `${it.src}（フォルダにありません）`);
        return;
      }
      let doc = null;
      try {
        doc = YAML.parse(text);
      } catch {
        errs.push(it.fixedName ? `${it.fixedName}（固定したグラフの画像も YAML も読めません）` : `${it.src}（YAML として読めません）`);
        return;
      }
      if (it.fixedName) errs.push(`${it.fixedName}（固定したグラフの画像を読めません。graph-app で描きます）`);
      items.push({ ...it, text, doc });
    }));
    if (!items.length) {
      S.graphGroupOf = new Map();
      S.graphMsg = errs.length ? `グラフを描けません：${errs.slice(0, 2).join('、')}` : '';
      return errs.length > 0 || JSON.stringify([...S.graphs].map(([k, v]) => [k, v.url])) !== before;
    }
    // そろえる組（ボックスの graph_group）。組の中だけで、倍率（文字・線の大きさ）と軸の位置をそろえる。
    //   書いていない … 自動：同じスライドで、ボックスの端（左・右・上・下）が同じグラフどうしを 1 つの組にする（つながったものも同じ組）
    //   none       … そろえない（このグラフだけの倍率で描く）
    //   ほかの名前 … 同じ名前のグラフどうしで 1 つの組
    // 固定済みグラフ（余白記録あり）も同じ組に含め、未固定グラフの軸位置合わせの基準として参照する（固定済み自体は描き直さない）
    const fixedRefs = fixedEntries.filter((it) => it.fixedMargins && !fallbackEntries.includes(it));
    const groupOf = graphGroups([...items, ...fixedRefs], pt);
    for (const it of [...items, ...fixedRefs]) it.group = groupOf.get(it);
    // 倍率（graph-app の 1px をスライドの何 pt にするか）：グラフの幅が、YAML の図の幅（fig-width）の px になるようにする。
    // こうすると、graph-app の数値（文字の大きさ・線の太さ・マーカーの大きさ）は、graph-app で 1 枚の画像にしたときと同じ意味になる。
    // 高さはボックスの形に合わせる。組の中では文字・線の大きさをそろえるため、倍率を 1 つにする（組の中の倍率の真ん中の値）
    const ks = new Map();
    for (const it of items) {
      const fw = graphFigWidth(it.doc);
      if (!ks.has(it.group)) ks.set(it.group, []);
      ks.get(it.group).push(pt(it.c.w) / fw);
    }
    const scales = new Map();
    for (const [g, arr] of ks) {
      const a = [...arr].sort((x, y) => x - y);
      scales.set(g, a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2);
    }
    for (const it of items) {
      const sc = fixedScale || scales.get(it.group);
      Object.assign(it, { x: pt(it.c.x) / sc, y: pt(it.c.y) / sc, w: pt(it.c.w) / sc, h: pt(it.c.h) / sc, ptPerPx: sc });
      if (it.plotH > 0) it.plotPx = pt(it.plotH) / sc; // 記録したプロットの高さ（graph-app の px）
      if (it.plotW > 0) it.plotWPx = pt(it.plotW) / sc; // 記録したプロットの幅（graph-app の px）
    }
    const fixedPeers = [];
    for (const it of fixedRefs) {
      const sc = fixedScale || scales.get(it.group);
      if (!(sc > 0)) continue;
      const [l, r, t, b] = it.fixedMargins;
      fixedPeers.push({
        group: it.group,
        slide: it.slide,
        x: pt(it.c.x) / sc,
        y: pt(it.c.y) / sc,
        w: pt(it.c.w) / sc,
        h: pt(it.c.h) / sc,
        natural: { l: pt(l) / sc, r: pt(r) / sc, t: pt(t) / sc, b: pt(b) / sc },
      });
    }
    S.graphGroupOf = new Map(items.map((it) => [it.path, it.group]));
    // 前と同じ中身・大きさで描けなかったときは、繰り返し頼まない（graph-app に届かないときなど）
    const sig = items.map((i) => `${i.key}\u0000${i.text}\u0000${Math.round(i.w)}x${Math.round(i.h)}`).join('\n');
    if (sig === S.graphFailSig) return JSON.stringify([...S.graphs].map(([k, v]) => [k, v.url])) !== before;
    // 描いているあいだ、そのボックスに動く点線の枠を付ける（反映を待っているのか、設定が効いていないのかを見分けられるように）
    const pathOf = new Map(items.map((it) => [it.key, it.path]));
    const { res, errors } = await renderGraphs(items, {
      fixedPeers,
      onBusy: (keys) => {
        S.graphBusy = new Set(keys.map((k) => pathOf.get(k)).filter(Boolean));
        markGraphBusy();
      },
    });
    errs.push(...errors);
    S.graphFailSig = errs.length ? sig : null;
    const tall = [];
    const shortPlot = [];
    const limitPlot = [];
    for (const it of items) {
      const r = res.get(it.key);
      // ボックスごとの鍵に加えて、YAML の場所でも引けるようにしておく（トリミング画面・画像の選択肢の縮小画像）
      for (const k of [it.key, it.src]) {
        if (!r) {
          S.graphs.delete(k);
          S.imageSizes.set(k, null);
          S.imageErrors.set(k, 'グラフを描けませんでした');
          continue;
        }
        S.graphs.set(k, { ...r, ptPerPx: it.ptPerPx });
        S.imageURLs.set(k, r.url);
        S.imageSizes.set(k, { w: r.w, h: r.h });
        S.imageErrors.delete(k);
      }
      if (!r) continue;
      const fn = it.src.split('/').pop();
      const toCm = (px) => round2((px * it.ptPerPx * 2.54) / 72);
      if (r.layout && r.layout.fh > r.want.h + 1) tall.push(fn);
      if (r.plotShort > 0.5) shortPlot.push(`${fn}（高さ −${toCm(r.plotShort)} cm）`);
      if (r.plotWShort > 0.5) shortPlot.push(`${fn}（幅 −${toCm(r.plotWShort)} cm）`);
      if (r.plotTall > 0.5) limitPlot.push(`${fn}（高さ ＋${toCm(r.plotTall)} cm）`);
      if (r.plotWWide > 0.5) limitPlot.push(`${fn}（幅 ＋${toCm(r.plotWWide)} cm）`);
    }
    S.graphMsg = errs.length ? `グラフを描けません：${errs.slice(0, 2).join('、')}`
      : shortPlot.length ? `プロットの大きさをボックスの中に入る限界までにとどめました（ボックスの大きさは変えないため）。足りない分：${shortPlot.join('、')}`
      : limitPlot.length ? `軸ラベルが図の端で切れない限界までで止めました（軸ラベルの位置や余白は変えないため）。縮めきれなかった分：${limitPlot.join('、')}`
      : tall.length ? `縦軸名がプロットより長く、ボックスに収めるために縮めたグラフがあります（軸がそろわないことがあります）：${tall.join('、')}` : '';
    return errs.length > 0 || JSON.stringify([...S.graphs].map(([k, v]) => [k, v.url])) !== before;
  };
  // 描いている途中に頼まれたら、終わってからもう一度だけ描く
  graphJob = (graphJob || Promise.resolve()).catch(() => {}).then(run);
  return graphJob;
}

// 描いている途中のグラフのボックス（S.graphBusy）に、動く点線の枠を付ける。プレビューを描き直したときも付け直す
function markGraphBusy() {
  const doc = $('#frame')?.contentDocument;
  if (!doc) return;
  const busy = S.graphBusy || new Set();
  for (const el of doc.querySelectorAll('[data-path].img, [data-path].missing')) el.classList.toggle('graph-busy', busy.has(el.dataset.path));
}

// グラフの組を決める（items：prepareGraphs のもの）。返すのは item → 組の名前（スライドの id を頭に付けたもの）
function graphGroups(items, pt) {
  const out = new Map();
  const auto = [];
  for (const it of items) {
    if (it.groupName === 'none') out.set(it, `${it.slide}\u0000none\u0000${it.path}`);
    else if (it.groupName) out.set(it, `${it.slide}\u0000g\u0000${it.groupName}`);
    else auto.push(it);
  }
  // 自動：同じ列（左端と右端がどちらも同じ）か、同じ段（上端と下端がどちらも同じ）のものをつなぐ（Union-Find）。
  // 片方の端だけが同じもの（幅の違うグラフの上端がそろっているなど）はつながない
  const par = auto.map((_, i) => i);
  const find = (i) => (par[i] === i ? i : (par[i] = find(par[i])));
  const edges = (it) => [it.c.x, it.c.x + it.c.w, it.c.y, it.c.y + it.c.h];
  const EPS = 0.02; // キャンバスの単位（cm など）
  for (let i = 0; i < auto.length; i++) {
    for (let j = i + 1; j < auto.length; j++) {
      if (auto[i].slide !== auto[j].slide) continue;
      const a = edges(auto[i]), b = edges(auto[j]);
      const same = (k) => Math.abs(a[k] - b[k]) < EPS;
      if ((same(0) && same(1)) || (same(2) && same(3))) par[find(i)] = find(j);
    }
  }
  auto.forEach((it, i) => out.set(it, `${it.slide}\u0000auto\u0000${find(i)}`));
  return out;
}

// YAML → 展開 → 配置計算 → 表示
// ボックスの配置と画像の並び。これが変わった書き込みでは、書いている途中でもプレビューを描き直す
function layoutSig() {
  const s = realSlide();
  if (!s) return '';
  const r = (x) => [x.x, x.y, x.w, x.h].map((v) => v.toFixed(2)).join(',');
  // 種類（空き→テキスト）だけが変わったときは、描き直さない（空きのボックスに書き始めたとき）
  return [...s.boxes.map((b) => `${b.path}:${r(b.rect)}`), ...s.elements.filter((e) => e.type !== 'text').map((e) => `${e.type}:${e.path}:${r(e.rect)}`)].join('|');
}

async function rebuild() {
  const sig0 = layoutSig();
  let notice = null;
  try {
    const templates = {};
    for (const [name, f] of Object.entries(S.files)) {
      if (name.startsWith('templates/')) templates[name.slice(10).replace(/\.ya?ml$/, '')] = f.doc.toJS();
    }
    const resolved = resolveDoc(S.files['layout.yaml'].doc.toJS() || {}, templates);
    const srcs = new Set();
    (resolved.slides || []).forEach((s) => {
      collectImages(s.root, srcs);
      (s.free || []).forEach((f) => collectImages(f, srcs));
      if (s.background?.image) srcs.add(String(s.background.image));
    });
    if (resolved.background?.image) srcs.add(String(resolved.background.image));
    const imgs = [...srcs].filter((x) => !isGraphSrc(x));
    if (S.opening) {
      // フォルダを開いているとき：読み終えた画像の数で、進み具合を出す
      const todo = imgs.filter((x) => !S.imageSizes.has(x));
      let done = 0;
      const tick = () => showLoad(todo.length ? done / todo.length : 1, todo.length ? `画像 ${done} / ${todo.length} 枚` : '');
      tick();
      await Promise.all(imgs.map((x) => loadImage(x).finally(() => {
        if (todo.includes(x)) {
          done++;
          tick();
        }
      })));
    } else await Promise.all(imgs.map(loadImage));
    // グラフ（graph-app の YAML）：ボックスの大きさを測ってから graph-app に描かせる。
    // すべて「図として固定」済みなら外部サーバーを待たないため、読み込み完了まで待ってから 1 回で表示する（400ms で仮表示しない）
    const hasUnfixedGraph = (node) => {
      if (!node || typeof node !== 'object') return false;
      if (node.image != null && isGraphSrc(node.image) && !(node.graph_fixed && fixedMatches(String(node.graph_fixed), node.image))) return true;
      return (node.children || []).some(hasUnfixedGraph) || (node.items || []).some(hasUnfixedGraph);
    };
    const graphSrcs = [...srcs].filter(isGraphSrc);
    if (graphSrcs.length) {
      const job = prepareGraphs(resolved);
      const anyLive = (resolved.slides || []).some((s) => hasUnfixedGraph(s.root) || (s.free || []).some(hasUnfixedGraph));
      if (!anyLive) {
        await job;
      } else {
        const quick = await Promise.race([job.then(() => true), new Promise((r) => setTimeout(() => r(false), 400))]);
        if (!quick) {
          notice = { msg: 'グラフを描いています…（graph-app をしばらく使っていなかったときは、サーバーが動き出すまで 1 分ほどかかります）', err: false };
          job.then((changed) => changed && rebuild());
        }
      }
    }
    // 使っている画像のうち読めないものがあれば、名前と理由を知らせる（同じ知らせは繰り返さない）
    const bad = [...srcs].filter((x) => !isGraphSrc(x) && S.imageSizes.get(x) === null).map((x) => `${x.split('/').pop()}（${S.imageErrors.get(x) || '理由は分かりません'}）`);
    const msg = (bad.length ? `読めない画像があります：${bad.slice(0, 3).join('、')}${bad.length > 3 ? ` ほか ${bad.length - 3} 枚` : ''}` : '') || S.graphMsg;
    if (msg && msg !== S.lastImageMsg) notice = { msg, err: true };
    S.lastImageMsg = msg;
    // 選択肢には、フォルダの画像に加えて layout.yaml で使っている画像も入れる（Web 上のフォルダは一覧できないため）
    for (const x of srcs) if (!S.assets.includes(x)) S.assets.push(x);
    S.layout = layoutDoc(resolved, LAYOUT_ENV);
    S.error = null;
  } catch (e) {
    S.error = e.message;
  }
  if (S.layout && !S.layout.slides.find((s) => s.id === S.slideId)) S.slideId = S.layout.slides[0]?.id || null;
  if (S.bgEdit && !realSlide()?.bgBoxes?.[S.bgEdit]) S.bgEdit = null;
  if (S.layer === 'block') refreshAutoBlocks();
  // 選んでいたボックスが無くなった（元に戻して、分けたボックスが 1 つに戻ったなど）ときは、残っている外側のボックスを選ぶ
  if ((S.sel || []).some((x) => !findBox(x))) {
    const near = (x) => {
      for (let p = x; p; p = p.includes('.') ? p.slice(0, p.lastIndexOf('.')) : '') if (findBox(p)) return p;
      return null;
    };
    const next = [...new Set((S.sel || []).map(near).filter(Boolean))];
    if (S.inline && next.length === 1 && next[0] !== S.inline.path && near(S.inline.path) === next[0]) S.inline.path = next[0];
    setSel(next.length === 1 && isLeaf(findBox(next[0])) ? next : []);
  }
  if (S.error) status(S.error, true);
  else if (notice) status(notice.msg, notice.err);
  else status('');
  renderSlideTabs();
  // プレビューに直接書いている途中の書き込み。描き直すと書く欄が作り直されるので、描き直さない（書き終えたときに描き直す）。
  // ただし、ほかの書き込み（余白のボックスを作るなど）と重なってボックスの配置が変わったときは描き直す
  const skip = S.skipPreview && layoutSig() === sig0;
  S.skipPreview = false;
  if (skip) syncSupport();
  else renderPreview();
  renderProps();
  $('#btn-save').disabled = !anyDirty();
}

// ---------------------------------------------------------------- 表示

function realSlide() {
  return S.layout?.slides.find((s) => s.id === S.slideId) || null;
}

// いま選べる枠の一覧を持つスライド。背景の編集中は、そのボックスの背景を分けた枠だけを選べる
function curSlide() {
  const s = realSlide();
  if (!s || S.layer !== 'bg') return s;
  return { ...s, boxes: (S.bgEdit && s.bgBoxes?.[S.bgEdit]) || [] };
}

function findBox(path) {
  const s = curSlide();
  return s?.boxes.find((b) => b.path === path) || null;
}

function renderSlideTabs() {
  const el = $('#slide-tabs');
  el.innerHTML = '';
  const slides = S.layout?.slides || [];
  if (!slides.length) return;
  const sel = selectEl([...slides.map((s, i) => [s.id, `${i + 1}ページ`]), ['__add', '＋ 新しいページを追加'], ['__dup', '＋ このページを複製して追加'], ...(slides.length > 1 ? [['__del', '－ このページを削除']] : [])], S.slideId, (v) => {
    if (v === '__add' || v === '__dup' || v === '__del') {
      sel.value = S.slideId;
      return v === '__del' ? deleteSlide() : addSlide(v === '__dup');
    }
    S.slideId = v;
    S.bgEdit = null;
    if (S.layer === 'block') refreshAutoBlocks();
    setSel([]);
    setZoom(1);
    renderPreview();
    renderProps();
  });
  sel.className = 'page-select';
  el.append(sel);
}

// ページを足す（dup：いまのページを複製する。でなければ、何も無いページ）。いまのページのすぐ後ろに入れて、そのページを開く
function addSlide(dup) {
  const doc = S.files['layout.yaml']?.doc;
  const list = getJS(doc, ['slides']);
  if (!Array.isArray(list)) return status('layout.yaml に slides がありません', true);
  const ids = new Set(list.map((x) => String(x?.id)));
  let n = list.length + 1;
  while (ids.has(`s${n}`)) n++;
  const id = `s${n}`;
  const i = list.findIndex((x) => String(x?.id) === S.slideId);
  const at = i < 0 ? list.length : i + 1;
  const src = i >= 0 ? JSON.parse(JSON.stringify(list[i])) : null;
  const slide = dup && src ? { ...src, id } : { id, root: {} };
  doc.getIn(['slides']).items.splice(at, 0, doc.createNode(slide));
  S.slideId = id;
  setSel([]);
  return fileChanged('layout.yaml').then(() => status(`${at + 1}ページ目に${dup ? 'このページの複製' : '新しいページ'}を追加しました（⌘Z で戻せます）`));
}

// いまのページを消す（1 ページしか無いときは消さない）。消したら、すぐ前のページ（先頭なら次のページ）を開く
function deleteSlide() {
  const doc = S.files['layout.yaml']?.doc;
  const list = getJS(doc, ['slides']);
  if (!Array.isArray(list)) return status('layout.yaml に slides がありません', true);
  if (list.length <= 1) return status('ページが 1 つしか無いので削除できません', true);
  const i = list.findIndex((x) => String(x?.id) === S.slideId);
  if (i < 0) return status('このページは layout.yaml の slides に無いので削除できません', true);
  if (!confirm(`${i + 1}ページ目を削除しますか？（⌘Z で戻せます）`)) return;
  doc.getIn(['slides']).items.splice(i, 1);
  S.slideId = String(list[i > 0 ? i - 1 : 1]?.id);
  setSel([]);
  return fileChanged('layout.yaml').then(() => status(`${i + 1}ページ目を削除しました（⌘Z で戻せます）`));
}

const FRAME_CSS = `
.graph-busy::after { content: ''; position: absolute; inset: 0; pointer-events: none; z-index: 5;
  background: linear-gradient(90deg, #1a73e8 50%, transparent 0) repeat-x, linear-gradient(90deg, #1a73e8 50%, transparent 0) repeat-x,
    linear-gradient(0deg, #1a73e8 50%, transparent 0) repeat-y, linear-gradient(0deg, #1a73e8 50%, transparent 0) repeat-y;
  background-size: 12px 2px, 12px 2px, 2px 12px, 2px 12px;
  background-position: 0 0, 0 100%, 0 0, 100% 0;
  animation: graph-busy .5s linear infinite; }
@keyframes graph-busy { to { background-position: 12px 0, -12px 100%, 0 -12px, 100% 12px; } }
html { background: #dfe3e8; }
.ied { outline: none; cursor: text; }
.txt { cursor: default; }
body.hov-edge, body.hov-edge * { cursor: move !important; }
body.hov-text, body.hov-text * { cursor: text !important; }
body.tool-on, body.tool-on * { cursor: crosshair !important; caret-color: transparent !important; }
body.bgedit .txt, body.bgedit .img:not(.bg) { opacity: .25; }
body { background: transparent !important; overflow: auto; margin: 0; }
.zoom-space { position: absolute; left: 0; top: 0; pointer-events: none; }
section.slide { position: absolute; left: 0; top: 0; box-shadow: 0 1px 6px rgba(0,0,0,.25); }
.sel, .drop, .hov, .grab { position: absolute; pointer-events: none; display: none; }
.hov { z-index: 9; }
.sel { z-index: 10; }
.grpsel { position: absolute; pointer-events: none; display: none; z-index: 9; }
.rotk { position: absolute; pointer-events: none; display: none; z-index: 13; }
.rotk-bar { position: absolute; left: 50%; background: rgba(37, 99, 235, .8); transform: translateX(-50%); }
.rotk-knob { position: absolute; left: 50%; transform: translateX(-50%); border-radius: 50%; background: #fff; border-style: solid; border-color: #2563eb; pointer-events: auto; cursor: grab; }
.drop { z-index: 11; }
.grab { z-index: 12; }
.rsz { position: absolute; display: none; z-index: 13; background: #fff; border-style: solid; border-color: #2563eb; box-sizing: border-box; cursor: nwse-resize; }
`;

function renderPreview() {
  const frame = $('#frame');
  const slide = curSlide();
  if (!slide) {
    frame.srcdoc = '';
    return;
  }
  const html = renderHTML(S.layout, {
    slides: [slide.id],
    outline: S.outline || S.layer !== 'main',
    outlineBoxes: S.layer === 'bg' ? curSlide().boxes : S.layer === 'block' ? blockRoots() : undefined,
    srcURL: (src) => S.imageURLs.get(src) || '',
  }).replace('</style>', `${FRAME_CSS}${keepViewCSS(frame)}</style>`).replace('</body>', `${keepScrollJS()}</body>`);
  // プレビューに直接書いていたら、カーソルの位置を覚えておき、描き直したあとに戻す
  if (S.inline) {
    const ed = S.inline.ed;
    // カーソルが上付き・下付きの中にあったかも覚える（描き直したあと、文字数だけで戻すと、外にいたのに中に戻ることがある）
    S.inlineRestore = { path: S.inline.path, pos: offsetsIn(ed), focus: ed.ownerDocument.activeElement === ed, inScript: caretInScript(ed) };
    S.support?.ctl.detach();
    S.inline = null;
  }
  // プレビューを描き直すあいだ、キー操作（⌘Z など）がどこにも届かなくならないように、プレビューにあったカーソルをアプリに戻す
  // （プレビューに直接書いていたときは外さない。描き直したあと、書く欄にカーソルを戻す）
  if (document.activeElement === frame && !S.inlineRestore?.focus) {
    frame.blur();
    window.focus();
  }
  showShield(frame);
  // 新しいプレビューは、見えない 2 枚目の枠で作り、画像まで読み込み終わってから今の枠と差し替える。
  // （同じ枠で作り直すと、読み込み途中の一瞬、画像や選んだ枠の線が消えた状態が映り、操作のたびにちらつく）
  S.nextFrame?.remove();
  const next = document.createElement('iframe');
  next.title = frame.title;
  next.className = 'frame-next';
  S.nextFrame = next;
  next.onload = async () => {
    const d = next.contentDocument;
    const imgs = d ? [...d.images] : [];
    await Promise.race([Promise.all(imgs.map((i) => i.decode().catch(() => {}))), new Promise((r) => setTimeout(r, 1500))]);
    if (S.nextFrame !== next) return; // その間に、もっと新しい描き直しが始まった
    S.nextFrame = null;
    const old = $('#frame');
    if (old && old !== next) old.remove();
    next.className = '';
    next.id = 'frame';
    setupFrame();
  };
  next.srcdoc = html;
  frame.after(next);
}

// 描き直したプレビューを、最初に映る瞬間から、描き直す前と同じ拡大・位置・スクロールで出す。
// （付けないと、読み込み終わって setupFrame・applyView が付けるまでの一瞬、拡大なし・左上寄せで映り、
// 矢印キーで動かすたびに画面がちらつく）
function keepViewCSS(frame) {
  const v = S.view;
  if (!v) return '';
  const sp = frame.contentDocument?.querySelector('.zoom-space');
  const w = sp ? sp.offsetWidth : 0;
  const hh = sp ? sp.offsetHeight : 0;
  return `\nsection.slide { transform-origin: 0 0; transform: translate(${v.offX}px, ${v.offY}px) scale(${v.s}); }\nbody { min-width: ${w}px; min-height: ${hh}px; }\n`;
}
function keepScrollJS() {
  const x = S.scroll?.x || 0;
  const y = S.scroll?.y || 0;
  return x || y ? `<script>scrollTo(${x}, ${y})</script>` : '';
}

// プレビューを作り直しているあいだのクリックは、どこにも届かずに捨てられる。
// ダブルクリックの 2 回目がそこに当たっても受けられるように、透明な覆いを置く（作り直したら外す）
let shieldTimer = null;
function showShield(frame) {
  let sh = $('#frame-shield');
  if (!sh) {
    sh = h('div');
    sh.id = 'frame-shield';
    Object.assign(sh.style, { position: 'fixed', zIndex: 40, background: 'transparent' });
    sh.addEventListener('mousedown', (e) => {
      e.preventDefault();
      if (dblFromLast(e)) hideShield();
    });
    document.body.append(sh);
  }
  const r = frame.getBoundingClientRect();
  Object.assign(sh.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, display: 'block' });
  clearTimeout(shieldTimer);
  shieldTimer = setTimeout(hideShield, 3000);
}
function hideShield() {
  clearTimeout(shieldTimer);
  const sh = $('#frame-shield');
  if (sh) sh.style.display = 'none';
}

// 選択。1 つならその枠の設定、2 つ以上なら比率と背景を出す
function setSel(paths) {
  if (S.inline && !(paths.length === 1 && paths[0] === S.inline.path)) finishInline();
  S.sel = paths;
  S.selected = paths.length === 1 ? paths[0] : null;
  if (S.importFor && S.importFor !== S.selected) S.importFor = null;
}

function select(path) {
  if (path) S.sbSel = [];
  setSel(path ? [path] : []);
  applyView();
  renderProps();
}

function setZoom(z) {
  S.zoom = z;
  $('#zoom').value = String(Math.round(z * 100));
  $('#zoom-val').textContent = `${Math.round(z * 100)}%`;
}

function setupFrame() {
  hideShield();
  markGraphBusy();
  const frame = $('#frame');
  const doc = frame.contentDocument;
  const sec = doc?.querySelector('section.slide');
  if (!sec) return;
  sec.style.transform = 'none';
  doc.body.classList.toggle('bgedit', S.layer === 'bg');
  if (S.tool) doc.body.style.cursor = 'crosshair';
  doc.body.classList.toggle('tool-on', !!S.tool);
  S.ppu = sec.getBoundingClientRect().width / S.layout.width; // キャンバスの単位あたりの px
  for (const cls of ['hov', 'sel', 'grpsel', 'drop', 'grab', 'rsz', 'rotk']) {
    const d = doc.createElement('div');
    d.className = cls;
    sec.append(d);
  }
  // 拡大したときにスクロールできる広さを作る
  const space = doc.createElement('div');
  space.className = 'zoom-space';
  doc.body.append(space);
  // 書き換えて描き直しても、見ていた位置を保つ
  doc.defaultView.addEventListener('scroll', () => {
    S.scroll = { x: doc.defaultView.scrollX, y: doc.defaultView.scrollY };
    positionSupport();
    positionAlignBar();
  });
  // クリックで 1 つ選ぶ。ドラッグで、長方形になるように複数選ぶ。
  // ⌘（cmd。Windows では Ctrl）を押しながらドラッグすると、離した先のボックスと中身を入れ替える
  let drag = null;
  let dragged = false;
  let downInEd = false; // 書いている文字の中で押した（文字をドラッグで選んでいる）
  installSbEdit(doc);
  doc.addEventListener('mousedown', (e) => {
    downInEd = false;
    // 設定欄の入力欄にカーソルが残っていると、⌘Z がその欄の「元に戻す」になり、ボックスの操作が戻らない。プレビューを押したら外す
    const ae = document.activeElement;
    if (ae && ae !== document.body && ae !== frame) {
      // 欄を離れたときの書き込みは、このクリックが終わってから（mouseup の後）にする
      S.holdCommit = true;
      S.heldCommits = S.heldCommits || [];
      clearTimeout(S.holdTimer);
      S.holdTimer = setTimeout(flushHeldCommits, 1500);
      ae.blur();
    }
    if (e.button !== 0) return;
    // 右下のつまみ：拡大・縮小。つまみは選んだ範囲の右下の角（分割の境界の上）にあるので、境界より先に調べる
    if (e.target.classList?.contains('rsz')) {
      e.preventDefault();
      const r0 = selectionViewRect();
      const kind = resizeKind();
      if (!r0 || !kind) return;
      const d0 = { resize: { kind, r0, plans: null }, p0: canvasPoint(e), x: e.clientX, y: e.clientY, moving: false };
      drag = d0;
      if (kind === 'split') {
        const mk = () => (d0.resize.plans = { cols: resizePlan(S.sel, 'cols'), rows: resizePlan(S.sel, 'rows') });
        mk();
        // 広げられる空きが入れ子の中にあるときは、同じ向きの分割をまとめてから計り直す
        if (!(d0.resize.plans.cols?.fmax > 1) || !(d0.resize.plans.rows?.fmax > 1)) {
          d0.resize.pending = true;
          S.carryDrag = d0;
          const dirs = ['cols', 'rows'].filter((k) => !(d0.resize.plans[k]?.fmax > 1));
          flattenForSel(S.sel, dirs).then((ns) => {
            if (ns) {
              d0.resize.r0 = selectionViewRect() || d0.resize.r0;
              mk();
            }
            d0.resize.pending = false;
          });
        }
      }
      return;
    }
    // 分割の境界（並びのいちばん下・右の縁も）の上で押したら、境界を動かす。
    // 書いているボックスの縁でも動かせるよう、文字の選択より先に調べる（矢印のカーソルが出ているのに動かない、を無くす）
    if (!S.tool) {
      const edge0 = splitEdgeAt(e);
      if (edge0) {
        e.preventDefault();
        drag = { edge: edge0, edges: linkedEdges(edge0), x: e.clientX, y: e.clientY, moving: false };
        return;
      }
    }
    // テキストボックスの縁：書いている途中でも書くのをやめて、ボックスを選ぶ・動かす（下のふつうのボックスの操作へ）
    const fb = !S.tool && S.layer === 'main' ? pickAt(e) : null;
    const edgeHit = fb && onFreeEdge(fb, e);
    if (edgeHit && edFocused() && S.inline?.path === fb.path) S.inline.ed.blur();
    // テキストボックスの内側（縁でない所）：押した位置に文字のカーソルを出す（選んでいなくても 1 回で。⌘ を押していれば複数選び）
    if (fb && !edgeHit && isFreeText(fb) && !(e.metaKey || e.ctrlKey || e.shiftKey) && !(edFocused() && S.inline?.path === fb.path)) {
      e.preventDefault();
      if (S.selected !== fb.path || (S.sel || []).length !== 1) select(fb.path);
      startInline({ point: { x: e.clientX, y: e.clientY } });
      downInEd = true;
      return;
    }
    // カーソルを出して書いているときに、その文字の中を押したら、ふつうの文字の選択（ドラッグで範囲を選ぶ）にする。
    // 選んだだけ（カーソルを出していない）のときは、ボックスの操作（動かす・選ぶ）にする
    if (!edgeHit && S.inline && S.inline.ed.contains(e.target) && edFocused()) {
      downInEd = true;
      return;
    }
    // 書いているボックスの、文字の外（余白など）を押しても、書くのをやめない（別のボックスを選ぶまで書き続ける）
    if (!edgeHit && edFocused() && S.layer === 'main' && pickAt(e)?.path === S.inline.path) {
      e.preventDefault();
      downInEd = true;
      return;
    }
    // テキストボックス・矢印を置く道具を選んでいるときは、ドラッグした範囲（向き）に置く
    if (S.tool && S.layer === 'main') {
      e.preventDefault();
      // 曲線：クリックするたびに点を足す。ダブルクリックで確定
      if (S.tool === 'arrow' && S.lineKind === 'curve') return curveClick(canvasPoint(e), e.shiftKey, e.detail >= 2);
      drag = { draw: S.tool, p0: canvasPoint(e), x: e.clientX, y: e.clientY, moving: false };
      if (S.tool === 'line') {
        drag.box = lineTarget(e);
        drag.p0 = snapToEdges(drag.p0);
      }
      return;
    }
    // テキストボックスの T 字のつまみ：ドラッグで、ボックスの真ん中を中心に回す
    if (e.target.classList?.contains('rotk-knob')) {
      const bx = S.selected ? findBox(S.selected) : null;
      if (bx) {
        e.preventDefault();
        const C = { x: bx.rect.x + bx.rect.w / 2, y: bx.rect.y + bx.rect.h / 2 };
        const p = canvasPoint(e);
        drag = { spin: { box: bx, C, a0: Math.atan2(p.y - C.y, p.x - C.x), rot0: bx.rotate || 0, deg: bx.rotate || 0 }, x: e.clientX, y: e.clientY, moving: false };
        doc.body.style.cursor = 'grabbing';
        return;
      }
    }
    // 選んだ線の上の丸いつまみ：ドラッグで回す
    const rot = rotHandleAt(e);
    if (rot) {
      e.preventDefault();
      drag = { rotate: rot, x: e.clientX, y: e.clientY, moving: false };
      doc.body.style.cursor = 'grabbing';
      return;
    }
    // 分割の境界の上で押したら、境界を動かす
    const edge = splitEdgeAt(e);
    if (edge) {
      e.preventDefault();
      drag = { edge, edges: linkedEdges(edge), x: e.clientX, y: e.clientY, moving: false };
      return;
    }
    // 背景では、いま開いている背景の枠だけをドラッグで選ぶ（別のボックスはクリックで開く）
    const b = S.layer === 'bg' ? leafAt(e) : pickAt(e);
    if (!b) return;
    e.preventDefault();
    drag = { box: b, x: e.clientX, y: e.clientY, moving: false, swap: e.metaKey || e.ctrlKey };
    // 自由な位置の要素は、ドラッグで動かす（選んだ矢印の端なら、その端だけ）
    if (b.free && !drag.swap) {
      drag.p0 = canvasPoint(e);
      drag.free = { end: b.kind === 'arrow' && S.selected === b.path ? vertexAt(b, drag.p0) : null };
    }
    // 選んでいるボックス（分割の中）を押したまま少し待ってからドラッグすると、空きのある範囲で左右か上下に動かす
    if (S.layer === 'main' && !drag.swap && !b.free && (S.sel || []).some((x) => x === b.path || within(b, findBox(x) || { path: '\0' }))) {
      const d0 = drag;
      d0.p0 = canvasPoint(e);
      d0.slideArm = setTimeout(async () => {
        if (drag !== d0 || d0.moving) return;
        d0.slide = { plans: {} };
        grabOn(d0);

        // 選んだボックス全体を、つかんだ印で囲む
        const bs = (S.sel || []).map(findBox).filter(Boolean);
        if (bs.length > 1) {
          const x0 = Math.min(...bs.map((q) => q.rect.x));
          const y0 = Math.min(...bs.map((q) => q.rect.y));
          const x1 = Math.max(...bs.map((q) => q.rect.x + q.rect.w));
          const y1 = Math.max(...bs.map((q) => q.rect.y + q.rect.h));
          showGrab({ rect: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } });
        }
      }, 250);
    }
    // 複数選んだ行（横いっぱい）の中から ⌘ドラッグを始めたら、行ごと入れ替える
    if (S.layer !== 'block' && drag.swap && !b.free && (S.sel || []).length > 1 && S.sel.includes(b.path)) drag.row = rowSwapPlan();
    // 動かす・入れ替えるボックスは、押したまま少し待つか動かし始めたら、つかんだことを色で示す
    if ((drag.free && drag.free.end == null) || (drag.swap && !drag.row)) {
      drag.p0 ||= canvasPoint(e);
      // グループ：どのボックスをつかんでも、グループ全体が動く（PowerPoint と同じ）。
      // ⌥ を押しながら子をつかんだときだけ、その子を、親の左上を通る十字のレールの上で動かす
      if (drag.free && isFreeText(b)) {
        const par = groupParentOf(b);
        // 等間隔モードの並びに入っている子は、グループ全体ではなく、間隔をそろえたまま並びを広げる・縮める
        if (par && !e.altKey && !evenPlanOf(b)) {
          drag.groupRoot = par;
          drag.kids = [par, ...groupChildrenOf(par).filter((x) => x.path !== b.path)];
        } else {
          if (par) drag.rail = { x: par.rect.x, y: par.rect.y };
          drag.kids = groupChildrenOf(b);
          drag.even = evenPlanOf(b);
        }
      }
      const d0 = drag;
      d0.hold = setTimeout(() => drag === d0 && grabOn(d0), 200);
    }
  });
  // つかんだ印：ボックスをオレンジの線で囲み、カーソルを変える
  const grabOn = (d) => {
    clearTimeout(d.hold);
    if (d.grabbed) return;
    d.grabbed = true;
    showGrab(d.box);
    if (d.rail) showGhost(railGuides(d.rail));
    doc.body.style.cursor = d.swap ? 'grabbing' : 'move';
  };
  // 入れ子の分割をまとめるとプレビューが作り直される。そのときドラッグの途中なら、同じドラッグを続ける
  if (S.carryDrag) {
    drag = S.carryDrag;
    drag.box = findBox(S.sel?.[0]) || drag.box;
    if (drag.slide) {
      const r = selectionRect();
      if (r) showGrab({ rect: r });
      doc.body.style.cursor = 'move';
    }
  }
  doc.addEventListener('mousemove', (e) => {
    // ボタンをプレビューの外（ウィンドウの外など）で離すと mouseup が届かない。動きの中でボタンが離れていたら、そこでドラッグを終える
    if (drag && e.buttons === 0) return onUp(drag.last || e);
    if (drag) drag.last = e;
    if (!drag) {
      // 曲線を引いている途中：置いた点と、マウスの位置までの曲線を仮に描く
      if (S.curveDraw) {
        showGhost({ pts: [...S.curveDraw.pts, curvePoint(canvasPoint(e), e.shiftKey)], curve: true });
        return hover(null);
      }
      // 線で分割：マウスの下のボックスに、分ける位置の赤いガイド（横と縦）を出す
      if (S.tool === 'line') {
        const b = lineTarget(e);
        const p = snapToEdges(canvasPoint(e));
        showGhost(b ? { guides: [{ ...lineGuide(b, p, 'rows'), dash: true }, { ...lineGuide(b, p, 'cols'), dash: true }] } : null);
        return hover(null);
      }
      if (!S.tool) {
        if (rotHandleAt(e)) {
          doc.body.style.cursor = 'grab';
          return hover(null);
        }
        const ed = splitEdgeAt(e);
        doc.body.style.cursor = ed ? (ed.dir === 'rows' ? 'row-resize' : 'col-resize') : '';
        if (ed) return hover(null);
      }
      const hb = S.layer === 'bg' ? bgHoverAt(e) : pickAt(e);
      if (!S.tool && S.layer === 'main' && hb && hb.free && hb.kind === 'arrow') {
        const vi = (S.sel || []).length === 1 && S.selected === hb.path ? vertexAt(hb, canvasPoint(e)) : null;
        doc.body.style.cursor = vi != null ? lineEndCursor(hb, vi) : 'move';
      }
      // テキストボックス：縁は移動の矢印、内側は文字のカーソル
      const ft = !S.tool && S.layer === 'main' && isFreeText(hb);
      const edgeH = ft && onFreeEdge(hb, e);
      doc.body.classList.toggle('hov-edge', !!edgeH);
      doc.body.classList.toggle('hov-text', !!ft && !edgeH);
      return hover(hb);
    }
    if (drag.edge) {
      if (!drag.moving && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) <= 2) return;
      drag.moving = true;
      const p = canvasPoint(e);
      const dd = edgeDelta(drag.edges, drag.edge.dir === 'rows' ? p.y : p.x);
      return showGhost({ guides: drag.edges.map((x) => edgeGuide(x, x.at + dd)) });
    }
    if (drag.draw === 'line') {
      const p = canvasPoint(e);
      const dir = lineDir(drag.p0, p);
      drag.moving = !!dir;
      return showGhost(dir ? { guides: lineBoxes(drag.box, drag.p0, p, dir).map((b) => lineGuide(b, drag.p0, dir)) } : null);
    }
    // テキストボックスを回す：真ん中から見たマウスの向きの変わった分だけ回す（Shift で 15° ずつ）
    if (drag.spin) {
      drag.moving = true;
      const sp = drag.spin;
      const p = canvasPoint(e);
      let deg = sp.rot0 + ((Math.atan2(p.y - sp.C.y, p.x - sp.C.x) - sp.a0) * 180) / Math.PI;
      deg = e.shiftKey ? Math.round(deg / 15) * 15 : Math.round(deg);
      deg = ((((deg + 180) % 360) + 360) % 360) - 180;
      sp.deg = deg;
      const ppu = S.ppu;
      for (const el of doc.querySelectorAll(`[data-path="${CSS.escape(sp.box.path)}"]`)) {
        el.style.transformOrigin = `${sp.C.x * ppu - el.offsetLeft}px ${sp.C.y * ppu - el.offsetTop}px`;
        el.style.transform = deg ? `rotate(${deg}deg)` : '';
      }
      const sec = doc.querySelector('section.slide');
      for (const c of ['.sel', '.rotk']) {
        const el = sec?.querySelector(c);
        if (el) el.style.transform = deg ? `rotate(${deg}deg)` : '';
      }
      status(`回転 ${deg}°`);
      return;
    }
    // 線を回す：中心から見たマウスの向きの変わった分だけ回す（Shift で 15° ずつ）
    if (drag.rotate) {
      drag.moving = true;
      const r = drag.rotate;
      const { pts, deg } = rotatedPts(r, canvasPoint(e), e.shiftKey);
      r.pts = pts;
      status(`回転 ${deg}°`);
      return showGhost({ pts, curve: r.curve, w: r.wu, center: r.c });
    }
    if (!drag.moving && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 6) {
      clearTimeout(drag.slideArm); // つかむ前に動かし始めたら、ふつうの範囲の選択にする
      drag.moving = true;
      hover(null);
      if (drag.swap) doc.body.style.cursor = 'grabbing';
      if (drag.hold) grabOn(drag);
    }
    if (!drag.moving) return;
    if (drag.resize) {
      if (drag.resize.pending) return;
      const f = resizeFactor(drag.resize, drag.p0, canvasPoint(e));
      drag.resize.f = f;
      const r = drag.resize.r0;
      showGhost({ rect: { x: r.x, y: r.y, w: r.w * f, h: r.h * f } });
      return;
    }
    // 選んだボックスを、空きのある範囲で動かす（動かす向きは、最初に大きく動かした方の軸）
    if (drag.slide && drag.grabbed) {
      const p = canvasPoint(e);
      const sl = drag.slide;
      const dx = p.x - drag.p0.x;
      const dy = p.y - drag.p0.y;
      if (!sl.axis && Math.max(Math.abs(dx), Math.abs(dy)) > pxToUnit(4)) sl.axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
      if (!sl.axis || sl.pending) return;
      const sdir = sl.axis === 'x' ? 'cols' : 'rows';
      let plan = (sl.plans[sl.axis] ??= slidePlan(S.sel, sdir));
      if (!plan && !sl.flat) {
        // 空きが同じ向きの入れ子の分割の中にあるとき（[画像, [画像, 空き]] など）は、その向きの入れ子を 1 つの並びにまとめてから計り直す
        sl.flat = true;
        sl.pending = true;
        S.carryDrag = drag;
        flattenForSel(S.sel, [sdir]).then((ns) => {
          if (ns) sl.plans = {};
          sl.pending = false;
        });
        return;
      }
      for (const b of sl.shifted || []) shiftBox(b, 0, 0);
      if (!plan) {
        sl.d = 0;
        return status(`${sl.axis === 'x' ? '左右' : '上下'}に動かせません：${slideWhyNot(S.sel, sl.axis === 'x' ? 'cols' : 'rows')}`, true);
      }
      const d = Math.max(-plan.maxNeg, Math.min(plan.maxPos, sl.axis === 'x' ? dx : dy));
      sl.d = d;
      sl.shifted = plan.groups.flatMap((g) => g.kids.slice(g.i, g.j + 1));
      for (const b of sl.shifted) shiftBox(b, sl.axis === 'x' ? d : 0, sl.axis === 'y' ? d : 0);
      return;
    }
    // つかんだボックスは、文字・画像ごとマウスについて動かす
    if (drag.grabbed) {
      const p = canvasPoint(e);
      if (drag.even) {
        // 等間隔モード：親は動かさず、間隔をそろえたまま並び全体を広げる・縮める
        const ev = drag.even;
        const pos = ev.axis === 'rows' ? 'y' : 'x';
        const d = ev.axis === 'rows' ? p.y - drag.p0.y : p.x - drag.p0.x;
        const g = evenGapFor(ev.members, ev.root, ev.axis, drag.box, drag.box.rect[pos] + d);
        const at = evenPositions(ev.members, ev.root, ev.axis, g);
        ev.at = at;
        ev.members.forEach((b, i) => shiftBox(b, pos === 'x' ? at[i] - b.rect.x : 0, pos === 'y' ? at[i] - b.rect.y : 0));
        const k = ev.members.findIndex((b) => b.path === drag.box.path);
        showGrab({ rect: { ...drag.box.rect, [pos]: at[k] }, rotate: drag.box.rotate });
        showGhost(railGuides(drag.rail));
        return;
      }
      const { dx, dy } = clampFree(drag.box, railDelta(drag, p.x - drag.p0.x, p.y - drag.p0.y));
      for (const b of [drag.box, ...(drag.kids || [])]) shiftBox(b, dx, dy);
      showGrab({ rect: { ...drag.box.rect, x: drag.box.rect.x + dx, y: drag.box.rect.y + dy }, rotate: drag.box.rotate });
      if (drag.rail) showGhost(railGuides(drag.rail));
    }
    if (drag.draw || drag.free) {
      const p = canvasPoint(e);
      if (drag.draw === 'text') return showGhost({ rect: normRect(drag.p0, p) });
      if (drag.draw === 'arrow') {
        const q = straightEnd(drag.p0, p, e.shiftKey);
        return showGhost({ pts: [[drag.p0.x, drag.p0.y], [q.x, q.y]], head: S.lineKind !== 'line' });
      }
      if (drag.box.kind !== 'arrow') return;
      const a = arrowEl(drag.box);
      return showGhost({ pts: movedPts(drag.box, p.x - drag.p0.x, p.y - drag.p0.y, drag.free.end, e.shiftKey), curve: a.curve, w: a.wu });
    }
    const t = pickAt(e);
    if (drag.swap && drag.row) {
      showDrop(rowDropTarget(drag.row, t));
    } else if (drag.swap) {
      showDrop(t && canSwap(drag.box, t) ? t : null);
    } else if (t) {
      S.dragSel = rectSelect(drag.box, settleEnd(drag.box, t, canvasPoint(e)));
      applyView();
    }
  });
  const onUp = (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (S.carryDrag === d) S.carryDrag = null;
    doc.body.style.cursor = '';
    showDrop(null);
    showGhost(null);
    clearTimeout(d.hold);
    clearTimeout(d.slideArm);
    showGrab(null);
    if (d.resize) {
      dragged = true;
      if (d.moving && d.resize.f && Math.abs(d.resize.f - 1) > 1e-3) return applyResize(d.resize, d.resize.f);
      return;
    }
    if (d.slide) {
      for (const b of d.slide.shifted || []) shiftBox(b, 0, 0);
      dragged = true;
      const plan = d.slide.axis ? d.slide.plans[d.slide.axis] : null;
      if (plan && Math.abs(d.slide.d || 0) > 1e-4) return applySlide(plan, d.slide.d);
      return;
    }
    if (d.spin) {
      dragged = true;
      doc.body.style.cursor = '';
      if (!d.moving || d.spin.deg === d.spin.rot0) return applyView();
      const sp = d.spin;
      return Promise.resolve(edit(sp.box, 'rotate', sp.deg || undefined)).then(() => {
        select(sp.box.path);
        status(`${sp.deg}° に回しました（⌘Z で戻せます）`);
      });
    }
    if (d.rotate) {
      dragged = true;
      status('');
      const r = d.rotate;
      if (!d.moving || !r.pts) return applyView();
      return Promise.resolve(edit(r.box, 'arrow', r.pts.flat().map(round2))).then(() => select(r.box.path));
    }
    // 動かした先に書き込むとき（自由な位置の要素を動かした・入れ替えた）は、描き直すまで動かした位置に見せておく
    const keepShift = d.moving && (d.free || (d.swap && !d.row && (() => {
      const t = pickAt(e);
      return t && t.path !== d.box.path && canSwap(d.box, t);
    })()));
    if (d.grabbed && !keepShift) for (const b of [d.box, ...(d.kids || []), ...(d.even?.members || [])]) shiftBox(b, 0, 0);
    if (d.edge) {
      dragged = true;
      if (!d.moving) return;
      const p = canvasPoint(e);
      return moveSplitEdges(d.edges, d.edge.dir === 'rows' ? p.y : p.x);
    }
    if (d.draw === 'line') {
      dragged = true;
      doc.body.style.cursor = 'crosshair';
      const dir = lineDir(d.p0, canvasPoint(e));
      if (!dir) return status('横か縦にドラッグしてください（横に引くと上下に、縦に引くと左右に分けます）', true);
      const bs = lineBoxes(d.box, d.p0, canvasPoint(e), dir);
      if (!bs.length) return status('線が通る、分けられるボックスがありません', true);
      return splitAtLines(bs, d.p0, dir);
    }
    if (d.draw) {
      // クリックだけ（ドラッグしなかった）なら、決まった大きさ・長さで置く
      dragged = true;
      const p = canvasPoint(e);
      const W = S.layout.width;
      if (d.draw === 'text') {
        let r = normRect(d.p0, p);
        if (!d.moving || r.w < W * 0.02 || r.h < W * 0.01) r = { x: d.p0.x, y: d.p0.y, w: W * 0.25, h: W * 0.06 };
        return addFree({ x: round2(r.x), y: round2(r.y), w: round2(r.w), h: round2(r.h), text: '' });
      }
      const q = d.moving && Math.hypot(p.x - d.p0.x, p.y - d.p0.y) > W * 0.01 ? straightEnd(d.p0, p, e.shiftKey) : { x: d.p0.x + W * 0.12, y: d.p0.y };
      return addFree({ arrow: [d.p0.x, d.p0.y, q.x, q.y].map(round2), ...(S.lineKind === 'line' ? { head: 'none' } : {}) });
    }
    if (!d.moving) return;
    dragged = true;
    if (d.free) {
      const p = canvasPoint(e);
      if (d.box.kind === 'arrow') return Promise.resolve(moveFree(d.box, p.x - d.p0.x, p.y - d.p0.y, d.free.end, e.shiftKey)).then(() => select(d.box.path));
      if (d.even?.at) return Promise.resolve(writeEven(d.even.members, d.even.axis, d.even.at)).then(() => select(d.box.path));
      const { dx, dy } = clampFree(d.box, railDelta(d, p.x - d.p0.x, p.y - d.p0.y));
      return Promise.resolve(moveFreeGroup(d.groupRoot || d.box, dx, dy)).then(() => select(d.box.path));
    }
    if (d.swap && d.row) {
      const t = leafAt(e);
      if (t) swapRows(d.row, t);
      return;
    }
    if (d.swap) {
      const t = pickAt(e);
      if (t && t.path !== d.box.path) {
        if (canSwap(d.box, t)) swapBoxes(d.box, t);
        else status('このボックスとは入れ替えられません。テンプレートの一部のボックスは入れ替えられません。', true);
      }
      return;
    }
    const r = S.dragSel;
    S.dragSel = null;
    if (r) setSel(S.layer === 'block' ? blocksLeaves(r.leaves) : r.leaves.map((l) => l.path));
    applyView();
    renderProps();
  };
  doc.addEventListener('mouseup', onUp);
  // クリック（mouseup の後の click）を処理し終えてから、待たせた書き込みを行う
  doc.addEventListener('mouseup', () => {
    if (S.holdCommit) setTimeout(flushHeldCommits, 0);
  });
  doc.addEventListener('mouseleave', () => {
    hover(null);
    if (S.tool === 'line' && !drag) showGhost(null);
  });
  // Finder などから画像のファイルをドラッグしてきたら、離した先のボックスに画像を置く
  doc.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    const t = imageDropTarget(e);
    e.dataTransfer.dropEffect = t ? 'copy' : 'none';
    showDrop(t);
  });
  doc.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) showDrop(null);
  });
  doc.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    showDrop(null);
    dropImage(imageDropTarget(e), [...e.dataTransfer.files]);
  });
  doc.addEventListener('click', (e) => {
    if (dragged) {
      dragged = false;
      return;
    }
    // ダブルクリック：画像のあるボックスなら、画像を見ながらトリミングする画面を開く。
    // 1 回目のクリックで描き直される（書いていた文字を書き込むなど）と、ブラウザの dblclick は届かないので、
    // 直前のクリックの時刻と位置を覚えておき、それと比べて決める。書いている文字の上なら、ふつうの語の選択にする
    // （文字のあるボックスでも、文字の無いところ＝画像の上なら、トリミングの画面を開く）
    if (S.layer === 'main') {
      const inEd0 = S.inline && S.inline.ed.contains(e.target);
      const c = S.lastClick;
      S.lastClick = { t: Date.now(), x: e.screenX, y: e.screenY, path: inEd0 ? S.inline.path : pickAt(e)?.path || null };
      if (c && c.path && Date.now() - c.t < 500 && Math.hypot(e.screenX - c.x, e.screenY - c.y) < 6) {
        const cb = findBox(c.path);
        if (cb && (cb.node || {}).image != null && !(inEd0 && onGlyph(S.inline.ed, e))) {
          S.lastClick = null;
          downInEd = false;
          return openImageCrop(cb);
        }
        // 文字を書けるボックス：ダブルクリックで、押した位置にカーソルを出す（エクセルのセルと同じ）
        if (cb && S.inline && S.inline.path === cb.path && !edFocused()) {
          S.lastClick = null;
          downInEd = false;
          return placeCaret(S.inline.ed, { point: { x: e.clientX, y: e.clientY } });
        }
      }
    }
    // 書いている文字の中（カーソルはそのまま）。文字の中で押してボックスの外まで選んで離したときも、ほかのボックスを選ばない
    if (downInEd || (S.inline && S.inline.ed.contains(e.target) && edFocused())) {
      downInEd = false;
      return;
    }
    const b = pickAt(e);
    if (S.layer === 'block') {
      setSel(b ? blockLeafPaths(b) : []);
      applyView();
      return renderProps();
    }
    if (S.layer === 'bg' && b && !curSlide().boxes.includes(b)) return switchBgHost(b, canvasPoint(e));
    if (S.layer === 'bg') {
      // 開いている背景の中でも、クリックした位置に、別の（もっと内側の）背景が付いたボックスがあれば、そちらを開く
      const r = realLeafAt(e);
      const owner = r ? bgOwnerOf(bgHostOf(r)) : null;
      if (owner && owner.path !== S.bgEdit && hasOwnBg(owner)) return switchBgHost(owner, canvasPoint(e));
    }
    // すでに選んでいるボックスの文字の上を、もう一度クリック：押した位置にカーソルを出す（空のボックスなら、どこを押しても）
    const inl = S.inline;
    if (b && inl && S.layer === 'main' && !(e.metaKey || e.ctrlKey) && (S.sel || []).length === 1 && S.selected === b.path && inl.path === b.path && !edFocused()
      && (onGlyph(inl.ed, e) || !inl.ed.textContent.replace(/\u200b/g, '').trim())) {
      return placeCaret(inl.ed, { point: { x: e.clientX, y: e.clientY } });
    }
    // ⌘クリック：ボックスを足して（選んでいれば外して）いくつも選ぶ。選んだ順を覚える（最初に選んだものが、揃えるときの基準）
    if ((e.metaKey || e.ctrlKey) && S.layer === 'main' && b) return groupMultiSelect(b);
    select(b ? b.path : null);
    // ボックスを選んだだけでは、カーソルを出さない（ダブルクリックか、文字を打ったときに出す）。
    // 打った文字がプレビューに届くよう、プレビューにキーの入力を向ける
    if (b && S.layer === 'main') {
      startInline({ focus: false });
      // 文字の上を押したときは、1 回のクリックで押した位置にカーソルを出す（テキストボックスと同じ）。文字の外（余白・画像）なら選ぶだけ
      const ed = S.inline?.path === b.path ? S.inline.ed : null;
      if (ed && !(e.metaKey || e.ctrlKey || e.shiftKey) && onGlyph(ed, e)) return placeCaret(ed, { point: { x: e.clientX, y: e.clientY } });
      frame.focus({ preventScroll: true });
    }
  });
  doc.addEventListener('keydown', onKey);
  applyView();
  measureOverflow(doc);
  markImageSlack(doc);
  // 選んでいるボックスは、描き直したあとも書ける状態にする（書いていたなら、同じ位置にカーソルを戻す）
  let rs = S.inlineRestore;
  S.inlineRestore = null;
  // 描き直しが始まったあとに書き始めたとき（書く欄が古いプレビューにある）は、新しいプレビューで書く欄にカーソルを入れ直す
  // （押した位置に出したカーソルの位置を、そのまま新しいプレビューに写す。末尾に置き直すと、右端から書き始めることになる）
  if (!rs && S.inline && S.inline.ed.ownerDocument !== doc) {
    const oed = S.inline.ed;
    // 古いプレビューで書いていた（カーソルがあった）ときだけ、新しいプレビューでもカーソルを出す。
    // 選んだだけのとき（クリックした直後に描き直しが終わったなど）は、選んだ状態のまま書く欄を作り直す
    const pos = offsetsIn(oed);
    rs = { path: S.inline.path, pos, focus: !!pos, inScript: caretInScript(oed) };
    S.support?.ctl.detach();
    S.inline = null;
  }
  if (S.support && S.layer === 'main') startInline(rs && rs.path === S.support.path ? { pos: rs.pos, focus: rs.focus, inScript: rs.inScript } : { focus: false });
  if (S.fitPending) releaseFit();
  // ⌘Z・⌘⇧Z で移ったあとは、次に自分で書き換えるまで、自動の書き換え（高さ合わせ・詰めるなど）を一切しない。
  // しないと、戻した変更を自動の処理がまた当て、新しい記録になって、戻せなくなる
  const histQuiet = !!S.histNav;
  if (histQuiet) S.pendingFit = null;
  // 文字がボックスからはみ出していれば（ほかの操作で縮んだときなど）、下を押し下げて伸ばす。
  // 同じボックスを同じ高さで 2 度は試さない（伸ばせなかったときに繰り返さない）
  if (!histQuiet && S.layer === 'main' && !(S.pendingFit && S.pendingFit.length)) {
    S.autoFitTried ||= new Set();
    // 文字そのものは収まっていても、上下の余白の分が足りないボックスも対象にする
    const todo = [];
    for (const b of curSlide()?.boxes || []) {
      if (b.kind !== 'text' || !b.src || b.free || !String(b.node?.text ?? '').trim()) continue;
      const p = b.path;
      const need = textNeed(b, doc);
      if (!need || need <= b.rect.h + 0.02) continue;
      const key = `${p}:${need}`;
      if (S.autoFitTried.has(key)) continue;
      S.autoFitTried.add(key);
      todo.push(p);
    }
    if (todo.length) S.pendingFit = todo;
  }
  // 文字の高さに合わせ直すボックスを、1 つずつ処理する（書き換えると描き直され、ここに戻って次を処理する）
  let fitting = false;
  while (S.pendingFit && S.pendingFit.length) {
    const p = S.pendingFit.shift();
    if (fitTextBelow(p, doc)) {
      fitting = true;
      break;
    }
  }
  // スケールバーの位置を、画像全体の中の割合（古い書き方）で書いてあるものは、今の位置のまま、トリミングした範囲の中の割合に書き直す
  // （トリミングを変えても、バーが見えている範囲の中の同じ所に残るように）。⌘Z で戻したところでは書き直さない
  if (!fitting && !histQuiet && S.layer === 'main' && !(S.hist && S.histI < S.hist.length - 1)) {
    const files = new Set();
    for (const b of curSlide()?.boxes || []) {
      const sb = b.node?.scalebar;
      if (!b.src || !sb || typeof sb !== 'object' || sb.frame === 'crop' || sb.x == null || sb.y == null) continue;
      const o = sbRelXY(Number(sb.x), Number(sb.y), b.node.crop);
      const doc = S.files[b.src.file].doc;
      for (const k of ['x', 'y', 'frame']) setProp(doc, b.src.path, ['scalebar', k], o[k]);
      files.add(b.src.file);
    }
    if (files.size) {
      S.mergeHist = !!(S.hist && S.hist.length > 1);
      fitting = true;
      sbWriteFiles(files);
    }
  }
  // 上下の分割で、長さで決めた部分の合計が分割の高さを超えているもの（外側の段が縮みすぎたなど）は、
  // 分割そのものを足りない分だけ高くする（外側の段を伸ばし、下の空きのボックスを縮める）。1 つずつ処理する
  if (!fitting && !histQuiet && S.layer === 'main') {
    S.autoFitTried ||= new Set();
    for (const is of curSlide()?.issues || []) {
      if (!(is.over > 0.001) || is.dir !== 'rows') continue;
      const b = findBox(is.path);
      if (!b || !b.src) continue;
      const key = `over:${is.path}:${is.over.toFixed(3)}`;
      if (S.autoFitTried.has(key)) continue;
      S.autoFitTried.add(key);
      S.mergeHist = !!(S.hist && S.hist.length > 1);
      const r = growDown(b, Math.ceil(is.over * 100) / 100);
      if (r) {
        fitting = true;
        break;
      }
      S.mergeHist = false;
    }
  }
  // 自由な位置のテキストボックスで、文字より大きいままのもの（開いたときなど）を、文字に合わせて縮める。
  // 横には伸ばさない（幅を決めて折り返している段落を 1 行に伸ばさないため）。1 つずつ処理する
  // ⌘Z で戻したところ（やり直しが残っている）では縮めない（縮めると新しい記録になり、やり直しが消えるため）
  const undone = histQuiet || (S.hist && S.histI < S.hist.length - 1);
  if (!fitting && !undone && S.layer === 'main') {
    S.autoFitTried ||= new Set();
    for (const b of curSlide()?.boxes || []) {
      if (b.kind !== 'text' || !b.src || !b.free || !String(b.node?.text ?? '').trim()) continue;
      const f = freeFitSize(b, doc, false);
      if (!f) continue;
      // 測り直すたびに 0.01 だけ違う値になって行ったり来たりしないよう、ごく小さな差では書き換えない
      if (Math.abs(f.w - b.rect.w) < 0.03 && Math.abs(f.h - b.rect.h) < 0.03) continue;
      const key = `${b.path}:${f.w}x${f.h}`;
      if (S.autoFitTried.has(key)) continue;
      S.autoFitTried.add(key);
      // きっかけになった変更（動かす・グループにするなど）と合わせて 1 回として記録する（⌘Z 1 回で戻る）
      S.mergeHist = true;
      editMany(b, [['w', f.w], ['h', f.h]]);
      fitting = true;
      break;
    }
  }
  // 分割の中の画像（切らずに全体を収めるもの・グラフ除く）の幅（内側の幅）が変わったとき、
  // 操作の種類（境界線ドラッグ・幅の欄・揃えるボタン・余白変更・空き削除など）によらず、
  // 高さを画像が幅いっぱいに入る高さへ自動で合わせ直し（伸ばす・縮める）、隣の cover 画像の高さも揃える。
  // これにより左右・上下の仕様外の余白（余り）が生じないようにする。⌘Z 1 回で元の操作とまとめて戻る
  const curSlideObj = curSlide();
  const curSlideId = curSlideObj?.id ?? null;
  const imgInnerW = (b) => {
    const pad = parseBox(imagePadding(b.node), S.layout.unit);
    return b.rect.w - pad.l - pad.r;
  };
  const isAutoHeightImg = (b) => {
    if (b.kind !== 'image' || !b.src || b.free || b.node?.split_target === 'image') return false;
    if (isGraphSrc(String(b.node?.image ?? ''))) return false;
    const el = curSlideObj?.elements.find((e) => e.path === b.path && e.type === 'image');
    if (!el || (el.fit && el.fit !== 'contain') || !el.natural) return false;
    const c = sizeCtrl(b, 'rows');
    for (let x = b; c && x && x.path !== c.child.path; x = x.parent ? findBox(x.parent) : null) if (x !== b && x.kind === 'grid') return false;
    return true;
  };
  const snapshotImgW = () => {
    const map = new Map();
    for (const b of curSlideObj?.boxes || []) if (isAutoHeightImg(b)) map.set(b.path, imgInnerW(b));
    S.lastImgW = { slideId: curSlideId, map };
  };
  if (histQuiet || !S.lastImgW || S.lastImgW.slideId !== curSlideId) {
    S.imgRefitSnap = false;
    snapshotImgW();
  }
  if (!fitting && !undone && S.layer === 'main' && S.lastImgW && S.lastImgW.slideId === curSlideId) {
    S.autoFitTried ||= new Set();
    const imgs = (curSlideObj?.boxes || []).filter(isAutoHeightImg).sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
    for (const b of imgs) {
      const prevW = S.lastImgW.map.get(b.path);
      const innerW = imgInnerW(b);
      if (prevW == null || Math.abs(innerW - prevW) <= 0.005 || !(innerW > 0)) continue;
      const el = curSlideObj.elements.find((e) => e.path === b.path && e.type === 'image');
      const [c0, c1, c2, c3] = el.crop || [0, 0, 1, 1];
      const aspect = ((c2 - c0) * el.natural.w) / ((c3 - c1) * el.natural.h);
      if (!(aspect > 0)) continue;
      const pad = parseBox(imagePadding(b.node), S.layout.unit);
      const need = Math.ceil((innerW / aspect + pad.t + pad.b) * 100) / 100;
      const d = need - b.rect.h;
      if (Math.abs(d) < 0.01) continue;
      const key = `imgw:${b.path}:${innerW.toFixed(2)}`;
      if (S.autoFitTried.has(key)) continue;
      S.autoFitTried.add(key);
      S.mergeHist = true;
      const r = d > 0 ? growDown(b, d) : fitImageBelow(b, true);
      if (r) {
        S.imgRefitSnap = true;
        fitting = true;
        break;
      }
      S.mergeHist = false;
    }
    if (!fitting && S.imgRefitSnap) {
      S.imgRefitSnap = false;
      const paths = imgs.map((b) => b.path);
      snapshotImgW();
      if (paths.length) snapCoverHeights(paths, Infinity);
    }
  }
  // 分割の中のテキストのボックスで、指定した側（既定は下）に余白が残っているもの（線で分割したあと・大きさが変わったあとなど）を、
  // 設定どおりに詰める／別のボックスにする。1 つずつ処理する（同じ大きさで 2 度は試さない。入力中は除く）
  if (!fitting && !undone && S.layer === 'main') {
    S.autoFitTried ||= new Set();
    for (const b of curSlide()?.boxes || []) {
      if (b.kind !== 'text' || !b.src || b.free || b.node?.split_below === false) continue;
      if (S.inline?.path === b.path || !String(b.node?.text ?? '').trim()) continue;
      const key = `txtside:${b.path}:${b.rect.w.toFixed(2)}x${b.rect.h.toFixed(2)}`;
      if (S.autoFitTried.has(key)) continue;
      S.autoFitTried.add(key);
      if (fitTextBelow(b.path, doc)) {
        fitting = true;
        break;
      }
    }
  }
  // 上揃えの画像のボックスで、画像の下に余白が残っているもの（置いた・大きさが変わったなど）を、画像の高さまで詰める。1 つずつ処理する
  // （グラフは除く。同じボックスを同じ高さで 2 度は試さない。詰められなかったときに繰り返さないため）
  if (!fitting && !undone && S.layer === 'main') {
    S.autoFitTried ||= new Set();
    for (const b of curSlide()?.boxes || []) {
      if (b.kind !== 'image' || !b.src || b.free || isGraphSrc(String(b.node?.image ?? ''))) continue;
      // 画像の余白を別のボックスにするボックスは、詰めずに、余った側を空きのボックスにする
      if (b.node?.split_target === 'image') {
        if (b.node.split_below === false) continue;
        const k2 = `imgside:${b.path}:${b.rect.w.toFixed(2)}x${b.rect.h.toFixed(2)}`;
        if (S.autoFitTried.has(k2)) continue;
        S.autoFitTried.add(k2);
        if (fitTextBelow(b.path, doc)) {
          fitting = true;
          break;
        }
        continue;
      }
      if ((b.style?.valign || b.node?.valign || 'middle') !== 'top' || !imageHasGap(b)) continue;
      const key = `img:${b.path}:${b.rect.h.toFixed(2)}`;
      if (S.autoFitTried.has(key)) continue;
      S.autoFitTried.add(key);
      // きっかけになった変更と合わせて 1 回として記録する（⌘Z 1 回で戻る）
      S.mergeHist = true;
      if (fitImageBelow(b, true)) {
        fitting = true;
        break;
      }
      S.mergeHist = false;
    }
  }
  if (!fitting && S.layer === 'main') snapshotImgW();
  // 細い空きのボックス（0.5 cm に満たないもの）を片付ける。ほかの自動の書き換えが済んでから、1 つずつ行う
  if (!fitting && !histQuiet && S.layer === 'main') pruneThinEmpty();
}

// 上下（左右）の分割の中の、並ぶ向きの長さが THIN_EMPTY に満たない空きのボックスを消す（いくつもの処理が、余りや縮めた残りとして作るため）。
// 消した長さは、同じ並びの中のほかの空きのボックスに足す（隣を先に）。空きでないボックスの大きさは変えない。
// 同じ並びにほかの空きが無ければ、消さずに残す。分割の中が 1 つになれば、分割をやめてその中身にする。
// きっかけになった変更と合わせて 1 回として記録する（⌘Z 1 回で戻る）。1 回に 1 つだけ消す（描き直して、また次を探す）
const THIN_EMPTY = '0.5cm';
function pruneThinEmpty() {
  const slide = curSlide();
  if (!slide) return false;
  const u = S.layout.unit;
  const thin = toUnit(THIN_EMPTY, u);
  for (const p of slide.boxes) {
    if (p.kind !== 'split' || !p.src || p.src.mode !== 'direct') continue;
    const dir = p.node?.split;
    if (dir !== 'rows' && dir !== 'cols') continue;
    const kids = slide.boxes.filter((b) => b.parent === p.path);
    const n = kids.length;
    if (n < 2 || n !== (p.node.children || []).length) continue;
    const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
    const i = kids.findIndex((b) => b.kind === 'empty' && b.src && L(b) < thin - 1e-6);
    if (i < 0) continue;
    const doc = S.files[p.src.file].doc;
    const written = getJS(doc, [...p.src.path, 'children']);
    if (!Array.isArray(written) || written.length !== n) continue;
    const ratio = Array.isArray(p.node.ratio) && p.node.ratio.length === n ? plain(p.node.ratio) : Array(n).fill(1);
    let k = null;
    kids.forEach((b, j) => {
      if (k == null && typeof ratio[j] === 'number' && ratio[j] > 0) k = L(b) / ratio[j];
    });
    // 消した長さは、同じ並びの中の空きのボックスが受け取る（隣を先に。無ければいちばん後ろの空き、それも無ければいちばん前の空き）。
    // 空きでないボックスの大きさは変えない（間にあるボックスはずれるだけ）。並びにほかの空きが無ければ、消さずに残す
    const emp = kids.map((b, t) => (t !== i && b.kind === 'empty' ? t : -1)).filter((t) => t >= 0);
    if (!emp.length) continue;
    const j = emp.includes(i - 1) ? i - 1 : emp.includes(i + 1) ? i + 1 : emp.filter((t) => t > i).pop() ?? emp[0];
    const add = L(kids[i]) + toUnit(p.node.gap ?? 0, u);
    const r2 = [...ratio];
    if (typeof r2[j] === 'string' || !k) r2[j] = `${round2(L(kids[j]) + add)}${u}`;
    else r2[j] = round4(r2[j] + add / k);
    const nodes = written.filter((_, t) => t !== i);
    let rs = r2.filter((_, t) => t !== i);
    // 比率の部分が無くなると、余った長さがどの部分にも割り当てられない帯になる。そのときは受け取った部分を残り全部（1）にする
    if (rs.every((x) => typeof x === 'string')) rs = rs.map((x, t) => (t === (j > i ? j - 1 : j) ? 1 : x));
    // 選んでいるボックスのパスを、消したあとの形に合わせる
    const pre = `${p.path}.`;
    const remap = (x) => {
      if (!x.startsWith(pre)) return x;
      const rest = x.slice(pre.length).split('.');
      const t = +rest[0];
      if (t === i) return null;
      rest[0] = String(t > i ? t - 1 : t);
      if (nodes.length === 1) return [p.path, ...rest.slice(1)].join('.');
      return pre + rest.join('.');
    };
    const sel = (S.sel || []).map(remap).filter(Boolean);
    S.mergeHist = !!(S.hist && S.hist.length > 1);
    const done = writeEntries(p, nodes.map((nd, t) => ({ node: nd, ratio: rs[t] })));
    Promise.resolve(done).then(() => {
      setSel(sel.filter((x) => findBox(x)));
      applyView();
      renderProps();
    });
    return true;
  }
  return false;
}

// テキストのボックスを文字の高さに合わせ、下に余った部分を別のボックス（空き）にする。
// すでにそうしてあれば（上下の分割で、このボックスの高さが長さで決まっていて、すぐ下が空きのボックス）、高さだけ合わせ直す
// dry：書き換えずに、合わせる必要があるかだけを調べる（要るなら { h：文字のボックスの新しい高さ }）。
// 書いている途中の文字（まだ書き込んでいない）で調べるので、空のボックスも対象にする
function fitTextBelow(path, doc, dry = false) {
  const box = findBox(path);
  // 画像の余白を別のボックスにする（split_target: image）画像のボックス
  if (box && box.src && !box.free && box.kind === 'image' && box.node?.split_target === 'image') return dry ? undefined : fitImageSplit(box, doc);
  if (!box || !box.src || !(box.kind === 'text' || (dry && box.kind === 'empty'))) return;
  const node = box.node || {};
  // 自由な位置のテキストボックスは、幅と高さを文字に合わせ、4 辺の余白を設定の値にする（下に空きのボックスは作らない）
  if (box.free) {
    if (dry || !String(node.text ?? '').trim()) return;
    const f = freeFitSize(box, doc);
    if (!f) return;
    // きっかけになった変更（文字の大きさなど）と合わせて 1 回として記録する（⌘Z 1 回で両方戻る）
    S.mergeHist = true;
    editMany(box, [['w', f.w], ['h', f.h]]);
    return true;
  }
  if (node.split_below === false || (!dry && !String(node.text ?? '').trim())) return;
  // 上・右・左に生じた余白を別のボックスにする（split_side）。書いている途中の見せ方（dry）は下のときだけ
  const side = SPLIT_SIDES.includes(node.split_side) ? node.split_side : null;
  // 余白を削除して隣のボックスを詰める（既定。split_mode: box のときだけ別のボックスにする）
  if (node.split_mode !== 'box') {
    if (dry) return;
    const sd = side || 'bottom';
    if (sd === 'bottom' && (box.style?.valign || 'top') !== 'top') return;
    const need = sd === 'right' || sd === 'left' ? textNeedW(box, doc) : textNeed(box, doc);
    if (!need) return;
    // 文字が入りきらないときは、下を押し下げて伸ばす（下のときだけ）
    if (sd === 'bottom' && need > box.rect.h + 0.01) return growDown(box, need - box.rect.h) || undefined;
    return closeGap(box, sd, need);
  }
  if (side) return dry ? undefined : fitTextSide(box, side, doc);
  const v = box.style?.valign || 'top';
  if (v !== 'top') return; // 中央・下に揃えた文字は、下に余白を作らない
  const el = [...doc.querySelectorAll('.txt')].find((x) => x.dataset.path === path);
  if (!el || !el.firstElementChild) return;
  const u = S.layout.unit;
  const textH = el.firstElementChild.getBoundingClientRect().height / (S.ppu * S.view.s);
  const pad = parseBox(node.padding ?? defaultPadding('text'), u);
  const need = Math.ceil((textH + pad.t + pad.b) * 100) / 100;
  return fitBoxHeight(box, need, toUnit('0.5cm', u), dry);
}

// テキストの上・右・左に生じた余白を別のボックスにする。上は高さ、右・左は幅を文字に合わせ、余った側を空きのボックスにする。
// すでにそうしてあれば（分割の中で、このボックスの長さが長さで決まっていて、余白の側の隣が空きのボックス）、長さだけ合わせ直す
const SPLIT_SIDES = ['top', 'right', 'left'];
// needIn：合わせる長さ（画像のときに渡す）。渡さなければ文字の高さ・幅を測る
function fitTextSide(box, side, doc, needIn = null, minRest = null) {
  const u = S.layout.unit;
  const rows = side === 'top';
  const dir = rows ? 'rows' : 'cols';
  const L = (b) => (rows ? b.rect.h : b.rect.w);
  const need = needIn ?? (rows ? textNeed(box, doc) : textNeedW(box, doc));
  if (!need) return;
  const path = box.path;
  const parent = box.parent ? findBox(box.parent) : null;
  const sibs = parent ? curSlide().boxes.filter((b) => b.parent === parent.path) : [];
  const i = sibs.findIndex((b) => b.path === path);
  const j = side === 'right' ? i + 1 : i - 1;
  const ratio0 = parent && Array.isArray(parent.node?.ratio) && parent.node.ratio.length === sibs.length ? parent.node.ratio : null;
  const ours = parent && parent.kind === 'split' && parent.node.split === dir && parent.src && ratio0
    && typeof ratio0[i] === 'string' && sibs[j] && sibs[j].kind === 'empty';
  if (ours) {
    // 隣の空きのボックスが無くならない範囲で、長さを合わせる
    const cap = Math.floor((L(box) + L(sibs[j])) * 0.95 * 100) / 100;
    const len = Math.min(need, cap);
    if (Math.abs(toUnit(ratio0[i], u) - len) < 0.01) return;
    const ratio = [...ratio0];
    ratio[i] = `${len}${u}`;
    S.mergeHist = true;
    return edit(parent, 'ratio', ratio);
  }
  // 余りが minRest（文字は 0.5 cm）に満たないときは分けない
  if (L(box) - need < (minRest ?? toUnit('0.5cm', u))) return;
  S.mergeHist = true;
  const { file, path: ypath, mode } = box.src;
  const ydoc = S.files[file].doc;
  let pn = writtenNode(box);
  if (typeof pn === 'string') pn = { text: pn };
  const content = Object.fromEntries(Object.entries(pn).filter(([k]) => !FRAME_KEYS.includes(k)));
  const len = `${need}${u}`;
  const children = side === 'right' ? [content, {}] : [{}, content];
  const ratio = side === 'right' ? [len, 1] : [1, len];
  if (mode === 'direct') {
    const keep = Object.fromEntries(Object.entries(pn).filter(([k]) => FRAME_KEYS.includes(k)));
    replaceNode(ydoc, ypath, { ...keep, split: dir, ratio, children });
  } else {
    for (const k of CONTENT_KEYS) setProp(ydoc, ypath, k, null);
    for (const k of Object.keys(content)) if (!CONTENT_KEYS.includes(k)) setProp(ydoc, ypath, k, null);
    setProp(ydoc, ypath, 'split', dir);
    setProp(ydoc, ypath, 'ratio', ratio);
    setProp(ydoc, ypath, 'children', children);
  }
  // 選択と書く欄は、文字の入ったボックスに移す
  const np = `${path}.${side === 'right' ? 0 : 1}`;
  if (S.inline?.path === path) S.inline.path = np;
  setSel((S.sel || []).map((x) => (x === path ? np : x)));
  return fileChanged(file);
}
// 画像の下・上・右・左に生じた余白を別のボックスにする（split_target: image）。ボックスの高さ・幅を画像（と画像の余白）に合わせ、余った側を空きのボックスにする
function fitImageSplit(box, doc) {
  const node = box.node || {};
  if (node.split_below === false) return;
  const side = SPLIT_SIDES.includes(node.split_side) ? node.split_side : 'bottom';
  const need = side === 'bottom' || side === 'top' ? imageNeed(box) : imageNeedW(box);
  if (!need) return;
  if (node.split_mode === 'close') return closeGap(box, side, need);
  // 画像も、余りが細い空きのボックスの大きさ（0.5 cm）以上のときだけ分ける（細い空きは作らない。作っても片付けるので、行ったり来たりする）
  const minRest = toUnit(THIN_EMPTY, S.layout.unit);
  if (side === 'bottom') return fitBoxHeight(box, need, minRest);
  return fitTextSide(box, side, doc, need, minRest);
}
// 余白を削除して隣接するボックスを詰める：ボックスの高さ（上・下）・幅（右・左）を need に縮め、
// その側で隣り合うボックス（同じ分割の中）を、空いた分だけ伸ばして隙間を埋める。
// 下に隣のボックスが無いとき（列のいちばん下など）は、段ごと縮めて下の段を上に詰める。詰められなければ何もしない
function closeGap(box, side, need) {
  const rows = side === 'top' || side === 'bottom';
  const dir = rows ? 'rows' : 'cols';
  const L = (b) => (rows ? b.rect.h : b.rect.w);
  let d = L(box) - need;
  if (d < 0.01) return;
  // 下で、列のいちばん下など：段ごと縮めて下の段を上に詰める（段の中のほかのボックスを切らない範囲で）
  if (side === 'bottom') {
    const c = sizeCtrl(box, 'rows');
    const par = box.parent ? findBox(box.parent) : null;
    const direct = par && par.kind === 'split' && par.node?.split === 'rows' && c && c.child.path === box.path && c.i + 1 < c.kids.length;
    if (c && !direct) {
      S.mergeHist = true;
      const r = fitRowBelow(box, c, need);
      if (r) return r;
      S.mergeHist = false;
    }
  }
  // 外側へたどり、その側に隣のボックスがある分割を探す。見つけたら、たどってきたボックスを d だけ縮め、隣を d だけ伸ばす
  for (let b = box; b && b.parent; ) {
    const parent = findBox(b.parent);
    if (!parent || parent.kind !== 'split' || !parent.src) break;
    if (parent.node?.split === dir) {
      const kids = curSlide().boxes.filter((x) => x.parent === parent.path);
      if (kids.length !== (parent.node.children || []).length) break;
      const i = kids.findIndex((x) => x.path === b.path);
      const step = side === 'bottom' || side === 'right' ? 1 : -1;
      let j = i + step;
      // 隣が中身のあるボックス（画像など）なら、伸ばさずにそのまま寄せる：その先でいちばん近い空きのボックスが、空いた分を受け取る
      // （画像のボックスを伸ばすと、画像は真ん中に置き直されて、ほとんど動かない）。空きが無ければ、隣を伸ばす
      if (i >= 0 && kids[j] && !isEmptySpace(kids[j])) {
        for (let t = j + step; t >= 0 && t < kids.length; t += step) if (isEmptySpace(kids[t])) { j = t; break; }
      }
      if (i >= 0 && kids[j]) {
        // 外側のボックスを縮めるときは、その中のほかのボックスを切らない分だけにする（同じ段に並ぶほかの列など）。
        // 上と左右は、外側のボックスを縮めない（中のボックスを切らずに縮められるかを確かめられないため）
        const extra = [];
        if (b !== box) {
          if (side !== 'bottom') return;
          const room = Math.floor(roomBelow(b, extra) * 100) / 100;
          if (room < 0.01) return;
          d = Math.min(d, room);
        }
        const u = S.layout.unit;
        const ratio = Array.isArray(parent.node.ratio) && parent.node.ratio.length === kids.length ? plain(parent.node.ratio) : Array(kids.length).fill(1);
        let k = null;
        kids.forEach((x, n) => {
          if (k == null && typeof ratio[n] === 'number' && ratio[n] > 0) k = L(x) / ratio[n];
        });
        const change = (n, dd) => {
          if (typeof ratio[n] === 'string' || !k) ratio[n] = round2(L(kids[n]) + dd) + u;
          else ratio[n] = round4(ratio[n] + dd / k);
        };
        change(i, -d);
        change(j, d);
        S.mergeHist = true;
        for (const [sp, rt] of extra) setProp(S.files[sp.src.file].doc, sp.src.path, 'ratio', rt);
        return edit(parent, 'ratio', ratio);
      }
    }
    b = parent;
  }
}

// 画像のボックスに要る幅（画像と画像の余白）。画像が無ければ null
function imageNeedW(b) {
  const el = curSlide().elements.find((e) => e.path === b.path && e.type === 'image');
  if (!el) return null;
  const pad = parseBox(imagePadding(b.node), S.layout.unit);
  return Math.ceil((el.rect.w + pad.l + pad.r) * 100) / 100;
}

// テキストのボックスに要る幅（文字を折り返さずに並べた幅と、左右の余白）。ボックスの幅を超えるときはボックスの幅
function textNeedW(box, doc = $('#frame').contentDocument) {
  if (!box || box.kind !== 'text' || !doc || !S.view || !S.ppu) return null;
  const el = [...doc.querySelectorAll('.txt')].find((x) => x.dataset.path === box.path);
  const src = el?.firstElementChild;
  if (!src) return null;
  const px = S.ppu * S.view.s;
  const pad = parseBox((box.node || {}).padding ?? defaultPadding('text'), S.layout.unit);
  const m = src.cloneNode(true);
  m.removeAttribute('contenteditable');
  Object.assign(m.style, { position: 'absolute', left: '0', top: '0', visibility: 'hidden', pointerEvents: 'none', maxWidth: 'none', minHeight: '0', height: 'auto', width: 'max-content' });
  el.append(m);
  const w = m.getBoundingClientRect().width / px + 1 / px;
  m.remove();
  return Math.min(box.rect.w, Math.ceil((w + pad.l + pad.r) * 100) / 100);
}

// 自由な位置のテキストボックスを文字に合わせた大きさ { w, h }（余白を含む）。いまの大きさと同じなら null。
// 幅は、文字を折り返さずに並べた幅（改行したところでは折り返す）。スライドの右端を越えるときは右端までにして、そこで折り返す。
// grow が false なら、いまの幅より広げない（いまの幅で折り返している文字は、そのまま折り返す）
function freeFitSize(box, doc, grow = true) {
  const el = [...doc.querySelectorAll('.txt')].find((x) => x.dataset.path === box.path);
  const src = el?.firstElementChild;
  if (!src || !S.view || !S.ppu) return null;
  const u = S.layout.unit;
  const px = S.ppu * S.view.s; // 画面に見えている、単位あたりの px（getBoundingClientRect は表示の拡大率を含む）
  const pad = parseBox((box.node || {}).padding ?? defaultPadding('text'), u);
  // 書いている欄を写した見えない要素で測る（書いている欄そのものは動かさない）
  const m = src.cloneNode(true);
  m.removeAttribute('contenteditable');
  Object.assign(m.style, { position: 'absolute', left: '0', top: '0', visibility: 'hidden', pointerEvents: 'none', maxWidth: 'none', minHeight: '0', height: 'auto', width: 'max-content' });
  el.append(m);
  // 回したテキストボックスは、回す前の幅で測る（getBoundingClientRect は回転を含むので、測るあいだだけ回転を外す）
  const tf0 = el.style.transform;
  el.style.transform = 'none';
  let maxInner = Math.max(0.01, S.layout.width - box.rect.x - pad.l - pad.r);
  if (!grow) maxInner = Math.min(maxInner, Math.max(0.01, box.rect.w - pad.l - pad.r));
  const innerW = Math.min(m.getBoundingClientRect().width / px + 1 / px, maxInner); // 1 px の余裕（丸めで折り返さないように）
  // CSS の幅は、表示の拡大率をかける前の px で書く（S.ppu は拡大率 1 のときの単位あたりの px）
  m.style.width = `${innerW * S.ppu}px`;
  const innerH = m.getBoundingClientRect().height / px;
  m.remove();
  el.style.transform = tf0;
  const w = Math.ceil((innerW + pad.l + pad.r) * 100) / 100;
  const h = Math.ceil((innerH + pad.t + pad.b) * 100) / 100;
  if (Math.abs(w - box.rect.w) < 0.01 && Math.abs(h - box.rect.h) < 0.01) return null;
  return { w, h };
}

// 画像のボックスの高さを、表示している画像の高さ（余白を含む）まで縮め、下に余った部分を別のボックス（空き）にする
// 画像の上下に隙間があるか（ボックスの余白の分は除く）
function imageHasGap(box) {
  const el = curSlide().elements.find((e) => e.path === box.path && e.type === 'image');
  if (!el) return false;
  const pad = parseBox(imagePadding(box.node), S.layout.unit);
  return box.rect.h - pad.t - pad.b - el.rect.h > 0.01;
}

const L_rows = (b) => b.rect.h;

// 複数の画像のボックスを詰める。左右に並ぶ段の画像なら、段全体を、いちばん高い画像に合わせて縮める。
// それ以外は 1 つずつ詰める（詰めるたびに描き直されるので、順に待つ）
async function fitImagesBelow(paths, quiet = false) {
  // quiet：詰められないときの注意を出さない（トリミングのあとに自動で詰めるとき）
  const say = (msg, err) => (quiet && (err || /余白はありません/.test(msg)) ? undefined : status(msg, err));
  const boxes = paths.map(findBox).filter(Boolean);
  const lca = boxes.length > 1 ? commonAncestor(boxes) : null;
  if (lca && lca.kind === 'split' && lca.node.split === 'cols') {
    const needOf = (b) => {
      const el = curSlide().elements.find((e) => e.path === b.path && e.type === 'image');
      const pad = parseBox(imagePadding(b.node), S.layout.unit);
      return el ? el.rect.h + pad.t + pad.b : b.rect.h;
    };
    const need = Math.ceil(Math.max(...boxes.map(needOf)) * 100) / 100;
    const cur = Math.max(...boxes.map((b) => b.rect.h));
    if (cur - need < 0.01) return say('画像の上下に余白はありません。');
    let r = resizeSelectionCross(lca, 'rows', need - cur);
    if (r && r.then) r = await r;
    if (!r) return say('この段の高さは変えられないため、画像の上下の余白を詰められません。', true);
    return say('画像の上下の余白を詰めました');
  }
  // 縮められたものだけを数える（行×列のマス目の中の画像などは、ボックスの高さを変えられない）
  let done = 0;
  let tried = 0;
  for (const p of paths) {
    const b = findBox(p);
    if (!b || b.kind !== 'image' || !imageHasGap(b)) continue;
    tried++;
    let r = fitImageBelow(b, true);
    if (r && r.then) r = await r;
    if (r) done++;
  }
  if (!tried) return say('画像の上下に余白はありません。');
  if (!done) return say('このボックスの高さは変えられないため、画像の上下の余白を詰められません（行×列のマス目の中など）。', true);
  say(done < tried ? `画像の上下の余白を詰めました（${tried} 個のうち ${tried - done} 個は、高さを変えられないため詰めていません）` : '画像の上下の余白を詰めました');
}

// 縮めたら真（か、真になる Promise）、縮められなければ null。quiet なら、縮められないときの表示を出さない
function fitImageBelow(box, quiet = false) {
  const el = curSlide().elements.find((e) => e.path === box.path && e.type === 'image');
  if (!el) return null;
  const u = S.layout.unit;
  const pad = parseBox(imagePadding(box.node), u);
  const need = Math.ceil((el.rect.h + pad.t + pad.b) * 100) / 100;
  if (box.rect.h - need < 0.01) return quiet ? null : (status('画像の上下に余白はありません。'), null);
  // 空きのボックスは作らない。ボックスを縮め、空いた分はすぐ下のボックスが受け取る（下のボックスが上に伸びる）
  const c = sizeCtrl(box, 'rows');
  // 行×列のマス目の中の画像は詰めない（外側の段を縮めると、マス目全体が 1 枚の画像の分だけ縮んでしまう）
  let inGrid = false;
  for (let b = box; c && b && b.path !== c.child.path; b = b.parent ? findBox(b.parent) : null) if (b !== box && b.kind === 'grid') inGrid = true;
  const fr0 = c && !inGrid ? fitRowBelow(box, c, need) : undefined;
  // 段ごと縮められない（同じ段のほかのボックスに余りが無い）ときは、この画像の列だけを縮め、すぐ下が上に伸びて埋める
  // 画像が組のいちばん下にあり、組の中に縮めた分を受け取るボックスが無いとき（見出しと画像の組の画像など）：
  // 外の列までさかのぼって詰める（その下のボックスが上に動く）
  const atEnd = c && c.child.path === box.path && c.i === c.kids.length - 1;
  const fr = fr0 === null ? fitColumnBelow(box, need) : fr0 === undefined && atEnd && !inGrid ? fitColumnBelow(box, need) ?? undefined : fr0;
  const r = c && !inGrid && (fr !== undefined ? fr : resizeAlong(c, 'rows', c.child.path === box.path ? need : L_rows(c.child) - (box.rect.h - need)));
  if (!r) {
    if (!quiet) {
      // 左右に並ぶ段の中で、段ごと縮めると、ほかのボックス（余りの無い画像・文字など）が切れる・小さくなるとき
      if (fr === null) status('この画像は、左右に並ぶ段の中にあります。段の高さは並ぶボックスで共通なので、この画像だけは縮められません。段ごと縮めると、同じ段のほかのボックス（上下に余りの無い画像や文字）が小さくなるか切れるため、詰めていません。', true);
      else status(inGrid ? 'この画像は行×列のマス目の中にあるため、ボックスの高さを変えられず、画像の上下の余白を詰められません。' : 'このボックスの高さは変えられないため、画像の上下の余白を詰められません。', true);
    }
    return null;
  }
  if (!quiet) Promise.resolve(r).then(() => status('画像の上下の余白を詰めました'));
  return r;
}

// 左右に並ぶ段の中の画像のボックスを、ほかの列はそのままに、この列だけ need まで縮め、その下を上に詰める。
// 段（左右の分割 R）とその下に続く段（左右の分割で、列の分かれ目が R とそろっているもの、または空きのボックス）を、
// 列ごとの上下の組に組み替える。この列だけ、R の部分を縮めた分、下の段の中身が上に動き、列のいちばん下が受け取る。
// ほかの列の見た目・大きさは変わらない。画像は R の列のいちばん下にあること（列の中の上下の分割の、いちばん下で比で書いたものでもよい）。
// できなければ null
function fitColumnBelow(box, need) {
  const slide = curSlide();
  const kidsOf = (x) => slide.boxes.filter((k) => k.parent === x.path);
  // R（左右の分割）と、その中で画像を含む列の部分 colItem を探す
  let x = box;
  let R = null;
  for (;;) {
    const par = x.parent ? findBox(x.parent) : null;
    if (!par || par.kind !== 'split') return null;
    if (par.node?.split === 'cols') {
      R = par;
      break;
    }
    const ks = kidsOf(par);
    // 上下の分割の、いちばん下でない部分：この分割の中で x を縮め、下の部分を上に動かす（いちばん下の部分が伸びて受け取る）
    if (ks[ks.length - 1]?.path !== x.path) return shrinkInRows(par, ks, x, box.rect.h - need, box);
    // 上下の分割の、いちばん下で比（数）で書いた部分なら、その分割ごと縮められる
    const rr = Array.isArray(par.node.ratio) && par.node.ratio.length === ks.length ? par.node.ratio : null;
    if (ks[ks.length - 1]?.path !== x.path || (rr && typeof rr[rr.length - 1] !== 'number')) return null;
    if (rr && rr.filter((v) => typeof v === 'number').length !== 1) return null;
    x = par;
  }
  const colItem = x;
  if (!R.src || R.src.mode !== 'direct') return null;
  const P = R.parent ? findBox(R.parent) : null;
  if (!P || P.kind !== 'split' || P.node?.split !== 'rows' || !P.src || P.src.mode !== 'direct') return null;
  const pk = kidsOf(P);
  const i = pk.findIndex((k) => k.path === R.path);
  if (i < 0 || i === pk.length - 1) return null;
  const cols = kidsOf(R);
  const j = cols.findIndex((k) => k.path === colItem.path);
  if (j < 0 || cols[j].kind === 'empty') return null;
  const d = box.rect.h - need;
  if (d < 0.01) return null;
  const doc = S.files[P.src.file].doc;
  const nodes = getJS(doc, [...P.src.path, 'children']);
  if (!Array.isArray(nodes) || nodes.length !== pk.length) return null;
  const u = S.layout.unit;
  // R から下の段：列の分かれ目が R とそろっている左右の分割か、空きのボックス
  const bands = [];
  for (let t = i; t < pk.length; t++) {
    const bk = pk[t];
    if (bk.kind === 'empty') {
      bands.push({ box: bk, node: nodes[t], empty: true });
      continue;
    }
    if (bk.kind !== 'split' || bk.node?.split !== 'cols' || !Array.isArray(nodes[t]?.children)) break;
    const bc = kidsOf(bk);
    if (bc.length !== cols.length || nodes[t].children.length !== bc.length) break;
    if (bc.some((c, q) => Math.abs(c.rect.x - cols[q].rect.x) > 0.02 || Math.abs(c.rect.w - cols[q].rect.w) > 0.02)) break;
    bands.push({ box: bk, node: nodes[t], kids: bc });
  }
  if (bands.length < 2) return null;
  const n = bands.length;
  const H = bands.map((bd) => bd.box.rect.h);
  // 列ごとの上下の組。いちばん下の段は残り（比 1）、ほかは長さで書く。画像の列だけ、R の部分を d だけ短くする
  const children = cols.map((c, q) => {
    const parts = bands.map((bd) => (bd.empty ? {} : bd.node.children[q]));
    const ratio = H.map((h, t) => (t === n - 1 ? 1 : `${round2(q === j && t === 0 ? h - d : h)}${u}`));
    // どの部分も空きなら、空きのまま
    if (parts.every((pt) => pt && typeof pt === 'object' && !Object.keys(pt).length)) return {};
    return { split: 'rows', ratio, children: parts };
  });
  const rowNode = nodes[i];
  const merged = { split: 'cols', ...(rowNode.ratio ? { ratio: rowNode.ratio } : {}), ...(rowNode.gap != null ? { gap: rowNode.gap } : {}), children };
  const N = pk.length;
  const ratio = Array.isArray(P.node.ratio) && P.node.ratio.length === N ? plain(P.node.ratio) : Array(N).fill(1);
  const len = H.reduce((a2, b2) => a2 + b2, 0);
  // まとめた部分の長さ：まとめた中に比（数）の部分があれば、その比 1 あたりの長さで直す
  let mr = `${round2(len)}${u}`;
  for (let t = 0; t < n; t++) {
    const rv = ratio[i + t];
    if (typeof rv === 'number' && rv > 0) {
      mr = round4(len / (H[t] / rv));
      break;
    }
  }
  const nn = [...nodes.slice(0, i), merged, ...nodes.slice(i + n)];
  const nr = [...ratio.slice(0, i), mr, ...ratio.slice(i + n)];
  setProp(doc, P.src.path, 'children', nn);
  setProp(doc, P.src.path, 'ratio', nr);
  // 選んでいるボックスのパス：R の j 番目の列の中身は、新しい組の j 番目の列の 1 つ目になる
  const pre = `${R.path}.${j}`;
  const remap = (pp) => (pp === pre || pp.startsWith(`${pre}.`) ? `${pre}.0${pp.slice(pre.length)}` : pp);
  setSel((S.sel || []).map(remap));
  return fileChanged(P.src.file);
}

// 上下の分割 par の中の部分 x を d だけ縮め、その下の部分を上に動かす。いちばん下の部分が d だけ伸びて受け取る。
// いちばん下の部分は、空きのボックスか、いちばん下が比で書いた空きの上下の分割（[画像, 空き] など。中身は動くだけで大きさは変わらない）であること。
// 比は、いちばん下を残り（1）、ほかを長さで書く。できなければ null
function shrinkInRows(par, ks, x, d, box) {
  if (!par.src || par.src.mode !== 'direct' || d < 0.01) return null;
  const grows = (b) => {
    if (b.kind === 'empty') return true;
    if (b.kind !== 'split' || b.node?.split !== 'rows') return false;
    const sk = curSlide().boxes.filter((k) => k.parent === b.path);
    const rr = Array.isArray(b.node.ratio) && b.node.ratio.length === sk.length ? b.node.ratio : null;
    if (!sk.length || (rr && (typeof rr[rr.length - 1] !== 'number' || rr.filter((v) => typeof v === 'number').length !== 1))) return false;
    if (!rr && sk.length > 1) return false;
    return grows(sk[sk.length - 1]);
  };
  const last = ks[ks.length - 1];
  if (!grows(last)) return null;
  const i = ks.findIndex((k) => k.path === x.path);
  if (i < 0 || ks[i].rect.h - d < 0.01) return null;
  const u = S.layout.unit;
  const ratio = ks.map((k, t) => (t === ks.length - 1 ? 1 : `${round2(t === i ? k.rect.h - d : k.rect.h)}${u}`));
  const doc = S.files[par.src.file].doc;
  setProp(doc, par.src.path, 'ratio', ratio);
  return fileChanged(par.src.file);
}

// 画像のボックスの高さを、画像が幅いっぱいに入る高さ（画像の高さと上下の余白）に合わせ直す（伸ばす・縮める）。
// 余白を変えたあとに使う。ボックスの幅は変えない。「切らずに全体を収める」の画像だけ。⌘Z 1 回で、余白の変更と合わせて戻る
async function refitImageHeights(paths, snapAny = false) {
  for (const p of paths) {
    const b = findBox(p);
    const el = b && curSlide().elements.find((e) => e.path === p && e.type === 'image');
    // グラフ（yaml）は、ボックスの形に合わせて描き直され、縦横比がボックスに従う。高さを合わせ直すと、描き直したグラフに合わせてまた縮み、消えるまで続くので、対象にしない
    if (!b || !el || !b.src || isGraphSrc(String(b.node?.image ?? '')) || (el.fit && el.fit !== 'contain') || !el.natural) continue;
    const [c0, c1, c2, c3] = el.crop || [0, 0, 1, 1];
    const aspect = ((c2 - c0) * el.natural.w) / ((c3 - c1) * el.natural.h);
    const pad = parseBox(imagePadding(b.node), S.layout.unit);
    const innerW = b.rect.w - pad.l - pad.r;
    if (!(aspect > 0) || !(innerW > 0)) continue;
    const need = Math.ceil((innerW / aspect + pad.t + pad.b) * 100) / 100;
    const d = need - b.rect.h;
    if (Math.abs(d) < 0.01) continue;
    S.mergeHist = true;
    try {
      let r = d > 0 ? growDown(b, d) : fitImageBelow(b, true);
      if (r && r.then) r = await r;
    } finally {
      S.mergeHist = false;
    }
  }
  // 並ぶ「ボックスいっぱいに広げる」の画像の高さも、隣の画像に合わせる
  await snapCoverHeights(paths, snapAny ? Infinity : 0.02);
}

// 画像のボックスに要る高さ（画像と余白）。画像が無ければ null
function imageNeed(b) {
  const el = curSlide().elements.find((e) => e.path === b.path && e.type === 'image');
  if (!el) return null;
  const pad = parseBox(imagePadding(b.node), S.layout.unit);
  return Math.ceil((el.rect.h + pad.t + pad.b) * 100) / 100;
}
// 画像のボックスが段（左右の並び）のいちばん下にあるとき、段ごと縮めて下の段を上に詰める。
// 段の中のどのボックスも切らずに縮められる分だけ縮める（画像は画像の高さまで、列のいちばん下の空きは 0.05cm まで）。
// 当てはまらない形なら undefined、当てはまるが縮められなければ null
function fitRowBelow(box, c, need) {
  let row = null;
  const par = box.parent ? findBox(box.parent) : null;
  if (par && par.kind === 'split' && par.node?.split === 'cols') row = par; // 段の中に、画像のボックスが直接並ぶ
  else if (c.child.path === box.path && c.i === c.kids.length - 1) {
    const r = c.p.parent ? findBox(c.p.parent) : null; // 段の中の列（上下の分割）の、いちばん下
    if (r && r.kind === 'split' && r.node?.split === 'cols') row = r;
  }
  if (!row || !row.src) return undefined;
  const cr = sizeCtrl(row, 'rows');
  if (!cr) return undefined;
  // 高さが変わるのは cr.child（段そのもの、または段を含む外側のボックス）。その中のどのボックスも切らない分だけ縮める
  const extra = [];
  let d = Math.min(box.rect.h - need, roomBelow(cr.child, extra));
  d = Math.floor(d * 100) / 100;
  if (d < 0.01) return null;
  return resizeAlong(cr, 'rows', cr.child.rect.h - d, extra);
}

// ボックス b の高さを下から縮めるとき、中のどのボックスも切らずに縮められる量。
// 空きは 0.05 cm まで、画像は画像（と余白）の高さまで縮められる。上下の分割は、いちばん下の部分が縮む
// （その分割の比を、上の部分は長さ・いちばん下は残り、に書き直すものを extra に足す）。左右の分割は、並ぶどれもが縮められる量。
// 文字・格子などは縮められない（0）
function roomBelow(b, extra) {
  return roomAlong(b, 'rows', extra);
}
// 縦（rows）か横（cols）に縮めるときの、中のどのボックスも切らずに縮められる量。同じ向きの分割は、いちばん下（右）の部分が縮む
function roomAlong(b, dir, extra) {
  const u = S.layout.unit;
  const L = (x) => (dir === 'rows' ? x.rect.h : x.rect.w);
  if (isBlankLeaf(b)) return Math.max(0, L(b) - toUnit('0.05cm', u));
  if (b.kind === 'image' && b.src) {
    const n = dir === 'rows' ? imageNeed(b) : imageNeedW(b);
    return n == null ? 0 : Math.max(0, L(b) - n);
  }
  if (b.kind === 'text' && b.src) {
    const n = dir === 'rows' ? textNeed(b) : textNeedW(b);
    return n == null ? 0 : Math.max(0, L(b) - n);
  }
  if (b.kind !== 'split' || !b.src) return 0;
  const ks = curSlide().boxes.filter((x) => x.parent === b.path);
  if (!ks.length || ks.length !== (b.node.children || []).length) return 0;
  if (b.node.split !== dir) return Math.min(...ks.map((k) => roomAlong(k, dir, extra)));
  const r = roomAlong(ks[ks.length - 1], dir, extra);
  if (r > 0) extra.push([b, ks.map((k, j) => (j === ks.length - 1 ? 1 : `${round2(L(k))}${u}`))]);
  return r;
}

// ボックスを d だけ下に伸ばす。上下の分割の中で、このボックスより下にある空きのボックスを近い順に縮めて、
// 間にあるボックスを下にずらす。その分割の中の空きで足りなければ、分割そのものを伸ばし、外側の分割で同じことをする。
// どこにも空きが足りなければ何もしない（null）。dry なら書き換えずに { h } を返す
function growDown(box, d, dry = false) {
  const u = S.layout.unit;
  const MIN = toUnit('0.05cm', u);
  const levels = [];
  let grow = d;
  for (let b = box; ; ) {
    const c = sizeCtrl(b, 'rows');
    // 外側まで探しても空きが足りなければ、使える空きの分だけ伸ばす
    if (!c || !c.p.src) return b !== box && grow < d - 0.01 ? growDown(box, d - grow, dry) : null;
    const { p, kids, i } = c;
    const lens = kids.map((k) => k.rect.h);
    // 分割の中で、どの部分にも割り当てられていない高さ（下の空きの比が 0 のときなど）を先に使う
    const bottom = Math.max(...kids.map((k) => k.rect.y + k.rect.h));
    const free = Math.max(0, p.rect.y + p.rect.h - bottom);
    lens[i] += grow;
    let left = Math.max(0, grow - free);
    // 下のボックスの中（貼り付けなどで入れ子になった上下の分割の中）の空きも使う
    for (let j = i + 1; j < kids.length && left > 1e-6; j++) {
      const r = takeSpace(kids[j], left, MIN);
      lens[j] -= r.taken;
      left -= r.taken;
      levels.push(...r.edits);
    }
    levels.push({ p, kids, i, lens, direct: c.child.path === box.path });
    if (left <= 1e-6) break;
    grow = left; // この分割そのものを、足りない分だけ伸ばす
    b = p;
  }
  if (dry) return { h: box.rect.h + d };
  return writeRowLevels(levels);
}

// 上下の分割の、部分ごとの新しい高さ（lens）を書き込む。中身のある部分は長さで書き（外側の大きさが変わっても高さを保つ）、
// 空きの部分は比で書く（残りを受け持つ）。空きが無ければ、いちばん下の部分を残りの全部にする
function writeRowLevels(levels) {
  const u = S.layout.unit;
  S.mergeHist = true;
  const files = new Set();
  for (const { p, kids, lens } of levels) {
    let ratio = kids.map((k, j) => (k.kind === 'empty' ? round4(lens[j]) : `${round2(lens[j])}${u}`));
    if (ratio.every((x) => typeof x === 'string')) ratio[ratio.length - 1] = 1;
    // 空きの比がすべて 0 だと、余った高さがどの部分にも割り当てられず、ボックスの無い帯になる。そのときは空きに 1 を書く
    else if (ratio.every((x) => typeof x === 'string' || x <= 0)) ratio = ratio.map((x) => (typeof x === 'string' ? x : 1));
    setProp(S.files[p.src.file].doc, p.src.path, 'ratio', ratio);
    files.add(p.src.file);
  }
  return Promise.all([...files].map((f) => fileChanged(f)));
}

// ボックス b の中で、いちばん上の空きのボックスに amount を足す（上下の分割の中も探す）。足せなければ null
function giveSpace(b, amount) {
  if (!b) return null;
  if (b.kind === 'empty') return { edits: [] };
  if (b.kind !== 'split' || !b.src || b.node?.split !== 'rows') return null;
  const kids = curSlide().boxes.filter((x) => x.parent === b.path);
  if (kids.length !== (b.node.children || []).length) return null;
  for (let j = 0; j < kids.length; j++) {
    const r = giveSpace(kids[j], amount);
    if (!r) continue;
    const lens = kids.map((k) => k.rect.h);
    lens[j] += amount;
    return { edits: [...r.edits, { p: b, kids, lens }] };
  }
  return null;
}

// 文字より高くなっている段を、文字（と余白）の高さまで縮め、余った分を下の空きのボックスに渡す（下のボックスは上にずれる）。
// 段の中が、段の高さいっぱいのテキストのボックス（上揃え）だけのときに限る。縮められなければ null
function shrinkToText(box, dry = false) {
  const c = sizeCtrl(box, 'rows');
  if (!c || !c.p.src) return null;
  const row = c.child;
  const leaves = curSlide().boxes.filter((b) => isLeaf(b) && within(b, row));
  let need = 0;
  for (const l of leaves) {
    if (l.kind === 'empty') continue;
    if (l.kind !== 'text' || Math.abs(l.rect.h - row.rect.h) > 0.01) return null;
    if ((l.style?.valign || 'top') !== 'top' || l.node?.split_below === false) return null;
    const n = textNeed(l);
    if (!n) return null;
    need = Math.max(need, n);
  }
  const slack = row.rect.h - need;
  if (!(need > 0) || slack <= 0.02) return null;
  for (let j = c.i + 1; j < c.kids.length; j++) {
    const r = giveSpace(c.kids[j], slack);
    if (!r) continue;
    if (dry) return { h: need };
    const lens = c.kids.map((k) => k.rect.h);
    lens[c.i] -= slack;
    lens[j] += slack;
    return writeRowLevels([...r.edits.map((e) => (e.p.path === c.kids[j].path ? { ...e, lens: e.lens } : e)), { p: c.p, kids: c.kids, lens }]);
  }
  return null;
}

// ボックス b の中の空きのボックスを、上から順に、合わせて amount まで縮める。
// 縮めた量と、書き換える上下の分割（{ p, kids, lens }）を返す。左右の分割の中は使わない
function takeSpace(b, amount, MIN) {
  const none = { taken: 0, edits: [] };
  if (amount <= 1e-6 || !b) return none;
  if (isBlankLeaf(b)) return { taken: Math.min(Math.max(0, b.rect.h - MIN), amount), edits: [] };
  // 左右の分割（空きの列の組など）：どの列からも同じ高さを取れる分だけ取る（列の高さは分割の高さなので、列の中の上下の分割を縮める）
  if (b.kind === 'split' && b.src && b.node?.split === 'cols') {
    const cols = curSlide().boxes.filter((x) => x.parent === b.path);
    if (!cols.length || cols.length !== (b.node.children || []).length) return none;
    let t = amount;
    for (const c of cols) t = Math.min(t, takeSpace(c, amount, MIN).taken);
    if (t <= 1e-6) return none;
    return { taken: t, edits: cols.flatMap((c) => takeSpace(c, t, MIN).edits) };
  }
  if (b.kind !== 'split' || !b.src || b.node?.split !== 'rows') return none;
  const kids = curSlide().boxes.filter((x) => x.parent === b.path);
  if (kids.length !== (b.node.children || []).length) return none;
  const lens = kids.map((k) => k.rect.h);
  let left = amount;
  const edits = [];
  for (let j = 0; j < kids.length && left > 1e-6; j++) {
    const r = takeSpace(kids[j], left, MIN);
    lens[j] -= r.taken;
    left -= r.taken;
    edits.push(...r.edits);
  }
  if (amount - left > 1e-6) edits.push({ p: b, kids, lens });
  return { taken: amount - left, edits };
}

// テキストのボックスが文字を収めるのに要る高さ（余白を含む）。測れなければ null
function textNeed(box, doc = $('#frame').contentDocument) {
  if (!box || box.kind !== 'text' || !doc || !S.view || !S.ppu) return null;
  const el = [...doc.querySelectorAll('.txt')].find((x) => x.dataset.path === box.path);
  if (!el || !el.firstElementChild) return null;
  const u = S.layout.unit;
  const textH = el.firstElementChild.getBoundingClientRect().height / (S.ppu * S.view.s);
  const pad = parseBox((box.node || {}).padding ?? defaultPadding('text'), u);
  return Math.ceil((textH + pad.t + pad.b) * 100) / 100;
}

// ボックスの高さを need にする。すでに上下の分割で高さが長さで決まり、すぐ下が空きなら、高さだけ合わせ直す。
// そうでなければ、上下に分けて下を空きにする（余りが minRest に満たないときは分けない）
// 上下（左右）に分けた中にないボックスを、高さ（幅）len に縮める：ボックスを上下（左右）に分け、
// 上（左）を元の中身（長さ len で固定）、下（右）を空きのボックスにする。縮められなければ null
function splitOffEnd(box, dir, len) {
  if (!box || !box.src || box.free || !isLeaf(box)) return null;
  const L = dir === 'rows' ? box.rect.h : box.rect.w;
  if (!(len > 0) || L - len < 0.01) return null;
  const u = S.layout.unit;
  const { file, path: ypath, mode } = box.src;
  const ydoc = S.files[file].doc;
  let pn = writtenNode(box);
  if (typeof pn === 'string') pn = { text: pn };
  const content = Object.fromEntries(Object.entries(pn || {}).filter(([k]) => !FRAME_KEYS.includes(k)));
  const ratio = [`${round2(len)}${u}`, 1];
  const children = [content, {}];
  if (mode === 'direct') {
    const keep = Object.fromEntries(Object.entries(pn || {}).filter(([k]) => FRAME_KEYS.includes(k)));
    replaceNode(ydoc, ypath, { ...keep, split: dir, ratio, children });
  } else {
    for (const k of CONTENT_KEYS) setProp(ydoc, ypath, k, null);
    for (const k of Object.keys(content)) if (!CONTENT_KEYS.includes(k)) setProp(ydoc, ypath, k, null);
    setProp(ydoc, ypath, 'split', dir);
    setProp(ydoc, ypath, 'ratio', ratio);
    setProp(ydoc, ypath, 'children', children);
  }
  // 選択は、中身の入ったボックス（分けた上側・左側）に移す
  const path = box.path;
  if (S.inline?.path === path) S.inline.path = `${path}.0`;
  setSel((S.sel || []).map((x) => (x === path ? `${path}.0` : x)));
  return fileChanged(file).then(() => true);
}

// 上下（左右）に分けた中にないボックスの、上（左）の縁を内側へドラッグしたとき：
// ボックスを上下（左右）に分け、上（左）を新しい空きのボックス（長さ len）、下（右）を元の中身にする
function splitOffStart(box, dir, len) {
  if (!box || !box.src || box.free || !isLeaf(box)) return null;
  const L = dir === 'rows' ? box.rect.h : box.rect.w;
  if (!(len >= 0.01) || L - len < 0.01) return null;
  const u = S.layout.unit;
  const { file, path: ypath, mode } = box.src;
  const ydoc = S.files[file].doc;
  let pn = writtenNode(box);
  if (typeof pn === 'string') pn = { text: pn };
  const content = Object.fromEntries(Object.entries(pn || {}).filter(([k]) => !FRAME_KEYS.includes(k)));
  const ratio = [`${round2(len)}${u}`, 1];
  const children = [{}, content];
  if (mode === 'direct') {
    const keep = Object.fromEntries(Object.entries(pn || {}).filter(([k]) => FRAME_KEYS.includes(k)));
    replaceNode(ydoc, ypath, { ...keep, split: dir, ratio, children });
  } else {
    for (const k of CONTENT_KEYS) setProp(ydoc, ypath, k, null);
    for (const k of Object.keys(content)) if (!CONTENT_KEYS.includes(k)) setProp(ydoc, ypath, k, null);
    setProp(ydoc, ypath, 'split', dir);
    setProp(ydoc, ypath, 'ratio', ratio);
    setProp(ydoc, ypath, 'children', children);
  }
  const path = box.path;
  if (S.inline?.path === path) S.inline.path = `${path}.1`;
  setSel((S.sel || []).map((x) => (x === path ? `${path}.1` : x)));
  return fileChanged(file).then(() => true);
}

function fitBoxHeight(box, need, minRest, dry = false) {
  const u = S.layout.unit;
  const path = box.path;
  const len = `${need}${u}`;
  const parent = box.parent ? findBox(box.parent) : null;
  const sibs = parent ? curSlide().boxes.filter((b) => b.parent === parent.path) : [];
  const i = sibs.findIndex((b) => b.path === box.path);
  const ratio0 = parent && Array.isArray(parent.node?.ratio) && parent.node.ratio.length === sibs.length ? parent.node.ratio : null;
  const ours = parent && parent.kind === 'split' && parent.node.split === 'rows' && parent.src && ratio0
    && typeof ratio0[i] === 'string' && sibs[i + 1] && sibs[i + 1].kind === 'empty';
  if (ours) {
    // 下の空きのボックスが無くならない範囲で、高さを合わせる
    const avail = box.rect.h + sibs[i + 1].rect.h;
    const cap = Math.floor(avail * 0.95 * 100) / 100;
    if (need > cap + 0.01) {
      const g = growDown(box, need - box.rect.h, dry);
      if (g) return g;
    }
    // 伸ばせなかったときも、文字が入りきらないのに縮めはしない（ボックスと下の空きを合わせた高さまでは伸ばす）
    const h = need > box.rect.h ? Math.max(box.rect.h, Math.min(need, avail)) : Math.min(need, cap);
    if (Math.abs(toUnit(ratio0[i], u) - h) < 0.01) return;
    if (dry) return { h };
    const ratio = [...ratio0];
    ratio[i] = `${h}${u}`;
    S.mergeHist = true;
    return edit(parent, 'ratio', ratio);
  }
  // 文字が入りきらないときは、下のボックスを押し下げて伸ばす（下の空きのボックスを詰める）
  if (need > box.rect.h + 0.01) return growDown(box, need - box.rect.h, dry) || undefined;
  // 余りがあれば、まず段ごと縮めて、余りを下の空きのボックスに渡す
  if (box.rect.h - need > 0.02) {
    const sh = shrinkToText(box, dry);
    if (sh) return sh;
  }
  // 余りが 0.5 cm に満たないときは分けない
  if (box.rect.h - need < minRest) return;
  if (dry) return { h: need };
  S.mergeHist = true;
  const { file, path: ypath, mode } = box.src;
  const ydoc = S.files[file].doc;
  let pn = writtenNode(box);
  if (typeof pn === 'string') pn = { text: pn };
  const content = Object.fromEntries(Object.entries(pn).filter(([k]) => !FRAME_KEYS.includes(k)));
  const children = [content, {}];
  if (mode === 'direct') {
    const keep = Object.fromEntries(Object.entries(pn).filter(([k]) => FRAME_KEYS.includes(k)));
    replaceNode(ydoc, ypath, { ...keep, split: 'rows', ratio: [len, 1], children });
  } else {
    for (const k of CONTENT_KEYS) setProp(ydoc, ypath, k, null);
    for (const k of Object.keys(content)) if (!CONTENT_KEYS.includes(k)) setProp(ydoc, ypath, k, null);
    setProp(ydoc, ypath, 'split', 'rows');
    setProp(ydoc, ypath, 'ratio', [len, 1]);
    setProp(ydoc, ypath, 'children', children);
  }
  // 選択は、文字の入ったボックス（分けた上側）に移す（複数選んでいるときは、そのボックスだけを置き換える）。
  // 書いている途中なら、書く欄も上側に移す（描き直したあと、同じ位置にカーソルを戻す）
  if (S.inline?.path === path) S.inline.path = `${path}.0`;
  setSel((S.sel || []).map((x) => (x === path ? `${path}.0` : x)));
  return fileChanged(file);
}

// 余白を別のボックスにする側を変える。いまの側で分けてあれば、いったん 1 つに戻してから、新しい側で分け直す（⌘Z 1 回で戻る）
async function setSplitSide(box, side, key = 'split_side') {
  if (box.node?.split_below === false) return editOne(box, key, side);
  const path = box.path;
  const par = box.parent;
  await unfitTextBelow(box);
  const kinds = ['text', 'image'];
  const nb = kinds.includes(findBox(path)?.kind) ? findBox(path) : par && kinds.includes(findBox(par)?.kind) ? findBox(par) : null;
  if (!nb || !nb.src) return;
  const doc = S.files[nb.src.file].doc;
  setProp(doc, nb.src.path, 'split_below', undefined);
  setProp(doc, nb.src.path, key, side);
  S.pendingFit = [nb.path];
  S.mergeHist = true;
  return fileChanged(nb.src.file);
}

// 複数のテキストのボックスに「テキストの下に生じた余白を別のボックスにする」を設定する
async function setSplitBelowMany(paths, on) {
  if (on) {
    const files = new Set();
    for (const p of paths) {
      const b = findBox(p);
      if (!b || !b.src) continue;
      setProp(S.files[b.src.file].doc, b.src.path, 'split_below', undefined);
      files.add(b.src.file);
    }
    // 描き直したあと、1 つずつ文字の高さに合わせる
    S.pendingFit = [...paths];
    for (const f of files) await fileChanged(f);
    return;
  }
  for (const p of paths) {
    const b = findBox(p);
    if (b && b.src) await unfitTextBelow(b);
  }
}

// 「テキストの下に生じた余白を別のボックスにする」を外したら、下の空きのボックスを消して元の 1 つに戻す
function unfitTextBelow(box) {
  const parent = box.parent ? findBox(box.parent) : null;
  const sibs = parent ? curSlide().boxes.filter((b) => b.parent === parent.path) : [];
  const i = sibs.findIndex((b) => b.path === box.path);
  const { file, path } = box.src;
  setProp(S.files[file].doc, path, 'split_below', false);
  const ratio0 = parent && Array.isArray(parent.node?.ratio) ? parent.node.ratio : null;
  // 余白の側（split_side）の隣の空きのボックスを消す。下（書いていない）と右は後ろ、上と左は前
  const side = (box.node || {}).split_side;
  const dir = side === 'right' || side === 'left' ? 'cols' : 'rows';
  const j = side === 'top' || side === 'left' ? i - 1 : i + 1;
  if (parent && parent.kind === 'split' && parent.node.split === dir && ratio0 && typeof ratio0[i] === 'string' && sibs[j] && sibs[j].kind === 'empty') {
    const keep = parent.path;
    const before = S.sel || [];
    const p = removeFromParent(parent, [j]);
    // 1 つに戻ったときは外側の位置に、そうでなければ同じ場所を選んだままにする（ほかに選んでいるボックスはそのまま）
    setSel(before.map((x) => (x === box.path ? (sibs.length === 2 ? keep : box.path) : x)));
    return p;
  }
  return fileChanged(file);
}

// 選んだボックスが入っているグループ全体を囲む長方形（少し外側に広げる）。グループでなければ null
function groupRectOfSel() {
  const bs = (S.sel || []).map(findBox).filter(Boolean);
  if (!bs.length || !bs.every(isFreeText)) return null;
  const roots = [...new Map(bs.map((b) => groupParentOf(b) || b).map((r) => [r.path, r])).values()];
  const all = roots.flatMap((r) => {
    const kids = groupChildrenOf(r);
    return kids.length ? [r, ...kids] : [];
  });
  if (!all.length) return null;
  const pad = pxToUnit(4);
  const vr = all.map(visRect);
  const x0 = Math.min(...vr.map((r) => r.x)) - pad;
  const y0 = Math.min(...vr.map((r) => r.y)) - pad;
  const x1 = Math.max(...vr.map((r) => r.x + r.w)) + pad;
  const y1 = Math.max(...vr.map((r) => r.y + r.h)) + pad;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
// 最初のボックスの左端（axis 'x'）か上端（'y'）に、ほかのボックスの同じ端を合わせる。1 回の操作として記録する
function alignFree(boxes, axis) {
  const [base, ...rest] = boxes;
  const v = round2(base.rect[axis]);
  const files = new Set();
  for (const b of rest) {
    if (Math.abs(b.rect[axis] - v) < 1e-6) continue;
    setProp(S.files[b.src.file].doc, b.src.path, axis, v);
    files.add(b.src.file);
  }
  if (!files.size) return status(axis === 'x' ? '左端は、もう合っています' : '上端は、もう合っています');
  const sel = S.sel;
  return Promise.all([...files].map((f) => fileChanged(f))).then(() => {
    setSel(sel.filter((p) => findBox(p)));
    applyView();
    renderProps();
    status(`${axis === 'x' ? '左端' : '上端'}を合わせました（⌘Z で戻せます）`);
  });
}
// rot（度）：回したテキストボックスの印は、ボックスの真ん中を中心に同じ角度で回す
function placeIn(el, rect, rot = 0) {
  if (!el) return;
  el.style.display = rect ? 'block' : 'none';
  if (!rect) return;
  const ppu = S.ppu;
  Object.assign(el.style, { left: `${rect.x * ppu}px`, top: `${rect.y * ppu}px`, width: `${rect.w * ppu}px`, height: `${rect.h * ppu}px`, transformOrigin: 'center', transform: rot ? `rotate(${rot}deg)` : '' });
}

function frameEl(cls) {
  return $('#frame').contentDocument?.querySelector(`section.slide .${cls}`);
}

// 選んでいないボックスにマウスを乗せたら、緑で示す（選んだボックスの青と区別する）
function hover(box) {
  const el = frameEl('hov');
  if (!el) return;
  const show = box && !(S.sel || []).includes(box.path) && !(S.layer === 'block' && blockLeafPaths(box).every((p) => S.sel.includes(p)));
  placeIn(el, show ? box.rect : null, show ? box.rotate || 0 : 0);
  const s = S.view?.s || 1;
  // 乗せたときの印は、選んだときより弱くする（線を細く薄く、塗りはごく薄く）
  el.style.outline = `${1.5 / s}px solid rgba(22, 163, 74, .7)`;
  el.style.background = 'rgba(22, 163, 74, .05)';
}

function showDrop(box) {
  const el = frameEl('drop');
  if (!el) return;
  placeIn(el, box ? box.rect : null, box?.rotate || 0);
  const s = S.view?.s || 1;
  el.style.outline = `${3 / s}px dashed #ea580c`;
  el.style.background = 'rgba(234, 88, 12, .12)';
}

// つかんだボックス（動かす・入れ替える）を示す。box が null なら消す
function showGrab(box) {
  const el = frameEl('grab');
  if (!el) return;
  placeIn(el, box ? box.rect : null, box?.rotate || 0);
  const s = S.view?.s || 1;
  el.style.outline = `${2.5 / s}px solid #ea580c`;
  el.style.background = 'rgba(234, 88, 12, .08)';
}

// ボックスの中身（文字・画像・背景・枠線、内側のボックスのものも）を、描き直さずに dx, dy（キャンバスの単位）だけずらして見せる。0, 0 で戻す
function shiftBox(box, dx, dy) {
  const sec = $('#frame').contentDocument?.querySelector('section.slide');
  if (!sec || !S.ppu) return;
  // style.translate は transform とは別に効く（要素がもともと持つ transform を消さない）。S.ppu は拡大率 1 のときの単位あたりの px
  const t = dx || dy ? `${dx * S.ppu}px ${dy * S.ppu}px` : '';
  for (const el of sec.querySelectorAll('[data-path]')) {
    const p = el.dataset.path;
    if (p === box.path || p.startsWith(`${box.path}/`)) el.style.translate = t;
  }
}

// 入れ替えられるのは、どちらも YAML にそのまま書かれたボックスで、外側と内側の関係にないもの
function canSwap(a, b) {
  if (!a || !b || a.path === b.path || !a.src || !b.src || a.free || b.free) return false;
  if (a.depth === 0 || b.depth === 0) return false;
  if (a.src.file !== b.src.file || a.src.mode !== 'direct' || b.src.mode !== 'direct') return false;
  const pre = (x, y) => x.length <= y.length && x.every((v, i) => v === y[i]);
  return !pre(a.src.path, b.src.path) && !pre(b.src.path, a.src.path);
}

// 中身を入れ替える。ボックスの位置と大きさ（外側の比率）はそのまま
function swapBoxes(a, b) {
  const file = a.src.file;
  const doc = S.files[file].doc;
  const na = doc.getIn(a.src.path, true) ?? doc.createNode({});
  const nb = doc.getIn(b.src.path, true) ?? doc.createNode({});
  doc.setIn(a.src.path, nb);
  doc.setIn(b.src.path, na);
  setSel([]);
  return fileChanged(file);
}

const isLeaf = (b) => b.kind !== 'split' && b.kind !== 'grid';

function unionRect(rs) {
  const x = Math.min(...rs.map((r) => r.x));
  const y = Math.min(...rs.map((r) => r.y));
  const x2 = Math.max(...rs.map((r) => r.x + r.w));
  const y2 = Math.max(...rs.map((r) => r.y + r.h));
  return { x, y, w: x2 - x, h: y2 - y };
}

// 2 つの長方形が重なるか。固定長の合計が枠を少し超えて、隣のボックスとわずかに重なることがあるので、
// スライドの幅の 0.05% 未満の重なりは、重なりとみなさない（端のボックスを含めて選ぶと、下の空きまで巻き込んでいた）
function overlaps(q, r) {
  const e = Math.max(1e-6, (S.layout?.width || 0) * 0.0005);
  return q.x < r.x + r.w - e && q.x + q.w > r.x + e && q.y < r.y + r.h - e && q.y + q.h > r.y + e;
}

// 2 つのボックスを含む長方形を作り、その長方形にかかるボックスが入るまで広げる。
// 広げる先は、2 つのボックスを両方含む、いちばん小さい組の中のボックスだけにする
// （ほかの組のボックスが、固定長の合計が領域を超えるなどで少しはみ出して重なっていても、巻き込まない）
function rectSelect(a, b) {
  const lca = a.path === b.path ? a : commonAncestor([a, b]);
  const leaves = curSlide().boxes.filter((l) => isLeaf(l) && !l.free && (!lca || within(l, lca)));
  // 選んだ範囲に少しかかるだけのボックスは入れない。段ごとに比率がわずかに違うと、隣の列の端が 0.0x cm 重なり、
  // 右の空きまで巻き込んでいた。重なりが、そのボックスの幅（高さ）の 1/4 と画面の 8px の小さい方に満たなければ、重なりとみなさない
  const hits = (q, r) => {
    if (!overlaps(q, r)) return false;
    const ox = Math.min(q.x + q.w, r.x + r.w) - Math.max(q.x, r.x);
    const oy = Math.min(q.y + q.h, r.y + r.h) - Math.max(q.y, r.y);
    return ox >= Math.min(q.w * 0.25, pxToUnit(8)) && oy >= Math.min(q.h * 0.25, pxToUnit(8));
  };
  let r = unionRect([a.rect, b.rect]);
  for (let k = 0; k < 50; k++) {
    const inc = leaves.filter((l) => hits(l.rect, r));
    const r2 = unionRect(inc.map((l) => l.rect));
    const same = Math.abs(r2.x - r.x) + Math.abs(r2.y - r.y) + Math.abs(r2.w - r.w) + Math.abs(r2.h - r.h) < 1e-6;
    r = r2;
    if (same) return { rect: r, leaves: inc };
  }
  return { rect: r, leaves: leaves.filter((l) => hits(l.rect, r)) };
}

// 範囲選択の終点：隣のボックスの端に少し入っただけなら（画像の右下まで引いて、少し行き過ぎたなど）、手前のボックスを終点とする
function settleEnd(a, t, p) {
  if (!a || !t || a === t || !isLeaf(t) || t.free) return t;
  const leafAt = (x, y) => curSlide().boxes.find((l) => isLeaf(l) && !l.free && x >= l.rect.x && x <= l.rect.x + l.rect.w && y >= l.rect.y && y <= l.rect.y + l.rect.h && l !== t);
  const r = t.rect;
  const c = { x: a.rect.x + a.rect.w / 2, y: a.rect.y + a.rect.h / 2 };
  const tol = (len) => Math.min(pxToUnit(20), len * 0.2);
  const e = pxToUnit(1);
  let x = p.x;
  let y = p.y;
  if (c.x < r.x && p.x - r.x < tol(r.w)) x = r.x - e;
  else if (c.x > r.x + r.w && r.x + r.w - p.x < tol(r.w)) x = r.x + r.w + e;
  if (c.y < r.y && p.y - r.y < tol(r.h)) y = r.y - e;
  else if (c.y > r.y + r.h && r.y + r.h - p.y < tol(r.h)) y = r.y + r.h + e;
  if (x === p.x && y === p.y) return t;
  return leafAt(x, y) || t;
}

function selectionRect() {
  const bs = (S.sel || []).map(findBox).filter(Boolean);
  return bs.length ? unionRect(bs.map((b) => b.rect)) : null;
}
// 回したボックスの見た目の範囲（回した四角を囲む、傾いていない四角）
function visRect(b) {
  const r = b.rect;
  if (!b.rotate) return r;
  const a = (b.rotate * Math.PI) / 180;
  const c = Math.abs(Math.cos(a));
  const sn = Math.abs(Math.sin(a));
  const w = r.w * c + r.h * sn;
  const h = r.w * sn + r.h * c;
  return { x: r.x + r.w / 2 - w / 2, y: r.y + r.h / 2 - h / 2, w, h };
}
// 選んだ印の範囲。1 つなら回す前の四角（印ごと回す）、複数なら回した見た目の範囲を囲む
function selectionViewRect() {
  const bs = (S.sel || []).map(findBox).filter(Boolean);
  if (bs.length === 1) return bs[0].rect;
  return bs.length ? unionRect(bs.map(visRect)) : null;
}

// 拡大・位置合わせ。拡大は、いま見えている左上の点を動かさずに右下へ広げる。拡大したらスクロールで全体を見られる
function applyView() {
  const frame = $('#frame');
  const doc = frame.contentDocument;
  const sec = doc?.querySelector('section.slide');
  const slide = curSlide();
  if (!sec || !slide) return;
  const win = doc.defaultView;
  const R = slide.rect;
  const ppu = S.ppu;
  const m = 24;
  const fw = frame.clientWidth;
  const fh = frame.clientHeight;
  const base = Math.min((fw - 2 * m) / (R.w * ppu), (fh - 2 * m) / (R.h * ppu));
  const s = base * (S.zoom || 1);
  const W = R.w * ppu * s;
  const H = R.h * ppu * s;
  // 収まる向きは中央に、はみ出す向きは余白 m から並べる
  const offX = W + 2 * m <= fw ? (fw - W) / 2 : m;
  const offY = H + 2 * m <= fh ? (fh - H) / 2 : m;
  sec.style.transformOrigin = '0 0';
  sec.style.transform = `translate(${offX}px, ${offY}px) scale(${s})`;
  const prev = S.view;
  let sx = S.scroll?.x || 0;
  let sy = S.scroll?.y || 0;
  const t = S.scrollTarget;
  if (t) {
    // 虫眼鏡：選んだボックスの左上を、プレビューの左上（余白 m）に置く。右下の端のボックスでも寄せられるよう、スクロールできる広さを足す
    sx = offX + t.x * ppu * s - m;
    sy = offY + t.y * ppu * s - m;
    S.extraSpace = { w: sx + fw, h: sy + fh };
    S.scrollTarget = null;
  }
  const space = doc.querySelector('.zoom-space');
  const ex = S.extraSpace || { w: 0, h: 0 };
  if (space) Object.assign(space.style, { width: `${Math.max(fw, W + 2 * m, ex.w)}px`, height: `${Math.max(fh, H + 2 * m, ex.h)}px` });
  if (!t && prev && Math.abs(prev.s - s) > 1e-9) {
    // 見えている左上の点（スライドの上の位置）を、拡大の前後で同じ場所に置く
    // 左上の角がまだ見えているとき（100% から広げるときなど）は、左上の角から右下へ広げる
    const px = (sx - prev.offX) / prev.s;
    const py = (sy - prev.offY) / prev.s;
    sx = px > 0 ? px * s + offX : 0;
    sy = py > 0 ? py * s + offY : 0;
  }
  win.scrollTo(sx, sy);
  S.scroll = { x: win.scrollX, y: win.scrollY };
  S.view = { s, offX, offY, r: { x: 0, y: 0 } };
  const selRect = S.dragSel?.rect || selectionViewRect();

  const selEl = sec.querySelector('.sel');
  // 複数選んだときは、全部を囲む枠は描かない（1 つずつの枠を出す。囲む枠は、間の範囲まで選んだように見える）
  const manySel = !S.dragSel && (S.sel || []).filter((p) => findBox(p)).length > 1;
  placeIn(selEl, manySel ? null : selRect, (S.sel || []).length === 1 && S.selected && !S.dragSel ? findBox(S.selected)?.rotate || 0 : 0);
  // 選んだ印：中身が見えるよう、線は少し透かし、塗りはごく薄くする
  selEl.style.outline = `${2 / s}px solid rgba(37, 99, 235, .5)`;
  selEl.style.background = 'rgba(37, 99, 235, .035)';
  // ⌘クリックで複数選んだときは、1 つずつにも枠を出す（最初に選んだもの＝揃える基準は濃く）
  sec.querySelectorAll('.msel').forEach((x) => x.remove());
  const msel = S.dragSel ? [] : (S.sel || []).map(findBox).filter(Boolean);
  if (msel.length > 1) {
    msel.forEach((b, n) => {
      const m = doc.createElement('div');
      m.className = 'msel';
      Object.assign(m.style, { position: 'absolute', pointerEvents: 'none', zIndex: '29' });
      sec.append(m);
      placeIn(m, b.rect, b.rotate || 0);
      m.style.outline = n === 0 ? `${2.5 / s}px solid rgba(37, 99, 235, .9)` : `${1.5 / s}px solid rgba(37, 99, 235, .6)`;
    });
  }
  // 回したテキストボックス：選んだ枠も同じ角度で回して見せる。上の真ん中に、回すための T 字のつまみを出す
  const one0 = (S.sel || []).length === 1 && S.selected ? findBox(S.selected) : null;
  const rot0 = one0 && !S.dragSel ? one0.rotate || 0 : 0;
  selEl.style.transformOrigin = 'center';
  selEl.style.transform = rot0 ? `rotate(${rot0}deg)` : '';
  const rk = sec.querySelector('.rotk');
  if (rk) {
    const showK = one0 && isFreeText(one0) && S.layer === 'main' && !S.dragSel;
    placeIn(rk, showK ? one0.rect : null);
    if (showK) {
      if (!rk.firstChild) rk.innerHTML = '<div class="rotk-bar"></div><div class="rotk-knob" title="ドラッグで回す（Shift を押しながらだと 15° ずつ）"></div>';
      const bar = 22 / s;
      const kd = 12 / s;
      Object.assign(rk.style, { transformOrigin: 'center', transform: rot0 ? `rotate(${rot0}deg)` : '' });
      Object.assign(rk.firstChild.style, { top: `${-bar}px`, height: `${bar}px`, width: `${1.5 / s}px` });
      Object.assign(rk.lastChild.style, { top: `${-bar - kd}px`, width: `${kd}px`, height: `${kd}px`, borderWidth: `${1.5 / s}px`, boxSizing: 'border-box' });
    }
  }
  // グループの印：選んだボックスがグループに入っていたら、グループ全体（親と子すべて）を点線で囲む
  const gEl = sec.querySelector('.grpsel');
  const gr = S.layer === 'main' && !S.dragSel ? groupRectOfSel() : null;
  placeIn(gEl, gr);
  if (gEl && gr) gEl.style.outline = `${1.5 / s}px dashed rgba(37, 99, 235, .8)`;
  // 右下のつまみ：斜めにドラッグして、選んだボックスを縦横比を保って拡大・縮小する
  const rz = sec.querySelector('.rsz');
  if (rz) {
    const ok = !S.dragSel && selRect && S.layer === 'main' && !edFocused() && resizeKind();
    rz.style.display = ok ? 'block' : 'none';
    if (ok) {
      const z = 11 / s;
      // 回したボックスでは、回した後の右下の角に置く
      let cx = selRect.x + selRect.w;
      let cy = selRect.y + selRect.h;
      if (rot0) {
        const a = (rot0 * Math.PI) / 180;
        const hx = selRect.w / 2;
        const hy = selRect.h / 2;
        cx = selRect.x + hx + hx * Math.cos(a) - hy * Math.sin(a);
        cy = selRect.y + hy + hx * Math.sin(a) + hy * Math.cos(a);
      }
      Object.assign(rz.style, { left: `${cx * ppu - z / 2}px`, top: `${cy * ppu - z / 2}px`, width: `${z}px`, height: `${z}px`, borderWidth: `${1.5 / s}px` });
    }
  }
  const one = S.selected ? findBox(S.selected) : null;
  $('#btn-split').disabled = !(one && one.src && isLeaf(one) && !one.free);
  $('#btn-zoom-fit').disabled = !(S.sel || []).length;
  $('#layer').value = S.layer;
  syncDupBtn(one);
  $('#btn-merge').disabled = !((S.sel || []).length > 1 && selectionUnit());
  drawLineHandles();
  drawSbSel();
  syncSupport();
  syncAlignBar();
  S.selStable = [...(S.sel || [])];
  $('#btn-delete').disabled = !((S.sel || []).length > 1 ? selectionUnit() : one && canRemove(one));
}

// 選んだ線に、点（端・曲線の点）の白い丸と、回すつまみ（上の青い丸）を出す
function drawLineHandles() {
  const sec = $('#frame').contentDocument?.querySelector('section.slide');
  if (!sec) return;
  let el = sec.querySelector('svg.lnh');
  const one = S.layer === 'main' && (S.sel || []).length === 1 && S.selected ? findBox(S.selected) : null;
  const a = one?.kind === 'arrow' && one.src ? arrowEl(one) : null;
  if (!a) return el?.remove();
  if (!el) {
    el = sec.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
    el.setAttribute('class', 'lnh');
    sec.append(el);
  }
  el.setAttribute('viewBox', `0 0 ${S.layout.width} ${S.layout.height}`);
  Object.assign(el.style, { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none', zIndex: 13 });
  const sw = pxToUnit(1.5);
  const r = pxToUnit(4.5);
  const hd = rotHandle(one);
  el.innerHTML = `<line x1="${hd.x}" y1="${one.rect.y}" x2="${hd.x}" y2="${hd.y + r * 1.3}" stroke="#2563eb" stroke-width="${sw}"/>`
    + `<circle cx="${hd.x}" cy="${hd.y}" r="${r * 1.3}" fill="#2563eb" stroke="#fff" stroke-width="${sw}"/>`
    + a.pts.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" stroke="#2563eb" stroke-width="${sw}"/>`).join('');
}

// クリックした点を含む、いちばん内側のボックス（分割・格子の間の隙間なら null）
function canvasPoint(e) {
  const { s, offX, offY } = S.view;
  return { x: (e.pageX - offX) / s / S.ppu, y: (e.pageY - offY) / s / S.ppu };
}
function leafAt(e) {
  return leafIn(curSlide(), e);
}
// 背景を選んでいるときにも、中身のボックスを探す
function realLeafAt(e) {
  return leafIn(realSlide(), e);
}
function leafIn(slide, e) {
  if (!slide || !S.view) return null;
  const { x, y } = canvasPoint(e);
  // 自由な位置の要素は、分割の枠の上に重なっているので先に探す（後に置いたものほど上）
  const fr = S.layer === 'main' ? freeAt(slide, x, y) : null;
  if (fr) return fr;
  let best = null;
  for (const b of slide.boxes) {
    const q = b.rect;
    if (x >= q.x && x <= q.x + q.w && y >= q.y && y <= q.y + q.h && (!best || b.depth >= best.depth)) best = b;
  }
  return best && isLeaf(best) ? best : null;
}

// ---- 自由な位置の要素（スライドの free:。テキストボックスと矢印）
const arrowEl = (b, slide = realSlide()) => slide?.elements.find((e) => e.type === 'arrow' && e.path === b.path) || null;
const pxToUnit = (px) => px / ((S.view?.s || 1) * (S.ppu || 1));
// 回したボックスの判定用：点を、ボックスの真ん中のまわりに逆向きに回し、回す前の向きの座標にする
function unrot(b, p) {
  const r = b?.rotate;
  if (!r) return p;
  const a = (-r * Math.PI) / 180;
  const cx = b.rect.x + b.rect.w / 2;
  const cy = b.rect.y + b.rect.h / 2;
  const dx = p.x - cx;
  const dy = p.y - cy;
  return { x: cx + dx * Math.cos(a) - dy * Math.sin(a), y: cy + dx * Math.sin(a) + dy * Math.cos(a) };
}
function freeAt(slide, x, y) {
  const tol = pxToUnit(6);
  for (let i = slide.boxes.length - 1; i >= 0; i--) {
    const b = slide.boxes[i];
    if (!b.free) continue;
    if (b.kind === 'arrow') {
      const a = arrowEl(b, slide);
      if (a && distToLine([x, y], a.pts, a.curve) <= Math.max(a.wu, tol)) return b;
    } else {
      const q = b.rect;
      const u = unrot(b, { x, y });
      if (u.x >= q.x && u.x <= q.x + q.w && u.y >= q.y && u.y <= q.y + q.h) return b;
    }
  }
  return null;
}
// 選んだ線の端（曲線の点）にマウスを乗せたときのカーソル：線の向きに合わせた伸縮の矢印
function lineEndCursor(b, idx) {
  const a = arrowEl(b);
  if (!a || a.pts.length < 2) return 'crosshair';
  const p = a.pts[idx];
  const nb = a.pts[idx === 0 ? 1 : idx - 1];
  const dx = p[0] - nb[0];
  const dy = p[1] - nb[1];
  if (Math.hypot(dx, dy) < 1e-6) return 'crosshair';
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const ad = Math.abs(deg);
  if (ad <= 22.5 || ad >= 157.5) return 'ew-resize';
  if (ad >= 67.5 && ad <= 112.5) return 'ns-resize';
  return (deg > 0 && deg < 90) || (deg < -90) ? 'nwse-resize' : 'nesw-resize';
}
// 選んだ線の点（端・曲線の点）の近く：その点の番号。近くになければ null。重なるときは後の点（終点）を選ぶ
function vertexAt(b, p) {
  const a = arrowEl(b);
  if (!a) return null;
  const tol = Math.max(a.wu * 2, pxToUnit(9));
  let best = null;
  let bd = tol;
  a.pts.forEach(([x, y], i) => {
    const d = Math.hypot(p.x - x, p.y - y);
    if (d <= bd) [best, bd] = [i, d];
  });
  return best;
}
const ptsOf = (a) => a.pts.map((q) => q.slice());
// Shift を押しているとき：p0 から見て、横か縦のまっすぐな位置に寄せる
function straightEnd(p0, p, on) {
  if (!on) return p;
  return Math.abs(p.x - p0.x) >= Math.abs(p.y - p0.y) ? { x: p.x, y: p0.y } : { x: p0.x, y: p.y };
}
// 線を dx, dy 動かした点の列。end：その番号の点だけを動かす（Shift で、隣の点から横か縦にまっすぐ）。
// 線ごと動かすときの Shift は、横か縦の一方にだけ動かす
function movedPts(box, dx, dy, end, shift) {
  const pts = ptsOf(arrowEl(box));
  if (end == null) {
    if (shift) {
      if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
      else dx = 0;
    }
    return pts.map(([x, y]) => [x + dx, y + dy]);
  }
  const nb = pts[end === 0 ? 1 : end - 1];
  const q = straightEnd({ x: nb[0], y: nb[1] }, { x: pts[end][0] + dx, y: pts[end][1] + dy }, shift);
  pts[end] = [q.x, q.y];
  return pts;
}
// 回すつまみ：線の範囲の上の辺の中央から、画面で 22px 上
function rotHandle(box) {
  const a = arrowEl(box);
  if (!a) return null;
  const B = ptsBounds(a.pts, a.curve);
  const c = [B.x + B.w / 2, B.y + B.h / 2];
  return { c, x: c[0], y: box.rect.y - pxToUnit(22) };
}
function rotHandleAt(e) {
  if (S.layer !== 'main' || S.tool || (S.sel || []).length !== 1) return null;
  const box = S.selected ? findBox(S.selected) : null;
  if (!box || box.kind !== 'arrow' || !box.src) return null;
  const hd = rotHandle(box);
  const p = canvasPoint(e);
  if (!hd || Math.hypot(p.x - hd.x, p.y - hd.y) > pxToUnit(9)) return null;
  const a = arrowEl(box);
  return { box, c: hd.c, a0: Math.atan2(p.y - hd.c[1], p.x - hd.c[0]), pts0: ptsOf(a), curve: a.curve, wu: a.wu };
}
function rotatedPts(r, p, shift) {
  let d = Math.atan2(p.y - r.c[1], p.x - r.c[0]) - r.a0;
  if (shift) d = Math.round(d / (Math.PI / 12)) * (Math.PI / 12);
  let deg = Math.round((d * 180) / Math.PI) % 360;
  if (deg > 180) deg -= 360;
  if (deg <= -180) deg += 360;
  return { pts: rotatePts(r.pts0, r.c, d), deg };
}
// ---- 曲線を引く：クリックするたびに点を足し、点を通る曲線にする。ダブルクリックか Enter で確定、Esc でやめる
function curvePoint(p, shift) {
  const last = S.curveDraw.pts[S.curveDraw.pts.length - 1];
  const q = straightEnd({ x: last[0], y: last[1] }, p, shift);
  return [q.x, q.y];
}
function curveClick(p, shift, dbl) {
  const cd = S.curveDraw;
  if (!cd) {
    S.curveDraw = { pts: [[p.x, p.y]] };
    return;
  }
  const last = cd.pts[cd.pts.length - 1];
  const q = curvePoint(p, shift);
  if (Math.hypot(q[0] - last[0], q[1] - last[1]) > pxToUnit(4)) cd.pts.push(q);
  if (dbl) return finishCurve();
  showGhost({ pts: cd.pts, curve: true });
}
function finishCurve() {
  const cd = S.curveDraw;
  S.curveDraw = null;
  showGhost(null);
  if (!cd || cd.pts.length < 2) {
    setTool(null);
    return status('曲線は、2 つ以上の点をクリックしてから確定してください', true);
  }
  return addFree({ arrow: cd.pts.flat().map(round2), ...(cd.pts.length > 2 ? { curve: true } : {}), head: 'none' });
}
function setTool(t) {
  S.tool = S.tool === t ? null : t;
  S.curveDraw = null;
  $('#btn-add-text').classList.toggle('on', S.tool === 'text');
  $('#btn-add-arrow').classList.toggle('on', S.tool === 'arrow');
  $('#btn-split-line').classList.toggle('on', S.tool === 'line');
  const d = $('#frame').contentDocument;
  if (d?.body) d.body.style.cursor = S.tool ? 'crosshair' : '';
  // 道具を選んでいるあいだは、プレビューのどこでも十字のカーソルにし、文字の上の I の字のカーソル・点滅する縦線を出さない
  d?.body?.classList.toggle('tool-on', !!S.tool);
  if (S.tool && d?.activeElement && d.activeElement !== d.body) d.activeElement.blur();
  if (!S.tool) showGhost(null);
  // 線を引く・テキストボックスの道具では、説明の文は出さない（邪魔になるため）
  const msg = {
    line: '分けたいボックスの上を、横か縦にドラッグすると、ドラッグを始めた位置で 2 つに分けます（Esc でやめる）',
  };
  status(S.tool ? msg[S.tool] || '' : '');
}
// ドラッグ中の形を、プレビューに仮に描く（四角はテキストボックス、線は矢印）
function showGhost(g) {
  const doc = $('#frame').contentDocument;
  const sec = doc?.querySelector('section.slide');
  if (!sec) return;
  let el = sec.querySelector('svg.ghost');
  if (!g) return el?.remove();
  if (!el) {
    el = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    el.setAttribute('class', 'ghost');
    sec.append(el);
  }
  const W = S.layout.width;
  const H = S.layout.height;
  el.setAttribute('viewBox', `0 0 ${W} ${H}`);
  Object.assign(el.style, { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none', zIndex: 12 });
  const sw = pxToUnit(2);
  if (g.guides) {
    el.innerHTML = g.guides.map((l) => `<line x1="${l.x1}" y1="${l.y1}" x2="${l.x2}" y2="${l.y2}" stroke="#dc2626" stroke-width="${sw}"${l.dash ? ` stroke-dasharray="${sw * 3} ${sw * 2}" opacity=".7"` : ''}/>`).join('');
    return;
  }
  if (g.pts) {
    const r = sw * 2.5;
    const segs = lineSegs(g.pts, g.curve);
    const tip = g.pts[g.pts.length - 1];
    el.innerHTML = `<path d="${segsPath(segs)}" fill="none" stroke="#ea580c" stroke-width="${Math.max(sw, g.w || 0)}" stroke-dasharray="${sw * 3} ${sw * 2}"/>`
      + (g.head ? `<circle cx="${tip[0]}" cy="${tip[1]}" r="${r}" fill="#ea580c"/>` : '')
      + (g.curve || g.center ? g.pts.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="${r * 0.7}" fill="#fff" stroke="#ea580c" stroke-width="${sw * 0.7}"/>`).join('') : '')
      + (g.center ? `<circle cx="${g.center[0]}" cy="${g.center[1]}" r="${r * 0.6}" fill="#ea580c"/>` : '');
    return;
  }
  el.innerHTML = g.rect
    ? `<rect x="${g.rect.x}" y="${g.rect.y}" width="${g.rect.w}" height="${g.rect.h}" fill="rgba(234,88,12,.1)" stroke="#ea580c" stroke-width="${sw}" stroke-dasharray="${sw * 3} ${sw * 2}"/>`
    : `<line x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}" stroke="#ea580c" stroke-width="${Math.max(sw, g.w || 0)}" stroke-dasharray="${sw * 3} ${sw * 2}"/><circle cx="${g.x2}" cy="${g.y2}" r="${sw * 2.5}" fill="#ea580c"/>`;
}
// ---- 線で分割：ボックスの上で横か縦にドラッグすると、ドラッグを始めた位置で 2 つに分ける
function lineTarget(e) {
  if (S.layer !== 'main') return null;
  const ok = (b) => (b && b.src && !b.free ? b : null);
  const b = ok(leafAt(e));
  if (b) return b;
  // 境界線の上（ボックスとボックスの間）：すぐ隣（上下左右に数 px）のボックスを使う。既にある線を延ばして分けられるように
  const p = canvasPoint(e);
  const d = pxToUnit(6);
  for (const [dx, dy] of [[d, 0], [-d, 0], [0, d], [0, -d]]) {
    const q = { x: p.x + dx, y: p.y + dy };
    const c = (curSlide()?.boxes || []).find((x) => isLeaf(x) && x.src && !x.free && x.rect.x < q.x && q.x < x.rect.x + x.rect.w && x.rect.y < q.y && q.y < x.rect.y + x.rect.h);
    if (c) return c;
  }
  return null;
}
// ドラッグの向き（横に引いたら上下に分ける線）。動きが小さいうちは null
function lineDir(p0, p) {
  const dx = Math.abs(p.x - p0.x);
  const dy = Math.abs(p.y - p0.y);
  if (Math.max(dx, dy) < pxToUnit(6)) return null;
  return dx >= dy ? 'rows' : 'cols';
}
// 既にある境界線（ボックスの端）の近く（6px 以内）なら、その線の位置ちょうどに寄せる。
// 境界線の上から引いたつもりが、少しずれて隣のボックスの中から引いたことになり、端の近くに細い枠ができるのを防ぐ
function snapToEdges(p) {
  const tol = pxToUnit(6);
  const near = (v, list) => {
    let best = null;
    for (const w of list) if (Math.abs(w - v) <= tol && (best == null || Math.abs(w - v) < Math.abs(best - v))) best = w;
    return best ?? v;
  };
  const bs = (curSlide()?.boxes || []).filter((b) => isLeaf(b) && !b.free);
  const W = S.layout.width;
  const H = S.layout.height;
  return {
    x: near(p.x, [0, W, ...bs.flatMap((b) => [b.rect.x, b.rect.x + b.rect.w])]),
    y: near(p.y, [0, H, ...bs.flatMap((b) => [b.rect.y, b.rect.y + b.rect.h])]),
  };
}
function lineGuide(b, p, dir) {
  const r = b.rect;
  return dir === 'rows' ? { x1: r.x, y1: p.y, x2: r.x + r.w, y2: p.y } : { x1: p.x, y1: r.y, x2: p.x, y2: r.y + r.h };
}
// ---- 選んだボックスを、分割の中で左右・上下に動かす。後ろ（前）の空きのボックスを縮め、前（後ろ）の空きを広げる（無ければ作る）
// dir：'cols'（左右に動かす）／'rows'（上下）。選んだボックスを、その向きに分けている最も近い分割ごとにまとめる
// ---- 拡大・縮小（右下のつまみ）。縦横比を保つ。文字の大きさは変えず、折り返しが変わるだけ。画像は枠に合わせて大きさが変わる
// 選んだボックスが、すべて自由な位置のもの（矢印を除く）なら 'free'、すべて分割の中のものなら 'split'
function resizeKind() {
  const bs = (S.sel || []).map(findBox);
  if (!bs.length || bs.some((b) => !b || !b.src)) return null;
  if (bs.every((b) => b.free && b.kind !== 'arrow')) return 'free';
  if (bs.every((b) => !b.free)) return 'split';
  return null;
}
// 分割の中：選んだボックスを、その向きに分けている分割の中で伸び縮みさせる。右（下）の空きを縮めて広げ、縮めたら空きを作る（広げる）。
// 内側の並びに空きが無ければ、外側の並びで試す（無ければ、縮めることだけできる）
function resizePlan(paths, dir) {
  const slide = curSlide();
  const sel = (paths || []).map(findBox);
  if (!sel.length || sel.some((x) => !x || x.free)) return null;
  const chains = sel.map((s0) => {
    const out = [];
    for (let c = s0, A = c.parent ? findBox(c.parent) : null; A; c = A, A = c.parent ? findBox(c.parent) : null) {
      if (A.kind === 'split' && A.node?.split === dir && A.src) out.push({ A, c });
    }
    return out;
  });
  const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
  const S0 = (b) => (dir === 'rows' ? b.rect.y : b.rect.x);
  const depth = Math.max(0, ...chains.map((c) => c.length));
  let first = null;
  for (let lv = 0; lv < depth; lv++) {
    const groups = new Map();
    let ok = true;
    for (const ch of chains) {
      const hit = ch[Math.min(lv, ch.length - 1)];
      if (!hit) {
        ok = false;
        break;
      }
      const kids = slide.boxes.filter((b) => b.parent === hit.A.path);
      const k = kids.findIndex((x) => x.path === hit.c.path);
      if (kids.length !== (hit.A.node.children || []).length || k < 0) {
        ok = false;
        break;
      }
      const g = groups.get(hit.A.path) || { A: hit.A, kids, i: k, j: k };
      g.i = Math.min(g.i, k);
      g.j = Math.max(g.j, k);
      groups.set(hit.A.path, g);
    }
    if (!ok || !groups.size) continue;
    // 外側の分割で縮める（広げる）部分の中にある、内側の同じ向きの分割は外す。外側の部分が変われば、比（数）で分けた内側も
    // 一緒に変わるので、内側でもう一度変えると二重になり、内側の並びが外側からはみ出す（見出しと写真の段を一緒に選んだときなど）
    for (const [path, g] of [...groups]) {
      const r = Array.isArray(g.A.node?.ratio) ? g.A.node.ratio : null;
      if (r && r.some((v) => typeof v === 'string')) continue; // 長さで書いた内側は一緒に変わらない
      const outer = [...groups.values()].some((o) => o !== g && o.kids.slice(o.i, o.j + 1).some((kk) => kk.path !== g.A.path ? within(g.A, kk) : true) && g.A.path.startsWith(o.A.path + '.'));
      if (outer) groups.delete(path);
    }
    if (!groups.size) continue;
    let fmax = Infinity;
    for (const g of groups.values()) {
      const { kids, i, j } = g;
      g.gap = kids.length > 1 ? Math.max(0, S0(kids[1]) - (S0(kids[0]) + L(kids[0]))) : 0;
      // 広げる分・縮めた分をやりとりする空き：すぐ後ろの空き。無ければ、もっと後ろの空き（いちばん後ろのもの）。間のボックスは大きさを変えずにずれる
      g.ai = j + 1 < kids.length && isEmptySpace(kids[j + 1]) ? j + 1 : -1;
      for (let t = kids.length - 1; g.ai < 0 && t > j + 1; t--) if (isEmptySpace(kids[t])) g.ai = t;
      g.after = g.ai >= 0 ? kids[g.ai] : null;
      g.sum = kids.slice(i, j + 1).reduce((a, b) => a + L(b), 0);
      fmax = Math.min(fmax, g.after ? 1 + (L(g.after) + g.gap) / g.sum : 1);
    }
    const plan = { dir, groups: [...groups.values()], fmax };
    if (fmax > 1 + 1e-4) return plan;
    first ||= plan;
  }
  return first;
}
// つまみを動かした量から、倍率（縦横比を保つので 1 つ）。動かせる範囲に収める
function resizeFactor(rs, p0, p) {
  const r = rs.r0;
  const dx = p.x - p0.x;
  const dy = p.y - p0.y;
  let f = 1 + (dx * r.w + dy * r.h) / (r.w * r.w + r.h * r.h);
  const fmin = Math.max(pxToUnit(16) / Math.min(r.w, r.h), 0.05);
  let fmax = Infinity;
  if (rs.kind === 'split') {
    // 縦と横の両方で広げられる分だけ
    for (const k of ['cols', 'rows']) fmax = Math.min(fmax, rs.plans[k] ? rs.plans[k].fmax : 1);
  } else {
    const R = curSlide().rect;
    fmax = Math.min((R.x + R.w - r.x) / r.w, (R.y + R.h - r.y) / r.h);
  }
  f = Math.max(fmin, Math.min(fmax, f));
  return f;
}
async function applyResize(rs, f) {
  const u = S.layout.unit;
  if (rs.kind === 'free') {
    // 選んだ範囲の左上を中心に、位置と大きさを f 倍にする
    const r = rs.r0;
    const files = new Set();
    for (const b of (S.sel || []).map(findBox).filter(Boolean)) {
      const doc = S.files[b.src.file].doc;
      setProp(doc, b.src.path, 'x', round2(r.x + (b.rect.x - r.x) * f));
      setProp(doc, b.src.path, 'y', round2(r.y + (b.rect.y - r.y) * f));
      setProp(doc, b.src.path, 'w', round2(b.rect.w * f));
      setProp(doc, b.src.path, 'h', round2(b.rect.h * f));
      files.add(b.src.file);
    }
    await Promise.all([...files].map((x) => fileChanged(x)));
    return;
  }
  const sel = [...(S.sel || [])];
  const files = new Set();
  // 選んだボックスの上に重ねたテキストボックス（グラフの中の説明の文字など）：ボックスの中の同じ割合の位置についていかせる（大きさ・文字は変えない）
  const hostRect = (b) => alignRectOf(b);
  const riders = [];
  const selBoxes = sel.map(findBox).filter(Boolean);
  for (const fb of curSlide().boxes) {
    if (!fb.free || fb.kind === 'arrow' || !fb.src || sel.includes(fb.path)) continue;
    const cx = fb.rect.x + fb.rect.w / 2;
    const cy = fb.rect.y + fb.rect.h / 2;
    const hi = selBoxes.findIndex((b) => {
      const R = b.rect;
      return cx >= R.x && cx <= R.x + R.w && cy >= R.y && cy <= R.y + R.h;
    });
    if (hi < 0) continue;
    const H = hostRect(selBoxes[hi]);
    // テキストボックスは大きさを変えないので、どの点を、下のボックスの中の同じ割合の位置（相対位置）に移すかで結果が変わる。
    // 文字のそろえ方の点を移す（横：左そろえは左端、中央は真ん中、右そろえは右端。縦：上・中央・下）。文字が、縮めたあとも
    // ボックスの中の同じ割合の位置にそろって見えるように
    const al = fb.node?.align ?? fb.inherited?.align ?? 'left';
    const va = fb.node?.valign ?? fb.inherited?.valign ?? 'top';
    const kx = al === 'center' ? 0.5 : al === 'right' ? 1 : 0;
    const ky = va === 'middle' ? 0.5 : va === 'bottom' ? 1 : 0;
    riders.push({ path: fb.path, src: fb.src, hi, kx, ky, rx: (fb.rect.x + kx * fb.rect.w - H.x) / H.w, ry: (fb.rect.y + ky * fb.rect.h - H.y) / H.h });
  }
  // 縮めたときに、組の下に空きを作るしかない（組の中に受け取るボックスが無い）上下の並び：空きを作らず、あとで外側までさかのぼって下を上に詰める。
  // 空きを作ると、選んだボックスどうしの間が開き、並びがそろわない
  const later = [];
  // 縮めたあとの高さ：文字のあるボックスは、文字が入る高さより低くしない（文字の大きさは変えないため）。
  // 元で同じ高さ・同じ上端に並んでいたボックス（左右に並ぶ、文字の入ったボックスどうしなど）は、そろって同じ高さにする（いちばん高いものに合わせる）
  const fdoc = $('#frame').contentDocument;
  const tgtH = new Map();
  for (const b of selBoxes) {
    let h = b.rect.h * f;
    if (b.kind === 'text' && b.src && !b.free && String(b.node?.text ?? '').trim()) {
      const need = textNeed(b, fdoc);
      if (need && need > h) h = Math.min(need, b.rect.h);
    }
    tgtH.set(b.path, h);
  }
  for (const b of selBoxes) {
    for (const c of selBoxes) {
      if (c !== b && Math.abs(c.rect.y - b.rect.y) < 0.02 && Math.abs(c.rect.h - b.rect.h) < 0.02 && tgtH.get(c.path) > tgtH.get(b.path)) tgtH.set(b.path, tgtH.get(c.path));
    }
  }
  for (const plan of [rs.plans.cols, rs.plans.rows]) {
    if (!plan) continue;
    const dir = plan.dir;
    const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
    for (const g of plan.groups) {
      const { A, kids, i, j, gap } = g;
      const doc = S.files[A.src.file].doc;
      const seq = doc.getIn([...A.src.path, 'children'], true);
      if (!YAML.isSeq(seq)) continue;
      const r0 = Array.isArray(A.node?.ratio) && A.node.ratio.length === kids.length ? A.node.ratio : null;
      const ent = kids.map((k, n) => ({ len: L(k), str: !!(r0 && typeof r0[n] === 'string'), node: seq.items[n] }));
      // 上下の並びでは、選んだボックスは決めた高さに、それ以外は同じ割合で
      const newLen = (n) => (dir === 'rows' && tgtH.has(kids[n].path) ? tgtH.get(kids[n].path) : ent[n].len * f);
      let delta = 0;
      for (let n = i; n <= j; n++) delta += newLen(n) - ent[n].len;
      if (delta < 0 && !g.after && -delta - gap <= pxToUnit(3)) continue; // 空きを作れるほど縮めていない
      if (dir === 'rows' && delta < 0 && !g.after && i === j && kids[i].kind !== 'split') {
        later.push({ si: sel.indexOf(kids[i].path), h: newLen(i), g, ent: null });
      }
      for (let n = i; n <= j; n++) ent[n].len = newLen(n);
      if (g.after) {
        const a = g.ai;
        ent[a].len -= delta;
        if (ent[a].len < pxToUnit(3)) {
          // 空きを使い切った：空きのボックスを消し、間の gap の分もその前のボックスに回す
          ent[a - 1].len += ent[a].len + gap;
          ent[a] = null;
        }
      } else if (delta < 0) {
        ent.splice(j + 1, 0, { len: -delta - gap, str: false, node: doc.createNode({}), fresh: true });
      }
      const lt = later.find((x) => x.g === g);
      if (lt && lt.si >= 0) {
        // あとで下を詰める。詰められなかったときのために、空きを作る書き方を取っておく
        lt.write = () => {
          const kept = ent.filter(Boolean);
          seq.items = kept.map((x) => x.node);
          const ratio = kept.map((x) => (x.str ? `${round2(x.len)}${u}` : round4(x.len)));
          if (ratio.every((x) => typeof x === 'string')) {
            const fi = kept.findIndex((x) => x.fresh);
            ratio[fi >= 0 ? fi : kept.length - 1] = 1;
          }
          setProp(doc, A.src.path, 'ratio', ratio);
          return A.src.file;
        };
        continue;
      }
      const kept = ent.filter(Boolean);
      seq.items = kept.map((x) => x.node);
      const ratio = kept.map((x) => (x.str ? `${round2(x.len)}${u}` : round4(x.len)));
      if (ratio.every((x) => typeof x === 'string')) {
        const fi = kept.findIndex((x) => x.fresh);
        ratio[fi >= 0 ? fi : kept.length - 1] = 1;
      }
      setProp(doc, A.src.path, 'ratio', ratio);
      files.add(A.src.file);
    }
  }
  // 写真のまわりの余白（画像の余白）も同じ割合で変える。図をそのまま拡大・縮小したのと同じにする（写真の間のすき間も同じ割合で変わり、
  // 写真はボックスにぴったり入ったまま。余白だけ元のままだと、写真を入れる範囲の縦横比が変わり、写真のまわりに余りが出る）
  for (const b of selBoxes) {
    if (b.kind !== 'image' || !b.src || b.node?.image_padding == null) continue;
    const ip = b.node.image_padding;
    const sc = (v) => (typeof v === 'number' ? round2(v * f) : v);
    const nv = Array.isArray(ip) ? ip.map(sc) : sc(ip);
    setProp(S.files[b.src.file].doc, b.src.path, 'image_padding', nv);
    files.add(b.src.file);
  }
  await Promise.all([...files].map((x) => fileChanged(x)));
  // 下を詰める（上のものから）。詰めると分割の組み方が変わり、選んだボックスの場所（path）も変わるので、選択の何番目かで追う。⌘Z 1 回で戻る
  S.mergeHist = true;
  try {
    later.sort((a, b) => (findBox(S.sel[a.si])?.rect.y ?? 0) - (findBox(S.sel[b.si])?.rect.y ?? 0));
    for (const lt of later) {
      const b = findBox(S.sel[lt.si]);
      let r = b && b.rect.h - lt.h > 0.005 ? fitColumnBelow(b, round2(lt.h)) : null;
      if (r && r.then) r = await r;
      if (!r && lt.write) await fileChanged(lt.write());
    }
    // 重ねた文字を、ボックスについていかせる
    if (riders.length) {
      const fs = new Set();
      for (const rd of riders) {
        const fb = curSlide().boxes.find((x) => x.free && x.src && x.src.file === rd.src.file && JSON.stringify(x.src.path) === JSON.stringify(rd.src.path));
        const hb = findBox(S.sel[rd.hi]);
        if (!fb || !hb) continue;
        const H = hostRect(hb);
        const doc = S.files[fb.src.file].doc;
        setProp(doc, fb.src.path, 'x', round2(H.x + rd.rx * H.w - rd.kx * fb.rect.w));
        setProp(doc, fb.src.path, 'y', round2(H.y + rd.ry * H.h - rd.ky * fb.rect.h));
        fs.add(fb.src.file);
      }
      await Promise.all([...fs].map((x) => fileChanged(x)));
    }
  } finally {
    S.mergeHist = false;
  }
  const sel2 = [...(S.sel || [])];
  setSel(sel2.filter((p) => findBox(p)));
  applyView();
  renderProps();
}
// 空きとして使えるボックス：空のボックスか、中が空のボックスだけの枠
// 一度書いて消したボックスは text: '' が残り、種類は「文字」になる。文字が空で、画像・背景・枠線も無いボックスは、空きとみなす
function isBlankLeaf(x) {
  if (x.kind === 'empty') return true;
  if (x.kind !== 'text') return false;
  const n = x.node || {};
  return !hasBoxText(typeof n === 'string' ? { text: n } : n) && n.background == null && n.border == null;
}
function isEmptySpace(b) {
  if (!b) return false;
  if (b.kind !== 'split' && b.kind !== 'grid') return isBlankLeaf(b);
  const leaves = curSlide().boxes.filter((x) => x !== b && within(x, b) && !curSlide().boxes.some((y) => y.parent === x.path));
  return leaves.length > 0 && leaves.every(isBlankLeaf);
}
function slidePlan(paths, dir) {
  const slide = curSlide();
  const sel = (paths || []).map(findBox);
  if (!sel.length || sel.some((x) => !x || x.free)) return null;
  // 選んだボックスごとに、その向きに分けている分割を、内側から外側へ並べる
  const chains = sel.map((s0) => {
    const out = [];
    for (let c = s0, A = c.parent ? findBox(c.parent) : null; A; c = A, A = c.parent ? findBox(c.parent) : null) {
      if (A.kind === 'split' && A.node?.split === dir && A.src) out.push({ A, c });
    }
    return out;
  });
  const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
  const S0 = (b) => (dir === 'rows' ? b.rect.y : b.rect.x);
  // 内側の分割から順に試し、隣に空きのある段で動かす（内側の並びに空きが無ければ、外側の並びごと動かす）
  const depth = Math.max(...chains.map((c) => c.length));
  for (let lv = 0; lv < depth; lv++) {
    const groups = new Map();
    let ok = true;
    for (const ch of chains) {
      const hit = ch[Math.min(lv, ch.length - 1)];
      if (!hit) {
        ok = false;
        break;
      }
      const { A, c } = hit;
      const kids = slide.boxes.filter((b) => b.parent === A.path);
      const k = kids.findIndex((x) => x.path === c.path);
      if (kids.length !== (A.node.children || []).length || k < 0) {
        ok = false;
        break;
      }
      const g = groups.get(A.path) || { A, kids, i: k, j: k };
      g.i = Math.min(g.i, k);
      g.j = Math.max(g.j, k);
      groups.set(A.path, g);
    }
    if (!ok || !groups.size) continue;
    let maxPos = Infinity;
    let maxNeg = Infinity;
    for (const g of groups.values()) {
      const { kids, i, j } = g;
      g.gap = kids.length > 1 ? Math.max(0, S0(kids[1]) - (S0(kids[0]) + L(kids[0]))) : 0;
      // 動かす分をやりとりする空き：すぐ隣の空き。無ければ、同じ並びのもっと先の空き（間のボックスは大きさを変えずにずれる。
      // 下へ押し込むとき、すぐ下が文字や図でも、いちばん下の空きから取る）
      g.bi = i > 0 && isEmptySpace(kids[i - 1]) ? i - 1 : -1;
      for (let t = 0; g.bi < 0 && t < i - 1; t++) if (isEmptySpace(kids[t])) g.bi = t;
      g.ai = j + 1 < kids.length && isEmptySpace(kids[j + 1]) ? j + 1 : -1;
      for (let t = kids.length - 1; g.ai < 0 && t > j + 1; t--) if (isEmptySpace(kids[t])) g.ai = t;
      g.before = g.bi >= 0 ? kids[g.bi] : null;
      g.after = g.ai >= 0 ? kids[g.ai] : null;
      maxPos = Math.min(maxPos, g.after ? L(g.after) + g.gap : 0);
      maxNeg = Math.min(maxNeg, g.before ? L(g.before) + g.gap : 0);
    }
    if (maxPos > 1e-4 || maxNeg > 1e-4) return { dir, groups: [...groups.values()], maxPos, maxNeg };
  }
  return null;
}
// 同じ向きの分割の中に、同じ向きの分割が入っているとき（[画像, [画像, 空き]] など）、見た目を変えずに 1 つの並びにまとめる。
// 選んだボックスの上にある分割だけが対象。まとめたら、選んだボックスの新しい path を返す（何もしなければ null）
async function flattenForSel(paths, dirs = ['rows', 'cols']) {
  const slide = curSlide();
  let sel = [...(paths || [])];
  let changed = false;
  const files = new Set();
  for (let guard = 0; guard < 20; guard++) {
    // 選んだボックスの上にある分割 A のうち、親 P が同じ向きの分割で、A が分割の指定だけのもの
    let hit = null;
    for (const p of sel) {
      for (let c = findBox(p); c && c.parent; c = findBox(c.parent)) {
        const P = findBox(c.parent);
        if (c.kind !== 'split' || !P || P.kind !== 'split' || P.node?.split !== c.node?.split || !dirs.includes(c.node.split) || !c.src || !P.src || c.src.file !== P.src.file) continue;
        if (Object.keys(c.node || {}).some((k) => !k.startsWith('__') && !['split', 'ratio', 'children'].includes(k)) || P.node.gap != null) continue;
        hit = { A: c, P };
        break;
      }
      if (hit) break;
    }
    if (!hit) break;
    const { A, P } = hit;
    const doc = S.files[P.src.file].doc;
    const pseq = doc.getIn([...P.src.path, 'children'], true);
    const aseq = doc.getIn([...A.src.path, 'children'], true);
    if (!YAML.isSeq(pseq) || !YAML.isSeq(aseq)) break;
    const dir = P.node.split;
    const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
    const pk = curSlide().boxes.filter((b) => b.parent === P.path);
    const ak = curSlide().boxes.filter((b) => b.parent === A.path);
    const k = pk.findIndex((b) => b.path === A.path);
    if (k < 0 || pk.length !== pseq.items.length || ak.length !== aseq.items.length) break;
    const pr = Array.isArray(P.node.ratio) && P.node.ratio.length === pk.length ? P.node.ratio : null;
    const ar = Array.isArray(A.node.ratio) && A.node.ratio.length === ak.length ? A.node.ratio : null;
    const u = S.layout.unit;
    const ent = (b, r, i) => (r && typeof r[i] === 'string' ? `${round2(L(b))}${u}` : round4(L(b)));
    const ratio = [...pk.slice(0, k).map((b, i) => ent(b, pr, i)), ...ak.map((b, i) => ent(b, ar, i)), ...pk.slice(k + 1).map((b, i) => ent(b, pr, k + 1 + i))];
    if (ratio.every((x) => typeof x === 'string')) ratio[ratio.length - 1] = 1;
    pseq.items.splice(k, 1, ...aseq.items);
    setProp(doc, P.src.path, 'ratio', ratio);
    // 選んだボックスの path を付け替える（A の中 → P の中、A より後ろの兄弟は番号がずれる）
    const n = ak.length;
    sel = sel.map((p) => {
      const pre = `${P.path}.`;
      if (!p.startsWith(pre)) return p;
      const m = /^(\d+)(?:\.(\d+))?(.*)$/.exec(p.slice(pre.length));
      if (!m) return p;
      const i = +m[1];
      if (i < k) return p;
      if (i > k) return `${pre}${i + n - 1}${m[2] != null ? `.${m[2]}` : ''}${m[3]}`;
      return m[2] != null ? `${pre}${k + +m[2]}${m[3]}` : p;
    });
    files.add(P.src.file);
    changed = true;
    await Promise.all([...files].map((f) => fileChanged(f)));
    files.clear();
  }
  if (!changed) return null;
  setSel(sel.filter((p) => findBox(p)));
  applyView();
  return S.sel;
}
// 動かせないときの理由（いちばん内側の並びで、選んだボックスの両隣が何か）
function slideWhyNot(paths, dir) {
  const s0 = findBox((paths || [])[0]);
  if (!s0) return '選んだボックスが見つかりません';
  if (s0.free) return '自由な位置のボックスは、ふつうのドラッグで動かします';
  let c = s0;
  let A = c.parent ? findBox(c.parent) : null;
  while (A && !(A.kind === 'split' && A.node?.split === dir)) {
    c = A;
    A = c.parent ? findBox(c.parent) : null;
  }
  if (!A) return dir === 'cols' ? '左右に並べた分割の中にありません' : '上下に並べた分割の中にありません';
  const kids = curSlide().boxes.filter((b) => b.parent === A.path);
  const k = kids.findIndex((x) => x.path === c.path);
  const name = (b) => (!b ? '無し' : isEmptySpace(b) ? '空き' : { text: '文字のボックス', image: '画像のボックス', split: '分けた枠', grid: '格子', empty: '空き' }[b.kind] || b.kind);
  const [p, n] = dir === 'cols' ? ['左', '右'] : ['上', '下'];
  return `${p}隣は${name(kids[k - 1])}、${n}隣は${name(kids[k + 1])}です（空きのボックスが隣にあるときだけ動かせます）`;
}
async function applySlide(plan, d) {
  const { dir } = plan;
  const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
  const u = S.layout.unit;
  const files = new Set();
  const renames = []; // [分割の path, 選んだ範囲の最初の番号, ずれ]
  for (const g of plan.groups) {
    const { A, kids, i, j, gap } = g;
    const doc = S.files[A.src.file].doc;
    const seq = doc.getIn([...A.src.path, 'children'], true);
    if (!YAML.isSeq(seq)) return status('この分割は、ここでは動かせません（テンプレートの中の分割など）', true);
    const r0 = Array.isArray(A.node?.ratio) && A.node.ratio.length === kids.length ? A.node.ratio : null;
    const ent = kids.map((k, n) => ({ len: L(k), str: !!(r0 && typeof r0[n] === 'string'), node: seq.items[n] }));
    // 動かす向きの後ろ（d > 0 なら上・左）に空きを足し、動かす先の空きを縮める（先の空きは離れていてもよい。間のボックスはずれる）
    const growAt = d > 0 ? i - 1 : j + 1;
    const grow = d > 0 ? (g.bi === i - 1 ? g.before : null) : g.ai === j + 1 ? g.after : null;
    const shrink = d > 0 ? g.after : g.before;
    const shrinkAt = d > 0 ? g.ai : g.bi;
    const a = Math.abs(d);
    let add = a;
    if (shrink && L(shrink) - a < pxToUnit(3)) {
      // 空きを使い切った：空きのボックスを消す（間の gap の分も、反対側の空きに回す）
      ent[shrinkAt] = null;
      add = L(shrink) + gap;
    } else ent[shrinkAt].len -= a;
    let shiftIdx = 0;
    // 固定していない yaml のグラフを 1 つ動かすときは、空きを作らず、グラフのボックスを伸ばす（グラフは縦（横）に伸びて描き直される）
    const live = i === j && kids[i].kind === 'image' && isGraphSrc(String(kids[i].node?.image ?? '')) && kids[i].node?.graph_fixed == null;
    if (live) ent[i].len += add;
    else if (grow) ent[growAt].len += add;
    else if (add - gap > pxToUnit(3)) {
      // 反対側に空きが無ければ、空きのボックスを作る
      const e = { len: add - gap, str: false, node: doc.createNode({}), fresh: true };
      if (d > 0) {
        ent.splice(i, 0, e);
        shiftIdx = 1;
      } else ent.splice(j + 1, 0, e);
    }
    const kept = ent.filter(Boolean);
    if (d > 0 && ent[shrinkAt + shiftIdx] === null) {
      // 前に作った分で番号がずれるだけ（後ろの空きを消しても、選んだ範囲の番号は変わらない）
    }
    if (d < 0 && ent[shrinkAt] === null) shiftIdx = -1; // 前の空きを消したので、選んだ範囲の番号が 1 つ前にずれる
    seq.items = kept.map((x) => x.node);
    let ratio = kept.map((x) => (x.str ? `${round2(x.len)}${u}` : round4(x.len)));
    if (ratio.every((x) => typeof x === 'string')) ratio[kept.findIndex((x) => x.fresh) >= 0 ? kept.findIndex((x) => x.fresh) : kept.length - 1] = 1;
    setProp(doc, A.src.path, 'ratio', ratio);
    files.add(A.src.file);
    if (shiftIdx) renames.push([A.path, i, shiftIdx]);
  }
  // 選んでいたボックスの path（番号）を、ずれた分だけ直す
  const fix = (p) => {
    for (const [ap, i0, sh] of renames) {
      const pre = `${ap}.`;
      if (!p.startsWith(pre)) continue;
      const rest = p.slice(pre.length);
      const m = /^(\d+)(.*)$/.exec(rest);
      if (m && +m[1] >= i0) return `${pre}${+m[1] + sh}${m[2]}`;
    }
    return p;
  };
  const nextSel = (S.sel || []).map(fix);
  await Promise.all([...files].map((f) => fileChanged(f)));
  setSel(nextSel.filter((p) => findBox(p)));
  applyView();
  renderProps();
}
// 線が通るボックス：分ける位置（横に引けば始めた高さ）で、引いた範囲にかかるボックス。
// 始めた位置はボックスの中でなくてよい（境界の上・スライドの外から引き始めてよい）。端に触れるだけのボックスは分けない
function lineBoxes(b0, p0, p, dir) {
  const slide = curSlide();
  const out = [];
  const eps = 1e-6;
  const touch = pxToUnit(2);
  const lo = Math.min(dir === 'rows' ? p0.x : p0.y, dir === 'rows' ? p.x : p.y);
  const hi = Math.max(dir === 'rows' ? p0.x : p0.y, dir === 'rows' ? p.x : p.y);
  for (const b of slide?.boxes || []) {
    if (S.layer !== 'main' || !b.src || b.free || !['text', 'image', 'empty'].includes(b.kind)) continue;
    const r = b.rect;
    const on = dir === 'rows' ? r.y + eps < p0.y && p0.y < r.y + r.h - eps : r.x + eps < p0.x && p0.x < r.x + r.w - eps;
    const [a0, a1] = dir === 'rows' ? [r.x, r.x + r.w] : [r.y, r.y + r.h];
    if (on && a1 > lo + touch && a0 < hi - touch) out.push(b);
  }
  return out;
}
// ボックスの中身（文字・画像）が見えている位置の中心（スライドの単位）。測れなければ null
function contentCenter(b, dir) {
  if (b.kind === 'image') {
    const img = curSlide()?.elements.find((e) => e.path === b.path && e.type === 'image' && !e.background && !e.icon);
    if (!img) return null;
    return dir === 'rows' ? img.rect.y + img.rect.h / 2 : img.rect.x + img.rect.w / 2;
  }
  if (b.kind === 'text') {
    const doc = $('#frame')?.contentDocument;
    const el = doc && [...doc.querySelectorAll('.txt')].find((x) => x.dataset.path === b.path);
    const inner = el?.firstElementChild;
    const sec = el?.closest('section.slide');
    if (!inner || !sec || !S.layout) return null;
    const sr = sec.getBoundingClientRect();
    if (!(sr.width > 0 && sr.height > 0)) return null;
    let minL = Infinity;
    let maxR = -Infinity;
    let minT = Infinity;
    let maxB = -Infinity;
    const addRect = (q) => {
      if (q.width < 0.5 && q.height < 0.5) return;
      if (q.left < minL) minL = q.left;
      if (q.right > maxR) maxR = q.right;
      if (q.top < minT) minT = q.top;
      if (q.bottom > maxB) maxB = q.bottom;
    };
    const range = doc.createRange();
    const tw = doc.createTreeWalker(inner, NodeFilter.SHOW_TEXT);
    for (let tn = tw.nextNode(); tn; tn = tw.nextNode()) {
      if (!tn.nodeValue || !tn.nodeValue.trim()) continue;
      range.selectNodeContents(tn);
      for (const q of range.getClientRects()) addRect(q);
    }
    for (const im of inner.querySelectorAll('img')) addRect(im.getBoundingClientRect());
    if (!Number.isFinite(minL)) return null;
    return dir === 'rows'
      ? (((minT + maxB) / 2 - sr.top) / sr.height) * S.layout.height
      : (((minL + maxR) / 2 - sr.left) / sr.width) * S.layout.width;
  }
  return null;
}
// 線が通るボックスを、同じ位置でそれぞれ 2 つに分ける
async function splitAtLines(boxes, p0, dir) {
  setSel([]);
  // 1 つ分けると枠の組み方が変わり、ほかのボックスの番号や大きさがずれる（プレビューも描き直し中になる）。
  // そこで、分ける前に、線の上の各ボックスの真ん中の位置と、中身を残す側を覚えておき、分けるたびに、その位置のボックスを探し直す
  const cut = dir === 'rows' ? p0.y : p0.x;
  const spots = boxes.map((b) => {
    const c = contentCenter(b, dir);
    return {
      x: dir === 'rows' ? b.rect.x + b.rect.w / 2 : p0.x,
      y: dir === 'rows' ? p0.y : b.rect.y + b.rect.h / 2,
      at: c != null ? (c < cut ? 0 : 1) : null,
    };
  });
  let n = 0;
  for (const q of spots) {
    const b = (curSlide()?.boxes || []).find((x) => x.src && !x.free && ['text', 'image', 'empty'].includes(x.kind)
      && x.rect.x < q.x && q.x < x.rect.x + x.rect.w && x.rect.y < q.y && q.y < x.rect.y + x.rect.h);
    if (!b) continue;
    // 線が通るボックスをいくつ分けても、1 回の操作として記録する（⌘Z 1 回で全部戻る）
    if (n > 0) S.mergeHist = true;
    await splitAtLine(b, p0, dir, q.at);
    n++;
  }
  if (n > 1) status(`${n} 個のボックスを、同じ位置で分けました`);
}
function splitAtLine(b, p0, dir, at = null) {
  const r = b.rect;
  const t = Math.max(0.05, Math.min(0.95, dir === 'rows' ? (p0.y - r.y) / r.h : (p0.x - r.x) / r.w));
  setSel([]);
  // 中身（文字・画像）は、見えている位置の中心が線のどちら側にあるかで残す側を決める（測れないときは広い方に残す）
  if (at == null) {
    const c = contentCenter(b, dir);
    at = c != null ? (c < (dir === 'rows' ? p0.y : p0.x) ? 0 : 1) : (t < 0.5 ? 1 : 0);
  }
  return splitBox(b, dir, 2, 1, [round4(t), round4(1 - t)], at);
}

// ---- 分割の境界：境界の線をドラッグして、隣り合う 2 つの部分の長さを変える（ほかの部分の長さは変えない）
function splitEdgeAt(e) {
  const slide = curSlide();
  if (!slide || !S.view || S.layer !== 'main') return null;
  const { x, y } = canvasPoint(e);
  // 線（直線・矢印・曲線）オブジェクトの上では、分割の境界線ドラッグより線オブジェクトの選択・操作を優先する
  if (freeAt(slide, x, y)?.kind === 'arrow') return null;
  const tol = pxToUnit(5);
  let best = null;
  let end = null; // 並びのいちばん上・下（左・右）の縁。境界が無いときだけ使う
  for (const p of slide.boxes) {
    const dir = p.node?.split;
    if (p.kind !== 'split' || !p.src || p.free || (dir !== 'rows' && dir !== 'cols')) continue;
    const kids = slide.boxes.filter((b) => b.parent === p.path);
    if (kids.length < 2 || kids.length !== (p.node.children || []).length) continue;
    const R = p.rect;
    for (let i = 0; i + 1 < kids.length; i++) {
      const a = kids[i].rect;
      const b = kids[i + 1].rect;
      const at = dir === 'rows' ? (a.y + a.h + b.y) / 2 : (a.x + a.w + b.x) / 2;
      const hit = dir === 'rows' ? Math.abs(y - at) <= tol && x >= R.x && x <= R.x + R.w : Math.abs(x - at) <= tol && y >= R.y && y <= R.y + R.h;
      if (hit && (!best || p.depth > best.p.depth)) best = { p, kids, i, dir, at };
    }
    // いちばん上（左）の縁：内側へドラッグすると、先頭に新しい空きの行（列）を足す
    const first = kids[0].rect;
    const atS = dir === 'rows' ? first.y : first.x;
    const hitS = dir === 'rows' ? Math.abs(y - atS) <= tol && x >= first.x && x <= first.x + first.w : Math.abs(x - atS) <= tol && y >= first.y && y <= first.y + first.h;
    if (hitS && (!end || p.depth > end.p.depth)) end = { p, kids, i: 0, dir, at: atS, start: true };
    // いちばん下（右）の縁：ドラッグで縮めると、空いた分が新しい空きのボックスになる（resizeAlong）
    const last = kids[kids.length - 1].rect;
    const atE = dir === 'rows' ? last.y + last.h : last.x + last.w;
    const hitE = dir === 'rows' ? Math.abs(y - atE) <= tol && x >= last.x && x <= last.x + last.w : Math.abs(x - atE) <= tol && y >= last.y && y <= last.y + last.h;
    if (hitE && (!end || p.depth > end.p.depth)) end = { p, kids, i: kids.length - 1, dir, at: atE, end: true };
  }
  if (best || end) return best || end;
  // 上下（左右）に分けた中にないボックスの上・下（左・右）の縁：内側へドラッグすると、ボックスを分けて空きのボックスを足す
  for (const b of slide.boxes) {
    if (!b.src || b.free || !isLeaf(b)) continue;
    const r = b.rect;
    for (const dir of ['rows', 'cols']) {
      if (sizeCtrl(b, dir)) continue; // 分けた中にあるものは、上の境界・縁で扱う
      const atS = dir === 'rows' ? r.y : r.x;
      const hitS = dir === 'rows' ? Math.abs(y - atS) <= tol && x >= r.x && x <= r.x + r.w : Math.abs(x - atS) <= tol && y >= r.y && y <= r.y + r.h;
      if (hitS) return { p: null, leaf: b, kids: [b], i: 0, dir, at: atS, start: true };
      const at = dir === 'rows' ? r.y + r.h : r.x + r.w;
      const hit = dir === 'rows' ? Math.abs(y - at) <= tol && x >= r.x && x <= r.x + r.w : Math.abs(x - at) <= tol && y >= r.y && y <= r.y + r.h;
      if (hit) return { p: null, leaf: b, kids: [b], i: 0, dir, at, end: true };
    }
  }
  return null;
}
// 複数選択しているとき、同じ並びで連続する行（列）を選んでいるなら [先頭, 末尾] を返す
function edgeSelRange(ed, sel) {
  if (!ed.p || sel.length < 2) return null;
  const hits = [];
  for (let j = 0; j < ed.kids.length; j++) if (sel.some((b) => within(b, ed.kids[j]))) hits.push(j);
  if (!hits.length) return null;
  const a = hits[0];
  const b = hits[hits.length - 1];
  if (b - a + 1 !== hits.length) return null;
  return [a, b];
}
// この境界・外周をドラッグしたときの実効モードと対象範囲を決める。
// ・複数選択しているとき：選択範囲に含まれるものだけが動く。パネルでモードを選んでいればそれを使い、
//   選んでいなければ外周ラインは 'slide'、内側の境界線は 'ratio' を既定にする。
// ・未選択または 1 つだけ選択のとき：内側の境界線は常に 'ratio'（両隣のみ）、外周は常に 'margin'（接する 1 ボックスに余白を作る）。
function resolveEdgeOp(ed) {
  if (ed.leaf) {
    if (ed.multiBlock) return { mode: 'none' };
    return { mode: 'margin', side: ed.start ? 'before' : 'after', range: [0, 0] };
  }
  if (ed.multiBlock) return { mode: 'none' };
  if (ed.selRange) {
    const [a, b] = ed.selRange;
    let side = 'none';
    if (ed.start) side = a === 0 ? 'before' : 'none';
    else if (ed.end) side = b === ed.kids.length - 1 ? 'after' : 'none';
    else if (ed.i === b) side = 'after';
    else if (ed.i + 1 === a) side = 'before';
    else if (ed.i >= a && ed.i < b) side = 'inner';
    if (side === 'none') return { mode: 'none' };
    const isOuter = side === 'before' || side === 'after';
    let mode = S.edgeMode || (isOuter ? 'slide' : 'ratio');
    if (side === 'inner') mode = 'ratio';
    return { mode, side, range: [a, b] };
  }
  if (ed.start || ed.end) return { mode: 'margin', side: ed.start ? 'before' : 'after', range: [ed.i, ed.i] };
  return { mode: 'ratio', side: 'inner', range: [ed.i, ed.i] };
}
// 境界を pos まで動かしたときの位置（両側の部分が細くなりすぎないように止める）
function edgePos(ed, pos) {
  const op = resolveEdgeOp(ed);
  if (op.mode === 'none') return ed.at;
  const k = (b) => (ed.dir === 'rows' ? [b.rect.y, b.rect.h] : [b.rect.x, b.rect.w]);
  const m0 = pxToUnit(12);
  const need = (b) => (ed.dir === 'rows' ? textNeed(b) || 0 : 0);
  const minOf = (b) => (isEmptySpace(b) ? 0 : Math.max(m0, need(b)));
  if (op.mode === 'ratio') {
    if (ed.start || ed.end) return ed.at;
    const [s0] = k(ed.kids[ed.i]);
    const [s1, l1] = k(ed.kids[ed.i + 1]);
    const lo = Math.min(s0 + minOf(ed.kids[ed.i]), ed.at);
    const hi = Math.max(s1 + l1 - minOf(ed.kids[ed.i + 1]), ed.at);
    return Math.max(lo, Math.min(hi, pos));
  }
  const [a, b] = op.range;
  if (op.mode === 'slide') {
    let roomBefore = 0;
    for (let j = a - 1; j >= 0 && isEmptySpace(ed.kids[j]); j--) roomBefore += k(ed.kids[j])[1];
    let roomAfter = 0;
    for (let j = b + 1; j < ed.kids.length && isEmptySpace(ed.kids[j]); j++) roomAfter += k(ed.kids[j])[1];
    return Math.max(ed.at - roomBefore, Math.min(ed.at + roomAfter, pos));
  }
  let sum = 0;
  let minScale = 0;
  for (let j = a; j <= b; j++) {
    const lj = k(ed.kids[j])[1];
    sum += lj;
    if (lj > 0) minScale = Math.max(minScale, minOf(ed.kids[j]) / lj);
  }
  const shrinkMax = sum * (1 - Math.min(1, minScale));
  if (op.mode === 'margin') {
    if (op.side === 'before') return Math.max(ed.at, Math.min(ed.at + shrinkMax, pos));
    return Math.max(ed.at - shrinkMax, Math.min(ed.at, pos));
  }
  if (op.mode === 'trim') {
    if (op.side === 'after') {
      const lo = ed.end ? ed.at : ed.at - shrinkMax;
      const hi = !ed.end && isEmptySpace(ed.kids[b + 1]) ? ed.at + k(ed.kids[b + 1])[1] : ed.at;
      return Math.max(lo, Math.min(hi, pos));
    }
    const hi = ed.start ? ed.at : ed.at + shrinkMax;
    const lo = !ed.start && isEmptySpace(ed.kids[a - 1]) ? ed.at - k(ed.kids[a - 1])[1] : ed.at;
    return Math.max(lo, Math.min(hi, pos));
  }
  // mode === 'scale'
  if (op.side === 'after') {
    const lo = ed.at - shrinkMax;
    const hi = ed.end ? ed.at : Math.max(k(ed.kids[b + 1])[0] + k(ed.kids[b + 1])[1] - minOf(ed.kids[b + 1]), ed.at);
    return Math.max(lo, Math.min(hi, pos));
  }
  const hi = ed.at + shrinkMax;
  const lo = ed.start ? ed.at : Math.min(k(ed.kids[a - 1])[0] + minOf(ed.kids[a - 1]), ed.at);
  return Math.max(lo, Math.min(hi, pos));
}
function edgeGuide(ed, pos) {
  const R = (ed.p || ed.leaf).rect;
  return ed.dir === 'rows' ? { x1: R.x, y1: pos, x2: R.x + R.w, y2: pos } : { x1: pos, y1: R.y, x2: pos, y2: R.y + R.h };
}
// 複数のボックスを選んでいるときは、選んだボックスを含む分割のうち、同じ向きで同じ位置にある境界・外周もまとめて動かす。
// 複数選択中に選択外の線をドラッグした場合は動かさない（選択されたもののみが動く）
function linkedEdges(ed) {
  const sel = (S.sel || []).map(findBox).filter(Boolean);
  if (sel.length < 2) return [ed];
  if (!ed.p) {
    if (!sel.some((b) => b.path === ed.leaf?.path)) return [{ ...ed, multiBlock: true }];
    return [ed];
  }
  const slide = curSlide();
  const tol = pxToUnit(3);
  const out = [];
  for (const p of slide.boxes) {
    if (p.kind !== 'split' || !p.src || p.free || p.node?.split !== ed.dir) continue;
    if (!sel.some((b) => within(b, p))) continue;
    const kids = slide.boxes.filter((b) => b.parent === p.path);
    if (kids.length < 2 || kids.length !== (p.node.children || []).length) continue;
    const first = kids[0].rect;
    const atS = ed.dir === 'rows' ? first.y : first.x;
    if (Math.abs(atS - ed.at) <= tol) {
      const sub = { p, kids, i: 0, dir: ed.dir, at: atS, start: true };
      sub.selRange = edgeSelRange(sub, sel);
      if (resolveEdgeOp(sub).mode !== 'none') out.push(sub);
      continue;
    }
    const last = kids[kids.length - 1].rect;
    const atE = ed.dir === 'rows' ? last.y + last.h : last.x + last.w;
    if (Math.abs(atE - ed.at) <= tol) {
      const sub = { p, kids, i: kids.length - 1, dir: ed.dir, at: atE, end: true };
      sub.selRange = edgeSelRange(sub, sel);
      if (resolveEdgeOp(sub).mode !== 'none') out.push(sub);
      continue;
    }
    for (let i = 0; i + 1 < kids.length; i++) {
      const a = kids[i].rect;
      const b = kids[i + 1].rect;
      const at = ed.dir === 'rows' ? (a.y + a.h + b.y) / 2 : (a.x + a.w + b.x) / 2;
      if (Math.abs(at - ed.at) <= tol) {
        const sub = { p, kids, i, dir: ed.dir, at };
        sub.selRange = edgeSelRange(sub, sel);
        if (resolveEdgeOp(sub).mode !== 'none') out.push(sub);
      }
    }
  }
  if (!out.length) return [{ ...ed, multiBlock: true }];
  // 同じ向きの入れ子がある場合、外側と内側を二重に動かさない（最も深い対象のみ残す）
  const filtered = out.filter((e) => !out.some((o) => o !== e && o.p.path.startsWith(`${e.p.path}.`)));
  return filtered.length ? filtered : out;
}
// 動かす量。どの境界も、両側のボックスが細くなりすぎない範囲にする
function edgeDelta(eds, pos) {
  let d = pos - eds[0].at;
  for (const e of eds) {
    const ok = edgePos(e, e.at + d) - e.at;
    if (Math.abs(ok) < Math.abs(d)) d = ok;
  }
  return d;
}
function moveSplitEdges(eds, pos) {
  const d = edgeDelta(eds, pos);
  if (Math.abs(d) < 1e-4) return;
  if (eds.length === 1 && eds[0].leaf) {
    const e = eds[0];
    if (e.start) return splitOffStart(e.leaf, e.dir, d);
    const L = e.dir === 'rows' ? e.leaf.rect.h : e.leaf.rect.w;
    return splitOffEnd(e.leaf, e.dir, L + d);
  }
  const files = new Set();
  for (const e of eds) {
    applyEdgeOp(e, d);
    files.add(e.p.src.file);
  }
  return Promise.all([...files].map((f) => fileChanged(f)));
}
// items: [{ orig: number|null, len: number }] の並びで children・ratio・選択パスを更新する
function writeSplitItems(p, kids, items) {
  const u = S.layout.unit;
  const kept = items.filter((it) => it.orig == null || !isEmptySpace(kids[it.orig]) || it.len >= 0.01);
  const r0 = Array.isArray(p.node?.ratio) && p.node.ratio.length === kids.length ? p.node.ratio : null;
  const ratio = kept.map((it) => (it.orig == null || (r0 && typeof r0[it.orig] === 'string') ? `${round2(it.len)}${u}` : round4(it.len)));
  if (ratio.every((x) => typeof x === 'string')) {
    const j = kept.map((it, idx) => [it, idx]).reverse().find(([it]) => it.orig == null || isEmptySpace(kids[it.orig]))?.[1] ?? ratio.length - 1;
    ratio[j] = 1;
  }
  const doc = S.files[p.src.file].doc;
  const seq = doc.getIn([...p.src.path, 'children'], true);
  if (p.src.mode === 'direct' && YAML.isSeq(seq) && seq.items.length === kids.length) {
    const origNodes = [...seq.items];
    seq.items = kept.map((it) => {
      if (it.orig != null) return origNodes[it.orig];
      const emptyNode = doc.createNode({});
      emptyNode.flow = true;
      return emptyNode;
    });
  } else {
    const cur = plain(p.node.children || []);
    setProp(doc, p.src.path, 'children', kept.map((it) => (it.orig != null ? cur[it.orig] : {})));
  }
  setProp(doc, p.src.path, 'ratio', ratio);
  const pre = `${p.path}.`;
  const idxMap = new Map();
  kept.forEach((it, idx) => { if (it.orig != null) idxMap.set(it.orig, idx); });
  const remap = (x) => {
    if (!x.startsWith(pre)) return x;
    const rest = x.slice(pre.length).split('.');
    const next = idxMap.get(+rest[0]);
    if (next == null) return null;
    rest[0] = String(next);
    return pre + rest.join('.');
  };
  if (S.inline?.path) S.inline.path = remap(S.inline.path) || S.inline.path;
  setSel((S.sel || []).map(remap).filter(Boolean));
}
function applyEdgeOp(ed, d) {
  const op = resolveEdgeOp(ed);
  if (op.mode === 'none') return;
  const L = (x) => (ed.dir === 'rows' ? x.rect.h : x.rect.w);
  const items = ed.kids.map((kid, j) => ({ orig: j, len: L(kid) }));
  if (op.mode === 'ratio') {
    items[ed.i].len += d;
    items[ed.i + 1].len -= d;
    return writeSplitItems(ed.p, ed.kids, items);
  }
  const [a, b] = op.range;
  if (op.mode === 'slide') {
    if (d > 0) {
      let need = d;
      for (let j = b + 1; j < items.length && need > 1e-6 && isEmptySpace(ed.kids[j]); j++) {
        const take = Math.min(items[j].len, need);
        items[j].len -= take;
        need -= take;
      }
      if (a > 0 && isEmptySpace(ed.kids[a - 1])) items[a - 1].len += d;
      else items.splice(a, 0, { orig: null, len: d });
    } else {
      let need = -d;
      for (let j = a - 1; j >= 0 && need > 1e-6 && isEmptySpace(ed.kids[j]); j--) {
        const take = Math.min(items[j].len, need);
        items[j].len -= take;
        need -= take;
      }
      if (b + 1 < items.length && isEmptySpace(ed.kids[b + 1])) items[b + 1].len += -d;
      else items.splice(b + 1, 0, { orig: null, len: -d });
    }
    return writeSplitItems(ed.p, ed.kids, items);
  }
  const sum = items.slice(a, b + 1).reduce((s, it) => s + it.len, 0);
  if (!(sum > 0)) return;
  if (op.mode === 'margin') {
    const amt = Math.abs(d);
    const scale = Math.max(0, (sum - amt) / sum);
    for (let j = a; j <= b; j++) items[j].len *= scale;
    if (op.side === 'before') items.splice(a, 0, { orig: null, len: amt });
    else items.splice(b + 1, 0, { orig: null, len: amt });
    return writeSplitItems(ed.p, ed.kids, items);
  }
  if (op.mode === 'trim') {
    if (op.side === 'after') {
      const scale = (sum + d) / sum;
      for (let j = a; j <= b; j++) items[j].len *= scale;
      items[b + 1].len = Math.max(0, items[b + 1].len - d);
    } else {
      const scale = (sum - d) / sum;
      for (let j = a; j <= b; j++) items[j].len *= scale;
      items[a - 1].len = Math.max(0, items[a - 1].len + d);
    }
    return writeSplitItems(ed.p, ed.kids, items);
  }
  // mode === 'scale'
  if (op.side === 'after') {
    const scale = (sum + d) / sum;
    for (let j = a; j <= b; j++) items[j].len *= scale;
    if (d > 0) items[b + 1].len = Math.max(0, items[b + 1].len - d);
    else if (b + 1 < items.length && isEmptySpace(ed.kids[b + 1])) items[b + 1].len += -d;
    else items.splice(b + 1, 0, { orig: null, len: -d });
  } else {
    const scale = (sum - d) / sum;
    for (let j = a; j <= b; j++) items[j].len *= scale;
    if (d < 0) items[a - 1].len = Math.max(0, items[a - 1].len + d);
    else if (a > 0 && isEmptySpace(ed.kids[a - 1])) items[a - 1].len += d;
    else items.splice(a, 0, { orig: null, len: d });
  }
  return writeSplitItems(ed.p, ed.kids, items);
}

const normRect = (p, q) => ({ x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(q.x - p.x), h: Math.abs(q.y - p.y) });
// スライドの free: に 1 つ足し、それを選ぶ（テキストボックスなら、そのまま書けるようにする）
async function addFree(item) {
  const i = S.layout.slides.findIndex((s) => s.id === S.slideId);
  const doc = S.files['layout.yaml']?.doc;
  if (i < 0 || !doc) return;
  const node = doc.createNode(item);
  node.flow = true;
  const list = doc.getIn(['slides', i, 'free'], true);
  let k = 0;
  if (YAML.isSeq(list)) {
    k = list.items.length;
    list.items.push(node);
  } else {
    const seq = doc.createNode([]);
    seq.items.push(node);
    doc.setIn(['slides', i, 'free'], seq);
  }
  setTool(null);
  await fileChanged('layout.yaml');
  const p = `${S.slideId}/free${k}`;
  select(p);
  // 置いたテキストボックスは、選んだ状態にする（すぐ動かせる）。文字を打てば、そのまま入る
  if (item.arrow == null) {
    startInline({ focus: false });
    $('#frame').focus({ preventScroll: true });
  }
}
// ドラッグで動かした自由な要素を書き込む。end：線のその番号の点だけを動かす（0 は始点）。shift：横か縦にまっすぐ
function moveFree(box, dx, dy, end, shift) {
  if (box.kind === 'arrow') return edit(box, 'arrow', movedPts(box, dx, dy, end, shift).flat().map(round2));
  return editMany(box, [['x', round2(box.rect.x + dx)], ['y', round2(box.rect.y + dy)]]);
}
// ---- グループ：自由な位置のテキストボックス（親）から、十字のレールの上に子のテキストボックスを足す。
// 子は group: 親の id を持ち、親の左上を通る横の線か縦の線の上にだけ動かせる。親を動かすと、子も一緒に動く
const isFreeText = (b) => !!(b && b.free && b.src && b.kind !== 'arrow');
// テキストボックスの縁（内側の幅 6px の帯）の上か。縁はボックスを選ぶ・動かす所、内側は文字を書く所（PowerPoint と同じ）
const FREE_EDGE_PX = 6;
function onFreeEdge(b, e) {
  if (!isFreeText(b) || !S.ppu) return false;
  const p = unrot(b, canvasPoint(e));
  const band = FREE_EDGE_PX / (S.ppu * (S.view?.s || 1));
  const r = b.rect;
  const d = Math.min(p.x - r.x, r.x + r.w - p.x, p.y - r.y, r.y + r.h - p.y);
  return d >= -band && d <= band;
}
function groupParentOf(box) {
  const g = box?.node?.group;
  if (!g) return null;
  return curSlide().boxes.find((b) => isFreeText(b) && b.id === g && b.path !== box.path) || null;
}
function groupChildrenOf(box) {
  if (!box?.id) return [];
  return curSlide().boxes.filter((b) => isFreeText(b) && b.node?.group === box.id && b.path !== box.path);
}
// 子を動かすときの、レールに沿った移動量（親の左上を通る縦の線と横の線のうち、近いほうに乗せる）
function railDelta(d, dx, dy) {
  if (!d.rail) return { dx, dy };
  const r = d.box.rect;
  let nx = r.x + dx;
  let ny = r.y + dy;
  if (Math.abs(nx - d.rail.x) <= Math.abs(ny - d.rail.y)) nx = d.rail.x;
  else ny = d.rail.y;
  return { dx: nx - r.x, dy: ny - r.y };
}
// 自由な位置のテキストボックスを、スライドの外に出さない（縁で止める）。すでに外にあるときは、内側へ戻る向きだけ動かせる
function clampFree(box, { dx, dy }) {
  const r = box.rect;
  const W = S.layout.width;
  const H = S.layout.height;
  const fit = (v, d, len, max) => {
    const lo = Math.min(0, v);
    const hi = Math.max(max - len, v);
    return Math.min(Math.max(v + d, lo), Math.max(lo, hi)) - v;
  };
  return { dx: fit(r.x, dx, r.w, W), dy: fit(r.y, dy, r.h, H) };
}
// レールのガイド（親の左上を通る十字の線）
function railGuides(rail) {
  const W = S.layout.width;
  const H = S.layout.height;
  return { guides: [{ x1: 0, y1: rail.y, x2: W, y2: rail.y, dash: true }, { x1: rail.x, y1: 0, x2: rail.x, y2: H, dash: true }] };
}
// グループの親（親ならそれ自身）。グループに入っていなければ null
function groupRootOf(box) {
  if (!isFreeText(box)) return null;
  if (box.node?.group) return groupParentOf(box);
  return groupChildrenOf(box).length ? box : null;
}
// 子が親のどちらのレールに乗っているか：'rows'（縦の線＝上下に並ぶ）・'cols'（横の線＝左右に並ぶ）。親は null
const RAIL_EPS = 0.005;
function railAxis(root, b) {
  if (b.path === root.path) return null;
  if (Math.abs(b.rect.x - root.rect.x) < RAIL_EPS) return 'rows';
  if (Math.abs(b.rect.y - root.rect.y) < RAIL_EPS) return 'cols';
  return null;
}
// ⌘クリックで選べる組か。よければ { root, axis }、だめならエラーの文
function groupSelCheck(boxes) {
  if (boxes.some((b) => !isFreeText(b))) return 'グループのテキストボックスだけを、⌘クリックでいっしょに選べます';
  const roots = new Set(boxes.map((b) => groupRootOf(b)?.path || null));
  if (roots.has(null)) return 'グループに入っていないテキストボックスは、⌘クリックでいっしょに選べません';
  if (roots.size > 1) return '別のグループのテキストボックスは、いっしょに選べません';
  const root = groupRootOf(boxes[0]);
  const axes = new Set(boxes.map((b) => railAxis(root, b)).filter(Boolean));
  if (axes.size > 1) return '上下に並んだボックスと左右に並んだボックスは、いっしょに選べません';
  return { root, axis: [...axes][0] || null };
}
function groupMultiSelect(b) {
  const cur = (S.sel || []).map(findBox).filter(Boolean);
  if (cur.some((x) => x.path === b.path)) {
    const rest = cur.filter((x) => x.path !== b.path);
    setSel(rest.map((x) => x.path));
  } else {
    const next = cur.length ? [...cur, b] : [b];
    // ふつうのボックスもテキストボックスも、いっしょに選べる。等間隔モードは、同じグループの同じ並びを選んだときだけ（evenSel）
    setSel(next.map((x) => x.path));
  }
  applyView();
  renderProps();
}
// 等間隔モードの向き（親の group_even に書く。'rows' と 'cols' の両方を持てる）
function evenAxes(root) {
  const v = root?.node?.group_even;
  return Array.isArray(v) ? v : v ? [v] : [];
}
// 親と、その向きのレールに乗った子を、並びの順に
function evenMembers(root, axis) {
  const pos = axis === 'rows' ? 'y' : 'x';
  return [root, ...groupChildrenOf(root).filter((b) => railAxis(root, b) === axis)].sort((a, b) => a.rect[pos] - b.rect[pos]);
}
// 間隔 g（ボックスの縁と縁のあいだ）で並べたときの、各ボックスの位置。親は動かさない
function evenPositions(members, root, axis, g) {
  const pos = axis === 'rows' ? 'y' : 'x';
  const size = axis === 'rows' ? 'h' : 'w';
  const ri = members.findIndex((b) => b.path === root.path);
  const at = members.map((b) => b.rect[pos]);
  for (let i = ri + 1; i < members.length; i++) at[i] = at[i - 1] + members[i - 1].rect[size] + g;
  for (let i = ri - 1; i >= 0; i--) at[i] = at[i + 1] - g - members[i].rect[size];
  return at;
}
// 子 b を、並びの向きに target（位置）へ動かしたときの間隔（親は動かさず、間隔をそろえたまま広げる・縮める）
function evenGapFor(members, root, axis, b, target) {
  const pos = axis === 'rows' ? 'y' : 'x';
  const size = axis === 'rows' ? 'h' : 'w';
  const ri = members.findIndex((x) => x.path === root.path);
  const k = members.findIndex((x) => x.path === b.path);
  if (k < 0 || k === ri) return null;
  let g;
  if (k > ri) {
    let sum = 0;
    for (let j = ri; j < k; j++) sum += members[j].rect[size];
    g = (target - root.rect[pos] - sum) / (k - ri);
  } else {
    let sum = 0;
    for (let j = k; j < ri; j++) sum += members[j].rect[size];
    g = (root.rect[pos] - sum - target) / (ri - k);
  }
  return Math.max(0, g);
}
// 並びを書き込む（1 回の書き込みにまとめる）
function writeEven(members, axis, at) {
  const pos = axis === 'rows' ? 'y' : 'x';
  const files = new Set();
  members.forEach((b, i) => {
    if (Math.abs(b.rect[pos] - at[i]) < 1e-6) return;
    setProp(S.files[b.src.file].doc, b.src.path, pos, round2(at[i]));
    files.add(b.src.file);
  });
  return Promise.all([...files].map((f) => fileChanged(f)));
}
// 等間隔モードを入れる（いまの間隔の平均にそろえる）・外す
async function toggleEven(root, axis) {
  const axes = evenAxes(root);
  if (axes.includes(axis)) {
    const rest = axes.filter((a) => a !== axis);
    await edit(root, 'group_even', rest.length ? rest : undefined);
    return status('等間隔モードを外しました');
  }
  const members = evenMembers(root, axis);
  const pos = axis === 'rows' ? 'y' : 'x';
  const size = axis === 'rows' ? 'h' : 'w';
  const gaps = members.slice(1).map((b, i) => b.rect[pos] - (members[i].rect[pos] + members[i].rect[size]));
  const g = gaps.length ? Math.max(0, gaps.reduce((a, c) => a + c, 0) / gaps.length) : 0;
  const at = evenPositions(members, root, axis, g);
  members.forEach((b, i) => {
    if (b.path !== root.path && Math.abs(b.rect[pos] - at[i]) >= 1e-6) setProp(S.files[b.src.file].doc, b.src.path, pos, round2(at[i]));
  });
  setProp(S.files[root.src.file].doc, root.src.path, 'group_even', [...axes, axis]);
  await fileChanged(root.src.file);
  status(`等間隔モードにしました（間隔 ${fmt(g)} ${S.layout.unit}）。子をドラッグすると、親は動かさずに、間隔をそろえたまま広げたり縮めたりします`);
}
// 子 b が等間隔モードの並びに入っていれば、その並び { root, axis, members }
function evenPlanOf(b) {
  const root = groupRootOf(b);
  if (!root || root.path === b.path) return null;
  const axis = railAxis(root, b);
  if (!axis || !evenAxes(root).includes(axis)) return null;
  return { root, axis, members: evenMembers(root, axis) };
}
// 親の下・右・上・左の順に、レールの上の空いた場所を探して、親の文字と書式を写した子を置く
async function addGroupChild(box) {
  const { file, path } = box.src;
  const doc = S.files[file].doc;
  const slide = curSlide();
  let id = box.id;
  if (!id) {
    const used = new Set(slide.boxes.map((b) => b.id).filter(Boolean));
    let k = 1;
    while (used.has(`g${k}`)) k++;
    id = `g${k}`;
  }
  const P = box.rect;
  const W = S.layout.width;
  const H = S.layout.height;
  const others = slide.boxes.filter((b) => isFreeText(b) && b.path !== box.path).map((b) => b.rect);
  const hit = (a, b) => a.x < b.x + b.w - 1e-6 && b.x < a.x + a.w - 1e-6 && a.y < b.y + b.h - 1e-6 && b.y < a.y + a.h - 1e-6;
  let at = null;
  for (const [ux, uy] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) {
    for (let k = 1; !at; k++) {
      const r = { x: P.x + ux * k * P.w, y: P.y + uy * k * P.h, w: P.w, h: P.h };
      if (r.x < -1e-6 || r.y < -1e-6 || r.x + r.w > W + 1e-6 || r.y + r.h > H + 1e-6) break;
      if (!others.some((o) => hit(o, r))) at = r;
    }
    if (at) break;
  }
  if (!at) return status('親のボックスの上下左右に、子を置ける空きがありません', true);
  const child = plain(getJS(doc, path)) || {};
  delete child.id;
  // 最初の段落の頭の <space N>（効かない間隔）は写さない
  if (typeof child.text === 'string') child.text = child.text.replace(/^((?:<li(?:\s+hidden)?>|<space\s+[\d.]+\s*(?:pt)?\s*>)*)/i, (m) => m.replace(/<space\s+[\d.]+\s*(?:pt)?\s*>/gi, ''));
  Object.assign(child, { x: round2(at.x), y: round2(at.y), group: id });
  if (!box.id) setProp(doc, path, 'id', id);
  const list = doc.getIn(path.slice(0, -1), true);
  const node = doc.createNode(child);
  node.flow = true;
  list.items.push(node);
  const k = list.items.length - 1;
  await fileChanged(file);
  select(`${S.slideId}/free${k}`);
  status('グループに子のテキストボックスを追加しました（親の左上から上下左右の線の上だけを動きます）');
}
// 選んだテキストボックスをまとめて 1 つのグループにする（PowerPoint の「グループ化」）。
// 親は、選んだ中ですでに親のもの、無ければいちばん上（同じ高さなら左）のもの。ほかは子にする。
// 選んだボックスが別のグループの親なら、その子も新しいグループに入れる
function groupRoot(b) {
  return groupParentOf(b) || b;
}
function canMakeGroup(boxes) {
  if (boxes.length < 2 || !boxes.every(isFreeText)) return false;
  const roots = new Set(boxes.map((b) => groupRoot(b).path));
  return roots.size > 1;
}
async function makeGroup(boxes) {
  if (!canMakeGroup(boxes)) return;
  const slide = curSlide();
  const parent = boxes.find((b) => groupChildrenOf(b).length && !b.node?.group)
    || [...boxes].sort((a, c) => a.rect.y - c.rect.y || a.rect.x - c.rect.x)[0];
  const { file } = parent.src;
  const doc = S.files[file].doc;
  let id = parent.id;
  if (!id) {
    const used = new Set(slide.boxes.map((b) => b.id).filter(Boolean));
    let k = 1;
    while (used.has(`g${k}`)) k++;
    id = `g${k}`;
    setProp(doc, parent.src.path, 'id', id);
  }
  if (parent.node?.group) setProp(doc, parent.src.path, 'group', undefined);
  const kids = new Map();
  for (const b of boxes) {
    if (b.path === parent.path) continue;
    kids.set(b.path, b);
    for (const c of groupChildrenOf(b)) kids.set(c.path, c);
  }
  for (const c of groupChildrenOf(parent)) kids.delete(c.path);
  const files = new Set([file]);
  for (const b of kids.values()) {
    if (b.path === parent.path) continue;
    setProp(S.files[b.src.file].doc, b.src.path, 'group', id);
    files.add(b.src.file);
  }
  for (const f of files) await fileChanged(f);
  // ボックスの番号は変わらないので、同じものを選んだままにする
  setSel(boxes.map((b) => b.path).filter((x) => findBox(x)));
  applyView();
  renderProps();
  status(`${kids.size + 1} 個のテキストボックスを 1 つのグループにしました（親を動かすと全部が動きます。⌘Z で戻せます）`);
}
function leaveGroup(box) {
  return edit(box, 'group', undefined).then(() => status('グループから外しました（ふつうのテキストボックスになりました）'));
}
// 自由な位置の要素を動かす。親なら、グループの子も同じだけ動かす（まとめて 1 回で書き込む）
function moveFreeGroup(box, dx, dy) {
  const kids = groupChildrenOf(box);
  if (!kids.length) return moveFree(box, dx, dy);
  const { file } = box.src;
  for (const b of [box, ...kids]) {
    if (b.src.file !== file) continue;
    setProp(S.files[file].doc, b.src.path, 'x', round2(b.rect.x + dx));
    setProp(S.files[file].doc, b.src.path, 'y', round2(b.rect.y + dy));
  }
  return fileChanged(file);
}
// 矢印キーで動かす。グループの子は、十字のレールの上だけ。親は子を連れて動く
function nudgeFree(box, dx, dy, alone = false) {
  if (box.kind === 'arrow') return moveFree(box, dx, dy);
  // グループの子：ふつうはグループ全体を動かす。⌥ を押しながらのときだけ、その子をレールの上で動かす
  const root = groupParentOf(box);
  if (root && !alone && !evenPlanOf(box)) {
    const m = clampFree(box, { dx, dy });
    if (Math.abs(m.dx) < 1e-9 && Math.abs(m.dy) < 1e-9) return;
    return moveFreeGroup(root, m.dx, m.dy);
  }
  // 等間隔モードの並びの子：並びの向きの矢印で、間隔をそろえたまま広げる・縮める
  const ev = evenPlanOf(box);
  if (ev) {
    const d = ev.axis === 'rows' ? dy : dx;
    if (!d) return;
    const pos = ev.axis === 'rows' ? 'y' : 'x';
    const g = evenGapFor(ev.members, ev.root, ev.axis, box, box.rect[pos] + d);
    return writeEven(ev.members, ev.axis, evenPositions(ev.members, ev.root, ev.axis, g));
  }
  const par = groupParentOf(box);
  const m = clampFree(box, railDelta({ box, rail: par ? { x: par.rect.x, y: par.rect.y } : null }, dx, dy));
  if (Math.abs(m.dx) < 1e-9 && Math.abs(m.dy) < 1e-9) return;
  return moveFreeGroup(box, m.dx, m.dy);
}
function removeFree(box) {
  const { file, path } = box.src;
  // 確認は出さない（⌘Z で戻せる）
  S.files[file].doc.deleteIn(path);
  setSel([]);
  return fileChanged(file).then(() => status(box.kind === 'arrow' ? `${LINE_LABEL[box.line] || '線'}を消しました` : 'テキストボックスを消しました'));
}
// 線の種類を変える。矢印 ⇔ 直線は矢じりの有無、曲線は点を通る曲線（2 点の線は、真ん中に点を足して、その点で曲げられるようにする）
function setLineKind(box, kind) {
  const a = arrowEl(box);
  if (!a || box.line === kind) return;
  const pairs = [];
  if (kind === 'curve') {
    if (a.pts.length === 2) {
      const [p, q] = a.pts;
      pairs.push(['arrow', [p, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], q].flat().map(round2)]);
    }
    pairs.push(['curve', true]);
  } else {
    pairs.push(['curve', undefined]);
    // 曲線から直線・矢印に戻すときは、両端だけを残す
    if (a.pts.length > 2) pairs.push(['arrow', [a.pts[0], a.pts[a.pts.length - 1]].flat().map(round2)]);
    pairs.push(['head', kind === 'line' ? 'none' : undefined]);
  }
  return editMany(box, pairs);
}
const HEAD_OPTS = [['end', '終点'], ['start', '始点'], ['both', '両端'], ['none', 'なし']];
const HEAD_SIZE_OPTS = [['sm', '小'], ['med', '中'], ['lg', '大']];
// 線（矢印・直線・曲線）の設定欄：種類・位置・太さ・色・矢じり・光彩
function arrowFields(box) {
  const node = box.node || {};
  const a = arrowEl(box);
  const u = S.layout.unit;
  const fs = fieldset(LINE_LABEL[box.line] || '線');
  const setPt = (i, j, v) => {
    const c = ptsOf(a);
    c[i][j] = +v;
    edit(box, 'arrow', c.flat().map(round2));
  };
  const g = node.glow ? (node.glow === true ? {} : node.glow) : null;
  const setGlow = (k, v) => edit(box, 'glow', { color: g?.color ?? '#ffff00', size: g?.size ?? 6, opacity: g?.opacity ?? 1, [k]: v });
  const last = a.pts.length - 1;
  fs.append(
    row('種類', selectEl(Object.entries(LINE_LABEL), box.line, (v) => setLineKind(box, v))),
    row('始点', h2(numEl(round2(a.pts[0][0]), 'x', (v) => setPt(0, 0, v)), numEl(round2(a.pts[0][1]), 'y', (v) => setPt(0, 1, v)), u)),
    row('終点', h2(numEl(round2(a.pts[last][0]), 'x', (v) => setPt(last, 0, v)), numEl(round2(a.pts[last][1]), 'y', (v) => setPt(last, 1, v)), u)),
    row('太さ', h2(numEl(node.width ?? ARROW_DEFAULT.width, '', (v) => +v > 0 && edit(box, 'width', +v)), 'pt')),
    row('色', colorEl(node.color ?? ARROW_DEFAULT.color, (v) => edit(box, 'color', v || undefined))),
    row('矢じり', selectEl(HEAD_OPTS, a.head, (v) => edit(box, 'head', v === ARROW_DEFAULT.head ? undefined : v))),
  );
  if (a.head !== 'none') fs.append(row('矢じりの大きさ', selectEl(HEAD_SIZE_OPTS, a.headSize, (v) => edit(box, 'head_size', v === ARROW_DEFAULT.head_size ? undefined : v))));
  fs.append(row('光彩', checkEl('付ける', !!g, (on) => edit(box, 'glow', on ? { color: '#ffff00', size: 6, opacity: 1 } : undefined))));
  if (g) {
    fs.append(
      row('光彩の色', colorEl(g.color ?? '#ffff00', (v) => setGlow('color', v || '#ffff00'))),
      row('光彩の大きさ', h2(numEl(g.size ?? 6, '', (v) => +v > 0 && setGlow('size', +v)), 'pt')),
      row('光彩の透明度', h2(numEl(Math.round((1 - (g.opacity ?? 1)) * 100), '', (v) => setGlow('opacity', Math.max(0, Math.min(1, 1 - +v / 100)))), '%')),
    );
  }
  fs.append(h('p', 'note', 'プレビューで線をドラッグすると動かせます。選んだ線の白い丸（端や曲線の点）をドラッグすると、その点だけを動かします。上の青い丸をドラッグすると回します。Shift を押しながらだと、横か縦にまっすぐ動かします（回すときは 15° ずつ）。'));
  return fs;
}
// 書式のパネルの、回す角度の欄（小さな回転のアイコンと数字）
function rotField(box) {
  const g = h('span', 'rich-group rich-rot');
  const ic = h('span', 'pad-title');
  ic.title = '回転（時計回りの角度）';
  ic.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/></svg>';
  const inp = numEl(String(box.rotate || 0), '角度', (v) => {
    const d = ((((Math.round(+v || 0) + 180) % 360) + 360) % 360) - 180;
    return edit(box, 'rotate', d || undefined);
  }, '1');
  inp.className = 'rich-pad';
  g.append(ic, inp, h('span', 'pad-unit', '°'));
  return g;
}
// 自由な位置のテキストボックスの位置と大きさ
function freeRectFields(box) {
  const u = S.layout.unit;
  const fs = fieldset('位置と大きさ');
  const r = box.rect;
  fs.append(
    row('位置', h2(numEl(round2(r.x), 'x', (v) => edit(box, 'x', +v)), numEl(round2(r.y), 'y', (v) => edit(box, 'y', +v)), u)),
    row('大きさ', h2(numEl(round2(r.w), '幅', (v) => +v > 0 && edit(box, 'w', +v)), '×', numEl(round2(r.h), '高さ', (v) => +v > 0 && edit(box, 'h', +v)), u)),
    row('回転', h2(numEl(String(box.rotate || 0), '角度', (v) => {
      const d = ((((Math.round(+v || 0) + 180) % 360) + 360) % 360) - 180;
      return edit(box, 'rotate', d || undefined);
    }), '°（時計回り）')),
    h('p', 'note', 'ボックスの縁（文字の外側の余白）をドラッグすると動かせます。上の青い丸をドラッグすると回します（Shift を押しながらだと 15° ずつ）。'),
  );
  return fs;
}

function measureOverflow(doc) {
  const out = [];
  for (const box of doc.querySelectorAll('.txt')) {
    const inner = box.firstElementChild;
    const b = box.getBoundingClientRect();
    const i = inner.getBoundingClientRect();
    const overH = (i.height - b.height) / b.height;
    const overW = inner.scrollWidth - box.clientWidth > 0.5;
    if (overH > 0.005 || overW) {
      out.push({ level: 'error', path: box.dataset.path, msg: overW ? '文字が横にはみ出している（長い語）' : `文字がボックスの高さを ${Math.round(overH * 100)}% 超えている` });
    }
  }
  S.overflow = out;
}

// ---------------------------------------------------------------- 編集

function fileChanged(file) {
  S.histNav = false;
  // 自分で書き換えたとき（自動で高さを合わせた書き換えでないとき）は、「一度試した」記録を消す
  if (!S.mergeHist) S.autoFitTried?.clear();
  const f = S.files[file];
  f.text = stringify(f.doc);
  f.dirty = f.text !== S.saved?.[file];
  pushHistory();
  return rebuild();
}

// 書き換えるたびに、全てのファイルの中身を記録する（⌘Z で戻り、⌘⇧Z でやり直す）
function snapshot() {
  return Object.fromEntries(Object.entries(S.files).map(([k, f]) => [k, f.text]));
}

function pushHistory() {
  // 自動でボックスを文字の高さに合わせた書き換えは、きっかけになった変更と合わせて 1 回として記録する（⌘Z 1 回で両方戻る）
  if (S.mergeHist && S.histI > 0 && S.histI === S.hist.length - 1) {
    S.mergeHist = false;
    S.hist[S.histI] = snapshot();
    return;
  }
  S.mergeHist = false;
  S.hist = (S.hist || []).slice(0, (S.histI ?? -1) + 1);
  // 書き換える前の段階に、そのときの選択を覚えておく（⌘Z で戻したとき、選択も戻すため）。
  // 書き換えの途中で選択を変えていることがあるので、最後に描き終えたときの選択を使う
  if (S.hist[S.histI]) setHistSel(S.hist[S.histI], S.selStable ?? S.sel);
  S.hist.push(snapshot());
  if (S.hist.length > 300) S.hist.shift();
  S.histI = S.hist.length - 1;
}

// 履歴の段階に、選択を覚えさせる（ファイルの中身と混ざらないよう、列挙されない値にする）
function setHistSel(snap, sel) {
  Object.defineProperty(snap, 'sel', { value: [...(sel || [])], writable: true, configurable: true, enumerable: false });
}
function restoreHistory(i) {
  // いまの段階の選択を覚えてから移る（やり直したとき、選択も戻すため）
  if (S.hist[S.histI]) setHistSel(S.hist[S.histI], S.sel);
  const snap = S.hist[i];
  if (S.support) S.support.stale = true;
  S.histI = i;
  for (const [k, text] of Object.entries(snap)) S.files[k] = { text, doc: parse(text), dirty: text !== S.saved?.[k] };
  S.keepPanel = null;
  if (snap.sel) setSel(snap.sel);
  return rebuild().then((r) => {
    // 戻した形に無いボックスは、選択から外す
    if (snap.sel && (S.sel || []).some((p) => !findBox(p))) {
      setSel(S.sel.filter((p) => findBox(p)));
      applyView();
      renderProps();
    }
    return r;
  });
}

function undo() {
  if (!S.hist || S.histI <= 0) {
    S.undoing = false;
    return status('これ以上は戻せません');
  }
  S.autoFitTried?.clear(); // 戻したあとに同じ操作をし直したときも、高さを合わせ直す
  S.histNav = true;
  S.pendingFit = null;
  restoreHistory(S.histI - 1).then(() => status('元に戻しました')).finally(() => (S.undoing = false));
}

function redo() {
  if (!S.hist || S.histI >= S.hist.length - 1) {
    S.undoing = false;
    return status('これ以上はやり直せません');
  }
  S.autoFitTried?.clear();
  S.histNav = true;
  S.pendingFit = null;
  restoreHistory(S.histI + 1).then(() => status('やり直しました')).finally(() => (S.undoing = false));
}

// 選んだ枠の設定を 1 つ変える
const editOne = (box, key, value) => edit(box, key, value);
function edit(box, key, value) {
  const { file, path } = box.src;
  try {
    setProp(S.files[file].doc, path, key, value);
  } catch (e) {
    return status(`書き換えられません: ${e.message}`, true);
  }
  return fileChanged(file);
}

function editMany(box, pairs) {
  const { file, path } = box.src;
  // 画像を別のもの（または無し）に替えたら、前の画像の「図として固定」（graph_fixed）を外す。
  // 外さないと、前のグラフの固定 PNG を出し続けて、新しい画像が表示されない
  const n0 = box.node && typeof box.node === 'object' ? box.node : {};
  const img = pairs.find(([k]) => k === 'image');
  if (img && n0.graph_fixed != null && String(img[1] ?? '') !== String(n0.image ?? '') && !pairs.some(([k]) => k === 'graph_fixed')) {
    pairs = [...pairs, ['graph_fixed', undefined]];
  }
  for (const [k, v] of pairs) setProp(S.files[file].doc, path, k, v);
  return fileChanged(file);
}

// 型から来た値を YAML に書き戻すときに、内部の印（__src など）を外す
function plain(node) {
  if (node == null || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(plain);
  if (node.__scalar) return node.text;
  const out = {};
  for (const [k, v] of Object.entries(node)) if (!k.startsWith('__')) out[k] = plain(v);
  return out;
}

const CONTENT_KEYS = ['split', 'children', 'ratio', 'grid', 'items', 'image', 'crop', 'text'];

function changeKind(box, kind, imagePath) {
  const { file, path, mode } = box.src;
  const doc = S.files[file].doc;
  const fresh = {
    empty: {},
    split: { split: 'rows', children: [{}, {}] },
    grid: { grid: { rows: 2, cols: 2 }, items: [{}, {}, {}, {}] },
    image: { image: imagePath || S.assets[0] || '' },
    text: { text: '' },
  }[kind];
  if (mode === 'direct') {
    const cur = getJS(doc, path);
    const keep = cur && typeof cur === 'object' ? Object.fromEntries(Object.entries(cur).filter(([k]) => !CONTENT_KEYS.includes(k))) : {};
    replaceNode(doc, path, { ...keep, ...fresh });
  } else {
    // 型の値を打ち消すため、他の種類の中身は null にする
    for (const k of CONTENT_KEYS) setProp(doc, path, k, k in fresh ? fresh[k] : null);
  }
  return fileChanged(file);
}

// 枠を n 個に分ける。中身（と揃え方などの設定）は 1 つ目に移し、
// 枠そのものの設定（id・余白・背景・枠線）は外側に残す。表示の拡大はしない
// 外側の枠に残す設定（余白は残さない。外側の枠はクリックで選べず、見えない余白になるため）
const FRAME_KEYS = ['id', 'background', 'border'];
const MOVE_TO_CHILD = ['padding', 'background_inset'];
// at：中身（文字・画像）を入れる部分の番号
function splitBox(box, dir, n, cols = 1, ratio = null, at = 0) {
  const R = ratio ? { ratio } : {};
  // cols > 1：分けた各段を、さらに左右に cols 個に分ける（マス目で「行 × 列」を選んだとき）
  const grid = (kids, rest) => (cols > 1 ? kids.map((k, i) => ({ split: 'cols', children: [k, ...Array.from({ length: cols - 1 }, () => rest(i))] })) : kids);
  const { file, path, mode } = box.src;
  const doc = S.files[file].doc;
  if (S.layer === 'bg') {
    // 背景の枠を分けるときは、分けた枠のそれぞれに同じ背景を写す（見た目は変わらず、あとで 1 つずつ変えられる）
    const bg = plain((box.node || {}).background);
    const leaf = () => (bg != null ? { background: structuredClone(bg) } : {});
    const children = grid(Array.from({ length: n }, leaf), leaf);
    // 枠の余白は、分けた外側に残す（分けた枠は、余白の内側に並ぶ）
    const pad = plain((box.node || {}).padding);
    replaceNode(doc, path, { split: dir, ...R, ...(pad != null ? { padding: pad } : {}), children });
    return fileChanged(file);
  }
  let pn = plain(box.node || {});
  if (typeof pn === 'string') pn = { text: pn };
  const content = Object.fromEntries(Object.entries(pn || {}).filter(([k]) => !FRAME_KEYS.includes(k) && !MOVE_TO_CHILD.includes(k)));
  const pad = pn && typeof pn === 'object' && pn.padding != null ? { padding: pn.padding } : {};
  const hasContent = box.kind !== 'empty';
  // 余白は、分けた内側のボックスの 1 つずつに写す（選べば欄に見え、そこで直せる）
  const children = grid(Array.from({ length: n }, (_, i) => ({ ...(i === at && hasContent ? content : {}), ...structuredClone(pad) })), () => structuredClone(pad));
  if (mode === 'direct') {
    const cur = getJS(doc, path);
    const keep = cur && typeof cur === 'object' ? Object.fromEntries(Object.entries(cur).filter(([k]) => FRAME_KEYS.includes(k))) : {};
    replaceNode(doc, path, { ...keep, split: dir, ...R, children });
  } else {
    for (const k of CONTENT_KEYS) setProp(doc, path, k, null);
    if (pad.padding != null) setProp(doc, path, 'padding', 0);
    setProp(doc, path, 'split', dir);
    if (ratio) setProp(doc, path, 'ratio', ratio);
    setProp(doc, path, 'children', children);
  }
  return fileChanged(file);
}

// 枠そのものを消す。分割・格子の中の枠だけが対象。
// 分割の中の枠が 1 つだけ残ったら、分割をやめて、残った枠を外側の枠の位置に置く
function canRemove(box) {
  if (box?.free) return !!box.src;
  const parent = box.parent ? findBox(box.parent) : null;
  return !!(parent && parent.src && box.src && (parent.kind === 'split' || parent.kind === 'grid'));
}

function hasContent(box) {
  const slide = curSlide();
  const inside = (b) => b.path === box.path || (b.parent && inside(findBox(b.parent)));
  return slide.boxes.some((b) => (b.kind === 'image' || b.kind === 'text') && inside(b));
}

// ---- 分割の中の、選んだ範囲を正確に扱う
// 分割 lca の部分を、選んだボックス selSet で「全部選んだ／選んでいない」に分けて並べる。
// 一部だけ選んだ部分が同じ向きの分割なら、その中身を lca の並びに展開する（例：タイトル＋下の空き の組の、空きだけを選んだとき）。
// 返す並び：[{ node（YAML に書く中身）, ratio（比率の数か長さの文字列）, len（いまの長さ）, sel }]
const round4 = (x) => Math.round(x * 10000) / 10000;
const round2 = (x) => Math.round(x * 100) / 100;
function within(b, box) {
  for (let x = b; x; x = x.parent ? findBox(x.parent) : null) if (x.path === box.path) return true;
  return false;
}
function splitEntries(lca, selSet, opts = {}) {
  const u = S.layout.unit;
  const dir = lca.node.split;
  const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
  const slide = curSlide();
  const kids = slide.boxes.filter((b) => b.parent === lca.path);
  const n = kids.length;
  const doc = S.files[lca.src.file].doc;
  const written = lca.src.mode === 'direct' ? getJS(doc, [...lca.src.path, 'children']) : null;
  const nodes = Array.isArray(written) && written.length === n ? written : plain(lca.node.children || []);
  const ratio = Array.isArray(lca.node.ratio) && lca.node.ratio.length === n ? lca.node.ratio : Array(n).fill(1);
  const gap = toUnit(lca.node.gap ?? 0, u);
  // 比率 1 あたりの長さ
  let k = null;
  kids.forEach((b, i) => {
    if (k == null && typeof ratio[i] === 'number' && ratio[i] > 0) k = L(b) / ratio[i];
  });
  const state = (box) => {
    const ls = slide.boxes.filter((b) => isLeaf(b) && within(b, box));
    const c = ls.filter((l) => selSet.has(l.path)).length;
    return c === 0 ? 'none' : c === ls.length ? 'all' : 'part';
  };
  const out = [];
  const add = (box, node, r) => {
    const st = state(box);
    // opts.expandAll：全部選んだ組でも、同じ向きの組なら展開する（比率を部分ごとに出すため）
    const sameDir = node && typeof node === 'object' && node.split === dir && Array.isArray(node.children);
    if (st !== 'part' && !(opts.expandAll && st === 'all' && sameDir)) {
      out.push({ node, ratio: r, len: L(box), sel: st === 'all', box });
      return true;
    }
    // 一部だけ選んだ部分：同じ向きの分割で、名前・余白・背景などが付いていなければ、中身を展開する
    const nd = node && typeof node === 'object' ? node : null;
    const ok = ['split', 'ratio', 'children', 'gap', 'id', 'split_below'];
    if (!nd || nd.split !== dir || !Array.isArray(nd.children) || Object.entries(nd).some(([x, v]) => v != null && !ok.includes(x))) return false;
    if (Math.abs(toUnit(nd.gap ?? 0, u) - gap) > 1e-6) return false;
    const subs = slide.boxes.filter((b) => b.parent === box.path);
    if (subs.length !== nd.children.length) return false;
    const sr = Array.isArray(nd.ratio) && nd.ratio.length === subs.length ? nd.ratio : Array(subs.length).fill(1);
    for (let j = 0; j < subs.length; j++) {
      const r2 = typeof sr[j] === 'string' ? sr[j] : k ? round4(L(subs[j]) / k) : `${round2(L(subs[j]))}${u}`;
      if (!add(subs[j], nd.children[j], r2)) return false;
    }
    return true;
  };
  for (let i = 0; i < n; i++) if (!add(kids[i], nodes[i], ratio[i])) return null;
  const idx = out.map((e, i) => (e.sel ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return null;
  const i0 = idx[0];
  const i1 = idx[idx.length - 1];
  if (i1 - i0 + 1 !== idx.length) return null; // 選んだ部分が続いていない
  return { entries: out, i0, i1, gap, k, u };
}

// 左右（上下）に並ぶ部分が、どれも同じ位置で上下（左右）に分かれているとき、並びを組み替える。
// 例：[CA の上下の組, PCA の上下の組, ZPCA の上下の組] を左右に並べたもの
//   → [上段（CA・PCA・ZPCA を左右に）, 下段（下の空き 3 つを左右に）] を上下に並べたもの。見た目は変わらない
// 組み替えられないときは null を返す
// range（{ i0, i1 }）を渡すと、i0〜i1 番目の部分だけを 1 つの組にまとめて組み替え、ほかの部分はそのまま残す
// 例：[見出しの左右の組, 画像の左右の組, 文章] の上 2 段だけを、[左の列（見出し・画像）, 右の列] にする
function transposeSplit(lca, range = null) {
  if (!lca || lca.kind !== 'split' || !lca.src) return null;
  const D = lca.node.split;
  const P = D === 'rows' ? 'cols' : 'rows';
  const L = (b) => (P === 'rows' ? b.rect.h : b.rect.w);
  const slide = curSlide();
  const allKids = slide.boxes.filter((b) => b.parent === lca.path);
  const N = allKids.length;
  const { file, path, mode } = lca.src;
  const doc = S.files[file].doc;
  const written = mode === 'direct' ? getJS(doc, [...path, 'children']) : null;
  const allNodes = Array.isArray(written) && written.length === N ? written : plain(lca.node.children || []);
  if (allNodes.length !== N) return null;
  const allRatio = Array.isArray(lca.node.ratio) && lca.node.ratio.length === N ? plain(lca.node.ratio) : null;
  const sub = range && (range.i0 > 0 || range.i1 < N - 1);
  if (sub && (range.i0 < 0 || range.i1 >= N || range.i1 - range.i0 < 1)) return null;
  const kids = sub ? allKids.slice(range.i0, range.i1 + 1) : allKids;
  const nodes = sub ? allNodes.slice(range.i0, range.i1 + 1) : allNodes;
  const n = kids.length;
  const ok = ['split', 'ratio', 'children', 'gap', 'id', 'split_below'];
  const unit = S.layout.unit;
  const plainSplit = (nd) => nd && typeof nd === 'object' && nd.split === P && Array.isArray(nd.children) && !Object.entries(nd).some(([x, v]) => v != null && !ok.includes(x));
  // 部分 nd（ボックス b）の中身を、同じ向きの入れ子の組を開いて 1 列に並べる。[{ node, box, ratio }]。開けなければ null
  // 例：[見出し, [見出し, 空き]] → [見出し, 見出し, 空き]（入れ子の比率は、この列の比率 1 あたりの長さで直す）
  const flat = (nd, b, g0) => {
    const sb = slide.boxes.filter((x) => x.parent === b.path);
    if (sb.length !== nd.children.length) return null;
    const sr = Array.isArray(nd.ratio) && nd.ratio.length === sb.length ? nd.ratio : Array(sb.length).fill(1);
    let k = null;
    sb.forEach((x, j) => {
      if (k == null && typeof sr[j] === 'number' && sr[j] > 0) k = L(x) / sr[j];
    });
    const out = [];
    for (let j = 0; j < sb.length; j++) {
      const c = nd.children[j];
      if (plainSplit(c) && Math.abs(toUnit(c.gap ?? 0, unit) - g0) <= 1e-6) {
        const inner = flat(c, sb[j], g0);
        if (!inner) return null;
        for (const e of inner) out.push({ ...e, ratio: typeof e.ratio === 'string' ? e.ratio : k ? round4(L(e.box) / k) : `${round4(L(e.box))}${unit}` });
      } else out.push({ node: c, box: sb[j], ratio: sr[j] });
    }
    return out;
  };
  let gap0 = null;
  const flats = [];
  for (let i = 0; i < n; i++) {
    const nd = nodes[i];
    if (!plainSplit(nd)) return null;
    const g = toUnit(nd.gap ?? 0, unit);
    if (gap0 == null) gap0 = g;
    if (Math.abs(g - gap0) > 1e-6) return null;
    const f = flat(nd, kids[i], g);
    if (!f) return null;
    flats.push(f);
  }
  const m = flats[0]?.length;
  if (!m || m < 2 || flats.some((f) => f.length !== m)) return null;
  // 分かれ目の位置がそろっていること
  for (let i = 1; i < n; i++) for (let j = 0; j < m; j++) if (Math.abs(L(flats[i][j].box) - L(flats[0][j].box)) > 0.02) return null;
  const opened = flats.some((f, i) => f.length !== nodes[i].children.length);
  const r0 = opened ? flats[0].map((e) => e.ratio) : Array.isArray(nodes[0].ratio) && nodes[0].ratio.length === m ? nodes[0].ratio : null;
  const bandRatio = sub ? (allRatio || Array(N).fill(1)).slice(range.i0, range.i1 + 1) : allRatio;
  const bands = Array.from({ length: m }, (_, j) => ({
    split: D,
    ...(bandRatio ? { ratio: bandRatio } : {}),
    ...(lca.node.gap != null ? { gap: lca.node.gap } : {}),
    children: flats.map((f) => f[j].node),
  }));
  const content = { split: P, ...(r0 ? { ratio: r0 } : {}), ...(nodes[0].gap != null ? { gap: nodes[0].gap } : {}), children: bands };
  if (sub) {
    // 組み替えた組を、まとめた部分の位置に置く。組の長さは、まとめた部分の比率の和（長さで書いた部分があれば、いまの長さ）
    const u = S.layout.unit;
    const LD = (b) => (D === 'rows' ? b.rect.h : b.rect.w);
    const gap = toUnit(lca.node.gap ?? 0, u);
    const rr = allRatio || Array(N).fill(1);
    const part = rr.slice(range.i0, range.i1 + 1);
    const merged = part.every((x) => typeof x === 'number')
      ? round4(part.reduce((a, x) => a + x, 0))
      : `${round4(kids.reduce((a, b) => a + LD(b), 0) + gap * (n - 1))}${u}`;
    const children = [...allNodes.slice(0, range.i0), content, ...allNodes.slice(range.i1 + 1)];
    const ratio = [...rr.slice(0, range.i0), merged, ...rr.slice(range.i1 + 1)];
    keepOneFlexible(ratio, range.i0);
    setProp(doc, path, 'children', children);
    setProp(doc, path, 'ratio', ratio);
    return fileChanged(file);
  }
  if (mode === 'direct') {
    const cur = getJS(doc, path) || {};
    const keep = Object.fromEntries(Object.entries(cur).filter(([x]) => !CONTENT_KEYS.includes(x) && x !== 'gap'));
    replaceNode(doc, path, { ...keep, ...content });
  } else {
    setProp(doc, path, 'ratio', null);
    setProp(doc, path, 'gap', null);
    for (const [x, v] of Object.entries(content)) setProp(doc, path, x, v);
  }
  return fileChanged(file);
}

// 左右（上下）に並ぶ列の、上下（左右）の分け方の数がそろっていなくても、選んだ範囲の上端と下端（左端と右端）で
// どの列も分かれていれば、各列を「上・選んだ段・下」の 3 つに分けて、段ごとの左右の並びに組み替える。見た目は変わらない。
// 例：[[図, 空き, 空き], [図と文, 空き, 空き], [[ビーカー, 空き], 空き, 空き]] の 2 段目の空きを 3 つ選んだとき
// range（{ i0, i1 }）なら、その列だけを組み替え、ほかの列はそのまま残す。組み替えられないときは null
function bandSplit(lca, r, range = null) {
  if (!lca || lca.kind !== 'split' || !lca.src || lca.src.mode !== 'direct' || !r) return null;
  const D = lca.node.split;
  const P = D === 'rows' ? 'cols' : 'rows';
  const unit = S.layout.unit;
  const pos = (b) => (P === 'rows' ? b.rect.y : b.rect.x);
  const L = (b) => (P === 'rows' ? b.rect.h : b.rect.w);
  const top = P === 'rows' ? r.y : r.x;
  const bot = top + (P === 'rows' ? r.h : r.w);
  const tol = Math.max(0.02, (S.layout.width || 0) * 0.0005);
  const slide = curSlide();
  const allKids = slide.boxes.filter((b) => b.parent === lca.path);
  const N = allKids.length;
  const { file, path } = lca.src;
  const doc = S.files[file].doc;
  const allNodes = getJS(doc, [...path, 'children']);
  if (!Array.isArray(allNodes) || allNodes.length !== N) return null;
  const allRatio = Array.isArray(lca.node.ratio) && lca.node.ratio.length === N ? plain(lca.node.ratio) : Array(N).fill(1);
  const i0 = range ? range.i0 : 0;
  const i1 = range ? range.i1 : N - 1;
  if (i1 - i0 < 1) return null;
  const ok = ['split', 'ratio', 'children', 'gap', 'id', 'split_below'];
  const plainSplit = (nd) => nd && typeof nd === 'object' && nd.split === P && Array.isArray(nd.children) && !Object.entries(nd).some(([x, v]) => v != null && !ok.includes(x));
  // 列の中身を、同じ向きの入れ子を開いて 1 列に並べる（比率は、この列の比率 1 あたりの長さで直す）
  const flat = (nd, b, g0) => {
    const sb = slide.boxes.filter((x) => x.parent === b.path);
    if (sb.length !== nd.children.length) return null;
    const sr = Array.isArray(nd.ratio) && nd.ratio.length === sb.length ? nd.ratio : Array(sb.length).fill(1);
    let k = null;
    sb.forEach((x, j) => {
      if (k == null && typeof sr[j] === 'number' && sr[j] > 0) k = L(x) / sr[j];
    });
    const out = [];
    for (let j = 0; j < sb.length; j++) {
      const c = nd.children[j];
      if (plainSplit(c) && Math.abs(toUnit(c.gap ?? 0, unit) - g0) <= 1e-6) {
        const inner = flat(c, sb[j], g0);
        if (!inner) return null;
        for (const e of inner) out.push({ ...e, ratio: typeof e.ratio === 'string' ? e.ratio : k ? round4(L(e.box) / k) : `${round4(L(e.box))}${unit}` });
      } else out.push({ node: c, box: sb[j], ratio: sr[j] });
    }
    return out;
  };
  let gap0 = null;
  const cols = [];
  for (let i = i0; i <= i1; i++) {
    const nd = allNodes[i];
    if (!plainSplit(nd)) return null;
    const g = toUnit(nd.gap ?? 0, unit);
    if (gap0 == null) gap0 = g;
    if (Math.abs(g - gap0) > 1e-6) return null;
    const f = flat(nd, allKids[i], g);
    if (!f) return null;
    // 選んだ範囲の上端・下端で分かれているところ
    const a = f.findIndex((e) => Math.abs(pos(e.box) - top) <= tol);
    const z = f.findIndex((e) => Math.abs(pos(e.box) + L(e.box) - bot) <= tol);
    if (a < 0 || z < a) return null;
    cols.push([f.slice(0, a), f.slice(a, z + 1), f.slice(z + 1)]);
  }
  // どの列も、上・下の組があるか無いかがそろっていること
  for (const g of [0, 2]) if (new Set(cols.map((c) => c[g].length > 0)).size > 1) return null;
  const len = (es) => es.reduce((s2, e) => s2 + L(e.box), 0) + gap0 * Math.max(0, es.length - 1);
  const group = (es) => (es.length === 1 ? es[0].node : { split: P, ratio: es.map((e) => e.ratio), ...(gap0 ? { gap: `${round4(gap0)}${unit}` } : {}), children: es.map((e) => e.node) });
  const bands = [0, 1, 2].filter((g) => cols[0][g].length > 0);
  if (bands.length < 2) return null;
  const colRatio = allRatio.slice(i0, i1 + 1);
  const content = {
    split: P,
    ratio: bands.map((g) => round4(len(cols[0][g]))),
    ...(gap0 ? { gap: `${round4(gap0)}${unit}` } : {}),
    children: bands.map((g) => ({
      split: D,
      ratio: colRatio,
      ...(lca.node.gap != null ? { gap: lca.node.gap } : {}),
      children: cols.map((c) => group(c[g])),
    })),
  };
  if (range && (i0 > 0 || i1 < N - 1)) {
    const LD = (b) => (D === 'rows' ? b.rect.h : b.rect.w);
    const part = allRatio.slice(i0, i1 + 1);
    const gapD = toUnit(lca.node.gap ?? 0, unit);
    const merged = part.every((x) => typeof x === 'number')
      ? round4(part.reduce((s2, x) => s2 + x, 0))
      : `${round4(allKids.slice(i0, i1 + 1).reduce((s2, b) => s2 + LD(b), 0) + gapD * (i1 - i0))}${unit}`;
    const children = [...allNodes.slice(0, i0), content, ...allNodes.slice(i1 + 1)];
    const ratio = [...allRatio.slice(0, i0), merged, ...allRatio.slice(i1 + 1)];
    keepOneFlexible(ratio, i0);
    setProp(doc, path, 'children', children);
    setProp(doc, path, 'ratio', ratio);
  } else {
    const cur = getJS(doc, path) || {};
    const keep = Object.fromEntries(Object.entries(cur).filter(([x]) => !CONTENT_KEYS.includes(x) && x !== 'gap'));
    replaceNode(doc, path, { ...keep, ...content });
  }
  return fileChanged(file);
}

// 選んだ範囲がそのままでは扱えないとき、並びを組み替えてから、同じ範囲を選び直して fn をやり直す
// 分割 lca の部分のうち、lca と同じ向きの分割（名前・余白・背景などの付いていないもの）を開き、その中身を lca の部分として 1 段に並べる。
// 見た目（各ボックスの位置と大きさ）は変えない。比率は、lca の比率 1 あたりの長さで直す（比率の部分が無ければ長さで書く）。開くものが無ければ null
function flattenSameDir(lca) {
  if (!lca || lca.kind !== 'split' || !lca.src) return null;
  const D = lca.node.split;
  const L = (b) => (D === 'rows' ? b.rect.h : b.rect.w);
  const unit = S.layout.unit;
  const slide = curSlide();
  const kids = slide.boxes.filter((b) => b.parent === lca.path);
  const N = kids.length;
  const { file, path, mode } = lca.src;
  const doc = S.files[file].doc;
  const written = mode === 'direct' ? getJS(doc, [...path, 'children']) : null;
  const nodes = Array.isArray(written) && written.length === N ? written : plain(lca.node.children || []);
  if (nodes.length !== N) return null;
  const ratio = Array.isArray(lca.node.ratio) && lca.node.ratio.length === N ? plain(lca.node.ratio) : Array(N).fill(1);
  const gap0 = toUnit(lca.node.gap ?? 0, unit);
  let k = null;
  kids.forEach((b, i) => {
    if (k == null && typeof ratio[i] === 'number' && ratio[i] > 0) k = L(b) / ratio[i];
  });
  const ok = ['split', 'ratio', 'children', 'gap', 'split_below'];
  const conv = (b) => (k ? round4(L(b) / k) : `${round2(L(b))}${unit}`);
  const list = [];
  let opened = false;
  for (let i = 0; i < N; i++) {
    const nd = nodes[i];
    const subs = slide.boxes.filter((b) => b.parent === kids[i].path);
    const plainSame = nd && typeof nd === 'object' && nd.split === D && Array.isArray(nd.children) && nd.children.length === subs.length
      && !Object.entries(nd).some(([x, v]) => v != null && !ok.includes(x)) && Math.abs(toUnit(nd.gap ?? 0, unit) - gap0) <= 1e-6;
    if (!plainSame) {
      list.push({ node: nd, ratio: ratio[i] });
      continue;
    }
    opened = true;
    const sr = Array.isArray(nd.ratio) && nd.ratio.length === subs.length ? nd.ratio : Array(subs.length).fill(1);
    subs.forEach((b, j) => list.push({ node: nd.children[j], ratio: typeof sr[j] === 'string' ? sr[j] : conv(b) }));
  }
  if (!opened) return null;
  return writeEntries(lca, list);
}

function retryAfterTranspose(lca, fn) {
  const r = selectionRect();
  // 全部の部分を組み替えられなければ、選んだ範囲にかかる部分だけを組み替える。
  // それもできなければ、選んだ範囲の上端と下端で、各列を「上・選んだ段・下」に分けて組み替える
  const hit = r && lca ? curSlide().boxes.filter((b) => b.parent === lca.path).map((b, i) => (overlaps(b.rect, r) ? i : -1)).filter((i) => i >= 0) : [];
  const rng = hit.length >= 2 ? { i0: hit[0], i1: hit[hit.length - 1] } : null;
  const done = transposeSplit(lca) || (rng ? transposeSplit(lca, rng) : null) || (rng ? bandSplit(lca, r, rng) : null);
  if (!done) {
    // 組み替えられないとき：同じ向きの分割が入れ子になっていれば（上下に分けた中をさらに上下に分けたなど）、
    // 1 段に平らにしてから（見た目は変わらない）、もう一度組み替える。⌘Z 1 回で全部戻る
    const fl = r ? flattenSameDir(lca) : null;
    if (!fl) return null;
    return fl.then(() => {
      const e = 0.02;
      const inside = curSlide().boxes.filter((b) => isLeaf(b) && b.rect.x >= r.x - e && b.rect.y >= r.y - e && b.rect.x + b.rect.w <= r.x + r.w + e && b.rect.y + b.rect.h <= r.y + r.h + e);
      setSel(inside.map((b) => b.path));
      S.mergeHist = true;
      const again = retryAfterTranspose(findBox(lca.path), fn);
      if (!again) S.mergeHist = false;
      return again || status('この範囲は、まとめられません。', true);
    });
  }
  return done.then(() => {
    const e = 0.02; // 組み替えで長さを丸めた分のずれを許す（transposeSplit の判定と同じ）
    const inside = curSlide().boxes.filter((b) => isLeaf(b) && b.rect.x >= r.x - e && b.rect.y >= r.y - e && b.rect.x + b.rect.w <= r.x + r.w + e && b.rect.y + b.rect.h <= r.y + r.h + e);
    setSel(inside.map((b) => b.path));
    applyView();
    renderProps();
    return fn();
  });
}

// ---- 複製して追加
// 中身の無いボックス（空き）か
function isEmptyNode(n) {
  if (n == null) return true;
  if (typeof n !== 'object' || Array.isArray(n)) return false;
  return !['text', 'image', 'split', 'grid', 'children', 'items'].some((k) => n[k] != null);
}

// 選んだ範囲が、上下の並びの中の「横いっぱいの行」になっているかを調べ、複製の段取りを返す。
// 複製した行の分だけ下のボックスを下にずらし、その分は、下のほうの空きのボックスを縮めて埋める。
// 空きが足りない（スライドからはみ出す）ときや、行全体を選んでいないときは null
// 選んだボックスが、上下の並びの中の「横いっぱいの行」になっているとき、その上下の並びを返す
function rowSplitOf(boxes, selSet) {
  const slide = curSlide();
  const full = (b) => slide.boxes.filter((x) => isLeaf(x) && within(x, b)).every((l) => selSet.has(l.path));
  const isRows = (b) => b && b.kind === 'split' && b.node?.split === 'rows' && b.src;
  const a = boxes.length === 1 ? boxes[0] : commonAncestor(boxes);
  if (!a) return null;
  if (isRows(a) && !full(a)) return a;
  let x = a;
  for (;;) {
    if (!full(x) || !x.parent) return null;
    const p = findBox(x.parent);
    if (isRows(p)) return p;
    x = p;
  }
}

// ⌘ドラッグで行を入れ替える段取り：選んだ行（横いっぱい）と、その上下の並びの部分の一覧
function rowSwapPlan() {
  const sel = S.sel || [];
  if (!sel.length) return null;
  const boxes = sel.map(findBox).filter(Boolean);
  const selSet = new Set(sel);
  const R = rowSplitOf(boxes, selSet);
  if (!R) return null;
  const r = splitEntries(R, selSet);
  return r ? { R, r } : null;
}

// 選んだ行と、t を含む行を入れ替える（行の高さも一緒に動く）
function swapRows(plan, t) {
  const { R, r } = plan;
  const { entries, i0, i1 } = r;
  const j = entries.findIndex((e) => e.box && within(t, e.box));
  if (j < 0) return status('この行とは入れ替えられません（同じ上下の並びの中の行に落としてください）。', true);
  if (j >= i0 && j <= i1) return;
  const block = entries.slice(i0, i1 + 1);
  const list = j > i1
    ? [...entries.slice(0, i0), entries[j], ...entries.slice(i1 + 1, j), ...block, ...entries.slice(j + 1)]
    : [...entries.slice(0, j), ...block, ...entries.slice(j + 1, i0), entries[j], ...entries.slice(i1 + 1)];
  return writeEntries(R, list).then(() => status('行を入れ替えました'));
}

// ドラッグ中、落とす先の行を示す
function rowDropTarget(plan, t) {
  if (!t) return null;
  const e = plan.r.entries.find((x) => x.box && within(t, x.box));
  if (!e) return null;
  const k = plan.r.entries.indexOf(e);
  return k >= plan.r.i0 && k <= plan.r.i1 ? null : e.box;
}

function dupPlan() {
  const sel = S.sel || [];
  const slide = curSlide();
  if (!sel.length || !slide) return null;
  const boxes = sel.map(findBox).filter(Boolean);
  if (!boxes.length) return null;
  const selSet = new Set(sel);
  const full = (b) => slide.boxes.filter((x) => isLeaf(x) && within(x, b)).every((l) => selSet.has(l.path));
  const isRows = (b) => b && b.kind === 'split' && b.node?.split === 'rows' && b.src;
  const R = rowSplitOf(boxes, selSet);
  // 空きが足りなければ、外側の上下の並びでも探す
  for (let anc = R; isRows(anc); anc = anc.parent ? findBox(anc.parent) : null) {
    const r = splitEntries(anc, selSet);
    if (!r) break;
    const part = r.entries.slice(r.i0, r.i1 + 1);
    const D = part.reduce((s2, e) => s2 + e.len, 0) + r.gap * part.length;
    const room = r.entries.slice(r.i1 + 1).filter((e) => isEmptyNode(e.node)).reduce((s2, e) => s2 + e.len, 0);
    if (D <= room + 1e-6) return { anc, r, D };
  }
  return partDupPlan(boxes, selSet);
}

// 行の一部（左右に並ぶうちのいくつか）を選んだとき：選んだボックスを、同じ横の位置・幅・高さで、すぐ下に新しい行として足す。
// 新しい行の、選んでいない場所は空きにする。足した高さの分は、下のほうの空きを縮めて埋める（外側の上下の並びでも探す）
function partDupPlan(boxes, selSet) {
  const slide = curSlide();
  const u = selectionUnit();
  if (!u) return null;
  const target = u.kind === 'range' ? u.lca : u.box;
  if (!target?.src) return null;
  const unit = S.layout.unit;
  const sr = selectionRect();
  const D = sr.h;
  const kidsOf = (b) => slide.boxes.filter((x) => x.parent === b.path);
  const leavesOf = (b) => slide.boxes.filter((x) => isLeaf(x) && within(x, b)).map((x) => x.path);
  const copyOf = (b) => {
    let n = writtenNode(b);
    if (typeof n === 'string') n = { text: n };
    return stripIds(n);
  };
  // 左右の余白だけを残す（上下の余白は、新しい行の高さに入れない）
  const sidePad = (b) => {
    const p = parseBox(b.node?.padding, unit);
    return p.l || p.r ? { padding: [0, round4(p.r), 0, round4(p.l)] } : {};
  };
  // b の中の、選んだ所だけを写した形（左右の並びは、ほかを空きにして位置と幅を保つ。上下の並びは、選んだ所を含む部分だけを残す）
  const skel = (b) => {
    if (b.path === target.path) {
      if (u.kind === 'node') return copyOf(b);
      const ks = kidsOf(b);
      const n = b.node;
      return {
        split: n.split,
        ...(Array.isArray(n.ratio) && n.ratio.length === ks.length ? { ratio: plain(n.ratio) } : {}),
        ...(n.gap != null ? { gap: n.gap } : {}),
        ...sidePad(b),
        children: ks.map((k, i) => (i >= u.i0 && i <= u.i1 ? copyOf(k) : {})),
      };
    }
    if (b.kind !== 'split') return null;
    const ks = kidsOf(b);
    const c = ks.find((k) => within(target, k));
    if (!c) return null;
    const inner = skel(c);
    if (!inner) return null;
    const n = b.node;
    if (n.split === 'rows') {
      const pad = sidePad(b);
      return pad.padding ? { split: 'rows', ...pad, children: [inner] } : inner;
    }
    return {
      split: 'cols',
      ...(Array.isArray(n.ratio) && n.ratio.length === ks.length ? { ratio: plain(n.ratio) } : {}),
      ...(n.gap != null ? { gap: n.gap } : {}),
      ...sidePad(b),
      children: ks.map((k) => (k === c ? inner : {})),
    };
  };
  // 選んだ所を含む上下の並びを、内側から外側へ。下に十分な空きがあるところに足す
  for (let anc = target.parent ? findBox(target.parent) : null; anc; anc = anc.parent ? findBox(anc.parent) : null) {
    if (anc.kind !== 'split' || anc.node?.split !== 'rows' || !anc.src) continue;
    const E = kidsOf(anc).find((k) => within(target, k));
    if (!E) continue;
    const r = splitEntries(anc, new Set(leavesOf(E)));
    if (!r) continue;
    const room = r.entries.slice(r.i1 + 1).filter((e) => isEmptyNode(e.node)).reduce((s2, e) => s2 + e.len, 0);
    if (D + r.gap > room + 1e-6) continue;
    const node = skel(E);
    if (!node) return null;
    return { anc, r, D: D + r.gap, copies: [{ node, ratio: `${round4(D)}${unit}`, len: D }] };
  }
  return null;
}

function duplicateRow() {
  const plan = dupPlan();
  if (!plan) return status('複製できません（下の空きが足りません）。', true);
  const { anc, r, D } = plan;
  const { entries, i0, i1, gap, k, u } = r;
  // 複製は、元と同じ長さに固定する（中の名前は外す）
  const copies = plan.copies || entries.slice(i0, i1 + 1).map((e) => ({ node: stripIds(structuredClone(e.node ?? {})), ratio: `${round2(e.len)}${u}`, len: e.len }));
  const after = entries.slice(i1 + 1).map((e) => ({ ...e }));
  // 下のほうの空きから縮める
  let need = D;
  for (let j = after.length - 1; j >= 0 && need > 1e-6; j--) {
    const e = after[j];
    if (!isEmptyNode(e.node)) continue;
    if (e.len <= need + 1e-6) {
      need -= e.len + gap;
      e.drop = true;
      continue;
    }
    if (typeof e.ratio === 'string' || !k) e.ratio = `${round2(e.len - need)}${u}`;
    else e.ratio = round4(e.ratio - need / k);
    need = 0;
  }
  const list = [...entries.slice(0, i1 + 1), ...copies, ...after.filter((e) => !e.drop)];
  return writeEntries(anc, list).then(() => status('複製して追加しました'));
}

// 並びを分割 lca に書き戻す。1 つだけになったら、分割をやめてその 1 つを lca の位置に置く
function writeEntries(lca, list) {
  const { file, path, mode } = lca.src;
  const doc = S.files[file].doc;
  if (list.length === 1) {
    let child = list[0].node;
    if (typeof child === 'string') child = { text: child };
    child = structuredClone(child || {});
    const cur = getJS(doc, path) || {};
    // 外側の枠に余白が残っていて、残す中身に余白が無ければ、外側の余白を引き継ぐ（見た目を変えないため）
    if (cur && cur.padding != null && child.padding == null) child.padding = cur.padding;
    if (mode === 'direct') {
      const keep = Object.fromEntries(Object.entries(cur).filter(([x]) => FRAME_KEYS.includes(x)));
      replaceNode(doc, path, { ...child, ...keep });
    } else {
      // テンプレートの値を打ち消すため、使わない種類の中身は null にする
      for (const x of CONTENT_KEYS) setProp(doc, path, x, x in child ? child[x] : null);
      for (const [x, v] of Object.entries(child)) if (!CONTENT_KEYS.includes(x) && !FRAME_KEYS.includes(x)) setProp(doc, path, x, v);
    }
  } else {
    setProp(doc, path, 'children', list.map((e) => e.node));
    setProp(doc, path, 'ratio', list.map((e) => e.ratio));
  }
  setSel([]);
  return fileChanged(file);
}

// 分割 lca の中の選んだ範囲を消し、消した場所を、すぐ下（右）のボックスが伸びて埋める（いちばん下なら、すぐ上が伸びる）。
// ほかのボックスの大きさは変えない
function removeInSplit(lca, selSet) {
  const r = splitEntries(lca, selSet);
  if (!r) {
    const again = retryAfterTranspose(lca, () => {
      S.confirmed = true;
      try {
        return removeSelection();
      } finally {
        S.confirmed = false;
      }
    });
    return again || status('この範囲は削除できません。', true);
  }
  // 消す範囲が組（同じ向きの分割）のいちばん下・右で、その組の外側に、見た目ですぐ下・右のボックスがあるときは、
  // 外側の並びで扱い、そのボックスを伸ばす（例：タイトルの下に分けた空きを消すと、さらに下のボックスが上に伸びる）
  const { entries, i0, i1, gap, k, u } = r;
  const rest = entries.filter((_, i) => i < i0 || i > i1);
  if (!rest.length) return status('全部は削除できません。1 つ以上残してください', true);
  if (i1 + 1 >= entries.length) {
    // 外側へたどり、同じ向きの並びで、すぐ下（右）にボックスがあるところを探す。
    // 見つかったら、消した分だけ途中の枠を縮め、そのボックスを伸ばす（途中の枠に余白などが付いていてもよい）
    const dir = lca.node.split;
    const chain = [];
    let a = lca;
    let found = null;
    while (a.parent) {
      const q = findBox(a.parent);
      if (!q || q.kind !== 'split' || q.node.split !== dir || !q.src) break;
      const sibs = curSlide().boxes.filter((b) => b.parent === q.path);
      const ia = sibs.findIndex((b) => b.path === a.path);
      chain.push({ q, sibs, ia });
      if (ia + 1 < sibs.length) {
        found = true;
        break;
      }
      a = q;
    }
    if (found) {
      const removed = entries.slice(i0, i1 + 1);
      const freed = removed.reduce((x, e) => x + e.len, 0) + gap * removed.length;
      const files = new Set();
      chain.forEach(({ q, sibs, ia }, level) => {
        const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
        const n = sibs.length;
        const ratio = Array.isArray(q.node.ratio) && q.node.ratio.length === n ? plain(q.node.ratio) : Array(n).fill(1);
        let kq = null;
        sibs.forEach((b, i) => {
          if (kq == null && typeof ratio[i] === 'number' && ratio[i] > 0) kq = L(b) / ratio[i];
        });
        const change = (i, delta) => {
          if (typeof ratio[i] === 'string' || !kq) ratio[i] = `${round2(L(sibs[i]) + delta)}${u}`;
          else ratio[i] = round4(ratio[i] + delta / kq);
        };
        change(ia, -freed);
        if (level === chain.length - 1) change(ia + 1, freed);
        setProp(S.files[q.src.file].doc, q.src.path, 'ratio', ratio);
        files.add(q.src.file);
      });
      // 消した範囲の中の部分は、比率をそのまま残す（枠が縮んだ分だけ、ちょうど収まる）
      const list = rest.map((e) => ({ ...e }));
      for (const f of files) if (f !== lca.src.file) fileChanged(f);
      return writeEntries(lca, list);
    }
  }
  const j = i1 + 1 < entries.length ? i1 + 1 : i0 - 1;
  const nb = { ...entries[j] };
  const removed = entries.slice(i0, i1 + 1);
  const freed = removed.reduce((a, e) => a + e.len, 0) + gap * removed.length;
  if (typeof nb.ratio === 'number' && k) {
    // 比率 1 あたりの長さ（k）を変えずに、空いた長さの分だけ比率を足す
    const fixedLen = removed.filter((e) => typeof e.ratio === 'string').reduce((a, e) => a + e.len, 0);
    const num = removed.filter((e) => typeof e.ratio === 'number').reduce((a, e) => a + e.ratio, 0);
    nb.ratio = round4(nb.ratio + num + (fixedLen + gap * removed.length) / k);
  } else {
    nb.ratio = `${round2(nb.len + freed)}${u}`;
  }
  const list = entries.map((e, i) => (i === j ? nb : e)).filter((_, i) => i < i0 || i > i1);
  return writeEntries(lca, list);
}

function removeBox(box) {
  if (!canRemove(box)) return;
  if (box.free) return removeFree(box);
  if (hasContent(box) && !confirm('このボックスと中身を消しますか？')) return;
  const parent = findBox(box.parent);
  if (parent.kind === 'split') return removeInSplit(parent, new Set(curSlide().boxes.filter((b) => isLeaf(b) && within(b, box)).map((b) => b.path)));
  const sibs = curSlide().boxes.filter((b) => b.parent === parent.path);
  const i = sibs.findIndex((b) => b.path === box.path);
  return removeFromParent(parent, [i]);
}

// 選択中のボックスを消す（ドラッグで複数選んだときも）
function removeSelection() {
  const u = selectionUnit();
  if (!u) return;
  if ((S.sel || []).length < 2) {
    if (!canRemove(u.box)) return status('このボックスは削除できません（スライド全体のボックスは消せません）', true);
    return removeBox(u.box);
  }
  const lca = u.kind === 'range' ? u.lca : u.box;
  const boxes = (S.sel || []).map(findBox).filter(Boolean);
  if (boxes.some(hasContent) && !S.confirmed && !confirm('選んだボックスと中身を消しますか？')) return;
  const sel = new Set(S.sel);
  // 分割の中身を全部選んだときは、その分割ごと消す
  const all = curSlide().boxes.filter((b) => isLeaf(b) && within(b, lca)).every((l) => sel.has(l.path));
  if (all && canRemove(lca)) {
    const parent = findBox(lca.parent);
    if (parent.kind === 'split') return removeInSplit(parent, sel);
    const sibs = curSlide().boxes.filter((b) => b.parent === parent.path);
    return removeFromParent(parent, [sibs.findIndex((b) => b.path === lca.path)]);
  }
  if (lca.kind === 'split' && lca.src) return removeInSplit(lca, sel);
  return status('この範囲は削除できません。', true);
}

// ドラッグで選んだ範囲を 1 つのボックスにまとめる。選んでいないボックスは、そのまま残す。
// 内容は、選んだ中でいちばん上か左にある、内容のあるボックスのものを使う（ほかの内容は確かめずに消す。⌘Z で戻せる）
function mergeSelection() {
  const u = selectionUnit();
  if (!u || (S.sel || []).length < 2) return;
  const slide = curSlide();
  const order = (b) => slide.boxes.indexOf(b);
  const leaves = (S.sel || []).map(findBox).filter(Boolean).sort((a, b) => order(a) - order(b));
  const filled = leaves.filter((b) => b.kind === 'image' || b.kind === 'text');
  let node = filled.length ? writtenNode(filled[0]) : S.bgEdit && leaves.length ? writtenNode(leaves[0]) : {};
  if (typeof node === 'string') node = { text: node };
  delete node.id;
  const lca = u.kind === 'range' ? u.lca : u.box;
  if (!lca.src) return status('このボックスは、まとめられません。', true);
  if (lca.kind === 'split') {
    const r = splitEntries(lca, new Set(S.sel));
    if (!r) {
      const again = retryAfterTranspose(lca, () => {
        S.confirmed = true;
        try {
          return mergeSelection();
        } finally {
          S.confirmed = false;
        }
      });
      return again || status('この範囲は、まとめられません。', true);
    }
    const { entries, i0, i1, gap, u: unit } = r;
    const part = entries.slice(i0, i1 + 1);
    const ratio = part.every((e) => typeof e.ratio === 'number')
      ? round4(part.reduce((a, e) => a + e.ratio, 0))
      : `${round2(part.reduce((a, e) => a + e.len, 0) + gap * (part.length - 1))}${unit}`;
    const list = [...entries.slice(0, i0), { node, ratio }, ...entries.slice(i1 + 1)];
    return writeEntries(lca, list).then(() => status('まとめました'));
  }
  // 格子：全部のセルを選んだときだけ、1 つにまとめる
  const kids = slide.boxes.filter((b) => b.parent === lca.path);
  if (!kids.every((kb) => within(kb, lca) && slide.boxes.filter((b) => isLeaf(b) && within(b, kb)).every((l) => S.sel.includes(l.path)))) {
    return status('格子の一部のセルは、まとめられません。', true);
  }
  return writeEntries(lca, [{ node }]).then(() => status('まとめました'));
}

// 分割・格子 parent の idx 番目の部分を消す。分割の中が 1 つだけ残ったら、分割をやめて外側の位置に置く
function removeFromParent(parent, idx) {
  const listKey = parent.kind === 'split' ? 'children' : 'items';
  const { file, path, mode } = parent.src;
  const doc = S.files[file].doc;
  const pn = parent.node || {};
  const sibs = curSlide().boxes.filter((b) => b.parent === parent.path);
  // 書いてあるとおりの中身を使う（use でテンプレートを呼んでいる枠を、展開した形で書き直さない）
  const written = mode === 'direct' ? getJS(doc, [...path, listKey]) : null;
  const all = Array.isArray(written) && written.length === sibs.length ? written : plain(pn[listKey] || []);
  const drop = new Set(idx);
  const list = all.filter((_, k) => !drop.has(k));
  const ratio0 = Array.isArray(pn.ratio) && pn.ratio.length === sibs.length ? pn.ratio : null;
  const ratio = ratio0 ? ratio0.filter((_, k) => !drop.has(k)) : null;
  if (!list.length) return status('全部は削除できません。1 つ以上残してください', true);

  if (parent.kind === 'split' && list.length === 1) {
    // 残った 1 つを外側の位置に戻す（外側の名前・背景・枠線は残す）
    let child = list[0];
    if (typeof child === 'string') child = { text: child };
    child = child || {};
    if (mode === 'direct') {
      const cur = getJS(doc, path) || {};
      const keep = Object.fromEntries(Object.entries(cur).filter(([k]) => FRAME_KEYS.includes(k)));
      replaceNode(doc, path, { ...child, ...keep });
    } else {
      // テンプレートの値を打ち消すため、使わない種類の中身は null にする
      for (const k of CONTENT_KEYS) setProp(doc, path, k, k in child ? child[k] : null);
      for (const [k, v] of Object.entries(child)) if (!CONTENT_KEYS.includes(k) && !FRAME_KEYS.includes(k)) setProp(doc, path, k, v);
    }
  } else {
    setProp(doc, path, listKey, list);
    if (ratio) {
      keepOneFlexible(ratio, 0);
      setProp(doc, path, 'ratio', ratio);
    }
  }
  setSel([]);
  return fileChanged(file);
}


// split の子の数・grid のセルの数を変える
function setChildCount(box, listKey, n) {
  const { file, path, mode } = box.src;
  const doc = S.files[file].doc;
  const node = box.node;
  n = Math.max(1, Math.min(60, n | 0));
  const seq = doc.getIn([...path, listKey], true);
  if (mode === 'direct' && YAML.isSeq(seq)) {
    while (seq.items.length < n) seq.add(doc.createNode({}));
    while (seq.items.length > n) seq.items.pop();
  } else {
    const arr = plain(node[listKey] || []).slice(0, n);
    while (arr.length < n) arr.push({});
    setProp(doc, path, listKey, arr);
  }
  if (listKey === 'children' && Array.isArray(node.ratio)) {
    const ratio = node.ratio.slice(0, n);
    while (ratio.length < n) ratio.push(1);
    setProp(doc, path, 'ratio', ratio);
  }
  return fileChanged(file);
}

// ---------------------------------------------------------------- 設定欄

// 名前の列の幅を、画面に出ている名前のうち最も長いものに合わせる（入力欄の左端を全部揃える）
function fitLabels() {
  // 項目名の列の幅は、「スライド全体」と「選択中のボックス」の欄で別々に、いちばん長い項目名に合わせる
  for (const el of [$('#global'), $('#node')]) {
    if (!el) continue;
    el.style.setProperty('--label-w', 'max-content');
    const ws = [...el.querySelectorAll('.row > label')].map((l) => l.getBoundingClientRect().width);
    el.style.setProperty('--label-w', `${Math.ceil(Math.max(40, ...ws))}px`);
  }
}

// 設定欄を作り直す。テキストの欄（とその大きさの欄）を使っている最中なら、作り直した欄に、選んでいた範囲（先頭から何文字目か）と
// カーソルを写す（打った文字や大きさを書き込むと、ボックスを文字の高さに合わせるために描き直すことがあり、そのたびに欄が作り直されるため。
//   ボックスを直すとボックスの場所が変わることがあるので、古い欄は戻さず、新しい欄に移る）
function renderProps() {
  const act = document.activeElement;
  const nums = () => [...$('#node').querySelectorAll('input[type=number]')];
  const numAct = act && act.tagName === 'INPUT' && act.type === 'number' && $('#node').contains(act)
    ? { i: nums().indexOf(act), v: act.value, live: act._liveVal }
    : null;
  const oldWrap = act?.closest?.('.rich-wrap');
  const inUse = oldWrap && $('#node').contains(oldWrap) ? oldWrap : null;
  let pos = null;
  let toSize = false;
  if (inUse) {
    const oldEd = inUse.querySelector('.rich');
    toSize = act.classList.contains('rich-size');
    const sel = getSelection();
    const r = sel.rangeCount && oldEd.contains(sel.getRangeAt(0).startContainer) ? sel.getRangeAt(0) : inUse._getSaved?.();
    if (r && oldEd.contains(r.startContainer) && oldEd.contains(r.endContainer)) {
      const off = (node, o) => {
        const x = document.createRange();
        x.setStart(oldEd, 0);
        x.setEnd(node, o);
        return x.toString().length;
      };
      pos = { start: off(r.startContainer, r.startOffset), end: off(r.endContainer, r.endOffset) };
    }
  }
  renderPropsInner();
  // 数の欄に打っている途中で描き直したら、作り直した同じ欄にカーソルと打った値を戻す
  if (numAct && !act.isConnected && numAct.i >= 0) {
    const n = nums()[numAct.i];
    if (n) {
      if (n.value !== numAct.v) n.value = numAct.v;
      n._liveVal = numAct.live;
      n.focus({ preventScroll: true });
    }
  }
  if (!inUse || inUse.isConnected) return;
  const nw = $('#node').querySelector('.rich-wrap');
  if (!nw) return;
  const ed = nw.querySelector('.rich');
  // 先頭から n 文字目の位置（文字の節と、その中の位置）。節の境目では、範囲の始まりは次の節の頭に、終わりは前の節の末尾に置く
  const at = (n, isStart) => {
    const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
    let last = null;
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      if (isStart ? n < t.nodeValue.length : n <= t.nodeValue.length) return [t, n];
      n -= t.nodeValue.length;
      last = t;
    }
    return last ? [last, last.nodeValue.length] : [ed, ed.childNodes.length];
  };
  let r = null;
  if (pos) {
    r = document.createRange();
    r.setStart(...at(pos.start, pos.start < pos.end));
    r.setEnd(...at(pos.end, false));
  }
  if (toSize) {
    // 大きさの欄を使っていたら、その欄にカーソルを戻し、選んでいた範囲を覚えさせる
    nw._setSaved?.(r);
    nw.querySelector('.rich-size')?.focus();
    return;
  }
  ed.focus();
  if (r) {
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }
}

function renderPropsInner() {
  renderGlobal();
  queueMicrotask(fitLabels);
  if (S.keepPanel && S.keepPanel === S.selected) {
    S.keepPanel = null;
    return;
  }
  S.keepPanel = null;
  const el = $('#node');
  el.innerHTML = '';
  if (!S.layout) return;
  if (S.layer === 'bg') return renderBgProps(el);
  if (S.layer === 'block') return renderBlockProps(el);
  if ((S.sel || []).length > 1) return renderMulti(el);
  const box = S.selected ? findBox(S.selected) : null;
  el.append(h('h2', null, '選択中のボックス'));
  if (!box) {
    el.append(h('p', 'note', 'プレビューでボックスをクリックすると選択し、ここに設定が出ます。ドラッグすると、長方形になる範囲で複数のボックスを選択します。'));
    return;
  }
  const node = box.node || {};
  const inh = box.inherited || {};
  const u = S.layout.unit;
  // 中身の無いボックスは、初めから文字のボックスとして扱う
  const kind = box.kind === 'empty' ? 'text' : box.kind;
  if (box.kind === 'arrow') el.append(h('p', 'meta', `${LINE_LABEL[box.line]}　${fmt(box.rect.w)} × ${fmt(box.rect.h)} ${u}`));
  if (!box.src) return;
  const mode = box.src.mode;
  if (mode === 'shared') el.append(h('p', 'warn', 'このボックスは、複数のスライドで共通に使うボックスの組み合わせ（テンプレート）の一部です。変えると、このテンプレートを使う全てのスライドが変わります。'));

  if (box.kind === 'arrow') {
    el.append(arrowFields(box));
    return;
  }
  // ボックスの大きさ（幅・高さ）だけを 1 行で出す。文字・画像・余白などは、プレビューのボックスと書式パネルで変える
  el.append(box.free ? freeSizeLine(box) : sizeFields(box, true));
  // 背景色と枠線（太さ・色）を 1 行で。色は色の見本から選ぶ
  const bg = node.background;
  const bgColor = typeof bg === 'string' ? bg : bg && typeof bg === 'object' && !isBgTree(bg) && !bg.image ? bg.color : null;
  const line = h('div', 'box-line');
  line.append(h('span', null, '背景色'), swatchEl(bgColor, (v) => edit(box, 'background', v || undefined)));
  line.append(h('span', 'box-gap'), h('span', null, '枠線'));
  line.append(
    numEl(node.border?.width ?? 0, '', (v) => edit(box, 'border', +v > 0 ? { width: +v, color: node.border?.color || '#333333' } : undefined)),
    h('span', null, 'pt'),
    swatchEl(node.border?.width ? node.border.color || '#333333' : null, (v) => edit(box, 'border', v ? { width: node.border?.width || 1, color: v } : undefined)),
  );
  el.append(line);
}
// テキストボックスの幅・高さを 1 行で
function freeSizeLine(box) {
  const line = h('div', 'box-line');
  const r = box.rect;
  line.append(
    h('span', null, '幅'), numEl(round2(r.w), '', (v) => +v > 0 && edit(box, 'w', +v)),
    h('span', null, '高さ'), numEl(round2(r.h), '', (v) => +v > 0 && edit(box, 'h', +v)),
    h('span', null, S.layout.unit),
  );
  return line;
}
// 色の見本だけの色の欄（16 進数の文字の欄は出さない）。色が無いときは薄く出し、× で外せる
function swatchEl(value, onCommit) {
  const wrap = h('span', 'swatch');
  const c = document.createElement('input');
  c.type = 'color';
  c.setAttribute('list', refreshColorList());
  const norm = normColor(value);
  c.value = norm || '#ffffff';
  if (!norm) c.classList.add('sw-none');
  c.onchange = () => onCommit(c.value);
  wrap.append(c);
  if (norm) {
    const x = h('button', 'swatch-x', '×');
    x.type = 'button';
    x.onclick = () => onCommit(null);
    wrap.append(x);
  }
  return wrap;
}

// 内側の余白。上・右・下・左の 4 つを 1 行で
// 余白の 4 つの値 a（上・右・下・左）を、ボックス box の padding に書く値にする。
// 決まった余白と同じなら書かない。テキストのボックスで 0 にしたときは、0 と書いて残す
function padValue(box, a) {
  // 背景の枠には、決まった余白が無い
  const def = S.layer === 'bg' ? null : defaultPadding(box.kind);
  const u = S.layout.unit;
  const defV = def ? def.map((x) => Math.round(toUnit(x, u) * 1000) / 1000) : null;
  const out = a.every((y) => y === a[0]) ? a[0] : a;
  if (defV ? a.every((y, k) => y === defV[k]) : out === 0) return undefined;
  return out;
}

// 余白の欄。targets（省略すると box だけ）の 1 つずつに、同じ余白を書く。値は box のものを出す
function paddingRow(box, node, targets) {
  const list = targets || [box];
  // テキストのボックスで余白を書いていないときは、決まった余白（上下左右に 0.5 cm）を出す（背景の枠には無い）
  const bgMode = S.layer === 'bg';
  const def = bgMode ? null : defaultPadding(box.kind);
  const u = S.layout.unit;
  const defV = def ? def.map((x) => Math.round(toUnit(x, u) * 1000) / 1000) : null;
  const p = node.padding ?? defV;
  let v;
  if (Array.isArray(p)) v = p.length === 2 ? [p[0], p[1], p[0], p[1]] : [p[0], p[1], p[2], p[3]];
  else v = [p ?? 0, p ?? 0, p ?? 0, p ?? 0];
  const writeAll = (key, valueOf) => {
    const files = new Set();
    try {
      for (const t of list) {
        if (!t.src) continue;
        setProp(S.files[t.src.file].doc, t.src.path, key, valueOf(t));
        files.add(t.src.file);
      }
    } catch (e) {
      return status(`書き換えられません: ${e.message}`, true);
    }
    return Promise.all([...files].map((f) => fileChanged(f)));
  };
  const write = () => {
    const a = v.map((y) => +y || 0);
    writeAll('padding', (t) => padValue(t, a));
  };
  // ふだんは、上下と左右を 1 つずつの欄で同時に変える（ほかの 2 つの組の行と同じ並べ方）
  const pairIn = (ks) => {
    const same = v[ks[0]] === v[ks[1]];
    return numEl(same ? v[ks[0]] ?? 0 : '', same ? '0' : 'Custom', (x) => {
      for (const k of ks) v[k] = x === '' ? 0 : +x;
      write();
    }, 0.5);
  };
  const pair = pairLine(['余白（上下）', pairIn([0, 2])], ['余白（左右）', pairIn([1, 3])]);
  // 上・右・下・左を別々に変える欄は、折りたたんでおく（上下・左右がそろっていないときは開く）
  const four = h('span', 'in pad4');
  [['↑', '上'], ['→', '右'], ['↓', '下'], ['←', '左']].forEach(([icon, title], k) => {
    const ic = h('span', 'pad-ic', icon);
    ic.title = title;
    const inp = numEl(v[k] ?? 0, '0', (x) => {
      v[k] = x === '' ? 0 : +x;
      write();
    }, 0.5);
    four.append(ic, inp);
  });
  const det = document.createElement('details');
  det.className = 'pad-detail';
  det.open = S.padOpen || v[0] !== v[2] || v[1] !== v[3];
  det.ontoggle = () => (S.padOpen = det.open);
  const sum = document.createElement('summary');
  sum.textContent = '上・右・下・左を個別に設定する';
  det.append(sum, four);
  const r = fullRow(pair);
  const rd = row('', det);
  const inset = checkEl('背景ごと余白を設ける', !!node.background_inset, (x) => writeAll('background_inset', () => x || undefined));
  const r2 = row('', inset);
  const both = h('div');
  // 背景の枠では、余白の分だけ背景が縮むので、「背景ごと余白を設ける」は出さない
  both.append(r, rd, ...(bgMode ? [] : [r2]));
  return both;
}

// 複数のボックスを選んだとき。共通の外側の分割について、選んだ部分どうしの比率と、まとめた背景を設定する
function renderMulti(el) {
  const boxes = S.sel.map(findBox).filter(Boolean);
  const r = selectionRect();
  const u = S.layout.unit;
  el.append(h('h2', null, '選択中のボックス'), h('p', 'meta', `${boxes.length} 個　${fmt(r.w)} × ${fmt(r.h)} ${u}`));
  // テキストボックスだけを選んでいれば、最初に選んだボックスの左端・上端に、ほかのボックスを合わせるボタンを出す
  if (boxes.length > 1 && boxes.every(isFreeText)) {
    const base = boxes[0];
    const name = String(base.node?.text ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, 20) || '（文字なし）';
    const fsA = fieldset('位置を合わせる');
    fsA.append(h('p', 'meta', `最初に選んだボックス「${name}」に、ほかの ${boxes.length - 1} 個を合わせます（最初のボックスは動きません）`));
    const acts = h('div', 'actions');
    acts.append(btn('左端を合わせる', () => alignFree(boxes, 'x')), btn('上端を合わせる', () => alignFree(boxes, 'y')));
    fsA.append(acts);
    el.append(fsA);
  }
  const lca = commonAncestor(boxes);
  if (!lca || !lca.src) return;
  const kids = curSlide().boxes.filter((b) => b.parent === lca.path);
  const covered = kids.map((k, i) => [k, i]).filter(([k]) => overlaps(k.rect, r));
  const all = covered.length === kids.length;
  if (lca.src.mode === 'shared') el.append(h('p', 'warn', 'このボックスは、複数のスライドで共通に使うボックスの組み合わせ（テンプレート）の一部です。変えると、このテンプレートを使う全てのスライドが変わります。'));
  el.append(multiSizeFields(lca, r, all));

  // 選んだ部分どうしの比率。同じ向きに分けた組が入れ子になっていても、外側の並びに展開して、選んだ部分の数だけ出す
  const ent = lca.kind === 'split' ? splitEntries(lca, new Set(S.sel), { expandAll: true }) || splitEntries(lca, new Set(S.sel)) : null;
  if (ent && ent.i1 - ent.i0 + 1 >= 2) {
    const { entries, i0, i1 } = ent;
    // 長さで固定した部分（"3cm" など）があれば、いまの長さを比にして、全部を比で表す
    const fixed = entries.some((e) => typeof e.ratio !== 'number');
    const ratio = entries.map((e) => (fixed ? round2(e.len) : round4(e.ratio)));
    const parts = [];
    for (let i = i0; i <= i1; i++) {
      if (i > i0) parts.push(h('span', 'ratio-sep', ':'));
      const t = textEl(String(ratio[i]), '1', (x) => {
        const pv = parseFloat(x);
        if (!(pv > 0)) return status('比は 0 より大きい数で書いてください', true);
        ratio[i] = pv;
        setRatioEntries(lca, entries, ratio);
      });
      t.className = 'ratio-in';
      parts.push(t);
    }
    const fs = fieldset(lca.node.split === 'rows' ? '上下の比率' : '左右の比率');
    fs.append(h2(...parts));
    el.append(fs);
  }

  // テキストのボックスを選んでいれば、「テキストの下に生じた余白を別のボックスにする」を 1 つずつに設定する
  const texts = boxes.filter((b) => b.kind === 'text' && b.src);
  if (texts.length) {
    const fsT = fieldset('テキスト（選んだボックスの 1 つずつ）');
    const on = texts.every((b) => (b.node || {}).split_below !== false);
    fsT.append(row('', checkEl('テキストの下に生じた余白を別のボックスにする', on, (x) => setSplitBelowMany(texts.map((b) => b.path), x))));
    el.append(fsT);
  }
  // 画像のボックスを選んでいて、上下に隙間のあるものがあれば、まとめて詰めるボタンを出す
  const gapImgs = boxes.filter((b) => b.kind === 'image' && b.src && imageHasGap(b));
  if (gapImgs.length) {
    const fsI = fieldset('画像（選んだボックスの 1 つずつ）');
    const acts = h('div', 'actions');
    acts.append(btn('画像の上下の余白を詰める', () => fitImagesBelow(gapImgs.map((b) => b.path))));
    fsI.append(acts);
    el.append(fsI);
  }
  // 横の位置・縦の位置を、選んだボックス（テキスト・画像）の 1 つずつに設定する（値は、いちばん上か左のボックスのものを出す）
  const posBoxes = boxes.filter((b) => (b.kind === 'text' || b.kind === 'image' || b.kind === 'empty') && b.src)
    .sort((a, b) => curSlide().boxes.indexOf(a) - curSlide().boxes.indexOf(b));
  if (posBoxes.length) {
    const f0 = posBoxes[0];
    const dflt = (b, key) => alignDefault(b.kind, b.node, key);
    const cur = (key) => (f0.node || {})[key] ?? (f0.inherited || {})[key] ?? dflt(f0, key);
    const setAll = (key, v) => {
      const files = new Set();
      for (const b of posBoxes) {
        setProp(S.files[b.src.file].doc, b.src.path, key, v);
        files.add(b.src.file);
      }
      for (const f of files) fileChanged(f);
    };
    const fsP = fieldset('位置（選んだボックスの 1 つずつ）');
    fsP.append(fullRow(pairLine(
      ['横の位置', selectEl(H_OPTS, cur('align'), (v) => setAll('align', v))],
      ['縦の位置', selectEl(V_OPTS, cur('valign'), (v) => setAll('valign', v))],
    )));
    el.append(fsP);
  }
  // 余白は、選んだボックスの 1 つずつに同じ値を設定する（値は、いちばん上か左のボックスのものを出す）
  const slideBoxes = curSlide().boxes;
  const leaves = boxes.filter((b) => b.src).sort((a, b) => slideBoxes.indexOf(a) - slideBoxes.indexOf(b));
  if (leaves.length) {
    const fsPad = fieldset('余白（選んだボックスの 1 つずつ）');
    fsPad.append(paddingRow(leaves[0], leaves[0].node || {}, leaves));
    el.append(fsPad);
  }
  const outerPad = all && lca.node?.padding != null && JSON.stringify(lca.node.padding) !== '0';
  const fsBg = fieldset(outerPad ? '外側の枠の余白・背景（選んだ範囲全体）' : '背景（選んだ範囲全体）');
  if (all) {
    // 外側の枠に余白が残っているときだけ、その余白も出す（クリックでは選べない枠のため）
    if (outerPad) fsBg.append(paddingRow(lca, lca.node || {}));
    fsBg.append(...bgRows(lca.node.background, (v) => edit(lca, 'background', v)));
  } else if (lca.kind === 'split') {
    fsBg.append(...bgRows(undefined, (v) => v && groupWithBackground(lca, kids, covered[0][1], covered[covered.length - 1][1], v)));
  } else {
    fsBg.append(h('p', 'note', '格子の一部のセルには、まとめた背景を付けられません。'));
  }
  el.append(fsBg);
}

// 複数選んだときの、選んだ範囲全体の幅と高さ。
// 外側の分割の並ぶ向きで一部を選んだときは、選んだ部分を、合計がその長さになるように長さで固定する（中の比は保つ）。
// それ以外の向き（と、分割の全部を選んだとき）は、外側の枠そのものの大きさを変える
function multiSizeFields(lca, r, all) {
  const u = S.layout.unit;
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const fs = fieldset('ボックスの大きさ（選んだ範囲全体）');
  const dimInput = (dir) => {
    const cur = dir === 'rows' ? r.h : r.w;
    if (lca.kind === 'split' && lca.node.split === dir && !all) {
      return numEl(r3(cur), '', (v) => +v > 0 && setRangeLength(lca, +v));
    }
    // 選んだボックスだけを伸び縮みさせる（上・左のボックスは動かさない）
    if (lca.kind === 'split' && lca.node.split !== dir) {
      return numEl(r3(cur), '', (v) => +v > 0 && resizeSelectionCross(lca, dir, +v - cur));
    }
    // 格子の一部のセルを選んだときは、値を出すだけ
    const c = lca.kind === 'grid' && !all ? null : sizeCtrl(lca, dir);
    if (!c) {
      // 外側で分けられていない向きは、値を出すだけ
      const i = numEl(r3(cur), '', () => {});
      i.disabled = true;
      return i;
    }
    const n = c.kids.length;
    const ratio = Array.isArray(c.p.node.ratio) && c.p.node.ratio.length === n ? [...c.p.node.ratio] : Array(n).fill(1);
    return numEl(r3(cur), '', (v) => {
      if (!(+v > 0)) return;
      ratio[c.i] = `${+v}${u}`;
      keepOneFlexible(ratio, c.i);
      edit(c.p, 'ratio', ratio);
    });
  };
  fs.append(fullRow(pairLine(['幅', dimInput('cols'), u], ['高さ', dimInput('rows'), u])));
  return fs;
}

// 左右に並ぶ部分（lca）にまたがって選んだボックスの高さ（上下に並ぶときは幅）を delta だけ変える。
// 1 つ目の部分では resizeAlong で外側まで伸ばし（下のボックスとやり取りする）、ほかの部分では、選んだボックスを同じだけ伸ばす
function resizeSelectionCross(lca, dir, delta) {
  if (Math.abs(delta) < 1e-6) return;
  const u = S.layout.unit;
  const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
  const leaves = (S.sel || []).map(findBox).filter(Boolean);
  const cs = [];
  const seen = new Set();
  for (const l of leaves) {
    const c = sizeCtrl(l, dir);
    if (!c || seen.has(c.child.path)) continue;
    seen.add(c.child.path);
    cs.push(c);
  }
  if (!cs.length) return status('この範囲の大きさは変えられません。', true);
  // 選んだボックスが、それぞれの部分の中で上下（左右）に分けた一部なら、部分ごとに伸ばす
  const inside = cs.every((c) => c.p.path !== lca.path && within(c.p, lca));
  if (!inside) {
    const c = sizeCtrl(lca, dir);
    if (!c) return status('この範囲の大きさは変えられません。', true);
    return resizeAlong(c, dir, L(c.child) + delta);
  }
  const extra = [];
  for (const c of cs.slice(1)) {
    const sibs = curSlide().boxes.filter((b) => b.parent === c.p.path);
    const ratio = Array.isArray(c.p.node.ratio) && c.p.node.ratio.length === sibs.length ? plain(c.p.node.ratio) : Array(sibs.length).fill(1);
    ratio[c.i] = `${round2(L(c.child) + delta)}${u}`;
    extra.push([c.p, ratio]);
  }
  return resizeAlong(cs[0], dir, L(cs[0].child) + delta, extra);
}

// 分割 lca の中の選んだ部分を、合計の長さが total になるように長さで固定する
function setRangeLength(lca, total) {
  const r = splitEntries(lca, new Set(S.sel));
  if (!r) return retryAfterTranspose(lca, () => status('並びを組み替えました。もう一度、長さを入れてください。')) || status('この範囲の大きさは変えられません。', true);
  const { entries, i0, i1, gap, u } = r;
  const part = entries.slice(i0, i1 + 1);
  const sum = part.reduce((a, e) => a + e.len, 0);
  const inner = total - gap * (part.length - 1);
  if (!(inner > 0) || !(sum > 0)) return status('この長さにはできません。', true);
  const list = entries.map((e, i) => (i >= i0 && i <= i1 ? { ...e, ratio: `${round2((e.len * inner) / sum)}${u}` } : { ...e }));
  // 全部が長さで固定になると、空いた長さを受け取る部分が無くなるので、選んでいない隣を比率に戻す
  if (list.every((e) => typeof e.ratio === 'string')) {
    const j = i1 + 1 < list.length ? i1 + 1 : i0 - 1;
    if (j >= 0) list[j].ratio = 1;
  }
  if (entries.length === curSlide().boxes.filter((b) => b.parent === lca.path).length) {
    // 並びの組み替えが無いときは比率だけを書き換え、選択はそのまま
    return edit(lca, 'ratio', list.map((e) => e.ratio));
  }
  return writeEntries(lca, list);
}

// 並び lca に、展開した部分の一覧 entries と比率 ratio を書き戻す。
// 入れ子の組を展開したときは並びが組み替わるので、同じ範囲のボックスを選び直す
function setRatioEntries(lca, entries, ratio) {
  const kids = curSlide().boxes.filter((b) => b.parent === lca.path);
  if (entries.length === kids.length) return edit(lca, 'ratio', ratio);
  const { file, path } = lca.src;
  const doc = S.files[file].doc;
  setProp(doc, path, 'children', entries.map((e) => e.node));
  setProp(doc, path, 'ratio', ratio);
  return fileChanged(file).then(() => {
    // 比率を変えると位置が変わるので、選んでいた部分（並びの中の同じ番号）を選び直す
    const R = findBox(lca.path);
    if (!R) return;
    const nk = curSlide().boxes.filter((b) => b.parent === R.path);
    const picked = nk.filter((b, i) => entries[i] && entries[i].sel);
    const leaves = curSlide().boxes.filter((b) => isLeaf(b) && picked.some((p) => within(b, p)));
    setSel(leaves.map((b) => b.path));
    applyView();
    renderProps();
  });
}

function commonAncestor(boxes) {
  const chain = (b) => {
    const c = [];
    for (let x = b; x; x = x.parent ? findBox(x.parent) : null) c.unshift(x);
    return c;
  };
  const chains = boxes.map(chain);
  let lca = null;
  for (let d = 0; ; d++) {
    const c = chains[0][d];
    if (!c || !chains.every((ch) => ch[d] && ch[d].path === c.path)) break;
    lca = c;
  }
  return lca;
}

// 分割の一部の部分に背景を付ける。その部分をまとめて 1 つの分割にし、まとめた分割に背景を付ける
// 選んだ範囲を、置き換えの単位（1 つのボックスか、ある分割の連続した部分）として捉える
//   { kind: 'node', box }           … その 1 つのボックス（または分割全体）
//   { kind: 'range', lca, i0, i1 }  … 分割 lca の i0〜i1 番目の部分
function selectionUnit() {
  const boxes = (S.sel || []).map(findBox).filter(Boolean);
  if (!boxes.length) return null;
  if (boxes.length === 1) return { kind: 'node', box: boxes[0] };
  const lca = commonAncestor(boxes);
  if (!lca) return null;
  const r = selectionRect();
  const kids = curSlide().boxes.filter((b) => b.parent === lca.path);
  const covered = kids.map((k, i) => [k, i]).filter(([k]) => overlaps(k.rect, r));
  if (covered.length === kids.length || lca.kind !== 'split') return { kind: 'node', box: lca };
  return { kind: 'range', lca, kids, i0: covered[0][1], i1: covered[covered.length - 1][1] };
}

// YAML に書いてあるとおりの中身（use でテンプレートを呼ぶ枠は展開しない）
function writtenNode(box) {
  if (box.src?.mode === 'direct') {
    const v = getJS(S.files[box.src.file].doc, box.src.path);
    if (v !== undefined) return structuredClone(v ?? {});
  }
  return plain(box.node || {});
}

// 貼り付けた先で id が重ならないように、中の id を外す
function stripIds(n) {
  if (Array.isArray(n)) return n.map(stripIds);
  if (!n || typeof n !== 'object') return n;
  const out = {};
  for (const [k, v] of Object.entries(n)) if (k !== 'id') out[k] = stripIds(v);
  return out;
}

// 自由な位置のテキストボックス・線をコピーする（選んだものだけ。いくつでも）。
// 親と子をいっしょに選んでいれば、親子の関係（子の group: 親の id）も保つ
function copyFree(boxes) {
  const all = [...boxes];
  // 書いた順（重なりの順）を保つ
  const order = (b) => Number(String(b.path).match(/free(\d+)$/)?.[1] ?? 0);
  all.sort((a, b) => order(a) - order(b));
  const nodes = all.map((b) => {
    const n = writtenNode(b);
    return typeof n === 'string' ? { text: n } : n;
  });
  const plainText = nodes.map((n) => (typeof n.text === 'string' ? n.text.replace(/<[^>]*>/g, '') : '')).filter((t) => t.trim()).join('\n') || '（slide-creator のテキストボックス）';
  S.clip = { free: nodes, slide: S.slideId, plain: plainText, count: nodes.length };
  navigator.clipboard?.writeText(plainText).catch(() => {
    if (S.clip?.plain === plainText) S.clip.plain = null;
  });
  status(`${all.length} 個をコピーしました。⌘V で貼り付けます`);
}

// コピーした自由な位置の要素を、いまのページに貼り付ける。同じページなら少しずらす。
// id は、いまのページで使っていない名前に付け替え、グループの子の group もそれに合わせる
async function pasteFree() {
  const i = S.layout.slides.findIndex((x) => x.id === S.slideId);
  const doc = S.files['layout.yaml']?.doc;
  if (i < 0 || !doc) return;
  const nodes = structuredClone(S.clip.free);
  const used = new Set(curSlide().boxes.map((b) => b.id).filter(Boolean));
  const fresh = (old) => {
    const base = String(old).replace(/\d+$/, '') || 'g';
    let k = 1;
    while (used.has(`${base}${k}`)) k++;
    used.add(`${base}${k}`);
    return `${base}${k}`;
  };
  const map = new Map();
  for (const n of nodes) if (n.id != null) map.set(String(n.id), fresh(n.id));
  const shift = S.clip.slide === S.slideId ? toUnit('0.5cm', S.layout.unit) : 0;
  S.clip.slide = S.slideId; // 続けて貼ると、さらにずらす
  if (shift) S.clip.free = S.clip.free.map((n) => moveNode(n, shift));
  for (const n of nodes) {
    if (n.id != null) n.id = map.get(String(n.id));
    // 親を一緒にコピーしていない子は、グループから外す
    if (n.group != null) {
      if (map.has(String(n.group))) n.group = map.get(String(n.group));
      else delete n.group;
    }
  }
  const put = nodes.map((n) => moveNode(n, shift));
  const list = doc.getIn(['slides', i, 'free'], true);
  let seq = list;
  if (!YAML.isSeq(seq)) {
    seq = doc.createNode([]);
    doc.setIn(['slides', i, 'free'], seq);
    seq = doc.getIn(['slides', i, 'free'], true);
  }
  const k0 = seq.items.length;
  for (const n of put) {
    const node = doc.createNode(n);
    node.flow = true;
    seq.items.push(node);
  }
  await fileChanged('layout.yaml');
  // 貼り付けたもの（free の k0 番目から後ろ）を選ぶ（id を持つものは、パスが id になる）
  setSel(curSlide().boxes.filter((b) => b.free && b.src?.path?.[2] === 'free' && b.src.path[3] >= k0).map((b) => b.path));
  applyView();
  renderProps();
  status(`${put.length} 個を貼り付けました（⌘Z で戻せます）`);
}
// 自由な位置の要素を d だけ右下にずらした写し
function moveNode(n, d) {
  if (!d) return n;
  const o = { ...n };
  if (Array.isArray(o.arrow)) o.arrow = o.arrow.map((v) => round2(Number(v) + d));
  else {
    if (o.x != null) o.x = round2(Number(o.x) + d);
    if (o.y != null) o.y = round2(Number(o.y) + d);
  }
  return o;
}

function copySelection() {
  const frees = (S.sel || []).map(findBox).filter(Boolean);
  if (frees.length && frees.every((b) => b.free)) return copyFree(frees);
  if (frees.some((b) => b.free)) return status('自由な位置の要素と、ふつうのボックスを一緒にはコピーできません', true);
  const u = selectionUnit();
  if (!u) return;
  const r = selectionRect();
  let node;
  if (u.kind === 'node') {
    node = writtenNode(u.box);
    if (typeof node === 'string') node = { text: node };
  } else {
    const { lca, kids, i0, i1 } = u;
    const n = kids.length;
    const ratio = Array.isArray(lca.node.ratio) && lca.node.ratio.length === n ? lca.node.ratio : Array(n).fill(1);
    node = {
      split: lca.node.split,
      ...(lca.node.gap != null ? { gap: lca.node.gap } : {}),
      ratio: ratio.slice(i0, i1 + 1),
      children: kids.slice(i0, i1 + 1).map((k) => writtenNode(k)),
    };
  }
  // クリップボードにも中の文字を入れておく。空のボックスに書いている途中の ⌘V（文字の貼り付けになる）で、
  // クリップボードの文字がこれと同じなら、ボックスごと貼り付ける
  const texts = [];
  const walk = (n) => {
    if (typeof n === 'string') return texts.push(n);
    if (!n || typeof n !== 'object') return;
    if (typeof n.text === 'string' && n.text.trim()) texts.push(n.text);
    (n.children || []).forEach(walk);
    (n.items || []).forEach(walk);
  };
  walk(node);
  const plain = texts.map((t) => t.replace(/<[^>]*>/g, '')).join('\n') || '（slide-creator のボックス）';
  S.clip = { node: stripIds(node), w: r.w, h: r.h, count: (S.sel || []).length, plain };
  navigator.clipboard?.writeText(plain).catch(() => {
    if (S.clip?.plain === plain) S.clip.plain = null; // クリップボードに書けなかった。⌘V では比べずにボックスを貼る
  });
  status(`コピーしました（${fmt(r.w)} × ${fmt(r.h)} ${S.layout.unit}）`);
}

function pasteSelection() {
  if (S.clip?.free) return pasteFree();
  const u = selectionUnit();
  if (!u || !S.clip) return;
  const r = selectionRect();
  const same = (a, b) => Math.abs(a - b) <= Math.max(a, b) * 0.005;
  const unit = S.layout.unit;
  if (u.kind !== 'node' && (!same(r.w, S.clip.w) || !same(r.h, S.clip.h))) {
    return status(`大きさが違うので貼り付けられません（コピーしたもの ${fmt(S.clip.w)} × ${fmt(S.clip.h)} ${unit}、選択中 ${fmt(r.w)} × ${fmt(r.h)} ${unit}）`, true);
  }
  const node = structuredClone(S.clip.node);
  if (u.kind === 'node') {
    const box = u.box;
    if (!box.src || box.src.mode !== 'direct') return status('テンプレートの一部には貼り付けられません。', true);
    const doc = S.files[box.src.file].doc;
    const cur = getJS(doc, box.src.path);
    // 貼り付け先の id は残す（CLI やテンプレートの fill が使う名前のため）
    if (cur && typeof cur === 'object' && cur.id) node.id = cur.id;
    // 貼り付け先のほうが大きければ、コピーしたときの大きさで左上に置き、残り（右・下）は空のボックスにする
    let put = node;
    const id = put.id;
    delete put.id;
    if (S.clip.w < r.w && !same(r.w, S.clip.w)) put = { split: 'cols', ratio: [round4(S.clip.w), round4(r.w - S.clip.w)], children: [put, {}] };
    if (S.clip.h < r.h && !same(r.h, S.clip.h)) put = { split: 'rows', ratio: [`${round2(S.clip.h)}${unit}`, 1], children: [put, {}] };
    if (id) put = { id, ...put };
    replaceNode(doc, box.src.path, put);
    setSel([]);
    return fileChanged(box.src.file).then(() => status('貼り付けました'));
  }
  const done = replaceRange(u.lca, u.kids, u.i0, u.i1, node);
  if (done && done.then) done.then(() => status('貼り付けました'));
}

// 分割 lca の i0〜i1 番目を、1 つのノードに置き換える（外側での大きさは、置き換える部分の合計）
function replaceRange(lca, kids, i0, i1, node) {
  if (!lca.src) return status('この範囲には貼り付けられません。', true);
  const doc = S.files[lca.src.file].doc;
  const path = lca.src.path;
  const n = kids.length;
  // テンプレートから来た枠では、展開した中身を書き戻す
  const children = lca.src.mode === 'direct' ? getJS(doc, [...path, 'children']) : plain(lca.node.children || []);
  if (!Array.isArray(children) || children.length !== n) return status('この範囲には貼り付けられません。', true);
  const ratio = Array.isArray(lca.node.ratio) && lca.node.ratio.length === n ? [...lca.node.ratio] : Array(n).fill(1);
  const subR = ratio.slice(i0, i1 + 1);
  const u = S.layout.unit;
  const gap = toUnit(lca.node.gap ?? 0, u);
  let outer;
  if (subR.every((x) => typeof x === 'number')) outer = subR.reduce((a, x) => a + x, 0);
  else if (subR.every((x) => typeof x === 'string')) outer = `${Math.round((subR.reduce((a, x) => a + toUnit(x, u), 0) + gap * (subR.length - 1)) * 1000) / 1000}${u}`;
  else {
    // 比率と長さが混ざっているときは、いま画面に出ている長さで置き換える
    const a = kids[i0].rect, b = kids[i1].rect;
    const len = lca.node.split === 'cols' ? b.x + b.w - a.x : b.y + b.h - a.y;
    outer = `${Math.round(len * 1000) / 1000}${u}`;
  }
  children.splice(i0, subR.length, node);
  ratio.splice(i0, subR.length, outer);
  setProp(doc, path, 'children', children);
  setProp(doc, path, 'ratio', ratio);
  setSel([]);
  return fileChanged(lca.src.file);
}

function groupWithBackground(lca, kids, i0, i1, bg) {
  if (lca.src.mode !== 'direct') return status('テンプレートの一部なので、この範囲にまとめた背景を付けられません。', true);
  const doc = S.files[lca.src.file].doc;
  const path = lca.src.path;
  const n = kids.length;
  const children = getJS(doc, [...path, 'children']);
  if (!Array.isArray(children) || children.length !== n) return status('この範囲にはまとめた背景を付けられません。', true);
  const ratio = Array.isArray(lca.node.ratio) && lca.node.ratio.length === n ? [...lca.node.ratio] : Array(n).fill(1);
  const sub = children.slice(i0, i1 + 1);
  const subR = ratio.slice(i0, i1 + 1);
  const u = S.layout.unit;
  const gap = toUnit(lca.node.gap ?? 0, u);
  let outer;
  if (subR.every((x) => typeof x === 'number')) outer = subR.reduce((a, x) => a + x, 0);
  else if (subR.every((x) => typeof x === 'string')) outer = `${Math.round((subR.reduce((a, x) => a + toUnit(x, u), 0) + gap * (sub.length - 1)) * 1000) / 1000}${u}`;
  else return status('比率と長さが混ざった範囲には、まとめた背景を付けられません。', true);
  const group = { split: lca.node.split, ...(lca.node.gap != null ? { gap: lca.node.gap } : {}), ratio: subR, children: sub, background: bg };
  children.splice(i0, sub.length, group);
  ratio.splice(i0, sub.length, outer);
  setProp(doc, path, 'children', children);
  setProp(doc, path, 'ratio', ratio);
  setSel([]);
  // まとめた後も同じ範囲を選んだままにする（続けて色や画像を変えられるように）
  const groupPath = `${lca.path}.${i0}`;
  return fileChanged(lca.src.file).then(() => {
    const inside = (b) => b && (b.path === groupPath || (b.parent && inside(findBox(b.parent))));
    const leaves = curSlide().boxes.filter((b) => isLeaf(b) && inside(b));
    if (leaves.length > 1) {
      setSel(leaves.map((b) => b.path));
      applyView();
      renderProps();
    }
  });
}

// スライド全体の設定（全スライド共通）。用紙の寸法は cm で持ち、書き込むときに YAML の単位に直す
const PAPERS = [
  ['A0 縦', 84.1, 118.9],
  ['A0 横', 118.9, 84.1],
  ['A1 縦', 59.4, 84.1],
  ['A1 横', 84.1, 59.4],
  ['B0 縦', 103, 145.6],
  ['B0 横', 145.6, 103],
  ['B1 縦', 72.8, 103],
  ['B1 横', 103, 72.8],
  ['16:9 のスライド', 32, 18],
  ['4:3 のスライド', 32, 24],
];
const RATIOS = [
  ['16:9', 16 / 9],
  ['4:3', 4 / 3],
  ['1:1', 1],
  ['3:4', 3 / 4],
  ['9:16', 9 / 16],
  ['A判・B判の縦（1:√2）', 1 / Math.SQRT2],
  ['A判・B判の横（√2:1）', Math.SQRT2],
];
let lockRatio = true;
try {
  lockRatio = localStorage.getItem('slide-creator.lockRatio') !== '0';
} catch {
  /* 使えなければ固定のまま */
}

function renderGlobal() {
  const el = $('#global');
  el.innerHTML = '';
  if (!S.layout) return;
  const doc = S.files['layout.yaml'].doc;
  const c = getJS(doc, ['canvas']) || {};
  const unit = c.unit || 'cm';
  const W = +c.width;
  const H = +c.height;
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const fromCm = (v) => r3((v / 2.54) * PER_INCH[unit]);
  const toCm = (v) => (v / PER_INCH[unit]) * 2.54;
  const set = (pairs) => {
    for (const [k, v] of pairs) setProp(doc, ['canvas'], k, v);
    return fileChanged('layout.yaml');
  };

  // 枠を編集しているあいだは折りたたむ。選ぶ枠が変わったときだけ開閉を決め直し、それ以外は利用者の開閉を保つ
  const selKey = (S.sel || []).join('|');
  if (S.globalFor !== selKey) {
    S.globalOpen = !selKey; // 1 つでも複数でも、ボックスを選んでいるあいだは折りたたむ
    S.globalFor = selKey;
  }
  const fold = document.createElement('details');
  fold.open = S.globalOpen;
  fold.ontoggle = () => {
    // 描き直して画面から外れた欄の知らせ（遅れて届く）は無視する
    if (!fold.isConnected) return;
    S.globalOpen = fold.open;
    fitLabels();
  };
  const sum = document.createElement('summary');
  sum.append(h('h2', null, 'スライド全体'), h('span', 'sum-size', `${fmt(W)} × ${fmt(H)} ${unit}`));
  const body = h('div');
  fold.append(sum, body);
  el.append(fold);

  const wIn = numEl(c.width ?? '', '', (v) => {
    if (!(+v > 0)) return;
    set(lockRatio ? [['width', +v], ['height', r3((+v * H) / W)]] : [['width', +v]]);
  });
  const hIn = numEl(c.height ?? '', '', (v) => {
    if (!(+v > 0)) return;
    set(lockRatio ? [['height', +v], ['width', r3((+v * W) / H)]] : [['height', +v]]);
  });
  const unitIn = selectEl([['cm', 'cm'], ['mm', 'mm'], ['in', 'in'], ['pt', 'pt'], ['px', 'px']], unit, (nu) => {
    const k = PER_INCH[nu] / PER_INCH[unit];
    set([['width', r3(W * k)], ['height', r3(H * k)], ['unit', nu]]);
  });

  const ratioHit = RATIOS.findIndex(([, v]) => Math.abs(v / (W / H) - 1) < 0.003);
  const ratioOpts = [...(ratioHit < 0 ? [['', `ユーザー設定（${(W / H).toFixed(3)} : 1）`]] : []), ...RATIOS.map(([l], i) => [String(i), l])];
  const ratioIn = selectEl(ratioOpts, ratioHit >= 0 ? String(ratioHit) : '', (v) => {
    if (v === '') return;
    // 幅を保ち、高さを比に合わせる
    set([['height', r3(W / RATIOS[+v][1])]]);
  });

  const lockIn = checkEl('縦横比を固定する', lockRatio, (v) => {
    lockRatio = v;
    try {
      localStorage.setItem('slide-creator.lockRatio', v ? '1' : '0');
    } catch {
      /* 保存できなくても動く */
    }
  });

  const paperHit = PAPERS.findIndex(([, w, hh]) => Math.abs(w - toCm(W)) < 0.05 && Math.abs(hh - toCm(H)) < 0.05);
  const paperOpts = [...(paperHit < 0 ? [['', 'ユーザー設定']] : []), ...PAPERS.map(([l, w, hh], i) => [String(i), `${l}（${w} × ${hh} cm）`])];
  const paperIn = selectEl(paperOpts, paperHit >= 0 ? String(paperHit) : '', (v) => {
    if (v === '') return;
    const [, w, hh] = PAPERS[+v];
    set([['width', fromCm(w)], ['height', fromCm(hh)]]);
  });

  body.append(
    row('幅', h2(wIn, unit)),
    row('高さ', h2(hIn, unit)),
    row('単位', unitIn),
    row('縦横比', ratioIn),
    row('', lockIn),
    row('用紙', paperIn),
    row('文字の大きさ', h2(numEl(getJS(doc, ['defaults', 'font', 'size']) ?? DEFAULT_SIZE, '', (v) => {
      if (!(+v > 0)) return;
      setProp(doc, ['defaults'], ['font', 'size'], +v);
      fileChanged('layout.yaml');
    }), 'pt')),
  );
  body.append(...bgRows(getJS(doc, ['background']), (v) => {
    setProp(doc, [], 'background', v);
    fileChanged('layout.yaml');
  }));
  const acts = h('div', 'actions');
  acts.append(btn('縦と横を入れ替える', () => set([['width', H], ['height', W]])));
  body.append(acts);
  for (const i of S.layout.issues || []) el.append(h('p', 'warn', i.msg));
}

// そのボックスの幅（左右に分ける分割）・高さ（上下に分ける分割）を決めている分割と、その中の何番目か
// 同じ並びの部分がすべて長さで固定になると、空いた長さを受け取る部分が無くなり、隙間が残る。
// そうなるときは、書き換えた部分の隣（最後の部分なら 1 つ前）を比率に戻し、残りの長さを受け取らせる
function keepOneFlexible(ratio, i) {
  if (!ratio.every((x) => typeof x === 'string')) return;
  const j = i + 1 < ratio.length ? i + 1 : i - 1;
  if (j >= 0) ratio[j] = 1;
}

function sizeCtrl(box, dir) {
  for (let b = box; b && b.parent; b = findBox(b.parent)) {
    const p = findBox(b.parent);
    if (p && p.kind === 'split' && p.node?.split === dir && p.src) {
      const kids = curSlide().boxes.filter((x) => x.parent === p.path);
      const i = kids.findIndex((x) => x.path === b.path);
      if (i >= 0 && kids.length === (p.node.children || []).length) return { p, kids, i, child: b };
    }
  }
  return null;
}

// ボックスの大きさ。長さで指定すると、その長さに固定する（同じ並びのほかの部分は、残りを比率で分ける）
// compact：長さで指定する幅・高さの 1 行だけを出す（見出しと、長さ・比率の切り替えを出さない）
function sizeFields(box, compact = false) {
  const u = S.layout.unit;
  const mode = S.sizeMode || 'len';
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const fs = fieldset(compact ? null : 'ボックスの大きさ');
  if (!compact) fs.append(row('サイズの指定', selectEl([['len', '長さで指定'], ['ratio', '比率で指定']], mode, (v) => {
    S.sizeMode = v;
    renderProps();
  })));
  let shared = false;
  const dimInput = (dir) => {
    const lenOf = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
    const c = sizeCtrl(box, dir);
    if (!c && S.layer === 'bg' && box.src) {
      // 背景の枠で、分けていない向き：背景の長さ（枠から余白を引いた長さ）を出し、変えると、左（上）はそのままに、右（下）の余白で合わせる
      const p = parseBox(box.node?.padding, u);
      const near = dir === 'rows' ? p.t : p.l;
      const far = dir === 'rows' ? p.b : p.r;
      const frame = lenOf(box);
      return numEl(r3(frame - near - far), '', (v) => {
        const nf = frame - near - +v;
        if (!(+v > 0) || nf < -1e-6) return status(`背景の長さは、0 より大きく、枠の長さ（${fmt(frame - near)} ${u}）以下にしてください。`, true);
        const a = [p.t, p.r, p.b, p.l].map((x) => Math.round(x * 1000) / 1000);
        a[dir === 'rows' ? 2 : 1] = Math.round(Math.max(0, nf) * 1000) / 1000;
        return edit(box, 'padding', padValue(box, a));
      });
    }
    if (!c) {
      // 外側で分けられていない向き：縮めるときだけ書ける（ボックスを分けて、残りを空きのボックスにする）
      return numEl(r3(lenOf(box)), '', (v) => {
        if (!(+v > 0)) return;
        if (+v >= lenOf(box) - 0.01) return status(dir === 'rows' ? 'このボックスは、これより高くできません（下に空きのボックスがありません）。' : 'このボックスは、これより広くできません（右に空きのボックスがありません）。', true);
        return splitOffEnd(box, dir, +v);
      });
    }
    if (c.p.src.mode === 'shared') shared = true;
    const n = c.kids.length;
    const ratio = Array.isArray(c.p.node.ratio) && c.p.node.ratio.length === n ? [...c.p.node.ratio] : Array(n).fill(1);
    const write = (v) => {
      ratio[c.i] = v;
      keepOneFlexible(ratio, c.i);
      edit(c.p, 'ratio', ratio);
    };
    // 長さで指定：上（左）のボックスはそのままにし、増えた分・減った分は、すぐ下（右）のボックスとやり取りする
    if (mode === 'len') return numEl(r3(lenOf(c.child)), '', (v) => +v > 0 && (resizeAlong(c, dir, +v) ?? write(`${+v}${u}`)));
    let val = ratio[c.i];
    if (typeof val === 'string') {
      // 長さで決めている部分を比率で表すときは、比率で決めているほかの部分を基準にする
      const j = c.kids.findIndex((k, ix) => ix !== c.i && typeof ratio[ix] === 'number' && ratio[ix] > 0);
      val = j >= 0 ? r3((lenOf(c.child) / lenOf(c.kids[j])) * ratio[j]) : 1;
    }
    return numEl(val, '', (v) => +v > 0 && write(+v));
  };
  const unitTxt = mode === 'len' ? u : '';
  if (compact) {
    const line = h('div', 'box-line');
    const ms = selectEl([['len', '長さ'], ['ratio', '比']], mode, (v) => {
      S.sizeMode = v;
      renderProps();
    });
    line.append(ms, h('span', null, '幅'), dimInput('cols'), h('span', null, '高さ'), dimInput('rows'));
    if (unitTxt) line.append(h('span', null, unitTxt));
    return line;
  }
  fs.append(fullRow(pairLine(['幅', dimInput('cols'), unitTxt], ['高さ', dimInput('rows'), unitTxt])));
  if (shared) fs.append(h('p', 'warn', 'この大きさは、同じテンプレートを使う全てのスライドで共通です。'));
  return fs;
}

// ボックス（c.child）の長さを v にする。上（左）のボックスは動かさず、増減の分は、すぐ下（右）のボックスとやり取りする。
// いちばん下（右）なら外側へたどり、外側の並びで、すぐ下（右）のボックスとやり取りする（途中の枠は一緒に伸び縮みする）。
// 扱えない形（格子の中など）なら null を返す
function resizeAlong(c, dir, v, extra = [], dry = false) {
  const u = S.layout.unit;
  const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
  const delta = v - L(c.child);
  if (Math.abs(delta) < 1e-6) return true;
  const writes = [];
  let x = c.child;
  let q = c.p;
  let first = true;
  while (q) {
    if (q.kind === 'split' && q.node?.split === dir && q.src) {
      const sibs = curSlide().boxes.filter((b) => b.parent === q.path);
      const i = sibs.findIndex((b) => b.path === x.path);
      if (i < 0) return null;
      const ratio = Array.isArray(q.node.ratio) && q.node.ratio.length === sibs.length ? plain(q.node.ratio) : Array(sibs.length).fill(1);
      let k = null;
      sibs.forEach((b, j) => {
        if (k == null && typeof ratio[j] === 'number' && ratio[j] > 0) k = L(b) / ratio[j];
      });
      const change = (j, d) => {
        if (typeof ratio[j] === 'string' || !k) ratio[j] = `${round2(L(sibs[j]) + d)}${u}`;
        else ratio[j] = round4(ratio[j] + d / k);
      };
      const inner = first;
      if (first) ratio[i] = `${round2(v)}${u}`;
      else change(i, delta);
      first = false;
      writes.push([q, ratio]);
      let addEmpty = null; // 縮めた分を受け取る空きのボックスを、この並びの末尾に足す
      const commit = () => {
        if (dry) return true;
        const files = new Set();
        if (addEmpty) {
          const doc = S.files[addEmpty.src.file].doc;
          const seq = doc.getIn([...addEmpty.src.path, 'children'], true);
          if (addEmpty.src.mode === 'direct' && YAML.isSeq(seq)) seq.add(doc.createNode({}));
          else setProp(doc, addEmpty.src.path, 'children', [...plain(addEmpty.node.children || []), {}]);
        }
        for (const [qq, r] of [...extra, ...writes]) {
          setProp(S.files[qq.src.file].doc, qq.src.path, 'ratio', r);
          files.add(qq.src.file);
        }
        // 描き直しを待てるよう、終わったら true になる Promise を返す
        return Promise.all([...files].map((f) => fileChanged(f))).then(() => true);
      };
      // 縮めるとき：下（右）のボックスの大きさは変えない（上・左へずれる）。空いた分は、この並びのいちばん下（右）の空きのボックス（中がすべて空きの分割枠も含む）が受け取る
      if (delta < 0) {
        let j = -1;
        for (let t = sibs.length - 1; t > i; t--) if (isEmptySpace(sibs[t])) { j = t; break; }
        if (j >= 0) {
          change(j, -delta);
          return commit();
        }
      }
      // 下（右）に空きのボックスが無いとき：空いた分を、新しい空きのボックスにして並びの末尾に置く
      if (delta < 0 && inner && (q.node.children || []).length === sibs.length) {
        ratio.push(ratio.some((x) => typeof x === 'number' && x > 0) && k ? round4(-delta / k) : 1);
        addEmpty = q;
        return commit();
      }
      // 伸ばすとき：下（右）のボックスは押し下げ、その分は、下のほうの空きのボックス（中がすべて空きの分割枠も含む）から取る。
      // この並びの空きで足りなければ、この並びごと伸ばし、外側の並びの空きから取る
      if (delta > 0) {
        const empties = sibs.map((b, j) => [b, j]).filter(([b, j]) => j > i && isEmptySpace(b));
        const room = empties.reduce((a, [b]) => a + L(b), 0);
        if (room >= delta - 1e-6) {
          let need = delta;
          for (let t = empties.length - 1; t >= 0 && need > 1e-6; t--) {
            const [b, j] = empties[t];
            const take = Math.min(L(b), need);
            change(j, -take);
            need -= take;
          }
          return commit();
        }
      }
    } else if (!(q.kind === 'split' && q.src)) {
      return null;
    }
    // いちばん下（右）か、向きの違う並び：外側へたどる
    x = q;
    q = q.parent ? findBox(q.parent) : null;
  }
  if (!dry) status(dir === 'rows' ? '下に空きのボックスが足りないので、この高さにはできません。' : '右に空きのボックスが足りないので、この幅にはできません。', true);
  // 変えられなかった。null ではなく false にする（長さの欄は null のとき別の書き方をするため）
  return false;
}

function findTemplateName(box) {
  for (let b = box; b; b = b.parent ? findBox(b.parent) : null) if (b.template) return b.template;
  return null;
}

function splitFields(box, node) {
  const fs = fieldset('分割');
  const n = (node.children || []).length;
  fs.append(
    row('向き', selectEl([['rows', '上下に並べる'], ['cols', '左右に並べる']], node.split, (v) => edit(box, 'split', v))),
    row('分ける数', numEl(n, '', (v) => setChildCount(box, 'children', +v))),
    row('長さの比', textEl(fmtRatio(box, node), Array(n).fill(1).join(', '), (v) => {
      const r = parseRatio(v, n);
      if (r === null) return status(`比は 0 より大きい数を ${n} 個、「,」で区切って書いてください`, true);
      return edit(box, 'ratio', r);
    }), '部分ごとの長さの比を「,」で区切って書く（例：1, 2）'),
    row('部分の間隔', textEl(node.gap ?? '', '0', (v) => edit(box, 'gap', parseLen(v)))),
  );
  return fs;
}

function gridFields(box, node) {
  const fs = fieldset('格子');
  const g = node.grid || {};
  const cells = (g.rows || 1) * (g.cols || 1);
  const items = (node.items || []).length;
  fs.append(
    row('行 × 列', h2(numEl(g.rows || 1, '', (v) => edit(box, ['grid', 'rows'], Math.max(1, +v))), '×', numEl(g.cols || 1, '', (v) => edit(box, ['grid', 'cols'], Math.max(1, +v))))),
    row('セルの間隔', textEl(fmtList(g.gap ?? node.gap), '0', (v) => edit(box, ['grid', 'gap'], parseList(v))), '1 つ書くと縦横共通。2 つ書くと、行の間, 列の間'),
    row('並べる順', selectEl([['', '横に（行ごと）'], ['col', '縦に（列ごと）']], g.order || '', (v) => edit(box, ['grid', 'order'], v || undefined))),
  );
  const info = h('div', 'note', `置いたもの ${items} 個／セル ${cells} 個`);
  fs.append(info);
  if (items !== cells) {
    const acts = h('div', 'actions');
    acts.append(btn(`中身の数をセルの数（${cells}）に合わせる`, () => setChildCount(box, 'items', cells)));
    fs.append(acts);
  }
  return fs;
}

// 画像の選択肢：フォルダの画像と HEIC
function imageOpts(cur) {
  return [...new Set([...S.assets, ...(S.heics || []), ...(cur ? [String(cur)] : [])])].map((a) => [a, a.split('/').pop()]);
}
function withImage(v, fn) {
  return fn(v);
}

// グラフを固定する（いま描けている画像を PNG に保存し、graph-app に描かせずにそれを使う）／固定を外す
async function setGraphFixed(box, on) {
  const src = String(box.node?.image || '');
  if (!on) {
    await editMany(box, [['graph_fixed', undefined], ['graph_fixed_plot', undefined], ['graph_fixed_plot_w', undefined], ['graph_fixed_margins', undefined]]);
    return status('固定を外しました。graph-app で描き直します（保存した PNG のファイルは消していません）');
  }
  if (!S.source?.writable) return status('固定は、フォルダを開いているときだけできます（PNG のファイルを保存するため）', true);
  const r = S.graphs.get(graphKey(src, box.path));
  if (!r?.blob || r.fixed) return status('まだグラフを描けていないので固定できません。点線の枠が消えてから、もう一度押してください', true);
  // 名前：LP_XRD.yaml → LP_XRD.fixed.png。同じ YAML をほかのボックスで固定していれば、番号を付ける
  const used = new Set((S.layout?.slides || []).flatMap((sl) => sl.boxes).filter((b) => b.path !== box.path && b.node?.graph_fixed).map((b) => String(b.node.graph_fixed)));
  const base = src.replace(/\.ya?ml$/i, '');
  let name = `${base}.fixed.png`;
  for (let i = 2; used.has(name); i++) name = `${base}.fixed-${i}.png`;
  // PNG の中に graph.yaml を入れておく（graph-app の「セッションを読込」にこの PNG を渡すと、元のグラフとして開ける）
  let png = r.blob;
  try {
    png = await pngWithText(r.blob, 'graph-yaml', await S.source.readText(src));
  } catch {
    /* 入れられなければ、画像だけ保存する */
  }
  try {
    await S.source.writeFile(name, png);
  } catch (e) {
    return status(`${name} に保存できません：${e.message}`, true);
  }
  S.imageSizes.delete(name);
  S.imageURLs.delete(name);
  // 固定した図のプロット（軸で囲まれた部分）の高さ・幅と 4 辺の余白も記録する（同じ列・段の未固定グラフの軸位置合わせの基準にするため）
  const ph = plotHeightOf(box);
  const pw = plotWidthOf(box);
  const L = r.layout;
  const fm = L && r.ptPerPx > 0
    ? [L.ml, L.mr, L.mt, L.mb].map((v) => `${round2(convert(v * r.ptPerPx, 'pt', S.layout.unit))}${S.layout.unit}`)
    : undefined;
  await editMany(box, [
    ['graph_fixed', name],
    ['graph_fixed_plot', ph != null ? `${round2(ph)}${S.layout.unit}` : undefined],
    ['graph_fixed_plot_w', pw != null ? `${round2(pw)}${S.layout.unit}` : undefined],
    ['graph_fixed_margins', fm],
  ]);
  status(`グラフを固定しました（${name.split('/').pop()} に保存）。graph-app に描かせないので、すぐ表示されます。ボックスの大きさを変えても描き直さず、同じ組の軸の位置合わせもしません`);
}

// PNG に文字を入れる（iTXt。圧縮なし、UTF-8）。IHDR のすぐ後ろに置く
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(u8) {
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
async function pngWithText(blob, keyword, text) {
  const src = new Uint8Array(await blob.arrayBuffer());
  const enc = new TextEncoder();
  const body = new Uint8Array([...enc.encode(keyword), 0, 0, 0, 0, 0, ...enc.encode(text)]);
  const type = enc.encode('iTXt');
  const chunk = new Uint8Array(12 + body.length);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, body.length);
  chunk.set(type, 4);
  chunk.set(body, 8);
  const forCrc = new Uint8Array(4 + body.length);
  forCrc.set(type, 0);
  forCrc.set(body, 4);
  dv.setUint32(8 + body.length, crc32(forCrc));
  // 先頭 8 バイトの印と IHDR（長さ 13 → 25 バイト）の後ろに入れる
  const at = 8 + 25;
  const out = new Uint8Array(src.length + chunk.length);
  out.set(src.subarray(0, at), 0);
  out.set(chunk, at);
  out.set(src.subarray(at), at + chunk.length);
  return new Blob([out], { type: 'image/png' });
}

// YAML の図の幅（graph-app の px）。書いていなければ graph-app の既定
function graphFigWidth(doc) {
  const FIG_DEFAULT = { scatter: 380, bar: 410, box: 410, stacked: 400 };
  return Number(doc?.style?.vals?.['fig-width']) || FIG_DEFAULT[doc?.chart] || 400;
}

// グラフを graph-app の画面で直す。完了したら YAML のファイルを書き換え、このボックスは自動でそろえないようにする
async function openGraphEdit(box) {
  const src = String(box.node?.image || '');
  if (!S.source?.writable) {
    // 書き戻せないときは、トリミングの画面を開く
    status('グラフの編集は、フォルダを開いているときだけできます（YAML のファイルに書き戻すため）。トリミングの画面を開きます', true);
    const el = curSlide().elements.find((x) => x.path === box.path && x.type === 'image');
    return cropDialog(box, box.node, el);
  }
  let doc;
  try {
    doc = YAML.parse(await S.source.readText(src));
  } catch (e) {
    return status(`${src} を読めません：${e.message}`, true);
  }
  // 編集画面の図の幅は YAML の図の幅（fig-width）のまま。graph-app は図の幅によらず同じ大きさで画面に出すので、
  // 幅を変えると文字の大きさ・線の太さの数値の見え方が変わってしまう。高さだけボックスの形に合わせる
  const want = S.graphs.get(graphKey(src, box.path))?.want;
  const fw = graphFigWidth(doc);
  const fh = want?.w > 0 ? Math.round((fw * want.h) / want.w) : undefined;
  // 図の 1px がスライドの何 pt か（graph-app の文字の大きさの欄に、スライドでの大きさを書き添えるため）。
  // 描いた大きさ（want）があればそれから、固定したグラフ（描いていない）は図の幅がボックスの幅になる倍率で
  const gel = curSlide().elements.find((x) => x.path === box.path && x.type === 'image');
  const gc = gel && (gel.cell || gel.rect);
  const boxPt = gc?.w > 0 ? convert(gc.w, S.layout.unit, 'pt') : 0;
  const ptPerPx = boxPt > 0 ? boxPt / (want?.w > 0 ? want.w : fw) : undefined;
  // 同じ組のほかのグラフ（YAML ごとに 1 つ）。完了したとき、文字・線の設定を写す
  const g = S.graphGroupOf?.get(box.path);
  const peerSrcs = g ? [...new Set((curSlide()?.boxes || []).filter((b) => b.path !== box.path && S.graphGroupOf.get(b.path) === g).map((b) => String(b.node?.image || '')).filter((x) => x && x !== src))] : [];
  let r;
  try {
    r = await editGraph(doc, { width: fw, height: fh, ptPerPx, title: src, fixed: box.node?.graph_fixed != null, plotAligned: box.node?.plot_height != null || box.node?.plot_width != null, shareLabel: peerSrcs.length ? '同じ組のほかのグラフにも、文字・線の設定を写す' : '' });
  } catch (e) {
    return status(`グラフを編集できません：${e.message}`, true);
  }
  if (!r) return;
  if (r.switchTo === 'crop') {
    const el = curSlide().elements.find((x) => x.path === box.path && x.type === 'image');
    return cropDialog(box, box.node, el);
  }
  try {
    await S.source.writeFile(src, r.yaml);
  } catch (e) {
    return status(`${src} に書き込めません：${e.message}`, true);
  }
  const copied = [], failed = [];
  if (r.share && peerSrcs.length) {
    for (const ps of peerSrcs) {
      try {
        const pd = YAML.parse(await S.source.readText(ps));
        copyGraphStyle(r.doc, pd);
        await S.source.writeFile(ps, graphYamlText(pd));
        copied.push(ps.split('/').pop());
      } catch (e) {
        failed.push(`${ps.split('/').pop()}（${e.message}）`);
      }
    }
  }
  const others = (curSlide()?.boxes || []).filter((b) => b.path !== box.path && String(b.node?.image || '') === src).length;
  S.mergeHist = false;
  // 直した内容を反映するため、固定を外す。以前の版が書いた graph_auto は使わないので消す
  // 「ボックスいっぱいに合わせる」で閉じたときは、プロットの高さ・幅の記録（plot_height・plot_width）も消す
  const unset = [['graph_fixed', undefined], ['graph_fixed_plot', undefined], ['graph_fixed_plot_w', undefined], ['graph_auto', undefined], ...(r.fitBox ? [['plot_height', undefined], ['plot_width', undefined]] : [])].filter(([k]) => box.node?.[k] !== undefined);

  if (unset.length) await editMany(box, unset);
  else await rebuild();
  // 編集画面で「図として固定」が入っていたとき：描き直し終わるのを待って、その図で固定する
  if (r.fix) {
    await graphJob?.catch(() => {});
    const b2 = findBox(box.path);
    if (b2) await setGraphFixed(b2, true);
    return;
  }
  status(`${src} を保存しました${copied.length ? `。${copied.join('、')} にも文字・線の設定を写しました` : ''}${failed.length ? `。写せなかったもの：${failed.join('、')}` : ''}${others ? `。同じ YAML を使っているほかの ${others} 個のボックスも変わります` : ''}。YAML の書き換えは ⌘Z では戻りません`, failed.length > 0);
}

// 同じ組のグラフで共通にする設定（文字・線・図の幅）。図の幅も同じにすると、倍率が同じになり文字の大きさがそろう。
// 種類（chart）が違うグラフには、どの種類にもある項目だけ写す。元のグラフに無い項目（既定値のまま）は、写す先からも消す
// xlabel-font-size・xlabel-font は、どの種類でも横軸名（graph-app で 4 種類の意味をそろえた。棒グラフ・箱ひげ図の群の名前は group-font-size）
const GRAPH_SHARE_COMMON = ['fig-width', 'font-size', 'axis-width', 'axis-font', 'label-font-size', 'label-font', 'xlabel-font-size', 'xlabel-font', 'ylabel-label-offset', 'ylabel-axis-offset'];
const GRAPH_SHARE_KIND = {
  scatter: ['marker-size', 'marker-edge-width', 'line-width', 'errbar-width', 'xlabel-label-offset', 'sig-scale', 'sig-gap'],
  bar: ['group-font-size', 'sglabel-font-size', 'xlabel-offset', 'sglabel-offset', 'xtitle-offset', 'bar-edge-lw', 'eb-linewidth', 'cap-size', 'dot-size', 'dot-stroke-lw', 'bar-width', 'sig-scale', 'sig-gap', 'y2label-font-size', 'y2label-axis-offset'],
  box: ['group-font-size', 'sglabel-font-size', 'xlabel-offset', 'sglabel-offset', 'xtitle-offset', 'bar-edge-lw', 'eb-linewidth', 'cap-size', 'dot-size', 'dot-stroke-lw', 'bar-width', 'sig-scale', 'sig-gap', 'dbox-lw', 'y2label-font-size', 'y2label-axis-offset'],
  stacked: ['xlabel-label-offset'],
};
function copyGraphStyle(from, to) {
  const same = from?.chart === to?.chart || (['bar', 'box'].includes(from?.chart) && ['bar', 'box'].includes(to?.chart));
  const keys = [...GRAPH_SHARE_COMMON, ...(same ? GRAPH_SHARE_KIND[from.chart] || [] : [])];
  const fv = from?.style?.vals || {};
  to.style = to.style || {};
  const tv = (to.style.vals = to.style.vals || {});
  for (const k of keys) {
    if (fv[k] !== undefined) tv[k] = fv[k];
    else delete tv[k];
  }
  return to;
}
// graph-app と同じ書き方（数の並びは 1 行）で YAML にする
function graphYamlText(doc) {
  const d = new YAML.Document(doc);
  YAML.visit(d, { Seq(_, n) { if (n.items.every((i) => YAML.isScalar(i))) n.flow = true; } });
  return d.toString({ lineWidth: 0 });
}

// グラフ（graph-app の YAML）の「そろえる組」。同じ組のグラフどうしで、文字・線の大きさ（倍率）と軸の位置をそろえる
function graphGroupRow(box, node) {
  const cur = node.graph_group != null ? String(node.graph_group) : '';
  const names = [...new Set((curSlide()?.boxes || []).map((b) => b.node?.graph_group).filter((g) => g != null && String(g) !== 'none').map(String))].sort();
  const fresh = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').find((c) => !names.includes(c)) || `G${names.length + 1}`;
  const opts = [['', '自動（同じ列・同じ段のグラフ）'], ['none', 'なし（このグラフだけで決める）'], ...names.map((g) => [g, `組 ${g}`]), ['__new', `新しい組（組 ${fresh}）`]];
  const sel = selectEl(opts, cur, (v) => edit(box, 'graph_group', v === '' ? undefined : v === '__new' ? fresh : v));
  // いま同じ組になっているほかのグラフ
  const g = S.graphGroupOf?.get(box.path);
  const label = (b) => String(b.node?.image || b.path).split('/').pop();
  const peers = g ? (curSlide()?.boxes || []).filter((b) => b.path !== box.path && S.graphGroupOf.get(b.path) === g).map(label) : [];
  const note = cur === 'none' ? 'ほかのグラフとはそろえません' : peers.length ? `同じ組のグラフ：${peers.join('、')}` : '同じ組のほかのグラフはありません';
  const wrap = h('div');
  const fixed = node.graph_fixed != null;
  wrap.append(checkEl('図として固定', fixed, (x) => setGraphFixed(box, x)));
  if (fixed) wrap.append(h('div', 'note', `図（${String(node.graph_fixed).split('/').pop()}）を使っています。graph-app で描き直さないので、すぐ表示されます。ボックスの大きさを変えても描き直さず、軸の位置合わせもしません`));
  wrap.append(row('そろえる組', sel, note));
  const acts = h('div', 'actions');
  acts.append(btn('graph-app で編集…', () => openGraphEdit(box)));
  wrap.append(acts);
  return wrap;
}

function imageFields(box, node, inh) {
  const fs = fieldset(null);
  const opts = imageOpts(node.image);
  const srcIn = h2(
    selectEl(opts, String(node.image), (v) => withImage(v, (p) => setBoxImage(box, [['image', p]]))),
    pickBtn((path) => setBoxImage(box, [['image', path]])),
  );
  const el = S.layout && curSlide().elements.find((e) => e.path === box.path && e.type === 'image');
  fs.append(
    row('画像', srcIn),
    row('収め方', selectEl(FIT_OPTS, node.fit ?? inh.fit ?? 'contain', (v) => edit(box, 'fit', v))),
    row('横の位置', selectEl(H_OPTS, node.align ?? inh.align ?? alignDefault(box.kind, node, 'align'), (v) => edit(box, 'align', v))),
    row('縦の位置', selectEl(V_OPTS, node.valign ?? inh.valign ?? alignDefault(box.kind, node, 'valign'), (v) => edit(box, 'valign', v))),
  );
  if (isGraphSrc(node.image)) fs.append(graphGroupRow(box, node));
  const acts = h('div', 'actions');
  // 画像の上下に隙間があるときだけ、詰めるボタンを出す
  if (el && imageHasGap(box)) acts.append(btn('画像の上下の余白を詰める', () => fitImageBelow(box)));
  fs.append(acts);
  return fs;
}

// ---------------------------------------------------------------- 画像の補正（明るさ/コントラスト・透明度）
// PowerPoint の「修整」「透明度」と同じく、段階を縮小画像の一覧から選ぶ。細かい値は数の欄で決める。
// 書くのは image_brightness・image_contrast・image_transparency（%。units.js の imageAdjOf）
const LUM_STEPS = [-40, -20, 0, 20, 40];
const ALPHA_STEPS = [0, 15, 30, 50, 65, 80, 95];
const pct = (v) => (v > 0 ? `+${v}%` : v < 0 ? `−${-v}%` : '0%');
const adjNum = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const adjThumbBases = new Map(); // 画像の URL と切り抜き → 縮小画像の画素（ImageData）

// 縮小画像の元：画面に出している画像を、切り抜いた範囲で、縦 46px ほどに縮める
async function adjThumbBase(el) {
  const url = S.imageURLs.get(el.key ?? el.src);
  if (!url) return null;
  const k = `${url}\u0000${el.crop.join(',')}`;
  if (adjThumbBases.has(k)) return adjThumbBases.get(k);
  const im = new Image();
  im.src = url;
  await im.decode();
  const [l, t, r, b] = el.crop;
  const sw = (r - l) * im.naturalWidth;
  const sh = (b - t) * im.naturalHeight;
  let th = 46;
  let tw = Math.round((th * sw) / sh);
  if (tw > 72) {
    tw = 72;
    th = Math.max(8, Math.round((tw * sh) / sw));
  }
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, tw);
  cv.height = Math.max(1, th);
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(im, l * im.naturalWidth, t * im.naturalHeight, sw, sh, 0, 0, cv.width, cv.height);
  const data = g.getImageData(0, 0, cv.width, cv.height);
  adjThumbBases.set(k, data);
  return data;
}
// 縮小画像に補正をかけて描く（透明度は市松模様の上に重ねる）
function drawAdjThumb(cv, base, b, c, a) {
  cv.width = base.width;
  cv.height = base.height;
  const g = cv.getContext('2d');
  const img = applyLum(new ImageData(new Uint8ClampedArray(base.data), base.width, base.height), b / 100, c / 100);
  if (!a) return g.putImageData(img, 0, 0);
  for (let y = 0; y < cv.height; y += 6) for (let x = 0; x < cv.width; x += 6) {
    g.fillStyle = ((x + y) / 6) % 2 ? '#d1d5db' : '#ffffff';
    g.fillRect(x, y, 6, 6);
  }
  const tmp = document.createElement('canvas');
  tmp.width = cv.width;
  tmp.height = cv.height;
  tmp.getContext('2d').putImageData(img, 0, 0);
  g.globalAlpha = 1 - a / 100;
  g.drawImage(tmp, 0, 0);
}

// 書式パネルの「明るさ/コントラスト ▾」「透明度 ▾」のメニューの中身。kind：'lum'（明るさ/コントラスト）か 'alpha'（透明度）
// onDone：値を書き込んだあとに呼ぶ（メニューの中身を、新しい値で作り直すため）
function adjMenuContent(kind, box, el, onDone = () => {}) {
  const node = box.node || {};
  const B = adjNum(node.image_brightness);
  const C = adjNum(node.image_contrast);
  const A = adjNum(node.image_transparency);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v) * 10) / 10));
  const setLum = (b, c) => Promise.resolve(editMany(box, [['image_brightness', b || undefined], ['image_contrast', c || undefined]])).then(onDone);
  const setOne = (k, v, lo, hi) => Promise.resolve(edit(box, k, clamp(v, lo, hi) || undefined)).then(onDone);
  const wrap = h('div', 'adj');
  const cells = []; // [canvas, b, c, a]
  const cell = (title, on, onClick, b, c, a) => {
    const x = h('button', `adj-cell${on ? ' on' : ''}`);
    x.type = 'button';
    x.title = title;
    const cv = h('canvas');
    x.append(cv);
    x.onmousedown = (ev) => ev.preventDefault();
    x.onclick = onClick;
    cells.push([cv, b, c, a]);
    return x;
  };
  const grid = h('div', 'adj-grid');
  if (kind === 'lum') {
    // 横に明るさ、縦にコントラスト（PowerPoint と同じ並び）
    wrap.append(h('div', 'rich-menu-label', `明るさ/コントラスト（いま：明るさ ${pct(B)}・コントラスト ${pct(C)}）`));
    grid.style.gridTemplateColumns = `repeat(${LUM_STEPS.length}, auto)`;
    for (const c of LUM_STEPS) for (const b of LUM_STEPS) grid.append(cell(`明るさ: ${pct(b)}  コントラスト: ${pct(c)}`, b === B && c === C, () => setLum(b, c), b, c, A));
    wrap.append(grid,
      row('明るさ', numEl(B, '0', (v) => setOne('image_brightness', v, -100, 100), 1), '−100〜100 %'),
      row('コントラスト', numEl(C, '0', (v) => setOne('image_contrast', v, -100, 100), 1), '−100〜100 %'));
    if (B || C) {
      const acts = h('div', 'actions');
      acts.append(btn('元に戻す（0%・0%）', () => setLum(0, 0)));
      wrap.append(acts);
    }
  } else {
    wrap.append(h('div', 'rich-menu-label', `透明度（いま：${A}%）`));
    grid.style.gridTemplateColumns = `repeat(${ALPHA_STEPS.length}, auto)`;
    for (const a of ALPHA_STEPS) grid.append(cell(`透明度: ${a}%`, a === A, () => setOne('image_transparency', a, 0, 100), B, C, a));
    wrap.append(grid, row('透明度', numEl(A, '0', (v) => setOne('image_transparency', v, 0, 100), 1), '0〜100 %（0 で不透明）'));
  }
  // 縮小画像は、画像を読んでから描く
  adjThumbBase(el).then((base) => {
    if (base) for (const [cv, b, c, a] of cells) drawAdjThumb(cv, base, b, c, a);
  }).catch(() => {});
  return wrap;
}

// ---------------------------------------------------------------- レイアウトを取り込む
// サブフォルダの layout.yaml の 1 枚の、ボックスの木を写す。写した後はこの文書の普通のボックスになる
async function readSubLayout(file) {
  const sub = parse(await S.source.readText(file)).toJS() || {};
  const templates = {};
  for (const f of await S.source.list(joinPath(dirOf(file), 'templates'), 0)) {
    if (/\.ya?ml$/.test(f)) templates[f.split('/').pop().replace(/\.ya?ml$/, '')] = parse(await S.source.readText(f)).toJS();
  }
  return resolveDoc(sub, templates);
}

function importFields(box) {
  const fs = fieldset('レイアウトを取り込む');
  if (!S.layoutFiles.length) {
    fs.append(h('p', 'note', 'このフォルダの中のサブフォルダに、取り込める layout.yaml がありません（例：fig_intro/layout.yaml）。'));
    const acts0 = h('div', 'actions');
    acts0.append(btn('やめる', () => { S.importFor = null; renderProps(); }));
    fs.append(acts0);
    return fs;
  }
  const opts = S.layoutFiles.map((f) => [f, f.replace(/\/layout\.ya?ml$/, '')]);
  let file = opts[0][0];
  let page = null;
  const pageRow = h('div');
  const loadPages = async () => {
    pageRow.innerHTML = '';
    page = null;
    try {
      const sub = await readSubLayout(file);
      const ids = (sub.slides || []).map((x, i) => x.id || `s${i + 1}`);
      if (ids.length > 1) {
        page = ids[0];
        pageRow.append(row('ページ', selectEl(ids.map((id, i) => [id, `${i + 1}ページ（${id}）`]), page, (v) => { page = v; })));
      }
    } catch (e) {
      pageRow.append(h('p', 'warn', `読めません: ${e.message}`));
    }
  };
  fs.append(
    row('レイアウト', selectEl(opts, file, (v) => { file = v; loadPages(); })),
    pageRow,
    h('p', 'note', 'そのレイアウトのボックスの組み合わせ（分割・比率・文字・画像）を、このボックスの中身として写します。写した後は、このスライドの普通のボックスとして直せます（元のファイルとはつながりません）。'),
  );
  const acts = h('div', 'actions');
  acts.append(btn('取り込む', () => doImport(box, file, page)), btn('やめる', () => { S.importFor = null; renderProps(); }));
  fs.append(acts);
  loadPages();
  return fs;
}

async function doImport(box, file, page) {
  if (!box.src || box.src.mode !== 'direct') return status('取り込めるのは、layout.yaml に直接書いたボックスだけです（テンプレートの中は不可）', true);
  try {
    const sub = await readSubLayout(file);
    const node = box.node && typeof box.node === 'object' ? box.node : {};
    const pad = parseBox(node.padding, S.layout.unit);
    const rect = { w: box.rect.w - pad.l - pad.r, h: box.rect.h - pad.t - pad.b };
    const usedIds = curSlide().boxes.filter((b) => b.id && b.path !== box.path).map((b) => b.id);
    const { node: imported, scale, dropped } = importLayout(sub, { slide: page, dir: dirOf(file), unit: S.layout.unit, rect, usedIds });
    const target = Object.fromEntries(Object.entries(plain(node) || {}).filter(([k]) => typeof k === 'string'));
    // 取り込み元の印を残す（選択対象「既存レイアウト」で、塊ごと選ぶため）
    imported.from_layout = file;
    replaceNode(S.files[box.src.file].doc, box.src.path, placeImported(target, imported));
    S.importFor = null;
    await fileChanged(box.src.file);
    const msg = [`${file} を取り込みました（倍率 ${+(scale * 100).toFixed(1)}%）`];
    if (dropped.length) msg.push(`このスライドですでに使っている id を外しました: ${dropped.join(', ')}`);
    status(msg.join('。'));
  } catch (e) {
    status(`取り込めません: ${e.message}`, true);
  }
}

async function cropDialog(box, node, el) {
  const nat = S.imageSizes.get(String(node.image));
  if (!nat) return status(`画像を読めません：${S.imageErrors.get(String(node.image)) || '理由は分かりません'}`, true);
  const cell = el?.cell || box.rect;
  const sbc = scalebarCtx(box);
  const result = await openCrop({
    src: String(node.image),
    url: S.imageURLs.get(String(node.image)),
    natural: nat,
    crop: node.crop || [0, 0, 1, 1],
    cellAspect: cell.w / cell.h,
    // 「ボックスいっぱいに広げる」にしたときの枠（既定の余白を付けない）の縦横比
    coverAspect: (() => {
      const p = parseBox(imagePadding(node, 'cover'), S.layout.unit);
      return (box.rect.w - p.l - p.r) / (box.rect.h - p.t - p.b);
    })(),
    // はみ出た部分のどちら側を切るか（揃え方）
    align: node.align ?? box.inherited?.align ?? alignDefault('image', node, 'align'),
    valign: node.valign ?? box.inherited?.valign ?? alignDefault('image', node, 'valign'),
    lockDefault: (node.fit ?? box.inherited?.fit) === 'cover',
    // 画像を収める枠の大きさ（pt）。他画像のスケールに合わせるときと、スケールバーの文字の大きさに使う
    cellPt: { w: (cell.w / PER_INCH[S.layout.unit]) * 72, h: (cell.h / PER_INCH[S.layout.unit]) * 72 },
    coverPt: (() => {
      const p = parseBox(imagePadding(node, 'cover'), S.layout.unit);
      return { w: ((box.rect.w - p.l - p.r) / PER_INCH[S.layout.unit]) * 72, h: ((box.rect.h - p.t - p.b) / PER_INCH[S.layout.unit]) * 72 };
    })(),
    fit: node.fit ?? box.inherited?.fit ?? 'contain',
    fitOpts: FIT_OPTS,
    scalebar: node.scalebar ?? null,
    ...sbc,
    otherImages: otherImageBoxes(box).length,
    cropFrom: cropFromList(box),
    gapOpt: true,
    graphSwitch: isGraphSrc(node.image),
  });
  if (!result) return;
  if (result.switchTo === 'graph') return openGraphEdit(box);
  // 画像を削除：ボックスから画像とトリミングを外す（フォルダの画像のファイルは残す）
  if (result.remove) return editMany(box, [['image', undefined], ['crop', undefined]]).then(() => status('画像を削除しました（⌘Z で戻せます）'));
  const pairs = [['crop', result.crop === 'clear' ? undefined : result.crop]];
  if (result.fit !== (node.fit ?? box.inherited?.fit ?? 'contain')) pairs.push(['fit', result.fit]);
  if (result.scalebar !== undefined && JSON.stringify(result.scalebar) !== JSON.stringify(node.scalebar ?? null)) pairs.push(['scalebar', result.scalebar ?? undefined]);
  // このスライドのほかのスケールバーにも、同じ見た目（色・光彩・文字・線・間隔）を書く
  if (result.sbAll && result.sbLook) {
    const lk = result.sbLook;
    for (const o of curSlide().boxes) {
      if (o.path === box.path || !o.src || !o.node?.scalebar || typeof o.node.scalebar !== 'object') continue;
      const doc = S.files[o.src.file].doc;
      for (const k of ['color', 'glow', 'size', 'width', 'gap', 'bold', 'dx']) setProp(doc, o.src.path, ['scalebar', k], lk[k]);
    }
  }
  // このスライドのほかの画像にも、同じトリミングの大きさ（画像に対する幅・高さの割合）を書く。位置（左上）はそれぞれのまま。
  // はみ出すときだけ、収まるところまで左上を戻す
  if (result.cropAll) {
    const c = result.crop === 'clear' ? [0, 0, 1, 1] : result.crop;
    const w = c[2] - c[0];
    const h = c[3] - c[1];
    const r3 = (v) => Math.round(v * 1000) / 1000;
    for (const o of otherImageBoxes(box)) {
      const doc = S.files[o.src.file].doc;
      const oc = Array.isArray(o.node.crop) && o.node.crop.length === 4 ? o.node.crop.map(Number) : [0, 0, 1, 1];
      const l = Math.min(Math.max(0, oc[0]), 1 - w);
      const t = Math.min(Math.max(0, oc[1]), 1 - h);
      const full = w >= 0.9995 && h >= 0.9995;
      setProp(doc, o.src.path, 'crop', full ? undefined : [r3(l), r3(t), r3(l + w), r3(t + h)]);
    }
  }
  // トリミングする前の、画像の見えている位置とトリミング（切ったあと、残した部分をその場に残すため）
  const cropPaths = [box.path, ...(result.cropAll ? otherImageBoxes(box).map((o) => o.path) : [])];
  const before = new Map();
  for (const p of cropPaths) {
    const el = curSlide().elements.find((e) => e.path === p && e.type === 'image');
    const b = findBox(p);
    if (el && b) before.set(p, { disp: el.rect, cell: el.cell, crop: Array.isArray(b.node?.crop) && b.node.crop.length === 4 ? b.node.crop.map(Number) : [0, 0, 1, 1] });
  }
  await editMany(box, pairs);
  // 切り替えが入っていれば、描き直したあとの画像の高さに合わせて、上下の余白を詰める（ほかの画像にも適用したなら、それらも）
  // 詰められないとき（左右に並ぶ段で、ほかの画像がまだ高いなど）は、注意を出さずにそのままにする
  if (result.fitGap) {
    const gaps = cropPaths.filter((p) => { const b = findBox(p); return b && b.kind === 'image' && imageHasGap(b); });
    // 詰めた書き換えは、トリミングと合わせて 1 回として記録する（⌘Z 1 回で両方戻る）
    if (gaps.length) {
      S.mergeHist = true;
      await fitImagesBelow(gaps, true);
      S.mergeHist = false;
    }
  }
  await keepCroppedInPlace(cropPaths, before);
  await snapCoverHeights(cropPaths);
  // 左右の余白も同じように詰める（1 つずつ。詰めるたびに描き直されるので、順に待つ）
  if (result.fitGapX) {
    const paths = [box.path, ...(result.cropAll ? otherImageBoxes(findBox(box.path) || box).map((o) => o.path) : [])];
    let done = 0;
    for (const p of paths) {
      const b = findBox(p);
      if (!b || b.kind !== 'image') continue;
      S.mergeHist = true;
      let r = fitImageSide(b);
      if (r && r.then) r = await r;
      S.mergeHist = false;
      if (r) done++;
    }
    if (done) status('画像の左右の余白を詰めました');
  }
}

// 並ぶ画像の大きさがわずかに違うとき、「ボックスいっぱいに広げる（cover）」の画像のボックスを、隣の（cover でない）画像に合わせる。
// 左右に並ぶ（上端がそろっている）画像は高さを、上下に並ぶ（左端がそろっている）画像は幅を合わせる。
// cover の画像は、ボックスの大きさを変えても隙間ができないため（ほかの画像の較正に合わせて拡大縮小したときの、較正のわずかなずれで、大きさがずれるのを防ぐ）。
// 「わずか」は、画像の大きさに対する差の割合が maxRel（既定 2%）未満のとき
async function snapCoverHeights(paths, maxRel = 0.02) {
  const fitOf = (b) => b.node?.fit ?? b.inherited?.fit ?? 'contain';
  const near = (u, v) => Math.abs(u - v) > 0.005 && Math.abs(u - v) < maxRel * Math.max(u, v);
  const peersOf = (b, ax) =>
    curSlide().boxes.filter((x) => x.kind === 'image' && x.path !== b.path && x.src && (ax === 'h' ? Math.abs(x.rect.y - b.rect.y) < 0.01 && near(x.rect.h, b.rect.h) : Math.abs(x.rect.x - b.rect.x) < 0.01 && near(x.rect.w, b.rect.w)));
  for (const p0 of paths) {
    for (const ax of ['h', 'w']) {
      const b = findBox(p0);
      if (!b || b.kind !== 'image' || !b.src) continue;
      // 合わせる組：[基準（cover でない）, 合わせる（cover）]
      let pair = null;
      if (fitOf(b) === 'cover') {
        const a = peersOf(b, ax).find((x) => fitOf(x) !== 'cover');
        if (a) pair = [a, b];
      } else {
        const c = peersOf(b, ax).find((x) => fitOf(x) === 'cover');
        if (c) pair = [b, c];
      }
      if (!pair) continue;
      const plan = alignPlan(pair[0], pair[1], ax);
      if (!plan || plan.none) continue;
      S.mergeHist = true;
      try {
        let r = plan.run();
        if (r && r.then) r = await r;
        if (r && r.file) await fileChanged(r.file);
      } finally {
        S.mergeHist = false;
      }
    }
  }
}

// トリミングで片側だけを切ったとき、残した部分が、切る前と同じ所に見えるようにする。
// 切る前に画像がマスの上端（下端・左端・右端）についていて、下だけ（上だけ・右だけ・左だけ）を切り、詰められずにマスに余りが残ったら、
// 上寄せ（下寄せ・左寄せ・右寄せ）を書く。そうしないと、低くなった画像がマスの真ん中に寄り、上端が隣とそろわなくなる。
// 寄せを自分で書いてある画像は変えない。⌘Z 1 回でトリミングと合わせて戻る
async function keepCroppedInPlace(paths, before) {
  const eps = 0.005;
  for (const p of paths) {
    const b = findBox(p);
    const old = before.get(p);
    const el = curSlide().elements.find((e) => e.path === p && e.type === 'image');
    if (!b || !old || !el || !b.src) continue;
    const c = Array.isArray(b.node?.crop) && b.node.crop.length === 4 ? b.node.crop.map(Number) : [0, 0, 1, 1];
    const o = old.crop;
    const D = old.disp;
    const C = old.cell;
    const pairs = [];
    const gapV = el.cell.h - el.rect.h > 0.01;
    const gapH = el.cell.w - el.rect.w > 0.01;
    if (gapV && b.node?.valign == null) {
      const cutT = c[1] - o[1] > 1e-4;
      const cutB = o[3] - c[3] > 1e-4;
      if (cutB && !cutT && Math.abs(D.y - C.y) < eps) pairs.push(['valign', 'top']);
      else if (cutT && !cutB && Math.abs(D.y + D.h - (C.y + C.h)) < eps) pairs.push(['valign', 'bottom']);
    }
    if (gapH && b.node?.align == null) {
      const cutL = c[0] - o[0] > 1e-4;
      const cutR = o[2] - c[2] > 1e-4;
      if (cutR && !cutL && Math.abs(D.x - C.x) < eps) pairs.push(['align', 'left']);
      else if (cutL && !cutR && Math.abs(D.x + D.w - (C.x + C.w)) < eps) pairs.push(['align', 'right']);
    }
    if (!pairs.length) continue;
    S.mergeHist = true;
    try {
      await editMany(b, pairs);
    } finally {
      S.mergeHist = false;
    }
  }
}

// 画像のボックスの幅を、表示している画像の幅（余白を含む）まで縮める。空いた分は、すぐ右のボックスが受け取る
// （いちばん右なら、空きのボックスを右に足す）。縮めたら真（か、真になる Promise）、縮められなければ null
function fitImageSide(box) {
  const el = curSlide().elements.find((e) => e.path === box.path && e.type === 'image');
  if (!el) return null;
  const pad = parseBox(imagePadding(box.node), S.layout.unit);
  const need = Math.ceil((el.rect.w + pad.l + pad.r) * 100) / 100;
  if (box.rect.w - need < 0.01) return null;
  const c = sizeCtrl(box, 'cols');
  if (!c) return null;
  for (let b = box; b && b.path !== c.child.path; b = b.parent ? findBox(b.parent) : null) if (b !== box && b.kind === 'grid') return null;
  return resizeAlong(c, 'cols', c.child.path === box.path ? need : c.child.rect.w - (box.rect.w - need)) || null;
}

// トリミング画面で選べる、同じスライドのほかの画像のトリミング（同じ範囲・収め方は 1 つにまとめる）。{ label, crop, fit }
function cropFromList(box) {
  const seen = new Set();
  const out = [];
  for (const o of (curSlide()?.boxes || []).filter((x) => x.path !== box.path && x.kind === 'image' && x.node?.image != null)) {
    const c = Array.isArray(o.node.crop) && o.node.crop.length === 4 ? o.node.crop.map(Number) : null;
    if (!c) continue;
    const fit = o.node.fit ?? o.inherited?.fit ?? 'contain';
    const key = JSON.stringify([c, fit]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label: String(o.node.image), crop: c, fit });
  }
  const short = shortNames((curSlide()?.boxes || []).filter((o) => o.node?.image != null).map((o) => String(o.node.image)));
  for (const x of out) x.label = short.get(x.label) || x.label;
  return out;
}

// 同じスライドの、ほかの画像のボックス（layout.yaml に直接書いたもの）
function otherImageBoxes(box) {
  return (curSlide()?.boxes || []).filter((o) => o.path !== box.path && o.kind === 'image' && o.src?.mode === 'direct' && o.node && typeof o.node === 'object' && o.node.image != null);
}

// トリミング画面のスケールバーに渡すもの：スライドでの 1 画素あたりの大きさ（pt）と、同じスライドのほかのスケールバーの設定
function scalebarCtx(box) {
  const slide = curSlide();
  const e = slide?.elements.find((x) => x.type === 'image' && x.path === box.path);
  const u = S.layout.unit;
  const ptPerNatural = e ? ((e.rect.w / PER_INCH[u]) * 72) / ((e.crop[2] - e.crop[0]) * e.natural.w) : null;
  // 同じ設定のバーは 1 つにまとめる。名前は、設定（長さ・色・太さ・文字）と、画像の名前の違う部分
  const groups = new Map();
  for (const o of (slide?.boxes || []).filter((o) => o.path !== box.path && o.node?.scalebar && typeof o.node.scalebar === 'object')) {
    const sb = plain(o.node.scalebar);
    // 位置（画像の中の割合）だけが違うバーは同じものとみなす（位置は最初のバーのものを使う）
    // （書いた順が違っても同じとみなすため、名前の順に並べて比べる）
    const sorted = (v) => (v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
    // 書いていない項目は既定の値として比べる（「光彩なし」を書いたバーと書いていないバーは同じ）
    const key = JSON.stringify(sorted({ ...sbStyle(sb), len: sb.len, unit: sb.unit, calib: sb.calib }));
    if (!groups.has(key)) groups.set(key, { sb, images: [] });
    groups.get(key).images.push(String(o.node.image || o.path));
  }
  const short = shortNames((slide?.boxes || []).filter((o) => o.node?.image != null).map((o) => String(o.node.image)));
  // 名前には、長さと、バーどうしで違う見た目（色・線・文字）だけを書く。最後に、そのバーのある画像
  const looks = [...groups.values()].map(({ sb }) => {
    const st = sbStyle(sb);
    return [sb.color === 'white' ? '白' : '黒', `線 ${st.width} pt`, `文字 ${st.size} pt`];
  });
  const differ = [0, 1, 2].filter((k) => new Set(looks.map((l) => l[k])).size > 1);
  const sbPresets = [...groups.values()].map(({ sb, images }, i) => {
    // 長さと、それが元画像の何 pixels か（較正）
    const bp = barPx(sb);
    const len = (sb.len > 0 && sb.unit ? `${sb.len} ${sb.unit}` : '長さなし') + (bp ? ` = ${Math.round(bp)} pixels` : '');
    const names = images.map((x) => short.get(x) || x).join('、');
    return { label: [len, ...differ.map((k) => looks[i][k])].join('・') + `（${names}）`, sb, image: images[0] };
  });
  // 較正した、ほかの画像のスケール（スライドの上で 1 m が何 pt か）。同じスケールの画像は 1 つにまとめる
  const scales = [];
  for (const o of (slide?.boxes || []).filter((o) => o.path !== box.path && o.node?.scalebar?.calib)) {
    const mpp = metersPerPx(plain(o.node.scalebar.calib));
    const oe = slide.elements.find((x) => x.type === 'image' && x.path === o.path);
    if (!mpp || !oe) continue;
    const ptPerMeter = ((oe.rect.w / PER_INCH[u]) * 72) / ((oe.crop[2] - oe.crop[0]) * oe.natural.w) / mpp;
    const name = short.get(String(o.node.image)) || String(o.node.image);
    // その画像のバー：「1 µm = 402 pixels」（他画像と同じバー設定の一覧と同じ書き方）
    const osb = plain(o.node.scalebar);
    const obp = barPx(osb);
    const bar = (osb.len > 0 && osb.unit ? `${osb.len} ${osb.unit}` : '長さなし') + (obp ? ` = ${Math.round(obp)} pixels` : '');
    const same = scales.find((x) => Math.abs(x.ptPerMeter / ptPerMeter - 1) < 0.002);
    if (same) {
      same.names.push(name);
      if (!same.bars.includes(bar)) same.bars.push(bar);
    } else scales.push({ ptPerMeter, names: [name], bars: [bar] });
  }
  const scaleRefs = scales.map((x) => ({ ptPerMeter: x.ptPerMeter, label: `${x.bars.join('／')}（${x.names.join('、')}）` }));
  return { ptPerNatural, sbPresets, scaleRefs };
}
// 画像の名前から、区別に要らない部分を除いた短い名前。{ 名前: 短い名前 }
// 名前を _ で区切り、半分を超える名前に出てくる区切りを除く（拡張子も除く）
function shortNames(list) {
  const base = (x) => String(x).split('/').pop().replace(/\.[^.]+$/, '');
  const names = [...new Set(list.map(base))];
  const count = new Map();
  for (const n of names) for (const t of new Set(n.split('_'))) count.set(t, (count.get(t) || 0) + 1);
  const out = new Map();
  for (const x of list) {
    const n = base(x);
    const keep = n.split('_').filter((t) => names.length < 3 || count.get(t) <= names.length / 2);
    out.set(x, keep.length ? keep.join('_') : n);
  }
  return out;
}

function wrapWhole(text, f) {
  let t = text;
  if (f.italic) t = `<i>${t}</i>`;
  if (f.bold) t = `<b>${t}</b>`;
  return t;
}

// 揃え方（横）と（縦）を 1 行に
function alignRow(box, node, inh, hDflt, vDflt) {
  // ほかの行と同じく、名前の列と入力の列に分ける（入力の左端を揃える）
  return fullRow(pairLine(
    ['揃え方（横）', selectEl(H_OPTS, node.align ?? inh.align ?? hDflt, (v) => edit(box, 'align', v))],
    ['揃え方（縦）', selectEl(V_OPTS, node.valign ?? inh.valign ?? vDflt, (v) => edit(box, 'valign', v))],
  ));
}

// 1 行に 2 つの組（名前・入力欄・単位）を並べる。1 つ目の名前は、ほかの行と同じ名前の列に置き、
// 1 つ目の入力欄は、ほかの行の入力欄と左端をそろえる。2 つ目の名前と入力欄は、同じ行の右半分に置く
function pairLine(a, b) {
  const line = h('span', 'in pair-line');
  const group = (ctl, unit) => {
    const g = h('span', 'pair');
    g.append(ctl);
    if (unit) g.append(h('span', 'pair-unit', unit));
    return g;
  };
  line.append(group(a[1], a[2]), h('label', 'pair-label', b[0]), group(b[1], b[2]));
  line._rowLabel = a[0];
  return line;
}
function fullRow(line) {
  return row(line._rowLabel || '', line);
}

// 文字の下地（text_bg）：付けるか・色・透明度（%）の 1 行
function textBgRows(box, node, edit) {
  const raw = node.text_bg;
  const cur = raw && typeof raw === 'object' ? plain(raw) : raw ? { color: String(raw) } : null;
  const on = !!cur?.color;
  const write = (patch) => {
    const next = { ...(cur || {}), ...patch };
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    return edit(box, 'text_bg', next);
  };
  const chk = document.createElement('input');
  chk.type = 'checkbox';
  chk.checked = on;
  chk.onchange = () => (chk.checked ? write({ color: S.lastTextBg || '#ffff00' }) : edit(box, 'text_bg', undefined));
  const c = document.createElement('input');
  c.type = 'color';
  c.setAttribute('list', refreshColorList());
  c.value = normColor(cur?.color) || S.lastTextBg || '#ffff00';
  c.onchange = () => {
    S.lastTextBg = c.value;
    return write({ color: c.value });
  };
  const t = numEl(on ? Math.round((1 - Number(cur.opacity ?? 1)) * 100) : 0, '', (v) => {
    const x = Math.min(100, Math.max(0, +v || 0));
    return write({ color: cur?.color || c.value, opacity: x ? Math.round((1 - x / 100) * 100) / 100 : undefined });
  }, 5);
  t.className = 'tb-alpha';
  t.disabled = !on;
  return [row('下地', h2(chk, c, h('span', null, '透明度'), t, '%'))];
}

// ---------------------------------------------------------------- 部品

// 「ファイルから選ぶ…」：Finder で画像を選び、layout.yaml と同じフォルダに写してから使う
function pickBtn(onPicked) {
  const b = btn('ファイルから選ぶ…', async () => {
    const path = await pickImageFile();
    if (!path) return;
    await onPicked(path);
    if (S.pickMsg) status(S.pickMsg); // 描き直しで消えないよう、書き換えの後に出す
  });
  b.className = 'pick-btn';
  return b;
}

async function pickImageFile() {
  if (!S.source?.writable) {
    status('画像は、フォルダを開いているときだけ追加できます', true);
    return null;
  }
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/png,image/jpeg,image/gif,image/svg+xml,image/webp,image/heic,image/heif,.heic,.heif,image/tiff,.tif,.tiff,.yaml,.yml';
  const file = await new Promise((res) => {
    input.onchange = () => res(input.files[0] || null);
    input.addEventListener('cancel', () => res(null));
    input.click();
  });
  if (!file) return null;
  return importImageFile(file);
}

// 画像のファイルを layout.yaml と同じフォルダに写し、そのパスを返す（Finder から選んだもの・ドラッグしてきたもの）
async function importImageFile(file) {
  const name = file.name.replace(/[\\/:*?"<>|]/g, '_');
  const path = name;
  // 同じ名前の画像がフォルダにあれば、上書きする（名前に _1 などを付けた別のファイルは作らない）。
  // 中身も同じなら、書き直さずにそのまま使う
  const existed = await S.source.exists(path);
  if (existed) {
    const old = await S.source.readBlob(path);
    if (old.size === file.size && (await old.arrayBuffer().then((a) => new Uint8Array(a).join())) === (await file.arrayBuffer().then((a) => new Uint8Array(a).join()))) {
      S.pickMsg = ''; // すでにフォルダにある画像なので、知らせることは無い
      return path;
    }
  }
  try {
    await S.source.writeFile(path, file);
  } catch (e) {
    status(`画像をフォルダに入れられません: ${e.message}`, true);
    return null;
  }
  // 上書きした画像は、読み込み直す（古い中身の大きさ・表示を使わない）
  if (existed) {
    const u = S.imageURLs.get(path);
    if (u && u.startsWith('blob:') && CONV_RE.test(path)) URL.revokeObjectURL(u);
    S.imageURLs.delete(path);
    S.imageSizes.delete(path);
    S.heicJpegs.delete(path);
    S.graphs.delete(path);
  }
  if (HEIC_RE.test(path)) {
    if (!S.heics.includes(path)) S.heics.push(path);
  } else if (!S.assets.includes(path)) S.assets.push(path);
  S.pickMsg = existed ? `フォルダの画像 ${path} を上書きしました（この画像を使っているほかのボックスも変わります）` : `画像 ${path} をフォルダに入れました`;
  return path;
}

// ボックスに画像を置く（pairs は image・crop の書き換え）。ボックスの大きさ・分け方は変えない
// （以前は、文字の高さに縮めたテキストのボックスなら下の空きのボックスと 1 つにしていたが、勝手にほかのボックスと
// まとめないため、やめた。大きくしたいときは、境界をドラッグする）
// 画像を置いた・替えたあと、画像の上下に余白があれば、そのまま詰める（置いた書き換えと合わせて 1 回として記録する。⌘Z 1 回で両方戻る）
async function setBoxImage(box, pairs) {
  const r = await editMany(box, pairs);
  if (!pairs.some(([k, v]) => k === 'image' && v)) return r;
  const b = findBox(box.path);
  if (b && b.kind === 'image' && b.src && imageHasGap(b)) {
    S.mergeHist = true;
    try {
      await fitImageBelow(b, true);
    } finally {
      S.mergeHist = false;
    }
  }
  return r;
}

// ドラッグしているものにファイルが入っているか
function hasFiles(e) {
  return [...(e.dataTransfer?.types || [])].includes('Files');
}

// ドラッグしてきた画像を置ける、マウスの下のボックス（空・文字・画像のボックス。文字のボックスでは文字の裏に置く）
function imageDropTarget(e) {
  if (S.layer !== 'main') return null;
  const b = leafAt(e);
  return b && b.src && ['empty', 'text', 'image'].includes(b.kind) ? b : null;
}

async function dropImage(box, files) {
  if (!box) return status(S.layer === 'main' ? '画像は、空・文字・画像のボックスの上で離してください' : '画像のドラッグは、ふつうの編集の画面でだけ使えます', true);
  const file = files.find((f) => f.type.startsWith('image/') || CONV_RE.test(f.name) || isGraphSrc(f.name));
  if (!file) return status('画像のファイルではありません（png・jpeg・gif・svg・webp・heic・tiff と、graph-app のグラフの YAML を置けます）', true);
  if (!S.source?.writable) return status('画像は、フォルダを開いているときだけ追加できます', true);
  const path = await importImageFile(file);
  if (!path) return;
  const pairs = [['image', path]];
  if ((box.node || {}).crop != null) pairs.push(['crop', undefined]);
  try {
    await setBoxImage(box, pairs);
  } catch (e) {
    return status(`画像を置けません: ${e.message}`, true);
  }
  // 画像を置いたボックスを選ぶ（続けてトリミング・余白などを変えられるように）
  if (S.layer === 'main' && findBox(box.path)) {
    select(box.path);
    startInline({ focus: false });
  }
  status(S.pickMsg || `画像 ${path} を置きました`);
}

// プレビューの外に落としたファイルを、ブラウザがそのまま開いて編集中の画面から離れないようにする
window.addEventListener('dragover', (e) => hasFiles(e) && e.preventDefault());
window.addEventListener('drop', (e) => hasFiles(e) && e.preventDefault());

// HEIC の写真を JPEG に変える。変換のライブラリ（heic-to。中の libheif が新しく、最近の iPhone の写真も読める）は、初めて使うときに読み込む
let heicLib = null;
function heicToJpeg(blob) {
  heicLib ||= new Promise((res, rej) => {
    const sc = document.createElement('script');
    sc.src = 'vendor/heic-to.js';
    sc.onload = () => res(window.HeicTo);
    sc.onerror = () => rej(new Error('変換のライブラリを読み込めません'));
    document.head.append(sc);
  });
  return heicLib.then((f) => f({ blob, type: 'image/jpeg', quality: 0.92 }));
}

// フォルダの HEIC を、メモリの中で JPEG に変える（一度変えたものは覚えておく）
function heicBlob(path) {
  if (!S.heicJpegs.has(path)) {
    // 変えている途中の表示は出さない（画像を開くたびにファイル名が次々に出て、何の表示か分からないため）
    const p = S.source.readBlob(path).then(HEIC_RE.test(path) ? heicToJpeg : tiffToPng);
    p.catch(() => S.heicJpegs.delete(path));
    S.heicJpegs.set(path, p);
  }
  return S.heicJpegs.get(path);
}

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
//   opts.onBaseSize(n) / onBoxColor(c) / onBoxToggle('bold' | 'italic')：文字を選んでいないときに、ボックス全体を変える
function textCtl(opts, onCommit) {
  const baseNow = () => opts.base() || DEFAULT_SIZE;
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
    if (!ed) return;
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
  sizeIn.title = '文字の大きさ（pt）。文字を選んでいれば、その部分だけを変える';
  sizeIn.value = String(baseNow());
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
    if (!n || !ed || !ed.contains(n)) return baseNow();
    const sp = (n.nodeType === 1 ? n : n.parentElement)?.closest('span.fs');
    return sp && ed.contains(sp) ? +sp.dataset.size : baseNow();
  };
  // テキストの欄で選んだ範囲を覚えておき（大きさの欄を押すと欄の選択が外れるため）、大きさの欄にその大きさを出す
  const onSel = () => {
    if (!bar.isConnected || !ed) return;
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
  // 範囲 r の最初の文字に付いている一部の色（"#RRGGBB"）。付いていなければ null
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
      const raw = e.nodeName === 'FONT' ? e.getAttribute('color') : e.style?.color;
      const x = raw ? toHex6(raw) : null;
      if (x) return x === NO_COLOR.slice(1).toUpperCase() ? null : `#${x}`;
    }
    return null;
  };
  // 選んだ範囲が変わったことを、設定欄の「色」に知らせる（選んだ部分の色を出すため）
  // A の帯に、いまの色（選んだ部分の色。選んでいなければボックス全体の文字の色）を出す
  const shownColor = () => (hasSel() && colorAt(saved)) || normColor(opts.boxColor?.()) || '#000000';
  const tellSel = () => {
    const b = bar.querySelector('.rich-colorA .bar');
    if (b) b.style.background = shownColor();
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
    iconBtn('rich-under', 'U', '下線（もう一度押すと外す）', () => applyUnderline(allUnderlined() ? null : { type: 'single' })),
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
      menu.append(iconBtn('rich-item', 'Finder から選ぶ…', '', () => {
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
  // A か ▾ で色のメニューを開き、選んだ色を、文字を選んでいればその部分、選んでいなければボックス全体に付ける
  let colorArrow = null;
  const colorA = iconBtn('rich-colorA', `<span class="a">A</span><span class="bar" style="background:${normColor(opts.boxColor?.()) || '#000000'}"></span>`, '文字の色', () => colorArrow.onmousedown(new MouseEvent('mousedown')));
  const grpColor = h('span', 'rich-group');
  const colorDrop = dropMenu('文字の色', (menu, close) => {
    const sel = hasSel();
    const use = (c) => {
      close();
      if (!sel) return opts.onBoxColor?.(c);
      restoreSel();
      applyColor(c);
      tellSel();
    };
    // このスライドで使っている色
    const used = usedColors();
    if (used.length) {
      menu.append(h('div', 'rich-menu-label', 'このスライドで使っている色'));
      const sw = h('div', 'rich-swatches');
      for (const c of used) {
        const b = iconBtn('rich-swatch', '', c, () => use(c));
        b.style.background = c;
        sw.append(b);
      }
      menu.append(sw);
    }
    const pick = document.createElement('input');
    pick.type = 'color';
    pick.className = 'rich-color';
    pick.value = shownColor();
    pick.onchange = () => use(pick.value);
    const row = h('div', 'rich-menu-row');
    row.append(h('span', null, 'ほかの色'), pick);
    menu.append(row, iconBtn('rich-item', '色を外す', '', () => {
      close();
      if (!sel) return opts.onBoxColor?.(undefined);
      restoreSel();
      applyColor(NO_COLOR);
      tellSel();
    }));
  });
  // ▾ は出さず、A を押して色のメニューを開く（A を ▾ の位置に置き、メニューを A の下に開く）
  colorArrow = colorDrop.querySelector('.rich-arrow');
  colorDrop.querySelector('.rich-arrow').replaceWith(colorA);
  grpColor.append(colorDrop);

  // 箇条書き：カーソルのある段落（選んだ段落）の行頭に「•」を付ける。もう一度押すと外す
  const bulletIcon = '<svg viewBox="0 0 20 16" width="20" height="16"><g fill="currentColor"><circle cx="2.5" cy="3" r="1.6"/><circle cx="2.5" cy="8" r="1.6"/><circle cx="2.5" cy="13" r="1.6"/></g><g stroke="currentColor" stroke-width="1.6"><path d="M7 3h12M7 8h12M7 13h12"/></g></svg>';
  const grpPara = h('span', 'rich-group');
  grpPara.append(
    iconBtn('rich-bullet', bulletIcon, '箇条書き（もう一度押すと外す）', () => toggleBullet()),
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

  const applyColor = (value) => {
    if (!ed) return;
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
  // keep なら、包んだあとも同じ文字を選んだままにする
  const wrapSelection = (selector, make, keep) => {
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
    if (!ok) status('下線を付ける文字を選んでください', true);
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
    if (!ok) status('大きさを変える文字を選んでください', true);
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
      select(null);
      return pasteFree();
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
    if (!sel.rangeCount || !ed.contains(sel.getRangeAt(0).commonAncestorContainer)) return [...ed.children];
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
  // Shift+Enter：段落の中の改行（<br class="soft">）を差し込み、カーソルをその直後に置く
  const insertSoftBreak = () => {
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
  };
  // 書く欄を差し替える（プレビューを描き直したとき）。差し替えた時点の中身を、書き込み済みの中身とする
  const attach = (el) => {
    if (D && D !== el.ownerDocument) D.removeEventListener('selectionchange', onSel);
    ed = el;
    D = el.ownerDocument;
    D.addEventListener('selectionchange', onSel);
    last = serializeRich(ed);
    saved = null;
    sizeIn.value = String(baseNow());
    ed.onfocus = () => D.execCommand('defaultParagraphSeparator', false, 'div');
    // 押してカーソルを動かしたら、x²・x₂ で入れた上付き・下付きは続けない
    ed.onmousedown = () => {
      S.scriptLive = false;
    };
    ed.onkeydown = (e) => {
      // 上付き・下付きの文字のすぐ後ろで打った文字は、x²・x₂ を押して入れたばかりのとき以外、上付き・下付きの外に入れる
      // （ブラウザは、上付き・下付きの末尾にカーソルを置くと、続きも上付き・下付きにしてしまう）
      if (!composing && !e.metaKey && !e.ctrlKey && (e.key.length === 1 || e.key === 'Process') && !S.scriptLive) escapeScript(ed);
      if (/^Arrow|^(Home|End|PageUp|PageDown)$/.test(e.key)) S.scriptLive = false;
      if (e.key === 'Enter' && e.shiftKey) {
        e.preventDefault();
        insertSoftBreak();
      } else if (e.key === 'Escape') {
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
        if (!S.fitPending || composing || e.isComposing) return;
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
        composing = true;
        clearTimeout(timer);
      });
      ed.addEventListener('compositionend', () => {
        composing = false;
        fixJaSpans(ed);
        clearTimeout(timer);
        timer = setTimeout(commit, 0);
      });
    }
    // 打つたびに、ボックスの高さを変える必要（下の余白を別のボックスにする・高さを合わせ直す）があるかを測り、
    // あれば、その場で書き込んで合わせる。無ければ、手を止めたときにまとめて書き込む
    ed.oninput = (e) => {
      clearTimeout(timer);
      supportAvoidTyping();
      if (composing || e.isComposing) return opts.onComposing?.();
      fixJaSpans(ed);
      if (!S.fitPending && opts.needsFit?.()) {
        S.fitPending = true; // 描き直し終わるまでに打った文字は、待たせておく（描き直すと消えるため）
        setTimeout(() => S.fitPending && releaseFit(), 2000); // 描き直しが終わらなかったときも、打った文字を失わない
        return commit();
      }
      timer = setTimeout(() => !composing && commit(), 600);
    };
    ed.onblur = commit;
    ed.onpaste = pasteRich;
    ed.oncopy = (e) => {
      if (copyRich(e)) return;
      // 文字を選んでいない（カーソルだけ）ときの ⌘C は、ボックスごとのコピーにする（自由な位置のテキストボックスも）
      e.preventDefault();
      if (!(S.sel || []).length && S.inline) setSel([S.inline.path]);
      copySelection();
      if (S.clip?.plain) e.clipboardData.setData('text/plain', S.clip.plain);
    };
    ed.oncut = (e) => {
      if (copyRich(e)) D.execCommand('delete');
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

// 一度 Finder で選んだ画像の線の画像（次から候補に出す）。ブラウザに覚えておき、この文書で使っている画像の線も候補にする
function underImgs() {
  let saved = [];
  try {
    saved = JSON.parse(localStorage.getItem('slideCreator.underImgs') || '[]');
  } catch {
    saved = [];
  }
  const used = new Set();
  for (const f of Object.values(S.files)) {
    for (const m of String(f.text || '').matchAll(/<u\s[^>]*img\s*=\s*\\?"([^"\\]+)\\?"/gi)) used.add(m[1]);
  }
  return [...new Set([...saved.filter((p) => S.assets.includes(p) || used.has(p)), ...used])];
}
function addUnderImg(path) {
  try {
    const cur = JSON.parse(localStorage.getItem('slideCreator.underImgs') || '[]');
    localStorage.setItem('slideCreator.underImgs', JSON.stringify([path, ...cur.filter((p) => p !== path)].slice(0, 20)));
  } catch {
    // 覚えられなくても、この場では使える
  }
}

// 書く欄の日本語の字だけを <span class="j">（日本語用のフォント）に入れ直す。
// 日本語の字のすぐ後ろで半角の字を打つと、ブラウザはその字を span.j の中に入れるので、日本語用のフォントで表示されてしまう。
// 打つたびに確かめ、ずれていれば組み直してカーソルを同じ位置に戻す（ずれていなければ何もしない）
function fixJaSpans(ed) {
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
function offsetsIn(ed) {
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
function rangeAt(ed, pos) {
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
function startInline(how = {}) {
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
  sp.ctl.attach(ed);
  S.inline = { path: sp.path, ed };
  placeCaret(ed, how);
}
function placeCaret(ed, how) {
  const D = ed.ownerDocument;
  let r = null;
  if (how.point) {
    r = D.caretRangeFromPoint(how.point.x, how.point.y);
    if (r && !ed.contains(r.startContainer)) r = null;
    // 押した瞬間は、ボックスを動かすための仕掛けが文字の上に重なっていて、ブラウザが文字の位置を拾えないことがある。
    // そのときは、文字の位置を 1 文字ずつ測って、押した位置にいちばん近い文字の切れ目を探す
    if (!r) r = caretByRects(ed, how.point.x, how.point.y);
  }
  if (!r && how.pos) r = rangeAt(ed, how.pos);
  if (!r && (how.point || how.focus)) {
    r = D.createRange();
    r.selectNodeContents(ed.lastElementChild || ed);
    r.collapse(false);
  }
  if (how.focus === false && !how.point) {
    // 選んだだけの状態：書く欄からカーソルを外す
    if (D.activeElement === ed) ed.blur();
    if (r) {
      D.getSelection().removeAllRanges();
      D.getSelection().addRange(r);
    }
    return;
  }
  const frame = $('#frame');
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
function caretInScript(ed) {
  const sel = ed.ownerDocument.getSelection();
  if (!sel?.rangeCount) return false;
  const r = sel.getRangeAt(0);
  if (!ed.contains(r.startContainer)) return false;
  const n = r.startContainer.nodeType === 3 ? r.startContainer.parentElement : r.startContainer;
  const sc = n?.closest?.('sup, sub');
  return !!(sc && ed.contains(sc));
}
// カーソルを出して書いているか（選んだだけの状態でないか）
function edFocused() {
  const ed = S.inline?.ed;
  return !!(ed && ed.ownerDocument.activeElement === ed);
}
// 選んだだけの状態から、末尾にカーソルを出す
function caretAtEnd() {
  if (!S.inline) return;
  // 書く欄が、入れ替えで消えた古いプレビューにあれば、いまのプレビューで作り直す
  if (!S.inline.ed.isConnected || !S.inline.ed.ownerDocument.getSelection()) {
    S.support?.ctl.detach();
    S.inline = null;
    startInline({ focus: false });
    if (!S.inline) return;
  }
  placeCaret(S.inline.ed, { focus: true });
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
function releaseFit() {
  S.fitPending = false;
  const q = S.typeQueue.splice(0);
  const ed = S.inline?.ed;
  if (!ed || !q.length) return;
  const D = ed.ownerDocument;
  const CMD = { para: 'insertParagraph', del: 'delete', fdel: 'forwardDelete', text: 'insertText' };
  for (const [k, v] of q) D.execCommand(CMD[k], false, v);
}

// 書くのを終える。書いた文字を書き込み、プレビューを描き直して、文字の高さにボックスを合わせる
function finishInline() {
  const inl = S.inline;
  if (!inl) return;
  S.inline = null;
  const box = findBox(inl.path);
  if (box && (box.kind === 'text' || box.kind === 'empty')) S.pendingFit = [inl.path];
  const before = S.histI;
  S.support?.ctl.commit(); // S.inline を外してから書き込むので、プレビューも描き直す
  S.support?.ctl.detach();
  inl.ed.contentEditable = 'false';
  inl.ed.classList.remove('ied');
  if (S.histI === before && S.inlineDirty) renderPreview(); // 書き込みは済んでいて、描き直しだけが残っている
  S.inlineDirty = false;
}

// 選択に合わせて、サポートパネルを出す・消す・置き直す（applyView のたびに呼ぶ）
function syncSupport() {
  const sbs = S.layer === 'main' ? sbSelList() : [];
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
  if (!one || !one.src || !isLeaf(one)) return closeSupport();
  if (!S.support || S.support.path !== one.path || S.support.stale) buildSupport(one);
  // 回す角度の欄：つまみで回したあとなども、今の角度に合わせる（書いている途中の欄はそのまま）
  const ri = S.support?.el.querySelector('.rich-rot input');
  if (ri && document.activeElement !== ri) {
    ri.value = String(one.rotate || 0);
    ri.dataset.v0 = ri.value;
  }
  positionSupport();
  keepSupportClear();
}
// 同じボックスのパネルを作り直すときは、前の位置（ドラッグで動かしたかどうかも）を引き継ぐ
function supportPos(path) {
  const sp = S.support;
  if (!sp || sp.path !== path || !sp.el.style.left) return null;
  return { left: sp.el.style.left, top: sp.el.style.top, moved: sp.moved };
}
function restoreSupportPos(p) {
  if (!p || !S.support) return;
  S.support.el.style.left = p.left;
  S.support.el.style.top = p.top;
  S.support.moved = p.moved;
}
function closeSupport() {
  if (!S.support) return;
  S.support.ctl.detach();
  S.support.el.remove();
  S.support = null;
}

// パネルを、ボックスに重ならない近くに置く（下・上・右・左の順に、入る所）。ドラッグで動かしたあとは、その位置のまま
function positionSupport() {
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
function openAvoidTarget(el, anchor) {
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
  if (sel && sel.rangeCount && ed.contains(sel.getRangeAt(0).endContainer)) {
    const rg = sel.getRangeAt(0).cloneRange();
    rg.collapse(false);
    r = rg.getClientRects()[0] || (rg.endContainer.nodeType === 1 ? rg.endContainer.getBoundingClientRect() : rg.endContainer.parentElement?.getBoundingClientRect());
  }
  r ||= ed.getBoundingClientRect();
  return { right: fr.left + r.right, top: fr.top + r.top, height: r.height };
}

// 線（矢印・直線・曲線）のサポートパネル：種類・太さ・色・矢じり・矢じりの大きさ
function buildLineSupport(box) {
  const wasOpen = !!S.supportOpen;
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
  const el = h('div', 'support support-linep');
  const head = h('div', 'support-head');
  head.append(h('span', 'grip', '⋮⋮'), h('span', 'support-title', `${LINE_LABEL[box.line] || '線'}の書式`));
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
  // 色：候補の色（決まった色と、このスライドで使っている色）を並べ、最後に「ほかの色」
  const now = normColor(node.color ?? ARROW_DEFAULT.color) || '#000000';
  const sw = h('div', 'rich-swatches line-swatches');
  for (const c of [...new Set(['#000000', '#FFFFFF', '#FF0000', '#0070C0', '#FFC000', '#00B050', ...usedColors()].map((x) => x.toUpperCase()))]) {
    const b = h('button', 'rich-swatch');
    b.type = 'button';
    b.title = c;
    b.style.background = c;
    b.classList.toggle('on', c === now.toUpperCase());
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => set('color', c === ARROW_DEFAULT.color.toUpperCase() ? undefined : c);
    sw.append(b);
  }
  const pick = document.createElement('input');
  pick.type = 'color';
  pick.className = 'rich-color';
  pick.title = 'ほかの色';
  pick.value = now;
  pick.onchange = () => set('color', pick.value);
  const headSel = selectEl(HEAD_OPTS, a.head, (v) => set('head', v === ARROW_DEFAULT.head ? undefined : v));
  const sizeSel = selectEl(HEAD_SIZE_OPTS, a.headSize, (v) => set('head_size', v === ARROW_DEFAULT.head_size ? undefined : v));
  sizeSel.disabled = a.head === 'none';
  body.append(
    line(h('span', 'pad-title', '種類'), kind, h('span', 'pad-title pad-gap', '太さ'), width, h('span', 'pad-unit', 'pt')),
    line(h('span', 'pad-title', '色'), sw, pick),
    line(h('span', 'pad-title', '矢じり'), headSel, h('span', 'pad-title pad-gap', '大きさ'), sizeSel),
  );
  const pen = h('button', 'support-pen');
  pen.type = 'button';
  pen.title = '書式（マウスを乗せると開く）';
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
  close.title = '畳む（もう一度マウスを乗せると開く）';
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

function buildSupport(box) {
  const wasOpen = !!S.supportOpen; // 開いていたら、作り直しても・別のボックスを選んでも開いたままにする
  const prevPos = supportPos(box.path);
  closeSupport();
  const path = box.path;
  const cur = () => findBox(path);
  const node = () => cur()?.node || {};
  const inh = () => cur()?.inherited || {};
  const font = () => ({ ...(inh().font || {}), ...(node().font || {}) });
  // 書式を変えると文字の高さが変わりうるので、描き直したあとにボックスを合わせる（文字のボックスだけ）
  const set = (k, v) => {
    const b = cur();
    if (!b) return;
    if (b.kind === 'text') S.pendingFit = [b.path];
    // 画像の余白を変えたら、選んでいる画像のボックスの高さを、画像が幅いっぱいに入る高さ（画像と上下の余白）に合わせ直す
    if (k === 'image_padding' || (Array.isArray(k) && k[0] === 'image_padding')) {
      const paths = (S.sel && S.sel.length ? S.sel : [b.path]).filter((p) => findBox(p)?.kind === 'image');
      return Promise.resolve(editOne(b, k, v)).then(() => refitImageHeights(paths));
    }
    return editOne(b, k, v);
  };
  const el = h('div', 'support');
  const head = h('div', 'support-head');
  head.append(h('span', 'grip', '⋮⋮'), h('span', 'support-title', '書式'));
  // 文字の書式の道具。文字を選んでいなければ、ボックス全体の大きさ・色・太字・斜体を変える
  const ctl = textCtl({
    base: () => font().size ?? DEFAULT_SIZE,
    boxColor: () => font().color,
    onBaseSize: (n) => set(['font', 'size'], n),
    onBoxColor: (c) => set(['font', 'color'], c || undefined),
    onBoxToggle: (k) => set(['font', k], font()[k] ? undefined : true),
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
        sz.append(h('span', null, '大きさ'), numEl(n.icon_size ?? font().size ?? DEFAULT_SIZE, '', (v) => +v > 0 && set('icon_size', +v)), h('span', null, 'pt'));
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
    const done = editOne(b, 'text', empty && b.kind !== 'text' ? undefined : v);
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
  glowBtn.title = '光彩（もう一度押すと外す）';
  glowBtn.classList.toggle('on', !!font().glow);
  glowBtn.onmousedown = (e) => {
    e.preventDefault();
    const on = !font().glow;
    glowBtn.classList.toggle('on', on);
    set(['font', 'glow'], on ? true : undefined);
  };
  // 色の候補（このスライドで使っている色と、決まった色）を並べ、押した色を use に渡す。最後に「ほかの色」の欄
  const swatchMenu = (menu, label, presets, now, use) => {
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
    line.append(h('span', null, 'ほかの色'), pick);
    menu.append(sw, line);
  };
  const glowObj = () => (typeof font().glow === 'object' ? plain(font().glow) : {});
  const glowDrop = ctl.dropMenu('光彩の色', (menu, close) => {
    swatchMenu(menu, '光彩の色', ['#FFFFFF', '#000000', '#FFFF00'], glowObj().color || '#ffffff', (c) => {
      close();
      glowBtn.classList.add('on');
      set(['font', 'glow'], { ...glowObj(), color: c });
    });
  });
  glowDrop.prepend(glowBtn);

  // 下地（文字の後ろの蛍光ペン）：ペンを押すと付ける・外す。▾ で色と透明度
  const tbCur = () => {
    const raw = node().text_bg;
    return raw && typeof raw === 'object' ? plain(raw) : raw ? { color: String(raw) } : null;
  };
  const tbWrite = (patch) => {
    const next = { ...(tbCur() || {}), ...patch };
    for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
    return set('text_bg', next);
  };
  const hlBtn = ctl.iconBtn('rich-hl', '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M12 2.5l5.5 5.5-7.5 7.5H5.5V10.5z"/><path d="M5.5 10.5l5 5"/><path d="M3 18.5h5"/></svg><span class="bar"></span>', '下地（蛍光ペン。もう一度押すと外す）', () => {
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
    if (cur0?.color) menu.append(ctl.iconBtn('rich-item', '下地を外す', '', () => {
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
  imgBtn.title = '画像（文字の裏に置く）';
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
      setProp(od, other.src.path, 'graph_fixed', n0.graph_fixed != null ? String(n0.graph_fixed) : undefined);
      if (other.src.file !== b.src.file) fileChanged(other.src.file);
      S.mergeHist = true;
      return editMany(b, [['image', p], ['crop', on.crop != null ? plain(on.crop) : undefined], ['scalebar', on.scalebar != null ? plain(on.scalebar) : undefined], ['graph_fixed', on.graph_fixed != null ? String(on.graph_fixed) : undefined]]).then(() => {
        S.mergeHist = false;
        status(`${String(p).split('/').pop()} と ${mine.split('/').pop()} を、2 つのボックスで入れ換えました（⌘Z で戻せます）`);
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
    item('Finder から選ぶ…', () => {
      imgMenu.hidden = true;
      pickImageFile().then((p) => p && setImage(p));
    });
    if (node().image != null) item('画像を外す', () => setImage(undefined));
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
      menu.append(bx && ie ? adjMenuContent(kind, bx, ie, () => !menu.hidden && fill()) : h('div', 'note', '画像を読み込めていません'));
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
  // 余白：文字の余白（padding）と画像の余白（image_padding）。上下左右に同じ値。書いていなければ 0.5 cm
  const u0 = S.layout.unit;
  const padOf = (p) => {
    const b4 = parseBox(p, u0);
    return b4.t === b4.r && b4.t === b4.b && b4.t === b4.l ? Math.round(b4.t * 1000) / 1000 : '';
  };
  // 書いていないときの値（既定値と同じ値を入れたら書かない）。画像の余白の既定は画像によって違う（写真・cover は 0、ほかは 0.5 cm）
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
  // 数値の欄の右の ▾：上・右・下・左を別々に変える（文字の余白には「背景ごと余白を設ける」も出す）
  const padMenus = [];
  const padDrop = (key, curVal, withInset) => {
    const wrapD = h('span', 'rich-drop');
    const btn = h('button', 'rich-btn rich-arrow', '▾');
    btn.type = 'button';
    btn.title = '上・右・下・左を個別に設定する';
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
      menu.append(h('div', 'rich-menu-label', `${key === 'padding' ? '文字の余白' : '画像の余白'}（${u0}）`));
      const line = h('div', 'rich-menu-row');
      [['↑', '上'], ['→', '右'], ['↓', '下'], ['←', '左']].forEach(([icon, title], k) => {
        const ic = h('span', 'pad-ic', icon);
        ic.title = title;
        const inp = numEl(v[k], '0', (x) => {
          v[k] = x === '' ? 0 : Math.max(0, +x);
          const b = cur();
          if (b) set(key, padValue(b, v.slice()));
        }, 0.1);
        inp.min = '0';
        inp.className = 'rich-pad';
        line.append(ic, inp);
      });
      menu.append(line);
      if (withInset) menu.append(checkEl('背景ごと余白を設ける', !!node().background_inset, (x) => set('background_inset', x || undefined)));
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
  grpPad.append(
    h('span', 'pad-title', '余白'),
    h('span', 'pad-sub', '文字'), padField(padIn('padding', node().padding ?? defaultPadding('text')), padDrop('padding', () => node().padding ?? defaultPadding('text'), true)),
    h('span', 'pad-sub', '画像'), padField(padIn('image_padding', imagePadding(node())), padDrop('image_padding', () => imagePadding(node()), false)),
    h('span', 'pad-unit', u0),
  );
  // 並び：1 行目 文字の飾り・色・大きさ ／ 2 行目 箇条書き・揃え方・下地・光彩・画像 ／ 3 行目 余白
  const n00 = node();
  const i00 = inh();
  const k00 = cur()?.kind;
  const alignH = alignPick('align', ALIGN_ICONS, H_OPTS, '揃え方（横）', n00.align ?? i00.align ?? alignDefault(k00, n00, 'align'));
  const alignV = alignPick('valign', VALIGN_ICONS, V_OPTS, '揃え方（縦）', n00.valign ?? i00.valign ?? alignDefault(k00, n00, 'valign'));
  // 行ごとに入れ物を分け、行の中では折り返さない（パネルの幅は、いちばん長い行に合わせる）
  const bulletGrp = ctl.bar.querySelector('.rich-bullet')?.parentElement;
  const kids = [...ctl.bar.children];
  const k2 = bulletGrp ? kids.indexOf(bulletGrp) : kids.length;
  const line1 = h('div', 'rich-row');
  const line2 = h('div', 'rich-row');
  const line3 = h('div', 'rich-row');
  line1.append(...kids.slice(0, k2));
  line2.append(...kids.slice(k2), alignH, alignV, h('span', 'rich-sep'), hlDrop, glowDrop, imgWrap, ...adjDrops);
  line3.append(grpPad);
  // 回転は余白とは別の項目：区切りの縦線を挟む
  if (isFreeText(cur())) line3.append(h('span', 'rich-sep'), rotField(cur()));
  ctl.bar.append(line1, line2, line3);
  // グラフ YAML を置いたボックスでは、「図として固定」チェックをサポートパネルに出す
  if (isGraphSrc(n00.image)) {
    const line4 = h('div', 'rich-row');
    const fixed = n00.graph_fixed != null;
    const fixChk = checkEl('図として固定', fixed, async (x) => {
      const b = cur();
      if (!b) return;
      await setGraphFixed(b, x);
      const nb = cur();
      fixChk.querySelector('input').checked = nb?.node?.graph_fixed != null;
    });
    fixChk.title = 'いま描けているグラフを PNG に保存して固定します（graph-app で描き直さないので、すぐ表示されます）';
    line4.append(fixChk);
    if (fixed) line4.append(h('span', 'pad-unit', String(n00.graph_fixed).split('/').pop()));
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
    const pairs = [['para_space', n > 0 ? n : undefined]];
    const t = node().text;
    if (typeof t === 'string') {
      const t2 = stripParaSpaces(t);
      if (t2 !== t) pairs.push(['text', t2]);
    }
    if (b.kind === 'text') S.pendingFit = [b.path];
    return editMany(b, pairs);
  });
  spaceIn.min = '0';
  spaceIn.title = 'ドラッグで選んだ段落どうしの間隔（1 つの段落の中なら、その段落の前の間隔）';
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
      const modeSel = selectEl([['close', '削除して隣接するボックスを詰める'], ['box', '別のボックスにする']], curMode, (v) => {
        const b = cur();
        if (!b) return;
        const imgT = b.node?.image != null && b.node?.split_target === 'image';
        const val = imgT ? (v === 'close' ? 'close' : undefined) : (v === 'box' ? 'box' : undefined);
        return setSplitSide(b, val, 'split_mode');
      });
      modeSel.className = 'support-side';
      const tail = [h('span', 'chk-tail', 'に生じた余白を'), modeSel];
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
  pen.title = '書式（マウスを乗せると開く）';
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
  close.title = '畳む（もう一度マウスを乗せると開く）';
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

// ---------------------------------------------------------------- 揃える（複数選んだとき）
// 最初に選んだボックスを基準に、ほかのボックスの上・下・左・右の端を合わせる（動かす。大きさは変えない）か、高さ・幅を合わせる。
// 動かした先がほかのボックスと重なるときはできない。動いて下・右に空いた分は詰め、上・左に空いた分は空きのボックスにする。
// 大きさを変えて空いた分は詰め、足りない分は下・右のボックスを押し下げる（空きのボックスから取る）
const ALIGN_KINDS = ['top', 'bottom', 'left', 'right', 'h', 'w'];
function pathKey(p) {
  return String(p).split('.').map((x) => (/^\d+$/.test(x) ? x.padStart(4, '0') : x)).join('.');
}
// 分割 pPath の ins 番目に子を足したとき、その後ろの子（とその中）のパスを 1 つずらす
function shiftPath(path, pPath, ins) {
  const pre = `${pPath}.`;
  if (!path.startsWith(pre)) return path;
  const rest = path.slice(pre.length).split('.');
  if (+rest[0] >= ins) rest[0] = String(+rest[0] + 1);
  return pre + rest.join('.');
}
// 揃えたあとの形（基準 a、動かす b）。{ rect, run } を返す。できなければ null、変わらなければ { rect, none: true }
// 十字のボタンは「その向きに動かす」。右なら、右へ動いて揃うように、右端どうし（右へ動かないときは左端どうし）を合わせる。
// どちらの端で合わせてもその向きに動かないボックス（基準の反対側にあるもの）は動かさない
const ALIGN_DIR = { right: [1, 'x', ['right', 'left']], left: [-1, 'x', ['left', 'right']], bottom: [1, 'y', ['bottom', 'top']], top: [-1, 'y', ['top', 'bottom']] };
// 基準の範囲 A に、範囲 R の端（edge）を合わせるときに動く量
function alignDelta(A, R, edge) {
  if (edge === 'left') return A.x - R.x;
  if (edge === 'right') return A.x + A.w - (R.x + R.w);
  if (edge === 'top') return A.y - R.y;
  return A.y + A.h - (R.y + R.h);
}
// 押した向き（kind）に動いて揃う端。揃っていれば null（動かさない）、その向きに動かなければ false
function dirEdge(A, R, kind, eps = 0.005) {
  const [sg, , edges] = ALIGN_DIR[kind];
  if (edges.every((e) => Math.abs(alignDelta(A, R, e)) < eps) || Math.abs(alignDelta(A, R, edges[0])) < eps) return null;
  for (const e of edges) if (sg * alignDelta(A, R, e) > eps) return e;
  return false;
}
// 真ん中：基準とのずれの合計が少ない向き（左右なら 'x'、上下なら 'y'）
function centerAxis(a, rest) {
  const c = (r, k, l) => r[k] + r[l] / 2;
  const A = alignRectOf(a);
  const sx = rest.reduce((s, b) => s + Math.abs(c(A, 'x', 'w') - c(alignRectOf(b), 'x', 'w')), 0);
  const sy = rest.reduce((s, b) => s + Math.abs(c(A, 'y', 'h') - c(alignRectOf(b), 'y', 'h')), 0);
  return sx <= sy ? 'x' : 'y';
}
function dirAlignPlan(a, b, kind, ax) {
  if (kind === 'center') {
    // 真ん中を合わせる（向きは ax。大きさは変えない）
    const r = b.rect;
    const l = ax === 'x' ? 'w' : 'h';
    const A = alignRectOf(a);
    const B = alignRectOf(b);
    const d = A[ax] + A[l] / 2 - (B[ax] + B[l] / 2);
    const rect = { ...r, [ax]: r[ax] + d };
    if (Math.abs(d) < 0.005) return { rect, none: true };
    if (b.free) {
      if (freeOverlap(b, rect)) return null;
      return { rect, run: () => editMany(b, [[ax, round2(rect[ax])]]) };
    }
    return movePlan(b, ax === 'x' ? 'cols' : 'rows', d, rect);
  }
  if (!ALIGN_DIR[kind]) return alignPlan(a, b, kind);
  const e = dirEdge(alignRectOf(a), alignRectOf(b), kind);
  if (!e) return { rect: b.rect, none: true };
  return alignPlan(a, b, e);
}
function alignPlan(a, b, kind) {
  const r = b.rect;
  const rows = kind === 'top' || kind === 'bottom' || kind === 'h';
  const dir = rows ? 'rows' : 'cols';
  const L = (x) => (rows ? x.rect.h : x.rect.w);
  if (kind === 'h' || kind === 'w') {
    const v = L(a);
    const rect = rows ? { ...r, h: v } : { ...r, w: v };
    if (Math.abs(v - L(b)) < 0.005) return { rect, none: true };
    if (b.free) {
      if (freeOverlap(b, rect)) return null;
      return { rect, run: () => editMany(b, [[rows ? 'h' : 'w', round2(v)]]) };
    }
    return sizePlan(b, dir, v, rect);
  }
  // 位置は見えている範囲で比べる（画像のボックスは、余白を除いて見えている画像の範囲）
  const A = alignRectOf(a);
  const B = alignRectOf(b);
  const d = kind === 'top' ? A.y - B.y : kind === 'bottom' ? A.y + A.h - (B.y + B.h) : kind === 'left' ? A.x - B.x : A.x + A.w - (B.x + B.w);
  const rect = rows ? { ...r, y: r.y + d } : { ...r, x: r.x + d };
  if (Math.abs(d) < 0.005) return { rect, none: true };
  if (b.free) {
    if (freeOverlap(b, rect)) return null;
    return { rect, run: () => editMany(b, [[rows ? 'y' : 'x', round2(rows ? rect.y : rect.x)]]) };
  }
  return movePlan(b, dir, d, rect);
}
// テキストボックスの動かした先が、ほかのテキストボックスと重なるか
function freeOverlap(b, rect) {
  const eps = 0.005;
  return curSlide().boxes.some((o) => o.path !== b.path && o.free && isFreeText(o) && rect.x < o.rect.x + o.rect.w - eps && o.rect.x < rect.x + rect.w - eps && rect.y < o.rect.y + o.rect.h - eps && o.rect.y < rect.y + rect.h - eps);
}
// 分割の中のボックス b を、並ぶ向き dir に d だけ動かす。動く先のすぐ隣が空きのボックスで、d 以上あるときだけできる
// （そうでなければ、ほかのボックスと重なる）。b が外側の分割ごと動くときは、その中にほかの中身が無いときだけ
function movePlan(b, dir, d, rect) {
  const c = sizeCtrl(b, dir);
  if (!c || !c.p.src) return null;
  const L = (x) => (dir === 'rows' ? x.rect.h : x.rect.w);
  if (c.child !== b && curSlide().boxes.some((x) => x.path !== b.path && isLeaf(x) && x.kind !== 'empty' && within(x, c.child) && !within(x, b))) return null;
  const { p, kids, i } = c;
  const m = Math.abs(d);
  const ahead = d > 0 ? i + 1 : i - 1;
  const k = kids[ahead];
  if (!k) return null;
  if (!isEmptySpace(k)) {
    // すぐ隣がテキストのボックスなら、文字の分より余っている所までは詰めて取れる
    const need = k.kind === 'text' && isLeaf(k) ? (dir === 'rows' ? textNeed(k) : textNeedW(k)) : null;
    if (need == null || L(k) - need < m - 0.005) return null;
  } else if (L(k) < m - 0.005) return null;
  const lens = kids.map(L);
  lens[ahead] = Math.max(0, lens[ahead] - m);
  let ins = -1;
  if (d > 0) {
    // 下・右へ動かす：空いた上・左は、空きのボックスにする
    if (isEmptySpace(kids[i - 1])) lens[i - 1] += m;
    else ins = i;
  } else {
    // 上・左へ動かす：空いた下・右は詰める（この並びのいちばん下・右の空きのボックスが受け取る）
    let j = -1;
    for (let t = kids.length - 1; t > i; t--) if (isEmptySpace(kids[t])) { j = t; break; }
    if (j >= 0) lens[j] += m;
    else ins = kids.length;
  }
  return {
    rect,
    run: () => {
      const u = S.layout.unit;
      const kinds = kids.map((x) => x.kind);
      if (ins >= 0) {
        lens.splice(ins, 0, m);
        kinds.splice(ins, 0, 'empty');
      }
      const ratio = kinds.map((kd, j) => (kd === 'empty' ? round4(lens[j]) : `${round2(lens[j])}${u}`));
      if (!kinds.includes('empty')) ratio[ratio.length - 1] = 1;
      const doc = S.files[p.src.file].doc;
      if (ins >= 0) {
        const seq = doc.getIn([...p.src.path, 'children'], true);
        if (p.src.mode === 'direct' && YAML.isSeq(seq)) seq.items.splice(ins, 0, doc.createNode({}));
        else {
          const ch = [...plain(p.node.children || [])];
          ch.splice(ins, 0, {});
          setProp(doc, p.src.path, 'children', ch);
        }
      }
      setProp(doc, p.src.path, 'ratio', ratio);
      return { file: p.src.file, shift: ins >= 0 ? [p.path, ins] : null };
    },
  };
}
// 分割の中のボックス b の、並ぶ向き dir の長さを v にする。縮めて空いた分は詰め、伸ばして足りない分は押し下げる。
// b が向きの違う分割の中にあるときは、その外側の部分ごと長さを変える（中のほかのボックスを切らない分だけ縮める）
function sizePlan(b, dir, v, rect) {
  const c = sizeCtrl(b, dir);
  if (!c || !c.p.src) return null;
  const L = (x) => (dir === 'rows' ? x.rect.h : x.rect.w);
  const delta = v - L(b);
  const extra = [];
  if (c.child !== b && delta < 0 && roomAlong(c.child, dir, extra) < -delta - 0.005) return null;
  const target = L(c.child) + delta;
  if (resizeAlong(c, dir, target, extra, true)) return { rect, run: () => resizeAlong(c, dir, target, extra) };
  // 下・右に空きが足りないときは、上・左の空きのボックスを縮めて伸ばす
  if (delta > 0 && growBefore(c, dir, delta, true)) return { rect, run: () => growBefore(c, dir, delta) };
  return null;
}
// c.child を、並ぶ向き dir に delta だけ伸ばす。足りない分は、前（上・左）にある空きのボックスを近い順に縮めて取る
// （その並びの前の空きで足りなければ、外側の並びで同じことをする）。できなければ null
function growBefore(c, dir, delta, dry = false) {
  const u = S.layout.unit;
  const L = (b) => (dir === 'rows' ? b.rect.h : b.rect.w);
  let x = c.child;
  let q = c.p;
  while (q) {
    if (q.kind === 'split' && q.node?.split === dir && q.src) {
      const sibs = curSlide().boxes.filter((b) => b.parent === q.path);
      const i = sibs.findIndex((b) => b.path === x.path);
      if (i < 0 || sibs.length !== (q.node.children || []).length) return null;
      // 空きのボックスと、中が空きのボックスだけの分割を、空きとして使う
      const isVoid = (b) => b.kind === 'empty' || (b.kind === 'split' && curSlide().boxes.filter((y) => isLeaf(y) && within(y, b)).every((y) => y.kind === 'empty'));
      const empties = sibs.map((b, j) => [b, j]).filter(([b, j]) => j < i && isVoid(b));
      if (empties.reduce((a, [b]) => a + L(b), 0) >= delta - 1e-6) {
        if (dry) return true;
        const ratio = Array.isArray(q.node.ratio) && q.node.ratio.length === sibs.length ? plain(q.node.ratio) : Array(sibs.length).fill(1);
        let k = null;
        sibs.forEach((b, j) => {
          if (k == null && typeof ratio[j] === 'number' && ratio[j] > 0) k = L(b) / ratio[j];
        });
        const change = (j, d) => {
          if (typeof ratio[j] === 'string' || !k) ratio[j] = `${round2(L(sibs[j]) + d)}${u}`;
          else ratio[j] = round4(ratio[j] + d / k);
        };
        let need = delta;
        for (let t = empties.length - 1; t >= 0 && need > 1e-6; t--) {
          const [b, j] = empties[t];
          const take = Math.min(L(b), need);
          change(j, -take);
          need -= take;
        }
        change(i, delta);
        setProp(S.files[q.src.file].doc, q.src.path, 'ratio', ratio);
        return fileChanged(q.src.file).then(() => true);
      }
    } else if (!(q.kind === 'split' && q.src)) {
      return null;
    }
    x = q;
    q = q.parent ? findBox(q.parent) : null;
  }
  return null;
}
// 選んだボックスで、揃え方ごとにできるかを調べる。{ kind: { ok, items: [{ b, rect }] } }
// 矢印を含めて選んだとき、またはテキストボックスとふつうのボックスをいっしょに選んだときの揃え方。
// ・ふつうのボックスもいっしょに選んだとき：最初に選んだ（矢印でない）ボックスを基準にし、選んだ順にかかわらず矢印を動かす
//   （テキストボックスも選んでいれば、それも動かす。基準でないふつうのボックスは動かさない）
// ・矢印とテキストボックスだけを選んだとき：最初に選んだものを基準に、ほかを動かす
// 上下左右は、押した向きに動いて揃う端で合わせる。真ん中は、左右と上下のうち、まだ合っていなくてずれの少ない向きの真ん中を合わせる。
// 矢印の範囲は、線の点（始点・終点・曲線の点）の範囲。null：矢印を含まない
const FREE_ALIGN_KINDS = ['top', 'bottom', 'left', 'right', 'center'];
function arrowAlignSel() {
  const bs = (S.sel || []).map(findBox).filter(Boolean);
  // 矢印を含むとき、または自由な位置のもの（テキストボックス）とふつうのボックスをいっしょに選んだとき
  const mixed = bs.some((b) => b.free) && bs.some((b) => !b.free);
  if (bs.length < 2 || S.layer !== 'main' || !(mixed || bs.some((b) => b.kind === 'arrow'))) return null;
  if (bs.some((b) => b.free && !b.src)) return null;
  const allFree = bs.every((b) => b.free);
  const base = allFree ? bs[0] : bs.find((b) => !b.free);
  const movers = bs.filter((b) => b !== base && b.free);
  if (!base || !movers.length) return null;
  return { base, movers };
}
// 揃えるときに比べる範囲。矢印は線の点の範囲、画像のボックスは見えている画像の範囲（余白・寄せを除く）、ほかは枠
function alignRectOf(b) {
  if (b.kind === 'image') {
    const el = curSlide().elements.find((e) => e.path === b.path && e.type === 'image' && !e.background && !e.icon);
    return el ? el.rect : b.rect;
  }
  if (b.kind !== 'arrow') return b.rect;
  const a = arrowEl(b);
  if (!a) return b.rect;
  const B = ptsBounds(a.pts, a.curve);
  return { x: B.x, y: B.y, w: B.w, h: B.h };
}
function arrowAlignState() {
  const sel = arrowAlignSel();
  if (!sel) return null;
  const A = alignRectOf(sel.base);
  const items = sel.movers.map((b) => ({ b, R: alignRectOf(b) }));
  const cx = (r) => r.x + r.w / 2;
  const cy = (r) => r.y + r.h / 2;
  const sumX = items.reduce((s, x) => s + Math.abs(cx(A) - cx(x.R)), 0);
  const sumY = items.reduce((s, x) => s + Math.abs(cy(A) - cy(x.R)), 0);
  const eps = 0.005;
  // 真ん中：ずれの少ない向きで合わせる（もう合っている向きがあれば、それ以上は動かさない）
  const useX = sumX <= sumY;
  const out = {};
  for (const kind of FREE_ALIGN_KINDS) {
    const its = items.map(({ b, R }) => {
      let dx = 0;
      let dy = 0;
      if (ALIGN_DIR[kind]) {
        const e = dirEdge(A, R, kind, eps);
        const d = e ? alignDelta(A, R, e) : 0;
        if (ALIGN_DIR[kind][1] === 'x') dx = d;
        else dy = d;
      } else if (useX) dx = cx(A) - cx(R);
      else dy = cy(A) - cy(R);
      const none = Math.abs(dx) < eps && Math.abs(dy) < eps;
      const rect = { ...b.rect, x: b.rect.x + dx, y: b.rect.y + dy };
      // テキストボックスは、ほかのテキストボックスと重なる所へは動かさない
      const ok = none || b.kind === 'arrow' || !freeOverlap(b, rect);
      return { b, dx, dy, none, plan: ok ? { rect, none } : null };
    });
    out[kind] = { ok: its.every((x) => x.plan) && its.some((x) => !x.none), items: its, free: true };
  }
  return out;
}
// 矢印を含めて選んだときに揃える。動かすものを全部書いてから描き直す（⌘Z 1 回で全部戻る）
async function runArrowAlign(kind) {
  const st = arrowAlignState()?.[kind];
  if (!st?.ok) return;
  const files = new Set();
  for (const { b, dx, dy, none } of st.items) {
    if (none) continue;
    const doc = S.files[b.src.file].doc;
    if (b.kind === 'arrow') setProp(doc, b.src.path, 'arrow', movedPts(b, dx, dy).flat().map(round2));
    else {
      setProp(doc, b.src.path, 'x', round2(b.rect.x + dx));
      setProp(doc, b.src.path, 'y', round2(b.rect.y + dy));
    }
    files.add(b.src.file);
  }
  const sel = [...S.sel];
  await Promise.all([...files].map((f) => fileChanged(f)));
  setSel(sel.filter((x) => findBox(x)));
  applyView();
  renderProps();
}
function alignState() {
  const bs = (S.sel || []).map(findBox).filter(Boolean);
  const out = {};
  if (bs.length < 2 || S.layer !== 'main') return out;
  const fa = arrowAlignState();
  if (fa) return Object.assign(fa, distState());
  const [a, ...rest] = bs;
  const ax = centerAxis(a, rest);
  for (const kind of [...ALIGN_KINDS, 'center']) {
    const items = rest.map((b) => ({ b, plan: dirAlignPlan(a, b, kind, ax) }));
    const ok = items.every((x) => x.plan) && items.some((x) => !x.plan.none);
    out[kind] = { ok, items };
  }
  out.plotH = plotAlignState(bs);
  out.plotW = plotWAlignState(bs);
  out.pad = padAlignState(bs);
  return Object.assign(out, distState());
}
// ---- 余白を揃える：最初に選んだボックスと同じ文字の余白（padding）・画像の余白（image_padding）を、ほかの選んだボックスにも当てる
function boxPad4(b, key) {
  const u = S.layout.unit;
  const raw = key === 'padding' ? (b.node?.padding ?? defaultPadding(b.kind === 'empty' ? 'text' : b.kind)) : imagePadding(b.node || {});
  const o = parseBox(raw, u);
  return [o.t, o.r, o.b, o.l].map((x) => Math.round(x * 1000) / 1000);
}
function padEq(a, b) {
  return a.every((v, i) => Math.abs(v - b[i]) < 0.001);
}
function padForNode(b, key, v) {
  const u = S.layout.unit;
  const defRaw = key === 'padding' ? defaultPadding(b.kind === 'empty' ? 'text' : b.kind) : imagePadding({ ...(b.node || {}), image_padding: undefined });
  const def = parseBox(defRaw, u);
  const dv = [def.t, def.r, def.b, def.l].map((x) => Math.round(x * 1000) / 1000);
  if (padEq(v, dv)) return undefined;
  return v.every((x) => Math.abs(x - v[0]) < 0.001) ? v[0] : v;
}
function padAlignState(bs) {
  if (bs.length < 2 || bs.some((b) => !b.src || b.kind === 'arrow')) return { ok: false, why: 'ボックスだけを選んでください' };
  const [a, ...rest] = bs;
  const tp = boxPad4(a, 'padding');
  const ip = boxPad4(a, 'image_padding');
  const diff = rest.some((b) => !padEq(boxPad4(b, 'padding'), tp) || !padEq(boxPad4(b, 'image_padding'), ip));
  return diff ? { ok: true } : { ok: false, why: '文字・画像の余白はもう揃っています' };
}
async function runPadAlign() {
  const bs = (S.sel || []).map(findBox).filter(Boolean);
  if (!padAlignState(bs).ok) return;
  const [a, ...rest] = bs;
  const tp = boxPad4(a, 'padding');
  const ip = boxPad4(a, 'image_padding');
  const files = new Set();
  for (const b of rest) {
    const doc = S.files[b.src.file].doc;
    let ch = false;
    if (!padEq(boxPad4(b, 'padding'), tp)) {
      setProp(doc, b.src.path, 'padding', padForNode(b, 'padding', tp));
      ch = true;
    }
    if (!padEq(boxPad4(b, 'image_padding'), ip)) {
      setProp(doc, b.src.path, 'image_padding', padForNode(b, 'image_padding', ip));
      ch = true;
    }
    if (ch) files.add(b.src.file);
  }
  for (const f of files) await fileChanged(f);
  applyView();
  renderProps();
}
// ---- プロットの高さ・幅を揃える：最初に選んだグラフのプロット（軸で囲まれた部分）の高さ・幅を、ほかのグラフのボックスに記録する（plot_height・plot_width）。
// 描くときは、高さは上の余白のみ、幅は右の余白のみを変えて揃える（graph.js）。下の余白（横軸ラベル側）・左の余白（縦軸ラベル側）・軸ラベルは一切変えない。
// 図として固定したグラフは描き直さないので、揃えられる側にはなれない。
// 揃える先が固定したグラフなら、固定したときに記録したプロットの高さ・幅（graph_fixed_plot・graph_fixed_plot_w）を使う
const isGraphBox = (b) => !!(b && b.kind === 'image' && !b.free && isGraphSrc(String(b.node?.image ?? '')));
function plotHeightOf(b) {
  if (!isGraphBox(b)) return null;
  if (b.node?.graph_fixed != null) return b.node.graph_fixed_plot != null ? toUnit(b.node.graph_fixed_plot, S.layout.unit) : null;
  const r = S.graphs.get(graphKey(String(b.node.image), b.path));
  const L = r?.layout;
  if (!L || !(r.ptPerPx > 0) || r.fixed) return null;
  // 有意差の記号などを含めた高さ：プロットの高さ＋上の余白のうち記号などが入る分（natural.t。そろえるために足した余白は含めない）
  const top = Math.min(L.mt, r.natural?.t ?? L.mt);
  return convert((L.fh - L.mt - L.mb + top) * r.ptPerPx, 'pt', S.layout.unit);
}
function plotWidthOf(b) {
  if (!isGraphBox(b)) return null;
  if (b.node?.graph_fixed != null) return b.node.graph_fixed_plot_w != null ? toUnit(b.node.graph_fixed_plot_w, S.layout.unit) : null;
  const r = S.graphs.get(graphKey(String(b.node.image), b.path));
  const L = r?.layout;
  if (!L || !(r.ptPerPx > 0) || r.fixed) return null;
  return convert((L.fw - L.ml - L.mr) * r.ptPerPx, 'pt', S.layout.unit);
}
// ボックスの上・右の画像の余白（長さ）。伸ばして入りきらない分はここから取る（ボックスの大きさは変えない）
function imgPadTop(b) {
  return parseBox(imagePadding(b.node), S.layout.unit).t;
}
function imgPadRight(b) {
  return parseBox(imagePadding(b.node), S.layout.unit).r;
}
// 揃えられる側のグラフで、下の余白を変えずにボックスの中に入る高さの上限・下限（有意差の記号のいちばん上から横軸まで）
function plotMaxOf(b, withPad = false) {
  const r = S.graphs.get(graphKey(String(b.node.image), b.path));
  const L = r?.layout;
  if (!L || !(r.ptPerPx > 0) || r.fixed) return null;
  const mb = L.mb;
  const padPx = withPad ? convert(imgPadTop(b), S.layout.unit, 'pt') / r.ptPerPx : 0;
  const fh = L.fh + padPx;
  const nt = r.natural?.t ?? 0;
  const half = r.natural?.yHalf ?? 0;
  const tSafe = Math.max(nt, fh - mb - 20);
  const tLo = Math.min(tSafe, Math.max(nt, half > 0 ? Math.ceil(2 * (half + 2) - fh + mb) : 0));
  return convert((fh - tLo - mb + nt) * r.ptPerPx, 'pt', S.layout.unit);
}
function plotMinOf(b) {
  const r = S.graphs.get(graphKey(String(b.node.image), b.path));
  const L = r?.layout;
  if (!L || !(r.ptPerPx > 0) || r.fixed) return null;
  const mb = L.mb;
  const fh = L.fh;
  const nt = r.natural?.t ?? 0;
  const half = r.natural?.yHalf ?? 0;
  const tSafe = Math.max(nt, fh - mb - 20);
  const tLo = Math.min(tSafe, Math.max(nt, half > 0 ? Math.ceil(2 * (half + 2) - fh + mb) : 0));
  const tHi = Math.min(tSafe, half > 0 ? Math.floor(fh + mb - 2 * (half + 2)) : tSafe);
  const tCap = Math.max(tLo, tHi);
  return convert((fh - tCap - mb + nt) * r.ptPerPx, 'pt', S.layout.unit);
}
// 揃えられる側のグラフで、左の余白を変えずにボックスの中に入る幅の上限・下限
function plotWMaxOf(b, withPad = false) {
  const r = S.graphs.get(graphKey(String(b.node.image), b.path));
  const L = r?.layout;
  if (!L || !(r.ptPerPx > 0) || r.fixed) return null;
  const ml = L.ml;
  const padPx = withPad ? convert(imgPadRight(b), S.layout.unit, 'pt') / r.ptPerPx : 0;
  const fw = L.fw + padPx;
  const nr = r.natural?.r ?? 0;
  const xHalf = r.natural?.xHalf ?? 0;
  const rSafe = Math.max(nr, fw - ml - 20);
  const rLo = Math.min(rSafe, Math.max(nr, xHalf > 0 ? Math.ceil(2 * (xHalf + 2) - fw + ml) : 0));
  return convert((fw - ml - rLo) * r.ptPerPx, 'pt', S.layout.unit);
}
function plotWMinOf(b) {
  const r = S.graphs.get(graphKey(String(b.node.image), b.path));
  const L = r?.layout;
  if (!L || !(r.ptPerPx > 0) || r.fixed) return null;
  const ml = L.ml;
  const fw = L.fw;
  const nr = r.natural?.r ?? 0;
  const xHalf = r.natural?.xHalf ?? 0;
  const rSafe = Math.max(nr, fw - ml - 20);
  const rLo = Math.min(rSafe, Math.max(nr, xHalf > 0 ? Math.ceil(2 * (xHalf + 2) - fw + ml) : 0));
  const rHi = Math.min(rSafe, xHalf > 0 ? Math.floor(fw + ml - 2 * (xHalf + 2)) : rSafe);
  const rCap = Math.max(rLo, rHi);
  return convert((fw - ml - rCap) * r.ptPerPx, 'pt', S.layout.unit);
}
function plotAlignState(bs) {
  const [a, ...rest] = bs;
  const items = rest.map((b) => ({ b, plan: isGraphBox(b) && b.node?.graph_fixed == null ? { rect: b.rect } : null }));
  const ref = plotHeightOf(a);
  const short = []; // ボックスに入りきらない（伸ばしきれない）
  const limit = []; // 縦軸名が図の下端で切れない限界で止まる（縮めきれない）
  if (ref != null) {
    for (const x of items) {
      if (!x.plan) continue;
      const cur = plotHeightOf(x.b) ?? -1;
      const mx = plotMaxOf(x.b, true);
      const mn = plotMinOf(x.b);
      if (mx != null && ref > mx + 0.01) short.push({ b: x.b, d: ref - mx, stuck: Math.abs(cur - mx) < 0.01 });
      else if (mn != null && ref < mn - 0.01) limit.push({ b: x.b, d: mn - ref, stuck: Math.abs(cur - mn) < 0.01 });
    }
  }
  let why = '';
  const fmt = (arr) => arr.map((x) => `${round2(x.d)} ${S.layout.unit}`).join('、');
  const shortText = () => fmt(short);
  const limitText = () => fmt(limit);
  if (!bs.every(isGraphBox)) why = 'グラフのボックスだけを選んでください';
  else if (bs.some((b) => S.graphBusy?.has(b.path))) why = 'グラフを描き直している途中です。点線の枠が消えてから押してください';
  else if (ref == null) why = a.node?.graph_fixed != null ? '最初に選んだグラフは、プロットの高さを記録する前に固定したものです。固定をいったん外して入れ直すと記録されます' : '最初に選んだグラフを、まだ描けていません';
  else if (items.some((x) => !x.plan)) why = '図として固定したグラフは描き直さないので、揃えられません（固定を外してから揃えてください）';
  else if (items.every((x) => Math.abs((plotHeightOf(x.b) ?? -1) - ref) < 0.01)) why = 'もう揃っています';
  else if ((short.length || limit.length) && items.every((x) => short.some((s) => s.b === x.b && s.stuck) || limit.some((l) => l.b === x.b && l.stuck) || Math.abs((plotHeightOf(x.b) ?? -1) - ref) < 0.01)) {
    const parts = [];
    if (short.length) parts.push(`ボックスの中に入りきらない（上の画像の余白を 0 にしても足りない長さ：${shortText()}。ボックスの高さは高さを揃えるボタンで変えられます）`);
    if (limit.length) parts.push(`縦軸名が図の下端で切れるためこれ以上縮められない（縮めきれない長さ：${limitText()}。文字サイズや改行で調整してください）`);
    why = `これ以上揃えられません：${parts.join('／')}`;
  }
  return { ok: !why, items, ref, why, short, limit, shortText, limitText };
}
async function runPlotAlign() {
  const st = plotAlignState((S.sel || []).map(findBox).filter(Boolean));
  if (!st.ok) return status(st.why, true);
  if (st.short.length) status(`一部のグラフは、上の画像の余白を 0 にしてもボックスの中に入りきらないので、入るところまでにしました（足りない長さ：${st.shortText()}）。ボックスの高さは、高さを揃えるボタンで変えられます`, true);
  else if (st.limit.length) status(`一部のグラフは、縦軸名が図の下端で切れない限界までで止めました（縮めきれない長さ：${st.limitText()}）。軸ラベルや下の余白は変更しません`, true);
  const files = new Set();
  // 基準（最初に選んだグラフ）は、自分の長さが基準なので、前に揃えられる側として書かれた記録があれば消す
  const a = findBox((S.sel || [])[0]);
  if (a?.node?.plot_height != null) {
    setProp(S.files[a.src.file].doc, a.src.path, 'plot_height', undefined);
    files.add(a.src.file);
  }
  for (const { b } of st.items) {
    const doc = S.files[b.src.file].doc;
    setProp(doc, b.src.path, 'plot_height', `${round2(st.ref)}${S.layout.unit}`);
    // ボックスの中に入りきらない分は、上の画像の余白を小さくして取る（ボックスの大きさは変えない。左右・下の余白は変えない）
    const mx = plotMaxOf(b);
    if (mx != null && st.ref > mx + 0.005) {
      const ip = parseBox(imagePadding(b.node), S.layout.unit);
      const t = Math.max(0, round2(ip.t - (st.ref - mx)));
      setProp(doc, b.src.path, 'image_padding', [t, round2(ip.r), round2(ip.b), round2(ip.l)]);
    }
    files.add(b.src.file);
  }
  await Promise.all([...files].map((f) => fileChanged(f)));
}
function plotWAlignState(bs) {
  const [a, ...rest] = bs;
  const items = rest.map((b) => ({ b, plan: isGraphBox(b) && b.node?.graph_fixed == null ? { rect: b.rect } : null }));
  const ref = plotWidthOf(a);
  const short = []; // ボックスに入りきらない（伸ばしきれない）
  const limit = []; // 横軸名が図の左端で切れない限界で止まる（縮めきれない）
  if (ref != null) {
    for (const x of items) {
      if (!x.plan) continue;
      const cur = plotWidthOf(x.b) ?? -1;
      const mx = plotWMaxOf(x.b, true);
      const mn = plotWMinOf(x.b);
      if (mx != null && ref > mx + 0.01) short.push({ b: x.b, d: ref - mx, stuck: Math.abs(cur - mx) < 0.01 });
      else if (mn != null && ref < mn - 0.01) limit.push({ b: x.b, d: mn - ref, stuck: Math.abs(cur - mn) < 0.01 });
    }
  }
  let why = '';
  const fmt = (arr) => arr.map((x) => `${round2(x.d)} ${S.layout.unit}`).join('、');
  const shortText = () => fmt(short);
  const limitText = () => fmt(limit);
  if (!bs.every(isGraphBox)) why = 'グラフのボックスだけを選んでください';
  else if (bs.some((b) => S.graphBusy?.has(b.path))) why = 'グラフを描き直している途中です。点線の枠が消えてから押してください';
  else if (ref == null) why = a.node?.graph_fixed != null ? '最初に選んだグラフは、プロットの幅を記録する前に固定したものです。固定をいったん外して入れ直すと記録されます' : '最初に選んだグラフを、まだ描けていません';
  else if (items.some((x) => !x.plan)) why = '図として固定したグラフは描き直さないので、揃えられません（固定を外してから揃えてください）';
  else if (items.every((x) => Math.abs((plotWidthOf(x.b) ?? -1) - ref) < 0.01)) why = 'もう揃っています';
  else if ((short.length || limit.length) && items.every((x) => short.some((s) => s.b === x.b && s.stuck) || limit.some((l) => l.b === x.b && l.stuck) || Math.abs((plotWidthOf(x.b) ?? -1) - ref) < 0.01)) {
    const parts = [];
    if (short.length) parts.push(`ボックスの中に入りきらない（右の画像の余白を 0 にしても足りない長さ：${shortText()}。ボックスの幅は幅を揃えるボタンで変えられます）`);
    if (limit.length) parts.push(`横軸名が図の左端で切れるためこれ以上縮められない（縮めきれない長さ：${limitText()}。文字サイズや改行で調整してください）`);
    why = `これ以上揃えられません：${parts.join('／')}`;
  }
  return { ok: !why, items, ref, why, short, limit, shortText, limitText };
}
async function runPlotWAlign() {
  const st = plotWAlignState((S.sel || []).map(findBox).filter(Boolean));
  if (!st.ok) return status(st.why, true);
  if (st.short.length) status(`一部のグラフは、右の画像の余白を 0 にしてもボックスの中に入りきらないので、入るところまでにしました（足りない長さ：${st.shortText()}）。ボックスの幅は、幅を揃えるボタンで変えられます`, true);
  else if (st.limit.length) status(`一部のグラフは、横軸名が図の左端で切れない限界までで止めました（縮めきれない長さ：${st.limitText()}）。軸ラベルや左の余白は変更しません`, true);
  const files = new Set();
  const a = findBox((S.sel || [])[0]);
  if (a?.node?.plot_width != null) {
    setProp(S.files[a.src.file].doc, a.src.path, 'plot_width', undefined);
    files.add(a.src.file);
  }
  for (const { b } of st.items) {
    const doc = S.files[b.src.file].doc;
    setProp(doc, b.src.path, 'plot_width', `${round2(st.ref)}${S.layout.unit}`);
    // ボックスの中に入りきらない分は、右の画像の余白を小さくして取る（ボックスの大きさは変えない。上下・左の余白は変えない）
    const mx = plotWMaxOf(b);
    if (mx != null && st.ref > mx + 0.005) {
      const ip = parseBox(imagePadding(b.node), S.layout.unit);
      const r = Math.max(0, round2(ip.r - (st.ref - mx)));
      setProp(doc, b.src.path, 'image_padding', [round2(ip.t), r, round2(ip.b), round2(ip.l)]);
    }
    files.add(b.src.file);
  }
  await Promise.all([...files].map((f) => fileChanged(f)));
}
// ---- 等間隔に並べる（distH・distV）と、ペアの間隔を合わせる（pairH・pairV）
// 等間隔：3 個以上。並ぶ向きの位置の順に並べ、隣どうしの縁と縁の間を、いまの平均にそろえる。最初に選んだものは動かさない
// ペア：4 個以上の偶数個。選んだ順に 2 個ずつ組にし、最初の組の縁と縁の間に、2 組目からの間を合わせる（組の 2 個目を動かす）
// 矢印の範囲は線の点の範囲。テキストボックス・矢印はそのまま動かし、ふつうのボックスは、動く先のすぐ隣が空きのボックスのときだけ動かせる
const DIST_KINDS = ['distH', 'distV', 'pairH', 'pairV'];
function distItem(b, ax, d) {
  const rect = { ...b.rect, [ax]: b.rect[ax] + d };
  if (Math.abs(d) < 0.005) return { b, d, none: true, plan: { rect, none: true } };
  if (b.free) {
    const ok = b.kind === 'arrow' || !freeOverlap(b, rect);
    return { b, d, plan: ok ? { rect } : null };
  }
  const pl = movePlan(b, ax === 'x' ? 'cols' : 'rows', d, rect);
  return { b, d, plan: pl ? { rect } : null };
}
function distState() {
  const bs = (S.sel || []).map(findBox).filter(Boolean);
  const out = {};
  if (bs.length < 3 || S.layer !== 'main') return out;
  for (const kind of DIST_KINDS) {
    const ax = kind.endsWith('H') ? 'x' : 'y';
    const sz = ax === 'x' ? 'w' : 'h';
    const R = new Map(bs.map((b) => [b.path, alignRectOf(b)]));
    const target = new Map();
    if (kind.startsWith('dist')) {
      const ord = [...bs].sort((a, b) => R.get(a.path)[ax] - R.get(b.path)[ax]);
      const n = ord.length;
      const first = R.get(ord[0].path);
      const last = R.get(ord[n - 1].path);
      const sumSz = ord.reduce((s, b) => s + R.get(b.path)[sz], 0);
      const g = (last[ax] + last[sz] - first[ax] - sumSz) / (n - 1);
      const bi = ord.indexOf(bs[0]);
      const pos = ord.map((b) => R.get(b.path)[ax]);
      for (let i = bi + 1; i < n; i++) pos[i] = pos[i - 1] + R.get(ord[i - 1].path)[sz] + g;
      for (let i = bi - 1; i >= 0; i--) pos[i] = pos[i + 1] - g - R.get(ord[i].path)[sz];
      ord.forEach((b, i) => target.set(b.path, pos[i]));
    } else {
      if (bs.length < 4 || bs.length % 2) {
        out[kind] = { ok: false, items: [], ax };
        continue;
      }
      const gapOf = (A, B) => (B[ax] >= A[ax] ? B[ax] - (A[ax] + A[sz]) : A[ax] - (B[ax] + B[sz]));
      const g0 = gapOf(R.get(bs[0].path), R.get(bs[1].path));
      for (let i = 2; i < bs.length; i += 2) {
        const A = R.get(bs[i].path);
        const B = R.get(bs[i + 1].path);
        target.set(bs[i + 1].path, B[ax] >= A[ax] ? A[ax] + A[sz] + g0 : A[ax] - g0 - B[sz]);
      }
    }
    const items = bs.filter((b) => target.has(b.path)).map((b) => distItem(b, ax, target.get(b.path) - R.get(b.path)[ax]));
    out[kind] = { ok: items.every((x) => x.plan) && items.some((x) => !x.none), items, ax };
  }
  return out;
}
// 等間隔・ペアの間隔で動かす。テキストボックス・矢印はまとめて書き、ふつうのボックスは 1 つずつ動かす。⌘Z 1 回で全部戻る
async function runDist(kind) {
  const st = alignState()[kind];
  if (!st?.ok) return;
  const ax = st.ax;
  const dir = ax === 'x' ? 'cols' : 'rows';
  let sel = [...S.sel];
  const todo = st.items.filter((x) => !x.none).map((x) => ({ path: x.b.path, d: x.d, free: !!x.b.free }));
  let first = true;
  const files = new Set();
  for (const t of todo.filter((x) => x.free)) {
    const b = findBox(t.path);
    if (!b) continue;
    const doc = S.files[b.src.file].doc;
    if (b.kind === 'arrow') setProp(doc, b.src.path, 'arrow', movedPts(b, ax === 'x' ? t.d : 0, ax === 'y' ? t.d : 0).flat().map(round2));
    else setProp(doc, b.src.path, ax, round2(b.rect[ax] + t.d));
    files.add(b.src.file);
  }
  for (const f of files) {
    if (!first) S.mergeHist = true;
    first = false;
    await fileChanged(f);
  }
  const lay = todo.filter((x) => !x.free).sort((a, b) => (pathKey(a.path) < pathKey(b.path) ? 1 : -1));
  for (const t of lay) {
    const b = findBox(t.path);
    if (!b) continue;
    const plan = movePlan(b, dir, t.d, { ...b.rect, [ax]: b.rect[ax] + t.d });
    if (!plan) {
      status('一部のボックスは動かせませんでした（動く先のすぐ隣に、十分な空きのボックスがありません）', true);
      break;
    }
    if (!first) S.mergeHist = true;
    first = false;
    let r = plan.run();
    if (r && r.then) r = await r;
    if (r && r.file) {
      if (r.shift) {
        const [pp, ins] = r.shift;
        sel = sel.map((x) => shiftPath(x, pp, ins));
        for (const q of lay) q.path = shiftPath(q.path, pp, ins);
      }
      setSel(sel);
      await fileChanged(r.file);
    }
  }
  S.mergeHist = false;
  setSel(sel.filter((x) => findBox(x)));
  applyView();
  renderProps();
}
// 揃える。1 つずつ（パスの後ろのものから）行い、⌘Z 1 回で全部戻るように 1 回として記録する
async function runAlign(kind) {
  if (DIST_KINDS.includes(kind)) return runDist(kind);
  if (kind === 'plotH') return runPlotAlign();
  if (kind === 'plotW') return runPlotWAlign();
  if (kind === 'pad') return runPadAlign();
  const bs = (S.sel || []).map(findBox).filter(Boolean);
  if (bs.length < 2) return;
  if (arrowAlignSel()) return runArrowAlign(kind);
  let aPath = bs[0].path;
  let rest = bs.slice(1).map((b) => b.path).sort((x, y) => (pathKey(x) < pathKey(y) ? 1 : -1));
  let sel = [...S.sel];
  let first = true;
  const ax = centerAxis(bs[0], bs.slice(1));
  for (let n = 0; n < rest.length; n++) {
    const a = findBox(aPath);
    const b = findBox(rest[n]);
    if (!a || !b) continue;
    const plan = dirAlignPlan(a, b, kind, ax);
    if (!plan || plan.none) continue;
    if (!first) S.mergeHist = true;
    first = false;
    let r = plan.run();
    if (r && r.then) r = await r;
    if (r && r.file) {
      // 分割の比を書いたもの：子を足していれば、選んでいるボックスのパスをずらしてから描き直す
      if (r.shift) {
        const [pp, ins] = r.shift;
        sel = sel.map((x) => shiftPath(x, pp, ins));
        aPath = shiftPath(aPath, pp, ins);
        rest = rest.map((x) => shiftPath(x, pp, ins));
      }
      setSel(sel);
      await fileChanged(r.file);
    }
  }
  S.mergeHist = false;
  setSel(sel.filter((x) => findBox(x)));
  applyView();
  renderProps();
}
// 揃える道具（十字と、高さ・幅）。複数選んだとき、選んだ範囲の近くに出す
const ALIGN_ICONS = {
  top: '<path d="M5 4h14"/><path d="M12 20V8"/><path d="M8 12l4-4 4 4"/>',
  bottom: '<path d="M5 20h14"/><path d="M12 4v12"/><path d="M8 12l4 4 4-4"/>',
  left: '<path d="M4 5v14"/><path d="M20 12H8"/><path d="M12 8l-4 4 4 4"/>',
  right: '<path d="M20 5v14"/><path d="M4 12h12"/><path d="M12 8l4 4-4 4"/>',
  h: '<rect x="6" y="3" width="12" height="18" rx="1"/><path d="M12 7v10"/><path d="M9.5 9.5L12 7l2.5 2.5"/><path d="M9.5 14.5L12 17l2.5-2.5"/>',
  w: '<rect x="3" y="6" width="18" height="12" rx="1"/><path d="M7 12h10"/><path d="M9.5 9.5L7 12l2.5 2.5"/><path d="M14.5 9.5L17 12l-2.5 2.5"/>',
  center: '<path d="M12 3v6"/><path d="M12 15v6"/><path d="M3 12h6"/><path d="M15 12h6"/><circle cx="12" cy="12" r="2.5"/>',
  // プロットの高さ：L 字の軸と、縦の両矢印。プロットの幅：L 字の軸と、横の両矢印
  plotH: '<path d="M5 3v16h16"/><path d="M13 6v10"/><path d="M10.5 8.5L13 6l2.5 2.5"/><path d="M10.5 13.5L13 16l2.5-2.5"/>',
  plotW: '<path d="M5 3v16h16"/><path d="M8 11h10"/><path d="M10.5 8.5L8 11l2.5 2.5"/><path d="M15.5 8.5L18 11l-2.5 2.5"/>',
  // 余白を揃える：外枠と内側の余白枠
  pad: '<rect x="3" y="3" width="18" height="18" rx="1.5"/><rect x="7" y="7" width="10" height="10" rx="1" stroke-dasharray="2.5 2"/>',
  // 等間隔：等しい間隔の 3 つの点。ペア：同じ間隔の 2 つの点の組を 2 つ
  distH: '<circle cx="4" cy="12" r="2.2" fill="currentColor"/><circle cx="12" cy="12" r="2.2" fill="currentColor"/><circle cx="20" cy="12" r="2.2" fill="currentColor"/>',
  distV: '<circle cx="12" cy="4" r="2.2" fill="currentColor"/><circle cx="12" cy="12" r="2.2" fill="currentColor"/><circle cx="12" cy="20" r="2.2" fill="currentColor"/>',
  pairH: '<circle cx="2.5" cy="12" r="1.8" fill="currentColor"/><circle cx="8" cy="12" r="1.8" fill="currentColor"/><circle cx="16" cy="12" r="1.8" fill="currentColor"/><circle cx="21.5" cy="12" r="1.8" fill="currentColor"/>',
  pairV: '<circle cx="12" cy="2.5" r="1.8" fill="currentColor"/><circle cx="12" cy="8" r="1.8" fill="currentColor"/><circle cx="12" cy="16" r="1.8" fill="currentColor"/><circle cx="12" cy="21.5" r="1.8" fill="currentColor"/>',
};
const ALIGN_TITLES = {
  plotH: 'グラフの、有意差の記号などを含めたプロットの高さ（記号のいちばん上から横軸まで）を、最初に選んだグラフに揃える。縦軸の長さのみ増減し、軸ラベルや下の余白・ボックスの大きさは変えない（図として固定したグラフは、揃える先にはなれるが、揃えられる側にはなれない）',
  plotW: 'グラフのプロットの幅（横軸の長さ）を、最初に選んだグラフに揃える。横軸の長さのみ増減し、軸ラベルや左の余白・ボックスの大きさは変えない（図として固定したグラフは、揃える先にはなれるが、揃えられる側にはなれない）',
  pad: '文字の余白・画像の余白の設定を、最初に選んだボックスと同じ値に統一する',
  distH: '左右に等間隔に並べる（3 個以上。最初に選んだものは動かさず、いまの平均の間隔にそろえる）',
  distV: '上下に等間隔に並べる（3 個以上。最初に選んだものは動かさず、いまの平均の間隔にそろえる）',
  pairH: '左右の間隔をペアごとに合わせる（4 個以上の偶数個。選んだ順に 2 個ずつ組にし、最初の組の間隔に合わせる）',
  pairV: '上下の間隔をペアごとに合わせる（4 個以上の偶数個。選んだ順に 2 個ずつ組にし、最初の組の間隔に合わせる）',
};
function alignBar() {
  let el = $('#align-bar');
  if (el) return el;
  el = h('div', 'align-bar');
  el.id = 'align-bar';
  const mk = (kind) => {
    const b = h('button', `ab-btn ab-${kind}`);
    b.type = 'button';
    b.dataset.kind = kind;
    b.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ALIGN_ICONS[kind]}</svg>`;
    b.dataset.title = ALIGN_TITLES[kind] || '';
    if (ALIGN_TITLES[kind]) b.title = ALIGN_TITLES[kind];
    b.onmousedown = (e) => e.preventDefault();
    b.onmouseenter = () => (S.sbAlignMode ? showSbAlignPreview(kind) : showAlignPreview(kind));
    b.onmouseleave = () => (S.sbAlignMode ? showSbAlignPreview(null) : showAlignPreview(null));
    b.onclick = () => {
      if (b.disabled) return;
      if (S.sbAlignMode) {
        showSbAlignPreview(null);
        return runSbAlign(kind);
      }
      showAlignPreview(null);
      runAlign(kind);
    };
    return b;
  };
  const cross = h('div', 'ab-cross');
  // 真ん中：スケールバーを揃えるときはボタン（真ん中を合わせる）、ボックスのときは点
  const mid = h('span', 'ab-mid');
  mid.append(h('span', 'ab-dot'), mk('center'));
  cross.append(h('span'), mk('top'), h('span'), mk('left'), mid, mk('right'), h('span'), mk('bottom'), h('span'));
  const sizes = h('div', 'ab-sizes');
  sizes.append(mk('h'), mk('w'), mk('plotH'), mk('plotW'), mk('pad'));
  // 等間隔（横・縦）と、ペアの間隔（横・縦）
  const dist = h('div', 'ab-dist');
  dist.append(mk('distH'), mk('pairH'), mk('distV'), mk('pairV'));
  // 複数選択時の境界・外周ドラッグの動作切替（未選択時は外周＝スライド、内側＝隣で比率）
  const edgeWrap = h('div', 'ab-edge');
  const edgeTitle = h('div', 'ab-edge-title', '線ドラッグ');
  edgeTitle.title = '未選択時は、選んだ範囲の外周＝スライド／内側の線＝隣で比率。ボタンを押すと固定（もう一度押すと解除）';
  const edgeGrid = h('div', 'ab-edge-grid');
  const EDGE_MODES = [
    ['slide', 'スライド', '選んだ範囲の大きさを変えず、空きの方向へスライドさせる（外周の既定）'],
    ['scale', '拡大・縮小', '選んだ範囲全体を、現在の比率を保って縦のみ／横のみ拡大・縮小する'],
    ['ratio', '隣で比率', 'ドラッグした境界線のすぐ両隣だけで比率を変える（内側の既定）'],
    ['margin', '余白を作る', 'ドラッグした辺から内側へ新しい空きの行（列）を作り、選んだ範囲を縮める'],
    ['trim', '余白を詰める', '内側へドラッグすると空きを作らず隣接するボックスを伸ばして詰め、外側へドラッグすると隣の空き（余白）だけを詰める'],
  ];
  for (const [m, label, tip] of EDGE_MODES) {
    const b = h('button', 'ab-edge-btn', label);
    b.type = 'button';
    b.dataset.mode = m;
    b.title = tip;
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => {
      S.edgeMode = S.edgeMode === m ? null : m;
      syncAlignBar();
    };
    edgeGrid.append(b);
  }
  edgeWrap.append(edgeTitle, edgeGrid);
  el.append(cross, sizes, dist, edgeWrap);
  el.hidden = true;
  document.body.append(el);
  return el;
}
function syncAlignBar() {
  const el = alignBar();
  // スケールバーを 2 つ以上選んでいるとき：上下左右と真ん中で揃える
  const sbn = S.layer === 'main' ? sbSelList().length : 0;
  S.sbAlignMode = sbn >= 2;
  el.querySelector('.ab-sizes').hidden = S.sbAlignMode;
  el.querySelector('.ab-dist').hidden = S.sbAlignMode;
  el.querySelector('.ab-edge').hidden = S.sbAlignMode;
  el.querySelector('.ab-dot').hidden = S.sbAlignMode;
  el.querySelector('.ab-center').hidden = !S.sbAlignMode;
  if (S.sbAlignMode) {
    el.hidden = false;
    showAlignPreview(null);
    S.sbAlignState = sbAlignState();
    for (const b of el.querySelectorAll('.ab-btn')) b.disabled = !S.sbAlignState[b.dataset.kind]?.ok;
    return positionAlignBar();
  }
  showSbAlignPreview(null);
  const selBoxes = (S.sel || []).map(findBox).filter(Boolean);
  const n = selBoxes.length;
  const show = n >= 2 && S.layer === 'main' && !S.dragSel;
  el.hidden = !show;
  if (!show) {
    S.edgeMode = null;
    showAlignPreview(null);
    return;
  }
  const arrowMode = !!arrowAlignSel();
  const hasSplitSel = selBoxes.filter((b) => !b.free).length >= 2;
  el.querySelector('.ab-sizes').hidden = arrowMode;
  el.querySelector('.ab-edge').hidden = arrowMode || !hasSplitSel;
  for (const b of el.querySelectorAll('.ab-edge-btn')) b.classList.toggle('on', S.edgeMode === b.dataset.mode);
  el.querySelector('.ab-dot').hidden = true;
  el.querySelector('.ab-center').hidden = false;
  S.alignState = alignState();
  for (const b of el.querySelectorAll('.ab-btn')) {
    const st = S.alignState[b.dataset.kind];
    b.disabled = !st?.ok;
    // 押せない理由を、マウスを乗せたときの説明に出す
    let why = '';
    if (st && !st.ok && st.why) why = st.why;
    else if (st && !st.ok) {
      if (st.items?.some((x) => !x.plan)) why = '動かすと、ほかのボックスと重なります（分割の中では、動く先のすぐ隣に、空きのボックスか、文字の分より余ったテキストのボックスが十分にありません。最初に選んだものは動かしません）';
      else if (st.items?.length) why = 'もう揃っています（または、その向きに動かしても揃いません）';
    }
    b.title = [b.dataset.title, why].filter(Boolean).join('\n') || '';
  }
  positionAlignBar();
}
// 選んだ範囲の上（入らなければ下）に置く
function positionAlignBar() {
  const el = $('#align-bar');
  if (!el || el.hidden) return;
  const frame = $('#frame');
  const win = frame.contentWindow;
  const r = S.sbAlignMode ? sbUnionRect() : selectionViewRect();
  if (!r || !S.view || !win) return;
  const fr = frame.getBoundingClientRect();
  const { s, offX, offY } = S.view;
  const k = S.ppu * s;
  const bx = fr.left + offX + r.x * k - win.scrollX;
  const by = fr.top + offY + r.y * k - win.scrollY;
  const bh = r.h * k;
  const pw = el.offsetWidth;
  const ph = el.offsetHeight;
  let y = by - ph - 8;
  if (y < fr.top + 4) y = Math.min(by + bh + 8, fr.bottom - ph - 4);
  const x = Math.max(fr.left + 4, Math.min(bx, fr.right - pw - 4));
  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(Math.max(fr.top + 4, y))}px`;
}
// 中央揃え（横・縦）の画像で、画像の周りに生じた余り（画像の余白の内側で、画像が埋めていない所）を、薄い赤で示す。
// 中央に置いたことが見えないと、余白を 0 にしても隙間が残る理由が分からないため。編集画面だけ（書き出しには出ない）
function markImageSlack(doc) {
  const sec = doc?.querySelector('section.slide');
  if (!sec) return;
  sec.querySelectorAll('.img-slack').forEach((x) => x.remove());
  const slide = curSlide();
  if (!slide) return;
  const eps = 0.02;
  const put = (r) => {
    if (r.w < eps || r.h < eps) return;
    const el = doc.createElement('div');
    el.className = 'img-slack';
    Object.assign(el.style, { position: 'absolute', pointerEvents: 'none', zIndex: '5', background: 'rgba(239, 68, 68, .3)' });
    sec.append(el);
    placeIn(el, r);
  };
  for (const e of slide.elements || []) {
    if (e.type !== 'image' || e.fit !== 'contain' || !e.cell) continue;
    const b = findBox(e.path);
    if (!b || b.free) continue;
    const { rect: R, cell: C } = e;
    if (e.valign === 'middle' && C.h - R.h > eps) {
      put({ x: C.x, y: C.y, w: C.w, h: R.y - C.y });
      put({ x: C.x, y: R.y + R.h, w: C.w, h: C.y + C.h - (R.y + R.h) });
    }
    if (e.align === 'center' && C.w - R.w > eps) {
      put({ x: C.x, y: R.y, w: R.x - C.x, h: R.h });
      put({ x: R.x + R.w, y: R.y, w: C.x + C.w - (R.x + R.w), h: R.h });
    }
  }
}

// 揃えたあとの形を、プレビューの上に点線で見せる（kind が null なら消す）
function showAlignPreview(kind) {
  const sec = $('#frame').contentDocument?.querySelector('section.slide');
  if (!sec) return;
  sec.querySelectorAll('.align-prev').forEach((x) => x.remove());
  const st = kind && S.alignState?.[kind];
  if (!st) return;
  const s = S.view?.s || 1;
  for (const { b, plan } of st.items) {
    const el = sec.ownerDocument.createElement('div');
    el.className = 'align-prev';
    el.style.position = 'absolute';
    el.style.pointerEvents = 'none';
    el.style.zIndex = '30';
    sec.append(el);
    placeIn(el, plan ? plan.rect : b.rect, b.rotate || 0);
    el.style.outline = plan ? `${2 / s}px dashed #16a34a` : `${2 / s}px dashed #dc2626`;
    el.style.background = plan ? 'rgba(22, 163, 74, .10)' : 'rgba(220, 38, 38, .08)';
  }
}

// ---------------------------------------------------------------- スケールバー（プレビューの上で選ぶ・動かす・揃える）
// 選んだスケールバーは、画像のボックスのパスで S.sbSel に持つ（押した順。最初のものが揃える基準）
function sbHasBar(p) {
  const b = findBox(p);
  return !!(b && b.src && b.node?.scalebar && typeof b.node.scalebar === 'object');
}
function sbSelList() {
  return (S.sbSel || []).filter(sbHasBar);
}
function sbSec() {
  return $('#frame').contentDocument?.querySelector('section.slide');
}
// バーと数値を合わせた範囲（キャンバスの単位）。描いた要素の位置から測る
function sbRect(p) {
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
function sbImageEl(p) {
  return curSlide()?.elements.find((x) => x.type === 'image' && x.path === p) || null;
}
function sbUnionRect() {
  const rs = sbSelList().map(sbRect).filter(Boolean);
  if (!rs.length) return null;
  const x0 = Math.min(...rs.map((r) => r.x));
  const y0 = Math.min(...rs.map((r) => r.y));
  const x1 = Math.max(...rs.map((r) => r.x + r.w));
  const y1 = Math.max(...rs.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
// マウスの下のスケールバー（画像のボックスのパス）。少し外側（4px）まで当たりとする
function sbHit(e) {
  const sec = sbSec();
  if (!sec || !S.view) return null;
  const pad = 4 / (S.view.s * S.ppu);
  const p = canvasPoint(e);
  let best = null;
  for (const path of new Set([...sec.querySelectorAll('[data-sb]')].map((x) => x.dataset.sb))) {
    if (!sbHasBar(path)) continue;
    const r = sbRect(path);
    if (!r) continue;
    if (p.x < r.x - pad || p.x > r.x + r.w + pad || p.y < r.y - pad || p.y > r.y + r.h + pad) continue;
    if (!best || r.w * r.h < best.a) best = { path, a: r.w * r.h };
  }
  return best?.path || null;
}
// 動かせる範囲：バーと数値の範囲が、画像（表示している部分）の中に収まる範囲
function sbRange(p) {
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
function drawSbSel() {
  const sec = sbSec();
  if (!sec) return;
  S.sbSel = sbSelList();
  sec.querySelectorAll('.sbsel').forEach((x) => x.remove());
  const s = S.view?.s || 1;
  const pad = 3 / (s * S.ppu);
  S.sbSel.forEach((p, n) => {
    const r = sbRect(p);
    if (!r) return;
    const m = sec.ownerDocument.createElement('div');
    m.className = 'sbsel';
    m.dataset.p = p;
    Object.assign(m.style, { position: 'absolute', pointerEvents: 'none', zIndex: '31' });
    sec.append(m);
    placeIn(m, { x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: r.h + 2 * pad });
    m.style.outline = n === 0 && S.sbSel.length > 1 ? `${2.5 / s}px solid rgba(37, 99, 235, .95)` : `${1.5 / s}px solid rgba(37, 99, 235, .75)`;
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
  await sbWriteFiles(files);
}
// 矢印キーで動かす。書き込んで描き直している間に押した分はためておき、終わってからまとめて動かす。
// 前の矢印キーから 1 秒以内なら、前の書き換えと合わせて 1 回として記録する（⌘Z 1 回で戻る）
async function sbNudge(dx, dy) {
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
        status('画像の端です。これより先には動かせません');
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
async function sbWriteFiles(files) {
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
function installSbEdit(doc) {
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
      if ((S.sbSel || []).length) {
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
    if ((S.sel || []).length) {
      setSel([]);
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
function buildSbSupport(paths, key) {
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
  const width = num(st.width, (v) => +v > 0 && sbSetAll([['width', +v]]));
  const gap = num(st.gap, (v) => Number.isFinite(+v) && sbSetAll([['gap', +v]]));
  const lab = (t, cls = '') => h('span', `pad-title ${cls}`, t);
  // 光彩サイズは、光彩にチェックが入っているときだけ出す
  const glowSizeBox = h('span', 'sb-glow-size');
  glowSizeBox.append(lab('光彩サイズ', 'pad-gap'), glowSize, h('span', 'pad-unit', 'pt'));
  glowSizeBox.hidden = !glow.checked;
  glow.addEventListener('change', () => (glowSizeBox.hidden = !glow.checked));
  body.append(
    line(len, unit, color),
    line(lab('光彩'), glow, glowSizeBox),
    line(lab('文字'), size, h('span', 'pad-unit', 'pt'), lab('太字', 'pad-gap'), bold),
    line(lab('バーの太さ'), width, h('span', 'pad-unit', 'pt'), lab('数値とバーの間', 'pad-gap'), gap, h('span', 'pad-unit', 'pt')),
  );
  mountSupport(el, head, body, key, prevPos, () => sbUnionRect());
}
// パネルを置き、畳む・開く・動かす仕組みを付ける（線のパネルと同じ動き）。rectFn は、パネルを避けて置く範囲
function mountSupport(el, head, body, key, prevPos, rectFn) {
  const pen = h('button', 'support-pen');
  pen.type = 'button';
  pen.title = '書式（マウスを乗せると開く）';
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
    el.classList.remove('collapsed');
    if (S.support) S.support.open = true;
    S.supportOpen = true;
    const r = el.getBoundingClientRect();
    if (r.right > innerWidth - 4) el.style.left = `${Math.max(4, Math.round(innerWidth - 4 - r.width))}px`;
    if (r.bottom > innerHeight - 4) el.style.top = `${Math.max(4, Math.round(innerHeight - 4 - r.height))}px`;
  };
  const fold = () => {
    el.classList.add('collapsed');
    if (S.support) S.support.open = false;
    S.supportOpen = false;
    positionSupport();
  };
  // マウスが離れても開いたままにする（× で畳む）
  const close = h('button', 'support-close', '×');
  close.type = 'button';
  close.title = '畳む（もう一度マウスを乗せると開く）';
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
// 真ん中は、左右と上下のうち、ずれの少ない向きの真ん中を合わせる。動かすと画像からはみ出すものがあれば、その向きは使えない
const SB_ALIGN_KINDS = ['top', 'bottom', 'left', 'right', 'center'];
function sbAlignState() {
  const ps = sbSelList();
  const out = {};
  if (ps.length < 2 || S.layer !== 'main') return out;
  const A = sbRect(ps[0]);
  if (!A) return out;
  const items = ps.slice(1).map((p) => ({ path: p, R: sbRect(p), I: sbImageEl(p)?.rect })).filter((x) => x.R && x.I);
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
      const I = x.I;
      const inside = N.x >= I.x - eps && N.y >= I.y - eps && N.x + N.w <= I.x + I.w + eps && N.y + N.h <= I.y + I.h + eps;
      const none = Math.abs(dx) < eps && Math.abs(dy) < eps;
      return { path: x.path, R, N, dx, dy, ok: inside || none, none };
    });
    out[kind] = { ok: its.length > 0 && its.every((x) => x.ok) && its.some((x) => !x.none), items: its };
  }
  return out;
}
function showSbAlignPreview(kind) {
  const sec = sbSec();
  if (!sec) return;
  sec.querySelectorAll('.align-prev').forEach((x) => x.remove());
  const st = kind && S.sbAlignState?.[kind];
  if (!st) return;
  const s = S.view?.s || 1;
  for (const it of st.items) {
    if (it.none) continue;
    const el = sec.ownerDocument.createElement('div');
    el.className = 'align-prev';
    Object.assign(el.style, { position: 'absolute', pointerEvents: 'none', zIndex: '32' });
    sec.append(el);
    placeIn(el, it.N);
    el.style.outline = it.ok ? `${2 / s}px dashed #16a34a` : `${2 / s}px dashed #dc2626`;
    el.style.background = it.ok ? 'rgba(22, 163, 74, .10)' : 'rgba(220, 38, 38, .08)';
  }
}
async function runSbAlign(kind) {
  const st = sbAlignState()[kind];
  if (!st?.ok) return;
  await sbMoveWrite(st.items.map((it) => ({ path: it.path, dx: it.dx, dy: it.dy })));
}

// パネルの中の名前の列の幅を、いちばん長い名前に合わせる
// パネルの行のラベルの幅を、いちばん長いラベルに合わせる（入力欄の左端を揃える。畳んだ中のラベルは開いたときに測る）
function fitSupportLabels() {
  const el = S.support?.el;
  if (!el) return;
  let w = 0;
  for (const l of el.querySelectorAll('.support-fonts .row > label:not(.chk), .support-more[open] .row > label:not(.chk)')) w = Math.max(w, l.scrollWidth);
  if (w) el.style.setProperty('--label-w', `${Math.ceil(w) + 8}px`);
}

// ---------------------------------------------------------------- 分割（マス目）
// 分割ボタンを押すと、下にマス目を出す。マウスを乗せた範囲の「行 × 列」に分ける（PowerPoint の表の挿入と同じ）
const SPLIT_MAX = { rows: 8, cols: 10 };
function openSplitGrid() {
  const btnEl = $('#btn-split');
  let pop = $('#split-grid');
  if (pop && !pop.hidden) return (pop.hidden = true);
  const box = S.selected ? findBox(S.selected) : null;
  if (!box || !box.src) return;
  if (!pop) {
    pop = h('div', 'split-grid');
    pop.id = 'split-grid';
    document.body.append(pop);
    document.addEventListener('mousedown', (e) => {
      if (!pop.hidden && !e.target.closest?.('#split-grid, #btn-split')) pop.hidden = true;
    });
  }
  pop.innerHTML = '';
  const label = h('div', 'split-label', '分割');
  const grid = h('div', 'split-cells');
  grid.style.gridTemplateColumns = `repeat(${SPLIT_MAX.cols}, 18px)`;
  const cells = [];
  const show = (r, c) => {
    label.textContent = r && c ? `${r} 行 × ${c} 列` : '分割';
    for (const x of cells) x.el.classList.toggle('on', x.r <= r && x.c <= c);
  };
  for (let r = 1; r <= SPLIT_MAX.rows; r++) {
    for (let c = 1; c <= SPLIT_MAX.cols; c++) {
      const cell = h('span', 'split-cell');
      cell.onmouseenter = () => show(r, c);
      cell.onmousedown = (e) => {
        e.preventDefault();
        pop.hidden = true;
        if (r * c > 1) splitGrid(findBox(S.selected) || box, r, c);
      };
      cells.push({ el: cell, r, c });
      grid.append(cell);
    }
  }
  grid.onmouseleave = () => show(0, 0);
  pop.append(label, grid);
  const b = btnEl.getBoundingClientRect();
  pop.style.left = `${Math.round(b.left)}px`;
  pop.style.top = `${Math.round(b.bottom + 4)}px`;
  pop.hidden = false;
}

// r 行 × c 列に分ける。1 行か 1 列なら、その向きだけに分ける。両方なら、上下に r 段に分け、各段を左右に c 個に分ける
function splitGrid(box, r, c) {
  if (!box?.src) return;
  setSel([]);
  if (r === 1) return splitBox(box, 'cols', c);
  if (c === 1) return splitBox(box, 'rows', r);
  return splitBox(box, 'rows', r, c);
}

// その <br> が ↵ の直後にあるか（間の空の文字の節は読み飛ばす）
function afterMark(br) {
  let p = br.previousSibling;
  while (p && p.nodeType === 3 && !p.nodeValue.replace(/\u200b/g, '')) p = p.previousSibling;
  return !!p?.classList?.contains('sb');
}

// 「色を外す」で一時的に付ける色（書き出すときに色の印ごと外す）
const NO_COLOR = '#010203';
// "rgb(r, g, b)" や "#rgb" を "RRGGBB" にする
function toHex6(c) {
  const m = String(c).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (m) return [m[1], m[2], m[3]].map((x) => (+x).toString(16).padStart(2, '0')).join('').toUpperCase();
  const s = String(c).replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(s)) return s.split('').map((x) => x + x).join('').toUpperCase();
  return /^[0-9a-f]{6}$/i.test(s) ? s.toUpperCase() : null;
}

function serializeRich(root) {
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
    .replace(/<color #[0-9A-F]{6}><\/color>/g, '')
    .replace(/<glow[^>]*><\/glow>/g, '')
    // 隣り合う同じ色はまとめる
    .replace(/<color (#[0-9A-F]{6})>((?:(?!<\/?color)[\s\S])*)<\/color><color \1>/g, '<color $1>$2');
}

// 背景の欄。値は "#RRGGBB"（色）か { image, mode: stretch | cover, color }
// 画像の背景は、既定では縦横比を変えてボックスいっぱいに広げる
const BG_OPTS = [['', 'なし'], ['color', '色'], ['image', '画像']];
const BG_MODE_OPTS = [['stretch', '縦横比を変えて、ボックスいっぱいに広げる'], ['cover', '縦横比を保って広げ、はみ出た部分を切る']];
// opts.rect：背景を敷く枠（トリミングの画面で、枠の縦横比に合わせるため）
function bgRows(cur, write, opts = {}) {
  const kind = !cur ? '' : typeof cur !== 'object' ? 'color' : cur.image ? 'image' : cur.color ? 'color' : '';
  const rows = [
    row('背景', selectEl(BG_OPTS, kind, (v) => {
      if (v === '') return write(undefined);
      if (v === 'color') return write(typeof cur === 'string' ? cur : cur?.color || '#ffffff');
      const keep = typeof cur === 'object' && cur ? cur : {};
      const image = (typeof cur === 'object' && cur?.image) || S.assets[0];
      if (image) return write({ ...keep, image });
      pickImageFile().then((path) => (path ? write({ ...keep, image: path }) : renderProps()));
    })),
  ];
  if (kind === 'color') rows.push(row('色', colorEl(typeof cur === 'string' ? cur : cur.color, (v) => write(v || undefined))));
  if (kind === 'image') {
    const opts = imageOpts(cur.image);
    rows.push(row('画像', h2(selectEl(opts, cur.image, (v) => withImage(v, (p) => write({ ...cur, image: p }))), pickBtn((path) => write({ ...cur, image: path })))));
    rows.push(row('広げ方', selectEl(BG_MODE_OPTS, cur.mode === 'cover' ? 'cover' : 'stretch', (v) => {
      const { mode: _m, tile: _t, ...rest } = cur;
      write(v === 'cover' ? { ...rest, mode: v } : rest);
    })));
    // トリミング：画像のボックスと同じく、残す範囲の左端・上端・右端・下端（元画像に対する割合）
    const base = plain(cur);
    const crop = Array.isArray(base.crop) && base.crop.length === 4 ? base.crop : [0, 0, 1, 1];
    const setCrop = (c) => {
      const { crop: _c, ...rest } = base;
      return write(c ? { ...rest, crop: c } : rest);
    };
    const acts = h('div', 'actions');
    acts.append(btn('画像を見ながらトリミング…', async () => {
      const nat = S.imageSizes.get(String(base.image));
      if (!nat) return status(`画像を読めません：${S.imageErrors.get(String(base.image)) || '理由は分かりません'}`, true);
      const r = opts.rect;
      const result = await openCrop({
        src: String(base.image),
        url: S.imageURLs.get(String(base.image)),
        natural: nat,
        crop,
        cellAspect: r && r.h > 0 ? r.w / r.h : nat.w / nat.h,
        lockDefault: base.mode === 'cover',
        fit: base.mode === 'cover' ? 'cover' : 'stretch',
        fitOpts: BG_MODE_OPTS,
      });
      if (!result) return;
      const curFit = base.mode === 'cover' ? 'cover' : 'stretch';
      const { crop: _c, ...keep } = base;
      let next = keep;
      if (result.fit !== curFit) {
        const { mode: _m, tile: _t, ...rest } = keep;
        next = result.fit === 'cover' ? { ...rest, mode: 'cover' } : rest;
      }
      return write(result.crop === 'clear' ? next : { ...next, crop: result.crop });
    }));
    if (base.crop) acts.append(btn('トリミングを外す', () => setCrop(null)));
    rows.push(acts);
  }
  return rows;
}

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

function refreshAutoBlocks() {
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

function blockRoots() {
  return (realSlide()?.boxes || []).filter((b) => blockFile(b) && blockOf(b) === b);
}

function blockLeafPaths(block) {
  return realSlide().boxes.filter((b) => isLeaf(b) && within(b, block)).map((b) => b.path);
}

function blocksLeaves(leaves) {
  const out = new Set();
  for (const l of leaves) {
    const blk = blockOf(l);
    if (blk) for (const p of blockLeafPaths(blk)) out.add(p);
  }
  return [...out];
}

// 背景で、クリックしたボックスのどの背景を選ぶか：自分か外側の枠で、背景を分けているもの。無ければ自分
function bgHostOf(b) {
  for (let x = b; x; x = x.parent ? findReal(x.parent) : null) if (isBgTree(x.node?.background)) return x;
  return b;
}

// b か、その外側のうち、背景が付いているいちばん内側のボックス（どこにも無ければ b）。
// 背景モードで開くのはこのボックス。例：背景を付けたボックスに文字を入れて、文字の下に余白のボックスができたとき、
// 文字のボックスではなく、外側の背景を開く
function bgOwnerOf(b) {
  for (let x = b; x; x = x.parent ? findReal(x.parent) : null) if (hasOwnBg(x)) return x;
  return b;
}

// 背景モードでマウスを乗せたときに示すもの（クリックしたときに開く・選ぶものと同じ）。
// もっと内側の背景が付いたボックスがあればそのボックス、無ければ、開いている背景の枠。背景と関係のない中身のボックスは示さない
function bgHoverAt(e) {
  const r = realLeafAt(e);
  const owner = r ? bgOwnerOf(bgHostOf(r)) : null;
  if (owner && owner.path !== S.bgEdit && hasOwnBg(owner)) return owner;
  return leafAt(e);
}

// ボックス x に背景が付いているか。中身の無い背景（{}。内部の印 __src などだけのもの）や、
// 背景を編集するために書き直した、分けていない空の木（{ background: {} }）は、背景なしとみなす
function hasOwnBg(x) {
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
function pickAt(e) {
  const b = leafAt(e);
  if (S.layer === 'block') return b ? blockOf(b) : null;
  if (S.layer === 'bg') {
    if (b) return b;
    const r = realLeafAt(e);
    return r ? bgHostOf(r) : null;
  }
  return b;
}

async function setLayer(v) {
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

function renderBlockProps(el) {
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
async function exitBgEdit() {
  const hp = S.bgEdit;
  await leaveBgHost('main', hp ? [hp] : []);
  status('');
}

// 背景で、別のボックスをクリックしたとき：いまの背景を閉じ、そのボックスの背景を開いて、クリックした位置の枠を選ぶ
// 開くのは、クリックしたボックスか、その外側のうち、背景が付いているいちばん内側のボックス（bgOwnerOf）
async function switchBgHost(box, pt) {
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

function renderBgProps(el) {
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

const KIND_LABEL = { empty: '空き', split: '分割', grid: '格子', image: '画像', text: 'テキスト', arrow: '矢印' };
const KIND_OPTS = [['text', 'テキスト'], ['image', '画像'], ['layout', 'レイアウトを取り込む…']];
const FIT_OPTS = [['contain', '切らずに全体を収める'], ['cover', 'ボックスいっぱいに広げ、はみ出た部分を切る'], ['stretch', '縦横比を変えてボックスに合わせる']];
const H_OPTS = [['left', '左'], ['center', '中央'], ['right', '右']];
const FONT_OPTS = FONTS.map((f) => [f, f]);
const JA_FONT_OPTS = JA_FONTS.map((f) => [f, f]);
const DEFAULT_SIZE = 24; // 文字の大きさの既定（pt）
const V_OPTS = [['top', '上'], ['middle', '中央'], ['bottom', '下']];


function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function h2(...parts) {
  const d = h('span', 'in');
  d.append(...parts);
  return d;
}
function fieldset(title) {
  const f = h('fieldset');
  if (title) f.append(h('legend', null, title));
  return f;
}
function row(label, input, hint) {
  const r = h('div', 'row');
  const wrap = input.classList?.contains('in') ? input : h2(input);
  r.append(h('label', null, label), wrap);
  if (hint) r.append(h('div', 'hint', hint));
  return r;
}
function textEl(value, placeholder, onCommit) {
  const i = document.createElement('input');
  i.type = 'text';
  i.value = value;
  i.placeholder = placeholder;
  i.onchange = () => onCommit(i.value.trim());
  return i;
}
// 数の欄。打っている途中でも、手を止めたら（0.35 秒）書き込む。矢印（▲▼）でもすぐ書き込む。
// 書き込んだ値と同じなら、欄を離れたときに書き直さない。
// プレビューを押して欄を離れたときは、押したクリック（ボックスを選ぶ）が終わってから書き込む
// （先に書き込むとプレビューの描き直しが始まり、そのクリックが届かず、もう一度押す必要があった）
function numEl(value, placeholder, onCommit, step = 'any') {
  const i = document.createElement('input');
  i.type = 'number';
  i.step = step;
  i.value = value;
  i.placeholder = placeholder;
  i._liveVal = i.value;
  const commit = () => {
    clearTimeout(i._t);
    const v = i.value;
    if (v === '' || !Number.isFinite(+v) || v === i._liveVal) return;
    i._liveVal = v;
    if (S.holdCommit) S.heldCommits.push(() => onCommit(v));
    else onCommit(v);
  };
  i.oninput = () => {
    clearTimeout(i._t);
    i._t = setTimeout(commit, 350);
  };
  i.onchange = commit;
  i._commit = commit;
  return i;
}
// プレビューを押しているあいだに来た書き込みを、クリックが終わってから行う
function flushHeldCommits() {
  clearTimeout(S.holdTimer);
  S.holdCommit = false;
  const q = S.heldCommits || [];
  S.heldCommits = [];
  for (const f of q) f();
}
function selectEl(opts, value, onChange) {
  const s = document.createElement('select');
  for (const [v, l] of opts) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = l;
    s.append(o);
  }
  s.value = value ?? '';
  s.onchange = () => onChange(s.value);
  return s;
}
function checkEl(label, value, onChange) {
  const l = h('label', 'chk');
  const i = document.createElement('input');
  i.type = 'checkbox';
  i.checked = !!value;
  i.onchange = () => onChange(i.checked);
  l.append(i, label);
  return l;
}
function colorEl(value, onCommit) {
  const wrap = h('span', 'in');
  const c = document.createElement('input');
  c.type = 'color';
  // 色を選ぶ画面に、このスライドで使っている色を候補として出す
  c.setAttribute('list', refreshColorList());
  const norm = normColor(value);
  c.value = norm || '#000000';
  const t = textEl(value ?? '', '（なし）', (v) => onCommit(v));
  c.oninput = () => (t.value = c.value);
  c.onchange = () => onCommit(c.value);
  wrap.append(c, t);
  return wrap;
}

// いまのスライドで使っている色（多く使っている順。"#RRGGBB"）。文字の色・一部の文字の色・文字の下地・光彩・背景・枠線
function usedColors() {
  const s = realSlide();
  if (!s) return [];
  const count = new Map();
  const add = (c) => {
    const x = c && typeof c === 'string' ? toHex6(c) : null;
    if (x && x !== NO_COLOR.slice(1).toUpperCase()) count.set(x, (count.get(x) || 0) + 1);
  };
  for (const e of s.elements || []) {
    if (e.type === 'text') {
      add(e.font?.color);
      add(e.font?.glow?.color);
      add(e.text_bg?.color);
      for (const m of String(e.text).matchAll(/<color\s+#?([0-9a-fA-F]{6})\s*>/gi)) add(m[1]);
    } else if (e.type === 'arrow') {
      add(e.color);
    } else if (e.type === 'rect') {
      add(e.fill);
      add(e.border?.color);
    }
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([x]) => `#${x}`);
}

// 色の入力欄の候補（<datalist>）を、いまのスライドの色に作り直し、その id を返す
function refreshColorList() {
  let dl = document.getElementById('used-colors');
  if (!dl) {
    dl = document.createElement('datalist');
    dl.id = 'used-colors';
    document.body.append(dl);
  }
  dl.replaceChildren(...usedColors().map((c) => Object.assign(document.createElement('option'), { value: c.toLowerCase() })));
  return dl.id;
}
function btn(label, fn) {
  const b = h('button', null, label);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
function normColor(v) {
  if (!v) return null;
  const s = String(v).replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(s)) return `#${s}`;
  if (/^[0-9a-f]{3}$/i.test(s)) return `#${s.split('').map((c) => c + c).join('')}`;
  return null;
}
const fmt = (v) => (+v).toFixed(2).replace(/\.?0+$/, '');
function fmtList(v) {
  if (v == null) return '';
  return Array.isArray(v) ? v.join(', ') : String(v);
}
function parseLen(s) {
  if (s === '') return undefined;
  return /^-?[\d.]+$/.test(s) ? +s : s;
}
// 分割の比の欄。長さで固定した部分（"3cm" など）があれば、いまの長さを比にして見せる
function fmtRatio(box, node) {
  const r = node.ratio;
  if (!Array.isArray(r) || r.every((x) => typeof x === 'number')) return fmtList(r);
  const kids = curSlide().boxes.filter((b) => b.parent === box.path);
  if (kids.length !== r.length) return fmtList(r);
  return kids.map((b) => round2(node.split === 'rows' ? b.rect.h : b.rect.w)).join(', ');
}
// 比は数だけを受け付ける（単位を付けても長さには固定しない）。空なら外す（同じ比）。書けていなければ null
function parseRatio(s, n) {
  if (!s.trim()) return undefined;
  const parts = s.split(/[,\s]+/).filter(Boolean).map((x) => parseFloat(x));
  if (parts.length !== n || parts.some((x) => !(x > 0))) return null;
  return parts;
}
function parseList(s) {
  if (s === '') return undefined;
  const parts = s.split(/[,\s]+/).filter(Boolean).map(parseLen);
  return parts.length === 1 ? parts[0] : parts;
}

// ---------------------------------------------------------------- 保存・書き出し

async function save() {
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

// 明るさ・コントラストを画素に焼き込んだ画像（data URL）。PPTX に入れる画像に使う（透明度は PowerPoint の透明度で付けるので焼き込まない）。
// 画面に出している画像（TIFF・HEIC は変換済み）を元にする。JPEG は JPEG、ほかは PNG にする
async function bakedImageURL(src, adj) {
  const g0 = S.graphs.get(src);
  const url = S.imageURLs.get(src) || (g0?.blob ? URL.createObjectURL(g0.blob) : await S.source.imageURL(g0?.fixed || src));
  const im = new Image();
  im.src = url;
  await im.decode();
  const cv = document.createElement('canvas');
  cv.width = im.naturalWidth;
  cv.height = im.naturalHeight;
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.drawImage(im, 0, 0);
  g.putImageData(applyLum(g.getImageData(0, 0, cv.width, cv.height), adj.b, adj.c), 0, 0);
  const jpg = /\.jpe?g$/i.test(src);
  return blobToDataURL(await new Promise((r) => cv.toBlob(r, jpg ? 'image/jpeg' : 'image/png', 0.95)));
}

async function exportPPTX() {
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
      const data = e?.adj && (e.adj.b || e.adj.c)
        ? await bakedImageURL(src, e.adj)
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
async function exportPNG() {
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

async function exportPDF() {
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

const IDB = {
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

async function initReopen() {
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

// ---------------------------------------------------------------- 全体

function status(msg, isErr = false) {
  const st = $('#status');
  st.textContent = msg;
  st.className = isErr ? 'err' : '';
  // プレビューの上にも、少しのあいだ目立つ形で出す
  const t = $('#toast');
  if (!t) return;
  clearTimeout(status.timer);
  if (!msg || msg === '読み込み中…') {
    t.hidden = true;
    return;
  }
  t.textContent = msg;
  t.className = isErr ? 'toast err' : 'toast';
  t.hidden = false;
  status.timer = setTimeout(() => (t.hidden = true), isErr ? 5000 : 2200);
}


function onKey(e) {
  if ((e.metaKey || e.ctrlKey) && e.code === 'KeyS') {
    e.preventDefault();
    save();
    return;
  }
  const tag = (e.target.tagName || '').toLowerCase();
  const mod = e.metaKey || e.ctrlKey;
  // ⌘Z・⌘⇧Z：文字を打つ欄で、打ちかけ（まだ書き込んでいない）なら、その欄の中の取り消しにする。
  // それ以外（選択肢・チェック・色・ボタン、打ちかけでない欄）では、アプリの「元に戻す」「やり直す」にする
  if (mod && (e.code === 'KeyZ' || e.code === 'KeyY') && !e.target.isContentEditable) {
    const typing = (tag === 'textarea' || (tag === 'input' && /^(text|number|search|url|email|tel|password|)$/.test(e.target.type || ''))) && e.target.value !== e.target.dataset.v0;
    if (typing) return;
    e.preventDefault();
    e.target.blur?.();
    if (e.shiftKey || e.code === 'KeyY') redo();
    else undo();
    return;
  }
  if (['input', 'textarea', 'select'].includes(tag) || e.target.isContentEditable) return;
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
      e.preventDefault();
      return status('先にコピーしてください（ボックスを選んで ⌘C）', true);
    }
    e.preventDefault();
    pasteSelection();
    return;
  }
  // 選んだだけの状態（カーソルを出していない）での操作
  const one1 = S.layer === 'main' && (S.sel || []).length === 1 && S.selected ? findBox(S.selected) : null;
  // 矢印キー：自由な位置の要素を少しずつ動かす（Shift を押しながらだと大きく。⌥ を押しながらだと、グループの子だけを動かす）
  const dirK = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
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
    const fdoc = $('#frame')?.contentDocument;
    if (!(S.inline?.ed && fdoc?.activeElement === S.inline.ed)) {
      e.preventDefault();
      const next = neighborBox(one1, dirK[0], dirK[1]);
      if (next) {
        select(next.path);
        // クリックで選んだときと同じ「選んだだけの状態」にし、移動先ですぐ文字入力・Enter・F2 ができるようにする
        startInline({ focus: false });
        $('#frame')?.focus({ preventScroll: true });
      }
      return;
    }
  }
  if (one1 && !mod && !e.altKey) {
    // 文字を打つと、カーソルを出して、今の文字の続き（末尾）に入れる（上書きはしない）。Enter・F2 は、末尾にカーソルを出すだけ
    // （ボタンなどにキーの入力が向いているときは打たない。プレビューか画面の地の部分に向いているときだけ）
    const onBody = e.target === e.target.ownerDocument?.body || e.target === e.target.ownerDocument?.documentElement || e.target === $('#frame');
    if (S.inline && S.inline.path === one1.path && !e.isComposing && onBody) {
      if (e.key === 'Enter' || e.key === 'F2') {
        e.preventDefault();
        return caretAtEnd();
      }
      if (e.key.length === 1) {
        e.preventDefault();
        caretAtEnd();
        S.inline?.ed.ownerDocument.execCommand('insertText', false, e.key);
        return;
      }
      // 日本語入力：カーソルを出し、変換はその欄で続ける
      if (e.key === 'Process') return caretAtEnd();
    }
  }
  if ((e.key === 'Backspace' || e.key === 'Delete') && !mod && (S.sel || []).length && S.layer !== 'bg') {
    e.preventDefault();
    clearSelection();
    return;
  }
  if (e.key === 'Escape') {
    if (S.tool) return setTool(null);
    if ((S.sbSel || []).length) {
      S.sbSel = [];
      return applyView();
    }
    if (S.layer === 'bg' && !(S.sel || []).length) return exitBgEdit();
    select(null);
  }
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
const CLEAR_KEYS = ['image', 'image_padding', 'image_brightness', 'image_contrast', 'image_transparency', 'crop', 'fit', 'split', 'children', 'ratio', 'gap', 'grid', 'items', 'icon', 'icon_size', 'text_bg', 'from_layout'];
function clearSelection() {
  const one = S.selected ? findBox(S.selected) : null;
  if (one?.free) return removeFree(one); // 自由な位置の要素は、要素ごと消す
  // 自由な位置の要素だけをいくつも選んでいたら、まとめて消す（後ろの番号から消して、番号がずれないようにする）
  const frees = (S.sel || []).map(findBox).filter(Boolean);
  if (frees.length > 1 && frees.every((b) => b.free && b.src)) {
    const files = new Set();
    for (const b of [...frees].sort((a, c) => c.src.path[c.src.path.length - 1] - a.src.path[a.src.path.length - 1])) {
      S.files[b.src.file].doc.deleteIn(b.src.path);
      files.add(b.src.file);
    }
    setSel([]);
    return Promise.all([...files].map((f) => fileChanged(f))).then(() => status(`${frees.length} 個を消しました（⌘Z で戻せます）`));
  }
  const slide = curSlide();
  const leaves = [...new Set((S.sel || []).map(findBox).filter(Boolean).flatMap((b) => slide.boxes.filter((x) => isLeaf(x) && within(x, b))))];
  const targets = leaves.filter((b) => b.src && !(b.kind === 'text' && String(b.node?.text ?? '') === ''));
  if (!targets.length) return;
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
  const sel = S.sel;
  return Promise.all([...files].map((f) => fileChanged(f))).then(() => {
    setSel(sel.filter((p) => findBox(p)));
    applyView();
    renderProps();
    status(targets.length > 1 ? `${targets.length} 個のボックスを空にしました` : 'ボックスを空にしました');
  });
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
// 左の設定欄を畳む・開く（開いたときは既定で畳んである）
$('#btn-aside').onclick = () => {
  const a = $('aside');
  const c = a.classList.toggle('collapsed');
  $('#btn-aside').title = c ? '設定欄を開く' : '設定欄を畳む';
  $('#btn-aside').textContent = c ? '»' : '«';
  applyView();
};
$('#btn-save').onclick = save;
// 書き出す形式は、前回選んだものを覚えておく
$('#export-kind').value = localStorage.getItem('export-kind') || 'pptx';
$('#export-kind').onchange = () => localStorage.setItem('export-kind', $('#export-kind').value);
$('#btn-export').onclick = () => ({ pptx: exportPPTX, pdf: exportPDF, png: exportPNG })[$('#export-kind').value]?.();
$('#btn-split').onclick = openSplitGrid;
$('#btn-merge').onclick = () => mergeSelection();
// 「複製して追加」ボタン：自由な位置のテキストボックスを 1 つ選んでいるときは、グループ追加（子なら、グループ離脱）にする
function dupMode(one) {
  if (S.layer !== 'main') return null;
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
function syncDupBtn(one) {
  // テキストボックスを 2 つ以上選んでいるときだけ、「左端を合わせる」「上端を合わせる」を出す
  const sb = (S.sel || []).map(findBox).filter(Boolean);
  const canAlign = S.layer === 'main' && sb.length > 1 && sb.every(isFreeText);
  $('#btn-align-x').hidden = !canAlign;
  $('#btn-align-y').hidden = !canAlign;
  const b = $('#btn-dup');
  if (!b.dataset.label) {
    b.dataset.label = b.textContent;
    b.dataset.tip = b.title;
  }
  const m = dupMode(one);
  const ev = m === 'even' ? evenSel() : null;
  const evOn = !!(ev && evenAxes(ev.root).includes(ev.axis));
  b.classList.toggle('on', evOn);
  b.textContent = { make: 'グループにする', group: 'グループ追加', leave: 'グループ離脱', even: evOn ? '等間隔モード：オン' : '等間隔モード' }[m] || b.dataset.label;
  b.title = {
    even: evOn ? '押すと等間隔モードを外す' : '押すと、選んだ並びのボックスを、いまの間隔の平均にそろえる（親は動かさない）。そのあとは、子をドラッグすると、間隔をそろえたまま広げたり縮めたりする',
    group: '下・右・上・左の順に、空いている場所に、このテキストボックスの文字を写した子のテキストボックスを追加する（子は、このボックスの左上から上下左右の線の上だけを動く）',
    leave: 'このテキストボックスをグループから外し、ふつうのテキストボックスにする',
    make: '選んだテキストボックスを 1 つのグループにする（いちばん上のボックスが親になり、親を動かすと全部が動く）',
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
    return ev && toggleEven(ev.root, ev.axis);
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
$('#chk-outline').onchange = (e) => {
  S.outline = e.target.checked;
  renderPreview();
};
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
  el.title = 'いま動いているバージョン';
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
      el.title = '押すと読み込み直して最新にする（保存していない変更があれば、先に保存してください）';
      el.classList.add('old');
      // Chrome の読み込み直しは、ページ本体しか新しくせず、app.js などはキャッシュの古いものを使う。
      // このページが読み込んだ同じサイトのファイルを、キャッシュを使わずに取り直してから読み込み直す
      el.onclick = async () => {
        el.textContent = '最新を読み込んでいます…';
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
