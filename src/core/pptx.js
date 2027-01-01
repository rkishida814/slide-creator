// 配置結果 → 編集できる PPTX。
// 画像は元画像をそのまま埋め込み、トリミングは PowerPoint の「トリミング」（srcRect）で表す。
// 文字はテキストボックス（余白0・自動調整なし）。
// ファイルに依存しない。Node・ブラウザの両方から使う。
import { PER_INCH, turnCrop } from './units.js';
import { DEFAULT_FONT, DEFAULT_FONT_JA, pptxFontName, glowOf } from './html.js';
import { parseRich, hasRich, paragraphs, bulletType, paraSpaceOf } from './richtext.js';
import { lineSegs, ptsBounds, DASH_LEN, shapeSpan, rotatePts } from './linegeom.js';
import { parseGrad, gradXML, ringSides, dirOf, solidOf } from './gradient.js';

const hex = (c, fb) => {
  if (!c) return fb;
  const s = String(solidOf(c)).replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(s)) return s.split('').map((ch) => ch + ch).join('');
  if (/^[0-9a-fA-F]{6}$/.test(s)) return s;
  throw new Error(`PPTX では色を 16 進（#RRGGBB）で書いてください: ${c}`);
};

// 画素に焼き込んで入れる画像の鍵（同じ鍵なら同じ絵）。元の画像のまま入れるなら null。
//   明るさ・コントラスト：画素の値を変える。
//   トリミングの中の回転（spin）：PowerPoint のトリミングは、枠と画像が一緒に回り、枠を水平のまま画像だけを回せないので、
//   裏返し・回転・切り抜きを済ませた絵（枠の範囲だけ。spin.js の drawSpun）にする
export function bakeKey(src, e) {
  const lum = e?.adj && (e.adj.b || e.adj.c) ? [e.adj.b, e.adj.c] : null;
  if (!lum && !e?.spin && !e?.cutout) return null; // cutout：背景を消した画像（src は、その画像の鍵）
  return JSON.stringify([src, lum, ...(e.spin ? [e.spin, e.crop, e.turn ?? null] : [])]);
}

/**
 * @param PptxGen   pptxgenjs のクラス
 * @param layout    layoutDoc の結果
 * @param imageRef  (src, 要素) => { path } | { data: 'image/png;base64,...' }。bakeKey が鍵を返す要素では、焼き込んだ画像を返す
 * @param opts      { underlines: measureUnderlines の結果（画像の線を、測った位置に画像として置く）,
 *                    textBgs: measureTextBgs の結果（文字の下地のあるテキストボックスを、測った文字の塊の大きさにする） }
 * @returns pptxgenjs のインスタンス（writeFile / write で書き出す）
 */
