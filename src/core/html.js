// 配置結果 → HTML。PDF/PNG 出力（Chrome）とブラウザ版の表示で共用する。
import { richToHTML, paragraphs, bulletType, paraSpaceOf, glowShadowCSS, glowFilterCSS } from './richtext.js';
import { gradCSS, parseGrad, solidOf, svgFill, svgLine, svgRing } from './gradient.js';
import { lineGeom, segsPath, dashArray } from './linegeom.js';
import { lumMap } from './units.js';
// 長さはキャンバスの単位をそのまま CSS の単位として使う（cm, mm, in, pt, px）。

// フォントは、英数字（英語）用と日本語用を別々に選ぶ（font.family と font.family_ja）。
// 日本語の字（かな・漢字・全角の記号）は日本語用、それ以外は英語用のフォントで書く。PPTX でも同じに分ける
export const DEFAULT_FONT = 'Helvetica';
export const DEFAULT_FONT_JA = 'BIZ UDPゴシック';
export const JA_FONTS = ['BIZ UDPゴシック', 'BIZ UDゴシック', 'ヒラギノ角ゴシック', 'Noto Sans JP', 'メイリオ'];
// 英語用には、日本語のフォントも選べる（Helvetica・Arial・Times New Roman は英語用だけ）
export const FONTS = [...JA_FONTS, 'Helvetica', 'Arial', 'Times New Roman'];
// css：ブラウザで使う名前、pptx：PowerPoint に書く名前、web：手元に無いとき Google Fonts から読み込む名前
const FONT_DEF = {
  // PowerPoint に書く名前は英語の名前にする（Mac で Google Fonts から入れたものも、Windows に入っているものも、この名前で見つかる）
  'BIZ UDゴシック': { css: `'BIZ UDGothic', 'BIZ UDゴシック'`, pptx: 'BIZ UDGothic', web: 'BIZ+UDGothic' },
  // 仮名などの幅を字ごとに変えたもの。BIZ UDゴシックとは別のフォントで、片方だけ入っている PC もある
  'BIZ UDPゴシック': { css: `'BIZ UDPGothic', 'BIZ UDPゴシック'`, pptx: 'BIZ UDPGothic', web: 'BIZ+UDPGothic' },
  'ヒラギノ角ゴシック': { css: `'Hiragino Sans', 'Hiragino Kaku Gothic ProN'`, pptx: 'Hiragino Sans' },
  'Noto Sans JP': { css: `'Noto Sans JP'`, pptx: 'Noto Sans JP', web: 'Noto+Sans+JP' },
  'メイリオ': { css: `'Meiryo', 'メイリオ'`, pptx: 'Meiryo' },
};
const cssName = (name) => FONT_DEF[name]?.css || `'${String(name).replace(/['"<>;]/g, '')}'`;
export const pptxFontName = (name) => FONT_DEF[name]?.pptx || String(name);
// 日本語の字（かな・漢字・全角の記号など）
export const JA_CHARS = /[\u2E80-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]+/g;
const jaSpans = (html) => html.split(/(<[^>]*>)/).map((part) => (part.startsWith('<') ? part : part.replace(JA_CHARS, (m) => `<span class="j">${m}</span>`))).join('');

export function color(c, fallback = '#000000') {
  if (!c) return fallback;
  const s = String(solidOf(c)); // グラデーションを使えない所では、始点の色
  return /^[0-9a-fA-F]{6}$/.test(s) ? `#${s}` : s;
}

