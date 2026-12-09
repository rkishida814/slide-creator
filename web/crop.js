// トリミング画面。元画像の上で範囲を動かし、[左, 上, 右, 下]（0〜1）を返す。
// 戻り値：{ crop: 配列 | 'clear'（外す）, fit: 収め方 }（適用・外す）/ null（取り消し）
import { parseLen, fmtLen, barPx, niceLen, sbStyle, metersPerPx } from '../src/core/scalebar.js';

const $ = (s) => document.querySelector(s);
const r3 = (v) => Math.round(v * 1000) / 1000;

export function openCrop({ src, url, natural, crop, cellAspect, lockDefault, fit, fitOpts, scalebar }) {
  const dlg = $('#crop-dialog');
  const img = $('#crop-img');
  const rectEl = $('#crop-rect');
  const lock = $('#crop-lock');
  const values = $('#crop-values');
  $('#crop-src').textContent = `${src}（${natural.w} × ${natural.h} px）`;
  lock.checked = !!lockDefault;
  // 収め方（切らずに全体を収める など）。この画面の中でも選べる
  const fitSel = $('#crop-fit');
  fitSel.replaceChildren(...(fitOpts || []).map(([v, t]) => new Option(t, v)));
  fitSel.value = fit || '';
  fitSel.parentElement.hidden = !fitOpts;
  fitSel.onchange = () => {
    // はみ出た部分を切る収め方では、範囲をボックスの縦横比に合わせる
    lock.checked = fitSel.value === 'cover';
    applyLock(null);
    draw();
  };
  let [l, t, r, b] = crop;

  // 枠の縦横比（px の比）を、割合の空間での比に直す：(幅の割合 × W) / (高さの割合 × H) = cellAspect
  const fracAspect = () => (cellAspect * natural.h) / natural.w; // 幅の割合 / 高さの割合

  const draw = () => {
    const W = img.clientWidth;
    const H = img.clientHeight;
    Object.assign(rectEl.style, {
      left: `${l * W}px`,
      top: `${t * H}px`,
      width: `${(r - l) * W}px`,
      height: `${(b - t) * H}px`,
      backgroundImage: `url("${url}")`,
      backgroundSize: `${W}px ${H}px`,
      backgroundPosition: `${-l * W}px ${-t * H}px`,
    });
    const pw = Math.round((r - l) * natural.w);
    const ph = Math.round((b - t) * natural.h);
    values.textContent = `[${r3(l)}, ${r3(t)}, ${r3(r)}, ${r3(b)}]　${pw} × ${ph} px`;
  };

  // 縦横比を合わせる（中心を保ち、はみ出したら縮める）
  const applyLock = (anchor) => {
    if (!lock.checked) return;
    const A = fracAspect();
    let w = r - l;
    let h = b - t;
    if (w / h > A) w = h * A;
    else h = w / A;
    if (w > 1) { w = 1; h = w / A; }
    if (h > 1) { h = 1; w = h * A; }
    if (anchor) {
      // 角を動かしたときは、反対側の角を固定する
      const [ax, ay, sx, sy] = anchor;
      l = sx > 0 ? ax : ax - w;
      r = l + w;
      t = sy > 0 ? ay : ay - h;
      b = t + h;
    } else {
      const cx = (l + r) / 2;
      const cy = (t + b) / 2;
      l = cx - w / 2; r = cx + w / 2; t = cy - h / 2; b = cy + h / 2;
    }
    clampMove();
  };

  const clampMove = () => {
    const w = r - l;
    const h = b - t;
    if (l < 0) { l = 0; r = w; }
    if (r > 1) { r = 1; l = 1 - w; }
    if (t < 0) { t = 0; b = h; }
    if (b > 1) { b = 1; t = 1 - h; }
  };

  // ---- スケールバー（scalebar が undefined のとき＝画像のボックスでないときは、ボタンを出さない）
  const sbOK = scalebar !== undefined;
  const sbBtn = $('#sb-btn');
  const sbTools = $('#sb-tools');
  const layer = $('#sb-layer');
  const calibIn = $('#sb-calib-len');
  const calibBtn = $('#sb-calib');
  const calibInfo = $('#sb-calib-info');
  const lenIn = $('#sb-len');
  const colorSel = $('#sb-color');
  const glowChk = $('#sb-glow');
  const glowSize = $('#sb-glow-size');
  let sb = scalebar && typeof scalebar === 'object' ? JSON.parse(JSON.stringify(scalebar)) : null;
  let calib = sb?.calib ? { ...sb.calib } : null;
  let calibrating = false;
  let pendingCalibPx = null;
  let sbDrag = null;
  sbBtn.hidden = !sbOK;
  sbTools.hidden = true;
  sbBtn.classList.remove('on');
  calibBtn.classList.remove('on');
  // 入力欄の初期値
  calibIn.value = calib ? fmtLen(calib.len, calib.unit) : '';
  lenIn.value = sb?.len > 0 && sb.unit ? fmtLen(sb.len, sb.unit) : '';
  colorSel.value = sb?.color === 'white' ? 'white' : 'black';
  {
    const st = sbStyle(sb || {});
    glowChk.checked = !!st.glow;
    glowSize.value = String(st.glow?.size ?? 3);
  }
  const showCalib = () => {
    const mpp = metersPerPx(calib);
    calibInfo.textContent = calibrating
      ? '画像にもとからあるスケールバーの端から端までを、横にドラッグしてください'
      : mpp
        ? `${Math.round(calib.px * 10) / 10} 画素 = ${fmtLen(calib.len, calib.unit)}`
        : pendingCalibPx
          ? `${Math.round(pendingCalibPx)} 画素をなぞりました。左の欄に、その長さ（例：10 µm）を入れてください`
          : 'まだ較正していません（長さを自動で出すには、先に較正します）';
  };
  const tryCalib = () => {
    const v = parseLen(calibIn.value);
    if (!v || !pendingCalibPx) return;
    calib = { px: Math.round(pendingCalibPx * 100) / 100, len: v.len, unit: v.unit };
    pendingCalibPx = null;
    if (sb) {
      sb.calib = calib;
      // 長さが決まっていれば、その長さで描き直す。画素で置いていたバーは、切りのよい長さにする
      if (!(sb.len > 0 && sb.unit) && sb.px > 0) Object.assign(sb, niceLen(sb.px, calib));
      if (sb.len > 0) delete sb.px;
      lenIn.value = sb.len > 0 ? fmtLen(sb.len, sb.unit) : lenIn.value;
    }
  };
  const glowValue = () => (glowChk.checked ? Math.max(0.5, +glowSize.value || 3) : 0);
  const svgNS = 'http://www.w3.org/2000/svg';
  const mk = (tag, attrs) => {
    const el = document.createElementNS(svgNS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };
  const drawSB = (preview) => {
    const W = img.clientWidth;
    const k = W / natural.w;
    layer.replaceChildren();
    layer.hidden = !sbOK || (!sb && !preview && sbTools.hidden);
    layer.style.pointerEvents = sbTools.hidden ? 'none' : 'auto';
    if (preview) {
      layer.append(mk('line', { x1: preview.x1 * k, y1: preview.y * k, x2: preview.x2 * k, y2: preview.y * k, stroke: preview.calib ? '#ff3b30' : '#2563eb', 'stroke-width': 3 }));
      return;
    }
    if (!sb) return;
    const px = barPx(sb);
    if (!px) return;
    const st = sbStyle({ ...sb, glow: glowValue() });
    const x = sb.x * natural.w * k;
    const y = sb.y * natural.h * k;
    const w = px * k;
    const halo = st.glow ? st.glow.color : 'none';
    const hw = st.glow ? Math.max(2, st.glow.size) : 0;
    if (st.glow) layer.append(mk('line', { x1: x, y1: y, x2: x + w, y2: y, stroke: halo, 'stroke-width': 4 + 2 * hw, 'stroke-opacity': 0.7 }));
    layer.append(mk('line', { x1: x, y1: y, x2: x + w, y2: y, stroke: st.color, 'stroke-width': 4 }));
    const label = sb.len > 0 && sb.unit ? fmtLen(sb.len, sb.unit) : '';
    if (label) {
      const t = mk('text', { x: x + w / 2, y: y - 7, 'text-anchor': 'middle', 'font-family': 'Arial, Helvetica, sans-serif', 'font-size': 16, fill: st.color, stroke: halo, 'stroke-width': hw, 'paint-order': 'stroke', 'stroke-linejoin': 'round' });
      t.textContent = label;
      layer.append(t);
    }
  };
  const natPt = (e) => {
    const R = img.getBoundingClientRect();
    const k = natural.w / R.width;
    return { x: Math.min(Math.max(0, (e.clientX - R.left) * k), natural.w), y: Math.min(Math.max(0, (e.clientY - R.top) * k), natural.h) };
  };
  sbBtn.onclick = () => {
    sbTools.hidden = !sbTools.hidden;
    sbBtn.classList.toggle('on', !sbTools.hidden);
    showCalib();
    drawSB();
  };
  calibBtn.onclick = () => {
    calibrating = !calibrating;
    calibBtn.classList.toggle('on', calibrating);
    showCalib();
  };
  calibIn.onchange = () => {
    const v = parseLen(calibIn.value);
    if (pendingCalibPx) tryCalib();
    else if (v && calib) {
      // 較正の長さだけを直した
      calib = { ...calib, len: v.len, unit: v.unit };
      if (sb) sb.calib = calib;
    }
    showCalib();
    drawSB();
  };
  lenIn.onchange = () => {
    const v = parseLen(lenIn.value);
    if (!sb || !v) return;
    sb.len = v.len;
    sb.unit = v.unit;
    if (metersPerPx(calib)) delete sb.px;
    drawSB();
  };
  colorSel.onchange = () => {
    if (sb) sb.color = colorSel.value;
    // 光彩の既定：黒は有り、白は無し
    glowChk.checked = colorSel.value === 'black';
    drawSB();
  };
  glowChk.onchange = glowSize.oninput = () => drawSB();
  $('#sb-del').onclick = () => {
    sb = null;
    lenIn.value = '';
    drawSB();
  };
  layer.onpointerdown = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const p = natPt(e);
    sbDrag = { x0: p.x, y: p.y, x1: p.x };
  };
  const onSbMove = (e) => {
    if (!sbDrag) return;
    sbDrag.x1 = natPt(e).x;
    drawSB({ x1: sbDrag.x0, x2: sbDrag.x1, y: sbDrag.y, calib: calibrating });
  };
  const onSbUp = () => {
    if (!sbDrag) return;
    const d = sbDrag;
    sbDrag = null;
    const px = Math.abs(d.x1 - d.x0);
    const left = Math.min(d.x0, d.x1);
    if (px < 3) return drawSB();
    if (calibrating) {
      calibrating = false;
      calibBtn.classList.remove('on');
      pendingCalibPx = px;
      tryCalib();
      showCalib();
      return drawSB();
    }
    const r4 = (v) => Math.round(v * 10000) / 10000;
    sb = { ...(sb || {}), x: r4(left / natural.w), y: r4(d.y / natural.h), color: colorSel.value };
    if (metersPerPx(calib)) {
      // 較正済み：なぞった長さを、切りのよい長さにし、バーもその長さにする
      sb.calib = calib;
      Object.assign(sb, niceLen(px, calib));
      delete sb.px;
      lenIn.value = fmtLen(sb.len, sb.unit);
    } else {
      sb.px = Math.round(px * 10) / 10;
      const v = parseLen(lenIn.value);
      if (v) Object.assign(sb, v);
    }
    drawSB();
  };
  window.addEventListener('pointermove', onSbMove);
  window.addEventListener('pointerup', onSbUp);
  // 閉じるときの、スケールバーの値（入力欄で Enter を押して閉じたときも、欄の値を入れる）
  const sbResult = () => {
    if (!sbOK) return undefined;
    lenIn.onchange();
    if (!sb) return null;
    const out = { ...sb, color: colorSel.value };
    const g = glowValue();
    const dflt = colorSel.value === 'white' ? 0 : 3;
    if (g === dflt) delete out.glow;
    else out.glow = g;
    if (out.color === 'black') delete out.color;
    if (calib && metersPerPx(calib)) out.calib = calib;
    return out;
  };

  let drag = null;
  const onDown = (e) => {
    e.preventDefault();
    drag = { kind: e.target.dataset.h || 'move', x: e.clientX, y: e.clientY, start: [l, t, r, b] };
  };
  const onMove = (e) => {
    if (!drag) return;
    const W = img.clientWidth;
    const H = img.clientHeight;
    const dx = (e.clientX - drag.x) / W;
    const dy = (e.clientY - drag.y) / H;
    const [l0, t0, r0, b0] = drag.start;
    const min = 0.02;
    if (drag.kind === 'move') {
      [l, t, r, b] = [l0 + dx, t0 + dy, r0 + dx, b0 + dy];
      clampMove();
    } else {
      const k = drag.kind;
      l = k.includes('w') ? Math.min(Math.max(0, l0 + dx), r0 - min) : l0;
      r = k.includes('e') ? Math.max(Math.min(1, r0 + dx), l0 + min) : r0;
      t = k.includes('n') ? Math.min(Math.max(0, t0 + dy), b0 - min) : t0;
      b = k.includes('s') ? Math.max(Math.min(1, b0 + dy), t0 + min) : b0;
      if (lock.checked) {
        // 固定する角：動かしている角の反対側
        const ax = k.includes('w') ? r0 : l0;
        const ay = k.includes('n') ? b0 : t0;
        applyLock([ax, ay, k.includes('w') ? -1 : 1, k.includes('n') ? -1 : 1]);
      }
    }
    draw();
  };
  const onUp = () => (drag = null);

  rectEl.onpointerdown = onDown;
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  lock.onchange = () => {
    applyLock(null);
    draw();
  };

  return new Promise((resolve) => {
    img.onload = () => {
      applyLock(null);
      draw();
      drawSB();
    };
    img.src = url;
    if (img.complete && img.naturalWidth) {
      draw();
      drawSB();
    }
    dlg.returnValue = '';
    dlg.showModal();
    // Enter は適用（form の既定では、最初のボタン「トリミングを外す」になってしまう）
    // Backspace・Delete は、画像を削除（ボックスから外す）
    dlg.onkeydown = (e) => {
      if (e.isComposing) return;
      // 入力欄で消す文字は、画像の削除にしない
      if ((e.key === 'Backspace' || e.key === 'Delete') && e.target.matches?.('input, select, textarea')) return;
      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        return dlg.close('remove');
      }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      dlg.close('ok');
    };
    dlg.onclose = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointermove', onSbMove);
      window.removeEventListener('pointerup', onSbUp);
      const v = dlg.returnValue;
      if (v === 'ok') {
        const full = l <= 0.0005 && t <= 0.0005 && r >= 0.9995 && b >= 0.9995;
        resolve({ crop: full ? 'clear' : [r3(l), r3(t), r3(r), r3(b)], fit: fitSel.value, scalebar: sbResult() });
      } else if (v === 'clear') resolve({ crop: 'clear', fit: fitSel.value, scalebar: sbResult() });
      else if (v === 'remove') resolve({ remove: true });
      else resolve(null);
    };
  });
}
