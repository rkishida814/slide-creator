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
const natCache = new Map(); // key(中身+大きさ) → natural
const imgCache = new Map(); // key(中身+大きさ+余白) → { blob, url, w, h, layout }

/**
 * ボックスに置いたグラフをまとめて描く。
 * @param {Array<{src, text, doc, w, h, x, y}>} items  w,h は描く大きさ（graph-app の px）、x,y はボックスの位置（px）
 * @returns {{ res: Map<src, {blob, url, w, h, layout, want:{w,h}}>, errors: string[] }}
 *   描けないグラフがあっても、ほかのグラフは描く
 */
export async function renderGraphs(all, { onBusy, fixedPeers = [] } = {}) {
  // onBusy(鍵の一覧)：graph-app に描かせている（描き終わっていない）グラフの鍵（it.key）。終わったら空の一覧で呼ぶ
  const busy = new Set();
  const tell = () => onBusy && onBusy([...busy]);
  try {
    return await renderAll(all, busy, tell, fixedPeers);
  } finally {
    busy.clear();
    tell();
  }
}
async function renderAll(all, busy, tell, fixedPeers = []) {
  const errors = [];
  const fail = (it, err) => { it.error = true; errors.push(`${it.src.split('/').pop()}（${err.message || err}）`); };
  const keyOf = (it) => `${it.text}\u0000${Math.round(it.w)}x${Math.round(it.h)}`;
  for (const it of all) if (!natCache.has(keyOf(it))) busy.add(it.key ?? it.src);
  if (busy.size) tell();
  // 1. 余白の下限なしで描いたときの余白（natural）を聞く
  await Promise.all(all.map(async (it) => {
    const k = keyOf(it);
    try {
      if (!natCache.has(k)) {
        const r = await call(it.doc, { width: Math.round(it.w), height: Math.round(it.h), format: 'none' });
        if (r.issues?.some((i) => i.level === 'error')) throw new Error(r.issues.filter((i) => i.level === 'error').map((i) => i.msg).join(' / '));
        natCache.set(k, r.natural);
      }
      it.natural = natCache.get(k);
    } catch (err) {
      fail(it, err);
    }
  }));
  const items = all.filter((it) => !it.error);
  // 2. 端がそろうグラフどうしで、余白をいちばん広いものに合わせる（同じ組の固定済みグラフの余白も基準に含める）
  const EPS = 0.5; // px
  const pool = [...items, ...fixedPeers];
  // 縦軸・横軸は、手で動かした位置（it.axis[side]：図の端 edge から軸の線まで）があれば、その位置にする。
  // 図を画像の余白の中へ広げたグラフ（it.out[side]）は、広げた分だけ軸の線までの余白が増える（graph-axis.js）
  const outOf = (it, side) => it.out?.[side] ?? 0;
  const groupMax = (edge, side) => {
    const out = new Map();
    for (const it of items) {
      const e = edge(it);
      // 余白をそろえるのは、同じ組（it.group）の中で端が同じグラフどうしだけ
      const peers = pool.filter((o) => (o.group ?? o.slide) === (it.group ?? it.slide) && Math.abs(edge(o) - e) < EPS);
      out.set(it, outOf(it, side) + Math.max(...peers.map((o) => Math.max((o.natural?.[side] ?? 0) - outOf(o, side), o.axis?.[side] ?? -Infinity))));
    }
    return out;
  };
  const L = groupMax((it) => it.x + outOf(it, 'l'), 'l');
  const R = groupMax((it) => it.x + it.w, 'r');
  const T = groupMax((it) => it.y, 't');
  const B = groupMax((it) => it.y + it.h - outOf(it, 'b'), 'b');
  // プロットの高さ・幅を、ボックスに記録した値（plot_height・plot_width）に揃える。
  // 変えるのは軸の長さのみ：高さは上の余白 T のみ、幅は右の余白 R のみを増減する。
  // 下の余白 B（横軸ラベル側のスペース）や左の余白 L（縦軸ラベル側のスペース）、軸ラベルには一切波及させない。
  //   ・伸ばす側がボックスに入らないときは、入るところまで（ボックスいっぱい）にとどめ、足りない長さを返す
  //   ・縮める側で軸名が図の端からはみ出すときは、ラベルや反対側の余白には波及させず、切れない限界で止めて返す
  for (const it of items) {
    if (it.plotPx > 0) {
      const h = Math.round(it.h);
      const nt = it.natural?.t ?? 0;
      const half = it.natural?.yHalf ?? 0;
      const tgt = it.plotPx - nt; // 目指す、軸で囲まれた部分の高さ
      const b = B.get(it); // 下の余白は変更しない
      const tBase = Math.max(T.get(it), nt);
      const tSafe = Math.max(tBase, h - b - 20);
      const tLo = Math.min(tSafe, Math.max(tBase, half > 0 ? Math.ceil(2 * (half + 2) - h + b) : 0));
      const tHi = Math.min(tSafe, half > 0 ? Math.floor(h + b - 2 * (half + 2)) : tSafe);
      const tWant = h - b - tgt;
      const tCap = Math.max(tLo, tHi);
      const t = tWant < tLo ? tLo : tWant > tCap ? tCap : tWant;
      T.set(it, t);
      it.plotShort = tLo - tWant > 0.5 ? tLo - tWant : 0;
      it.plotTall = tWant - t > 0.5 ? tWant - t : 0;
    }
    if (it.plotWPx > 0) {
      const w = Math.round(it.w);
      const xHalf = it.natural?.xHalf ?? 0;
      const l = L.get(it); // 左の余白は変更しない
      const rBase = R.get(it);
      const rSafe = Math.max(rBase, w - l - 20);
      const rLo = Math.min(rSafe, Math.max(rBase, xHalf > 0 ? Math.ceil(2 * (xHalf + 2) - w + l) : 0));
      const rHi = Math.min(rSafe, xHalf > 0 ? Math.floor(w + l - 2 * (xHalf + 2)) : rSafe);
      const rWant = w - l - it.plotWPx;
      const rCap = Math.max(rLo, rHi);
      const r = rWant < rLo ? rLo : rWant > rCap ? rCap : rWant;
      R.set(it, r);
      it.plotWShort = rLo - rWant > 0.5 ? rLo - rWant : 0;
      it.plotWWide = rWant - r > 0.5 ? rWant - r : 0;
    }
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
      const r = await call(it.doc, { width: Math.round(it.w), height: Math.round(it.h), margins, format: 'png', pixelRatio: ratioOf(it) });
      const blob = dataURLToBlob(r.image);
      const img = await new Promise((ok, ng) => {
        const im = new Image();
        im.onload = () => ok(im);
        im.onerror = () => ng(new Error(`${it.src}: graph-app の画像を読めません`));
        im.src = URL.createObjectURL(blob);
      });
      imgCache.set(k, { blob, url: img.src, w: img.naturalWidth, h: img.naturalHeight, layout: r.layout });
    }
    res.set(it.key ?? it.src, {
      ...imgCache.get(k),
      want: { w: Math.round(it.w), h: Math.round(it.h) },
      plotShort: it.plotShort || 0,
      plotTall: it.plotTall || 0,
      plotWShort: it.plotWShort || 0,
      plotWWide: it.plotWWide || 0,
      natural: it.natural,
    });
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
    // 「ボックスいっぱいに合わせる」：「完了」と同じく保存し、プロットの高さ・幅の記録を消して、ボックスいっぱいに描く
    const fitBtn = dlg.querySelector('.ge-fitbox');
    fitBtn.disabled = !plotAligned;
    fitBtn.title = plotAligned
      ? 'プロットの高さ・幅を揃えた記録をやめ、ボックスいっぱいに描く（直したところも保存する）'
      : 'このグラフはプロットの高さ・幅を揃えていないので、もうボックスいっぱいに描いています';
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
