// PPTX → layout.yaml に書けるスライド。文字・画像・線・図形・表を、同じ位置と大きさの、自由な位置の要素（free:）にする。
// ファイルやブラウザに依存しない（zip は JSZip で開いたものを渡す）。
//   openPPTX(zip) → { width, height（EMU）, slides: [{ hidden }], slide(i, opts) }
//   slide(i, { unit, k, ox, oy }) → { free, background, files, notes }
//     unit：文書の単位、k：倍率、ox・oy：左上のずれ（文書の単位）
//     画像の場所は「@1」のような仮の名前で書き、files に { part: zip の中の場所 } か { svg: 図形の絵 } を返す。名前は呼び出し側で決める
//     notes：そのまま取り込めなかった物 [[説明の文, 個数], …]
import { PER_INCH } from './units.js';
import { parseXML, kid, kids, find, num, pct, colorOf, presetPath, customPath, connectorPts } from './ooxml.js';

const EMU_IN = 914400;
const EMU_PT = 12700;
const PICS = /\.(png|jpe?g|gif|svg|webp|tiff?|bmp)$/i; // ブラウザで絵にできる画像
const on = (v) => v === '1' || v === 'true' || v === 'on';
const isOff = (v) => v === '0' || v === 'false' || v === 'off';

const dirName = (p) => p.slice(0, p.lastIndexOf('/') + 1);
function resolvePart(base, target) {
  if (target.startsWith('/')) return target.slice(1);
  const out = [];
  for (const s of (dirName(base) + target).split('/')) {
    if (s === '..') out.pop();
    else if (s && s !== '.') out.push(s);
  }
  return out.join('/');
}