// 文字の書式の CSS [[項目, 値], …]
export function textCSS(f, lineHeight) {
  const ja = `${cssName(f.family_ja || DEFAULT_FONT_JA)}, 'Hiragino Sans', sans-serif`;
  return [
    ['font-family', `${cssName(f.family || DEFAULT_FONT)}, ${ja}`],
    ['--ja', ja],
    ['font-size', `${f.size}pt`],
    ['font-weight', String(f.bold ? 700 : 400)],
    ['font-style', f.italic ? 'italic' : 'normal'],
    // グラデーション（--g）は、文字の形で背景を抜いて描く（renderHTML の CSS）
    ...(parseGrad(f.color) ? [['color', 'transparent'], ['--g', gradCSS(f.color, 'text')], ['--g0', solidOf(f.color)]] : [['color', color(f.color, '#000000')]]),
    ['line-height', String(lineHeight)],
    ...(glowOf(f) ? [['text-shadow', parseGrad(f.color) ? 'none' : glowCSS(glowOf(f))], ['--gf', glowFilterCSS(glowOf(f))]] : []),
  ];
}
// 文字の光彩（PowerPoint の「光彩」）。font.glow: true か {color, size（pt）, opacity（0〜1）}。無ければ null
export function glowOf(f) {
  const g = f?.glow;
  if (!g) return null;
  const o = g === true ? {} : g;
  return { color: o.color ?? '#ffffff', size: Number(o.size ?? 6), opacity: Number(o.opacity ?? 1) };
}

// 色に不透明度を付けた CSS の色（#RRGGBB 以外はそのまま）
function rgba(c0, opacity, fallback) {
  const c = color(c0, fallback);
  const m = /^#?([0-9a-fA-F]{6})$/.exec(c);
  return m ? `rgba(${parseInt(m[1].slice(0, 2), 16)},${parseInt(m[1].slice(2, 4), 16)},${parseInt(m[1].slice(4, 6), 16)},${opacity})` : c;
}

// 光彩を CSS の text-shadow で近似する（ぼかしの小さい影を重ねて濃くし、外側を半径 size までぼかす）
function glowCSS(g) {
  return glowShadowCSS({ ...g, color: color(g.color, '#ffffff') });
}

const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);

/**
 * @param layout  layoutDoc の結果
 * @param opts    { srcURL(src) => url, slides: [id]（省略で全部）, outline: bool }
 */
// 文書で使っているフォントを、実際の文字について読み込み終えるまで待つ（PDF に書き出す前に使う）。
// フォントは、使う字の部分ごとに分けて配られるので、書いてある文字を渡して読み込ませる
export async function loadUsedFonts(doc) {
  const jobs = [];
  for (const el of doc.querySelectorAll('.txt')) {
    const cs = doc.defaultView.getComputedStyle(el);
    const text = el.textContent || '';
    if (!text.trim()) continue;
    const ja = cs.getPropertyValue('--ja').trim();
    for (const fam of [cs.fontFamily, ja].filter(Boolean)) {
      for (const w of ['400', '700']) jobs.push(doc.fonts.load(`${w} 16px ${fam}`, text).catch(() => null));
    }
  }
  await Promise.all(jobs);
  await doc.fonts.ready;
}

