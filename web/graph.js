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
const READY_TIMEOUT = 120000; // graph-app のサーバーが眠っていると起きるまで 1 分ほどかかる
const CALL_TIMEOUT = 60000;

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
export async function renderGraphs(all) {
  const errors = [];
  const fail = (it, err) => { it.error = true; errors.push(`${it.src.split('/').pop()}（${err.message || err}）`); };
  const keyOf = (it) => `${it.text}\u0000${Math.round(it.w)}x${Math.round(it.h)}`;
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
  // 3. その余白で描く
  const res = new Map();
  await Promise.all(items.map(async (it) => {
    const margins = { l: L.get(it), r: R.get(it), t: T.get(it), b: B.get(it) };
    const k = `${keyOf(it)}\u0000${JSON.stringify(margins)}`;
    try {
    if (!imgCache.has(k)) {
      const r = await call(it.doc, { width: Math.round(it.w), height: Math.round(it.h), margins, format: 'png' });
      const blob = dataURLToBlob(r.image);
      const img = await new Promise((ok, ng) => {
        const im = new Image();
        im.onload = () => ok(im);
        im.onerror = () => ng(new Error(`${it.src}: graph-app の画像を読めません`));
        im.src = URL.createObjectURL(blob);
      });
      imgCache.set(k, { blob, url: img.src, w: img.naturalWidth, h: img.naturalHeight, layout: r.layout });
    }
    res.set(it.key ?? it.src, { ...imgCache.get(k), want: { w: Math.round(it.w), h: Math.round(it.h) } });
    } catch (err) {
      fail(it, err);
    }
  }));
  return { res, errors };
}