export async function openPPTX(zip) {
  const cache = new Map();
  // 部品（XML）と、その部品からの参照（rels）
  const part = (path) => {
    if (!cache.has(path)) {
      cache.set(path, (async () => {
        const f = zip.file(path);
        if (!f) return null;
        const xml = parseXML(await f.async('string'));
        const rf = zip.file(`${dirName(path)}_rels/${path.slice(path.lastIndexOf('/') + 1)}.rels`);
        const rels = new Map();
        if (rf) {
          for (const r of kids(parseXML(await rf.async('string')), 'Relationship')) {
            rels.set(r.a.Id, { type: String(r.a.Type).replace(/^.*\//, ''), target: r.a.TargetMode === 'External' ? null : resolvePart(path, r.a.Target) });
          }
        }
        return { path, xml, rels };
      })());
    }
    return cache.get(path);
  };
  const byType = (p, t) => [...(p?.rels.values() || [])].find((r) => r.type === t && r.target)?.target;
  const root = await part('ppt/presentation.xml');
  if (!root) throw new Error('PowerPoint のファイル（.pptx）として読み込めません');
  const sz = kid(root.xml, 'sldSz');
  const width = num(sz?.a.cx, 9144000);
  const height = num(sz?.a.cy, 6858000);
  const paths = kids(kid(root.xml, 'sldIdLst'), 'sldId').map((x) => root.rels.get(x.a['r:id'])?.target).filter((p) => p && zip.file(p));
  const slides = [];
  for (const p of paths) slides.push({ hidden: isOff((await part(p)).xml.a.show) });
  const tsPath = byType(root, 'tableStyles');
  const tableStyles = tsPath ? (await part(tsPath))?.xml : null;

  async function slide(i, opts) {
    const s = await part(paths[i]);
    const layout = await part(byType(s, 'slideLayout') || '');
    const master = await part(byType(layout, 'slideMaster') || '');
    const theme = await part(byType(master, 'theme') || '');
    // SmartArt は、PowerPoint が描いた図形を別の部品に持っている
    const drawings = new Map();
    for (const [id, r] of s.rels) if (r.type === 'diagramDrawing' && r.target) drawings.set(id, await part(r.target));
    const dataModels = new Map();
    for (const [id, r] of s.rels) if (r.type === 'diagramData' && r.target) dataModels.set(id, await part(r.target));
    return new Builder({ s, layout, master, theme, drawings, dataModels, defaultText: kid(root.xml, 'defaultTextStyle'), tableStyles, width, height, ...opts }).run();
  }
  return { width, height, slides, slide };
}

// ---------------------------------------------------------------- 位置
// 枠：真ん中 cx・cy、大きさ w・h、回転 rot（度）、裏返し fh・fv
function frameOf(x) {
  if (!x) return null;
  const off = kid(x, 'off');
  const ext = kid(x, 'ext');
  if (!off || !ext) return null;
  const w = num(ext.a.cx);
  const h = num(ext.a.cy);
  return { cx: num(off.a.x) + w / 2, cy: num(off.a.y) + h / 2, w, h, rot: num(x.a.rot) / 60000, fh: on(x.a.flipH), fv: on(x.a.flipV) };
}
const spin = (dx, dy, deg) => {
  const a = (deg * Math.PI) / 180;
  return [dx * Math.cos(a) - dy * Math.sin(a), dx * Math.sin(a) + dy * Math.cos(a)];
};
// グループの中の枠を、グループの外の枠に直す
function intoGroup(f, g) {
  const quarter = Math.abs(Math.round(f.rot / 90)) % 2 === 1;
  const [sx, sy] = [g.w / (g.chw || g.w || 1), g.h / (g.chh || g.h || 1)];
  let dx = (f.cx - g.chx - g.chw / 2) * sx;
  let dy = (f.cy - g.chy - g.chh / 2) * sy;
  let { rot, fh, fv } = f;
  if (g.fh) [dx, rot, fh] = [-dx, -rot, !fh];
  if (g.fv) [dy, rot, fv] = [-dy, -rot, !fv];
  [dx, dy] = spin(dx, dy, g.rot);
  return { cx: g.cx + dx, cy: g.cy + dy, w: f.w * (quarter ? sy : sx), h: f.h * (quarter ? sx : sy), rot: rot + g.rot, fh, fv };
}

// PowerPoint が書かないことのある、既定の表のスタイル（中間スタイル 2 - アクセント 1）
const MEDIUM2 = () => {
  const ln = (n) => `<${n}><ln w="12700"><solidFill><schemeClr val="lt1"/></solidFill></ln></${n}>`;
  const fill = (x) => `<fill><solidFill>${x}</solidFill></fill>`;
  const hd = `<tcTxStyle b="on"><schemeClr val="lt1"/></tcTxStyle>`;
  const ac = '<schemeClr val="accent1"/>';
  const band = `<tcStyle>${fill('<schemeClr val="accent1"><tint val="40000"/></schemeClr>')}</tcStyle>`;
  return parseXML(`<tblStyle><wholeTbl><tcTxStyle><schemeClr val="dk1"/></tcTxStyle><tcStyle><tcBdr>${['left', 'right', 'top', 'bottom', 'insideH', 'insideV'].map(ln).join('')}</tcBdr>${fill('<schemeClr val="accent1"><tint val="20000"/></schemeClr>')}</tcStyle></wholeTbl><band1H>${band}</band1H><band1V>${band}</band1V>${['firstRow', 'lastRow', 'firstCol', 'lastCol'].map((n) => `<${n}>${hd}<tcStyle>${fill(ac)}</tcStyle></${n}>`).join('')}</tblStyle>`);
};

const FILLS = ['noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill'];
const BULLETS = ['buNone', 'buChar', 'buAutoNum', 'buBlip'];
const DASH = { dot: 3, sysDot: 1, dash: 3, sysDash: 1, lgDash: 3, dashDot: 3, lgDashDot: 3, lgDashDotDot: 3, sysDashDot: 1, sysDashDotDot: 1 }; // 間隔（太さの倍数）
const V_OF = { t: 'top', ctr: 'middle', b: 'bottom', just: 'middle', dist: 'middle' };
const JA = /[\u1100-\u11FF\u2E80-\u9FFF\uAC00-\uD7FF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60]/;
const TITLE = ['title', 'ctrTitle'];

class Builder {
  constructor(o) {
    Object.assign(this, o);
    this.k ??= 1;
    this.free = [];
    this.files = new Map();
    this.fileKeys = new Map();
    this.noteCount = new Map();
    this.unitPer = (PER_INCH[this.unit] / EMU_IN) * this.k; // EMU → 文書の単位
    const themeEl = kid(this.theme?.xml, 'themeElements');
    this.clrScheme = new Map((kid(themeEl, 'clrScheme')?.c || []).map((e) => [e.n, colorOf(e, () => null)?.c.slice(1)]));
    this.fontScheme = kid(themeEl, 'fontScheme');
    this.fmt = kid(themeEl, 'fmtScheme');
    const over = kid(kid(this.s.xml, 'clrMapOvr'), 'overrideClrMapping') || kid(kid(this.layout?.xml, 'clrMapOvr'), 'overrideClrMapping');
    this.clrMap = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2', ...(kid(this.master?.xml, 'clrMap')?.a || {}), ...(over?.a || {}) };
    this.scheme = (n) => this.clrScheme.get(this.clrMap[n] || n) || null;
  }

  note(msg) {
    this.noteCount.set(msg, (this.noteCount.get(msg) || 0) + 1);
  }

  len(emu) {
    return +(emu * this.unitPer).toFixed(4);
  }

  pt(v) {
    return +(v * this.k).toFixed(2);
  }

  fileKey(id, v) {
    if (!this.fileKeys.has(id)) {
      const key = `@${this.files.size + 1}`;
      this.fileKeys.set(id, key);
      this.files.set(key, v);
    }
    return this.fileKeys.get(id);
  }

  run() {
    const { s, layout, master } = this;
    const bg = [s, layout, master].map((p) => ({ p, el: kid(p?.xml, 'cSld', 'bg') })).find((x) => x.el);
    const background = this.background(bg);
    // マスターとレイアウトの図形（場所だけの枠は除く）を先に、スライドの図形をその上に置く
    const show = !isOff(s.xml.a.showMasterSp);
    if (show && !isOff(layout?.xml.a.showMasterSp)) this.tree(kid(master?.xml, 'cSld', 'spTree'), { part: master, below: true });
    if (show) this.tree(kid(layout?.xml, 'cSld', 'spTree'), { part: layout, below: true });
    this.tree(kid(s.xml, 'cSld', 'spTree'), { part: s });
    return { free: this.free, background, files: this.files, notes: [...this.noteCount] };
  }

  background(bg) {
    if (!bg) return '#FFFFFF';
    const pr = kid(bg.el, 'bgPr');
    const ref = kid(bg.el, 'bgRef');
    const fill = pr ? this.fill(pr, bg.p) : ref ? this.refFill(ref) : null;
    if (fill?.type === 'solid') return fill.c;
    if (fill?.type === 'grad') return this.gradText(fill);
    if (fill?.type === 'blip') {
      const src = this.picture(fill.el, fill.part);
      if (src) {
        const b = this.blipBox(fill.el, this.width, this.height);
        return { image: src, mode: 'stretch', ...(b.crop ? { crop: b.crop } : {}) };
      }
      this.note('背景画像の形式が非対応');
    }
    return '#FFFFFF';
  }

  // ---------------------------------------------------------------- 塗りと線
  fill(el, part, ph, group) {
    const e = el?.c.find((x) => FILLS.includes(x.n));
    if (!e) return null;
    if (e.n === 'noFill') return { type: 'none' };
    if (e.n === 'grpFill') return group || { type: 'none' };
    if (e.n === 'solidFill') {
      const c = colorOf(e, this.scheme, ph);
      return c ? { type: 'solid', ...c } : { type: 'none' };
    }
    if (e.n === 'pattFill') {
      this.note('模様の塗りを単色に変換');
      return { type: 'solid', ...(colorOf(kid(e, 'fgClr'), this.scheme, ph) || { c: '#808080', a: 1 }) };
    }
    if (e.n === 'blipFill') return { type: 'blip', el: e, part };
    const stops = kids(kid(e, 'gsLst'), 'gs').map((g) => ({ p: pct(g.a.pos), ...(colorOf(g, this.scheme, ph) || { c: '#000000', a: 1 }) })).sort((a, b) => a.p - b.p);
    if (!stops.length) return { type: 'none' };
    if (stops.length < 2 || stops.every((x) => x.c === stops[0].c && x.a === stops[0].a)) return { type: 'solid', c: stops[0].c, a: stops[0].a };
    return { type: 'grad', stops, center: !!kid(e, 'path'), ang: num(kid(e, 'lin')?.a.ang) / 60000 };
  }

  // テーマの塗り（fillRef・bgRef）
  refFill(ref) {
    const idx = num(ref?.a.idx);
    if (!idx) return null;
    const list = idx > 1000 ? kid(this.fmt, 'bgFillStyleLst') : kid(this.fmt, 'fillStyleLst');
    const e = list?.c[(idx > 1000 ? idx - 1000 : idx) - 1];
    return e ? this.fill({ c: [e] }, this.theme, colorOf(ref, this.scheme)) : null;
  }

  // 線。els：強い順の ln、ref：テーマの線（lnRef）。{ c, a, width（pt）, dash, head, headSize } か null
  line(els, ref) {
    const idx = num(ref?.a.idx);
    const base = idx ? kid(this.fmt, 'lnStyleLst')?.c[idx - 1] : null;
    const ph = colorOf(ref, this.scheme);
    const all = [...els, base].filter(Boolean);
    let fill = null;
    for (const e of all) if ((fill = this.fill(e, null, ph))) break;
    if (!fill || fill.type === 'none' || fill.type === 'blip') return null;
    const col = fill.type === 'grad' ? fill.stops[0] : fill;
    if (fill.type === 'grad') this.note('線のグラデーションを単色に変換');
    if (!(col.a > 0)) return null;
    const width = num(all.find((e) => e.a.w != null)?.a.w, 9525) / EMU_PT;
    if (!(width > 0)) return null;
    const get = (n) => all.map((e) => kid(e, n)).find(Boolean);
    const cust = kid(get('custDash'), 'ds');
    const prst = get('prstDash')?.a.val;
    const gap = cust ? pct(cust.a.sp) : DASH[prst] || 0;
    const [h, t] = ['headEnd', 'tailEnd'].map((n) => get(n)).map((e) => (e && e.a.type && e.a.type !== 'none' ? e : null));
    return { c: col.c, a: col.a, width, dash: gap * width, head: h && t ? 'both' : h ? 'start' : t ? 'end' : 'none', headSize: (t || h)?.a.w || 'med' };
  }

  border(ln) {
    return { width: Math.max(0.05, this.pt(ln.width)), color: ln.c, ...(ln.dash ? { dash: this.pt(ln.dash) } : {}) };
  }

  gradText(f) {
    if (f.stops.some((x) => x.a < 1)) this.note('グラデーションの透明度を削除');
    const dirs = ['right', 'right-down', 'down', 'left-down', 'left', 'left-up', 'up', 'right-up'];
    const dir = f.center ? 'center' : dirs[((Math.round(f.ang / 45) % 8) + 8) % 8];
    return `gradient(rgb, ${dir}, ${f.stops.map((x) => `${x.c} ${+(x.p * 100).toFixed(1)}%`).join(', ')})`;
  }

  glow(el) {
    const g = kid(el, 'effectLst', 'glow');
    const c = g && colorOf(g, this.scheme);
    return c && num(g.a.rad) > 0 ? { color: c.c, size: this.pt(num(g.a.rad) / EMU_PT), opacity: +c.a.toFixed(2) } : null;
  }

  // ---------------------------------------------------------------- 画像
  // blipFill の画像の仮の名前。表示できない形式・外部へのリンクなら null
  picture(fillEl, part) {
    const target = part?.rels.get(kid(fillEl, 'blip')?.a['r:embed'])?.target;
    return target && PICS.test(target) ? this.fileKey(target, { part: target }) : null;
  }

  // 塗りの画像が、w × h の枠の中で占める場所と、元の画像の中の範囲
  blipBox(fillEl, w, h) {
    const side = (el, n) => pct(el?.a[n]);
    const src = kid(fillEl, 'srcRect');
    const fr = kid(fillEl, 'stretch', 'fillRect');
    const axis = (a, b, len) => {
      const [d0, d1] = [side(fr, a), 1 - side(fr, b)]; // 枠の中で画像を広げる範囲
      const [s0, s1] = [side(src, a), 1 - side(src, b)]; // その範囲に入れる、元の画像の範囲
      const k = (s1 - s0) / (d1 - d0);
      if (!(k > 0)) return { p: 0, len, c: [0, 1] };
      const at = (s) => d0 + (s - s0) / k;
      const v0 = Math.max(0, d0, at(0));
      const v1 = Math.min(1, d1, at(1));
      if (!(v1 > v0)) return { p: 0, len, c: [0, 1] };
      return { p: v0 * len, len: (v1 - v0) * len, c: [s0 + (v0 - d0) * k, s0 + (v1 - d0) * k].map((v) => Math.max(0, Math.min(1, +v.toFixed(5)))) };
    };
    const x = axis('l', 'r', w);
    const y = axis('t', 'b', h);
    const crop = [x.c[0], y.c[0], x.c[1], y.c[1]];
    return { x: x.p, y: y.p, w: x.len, h: y.len, crop: crop.every((v, i) => v === [0, 0, 1, 1][i]) ? null : crop };
  }

  // 枠の中の一部（左上からの位置と大きさ）の枠。回転・裏返しを含めて位置を決める
  sub(f, b) {
    let dx = b.x + b.w / 2 - f.w / 2;
    let dy = b.y + b.h / 2 - f.h / 2;
    if (f.fh) dx = -dx;
    if (f.fv) dy = -dy;
    [dx, dy] = spin(dx, dy, f.rot);
    return { ...f, cx: f.cx + dx, cy: f.cy + dy, w: b.w, h: b.h };
  }

  place(f) {
    const rot = +((((f.rot % 360) + 360) % 360).toFixed(2));
    return {
      x: +((f.cx - f.w / 2) * this.unitPer + (this.ox || 0)).toFixed(4),
      y: +((f.cy - f.h / 2) * this.unitPer + (this.oy || 0)).toFixed(4),
      w: Math.max(0.001, this.len(f.w)),
      h: Math.max(0.001, this.len(f.h)),
      ...(rot ? { rotate: rot } : {}),
    };
  }

  // 画像を 1 つ置く。置けなければ、同じ場所に空の画像ボックスを置く
  image(f, fillEl, part, ln, what = '画像') {
    const src = this.picture(fillEl, part);
    if (!src) return this.blank(f, `${what}の形式が非対応のため、空の画像ボックスを配置`);
    const b = this.blipBox(fillEl, f.w, f.h);
    const blip = kid(fillEl, 'blip');
    const lum = kid(blip, 'lum');
    const alpha = kid(blip, 'alphaModFix');
    const adj = {
      image_brightness: Math.round(pct(lum?.a.bright) * 100),
      image_contrast: Math.round(pct(lum?.a.contrast) * 100),
      image_transparency: alpha ? Math.round((1 - pct(alpha.a.amt, 1)) * 100) : 0,
    };
    // crop は、裏返した後の画像の中の範囲で書く
    const c = b.crop && [f.fh ? 1 - b.crop[2] : b.crop[0], f.fv ? 1 - b.crop[3] : b.crop[1], f.fh ? 1 - b.crop[0] : b.crop[2], f.fv ? 1 - b.crop[1] : b.crop[3]].map((v) => +v.toFixed(5));
    this.free.push({
      image_box: true,
      ...this.place(this.sub(f, b)),
      image: src,
      fit: 'stretch',
      image_padding: 0,
      ...(c ? { crop: c } : {}),
      ...(f.fv ? { image_rotate: 180 } : {}),
      ...(f.fh !== f.fv ? { image_flip: true } : {}),
      ...Object.fromEntries(Object.entries(adj).filter(([, v]) => v)),
      ...(ln ? { image_border: this.border(ln) } : {}),
    });
  }

  blank(f, msg) {
    this.note(msg);
    if (f.w > 0 && f.h > 0) this.free.push({ image_box: true, ...this.place(f) });
  }

  // ---------------------------------------------------------------- 図形の木
  tree(el, ctx, wrap = (f) => f, group = null) {
    for (const e0 of el?.c || []) {
      let list = [e0];
      if (e0.n === 'AlternateContent') {
        // 新しい機能の図形：代わりの絵（Fallback）があれば使う。新しい種類のグラフの代わりは、説明の文だけなので使わない
        const ch = kid(e0, 'Choice');
        const fb = kid(e0, 'Fallback');
        const newChart = find(ch, 'graphicData')?.a.uri?.includes('chartex');
        list = (!newChart && fb?.c.length ? fb : ch)?.c || [];
      }
      for (const e of list) {
        const nv = e.c.find((x) => /^nv\w*Pr$/.test(x.n));
        if (on(kid(nv, 'cNvPr')?.a.hidden)) continue;
        const ph = kid(nv, 'nvPr', 'ph');
        if (ctx.below && ph) continue;
        if (e.n === 'grpSp') {
          const pr = kid(e, 'grpSpPr');
          const x = kid(pr, 'xfrm');
          const f = frameOf(x);
          const g = f && { ...f, chx: num(kid(x, 'chOff')?.a.x), chy: num(kid(x, 'chOff')?.a.y), chw: num(kid(x, 'chExt')?.a.cx, f.w), chh: num(kid(x, 'chExt')?.a.cy, f.h) };
          this.tree(e, ctx, g ? (q) => wrap(intoGroup(q, g)) : wrap, this.fill(pr, ctx.part, null, group) || group);
        } else if (e.n === 'pic') this.pic(e, ctx, wrap, ph);
        else if (e.n === 'sp' || e.n === 'cxnSp') this.shape(e, ctx, wrap, ph, group);
        else if (e.n === 'graphicFrame') this.graphic(e, ctx, wrap);
        else if (e.n === 'contentPart') this.note('手書きの線は非対応');
      }
    }
  }

  // 場所だけの枠（プレースホルダー）の、レイアウトとマスターでの定義 [レイアウト, マスター]
  bases(ph) {
    if (!ph) return [];
    const list = (p) => (kid(p?.xml, 'cSld', 'spTree')?.c || []).map((e) => ({ e, ph: kid(e.c.find((x) => /^nv\w*Pr$/.test(x.n)), 'nvPr', 'ph') })).filter((x) => x.ph);
    const type = ph.a.type || 'obj';
    const L = list(this.layout);
    const same = (t) => (TITLE.includes(t) ? 'title' : t || 'obj');
    const lay = (ph.a.idx != null && L.find((x) => x.ph.a.idx === ph.a.idx)) || L.find((x) => same(x.ph.a.type) === same(type)) || null;
    const t = lay?.ph.a.type || type;
    const mt = TITLE.includes(t) ? 'title' : ['dt', 'ftr', 'sldNum'].includes(t) ? t : 'body';
    const mas = list(this.master).find((x) => (x.ph.a.type || 'body') === mt);
    return [lay?.e, mas?.e].filter(Boolean);
  }

  pic(e, ctx, wrap, ph) {
    const pr = kid(e, 'spPr');
    const f = frameOf(kid(pr, 'xfrm')) || this.bases(ph).map((b) => frameOf(kid(b, 'spPr', 'xfrm'))).find(Boolean);
    if (!f) return;
    const g = kid(pr, 'prstGeom')?.a.prst;
    if ((g && g !== 'rect') || kid(pr, 'custGeom')) this.note('画像の形（角丸など）を四角に変換');
    if (this.glow(pr)) this.note('画像の光彩を削除');
    this.image(wrap(f), kid(e, 'blipFill'), ctx.part, this.line([kid(pr, 'ln')], kid(e, 'style', 'lnRef')));
  }

  graphic(e, ctx, wrap) {
    const f0 = frameOf(kid(e, 'xfrm'));
    if (!f0) return;
    const f = wrap(f0);
    const data = find(e, 'graphicData');
    const uri = data?.a.uri || '';
    const tbl = kid(data, 'tbl');
    if (tbl) return this.table(tbl, f);
    if (uri.endsWith('/diagram')) {
      const rel = kid(data, 'relIds')?.a['r:dm'];
      const id = find(this.dataModels.get(rel)?.xml, 'dataModelExt')?.a.relId;
      const dr = this.drawings.get(id) || (this.drawings.size === 1 ? [...this.drawings.values()][0] : null);
      const tree = kid(dr?.xml, 'spTree');
      if (tree) {
        this.note('SmartArt を個別の図形に変換');
        return this.tree(tree, { part: dr }, (q) => wrap({ ...q, cx: q.cx + f0.cx - f0.w / 2, cy: q.cy + f0.cy - f0.h / 2 }));
      }
      return this.blank(f, 'SmartArt を画像に変換できないため、空の画像ボックスを配置');
    }
    const pic = find(data, 'pic');
    if (pic) return this.image(f, kid(pic, 'blipFill'), ctx.part, null, '埋め込みオブジェクトの画像');
    this.blank(f, uri.includes('chart') ? 'グラフを画像に変換できないため、空の画像ボックスを配置' : '埋め込みオブジェクトを画像に変換できないため、空の画像ボックスを配置');
  }

  shape(e, ctx, wrap, ph, group) {
    const bases = this.bases(ph);
    const prs = [e, ...bases].map((x) => kid(x, 'spPr')).filter(Boolean);
    const f0 = prs.map((p) => frameOf(kid(p, 'xfrm'))).find(Boolean);
    if (!f0) return;
    const f = wrap(f0);
    const style = kid(e, 'style');
    let fill = null;
    for (const p of prs) if ((fill = this.fill(p, ctx.part, null, group))) break;
    fill ||= this.refFill(kid(style, 'fillRef')) || { type: 'none' };
    if (fill.type === 'solid' && !(fill.a > 0)) fill = { type: 'none' };
    const ln = this.line(prs.map((p) => kid(p, 'ln')).filter(Boolean), kid(style, 'lnRef'));
    const glow = this.glow(prs[0]);
    const geomEl = prs.map((p) => p.c.find((x) => x.n === 'prstGeom' || x.n === 'custGeom')).find(Boolean);
    const [w, h] = [f.w / EMU_PT, f.h / EMU_PT];
    const av = {};
    for (const g of kids(kid(geomEl, 'avLst'), 'gd')) av[g.a.name] = num(String(g.a.fmla).replace(/^val\s+/, ''));
    const prst = geomEl?.n === 'custGeom' ? null : geomEl?.a.prst || 'rect';

    // 線（コネクタと、塗りの無い開いた 1 本の線）
    const con = prst ? connectorPts(prst, w, h, av) : null;
    const cust = prst ? null : customPath(geomEl, w, h, f.w, f.h);
    const open = con || (cust?.open && fill.type === 'none' ? { pts: cust.verts, curve: cust.curve } : null);
    if (open) {
      if (ln) this.lineItem(f, open, ln, glow);
      return;
    }

    const text = this.text(kid(e, 'txBody'), { ph, bases, style, isBox: true });
    const opaque = (c) => c.type === 'none' || (c.type === 'solid' && c.a >= 0.995) || (c.type === 'grad' && c.stops.every((x) => x.a >= 0.995));
    const plainLine = !ln || ln.a >= 0.995;
    if (fill.type === 'blip') {
      if (prst !== 'rect') this.note('画像の形（角丸など）を四角に変換');
      if (glow) this.note('画像の光彩を削除');
      this.image(f, fill.el, fill.part, ln);
      if (text) this.textItem(f, text, [0, 0, 0, 0]);
      return;
    }
    const paint = fill.type === 'none' ? null : fill.type === 'grad' ? this.gradText.bind(this, fill) : () => fill.c;
    if (prst === 'rect' && opaque(fill) && plainLine) {
      const look = { ...(paint ? { fill: paint() } : {}), ...(ln ? { border: this.border(ln) } : {}) };
      const lit = glow && (paint || ln) ? { glow } : {};
      // 文字の向きが図形と違うとき（縦書きなど）と、図形に光彩があるときは、図形と文字を別々に置く
      if (text && !lit.glow && (!text.turn || (!paint && !ln))) return this.textItem(f, text, [0, 0, 0, 0], { ...(look.fill ? { background: look.fill } : {}), ...(ln ? { border: look.border } : {}) });
      if (paint || ln) this.free.push({ shape: 'rect', ...this.place(f), ...look, ...lit });
      if (text) this.textItem(f, text, [0, 0, 0, 0]);
      return;
    }
    const arrow = /^(right|left|up|down)Arrow$/.exec(prst || '');
    if (arrow && !text && opaque(fill) && plainLine && (paint || ln)) {
      const flip = { right: 'left', left: 'right', up: 'down', down: 'up' };
      let dir = arrow[1];
      if (dir === 'left' || dir === 'right' ? f.fh : f.fv) dir = flip[dir];
      const [L, T] = dir === 'up' || dir === 'down' ? [f.h, f.w] : [f.w, f.h];
      this.free.push({
        shape: 'arrow', ...this.place(f), dir,
        head: this.len(Math.min(L, ((av.adj2 ?? 50000) / 100000) * Math.min(f.w, f.h))),
        shaft: this.len(Math.min(1, (av.adj1 ?? 50000) / 100000) * T),
        ...(paint ? { fill: paint() } : {}), ...(ln ? { border: this.border(ln) } : {}), ...(glow ? { glow } : {}),
      });
      return;
    }
    // slide-creator に無い形・透けた塗り：SVG の絵にする
    let geom = cust || presetPath(prst, w, h, av);
    if (!geom) {
      this.note('非対応の図形を四角に変換');
      geom = presetPath('rect', w, h, {});
    }
    const drawn = (paint || ln) && geom.d.some((x) => x.d) && w > 0 && h > 0;
    if (!drawn) {
      if (text) this.textItem(f, text, geom.inset);
      return;
    }
    const gl = glow && { ...glow, size: glow.size / this.k }; // 絵の中の長さは、スライドの倍率を掛ける前の pt
    const m = (ln ? ln.width / 2 : 0) + (gl ? gl.size : 0); // 線の太さの半分と光彩だけ、枠の外に出る
    const src = this.fileKey(`svg${JSON.stringify([geom.d, fill, ln, w, h, f.fh, f.fv, gl])}`, { svg: svgOf(geom.d, fill, ln, w, h, m, f.fh, f.fv, gl) });
    const big = { ...f, w: f.w + 2 * m * EMU_PT, h: f.h + 2 * m * EMU_PT };
    const pic = { image: src, fit: 'stretch', image_padding: 0 };
    if (text && !text.turn) this.textItem(big, text, geom.inset.map((v) => v + m), pic);
    else {
      this.free.push({ image_box: true, ...this.place(big), ...pic });
      if (text) this.textItem(f, text, geom.inset);
    }
  }

  lineItem(f, { pts, curve }, ln, glow) {
    const out = [];
    for (const [px, py] of pts) {
      let dx = px * EMU_PT - f.w / 2;
      let dy = py * EMU_PT - f.h / 2;
      if (f.fh) dx = -dx;
      if (f.fv) dy = -dy;
      [dx, dy] = spin(dx, dy, f.rot);
      out.push(+((f.cx + dx) * this.unitPer + (this.ox || 0)).toFixed(4), +((f.cy + dy) * this.unitPer + (this.oy || 0)).toFixed(4));
    }
    if (ln.a < 0.995) this.note('線の透明度を削除');
    this.free.push({
      arrow: out,
      ...(curve && pts.length > 2 ? { curve: true } : {}),
      width: Math.max(0.05, this.pt(ln.width)),
      color: ln.c,
      head: ln.head,
      ...(ln.head !== 'none' ? { head_size: ['sm', 'med', 'lg'].includes(ln.headSize) ? ln.headSize : 'med' } : {}),
      ...(ln.dash ? { dash: this.pt(ln.dash) } : {}),
      ...(glow ? { glow } : {}),
    });
  }

  // ---------------------------------------------------------------- 文字
  // テーマのフォントの名前（+mn-lt など）を、実際の名前にする
  face(v) {
    const m = /^\+(mj|mn)-(lt|ea|cs)$/.exec(v || '');
    if (!m) return v || null;
    const set = kid(this.fontScheme, m[1] === 'mj' ? 'majorFont' : 'minorFont');
    if (m[2] === 'ea') return kid(set, 'ea')?.a.typeface || kids(set, 'font').find((x) => x.a.script === 'Jpan')?.a.typeface || null;
    return kid(set, 'latin')?.a.typeface || null;
  }

  // 文字の設定。文字が無ければ null。{ text, font, align, valign, line_height, pad（pt。上右下左）, turn, wrap, wide（いちばん長い段落の幅 pt）}
  text(body, { ph, bases = [], style, table, cell } = {}) {
    if (!body) return null;
    const type = ph && (ph.a.type || kid(bases[0]?.c.find((x) => /^nv\w*Pr$/.test(x.n)), 'nvPr', 'ph')?.a.type || 'obj');
    const tx = kid(this.master?.xml, 'txStyles');
    const master = !ph || ['dt', 'ftr', 'sldNum'].includes(type) ? null : TITLE.includes(type) ? kid(tx, 'titleStyle') : kid(tx, 'bodyStyle');
    const bodies = [body, ...bases.map((b) => kid(b, 'txBody'))].filter(Boolean);
    const lists = [ph ? null : this.defaultText, ph && !master ? kid(tx, 'otherStyle') : master, ...bodies.map((b) => kid(b, 'lstStyle')).reverse()].filter(Boolean);
    // 弱い順。図形のスタイル（fontRef）と表のスタイルは、既定の文字の設定より強く、図形自身の設定より弱い
    const ref = kid(style, 'fontRef');
    const refRun = ref && {
      n: 'defRPr', a: {}, t: '',
      c: [...(ref.c.length ? [{ n: 'solidFill', a: {}, c: ref.c, t: '' }] : []), ...(ref.a.idx === 'major' ? [{ n: 'latin', a: { typeface: '+mj-lt' }, c: [], t: '' }, { n: 'ea', a: { typeface: '+mj-ea' }, c: [], t: '' }] : [])],
    };
    const bodyPr = bodies.map((b) => kid(b, 'bodyPr')).filter(Boolean);
    const bp = (n) => bodyPr.find((b) => b.a[n] != null)?.a[n];
    const fit = kid(bodyPr[0], 'normAutofit');
    const scale = pct(fit?.a.fontScale, 1);
    const tight = pct(fit?.a.lnSpcReduction, 0);

    const paras = kids(body, 'p').map((p) => {
      const pPr = kid(p, 'pPr');
      const lvl = `lvl${num(pPr?.a.lvl) + 1}pPr`;
      const levels = lists.map((l) => kid(l, lvl) || kid(l, 'defPPr')).filter(Boolean);
      const nBase = lists[0] === this.defaultText ? 1 : 0;
      const chain = [...levels, pPr].filter(Boolean);
      const last = (fn) => chain.map(fn).filter((v) => v != null).pop();
      const defs = levels.map((l) => kid(l, 'defRPr'));
      defs.splice(nBase, 0, refRun, table);
      const runs = [];
      for (const r of p.c) {
        if (r.n === 'br') runs.push({ br: true });
        else if (r.n === 'r' || r.n === 'fld') {
          const t = (kid(r, 't')?.t || '').replace(/_x000B_/gi, '\v');
          if (t) t.split(/[\v\n]/).forEach((x, i) => runs.push(...(i ? [{ br: true }] : []), ...(x ? [{ t: x, ...this.runProps([...defs, kid(r, 'rPr')].filter(Boolean), scale) }] : [])));
        } else if (r.n === 'm' || r.n === 'AlternateContent') this.note('数式は非対応');
      }
      const end = this.runProps([...defs, kid(p, 'endParaRPr')].filter(Boolean), scale);
      const size = Math.max(...runs.filter((r) => !r.br).map((r) => r.size), 0) || end.size;
      const spc = (n) => {
        const e = last((x) => kid(x, n));
        return e ? { pct: kid(e, 'spcPct') && pct(kid(e, 'spcPct').a.val), pts: kid(e, 'spcPts') && num(kid(e, 'spcPts').a.val) / 100 } : null;
      };
      const gap = (s) => (s?.pts ?? (s?.pct ? s.pct * size * 1.2 : 0)) * (s?.pts != null ? scale : 1);
      const ls = spc('lnSpc');
      return {
        runs, end, size,
        algn: last((x) => x.a.algn) || 'l',
        bullet: last((x) => x.c.find((c) => BULLETS.includes(c.n))),
        lvl: num(pPr?.a.lvl),
        line: ls?.pts != null ? (ls.pts * scale) / size : Math.max(0.1, (ls?.pct ?? 1) - tight) * 1.2,
        before: gap(spc('spcBef')), after: gap(spc('spcAft')),
      };
    });
    const real = paras.filter((p) => p.runs.some((r) => r.t && r.t.trim()));
    if (!real.length) return null;

    // いちばん多い書式をボックスの書式にし、違うところだけに印を付ける
    const runs = real.flatMap((p) => p.runs.filter((r) => r.t));
    const top = (arr, key) => {
      const n = new Map();
      for (const x of arr) n.set(key(x), (n.get(key(x)) || 0) + (x.t?.length ?? 1));
      return [...n].sort((a, b) => b[1] - a[1])[0][0];
    };
    const base = {
      size: top(runs, (r) => r.size), color: top(runs, (r) => r.color), bold: runs.every((r) => r.b), italic: runs.every((r) => r.i),
      family: top(runs, (r) => r.latin), ea: top(runs, (r) => r.ea), glow: top(runs, (r) => JSON.stringify(r.glow)),
    };
    if (runs.some((r) => (r.latin !== base.family && /[!-~]/.test(r.t)) || (r.ea !== base.ea && JA.test(r.t)))) this.note('1 つのボックスの中の複数のフォントを 1 つに統一');
    if (runs.some((r) => r.strike)) this.note('取り消し線を削除');
    const align = top(real, (p) => p.algn);
    if (real.some((p) => p.algn !== align)) this.note('1 つのボックスの中の複数の揃え方を 1 つに統一');
    if (real.some((p) => p.lvl > 0 && p.bullet && p.bullet.n !== 'buNone')) this.note('複数レベルの箇条書きを 1 レベルに変更');
    const count = {};
    const text = paras.map((p, i) => {
      const some = p.runs.some((r) => r.t);
      const bu = some && p.bullet && p.bullet.n !== 'buNone' ? p.bullet : null;
      // 番号付きの箇条書きは、番号を文字として書く
      for (const l of Object.keys(count)) if (+l > p.lvl || (+l === p.lvl && bu?.n !== 'buAutoNum' && some)) delete count[l];
      let head = '';
      if (bu?.n === 'buAutoNum') {
        count[p.lvl] = (count[p.lvl] ?? num(bu.a.startAt, 1) - 1) + 1;
        head = autoNum(count[p.lvl], bu.a.type);
      } else if (bu) head = '<li>';
      const sp = i ? this.pt(paras[i - 1].after + p.before) : 0;
      return `${sp > 0 ? `<space ${sp}>` : ''}${head}${p.runs.map((r) => (r.br ? '<br>' : this.runText(r, base))).join('')}`;
    }).join('\n');

    const vert = bp('vert') || cell?.vert;
    const turn = vert === 'vert270' ? 270 : vert && vert !== 'horz' ? 90 : 0;
    if (vert && !['horz', 'vert', 'vert270'].includes(vert)) this.note('縦書きの文字を、横書きのまま 90 度回転して配置');
    const ins = cell?.pad || ['tIns', 'rIns', 'bIns', 'lIns'].map((n) => num(bp(n), n === 'tIns' || n === 'bIns' ? 45720 : 91440) / EMU_PT);
    const wide = Math.max(...real.map((p) => {
      let w = 0;
      let m = 0;
      for (const r of p.runs) {
        if (r.br) w = 0;
        else for (const ch of r.t) w += r.size * (JA.test(ch) ? 1 : /[MWmw@%]/.test(ch) ? 0.9 : /[iljtfI.,:;'| ]/.test(ch) ? 0.32 : 0.6);
        m = Math.max(m, w);
      }
      return m;
    }));
    return {
      text, turn, pad: ins, wrap: bp('wrap') !== 'none', wide,
      font: {
        size: this.pt(base.size), color: base.color, family: base.family || 'Arial', family_ja: base.ea || (base.family && JA.test(base.family) ? base.family : 'BIZ UDPゴシック'),
        ...(base.bold ? { bold: true } : {}), ...(base.italic ? { italic: true } : {}), ...(base.glow && base.glow !== 'null' ? { glow: JSON.parse(base.glow) } : {}),
      },
      align: align === 'ctr' ? 'center' : align === 'r' ? 'right' : 'left',
      valign: V_OF[cell?.anchor || bp('anchor')] || 'top',
      line_height: +top(real, (p) => +p.line.toFixed(3)),
    };
  }

  // 文字の区切りの書式。defs は弱い順
  runProps(defs, scale) {
    const attr = (n) => defs.map((d) => d.a[n]).filter((v) => v != null).pop();
    const el = (n) => defs.map((d) => kid(d, n)).filter(Boolean).pop();
    const withFill = defs.filter((d) => d.c.some((x) => FILLS.includes(x.n))).pop();
    const link = kid(defs[defs.length - 1], 'hlinkClick');
    const own = defs[defs.length - 1].c.some((x) => FILLS.includes(x.n));
    let color = '#000000';
    if (link && !own && this.scheme('hlink')) color = `#${this.scheme('hlink')}`;
    else if (withFill) {
      const f = this.fill(withFill);
      if (f.type === 'solid') color = f.c;
      else if (f.type === 'grad') color = `gradient(rgb, right, ${f.stops.map((x) => `${x.c} ${+(x.p * 100).toFixed(1)}%`).join(', ')})`;
    } else if (this.scheme('tx1')) color = `#${this.scheme('tx1')}`;
    const bl = num(attr('baseline'));
    const u = attr('u');
    return {
      size: +((num(attr('sz'), 1800) / 100) * scale).toFixed(2),
      b: on(attr('b')), i: on(attr('i')), u: link || (u && u !== 'none') ? (/^dbl|Dbl$/.test(u || '') ? 'double' : 'single') : null,
      sup: bl > 0, sub: bl < 0, color, caps: attr('cap') === 'all', strike: !!attr('strike') && attr('strike') !== 'noStrike',
      latin: this.face(el('latin')?.a.typeface || '+mn-lt'), ea: this.face(el('ea')?.a.typeface || '+mn-ea'), glow: this.glow(defs[defs.length - 1]),
    };
  }

  runText(r, base) {
    // layout.yaml の印と同じ形の文字は、印として読まれないように、見えない文字をはさむ
    let t = (r.caps ? r.t.toUpperCase() : r.t).replace(/<(?=\/?(?:b|i|sup|sub|u|br|li|space|size|color|glow)\b)/gi, '<\u200b');
    if (!t.trim()) return t;
    if (r.sup) t = `<sup>${t}</sup>`;
    else if (r.sub) t = `<sub>${t}</sub>`;
    if (r.i && !base.italic) t = `<i>${t}</i>`;
    if (r.b && !base.bold) t = `<b>${t}</b>`;
    if (r.u) t = `<u${r.u === 'double' ? ' double' : ''}>${t}</u>`;
    if (r.glow && JSON.stringify(r.glow) !== base.glow) t = `<glow color="${r.glow.color}" size="${r.glow.size}" opacity="${r.glow.opacity}">${t}</glow>`;
    if (r.size !== base.size) t = `<size ${this.pt(r.size)}>${t}</size>`;
    if (r.color !== base.color) t = `<color ${r.color}>${t}</color>`;
    return t;
  }

  // 文字のボックス。inset：図形の中で文字を置く範囲（pt。上右下左）、look：背景・枠線・後ろの絵
  textItem(f, t, inset, look = {}) {
    let pad = t.pad.map((v, i) => v + inset[i]);
    let g = { ...f };
    if (t.turn) {
      const [a, b, c, d] = pad;
      pad = t.turn === 270 ? [d, a, b, c] : [b, c, d, a];
      g = { ...g, w: f.h, h: f.w, rot: f.rot + t.turn };
    }
    // 折り返さない設定の文字は、フォントの違いで折り返さないように、枠を文字の幅まで広げる（揃えてある側は動かさない）
    const need = (t.wide * 1.1 + pad[1] + pad[3]) * EMU_PT;
    if (!t.wrap && !Object.keys(look).length && need > g.w) {
      const d = (need - g.w) / 2;
      const [dx, dy] = spin(t.align === 'left' ? d : t.align === 'right' ? -d : 0, 0, g.rot);
      g = { ...g, cx: g.cx + dx, cy: g.cy + dy, w: need };
    }
    this.free.push({
      ...this.place(g),
      ...look,
      ...(look.image ? {} : { fixed_size: true }), // 開いたときに、文字の大きさまで縮めない（帯が短くなったり、中央揃えの文字がずれたりする）
      text: t.text,
      font: t.font,
      align: t.align,
      valign: t.valign,
      line_height: t.line_height,
      para_space: 0,
      padding: pad.map((v) => this.len(Math.max(0, v) * EMU_PT)),
    });
  }

  // ---------------------------------------------------------------- 表：マスごとの文字のボックスと、罫線
  table(tbl, f) {
    const pr = kid(tbl, 'tblPr');
    const id = kid(pr, 'tableStyleId')?.t.trim();
    const st = id && (kids(this.tableStyles, 'tblStyle').find((x) => x.a.styleId === id) || (id === '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}' ? MEDIUM2() : null));
    const cols = kids(kid(tbl, 'tblGrid'), 'gridCol').map((g) => num(g.a.w));
    const rows = kids(tbl, 'tr');
    const [nr, nc] = [rows.length, cols.length];
    if (!nr || !nc) return;
    const cum = (a) => a.reduce((o, v) => [...o, o[o.length - 1] + v], [0]);
    const X = cum(cols);
    const Y = cum(rows.map((r) => num(r.a.h)));
    const flag = (n) => on(pr?.a[n]);
    const partsAt = (r, c) => {
      const out = ['wholeTbl'];
      const rb = r - (flag('firstRow') ? 1 : 0);
      const cb = c - (flag('firstCol') ? 1 : 0);
      if (flag('bandCol') && cb >= 0) out.push(cb % 2 ? 'band2V' : 'band1V');
      if (flag('bandRow') && rb >= 0) out.push(rb % 2 ? 'band2H' : 'band1H');
      if (flag('firstCol') && c === 0) out.push('firstCol');
      if (flag('lastCol') && c === nc - 1) out.push('lastCol');
      if (flag('firstRow') && r === 0) out.push('firstRow');
      if (flag('lastRow') && r === nr - 1) out.push('lastRow');
      return out.map((n) => [n, kid(st, n)]).filter((x) => x[1]);
    };
    const edges = new Map(); // "h 行 列" / "v 列 行" → 線（下の値ほど強い）
    const styleLine = (el) => el && (kid(el, 'lnRef') ? this.line([], kid(el, 'lnRef')) : kid(el, 'ln') ? this.line([kid(el, 'ln')]) : undefined);
    rows.forEach((tr, r) => kids(tr, 'tc').forEach((tc, c) => {
      if (on(tc.a.hMerge) || on(tc.a.vMerge) || c >= nc) return;
      const cs = Math.min(num(tc.a.gridSpan, 1), nc - c);
      const rs = Math.min(num(tc.a.rowSpan, 1), nr - r);
      const tp = kid(tc, 'tcPr');
      const parts = partsAt(r, c);
      let fill = this.fill(tp);
      let table = null;
      for (const [n, p] of parts) {
        const ts = kid(p, 'tcTxStyle');
        const col = colorOf(ts, this.scheme) || colorOf(kid(ts, 'fontRef'), this.scheme);
        const a = { ...(table?.a || {}), ...(ts?.a.b === 'on' ? { b: '1' } : {}), ...(ts?.a.i === 'on' ? { i: '1' } : {}) };
        table = { n: 'rPr', a, t: '', c: col ? [{ n: 'solidFill', a: {}, t: '', c: [{ n: 'srgbClr', a: { val: col.c.slice(1) }, c: [], t: '' }] }] : table?.c || [] };
        // 罫線。内側の線（insideH・insideV）は、その範囲の端でないところに付く
        const whole = n === 'wholeTbl';
        const rowPart = /Row$|H$/.test(n);
        const colPart = /Col$|V$/.test(n);
        const bd = kid(p, 'tcStyle', 'tcBdr');
        const set = (key, el) => {
          const l = styleLine(el);
          if (l !== undefined) edges.set(key, l);
        };
        for (let i = c; i < c + cs; i++) {
          set(`h ${r} ${i}`, kid(bd, (whole || colPart) && r > 0 ? 'insideH' : 'top'));
          set(`h ${r + rs} ${i}`, kid(bd, (whole || colPart) && r + rs < nr ? 'insideH' : 'bottom'));
        }
        for (let j = r; j < r + rs; j++) {
          set(`v ${c} ${j}`, kid(bd, (whole || rowPart) && c > 0 ? 'insideV' : 'left'));
          set(`v ${c + cs} ${j}`, kid(bd, (whole || rowPart) && c + cs < nc ? 'insideV' : 'right'));
        }
      }
      if (!fill) {
        for (const [, p] of [...parts].reverse()) {
          const s = kid(p, 'tcStyle');
          fill = this.fill(kid(s, 'fill')) || (kid(s, 'fillRef') ? this.refFill(kid(s, 'fillRef')) : null);
          if (fill) break;
        }
      }
      // マス自身に書いた罫線は、後で上書きする（隣のマスのスタイルより強い）
      const own = (key, el) => el && el.c.some((x) => FILLS.includes(x.n)) && (this.ownEdges ||= new Map()).set(key, this.line([el]) ?? this.ownEdges.get(key) ?? null);
      for (let i = c; i < c + cs; i++) {
        own(`h ${r} ${i}`, kid(tp, 'lnT'));
        own(`h ${r + rs} ${i}`, kid(tp, 'lnB'));
      }
      for (let j = r; j < r + rs; j++) {
        own(`v ${c} ${j}`, kid(tp, 'lnL'));
        own(`v ${c + cs} ${j}`, kid(tp, 'lnR'));
      }
      const w = X[c + cs] - X[c];
      const h = Y[r + rs] - Y[r];
      const left = f.cx - f.w / 2;
      const topY = f.cy - f.h / 2;
      const g = { cx: left + X[c] + w / 2, cy: topY + Y[r] + h / 2, w, h, rot: 0, fh: false, fv: false };
      const pad = [num(tp?.a.marT, 45720), num(tp?.a.marR, 91440), num(tp?.a.marB, 45720), num(tp?.a.marL, 91440)].map((v) => v / EMU_PT);
      const text = this.text(kid(tc, 'txBody'), { table, cell: { pad, anchor: tp?.a.anchor || 't', vert: tp?.a.vert } });
      let bg = null;
      if (fill?.type === 'solid' && fill.a > 0) {
        bg = fill.c;
        if (fill.a < 0.995) this.note('表のセルの塗りの透明度を削除');
      } else if (fill?.type === 'grad') bg = this.gradText(fill);
      if (text && !text.turn) this.textItem(g, text, [0, 0, 0, 0], bg ? { background: bg } : {});
      else {
        if (bg) this.free.push({ shape: 'rect', ...this.place(g), fill: bg });
        if (text) this.textItem(g, text, [0, 0, 0, 0]);
      }
    }));
    for (const [k, v] of this.ownEdges || []) edges.set(k, v);
    this.ownEdges = null;
    // 同じ太さと色で続く罫線は、1 本の線にまとめる
    const draw = (kind, n, m, pt) => {
      for (let i = 0; i <= n; i++) {
        let from = 0;
        for (let j = 0; j < m; j = from) {
          const l = edges.get(`${kind} ${i} ${j}`);
          const sig = JSON.stringify(l);
          from = j + 1;
          while (l && from < m && JSON.stringify(edges.get(`${kind} ${i} ${from}`)) === sig) from++;
          if (!l) continue;
          const [a, b] = [pt(i, j), pt(i, from)];
          this.lineItem({ cx: f.cx, cy: f.cy, w: f.w, h: f.h, rot: 0 }, { pts: [a, b].map((p) => p.map((v) => v / EMU_PT)) }, { ...l, head: 'none' });
        }
      }
    };
    draw('h', nr, nc, (i, j) => [X[j], Y[i]]);
    draw('v', nc, nr, (i, j) => [X[i], Y[j]]);
  }
}

// 番号付きの箇条書きの番号
function autoNum(n, type = 'arabicPeriod') {
  const alpha = (x) => (x > 26 ? alpha(Math.floor((x - 1) / 26)) : '') + String.fromCharCode(97 + ((x - 1) % 26));
  const roman = (x) => [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']].reduce((o, [v, s]) => { while (x >= v) { o += s; x -= v; } return o; }, '');
  if (/^circleNum/.test(type) && n <= 20) return `${String.fromCodePoint(0x245f + n)} `;
  let s = /^alpha/.test(type) ? alpha(n) : /^roman/.test(type) ? roman(n) : String(n);
  if (/^(alpha|roman)Uc/.test(type)) s = s.toUpperCase();
  return `${/ParenBoth$/.test(type) ? `(${s})` : /ParenR$/.test(type) ? `${s})` : /Plain$/.test(type) ? s : `${s}.`} `;
}

// 図形の絵（SVG）。長さは pt。m：線の太さと光彩の分の余白。
// 光彩は、薄い線を太さを変えて重ねて描く（SVG のぼかしは、PowerPoint では表示されないため）
function svgOf(paths, fill, ln, w, h, m, fh, fv, glow) {
  const [W, H] = [w + 2 * m, h + 2 * m];
  const n = (v) => +v.toFixed(3);
  let defs = '';
  let paint = 'fill="none"';
  if (fill.type === 'solid') paint = `fill="${fill.c}"${fill.a < 1 ? ` fill-opacity="${n(fill.a)}"` : ''}`;
  else if (fill.type === 'grad') {
    const stops = fill.stops.map((s) => `<stop offset="${n(s.p)}" stop-color="${s.c}"${s.a < 1 ? ` stop-opacity="${n(s.a)}"` : ''}/>`).join('');
    const a = (fill.ang * Math.PI) / 180;
    const r = (Math.abs(Math.cos(a)) + Math.abs(Math.sin(a))) / 2;
    const at = (q) => [0.5 + q * r * Math.cos(a), 0.5 + q * r * Math.sin(a)].map(n);
    const [p, q] = [at(-1), at(1)];
    defs = fill.center ? `<radialGradient id="g" r="0.7071">${stops}</radialGradient>` : `<linearGradient id="g" x1="${p[0]}" y1="${p[1]}" x2="${q[0]}" y2="${q[1]}">${stops}</linearGradient>`;
    paint = 'fill="url(#g)"';
  }
  const stroke = ln ? `stroke="${ln.c}" stroke-width="${n(ln.width)}" stroke-linejoin="round"${ln.a < 1 ? ` stroke-opacity="${n(ln.a)}"` : ''}${ln.dash ? ` stroke-dasharray="${n(ln.width * 3)} ${n(ln.dash)}"` : ''}` : '';
  const N = 10;
  const each = glow ? 1 - (1 - Math.min(1, glow.opacity) * 0.9) ** (1 / N) : 0;
  const halo = glow
    ? Array.from({ length: N }, (_, i) => paths.filter((p) => p.d).map((p) => `<path d="${p.d}" fill="none" stroke="${glow.color}" stroke-opacity="${n(each)}" stroke-linejoin="round" stroke-width="${n((ln ? ln.width : 0) + (2 * glow.size * (N - i)) / N)}"/>`).join('')).join('')
    : '';
  const body = halo + paths.filter((p) => p.d).map((p) => `<path d="${p.d}" ${p.fill ? paint : 'fill="none"'} fill-rule="evenodd" ${p.stroke ? stroke : ''}/>`).join('');
  // 画像としての大きさは 300 dpi にする（表示の大きさに対して粗いという注意を出さないため）
  const px = (v) => Math.max(1, Math.round((v / 72) * 300));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${px(W)}" height="${px(H)}" viewBox="0 0 ${n(W)} ${n(H)}" preserveAspectRatio="none">${defs ? `<defs>${defs}</defs>` : ''}<g transform="translate(${n(fh ? m + w : m)} ${n(fv ? m + h : m)}) scale(${fh ? -1 : 1} ${fv ? -1 : 1})">${body}</g></svg>`;
}

// 取り込んだスライドの中の、仮の名前（@1 など）の画像の場所を、nameOf(仮の名前) に置き換えた写しを返す。sizeOf(仮の名前) → { w, h }（画素）を渡すと、
// 縦横比が変わらない画像は、縦横比を保つ収め方（contain）にする（後で枠の大きさを変えても、画像がゆがまないように）
export function withFiles(slide, nameOf, sizeOf) {
  const free = slide.free.map((f) => {
    if (!f.image) return f;
    const o = { ...f, image: nameOf(f.image) };
    const nat = !f.text && sizeOf?.(f.image);
    if (nat) {
      const [l, t, r, b] = f.crop || [0, 0, 1, 1];
      if (Math.abs((((r - l) * nat.w) / ((b - t) * nat.h)) / (f.w / f.h) - 1) < 0.01) o.fit = 'contain';
    }
    return o;
  });
  const bg = slide.background;
  return { free, background: bg?.image ? { ...bg, image: nameOf(bg.image) } : bg };
}