export function renderHTML(layout, opts = {}) {
  const u = layout.unit;
  const L = (v) => `${+v.toFixed(4)}${u}`;
  const slides = opts.slides ? layout.slides.filter((s) => opts.slides.includes(s.id)) : layout.slides;
  const labelSize = layout.width / 90;
  // Google Fonts のフォントを使う文字があるときだけ、描画を止めない形で読み込む（つながらなくても他の書体で描く）
  const web = new Set();
  for (const sl of slides) {
    for (const e of sl.elements) {
      if (e.type !== 'text') continue;
      for (const n of [e.font?.family || DEFAULT_FONT, e.font?.family_ja || DEFAULT_FONT_JA]) if (FONT_DEF[n]?.web) web.add(FONT_DEF[n].web);
    }
  }
  const fontLink = [...web]
    // PDF に書き出すとき（opts.waitFonts）は、読み込みを待つ形で読み込む
    .map((w) => (opts.waitFonts
      ? `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${w}:wght@400;700&display=block">\n`
      : `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${w}:wght@400;700&display=swap" media="print" onload="this.media='all'">\n`))
    .join('');

  const body = slides
    .map((s) => {
      const els = s.elements.map((e) => rotated(e, renderElement(e, L, opts), L)).join('\n');
      const outline = opts.outline
        ? (opts.outlineBoxes || s.boxes.filter((b) => b.depth > 0))
            .map((b) => {
              const r = b.rotate ? `;transform-origin:center;transform:rotate(${b.rotate}deg)` : '';
              return `<div class="ol" style="${pos(b.rect, L)}${r}"></div>`;
            })
            .join('\n')
        : '';
      return `<section class="slide" id="slide-${esc(s.id)}" style="width:${L(layout.width)};height:${L(layout.height)}">\n${els}\n${outline}\n</section>`;
    })
    .join('\n');

  return `<!doctype html>
<html><head><meta charset="utf-8">
${fontLink}<style>
@page { size: ${L(layout.width)} ${L(layout.height)}; margin: 0; }
html, body { margin: 0; padding: 0; background: #fff; }
.slide { position: relative; overflow: hidden; background: #fff; break-after: page; }
.slide > div { position: absolute; box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.img { overflow: hidden; }
.img img { position: absolute; display: block; max-width: none; }
.txt { display: flex; flex-direction: column; overflow: visible; }
.txt > div { white-space: pre-wrap; overflow-wrap: anywhere; }
/* 文字の下地：文字の塊の幅に縮め（折り返す文字は枠の幅いっぱい）、外側に margin の分だけ広げる（広げた分は影で描き、文字の位置を変えない） */
.txt > div.tb { max-width: 100%; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
/* 日本語の字の部分は、行の高さを広げない（英語用と日本語用のフォントで、行の高さの帯の上下の位置が違うため、
   広げると日本語の入った行だけが「文字の大きさ × 行間」より少し高くなり、左右に並ぶ列の行がずれていく） */
.txt .j { font-family: var(--ja); line-height: 0; }
.txt .j.ime { font-family: inherit; }
/* 箇条書き：行頭に「•」。折り返した行は文字の頭に揃える */
.pa.li { position: relative; padding-left: 1.1em; }
.pa.li::before { content: '\\2022'; position: absolute; left: 0.1em; }
.pa.li.lih::before { content: none; }
/* 下線：二重線と、画像の線（画像を文字の下に、縦横比を保たずに伸ばして敷く） */
u.ud { text-decoration-style: double; }
/* 上付き・下付きは PowerPoint と同じにする：文字は 2/3 の大きさ、上付きは文字の大きさの 30% 上、下付きは 25% 下（行の高さは変えない） */
.txt sup, .txt sub { font-size: 66.7%; vertical-align: baseline; position: relative; line-height: 0; }
.txt sup { top: -0.45em; }
.txt sub { top: 0.375em; }
/* グラデーションの文字：文字の形で背景を抜く。ボックス全体（--g）は文字の塊の幅で、一部の文字（.gr）は行ごとの幅で色を変える。
   縁まで塗ると、PDF で塗りの縁が細い線として残るので、1px 内側で止める。
   position を付けた要素の文字は、抜く形に入らないので、上付き・下付き・箇条書きは position を使わずに同じ位置に置く */
.txt[style*="--g:"] > div { align-self: var(--gs, auto); max-width: 100%; background-image: var(--g); background-size: calc(100% - 2px) calc(100% - 2px); background-position: center; background-repeat: no-repeat; -webkit-background-clip: text; background-clip: text; caret-color: var(--g0); -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.txt[style*="--g:"] > div:not(.tb) { filter: var(--gf, none); }
/* グラデーションの文字の下地は、文字の後ろの別の層に描く（同じ要素の背景は、文字の形で抜くのに使っているため） */
.txt[style*="--g:"] { isolation: isolate; }
.txt[style*="--g:"] > div.tb { position: relative; }
.txt[style*="--g:"] > div.tb::before { content: ''; position: absolute; z-index: -1; inset: var(--tbm); background: var(--tb); }
.txt .gr { color: transparent; text-shadow: none; filter: var(--gf, none); background-size: calc(100% - 2px) calc(100% - 2px); background-position: center; background-repeat: no-repeat; -webkit-background-clip: text; background-clip: text; -webkit-box-decoration-break: clone; box-decoration-break: clone; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.txt .gl .gr, .txt[style*="--g:"] .gr { filter: none; }
.txt .gl:has(.gr), .txt[style*="--g:"] .gl { text-shadow: none !important; filter: var(--gf); }
.txt[style*="--g:"] .gl { background-image: var(--g); background-size: calc(100% - 2px) calc(100% - 2px); background-position: center; background-repeat: no-repeat; -webkit-background-clip: text; background-clip: text; }
.txt[style*="--g:"] sup, .txt[style*="--g:"] sub, .gr sup, .gr sub { position: static; }
.txt[style*="--g:"] sup, .gr sup { vertical-align: 0.45em; }
.txt[style*="--g:"] sub, .gr sub { vertical-align: -0.375em; }
.txt[style*="--g:"] .pa.li { position: static; }
.txt[style*="--g:"] .pa.li::before { position: static; float: left; margin-left: -1em; width: 1em; text-align: left; }
.txt[style*="--g:"] ::selection, .txt .gr::selection, .txt .gr ::selection { background: rgba(26, 115, 232, .28); }
u.ui { text-decoration: none; background-repeat: no-repeat; background-position: 0 100%; -webkit-box-decoration-break: clone; box-decoration-break: clone; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.missing { background: repeating-linear-gradient(45deg, #fdd, #fdd 10px, #fff 10px, #fff 20px); }
.ol { border: 1px dashed rgba(128, 128, 128, .8); pointer-events: none; }
.ol span { position: absolute; left: 0; top: 0; background: rgba(220, 0, 80, .85); color: #fff; padding: 0 .3em; font-family: sans-serif; line-height: 1.3; }
</style></head>
<body>
${body}
</body></html>`;
}

