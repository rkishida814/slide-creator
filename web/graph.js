// グラフ（graph-app の graph.yaml）をボックスに置く。
// graph-app のグラフの画面を見えない iframe で開き、postMessage で「この大きさ・この余白で描いて」と頼む
// （graph-app の public/graph-fit.js が受ける）。返ってきた PNG を画像として貼る。
//
// 並べたグラフの軸をそろえるため：
//   ・どのグラフも同じ倍率で描く（graph-app の 1px をスライドの何 pt にするか＝graph_scale）。
//     ボックスの大きさ（cm）をその倍率で px に直した大きさちょうどで描かせ、縮めずに貼る。
//   ・同じ列（ボックスの左端が同じ）のグラフは、左の余白（図の端から縦軸の線まで）をいちばん広いものにそろえる。
//     右端・上端・下端が同じものも同じようにそろえる（右の軸・上の枠・横軸がそろう）。

const DEFAULT_ORIGIN = 'https://graph-app-zzta.onrender.com';
const CHART_PAGE = { scatter: 'scatter-plot', bar: 'bar-chart', box: 'box-plot', stacked: 'stacked-plot' };
const READY_TIMEOUT = 120000; // graph-app のサーバー（Render）は、しばらく使われないと止まり、次に開くと動き出すまで 1 分ほどかかる
const CALL_TIMEOUT = 60000;
// グラフの画像の解像度（スライド上の大きさで何 dpi になる画素数で描かせるか）。PNG の書き出し（app.js の PNG_DPI）と同じ。
// graph-app に倍率（pixelRatio）を渡して描かせる。渡さないと graph-app は画面の画素密度で描くので、
// 作業した人の画面（Retina か、拡大表示か）で、固定した画像や書き出しの画質が変わってしまう。
export const GRAPH_DPI = 300;
// graph-app の 1px がスライドで ptPerPx pt のとき、GRAPH_DPI になる倍率
const ratioOf = (it) => (it.ptPerPx > 0 ? Math.max(1, (it.ptPerPx / 72) * GRAPH_DPI) : undefined);

export const GRAPH_RE = /\.ya?ml$/i;
// グラフの YAML として扱うファイル（layout.yaml・テンプレート・取り込み用のレイアウトは除く）
export function isGraphSrc(src) {
  const s = String(src || '');
  return GRAPH_RE.test(s) && !/(^|\/)layout\.ya?ml$/i.test(s) && !/(^|\/)(templates|out)\//.test(s);
}

function graphOrigin() {
  const q = new URLSearchParams(location.search).get('graph_origin');
  return q ? q.replace(/\/$/, '') : DEFAULT_ORIGIN;
}

const frames = new Map(); // ページ名 → Promise<iframe>
const waiting = new Map(); // 頼んだ id → { ok, ng, timer }
let seq = 0;

window.addEventListener('message', (e) => {
  if (e.origin !== graphOrigin()) return;
  const m = e.data;
  if (!m || m.type !== 'graph-fit-result') return;
  const w = waiting.get(m.id);
  if (!w) return;
  waiting.delete(m.id);
  clearTimeout(w.timer);
  if (m.ok) w.ok(m);
  else w.ng(new Error(m.error || 'グラフを描けませんでした'));
});

function frameFor(page) {
  if (frames.has(page)) return frames.get(page);
  const p = new Promise((ok, ng) => {
    const f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;left:-10000px;top:0;width:1400px;height:1000px;border:0;visibility:hidden';
    f.setAttribute('aria-hidden', 'true');
    const timer = setTimeout(() => {
      window.removeEventListener('message', onReady);
      frames.delete(page);
      f.remove();
      ng(new Error('graph-app に接続できません（時間切れ）。しばらくしてからもう一度開いてください'));
    }, READY_TIMEOUT);
    const onReady = (e) => {
      if (e.origin !== graphOrigin() || e.source !== f.contentWindow) return;
      if (e.data?.type !== 'graph-fit-ready') return;
      window.removeEventListener('message', onReady);
      clearTimeout(timer);
      // 起動時の非同期の初期化（パレット・プリセットの読込）を少し待つ
      setTimeout(() => ok(f), 300);
    };
    window.addEventListener('message', onReady);
    f.src = `${graphOrigin()}/${page}.html?embed=1`;
    document.body.appendChild(f);
  });
  frames.set(page, p);
  return p;
}

