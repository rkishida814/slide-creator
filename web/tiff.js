// TIFF を PNG に変える。Chrome は TIFF を表示できないので、自分で読んで canvas に描く。
// 読めるもの：最初の 1 枚。圧縮なし・LZW・PackBits・Deflate。1/8/16 ビット、白黒・RGB(A)・パレット。ストリップとタイル。

const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8 };

function readIFD(dv, le) {
  const u16 = (o) => dv.getUint16(o, le);
  const u32 = (o) => dv.getUint32(o, le);
  const magic = u16(2);
  if (magic !== 42) throw new Error('TIFF ではありません（BigTIFF は読み込めません）');
  const off = u32(4);
  const n = u16(off);
  const tags = {};
  for (let i = 0; i < n; i++) {
    const e = off + 2 + i * 12;
    const tag = u16(e);
    const type = u16(e + 2);
    const count = u32(e + 4);
    const size = (TYPE_SIZE[type] || 1) * count;
    const at = size <= 4 ? e + 8 : u32(e + 8);
    const vals = [];
    for (let k = 0; k < count; k++) {
      if (type === 3 || type === 8) vals.push(u16(at + k * 2));
      else if (type === 4 || type === 9) vals.push(u32(at + k * 4));
      else if (type === 5) vals.push(u32(at + k * 8) / (u32(at + k * 8 + 4) || 1));
      else vals.push(dv.getUint8(at + k));
    }
    tags[tag] = vals;
  }
  return tags;
}

function lzw(src) {
  const out = [];
  let dict = [];
  const reset = () => {
    dict = [];
    for (let i = 0; i < 256; i++) dict.push([i]);
    dict.push(null, null); // 256 = クリア、257 = 終わり
  };
  reset();
  let bits = 9;
  let pos = 0;
  const total = src.length * 8;
  let prev = null;
  while (pos + bits <= total) {
    let code = 0;
    for (let i = 0; i < bits; i++) {
      const p = pos + i;
      code = (code << 1) | ((src[p >> 3] >> (7 - (p & 7))) & 1);
    }
    pos += bits;
    if (code === 257) break;
    if (code === 256) {
      reset();
      bits = 9;
      prev = null;
      continue;
    }
    let entry;
    if (code < dict.length && dict[code]) entry = dict[code];
    else if (prev) entry = prev.concat(prev[0]);
    else break;
    for (const b of entry) out.push(b);
    if (prev) dict.push(prev.concat(entry[0]));
    prev = entry;
    // 早めにビット数を増やす（TIFF の LZW の決まり）
    if (dict.length + 1 >= 1 << bits && bits < 12) bits++;
  }
  return Uint8Array.from(out);
}

function packbits(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const n = (src[i++] << 24) >> 24;
    if (n >= 0) {
      for (let k = 0; k <= n && i < src.length; k++) out.push(src[i++]);
    } else if (n !== -128) {
      const b = src[i++];
      for (let k = 0; k < 1 - n; k++) out.push(b);
    }
  }
  return Uint8Array.from(out);
}

async function inflate(src) {
  const ds = new DecompressionStream('deflate');
  const buf = await new Response(new Blob([src]).stream().pipeThrough(ds)).arrayBuffer();
  return new Uint8Array(buf);
}

async function decompress(comp, src) {
  if (comp === 1) return src;
  if (comp === 5) return lzw(src);
  if (comp === 32773) return packbits(src);
  if (comp === 8 || comp === 32946) return inflate(src);
  throw new Error(`この圧縮の TIFF は読み込めません（圧縮の番号 ${comp}）`);
}