function pos(r, L) {
  return `left:${L(r.x)};top:${L(r.y)};width:${L(r.w)};height:${L(r.h)}`;
}

// 線（矢印・直線・曲線）：線と矢じり（三角）を SVG で描く。矢じりの大きさは PowerPoint の「三角」に近づけ、
// 長さ・幅とも線の太さの 2・3・5 倍（小・中・大）。光彩は、ぼかした影を重ねて近似する（PPTX では PowerPoint の「光彩」）
const r4 = (v) => +v.toFixed(4);
export function arrowGeom(e) {
  return lineGeom(e);
}
// 線・図形・スケールバーの光彩（影を重ねた近似）
const glowFilter = (e, L, def) => (e.glow ? `filter:${[0.25, 0.5, 1].map((k) => `drop-shadow(0 0 ${L(e.glowU * k)} ${rgba(e.glow.color, e.glow.opacity, def)})`).join(' ')};` : '');
function arrowSVG(e, L) {
  const R = e.rect;
  const { segs, heads } = lineGeom(e);
  const grad = parseGrad(e.color);
  const col = color(e.color);
  const filt = glowFilter(e, L, '#ffff00');
  const pts = (t) => t.map((p) => p.map(r4).join(',')).join(' ');
  return `<svg data-path="${esc(e.path)}" class="arw" xmlns="http://www.w3.org/2000/svg" viewBox="${r4(R.x)} ${r4(R.y)} ${r4(R.w)} ${r4(R.h)}" style="position:absolute;${pos(R, L)};overflow:visible;pointer-events:none;${filt}">`
    + (grad ? svgLine(e.color, e) : (segs.length ? `<path d="${segsPath(segs, r4)}" fill="none" stroke="${col}" stroke-width="${r4(e.wu)}" stroke-linecap="butt" stroke-linejoin="round"${e.dashU ? ` stroke-dasharray="${dashArray(e.wu, e.dashU)}"` : ''}/>` : '')
    + heads.map((t) => `<polygon points="${pts(t)}" fill="${col}"/>`).join(''))
    + '</svg>';
}

