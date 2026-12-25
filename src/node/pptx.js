// PPTX の書き出し（Node 用）。組み立ては src/core/pptx.js。
import fs from 'node:fs';
import path from 'node:path';
import pptxgen from 'pptxgenjs';
import JSZip from 'jszip';
import { buildPPTX, finishPPTX, bakeKey } from '../core/pptx.js';
import { hasImageUnderline, hasTextBg } from '../core/html.js';

export async function exportPPTX(project, outFile) {
  // 画像の線があれば、Chrome で描いて位置を測る
  // 文字の下地があれば、同じく文字の塊の大きさを測る
  const ul = hasImageUnderline(project.layout);
  const tb = hasTextBg(project.layout);
  const { underlines, textBgs } = ul || tb ? await (await import('./chrome.js')).measureProjectForPPTX(project, { underlines: ul, textBgs: tb }) : { underlines: [], textBgs: [] };
  // 明るさ・コントラストのある画像と、トリミングの中で回した画像は、Chrome で画素に焼き込む（同じ絵は 1 回）
  const want = [];
  for (const s of project.layout.slides) for (const e of s.elements) {
    const key = e.type === 'image' ? bakeKey(e.key ?? e.src, e) : null;
    if (key) want.push({ key, src: e.key ?? e.src, b: e.adj?.b || 0, c: e.adj?.c || 0, spun: e.spin ? { crop: e.crop, spin: e.spin, turn: e.turn } : null });
  }
  const baked = want.length ? await (await import('./chrome.js')).bakeImageAdjust(project, want) : new Map();
  const pres = await buildPPTX(pptxgen, project.layout, (src, e) => {
    const k = bakeKey(src, e);
    return k && baked.has(k) ? { data: baked.get(k) } : { path: path.join(project.dir, src) };
  }, { underlines, textBgs });
  fs.writeFileSync(outFile, await finishPPTX(pres, JSZip, 'nodebuffer'));
}