export async function tiffToPng(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const dv = new DataView(buf.buffer);
  const bo = String.fromCharCode(buf[0], buf[1]);
  if (bo !== 'II' && bo !== 'MM') throw new Error('TIFF ではありません');
  const le = bo === 'II';
  const t = readIFD(dv, le);
  const one = (tag, d) => (t[tag] ? t[tag][0] : d);
  const W = one(256);
  const H = one(257);
  const bps = one(258, 1);
  const comp = one(259, 1);
  const photo = one(262, 1);
  const spp = one(277, 1);
  const planar = one(284, 1);
  const predictor = one(317, 1);
  const fmt = one(339, 1);
  const extra = t[338] || [];
  if (planar !== 1 && spp > 1) throw new Error('色成分を分離した形式の TIFF は読み込めません');
  if (![1, 8, 16].includes(bps) || fmt === 3) throw new Error(`${bps} ビットの TIFF は読み込めません`);
  if (![0, 1, 2, 3].includes(photo)) throw new Error('この色の形式の TIFF は読み込めません（CMYK など）');

  // ストリップかタイルかで、切れ端の大きさと位置を決める
  const tiled = !!t[322];
  const tw = tiled ? one(322) : W;
  const th = tiled ? one(323) : one(278, H);
  const offs = tiled ? t[324] : t[273];
  const lens = tiled ? t[325] : t[279];
  const across = tiled ? Math.ceil(W / tw) : 1;
  const rowBytes = Math.ceil((tw * spp * bps) / 8);

  // 1 画素を 0〜255 の値に読む
  const sample = (d, x, y, s) => {
    if (bps === 8) return d[y * rowBytes + x * spp + s];
    if (bps === 16) {
      const o = y * rowBytes + (x * spp + s) * 2;
      return (le ? d[o + 1] : d[o]) ;
    }
    const bit = y * rowBytes * 8 + x * spp + s;
    return (d[bit >> 3] >> (7 - (bit & 7))) & 1 ? 255 : 0;
  };

  // 16 ビットの白黒は、最小〜最大を 0〜255 に引き伸ばす（SEM などは値が狭い範囲に寄っていることがある）
  const cmap = t[320];
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(W, H);
  const px = img.data;
  const pieces = [];
  for (let i = 0; i < offs.length; i++) {
    let d = await decompress(comp, buf.subarray(offs[i], offs[i] + lens[i]));
    if (predictor === 2 && bps === 8) {
      d = new Uint8Array(d);
      for (let y = 0; y * rowBytes < d.length; y++) for (let k = spp; k < rowBytes; k++) d[y * rowBytes + k] = (d[y * rowBytes + k] + d[y * rowBytes + k - spp]) & 255;
    }
    pieces.push(d);
  }
  let lo = 0;
  let hi = 65535;
  if (bps === 16 && photo <= 1 && !cmap) {
    lo = 65535;
    hi = 0;
    for (const d of pieces) {
      const v16 = new DataView(d.buffer, d.byteOffset, d.byteLength);
      for (let o = 0; o + 1 < d.length; o += 2 * spp) {
        const v = v16.getUint16(o, le);
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    if (hi <= lo) hi = lo + 1;
  }
  const gray16 = (d, x, y) => {
    const o = y * rowBytes + x * spp * 2;
    const v = le ? d[o] | (d[o + 1] << 8) : (d[o] << 8) | d[o + 1];
    return Math.round(((v - lo) * 255) / (hi - lo));
  };
  const hasAlpha = (photo === 2 && spp >= 4) || (photo <= 1 && spp >= 2) || extra.length > 0;
  pieces.forEach((d, i) => {
    const x0 = (i % across) * tw;
    const y0 = Math.floor(i / across) * th;
    for (let y = 0; y < th && y0 + y < H; y++) {
      for (let x = 0; x < tw && x0 + x < W; x++) {
        const o = ((y0 + y) * W + x0 + x) * 4;
        let r, g, b;
        let a = 255;
        if (photo === 3 && cmap) {
          const n = 1 << bps;
          const idx = bps === 16 ? gray16(d, x, y) : sample(d, x, y, 0);
          r = cmap[idx] >> 8;
          g = cmap[n + idx] >> 8;
          b = cmap[2 * n + idx] >> 8;
        } else if (photo === 2) {
          r = sample(d, x, y, 0);
          g = sample(d, x, y, 1);
          b = sample(d, x, y, 2);
          if (hasAlpha) a = sample(d, x, y, 3);
        } else {
          let v = bps === 16 ? gray16(d, x, y) : sample(d, x, y, 0);
          if (photo === 0) v = 255 - v;
          r = g = b = v;
          if (hasAlpha) a = sample(d, x, y, 1);
        }
        px[o] = r;
        px[o + 1] = g;
        px[o + 2] = b;
        px[o + 3] = a;
      }
    }
  });
  ctx.putImageData(img, 0, 0);
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('PNG に変換できません'))), 'image/png'));
}