// スケールバー：横の線と、その上の中央に長さの文字。光彩は、線は drop-shadow、文字は text-shadow で付ける
function scalebarHTML(e, L) {
  const g = e.glow;
  const filt = glowFilter(e, L, '#ffffff');
  const x = Math.min(e.x1, e.x2);
  const w = Math.abs(e.x2 - e.x1);
  const lh = e.sizeU * 1.2;
  const top = e.y - e.wu / 2 - (e.gapU ?? e.sizeU * 0.15) - lh;
  // 線は 100 倍の高さで描いて縦に 1/100 に縮める。細い線をそのまま描くと、ブラウザが拡大する前に高さを 1 画素単位に丸めるため、
  // 縦の位置によって 1 画素と 2 画素に分かれ、拡大すると同じ太さの線が倍近く違って見える。光彩は外側の枠に付ける（縮めると光彩も潰れるため）
  const sbAttr = `data-sb="${esc(e.path)}"`;
  const line = `<div class="sbar" ${sbAttr} style="position:absolute;left:${L(x)};top:${L(e.y - e.wu / 2)};width:${L(w)};height:${L(e.wu)};pointer-events:none;${filt}"><div style="width:100%;height:${L(e.wu * 100)};background:${e.color};transform:scaleY(0.01);transform-origin:0 0"></div></div>`;
  const text = e.label
    ? `<div class="sbar" ${sbAttr} style="position:absolute;left:${L(x + w / 2 + (e.dxU || 0))};top:${L(top)};transform:translateX(-50%);white-space:nowrap;font-family:Arial,Helvetica,sans-serif;font-size:${e.size}pt;font-weight:${e.bold ? 700 : 400};line-height:${L(lh)};color:${e.color};pointer-events:none;${g ? `text-shadow:${glowCSS(g)};` : ''}">${esc(e.label)}</div>`
    : '';
  return line + text;
}

