// Chrome（puppeteer-core）で HTML を開き、PDF・PNG の書き出しと文字のはみ出し検査をする。
import { drawSpun } from '../core/spin.js';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { renderHTML, measureUnderlines, measureTextBgs } from '../core/html.js';
import { PER_INCH } from '../core/units.js';

const CANDIDATES = [
  process.env.SLIDE_CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

function chromePath() {
  const p = CANDIDATES.find((c) => fs.existsSync(c));
  if (!p) throw new Error('Chrome が見つかりません。環境変数 SLIDE_CHROME に実行ファイルの場所を設定してください');
  return p;
}

// HTML はプロジェクトの out/ に書き、file:// で開く（画像を相対参照で読むため）
async function openProject(project, htmlOpts) {
  const outDir = path.join(project.dir, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  const html = renderHTML(project.layout, {
    ...htmlOpts,
    waitFonts: true,
    srcURL: (src) => pathToFileURL(path.join(project.dir, src)).href,
  });
  const htmlFile = path.join(outDir, '.render.html');
  fs.writeFileSync(htmlFile, html);
  const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args: ['--allow-file-access-from-files'] });
  const page = await browser.newPage();
  await page.goto(pathToFileURL(htmlFile).href, { waitUntil: 'load' });
  // フォントを、書いてある文字について読み込み終えるまで待つ（html.js の loadUsedFonts と同じ処理）
  await page.evaluate(async () => {
    const jobs = [];
    for (const el of document.querySelectorAll('.txt')) {
      const cs = getComputedStyle(el);
      const text = el.textContent || '';
      if (!text.trim()) continue;
      const ja = cs.getPropertyValue('--ja').trim();
      for (const fam of [cs.fontFamily, ja].filter(Boolean)) for (const w of ['400', '700']) jobs.push(document.fonts.load(`${w} 16px ${fam}`, text).catch(() => null));
    }
    await Promise.all(jobs);
    await document.fonts.ready;
  });
  return { browser, page };
}

export async function exportPDF(project, outFile) {
  const { browser, page } = await openProject(project, {});
  try {
    const { unit, width, height } = project.layout;
    // Chrome の PDF は in / px 指定が確実なので in に直す
    await page.pdf({
      path: outFile,
      width: `${width / PER_INCH[unit]}in`,
      height: `${height / PER_INCH[unit]}in`,
      printBackground: true,
      preferCSSPageSize: true,
    });
  } finally {
    await browser.close();
  }
}

/**
 * スライド全体か、特定ノードの枠を PNG にする。
 * @param target { slide, box }  box が null ならスライド全体
 */
export async function renderPNG(project, target, outFile, { width = 1600, outline = false } = {}) {
  const { browser, page } = await openProject(project, { slides: [target.slide.id], outline });
  try {
    const px = (v) => (v / PER_INCH[project.layout.unit]) * 96;
    const r = target.box ? target.box.rect : target.slide.rect;
    const clipW = px(r.w);
    const scale = Math.min(width / clipW, 8);
    await page.setViewport({ width: Math.ceil(px(project.layout.width)) + 1, height: Math.ceil(px(project.layout.height)) + 1, deviceScaleFactor: scale });
    const sec = await page.$eval(`section[id="slide-${target.slide.id}"]`, (el) => {
      const b = el.getBoundingClientRect();
      return { x: b.x, y: b.y };
    });
    await page.screenshot({ path: outFile, clip: { x: sec.x + px(r.x), y: sec.y + px(r.y), width: clipW, height: px(r.h) } });
  } finally {
    await browser.close();
  }
}

// 文字が枠からはみ出していないかを、実際に描いて測る
export async function measureText(project) {
  const { browser, page } = await openProject(project, {});
  try {
    return await page.evaluate(() => {
      const out = [];
      for (const box of document.querySelectorAll('.txt')) {
        const inner = box.firstElementChild;
        if (!inner.textContent.trim()) continue; // 文字の無いボックスは、はみ出すものが無い
        const b = box.getBoundingClientRect();
        const i = inner.getBoundingClientRect();
        const overH = i.height - b.height;
        const overW = inner.scrollWidth - box.clientWidth;
        if (overH > 0.5 || overW > 0.5) {
          out.push({ path: box.dataset.path, overflowHeightPct: Math.round((overH / b.height) * 100), overflowWidth: overW > 0.5 });
        }
      }
      return out;
    });
  } finally {
    await browser.close();
  }
}

// 画像の線（<u img=…>）の位置を測る（PPTX に画像として置くため）
export async function measureProjectUnderlines(project) {
  return (await measureProjectForPPTX(project, { underlines: true })).underlines;
}

// PPTX のために、画像の線の位置と文字の下地の大きさを、1 回描いて測る
export async function measureProjectForPPTX(project, want) {
  const { browser, page } = await openProject(project, {});
  const W = project.layout.width;
  try {
    return {
      underlines: want.underlines ? await page.evaluate(`(${measureUnderlines.toString()})(document, ${W})`) : [],
      textBgs: want.textBgs ? await page.evaluate(`(${measureTextBgs.toString()})(document, ${W})`) : [],
    };
  } finally {
    await browser.close();
  }
}

// 画像に、明るさ・コントラストと、トリミングの中の回転を焼き込む（PPTX 用）。items: [{ key, src, b, c, spun }] → Map(key → data URL)。
// 変換は units.js の applyLum と同じ式（ページの中で使うので、ここに同じものを書く）。Chrome が読めない画像（TIFF など）は焼き込まず、知らせる
export async function bakeImageAdjust(project, items) {
  const out = new Map();
  const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true });
  try {
    const page = await browser.newPage();
    for (const it of items) {
      const k = it.key;
      if (out.has(k)) continue;
      const file = path.join(project.dir, it.src);
      const ext = path.extname(file).toLowerCase();
      const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' }[ext];
      if (!mime) {
        console.warn(`明るさ・コントラスト・トリミングの中の回転を付けられません（Chrome で読めない形式）: ${it.src}`);
        continue;
      }
      const dataIn = `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
      if (it.spun) await page.evaluate(`window.drawSpun = ${drawSpun.toString()}`);
      const res = await page.evaluate(async (u, b, c, jpg, spun) => {
        const im = new Image();
        im.src = u;
        await im.decode();
        const cv = document.createElement('canvas');
        cv.width = spun ? Math.max(1, Math.round((spun.crop[2] - spun.crop[0]) * im.naturalWidth)) : im.naturalWidth;
        cv.height = spun ? Math.max(1, Math.round((spun.crop[3] - spun.crop[1]) * im.naturalHeight)) : im.naturalHeight;
        const g = cv.getContext('2d');
        if (spun) window.drawSpun(g, im, spun, cv.width, cv.height);
        else g.drawImage(im, 0, 0);
        const img = g.getImageData(0, 0, cv.width, cv.height);
        const slope = c >= 0 ? 1 / (1 - Math.min(c, 0.99)) : 1 + c;
        const icp = 0.5 * (1 - slope) + b;
        const lut = new Uint8ClampedArray(256);
        for (let i = 0; i < 256; i++) lut[i] = Math.round(Math.max(0, Math.min(1, slope * (i / 255) + icp)) * 255);
        const d = img.data;
        for (let i = 0; i < d.length; i += 4) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; }
        g.putImageData(img, 0, 0);
        return cv.toDataURL(jpg ? 'image/jpeg' : 'image/png', 0.95);
      }, dataIn, it.b, it.c, mime === 'image/jpeg', it.spun);
      out.set(k, res.replace(/^data:/, ''));
    }
  } finally {
    await browser.close();
  }
  return out;
}