export async function buildPPTX(PptxGen, layout, imageRef, opts = {}) {
  const k = 1 / PER_INCH[layout.unit]; // キャンバスの単位 → インチ
  const pres = new PptxGen();
  pres.defineLayout({ name: 'SLIDE_CREATOR', width: layout.width * k, height: layout.height * k });
  pres.layout = 'SLIDE_CREATOR';

  // グラデーション：pptxgenjs は書けないので、図の中で使っていない色を仮に付けておき、書き出した後で置き換える（finishPPTX）
  const inUse = JSON.stringify(layout.slides.map((s) => s.elements)).toUpperCase();
  const grads = (pres.__grads = new Map()); // 置き換える XML → 仮の色
  let next = 0xfe0100;
  const token = (xml) => {
    if (!grads.has(xml)) {
      const hx = () => next.toString(16).toUpperCase();
      while (inUse.includes(hx())) next++;
      grads.set(xml, hx());
      next++;
    }
    return grads.get(xml);
  };
  // 色かグラデーション → pptxgenjs に渡す色
  const paint = (c, usage, fb, o) => (parseGrad(c) ? token(gradXML(c, usage, o)) : hex(c, fb));
  // 枠線のグラデーション：PowerPoint には一周に沿うグラデーションが無いので、辺ごとの線に分ける
  const ring = (slide, e, pts, name) => {
    const ps = e.rot && e.rotC ? rotatePts(pts, [e.rotC.x, e.rotC.y], (e.rot * Math.PI) / 180) : pts;
    ringSides(ps, dirOf(parseGrad(e.border.color), 'ring')).forEach(({ a, b, t0, t1 }, i) => {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-6) return;
      const nm = `${name}${i + 1}`;
      slide.addShape(pres.ShapeType.line, {
        ...flatLine(a, b, k),
        line: { color: paint(e.border.color, 'ring', undefined, { t0, t1, ang: 0 }), width: e.border.width },
        objectName: nm,
      });
      (pres.__lineStyles ||= {})[nm] = { width: e.border.width, dash: e.border.dash, cap: e.border.dash ? 'flat' : pts.length === 4 ? 'sq' : 'rnd' };
    });
  };

  for (const s of layout.slides) {
    const slide = pres.addSlide();
    for (const e of s.elements) {
      const box = { x: e.rect.x * k, y: e.rect.y * k, w: e.rect.w * k, h: e.rect.h * k };
      // 回したテキストボックスの要素：PowerPoint は図形をそれぞれの真ん中で回すので、
      // 要素の真ん中を、ボックスの真ん中のまわりに回した位置へ動かしてから、同じ角度を付ける
      const rotOpt = {};
      if (e.rot && e.rotC) {
        const a = (e.rot * Math.PI) / 180;
        const cx = e.rect.x + e.rect.w / 2 - e.rotC.x;
        const cy = e.rect.y + e.rect.h / 2 - e.rotC.y;
        box.x += (cx * Math.cos(a) - cy * Math.sin(a) - cx) * k;
        box.y += (cx * Math.sin(a) + cy * Math.cos(a) - cy) * k;
        rotOpt.rotate = ((e.rot % 360) + 360) % 360;
      }
      if (e.type === 'rect' && parseGrad(e.border?.color)) {
        const { x, y, w, h } = e.rect;
        ring(slide, e, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], `${e.path} ${e.of === 'image' ? '画像の枠線' : '枠線'}`);
      } else if (e.type === 'rect') {
        slide.addShape(pres.ShapeType.rect, {
          ...box,
          ...rotOpt,
          fill: e.fill ? { color: paint(e.fill, 'fill') } : { type: 'none' },
          line: e.border ? { color: hex(e.border.color, '000000'), width: e.border.width } : { type: 'none' },
          ...(e.border ? { objectName: `${e.path} ${e.of === 'image' ? '画像の枠線' : '枠線'}` } : {}),
        });
        if (e.border) (pres.__lineStyles ||= {})[`${e.path} ${e.of === 'image' ? '画像の枠線' : '枠線'}`] = { width: e.border.width, dash: e.border.dash, miter: true };
      } else if (e.type === 'shape') {
        // 図形は PowerPoint の「正方形/長方形」とブロック矢印。矢じりの長さと軸の幅は、書き出した後で調整の値として書く（finishPPTX）
        const g = e.geom;
        const name = e.mark != null ? `${e.path} 画像上の四角${e.mark + 1}` : e.path;
        const ringed = !!parseGrad(e.border?.color);
        slide.addShape(g.kind === 'arrow' ? pres.ShapeType[`${g.dir}Arrow`] : pres.ShapeType.rect, {
          ...box,
          ...rotOpt,
          fill: e.fill ? { color: paint(e.fill, 'fill') } : { type: 'none' },
          line: e.border && !ringed ? { color: hex(e.border.color, '000000'), width: e.border.width } : { type: 'none' },
          objectName: name,
        });
        if (e.glow) (pres.__shapeGlows ||= {})[name] = e.glow;
        if (ringed) ring(slide, e, e.pts, `${name} 枠線`);
        else if (e.border) (pres.__lineStyles ||= {})[name] = { width: e.border.width, dash: e.border.dash, miter: true };
        if (g.kind === 'arrow') {
          const { T } = shapeSpan(e.rect, g.dir);
          (pres.__shapeAdj ||= {})[name] = [(g.shaft / T) * 1e5, (g.head / Math.min(e.rect.w, e.rect.h)) * 1e5].map(Math.round);
        }
      } else if (e.type === 'arrow') {
        // 線は PowerPoint の線（矢じりは「三角」）。2 点の直線は「直線」の図形で、右上・左下に向かう線は上下か左右を反転して表す。
        // 3 点以上の折れ線・曲線は、フリーフォーム（点を通る 3 次ベジェ）にする
        const ends = { end: ['none', 'triangle'], start: ['triangle', 'none'], both: ['triangle', 'triangle'], none: ['none', 'none'] }[e.head] || ['none', 'triangle'];
        // グラデーションの曲線・折れ線は、始点から終点への直線の向きで色を変える（PowerPoint では、線に沿わせられないため）
        const two = e.pts.length === 2;
        const back = parseGrad(e.color) && dirOf(parseGrad(e.color), 'line') === 'back';
        const ang = two ? 0 : (Math.atan2(e.y2 - e.y1, e.x2 - e.x1) * 180) / Math.PI;
        const line = { color: paint(e.color, 'line', '000000', { ang, ...(back ? { t0: 1, t1: 0 } : {}) }), width: e.width, beginArrowType: ends[0], endArrowType: ends[1] };
        if (two && parseGrad(e.color)) {
          // 横の線を回して置く（上下・左右の反転を使うと、グラデーションの向きの扱いが分かりにくくなるため）
          slide.addShape(pres.ShapeType.line, { ...flatLine(e.pts[0], e.pts[1], k), line, objectName: e.path });
        } else if (two) {
          slide.addShape(pres.ShapeType.line, {
            x: Math.min(e.x1, e.x2) * k,
            y: Math.min(e.y1, e.y2) * k,
            w: Math.abs(e.x2 - e.x1) * k,
            h: Math.abs(e.y2 - e.y1) * k,
            flipH: e.x2 < e.x1,
            flipV: e.y2 < e.y1,
            line,
            objectName: e.path,
          });
        } else {
          const B = ptsBounds(e.pts, e.curve);
          const segs = lineSegs(e.pts, e.curve);
          const P = (q) => ({ x: (q[0] - B.x) * k, y: (q[1] - B.y) * k });
          const points = [{ ...P(segs[0][0]), moveTo: true }, ...segs.map((sg) => {
            const c1 = P(sg[1]);
            const c2 = P(sg[2]);
            return { ...P(sg[3]), curve: { type: 'cubic', x1: c1.x, y1: c1.y, x2: c2.x, y2: c2.y } };
          })];
          slide.addShape(pres.ShapeType.custGeom, { x: B.x * k, y: B.y * k, w: Math.max(B.w * k, 0.001), h: Math.max(B.h * k, 0.001), points, line, objectName: e.path });
        }
        // 光彩・矢じりの大きさは pptxgenjs で付けられないので、書き出した後で足す（finishPPTX）
        if (e.dash) (pres.__lineStyles ||= {})[e.path] = { width: e.width, dash: e.dash };
        if (e.glow) (pres.__shapeGlows ||= {})[e.path] = e.glow;
        if (e.head !== 'none' && e.headSize && e.headSize !== 'med') (pres.__headSizes ||= {})[e.path] = e.headSize;
      } else if (e.type === 'scalebar') {
        // スケールバー：横の線（光彩は書き出した後で足す）と、その上の中央に長さの文字
        const x = Math.min(e.x1, e.x2);
        const w = Math.abs(e.x2 - e.x1);
        const name = `${e.path} スケールバー`;
        slide.addShape(pres.ShapeType.line, { x: x * k, y: e.y * k, w: w * k, h: 0, line: { color: hex(e.color, '000000'), width: e.width, cap: 'flat' }, objectName: name });
        if (e.glow) (pres.__shapeGlows ||= {})[name] = e.glow;
        if (e.label) {
          const lh = e.sizeU * 1.2;
          const tw = Math.max(w, e.sizeU * e.label.length) + e.sizeU * 2;
          const glow = e.glow ? { color: hex(e.glow.color, 'FFFFFF'), size: e.glow.size, opacity: e.glow.opacity } : undefined;
          slide.addText(e.label, {
            x: (x + w / 2 + (e.dxU || 0) - tw / 2) * k, y: (e.y - e.wu / 2 - (e.gapU ?? e.sizeU * 0.15) - lh) * k, w: tw * k, h: lh * k,
            fontFace: 'Arial', fontSize: e.size, bold: !!e.bold, color: hex(e.color, '000000'), align: 'center', valign: 'bottom', margin: 0,
            wrap: false, fit: 'none', ...(glow ? { glow } : {}), objectName: `${e.path} スケールバーの文字`,
          });
        }
      } else if (e.type === 'missing') {
        slide.addShape(pres.ShapeType.rect, { ...box, fill: { color: 'FFDDDD' }, line: { color: 'FF0000', width: 1 } });
        slide.addText(`画像がない: ${e.src}`, { ...box, fontSize: 10, color: 'CC0000', align: 'center', valign: 'middle' });
      } else if (e.type === 'image') {
        // PowerPoint のトリミングは、裏返す前の画像の中の範囲
        const [l, t, r, b] = e.spin ? [0, 0, 1, 1] : turnCrop(e.crop, e.turn); // 回した画像は、切り抜きまで済んでいる
        const full = { w: box.w / (r - l), h: box.h / (b - t) }; // 切り抜く前の全体の大きさ
        const cropped = l > 1e-6 || t > 1e-6 || r < 1 - 1e-6 || b < 1 - 1e-6;
        // 明るさ・コントラストは、imageRef が画素に焼き込んだ画像を返す（第 2 引数の要素の adj を見る）。
        // 透明度は PowerPoint の「透明度」にする（PowerPoint で開いた後も変えられる）
        slide.addImage({
          ...(await imageRef(e.key ?? e.src, e)),
          ...(e.adj?.a ? { transparency: Math.round(e.adj.a * 100) } : {}),
          x: box.x,
          y: box.y,
          ...(cropped
            ? { w: full.w, h: full.h, sizing: { type: 'crop', x: l * full.w, y: t * full.h, w: box.w, h: box.h } }
            : { w: box.w, h: box.h }),
          ...(e.turn?.h && !e.spin ? { flipH: true } : {}),
          ...(e.turn?.v && !e.spin ? { flipV: true } : {}),
          altText: e.path,
          ...rotOpt,
        });
      } else if (e.type === 'text') {
        if (!String(e.text).trim() && !e.text_bg) continue; // 文字の無いボックスの、空の文字の要素は出さない
        const f = e.font;
        const g = glowOf(f);
        const glow = g ? { color: hex(g.color, 'FFFFFF'), size: g.size, opacity: g.opacity } : undefined;
        // 文字の下地：テキストボックスを、画面で測った文字の塊に下地の margin を足した大きさにし、塗りつぶす。
        // margin はテキストボックスの内側の余白にするので、文字の位置は画面と同じ。測っていなければ、ボックス全体を塗る
        const tb = e.text_bg;
        const m = tb ? (opts.textBgs || []).find((x) => x.slide === s.id && x.path === e.path) : null;
        const mg = tb && m ? tb.margin * k : 0;
        const tbox = m ? { x: m.rect.x * k - mg, y: m.rect.y * k - mg, w: m.rect.w * k + 2 * mg, h: m.rect.h * k + 2 * mg } : box;
        slide.addText(textRuns(e.text, f, e.para_space, glow, f.size, e.line_height, (c) => paint(c, 'text')), {
          ...(glow ? { glow } : {}),
          ...tbox,
          ...rotOpt,
          ...(tb ? { fill: { color: hex(tb.color, 'FFFF00'), transparency: Math.round((1 - tb.opacity) * 100) } } : {}),
          // 英語用と日本語用を「|」でつないで渡し、書き出した後で分ける（finishPPTX）
          fontFace: `${pptxFontName(f.family || DEFAULT_FONT)}|${pptxFontName(f.family_ja || DEFAULT_FONT_JA)}`,
          fontSize: f.size,
          bold: !!f.bold,
          italic: !!f.italic,
          color: paint(f.color, 'text', '000000'),
          align: e.align,
          valign: m ? 'top' : e.valign,
          margin: Math.round(mg * 72 * 100) / 100, // pt
          // 行の間隔は、倍数ではなくポイントで決める（文字の大きさ × 行間）。PowerPoint の倍数は、フォント本来の行の高さに掛けるため、
          // 画面（文字の大きさ × 行間）より行の間隔が広くなり、行ごとに文字が下にずれる（画像の線などの位置が合わなくなる）
          lineSpacing: Math.round(f.size * e.line_height * 100) / 100,
          wrap: m ? m.wrap : true,
          fit: 'none',
          objectName: e.path,
        });
        // 画像の線：画面で測った位置に、画像を縦横比を保たずに置く
        for (const u of (opts.underlines || []).filter((x) => x.slide === s.id && x.path === e.path)) {
          slide.addImage({ ...(await imageRef(u.src)), x: u.rect.x * k, y: u.rect.y * k, w: u.rect.w * k, h: u.rect.h * k, altText: `${e.path} の下線` });
        }
      }
    }
  }
  return pres;
}