// 1 つのグラフを graph-app に描かせる。opts: { width, height, margins, format }
// 同じ画面は 1 つの図を描き終えるまで次を頼まない（画面の状態を書き換えながら描くため）
const queues = new Map(); // ページ名 → 前の依頼の Promise
function call(doc, opts) {
  const page = CHART_PAGE[doc?.chart];
  if (!page) return Promise.reject(new Error(`chart が分かりません（${doc?.chart}）。scatter / bar / box / stacked のどれか`));
  const prev = queues.get(page) || Promise.resolve();
  const next = prev.catch(() => {}).then(() => callNow(page, doc, opts));
  queues.set(page, next);
  return next;
}
async function callNow(page, doc, opts) {
  const f = await frameFor(page);
  const id = ++seq;
  return new Promise((ok, ng) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      ng(new Error('graph-app の応答がありません（時間切れ）'));
    }, CALL_TIMEOUT);
    waiting.set(id, { ok, ng, timer });
    f.contentWindow.postMessage({ type: 'graph-fit', id, doc, opts }, graphOrigin());
  });
}

function dataURLToBlob(u) {
  const [head, b64] = u.split(',');
  const mime = head.match(/data:([^;]+)/)?.[1] || 'image/png';
  const bin = atob(b64);
  const a = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return new Blob([a], { type: mime });
}

// 描いた結果の控え：同じ中身・同じ大きさ・同じ余白なら描き直さない
const natCache = new Map(); // key(中身+大きさ+プロットの高さの指定の有無) → natural
const imgCache = new Map(); // key(中身+大きさ+余白) → { blob, url, w, h, layout }

/**
 * ボックスに置いたグラフをまとめて描く。
 * @param {Array<{src, text, doc, w, h, x, y}>} items  w,h は描く大きさ（graph-app の px）、x,y はボックスの位置（px）
 * @returns {{ res: Map<src, {blob, url, w, h, layout, want:{w,h}}>, errors: string[] }}
 *   描けないグラフがあっても、ほかのグラフは描く
 */
