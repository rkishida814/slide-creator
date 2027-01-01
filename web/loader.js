// プロジェクト読み込み・画像/HEIC/グラフ準備・再構築
import { resolveDoc } from '../src/core/resolve.js';
import { layoutDoc } from '../src/core/layout.js';
import { toUnit, convert, isBgTree, imagePadding, parseBox, graphOut } from '../src/core/units.js';
import { isGraphSrc, renderGraphs } from './graph.js';
import { parse, YAML, registerFrames } from './edit.js';
import { tiffToPng } from './tiff.js';
import { S, status, $, IMAGE_RE, HEIC_RE, h, CONV_RE, LAYOUT_ENV, fixedMatches, graphKey, realSlide, findBox } from './state.js';
import { setSel, isLeaf, renderSlideTabs, renderPreview } from './preview.js';
import { pushHistory, round2 } from './history-split.js';
import { pct, graphFigWidth, renderProps } from './props.js';
import { syncSupport } from './inline-support.js';
import { refreshAutoBlocks } from './layers-export.js';
import { loadPrefs } from './editor-prefs.js';
import { collectCuts, prepareCut, pruneCuts } from './cutout.js';

// ---------------------------------------------------------------- 読み込み

export async function openSource(source) {
  if (anyDirty() && !confirm('未保存の変更があります。破棄して開きますか？')) return;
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
    loadPrefs(source);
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
    $('#project-name').textContent = source.name + (source.memory ? '（未保存）' : source.writable ? '' : '（サンプル）');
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
export function showLoad(frac, detail, label = '読み込み中') {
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

export function anyDirty() {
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
  (node.objects || []).forEach((c) => collectImages(c, out));
}

export async function loadImage(src) {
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
    S.imageErrors.set(src, e?.name === 'NotFoundError' ? 'フォルダにありません' : e?.message || 'ブラウザ非対応の形式、または破損したファイルです');
  }
}

// グラフ（graph-app の YAML）を、置いたボックスの大きさで graph-app に描かせる。
// 倍率 graph_scale（graph-app の 1px をスライドの何 pt にするか。既定 0.25＝目盛の文字 24px が 6pt）は、どのグラフも同じ。
// 同じ列・行に並ぶグラフは、軸の線までの余白をそろえて描かせる（graph.js）
export let graphJob = null;
// 描き直しを待っているグラフ（ボックスの path → 待っている仕事の番号）。前のグラフを描いている間は順番待ちになるので、頼んだ時点で印を付ける
const graphWait = new Map();
let graphJobNo = 0;
// グラフの絵を決める、ボックス側の値。これが描いたときと違えば、描き直しが要る
const drawSig = (c, n) => JSON.stringify([c.w.toFixed(3), c.h.toFixed(3), n.graph_axis ?? null, n.plot_height ?? null, n.plot_width ?? null, n.graph_group ?? null]);
function markWaiting(resolved, no) {
  const lay = layoutDoc(resolved, LAYOUT_ENV);
  const need = new Set();
  for (const sl of lay.slides) {
    for (const e of sl.elements) {
      if ((e.type !== 'image' && e.type !== 'missing') || !isGraphSrc(e.src)) continue;
      const n = sl.boxes.find((b) => b.path === e.path)?.node || {};
      if (n.graph_fixed && fixedMatches(String(n.graph_fixed), e.src)) continue;
      const r = S.graphs.get(e.key || graphKey(e.src, e.path));
      if (!r || r.fixed || r.drawn !== drawSig(e.cell || e.rect, n)) need.add(e.path);
    }
  }
  for (const p of [...graphWait.keys()]) if (!need.has(p)) graphWait.delete(p);
  for (const p of need) graphWait.set(p, no);
  markGraphBusy();
}
// 描いている途中か、描く順番を待っているグラフか
export const isGraphBusy = (path) => !!S.graphBusy?.has(path) || graphWait.has(path);
function prepareGraphs(resolved) {
  const no = ++graphJobNo;
  markWaiting(resolved, no);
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
        // 手で動かした軸の位置（graph_axis）と、そのために図を画像の余白の中へ広げた長さ
        const ax = gnode.graph_axis || {};
        const axis = { l: ax.left != null ? toUnit(ax.left, lay.unit) : null, b: ax.bottom != null ? toUnit(ax.bottom, lay.unit) : null };
        const out = graphOut(gnode, parseBox(imagePadding(gnode), lay.unit), lay.unit);
        const entry = { drawn: drawSig(e.cell || e.rect, gnode), axisCm: axis, outCm: out, src: e.src, path: e.path, key: e.key || graphKey(e.src, e.path), slide: sl.id, c: e.cell || e.rect, align: e.align, valign: e.valign, groupName, fixedName, fixedMargins, plotH: gnode.plot_height != null ? toUnit(gnode.plot_height, lay.unit) : null, plotW: gnode.plot_width != null ? toUnit(gnode.plot_width, lay.unit) : null };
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
        errs.push(it.fixedName ? `${it.fixedName}（固定したグラフの画像も YAML も読み込めません）` : `${it.src}（フォルダにありません）`);
        return;
      }
      let doc = null;
      try {
        doc = YAML.parse(text);
      } catch {
        errs.push(it.fixedName ? `${it.fixedName}（固定したグラフの画像も YAML も読み込めません）` : `${it.src}（YAML として読み込めません）`);
        return;
      }
      if (it.fixedName) errs.push(`${it.fixedName}（固定したグラフの画像を読み込めません。graph-app で描画します）`);
      items.push({ ...it, text, doc });
    }));
    // 固定済みのグラフのうち、軸の位置が分かるもの（固定したときの余白か、手で動かした位置の記録があるもの）
    const fixedRefs = fixedEntries.filter((it) => (it.fixedMargins || it.axisCm.l != null || it.axisCm.b != null) && !fallbackEntries.includes(it));
    const groupOf = graphGroups([...items, ...fixedRefs], pt);
    for (const it of [...items, ...fixedRefs]) it.group = groupOf.get(it);
    // 軸をドラッグで動かすとき（graph-axis.js）に、同じ線にそろうグラフを探すための控え：組と、画像の領域の左端・下端。
    // 固定したグラフは、軸の位置の記録が無いものも含める
    const everyone = [...items, ...fixedEntries.filter((it) => !fallbackEntries.includes(it))];
    const axisGroup = graphGroups(everyone, pt);
    S.graphAxisOf = new Map(everyone.map((it) => [it.path, { group: axisGroup.get(it), l: it.c.x + it.outCm.l, b: it.c.y + it.c.h - it.outCm.b }]));
    if (!items.length) {
      S.graphGroupOf = new Map();
      S.graphMsg = errs.length ? `グラフを描画できません：${errs.slice(0, 2).join('、')}` : '';
      return errs.length > 0 || JSON.stringify([...S.graphs].map(([k, v]) => [k, v.url])) !== before;
    }
    // そろえる組（ボックスの graph_group）。組の中だけで、倍率（文字・線の大きさ）と軸の位置をそろえる。
    //   書いていない … 自動：同じスライドで、ボックスの端（左・右・上・下）が同じグラフどうしを 1 つの組にする（つながったものも同じ組）
    //   none       … そろえない（このグラフだけの倍率で描く）
    //   ほかの名前 … 同じ名前のグラフどうしで 1 つの組
    // 固定済みグラフ（余白記録あり）も同じ組に含め、未固定グラフの軸位置合わせの基準として参照する（固定済み自体は描き直さない）
    const axisPx = (it, sc) => ({
      axis: { l: it.axisCm.l != null ? pt(it.axisCm.l) / sc : null, b: it.axisCm.b != null ? pt(it.axisCm.b) / sc : null },
      out: { l: pt(it.outCm.l) / sc, b: pt(it.outCm.b) / sc },
    });
    // 倍率（graph-app の 1px をスライドの何 pt にするか）：グラフの幅が、YAML の図の幅（fig-width）の px になるようにする。
    // こうすると、graph-app の数値（文字の大きさ・線の太さ・マーカーの大きさ）は、graph-app で 1 枚の画像にしたときと同じ意味になる。
    // 高さはボックスの形に合わせる。組の中では文字・線の大きさをそろえるため、倍率を 1 つにする（組の中の倍率の真ん中の値）
    const ks = new Map();
    for (const it of items) {
      const fw = graphFigWidth(it.doc);
      if (!ks.has(it.group)) ks.set(it.group, []);
      ks.get(it.group).push(pt(it.c.w - it.outCm.l) / fw); // 図を余白へ広げても、文字の大きさは変えない
    }
    const scales = new Map();
    for (const [g, arr] of ks) {
      const a = [...arr].sort((x, y) => x - y);
      scales.set(g, a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2);
    }
    for (const it of items) {
      const sc = fixedScale || scales.get(it.group);
      Object.assign(it, { x: pt(it.c.x) / sc, y: pt(it.c.y) / sc, w: pt(it.c.w) / sc, h: pt(it.c.h) / sc, ptPerPx: sc });
      Object.assign(it, axisPx(it, sc));
      if (it.plotH > 0) it.plotPx = pt(it.plotH) / sc; // 記録したプロットの高さ（graph-app の px）
      if (it.plotW > 0) it.plotWPx = pt(it.plotW) / sc; // 記録したプロットの幅（graph-app の px）
    }
    const fixedPeers = [];
    for (const it of fixedRefs) {
      const sc = fixedScale || scales.get(it.group);
      if (!(sc > 0)) continue;
      const [l, r, t, b] = it.fixedMargins || [0, 0, 0, 0];
      fixedPeers.push({
        group: it.group,
        slide: it.slide,
        x: pt(it.c.x) / sc,
        y: pt(it.c.y) / sc,
        w: pt(it.c.w) / sc,
        h: pt(it.c.h) / sc,
        ...axisPx(it, sc),
        // 手で動かした位置があれば、固定した絵の軸ではなく、その位置を基準にする
        natural: { l: it.axisCm.l != null ? 0 : pt(l) / sc, r: pt(r) / sc, t: pt(t) / sc, b: it.axisCm.b != null ? 0 : pt(b) / sc },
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
          S.imageErrors.set(k, 'グラフを描画できませんでした');
          continue;
        }
        S.graphs.set(k, { ...r, ptPerPx: it.ptPerPx, drawn: it.drawn });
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
    S.graphMsg = errs.length ? `グラフを描画できません：${errs.slice(0, 2).join('、')}`
      : shortPlot.length ? `プロットをボックスに収まるサイズに制限しました（ボックスサイズは固定のため）。不足分：${shortPlot.join('、')}`
      : limitPlot.length ? `軸ラベルが図の端で切れない範囲に制限しました（軸ラベルの位置と余白は固定のため）。不足分：${limitPlot.join('、')}`
      : tall.length ? `縦軸名がプロットより長いため、縮小したグラフがあります（軸が揃わない場合があります）：${tall.join('、')}` : '';
    return errs.length > 0 || JSON.stringify([...S.graphs].map(([k, v]) => [k, v.url])) !== before;
  };
  // 描いている途中に頼まれたら、終わってからもう一度だけ描く
  graphJob = (graphJob || Promise.resolve()).catch(() => {}).then(run).finally(() => {
    for (const [p, n] of [...graphWait]) if (n <= no) graphWait.delete(p);
    markGraphBusy();
  });
  return graphJob;
}