// 回したテキストボックスの要素：ボックスの真ん中（rotC）を中心に回す（いちばん外側の要素の style に付ける）
function rotated(e, html, L) {
  if (!e.rot || !e.rotC || !html) return html;
  const ox = e.rotC.x - e.rect.x;
  const oy = e.rotC.y - e.rect.y;
  return html.replace('style="', `style="transform-origin:${L(ox)} ${L(oy)};transform:rotate(${e.rot}deg);`);
}
function renderElement(e, L, opts) {
  const data = `data-path="${esc(e.path)}"`;
  if (e.type === 'rect') {
    // 枠線：端を中心に、内と外へ半分ずつ広がる（PowerPoint の図形の枠線と同じ）
    if (e.border) {
      const { w, h } = e.rect;
      if (parseGrad(e.border.color)) return `<svg ${data} class="bdr" data-of="${e.of}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${r4(w)} ${r4(h)}" preserveAspectRatio="none" style="position:absolute;${pos(e.rect, L)};overflow:visible;pointer-events:none">${svgRing(e.border.color, [[0, 0], [w, 0], [w, h], [0, h]], e.wu, e.dashU)}</svg>`;
      return `<svg ${data} class="bdr" data-of="${e.of}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${r4(e.rect.w)} ${r4(e.rect.h)}" preserveAspectRatio="none" style="position:absolute;${pos(e.rect, L)};overflow:visible;pointer-events:none"><rect width="${r4(e.rect.w)}" height="${r4(e.rect.h)}" fill="none" stroke="${color(e.border.color)}" stroke-width="${+e.wu.toFixed(5)}"${e.dashU ? ` stroke-dasharray="${dashArray(e.wu, e.dashU)}"` : ''}/></svg>`;
    }
    return `<div ${data} style="${pos(e.rect, L)};background:${parseGrad(e.fill) ? gradCSS(e.fill, 'fill') : e.fill ? color(e.fill) : 'transparent'}"></div>`;
  }
  if (e.type === 'arrow') return arrowSVG(e, L);
  if (e.type === 'shape') {
    const R = e.rect;
    const ring = parseGrad(e.border?.color) ? svgRing(e.border.color, e.pts, e.wu, e.dashU) : '';
    const bd = ring ? null : e.border;
    const fl = parseGrad(e.fill) ? svgFill(e.fill) : { defs: '', paint: e.fill ? color(e.fill) : 'none' };
    return `<svg ${data} class="shp" xmlns="http://www.w3.org/2000/svg" viewBox="${r4(R.x)} ${r4(R.y)} ${r4(R.w)} ${r4(R.h)}" preserveAspectRatio="none" style="position:absolute;${pos(R, L)};overflow:visible;pointer-events:none;${glowFilter(e, L, '#ffffff')}">${fl.defs}<polygon points="${e.pts.map((p) => p.map(r4).join(',')).join(' ')}" fill="${fl.paint}"${bd ? ` stroke="${color(bd.color)}" stroke-width="${+e.wu.toFixed(5)}" stroke-linejoin="miter" stroke-miterlimit="8"${e.dashU ? ` stroke-dasharray="${dashArray(e.wu, e.dashU)}"` : ''}` : ''}/>${ring}</svg>`;
  }
  if (e.type === 'scalebar') return scalebarHTML(e, L);
  if (e.type === 'missing') return `<div ${data} class="missing" style="${pos(e.rect, L)}"></div>`;
  if (e.type === 'image') {
    const [l, t, r, b] = e.crop;
    const fw = e.rect.w / (r - l); // 切り抜く前の画像全体を表示した場合の大きさ
    const fh = e.rect.h / (b - t);
    const url = opts.srcURL ? opts.srcURL(e.key ?? e.src) : e.src;
    // 補正：明るさ・コントラストは SVG のフィルター（画素の値の直線の変換。units.js の lumMap）、透明度は不透明度で表す
    const a = e.adj;
    let defs = '';
    let filt = '';
    if (a && (a.b || a.c)) {
      const { slope, intercept } = lumMap(a.b, a.c);
      const id = `adj_${Math.round(a.b * 1000)}_${Math.round(a.c * 1000)}`.replace(/-/g, 'm');
      const f = (ch) => `<feFunc${ch} type="linear" slope="${+slope.toFixed(5)}" intercept="${+intercept.toFixed(5)}"/>`;
      defs = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><filter id="${id}" color-interpolation-filters="sRGB"><feComponentTransfer>${f('R')}${f('G')}${f('B')}</feComponentTransfer></filter></svg>`;
      filt = `;filter:url(#${id})`;
    }
    // 向き：裏返し（turn）をしてから、枠の真ん中を軸に回す（spin）。縦横の倍率が違うとき（stretch）も、画像を回してから引き伸ばした形にする
    let tf = e.turn ? `scale(${e.turn.h ? -1 : 1},${e.turn.v ? -1 : 1})` : '';
    if (e.spin) {
      const an = (e.spin * Math.PI) / 180;
      const q = fw / e.natural.w / (fh / e.natural.h);
      const n6 = (v) => +v.toFixed(6);
      const ax = ((l + r) / 2 - 0.5) * fw;
      const ay = ((t + b) / 2 - 0.5) * fh;
      tf = `translate(${L(ax)},${L(ay)}) matrix(${n6(Math.cos(an))},${n6(Math.sin(an) / q)},${n6(-Math.sin(an) * q)},${n6(Math.cos(an))},0,0) translate(${L(-ax)},${L(-ay)}) ${tf}`.trim();
    }
    const op = a && a.a ? `;opacity:${+(1 - a.a).toFixed(4)}` : '';
    return `<div ${data} class="img${e.background ? ' bg' : ''}" style="${pos(e.rect, L)}${op}">${defs}<img src="${esc(url)}" style="left:${L(-l * fw)};top:${L(-t * fh)};width:${L(fw)};height:${L(fh)}${tf ? `;transform:${tf}` : ''}${filt}"></div>`;
  }
  if (e.type === 'text') {
    const f = e.font;
    const jc = { top: 'flex-start', middle: 'center', bottom: 'flex-end' }[e.valign];
    const st = [
      pos(e.rect, L),
      `justify-content:${jc}`,
      `text-align:${e.align}`,
      ...textCSS(f, e.line_height).map(([k, v]) => `${k}:${v}`),
      // グラデーションの幅を文字の塊に合わせるため、文字の要素を文字の幅に縮める
      ...(parseGrad(f.color) ? [`--gs:${{ left: 'flex-start', center: 'center', right: 'flex-end' }[e.align] || 'stretch'}`] : []),
    ].join(';');
    const paras = paragraphs(e.text)
      .map((p, i) => {
        // 段落の前の間隔：段落に書いた間隔（<space N>）か、ボックスの段落の間隔。最初の段落には付けない（印も付けない。効かない間隔が Enter で次の段落へ写らないように）
        const own = paraSpaceOf(p);
        const sp = i ? own ?? e.para_space : 0;
        return `<div class="pa${{ normal: ' li', hidden: ' li lih' }[bulletType(p)] || ''}"${own != null && i ? ` data-space="${own}"` : ''}${sp ? ` style="margin-top:${sp}pt"` : ''}>${jaSpans(richToHTML(p, '<br class="soft">', opts.srcURL || ((x) => x))) || '<br>'}</div>`;
      })
      .join('');
    const tb = e.text_bg;
    const tbAttr = tb
      ? ` class="tb" style="align-self:${{ left: 'flex-start', center: 'center', right: 'flex-end' }[e.align] || 'stretch'};${parseGrad(f.color) ? `--tb:${rgba(tb.color, tb.opacity, '#ffff00')};--tbm:${L(-tb.margin)}` : `background:${rgba(tb.color, tb.opacity, '#ffff00')};box-shadow:0 0 0 ${L(tb.margin)} ${rgba(tb.color, tb.opacity, '#ffff00')}`}"`
      : '';
    return `<div ${data} class="txt" style="${st}"><div${tbAttr}>${paras}</div></div>`;
  }
  return '';
}

// 画像の線（<u img=…>）の位置を、描いた HTML から測る（PPTX では、測った位置に画像を置く）。
// doc は renderHTML の HTML を拡大・縮小せずに開いた文書。width はキャンバスの幅（単位はキャンバスの単位）。
// Chrome（puppeteer）の中でも動かすので、この関数の外のものを使わない
export function measureUnderlines(doc, width) {
  const out = [];
  for (const sec of doc.querySelectorAll('section.slide')) {
    const sr = sec.getBoundingClientRect();
    const k = width / sr.width; // px → キャンバスの単位
    const slide = sec.id.replace(/^slide-/, '');
    for (const u of sec.querySelectorAll('u.ui')) {
      const box = u.closest('[data-path]');
      const th = ((parseFloat(u.dataset.w) || 2) * 96) / 72; // 太さ（pt → px）
      // PPTX の行間は画面と同じポイントで書くので（pptx.js）、画面と同じ位置に置けば PowerPoint でも文字の下に来る
      // （PowerPoint で開いて測った差は、24pt で 0.2pt、48pt で 1pt 程度）
      for (const r of u.getClientRects()) {
        if (r.width < 0.5) continue;
        out.push({ slide, path: box ? box.dataset.path : '', src: u.dataset.img, rect: { x: (r.left - sr.left) * k, y: (r.bottom - sr.top - th) * k, w: r.width * k, h: th * k } });
      }
    }
  }
  return out;
}

// 文字の下地（text_bg）の四角を、描いた HTML から測る（PPTX では、テキストボックスをこの大きさにして塗りつぶす）。
// rect は文字の塊（下地の margin を含まない）。wrap は、文字が枠の幅いっぱいで折り返しているか（していなければ PPTX で折り返さない）。
// Chrome（puppeteer）の中でも動かすので、この関数の外のものを使わない
export function measureTextBgs(doc, width) {
  const out = [];
  for (const sec of doc.querySelectorAll('section.slide')) {
    const sr = sec.getBoundingClientRect();
    const k = width / sr.width;
    const slide = sec.id.replace(/^slide-/, '');
    for (const tb of sec.querySelectorAll('.txt > div.tb')) {
      const box = tb.parentElement;
      const r = tb.getBoundingClientRect();
      const full = r.width >= box.clientWidth - 0.5;
      out.push({ slide, path: box.dataset.path, rect: { x: (r.left - sr.left) * k, y: (r.top - sr.top) * k, w: r.width * k, h: r.height * k }, wrap: full });
    }
  }
  return out;
}

export function hasTextBg(layout) {
  return layout.slides.some((s) => s.elements.some((e) => e.type === 'text' && e.text_bg));
}

// 文書の中に画像の線があるか（無ければ測らない）
export function hasImageUnderline(layout) {
  return layout.slides.some((s) => s.elements.some((e) => e.type === 'text' && /<u\s[^>]*img\s*=/i.test(String(e.text))));
}