export async function renderGraphs(all, { onBusy } = {}) {
  // onBusy(鍵の一覧)：graph-app に描かせている（描き終わっていない）グラフの鍵（it.key）。終わったら空の一覧で呼ぶ
  const busy = new Set();
  const tell = () => onBusy && onBusy([...busy]);
  try {
    return await renderAll(all, busy, tell);
  } finally {
    busy.clear();
    tell();
  }
}
async function renderAll(all, busy, tell) {
  const errors = [];
  const fail = (it, err) => { it.error = true; errors.push(`${it.src.split('/').pop()}（${err.message || err}）`); };
  // keepPlot：ボックスにプロットの高さを記録した（「プロットの高さを揃える」を押した）グラフだけ、graph-app に、
  // 縦軸名のためにプロットを縮めずに描かせる。押していないグラフは、graph-app のふだんの描き方のまま
  const keepOf = (it) => it.plotPx > 0;
  const keyOf = (it, keep = keepOf(it)) => `${it.text}\u0000${Math.round(it.w)}x${Math.round(it.h)}\u0000${keep ? 'keep' : ''}`;
  for (const it of all) if (!natCache.has(keyOf(it))) busy.add(it.key ?? it.src);
  if (busy.size) tell();
  // 1. 余白の下限なしで描いたときの余白（natural）を聞く
  await Promise.all(all.map(async (it) => {
    const k = keyOf(it);
    try {
      if (!natCache.has(k)) {
        const r = await call(it.doc, { width: Math.round(it.w), height: Math.round(it.h), format: 'none', keepPlot: keepOf(it) });
        if (r.issues?.some((i) => i.level === 'error')) throw new Error(r.issues.filter((i) => i.level === 'error').map((i) => i.msg).join(' / '));
        natCache.set(k, r.natural);
      }
      it.natural = natCache.get(k);
      // 押していないグラフは、押したあとに描くときの余白（naturalKeep）も聞いておく（揃えるときに、入る長さを見積もるため。描き方は変えない）
      const kk = keyOf(it, true);
      if (!keepOf(it) && !natCache.has(kk)) {
        const r = await call(it.doc, { width: Math.round(it.w), height: Math.round(it.h), format: 'none', keepPlot: true });
        natCache.set(kk, r.natural);
      }
      it.naturalKeep = natCache.get(kk);
    } catch (err) {
      fail(it, err);
    }
  }));
  const items = all.filter((it) => !it.error);
  // 2. 端がそろうグラフどうしで、余白をいちばん広いものに合わせる
  const EPS = 0.5; // px
  const groupMax = (edge, side) => {
    const out = new Map();
    for (const it of items) {
      const e = edge(it);
      // 余白をそろえるのは、同じ組（it.group）の中で端が同じグラフどうしだけ
      const peers = items.filter((o) => (o.group ?? o.slide) === (it.group ?? it.slide) && Math.abs(edge(o) - e) < EPS);
      out.set(it, Math.max(...peers.map((o) => o.natural?.[side] ?? 0)));
    }
    return out;
  };
  const L = groupMax((it) => it.x, 'l');
  const R = groupMax((it) => it.x + it.w, 'r');
  const T = groupMax((it) => it.y, 't');
  const B = groupMax((it) => it.y + it.h, 'b');
  // プロット（軸で囲まれた部分）の高さを、ボックスに記録した値（plot_height。「プロットの高さを揃える」ボタンで書く）にする。
  // 上の余白を変えて合わせる。上の余白は、目盛の数値・有意差の線などが入る分より狭くはできないので、
  // ボックスが低くて入りきらないときは、入るところまでにして、足りない長さ（px）を返す
  // 記録した高さは、有意差の記号などを含めた高さ（記号などの分＝natural.t ＋ プロット）。上の余白を、その高さが記録した値になるように広げる
  // 縦軸名はプロットの縦の真ん中に置く（graph-app）。縦軸名が図の上端・下端からはみ出さないように、プロットの上下の余白を決める。
  //   ・プロットの高さは、記録した値を目指す。ボックスに入らなければ、入るところまで（ボックスいっぱい）にとどめる
  //   ・縦軸名がプロットより長いときは、プロットの上下に余白を設けて、縦軸名が図に収まる位置・高さにする
  //   ・下の余白はできるだけ狭く（横軸の位置を、ほかのグラフとそろえたままにするため）
  // 図の高さ h、上の余白 T、下の余白 B（軸で囲まれた部分の上端・下端まで）、プロット ph = h - T - B。
  // 縦軸名（長さの半分 half）が収まる条件：|T - B| ≦ slack（slack = h - 2(half + 2)）
  for (const it of items) {
    if (!(it.plotPx > 0)) continue;
    const h = Math.round(it.h);
    const nt = it.natural?.t ?? 0;
    const half = it.natural?.yHalf ?? 0;
    const tgt = it.plotPx - nt; // 目指す、軸で囲まれた部分の高さ
    const tMin = Math.max(T.get(it), nt);
    const bMin = B.get(it);
    let t, b;
    if (half > 0) {
      const slack = Math.max(0, h - 2 * (half + 2));
      // 上下の余白の合計 M（＝h - ph）の下限。小さいほどプロットが高い
      const M = Math.max(h - tgt, tMin + bMin, 2 * bMin - slack, 2 * tMin - slack);
      b = Math.max(bMin, (M - slack) / 2);
      t = M - b;
    } else {
      b = bMin;
      t = Math.max(tMin, h - b - tgt);
    }
    T.set(it, t);
    B.set(it, b);
    const ph = h - t - b;
    it.plotShort = tgt - ph > 0.5 ? tgt - ph : 0;
  }
  // 3. その余白で描く（描き直しが要るものを、描いている印に加える）
  const marginsOf = (it) => ({ l: L.get(it), r: R.get(it), t: T.get(it), b: B.get(it) });
  const n0 = busy.size;
  for (const it of items) if (!imgCache.has(`${keyOf(it)}\u0000${JSON.stringify(marginsOf(it))}\u0000${ratioOf(it) ?? ''}`)) busy.add(it.key ?? it.src);
  for (const it of all) if (it.error) busy.delete(it.key ?? it.src);
  if (busy.size !== n0) tell();
  const res = new Map();
  await Promise.all(items.map(async (it) => {
    const margins = marginsOf(it);
    const k = `${keyOf(it)}\u0000${JSON.stringify(margins)}\u0000${ratioOf(it) ?? ''}`;
    try {
    if (!imgCache.has(k)) {
      const r = await call(it.doc, { width: Math.round(it.w), height: Math.round(it.h), margins, format: 'png', pixelRatio: ratioOf(it), keepPlot: keepOf(it) });
      const blob = dataURLToBlob(r.image);
      const img = await new Promise((ok, ng) => {
        const im = new Image();
        im.onload = () => ok(im);
        im.onerror = () => ng(new Error(`${it.src}: graph-app の画像を読めません`));
        im.src = URL.createObjectURL(blob);
      });
      imgCache.set(k, { blob, url: img.src, w: img.naturalWidth, h: img.naturalHeight, layout: r.layout });
    }
    res.set(it.key ?? it.src, { ...imgCache.get(k), want: { w: Math.round(it.w), h: Math.round(it.h) }, plotShort: it.plotShort || 0, natural: it.natural, naturalKeep: it.naturalKeep });
    } catch (err) {
      fail(it, err);
    }
  }));
  return { res, errors };
}