// 描いている途中のグラフ（S.graphBusy）と、描く順番を待っているグラフ（graphWait）のボックスに、動く点線の枠を付ける。プレビューを描き直したときも付け直す
export function markGraphBusy() {
  const doc = $('#frame')?.contentDocument;
  if (!doc) return;
  for (const el of doc.querySelectorAll('[data-path].img, [data-path].missing')) el.classList.toggle('graph-busy', isGraphBusy(el.dataset.path));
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
  const edges = (it) => [it.c.x + it.outCm.l, it.c.x + it.c.w, it.c.y, it.c.y + it.c.h - it.outCm.b];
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

export async function rebuild() {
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
    // 背景を消した画像を作る（同じ画像・同じ印のものは作り直さない）
    const cuts = [];
    (resolved.slides || []).forEach((s) => {
      collectCuts(s.root, cuts);
      (s.free || []).forEach((f) => collectCuts(f, cuts));
    });
    const cutKeys = new Set();
    for (const [src, marks] of cuts) if (!isGraphSrc(src)) cutKeys.add(await prepareCut(src, marks));
    pruneCuts(cutKeys);
    // グラフ（graph-app の YAML）：ボックスの大きさを測ってから graph-app に描かせる。
    // すべて「図として固定」済みなら外部サーバーを待たないため、読み込み完了まで待ってから 1 回で表示する（400ms で仮表示しない）
    const hasUnfixedGraph = (node) => {
      if (!node || typeof node !== 'object') return false;
      if (node.image != null && isGraphSrc(node.image) && !(node.graph_fixed && fixedMatches(String(node.graph_fixed), node.image))) return true;
      return (node.children || []).some(hasUnfixedGraph) || (node.items || []).some(hasUnfixedGraph) || (node.objects || []).some(hasUnfixedGraph);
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
          notice = { msg: 'グラフを描画中…（graph-app をしばらく使用していない場合、サーバーの起動に 1 分ほどかかります）', err: false };
          job.then((changed) => changed && rebuild());
        }
      }
    }
    // 使っている画像のうち読めないものがあれば、名前と理由を知らせる（同じ知らせは繰り返さない）
    const bad = [...srcs].filter((x) => !isGraphSrc(x) && S.imageSizes.get(x) === null).map((x) => `${x.split('/').pop()}（${S.imageErrors.get(x) || '原因不明'}）`);
    const msg = (bad.length ? `読み込めない画像があります：${bad.slice(0, 3).join('、')}${bad.length > 3 ? ` 他 ${bad.length - 3} 枚` : ''}` : '') || S.graphMsg;
    if (msg && msg !== S.lastImageMsg) notice = { msg, err: true };
    S.lastImageMsg = msg;
    // 選択肢には、フォルダの画像に加えて layout.yaml で使っている画像も入れる（Web 上のフォルダは一覧できないため）
    for (const x of srcs) if (!S.assets.includes(x)) S.assets.push(x);
    S.layout = layoutDoc(resolved, LAYOUT_ENV);
    registerFrames(S.layout);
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
export function heicBlob(path) {
  if (!S.heicJpegs.has(path)) {
    // 変えている途中の表示は出さない（画像を開くたびにファイル名が次々に出て、何の表示か分からないため）
    const p = S.source.readBlob(path).then(HEIC_RE.test(path) ? heicToJpeg : tiffToPng);
    p.catch(() => S.heicJpegs.delete(path));
    S.heicJpegs.set(path, p);
  }
  return S.heicJpegs.get(path);
}