// a から b への線を、横の線を真ん中で回した形で書く（pptxgenjs の位置と角度）
function flatLine(a, b, k) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const deg = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
  return { x: ((a[0] + b[0] - len) / 2) * k, y: ((a[1] + b[1]) / 2) * k, w: len * k, h: 0, rotate: (deg + 360) % 360 };
}

// 飾りも改行も無い文字はそのまま。あれば、区切り（run）の配列にする
// 箇条書きの段落は、行頭に「•」を付け、折り返した行を文字の頭に揃える（字下げは文字の大きさの 1.1 倍。画面と同じ）
function textRuns(text, f, paraSpace, glow, size = 24, lineHeight = 1.2, paint = (c) => c) {
  if (!hasRich(text)) return glow ? [{ text, options: { glow } }] : text;
  const runs = [];
  const paras = paragraphs(text);
  paras.forEach((p, pi) => {
    const start = runs.length;
    let soft = false;
    for (const g of parseRich(p)) {
      if (g.br) {
        soft = true;
        continue;
      }
      const options = {};
      if (g.glow) options.glow = { color: hex(g.glow.color, 'FFFFFF'), size: g.glow.size, opacity: g.glow.opacity };
      else if (glow) options.glow = glow;
      if (g.b || f.bold) options.bold = true;
      if (g.i || f.italic) options.italic = true;
      if (g.color) options.color = paint(g.color);
      if (g.size) options.fontSize = g.size;
      if (g.u && g.u.type !== 'img') options.underline = { style: g.u.type === 'double' ? 'dbl' : 'sng' };
      if (g.sup) options.superscript = true;
      else if (g.sub) options.subscript = true;
      if (soft) options.softBreakBefore = true;
      soft = false;
      runs.push({ text: g.text, options });
    }
    if (soft) runs.push({ text: '', options: { softBreakBefore: true } });
    if (runs.length === start) runs.push({ text: '', options: {} }); // 空の段落
    const ps = paraSpaceOf(p) ?? paraSpace;
    if (pi > 0 && ps > 0) runs[start].options.paraSpaceBefore = ps;
    // 一部の文字の大きさを変えた段落は、いちばん大きい文字に合わせて行の間隔を決める（画面と同じ）
    const big = Math.max(0, ...parseRich(p).map((g) => g.size || 0));
    if (big > size) for (let i = start; i < runs.length; i++) runs[i].options.lineSpacing = Math.round(big * lineHeight * 100) / 100;
    // 不可視の箇条書きは、行頭の記号を空白（見えない文字）にして、字下げだけを残す
    const bt = bulletType(p);
    if (bt) runs[start].options.bullet = { indent: Math.round(size * 1.1 * 10) / 10, ...(bt === 'hidden' ? { characterCode: '00A0' } : {}) };
    if (pi < paras.length - 1) runs[runs.length - 1].options.breakLine = true;
  });
  return runs;
}