// ---- 編集：graph-app の画面そのものを大きなダイアログに開き、ふつうに直してもらう。
// 「完了」で、いまの状態を graph.yaml の文字にして返す（{ yaml, doc }）。「やめる」なら null
// plotAligned：ボックスにプロットの高さの記録（plot_height。「プロットの高さを揃える」で書いたもの）があるか
export function editGraph(doc, { width, height, ptPerPx, title, shareLabel, fixed = false, plotAligned = false } = {}) {
  const page = CHART_PAGE[doc?.chart];
  if (!page) return Promise.reject(new Error(`chart が分かりません（${doc?.chart}）`));
  return new Promise((resolve, reject) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'graph-edit';
    dlg.innerHTML = `<div class="ge-head"><b>グラフを編集</b><span class="ge-title"></span><span class="ge-msg">graph-app を開いています…（しばらく使っていなかったときは、サーバーが動き出すまで 1 分ほどかかります）</span><button type="button" class="ge-crop" title="編集をやめて（直したところは保存しない）、トリミングの画面を開く">トリミングに切り替え</button><button type="button" class="ge-fitbox">ボックスいっぱいに合わせる</button><button type="button" class="ge-cancel">やめる</button><button type="button" class="ge-ok primary" disabled>完了（YAML に保存）</button></div><div class="ge-opts"><label class="ge-share" hidden><input type="checkbox" checked> <span></span></label><label class="ge-fix" title="入れておくと、「完了（YAML に保存）」を押したとき、直した内容で描いた図を PNG に保存し、スライドではその PNG を使う（graph-app で描き直さないので、すぐ表示される）"><input type="checkbox"> 図として固定</label></div><iframe class="ge-frame"></iframe>`;
    dlg.querySelector('.ge-title').textContent = title || '';
    const fixChk = dlg.querySelector('.ge-fix input');
    fixChk.checked = !!fixed;
    const share = dlg.querySelector('.ge-share');
    if (shareLabel) {
      share.hidden = false;
      share.querySelector('span').textContent = shareLabel;
    }
    const fr = dlg.querySelector('iframe');
    const msg = dlg.querySelector('.ge-msg');
    const ok = dlg.querySelector('.ge-ok');
    document.body.append(dlg);
    let done = false;
    const finish = (v, err) => {
      if (done) return;
      done = true;
      window.removeEventListener('message', onMsg);
      dlg.close();
      dlg.remove();
      err ? reject(err) : resolve(v);
    };
    const pending = new Map();
    const ask = (m) => new Promise((ok2, ng) => {
      const id = ++seq;
      pending.set(id, { ok2, ng });
      fr.contentWindow.postMessage({ ...m, id }, graphOrigin());
    });
    const onMsg = async (e) => {
      if (e.origin !== graphOrigin() || e.source !== fr.contentWindow) return;
      const m = e.data || {};
      if (m.type === 'graph-fit-ready') {
        try {
          // 起動時の非同期の初期化（パレット・プリセットの読込）を少し待ってから流し込む
          await new Promise((r) => setTimeout(r, 300));
          const r = await ask({ type: 'graph-edit-load', doc, opts: { width, height, ptPerPx } });
          const errs = (r.issues || []).filter((i) => i.level === 'error');
          if (errs.length) throw new Error(errs.map((i) => i.msg).join(' / '));
          msg.textContent = '図の要素をクリックすると、右の欄で直せます';
          ok.disabled = false;
        } catch (err) {
          finish(null, err);
        }
        return;
      }
      if (m.type === 'graph-edit-result' && pending.has(m.id)) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        m.ok ? p.ok2(m) : p.ng(new Error(m.error || 'graph-app でエラーが起きました'));
      }
    };
    window.addEventListener('message', onMsg);
    dlg.querySelector('.ge-cancel').onclick = () => finish(null);
    dlg.querySelector('.ge-crop').onclick = () => finish({ switchTo: 'crop' });
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      if (confirm('編集をやめますか？（直したところは保存しません）')) finish(null);
    });
    // 「ボックスいっぱいに合わせる」：「完了」と同じく保存し、プロットの高さの記録を消して、ボックスいっぱいに描く
    const fitBtn = dlg.querySelector('.ge-fitbox');
    fitBtn.disabled = !plotAligned;
    fitBtn.title = plotAligned
      ? '「プロットの高さを揃える」で揃えたプロットの高さをやめ、ボックスいっぱいに描く（直したところも保存する）'
      : 'このグラフは「プロットの高さを揃える」で揃えていないので、もうボックスいっぱいに描いています';
    const save = async (fitBox) => {
      ok.disabled = true;
      fitBtn.disabled = true;
      msg.textContent = '保存しています…';
      try {
        const r = await ask({ type: 'graph-edit-capture' });
        finish({ yaml: r.yaml, doc: r.doc, share: !!shareLabel && share.querySelector('input').checked, fix: fixChk.checked, fitBox });
      } catch (err) {
        ok.disabled = false;
        fitBtn.disabled = !plotAligned;
        msg.textContent = `保存できません：${err.message}`;
      }
    };
    ok.onclick = () => save(false);
    fitBtn.onclick = () => save(true);
    fr.src = `${graphOrigin()}/${page}.html?embed=1`;
    dlg.showModal();
  });
}