/**
 * pptxgenjs で作ったものを書き出し、文字のフォントを英語用と日本語用に分けて書き直す。
 * @param JSZip  Node では jszip、ブラウザでは window.JSZip
 * @param type   'nodebuffer' / 'blob' / 'arraybuffer'
 */
// onProgress(割合 0〜1, 説明)：進み具合を知らせる（書かなくてよい）
export async function finishPPTX(pres, JSZip, type, onProgress) {
  const tell = (f, d) => onProgress?.(f, d);
  tell(0, 'ファイルを組み立て中');
  const buf = await pres.write({ outputType: 'arraybuffer' });
  const zip = await JSZip.loadAsync(buf);
  const slideFiles = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  let done = 0;
  for (const name of Object.keys(zip.files)) {
    if (!/^ppt\/slides\/slide\d+\.xml$/.test(name)) continue;
    tell(0.2 + (0.3 * done++) / Math.max(1, slideFiles.length), `スライド ${done}/${slideFiles.length} を仕上げ中`);
    let xml = await zip.file(name).async('string');
    // 文字のフォント：英語用（latin・cs）と日本語用（ea）に分ける。ea の文字コードの指定は日本語（Shift_JIS）にする
    xml = xml.replace(/<a:(latin|ea|cs) typeface="([^"|]*)\|([^"]*)"([^>]*?)\/>/g, (m, kind, latin, ja, rest) =>
      kind === 'ea' ? `<a:ea typeface="${ja}"${rest.replace(/charset="[^"]*"/, 'charset="-128"')}/>` : `<a:${kind} typeface="${latin}"${rest}/>`);
    xml = xml.replace(/typeface="([^"|]*)\|[^"]*"/g, 'typeface="$1"');
    // 段落の終わりの印の文字の大きさを、その段落の最後の文字にそろえる。pptxgenjs はボックスの既定の大きさを書くので、
    // 一部の文字の大きさを変えた段落では、終わりの印だけ別の大きさになり、PowerPoint で続けて書いた文字の大きさも変わる
    xml = xml.replace(/<a:p>[\s\S]*?<\/a:p>/g, (p) => {
      const last = [...p.matchAll(/<a:rPr\b[^>]*?\ssz="(\d+)"/g)].pop()?.[1];
      return last ? p.replace(/(<a:endParaRPr\b[^>]*?\ssz=")\d+"/, `$1${last}"`) : p;
    });
    // 矢印の光彩：名前（objectName）で図形を探し、図形の書式に PowerPoint の「光彩」を足す
    for (const [nm, g] of Object.entries(pres.__shapeGlows || {})) {
      const q = nm.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const eff = `<a:effectLst><a:glow rad="${Math.round(g.size * 12700)}"><a:srgbClr val="${hex(g.color, 'FFFF00').toUpperCase()}"><a:alpha val="${Math.round(Math.max(0, Math.min(1, g.opacity)) * 100000)}"/></a:srgbClr></a:glow></a:effectLst>`;
      xml = xml.replace(new RegExp(`(<p:sp>(?:(?!<\\/p:sp>)[\\s\\S])*?name="${q}"(?:(?!<\\/p:sp>)[\\s\\S])*?)(<\\/p:spPr>)`), (m, a, b) => a.replace(/<a:effectLst\/>|<a:effectLst>[\s\S]*?<\/a:effectLst>/, '') + eff + b);
    }
    // 点線（間隔を太さに対する割合で書く「ユーザー設定の点線」）と、枠線の角（とがった角）：名前で図形を探して書く
    for (const [nm, st] of Object.entries(pres.__lineStyles || {})) {
      const q = nm.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const dash = st.dash ? `<a:custDash><a:ds d="${DASH_LEN * 100000}" sp="${Math.round((st.dash / st.width) * 100000)}"/></a:custDash>` : '<a:prstDash val="solid"/>';
      xml = xml.replace(new RegExp(`<p:sp>(?:(?!<\\/p:sp>)[\\s\\S])*?name="${q}"(?:(?!<\\/p:sp>)[\\s\\S])*?<\\/p:sp>`), (m) =>
        m.replace(/<a:prstDash val="[^"]*"\/>/, `${dash}${st.miter ? '<a:miter lim="800000"/>' : ''}`).replace(/<a:ln w="(\d+)"/, (x) => (st.cap ? `${x} cap="${st.cap}"` : x)));
    }
    // ブロック矢印の形（adj1：軸の幅の割合、adj2：短い辺に対する矢じりの長さの割合）
    for (const [nm, adj] of Object.entries(pres.__shapeAdj || {})) {
      const q = nm.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      xml = xml.replace(new RegExp(`<p:sp>(?:(?!<\\/p:sp>)[\\s\\S])*?name="${q}"(?:(?!<\\/p:sp>)[\\s\\S])*?<\\/p:sp>`), (m) =>
        m.replace(/<a:avLst>\s*<\/a:avLst>|<a:avLst\/>/, `<a:avLst>${adj.map((v, i) => `<a:gd name="adj${i + 1}" fmla="val ${v}"/>`).join('')}</a:avLst>`));
    }
    // 矢じりの大きさ：名前で図形を探し、矢じり（headEnd・tailEnd）に幅と長さを書く
    for (const [nm, sz] of Object.entries(pres.__headSizes || {})) {
      const q = nm.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      xml = xml.replace(new RegExp(`(<p:sp>(?:(?!<\\/p:sp>)[\\s\\S])*?name="${q}"(?:(?!<\\/p:sp>)[\\s\\S])*?<\\/p:sp>)`), (m) =>
        m.replace(/<a:(headEnd|tailEnd) type="([^"]*)"\/>/g, (x, tag, ty) => (ty === 'none' ? x : `<a:${tag} type="${ty}" w="${sz}" len="${sz}"/>`)));
    }
    // グラデーション：仮の色を置き換える
    for (const [g, hx] of pres.__grads || []) xml = xml.replaceAll(`<a:solidFill><a:srgbClr val="${hx}"/></a:solidFill>`, g);
    zip.file(name, xml);
  }
  return zip.generateAsync({ type, compression: 'DEFLATE' }, (m) => tell(0.5 + 0.5 * (m.percent / 100), '圧縮中'));
}
