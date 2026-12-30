// トリミング画面。元画像の上で範囲を動かし、[左, 上, 右, 下]（0〜1）を返す。
// rotate：トリミングの中の回転（度）。undefined なら、回転の道具を出さない
// 戻り値：{ crop: 配列 | 'clear'（全体）, rotate: 度, fit: 収め方, ... }（適用）/ null（戻る）
import { pref, setPref } from './editor-prefs.js';
import { spinVec, spinBack, covers, nearestSpin, coverCrop, normDeg, startSpin, spinBy } from '../src/core/spin.js';
import { parseLen, fmtLen, barPx, sbStyle, metersPerPx, calibPx, unitFactor, SB_DEFAULT, sbNatXY, sbRelXY, sbPeerX, sbSpotOf, sbSpotXY, sbPeerWhy } from '../src/core/scalebar.js';

const $ = (s) => document.querySelector(s);
const r3 = (v) => Math.round(v * 1000) / 1000;

export function openCrop({ src, url, rawURL = url, natural, crop, cellAspect, coverAspect, cellPt, coverPt, align = 'center', valign = 'middle', fit, fitOpts, scalebar, ptPerNatural, sbPresets, sbLast, sbSpot, sbPages = [], scaleRefs = [], otherImages = 0, cropFrom = [], rotate, boxFitOpt = false, boxFitFixed = null, graphSwitch = false, cutout }) {
  const dlg = $('#crop-dialog');
  const areaEl = $('#crop-area');
  const img = $('#crop-img');
  const rectEl = $('#crop-rect');
  const lock = $('#crop-lock');
  $('#crop-graph').hidden = !graphSwitch;
  $('#crop-src').textContent = src;
  // 「ボックスと同じ縦横比」は、利用者が押したときだけ変わる。開いたときは入れない（保存してある範囲を変えないため）
  lock.checked = false;
  // ボックスの縦横比をトリミングに合わせる：none（変えない）/ w（幅を固定して高さを変える）/ h（高さを固定して幅を変える）/
  // wh（幅・高さを変える：画像の大きさを保ち、残した範囲をそのままボックスにする）。
  // boxFitFixed を渡したときは、いつもその値で開き、前回の選択は使わず、覚えもしない
  // 「ボックスと同じ縦横比」とは合わせる向きが逆なので、片方を使っているあいだは、もう片方を押せなくする
  const boxSel = $('#crop-boxfit');
  const boxSaved = boxFitOpt ? boxFitFixed || pref('crop_box_fit') : null;
  boxSel.value = ['w', 'h', 'wh'].includes(boxSaved) ? boxSaved : 'none';
  $('#crop-boxfit-row').hidden = !boxFitOpt;
  const syncRatio = () => {
    lock.disabled = boxSel.value !== 'none';
    boxSel.disabled = lock.checked;
    lock.parentElement.title = lock.disabled ? '「ボックスの縦横比をトリミングに合わせる」を「変えない」にすると使えます' : '';
    boxSel.parentElement.title = boxSel.disabled ? '「ボックスと同じ縦横比」を外すと使えます' : '';
  };
  syncRatio();
  boxSel.onchange = () => {
    syncRatio();
    setTarget('crop', true);
    draw();
    if (sbOK) drawSB();
  };
  // 収め方（切らずに全体を収める など）。この画面の中でも選べる
  const fitSel = $('#crop-fit');
  fitSel.replaceChildren(...(fitOpts || []).map(([v, t]) => new Option(t, v)));
  fitSel.value = fit || '';
  fitSel.parentElement.hidden = !fitOpts;
  fitSel.onchange = () => {
    // 収め方だけを変える。「ボックスと同じ縦横比」と範囲は変えない（入れてあるときは、その収め方での枠の縦横比に保つ）
    applyLock(null);
    setTarget('crop', true);
    draw();
    if (sbOK) drawSB();
  };
  let [l, t, r, b] = crop;
  // 下の画像の角度（度）と、画面の上での画像のずれ（割合）。回した画像の上で枠を動かすと、枠の座標（crop）と画面の位置が離れるので、その差を持つ
  let ang = rotate || 0;
  let ox = 0;
  let oy = 0;
  // 背景の削除の印。変えたら、当てた画像に差し替える
  let cut = cutout?.marks || [];
  const cutBtn = $('#crop-cutout');
  cutBtn.hidden = !cutout;
  const syncCut = () => {
    $('#crop-in').classList.toggle('cut', cut.some((m) => m.mode === 'remove'));
  };
  let cutNo = 0;
  const setCut = async (marks) => {
    const same = JSON.stringify(marks) === JSON.stringify(cut);
    cut = marks;
    syncCut();
    if (same) return;
    const no = ++cutNo;
    const u = await cutout.url(marks);
    if (no !== cutNo || !dlg.open) return;
    url = u;
    draw();
  };
  syncCut();
  let drag = null;
  const inImg = $('#crop-in-img');
  const rotKnob = $('#crop-rot');
  const angLabel = $('#crop-ang');
  const angIn = $('#crop-angle');
  const angMsg = $('#crop-angle-msg');
  rotKnob.hidden = rotate === undefined;
  $('#crop-angle-row').hidden = rotate === undefined;
  angMsg.textContent = '';
  angLabel.hidden = true;
  if (ang) [l, t, r, b] = coverCrop([l, t, r, b], natural, ang);
  // 他画像のスケールに合わせて拡大縮小（較正した画像だけ）
  const scaleRow = $('#sb-scale-row');
  const scaleMsg = $('#sb-scale-msg');
  scaleMsg.textContent = '';
  // いまの範囲と収め方で、スライドの上の 1 pt が元画像の何画素か（の逆数：元画像の 1 画素が何 pt か）
  const ptPerNatNow = (box = boxSel.value, how = fitSel.value) => {
    if (!cellPt) return ptPerNatural;
    if (box === 'wh') return whK;
    const sw = (r - l) * natural.w;
    const sh = (b - t) * natural.h;
    // ボックスを範囲に合わせるときは、固定する側の長さで決まる
    if (box === 'w') return cellPt.w / sw;
    if (box === 'h') return cellPt.h / sh;
    if (how === 'cover') {
      const c = coverPt || cellPt;
      return Math.max(c.w / sw, c.h / sh);
    }
    if (how === 'stretch') return cellPt.w / sw;
    return Math.min(cellPt.w / sw, cellPt.h / sh);
  };
  // 「幅・高さを変える」のときの、元画像の 1 画素の大きさ（pt）。範囲を変えても、開いたときの大きさのまま。
  // 「他画像のスケールに合わせて拡大縮小」では、範囲の代わりにこちらを変える
  const whK0 = ptPerNatNow('none', fit);
  let whK = whK0;

  // 枠の縦横比（px の比）を、割合の空間での比に直す：(幅の割合 × W) / (高さの割合 × H) = cellAspect
  // 「ボックスいっぱいに広げる」では、既定の余白を付けない枠の縦横比を使う
  const boxAspect = () => (fitSel.value === 'cover' && coverAspect > 0 ? coverAspect : cellAspect);
  const fracAspect = () => (boxAspect() * natural.h) / natural.w; // 幅の割合 / 高さの割合
  // 「ボックスいっぱいに広げ、はみ出た部分を切る」で、枠の中のうち実際に切れる所を暗くして見せる。
  // 切れる向きは、範囲とボックスの縦横比で決まる（範囲のほうが横長なら左右、縦長なら上下）。どちら側が残るかは揃え方で決まる
  const cutEls = [...rectEl.querySelectorAll('.crop-cut')];
  const drawCut = () => {
    const ia = ((r - l) * natural.w) / ((b - t) * natural.h);
    const ba = boxAspect();
    const cut = fitSel.value === 'cover' && boxSel.value === 'none' && ba > 0 && Math.abs(ia / ba - 1) > 0.005;
    for (const e of cutEls) e.hidden = !cut;
    if (!cut) return;
    const horiz = ia > ba;
    const total = 1 - (horiz ? ba / ia : ia / ba);
    const pos = horiz ? align : valign;
    const head = pos === 'left' || pos === 'top' ? 0 : pos === 'right' || pos === 'bottom' ? total : total / 2;
    const pc = (v) => `${v * 100}%`;
    const place = (e, start, len) => Object.assign(e.style, horiz
      ? { left: pc(start), top: '0', width: pc(len), height: '100%' }
      : { left: '0', top: pc(start), width: '100%', height: pc(len) });
    place(cutEls[0], 0, head);
    place(cutEls[1], 1 - (total - head), total - head);
  };

  // トリミングの範囲を変えたら、スケールバーを範囲の中の同じ割合の所に動かす（保存する位置は範囲の中の割合なので）
  let onCropMoved = null;
  // 較正中：元の画像をそのまま（回転・反転・背景の削除・トリミングの暗い表示なしで）見せ、その上で基準の線を引く。
  // トリミングの範囲と角度は変えずに持っておき、較正を終えたら元の表示に戻す
  let calibView = false;
  let calibFrom = null; // 較正を始める前の状態（「較正をやめる」で戻す）
  let barHome = null; // 較正を終えたときにバーを置く、範囲の中の割合 [x, y]（null なら、新しいバーとして置く）
  // 新しいバーを、まだ自分で動かしていないか。そのあいだは、長さや範囲を変えても、直前のバーと同じ所（sbSpot）に置き直す
  let autoSpot = false;
  const draw = () => {
    dlg.classList.toggle('calib', calibView);
    // 較正中は、トリミングの設定を変えられなくする（変えても画面に出ないため）
    for (const e of dlg.querySelectorAll('.crop-tools > .crop-row, #sb-page-row')) e.inert = calibView && !e.contains(sbBtn);
    cutBtn.disabled = $('#crop-clear').disabled = calibView;
    const shown = calibView ? rawURL : url;
    if (img.getAttribute('src') !== shown) img.src = shown;
    onCropMoved?.();
    if (calibView) {
      img.style.transform = layer.style.transform = '';
      return;
    }
    drawCut();
    const W = img.clientWidth;
    const H = img.clientHeight;
    if (!ang && !(drag && drag.kind === 'rot')) ox = oy = 0;
    // 枠が画面の画像の範囲から出ないように、下の画像ごとずらす
    ox = Math.max(-l, Math.min(1 - r, ox));
    oy = Math.max(-t, Math.min(1 - b, oy));
    const org = `${((l + r) / 2) * W}px ${((t + b) / 2) * H}px`; // 軸：枠の真ん中に来る点
    const rot = ang ? `rotate(${ang}deg)` : '';
    Object.assign(img.style, { transformOrigin: org, transform: `translate(${ox * W}px,${oy * H}px) ${rot}` });
    layer.style.transform = ox || oy ? `translate(${ox * W}px,${oy * H}px)` : '';
    Object.assign(rectEl.style, {
      left: `${(l + ox) * W}px`,
      top: `${(t + oy) * H}px`,
      width: `${(r - l) * W}px`,
      height: `${(b - t) * H}px`,
    });
    if (inImg.getAttribute('src') !== url) inImg.src = url;
    Object.assign(inImg.style, { left: `${-l * W}px`, top: `${-t * H}px`, width: `${W}px`, height: `${H}px`, transformOrigin: org, transform: rot });
    // 回転のつまみ：枠の上。上に場所が無ければ、枠の中の上端
    rotKnob.classList.toggle('in', (t + oy) * H < 40);
    angLabel.textContent = `${ang}°`;
    if (document.activeElement !== angIn) angIn.value = String(ang);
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

  // 枠の真ん中を、画面の上で (dx, dy) 動かし、大きさを w × h にする（割合）。下の画像は画面の上で動かさない。st は動かす前の状態
  const setFrom = (st, dx, dy, w, h) => {
    const [px, py] = spinBack(dx, dy, natural, ang);
    const cx = (st.c[0] + st.c[2]) / 2 + px;
    const cy = (st.c[1] + st.c[3]) / 2 + py;
    [l, t, r, b] = [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
    ox = st.ox + dx - px;
    oy = st.oy + dy - py;
  };
  const place = () => ({ c: [l, t, r, b], ox, oy });
  // 枠が画像からはみ出さない（欠けない）所まで戻す
  const clampMove = () => {
    const st = place();
    const c = coverCrop(st.c, natural, ang);
    const dx = (c[0] + c[2] - l - r) / 2;
    const dy = (c[1] + c[3] - t - b) / 2;
    [l, t, r, b] = c;
    const [sx, sy] = spinVec(dx, dy, natural, ang);
    ox = st.ox + sx - dx;
    oy = st.oy + sy - dy;
  };
  // 下の画像を d 度にする（d は枠が収まる角度）。枠は画面の上で動かさず、端に欠けが出る分だけ、下の画像をずらす。
  // ずらす量は、回し始める前の範囲から毎回決める（角度を戻せば、範囲も元に戻る）。範囲をほかの操作で変えたら、そこから決め直す
  let spinFrom = null;
  const turnTo = (d) => {
    const now = [l, t, r, b];
    if (!spinFrom || spinFrom.out.some((v, i) => v !== now[i])) spinFrom = { c: now };
    const c = coverCrop(spinFrom.c, natural, d);
    ox += (l + r - c[0] - c[2]) / 2;
    oy += (t + b - c[1] - c[3]) / 2;
    [l, t, r, b] = c;
    spinFrom.out = c;
    ang = d;
  };
  // want 度にする。枠が収まらない角度なら、収まる、いちばん近い角度にする
  const setAng = (want) => {
    const d = nearestSpin([l, t, r, b], natural, want);
    if (d != null) turnTo(d);
    return ang;
  };

  // ---- スケールバー（scalebar が undefined のとき＝画像のボックスでないときは、ボタンを出さない）
  // 表示はスライドと同じ描き方（線は drop-shadow、文字は text-shadow の光彩）。大きさは、スライドでの見え方と同じ割合にする
  const sbOK = scalebar !== undefined;
  const sbBtn = $('#sb-btn');
  const sbTools = $('#sb-tools');
  const layer = $('#sb-layer');
  const calibInfo = $('#sb-calib-info');
  const calibOkBtn = $('#sb-calib-ok');
  const recalBtn = $('#sb-recal');
  const calibStopBtn = $('#sb-calib-stop');
  const lenIn = $('#sb-len');
  const unitSel = $('#sb-unit');
  // 長さは数値と単位の 2 つの欄。読み書きは "10 µm" の形（数値と単位のあいだに空白）
  const lenStr = () => (lenIn.value !== '' ? `${lenIn.value} ${unitSel.value}` : '');
  const setLenStr = (s) => {
    const v = parseLen(s);
    lenIn.value = v ? String(Math.round(v.len * 1000) / 1000) : '';
    if (v) unitSel.value = v.unit;
  };
  const colorSel = $('#sb-color');
  const glowChk = $('#sb-glow');
  const glowSize = $('#sb-glow-size');
  const hideTextBtn = $('#sb-hide-text');
  const sizeWrap = $('#sb-size-wrap');
  const boldWrap = $('#sb-bold-wrap');
  const gapWrap = $('#sb-gap-wrap');
  const sizeIn = $('#sb-size');
  const widthIn = $('#sb-width');
  const gapIn = $('#sb-gap');
  const boldChk = $('#sb-bold');
  const presetSel = $('#sb-preset');
  const allChk = $('#sb-all');
  const cropAllChk = $('#crop-all');
  cropAllChk.checked = false;
  cropAllChk.parentElement.hidden = !otherImages;
  // ほかの画像のトリミング（[左, 上, 右, 下] の割合）を選んで、この画像に当てる。収め方も、その画像と同じにする
  const fromSel = $('#crop-from');
  fromSel.parentElement.hidden = !cropFrom.length;
  $('#crop-from-row').hidden = !cropFrom.length && !otherImages;
  const applyCropFrom = (c) => {
    [l, t, r, b] = c.crop.map(Number);
    if (rotate !== undefined) ang = c.rotate || 0;
    ox = oy = 0;
    clampMove();
    if (c.fit && (fitOpts || []).some(([v]) => v === c.fit)) fitSel.value = c.fit;
    applyLock(null);
    draw();
    if (sbOK) drawSB();
  };
  // 項目にマウスを乗せているあいだは、その設定を画面に出す（離れたら元に戻す）。押すと決める
  hoverMenu(fromSel, cropFrom.map((c) => c.label), (i) => applyCropFrom(cropFrom[i]));
  let sb = scalebar && typeof scalebar === 'object' ? JSON.parse(JSON.stringify(scalebar)) : null;
  // この画面の中では、位置を画像全体の中の割合で扱う（閉じるときに、トリミングした範囲の中の割合に直す）
  if (sb && sb.x != null && sb.y != null) {
    Object.assign(sb, sbNatXY(sb, crop));
    delete sb.frame;
  }
  let sbCrop0 = [l, t, r, b];
  // 開いたときのこの画像のバー（「他画像と同じバー設定」の一覧の先頭に、今の設定として出す）
  const sbOpen = sb ? JSON.parse(JSON.stringify(sb)) : null;
  onCropMoved = () => {
    const [l0, t0, r0, b0] = sbCrop0;
    if (l0 === l && t0 === t && r0 === r && b0 === b) return;
    sbCrop0 = [l, t, r, b];
    if (calibView || !sb || sb.x == null || sb.y == null) return;
    const r4 = (v) => Math.round(v * 10000) / 10000;
    sb.x = r4(l + ((sb.x - l0) / (r0 - l0)) * (r - l));
    sb.y = r4(t + ((sb.y - t0) / (b0 - t0)) * (b - t));
    drawSB();
  };
  const savedCalib = sb?.calib && metersPerPx(sb.calib) ? { ...sb.calib, px: calibPx(sb.calib) } : null;
  // ほかのバーから写した較正か（保存するときに calib.copied と書き、次に開いたときも、写した較正として扱う）
  let copiedCalib = !!(savedCalib && savedCalib.copied);
  if (savedCalib) delete savedCalib.copied;
  // 較正が確定しているか。「較正を確定」が押されるまでは false（何も確定しない）。「較正をやり直す」が押されたときのみ解除される
  let calibLocked = !!savedCalib;
  let calib = calibLocked ? savedCalib : null;
  if (!calibLocked && sb && !(sb.px > 0) && savedCalib) {
    const p0 = barPx({ ...sb, calib: savedCalib });
    if (p0) sb.px = Math.max(1, Math.round(p0));
  }
  const barFrac = () => (sb && sb.x != null && sb.y != null ? [(sb.x - l) / (r - l), (sb.y - t) / (b - t)] : null);
  const startCalib = (from) => {
    calibFrom = from;
    barHome = barFrac();
    calibView = true;
  };
  // 較正の表示を終える。バーは、基準の線の所ではなく、較正の前にあった所（無ければ、新しいバーの位置）に置く
  const endCalib = () => {
    if (!calibView) return;
    calibView = false;
    calibFrom = null;
    if (!sb) return;
    const [fx, fy] = barHome || [0.05, 0.92];
    if (!barHome) autoSpot = true;
    const r5 = (v) => Math.round(v * 100000) / 100000;
    sb.x = r5(l + fx * (r - l));
    sb.y = r5(t + fy * (b - t));
  };
  let sbDrag = null;
  let textDrag = null;
  let barDrag = null;
  let endDrag = null;
  // 矢印キーで動かす対象：'crop'（トリミングボックス）か 'sb'（スケールバー）。見た目でもどちらが選ばれているかを示す
  let cropTarget = 'crop';
  let sbPicked = false;
  const focusCanvas = () => {
    const ae = document.activeElement;
    if (ae && ae !== areaEl && dlg.contains(ae)) ae.blur?.();
    areaEl?.focus?.({ preventScroll: true });
  };
  const setTarget = (tgt, moveFocus = false) => {
    const next = tgt === 'sb' && sbOK && sb && !sbTools.hidden ? 'sb' : 'crop';
    const changed = cropTarget !== next || sbPicked !== (next === 'sb');
    cropTarget = next;
    sbPicked = next === 'sb';
    rectEl.classList.toggle('active', cropTarget === 'crop');
    if (moveFocus) focusCanvas();
    if (changed && sbOK) drawSB();
  };
  rectEl.classList.add('active');
  let textDx = 0; // 文字の横のずれ（pt）。文字をドラッグして変える
  let hideText = !!sb?.hide_text;
  function syncHideText() {
    hideTextBtn.classList.toggle('on', hideText);
    for (const w of [sizeWrap, boldWrap, gapWrap]) if (w) w.classList.toggle('sb-text-off', hideText);
  }
  sbBtn.hidden = !sbOK;
  // スケールバーのボタンは入／切。入のときだけ下の設定の欄を開く（スケールバーがあれば入で開く）
  const setSbOn = (on) => {
    sbTools.hidden = !on;
    $('#sb-calib-wrap').hidden = !on; // 較正の表示は、スケールバーのボタンの右に出す
    sbBtn.classList.toggle('on', on);
  };
  setSbOn(sbOK && !!sb);
  allChk.checked = false;
  // 設定の欄（線・文字の見た目）
  // 光彩サイズの欄は、光彩にチェックが入っているときだけ出す
  function syncGlow() {
    glowSize.parentElement.hidden = !glowChk.checked;
  }
  const setFields = (o) => {
    const st = sbStyle(o || {});
    colorSel.value = o?.color === 'white' ? 'white' : 'black';
    glowChk.checked = !!st.glow;
    glowSize.value = String(st.glow?.size ?? SB_DEFAULT.glow);
    syncGlow();
    sizeIn.value = String(st.size);
    widthIn.value = String(st.width);
    gapIn.value = String(st.gap);
    boldChk.checked = st.bold;
    textDx = st.dx;
    hideText = st.hideText;
    syncHideText();
  };
  // 新しいバーは、直前に使った見た目で始める
  setFields(sb || sbLast);
  setLenStr(sb?.len > 0 && sb.unit ? fmtLen(sb.len, sb.unit) : '');
  // 同じスライドのほかのスケールバーの設定
  presetSel.parentElement.hidden = !(sbPresets || []).length && !(sb?.len > 0);
  allChk.parentElement.hidden = !(sbPresets || []).length;
  const num = (el, d) => (Number.isFinite(+el.value) && el.value !== '' ? +el.value : d);
  const look = () => ({
    color: colorSel.value,
    glow: glowChk.checked ? Math.max(0.5, num(glowSize, SB_DEFAULT.glow)) : 0,
    size: Math.max(4, num(sizeIn, SB_DEFAULT.size)),
    width: Math.max(0.5, num(widthIn, SB_DEFAULT.width)),
    gap: Math.max(0, num(gapIn, SB_DEFAULT.gap)),
    bold: boldChk.checked,
    dx: textDx,
    hide_text: hideText ? true : undefined,
  });
  // 未確定のあいだの仮のピクセル長（元画像の整数画素）
  const draftPxOf = () => (sb && sb.px > 0 ? Math.max(1, Math.round(sb.px)) : null);
  // 較正の表示：確定前は「較正を確定」ボタン、確定後は「較正：N pixels = L」と「較正をやり直す」ボタンを出す
  const showCalib = () => {
    calibInfo.replaceChildren();
    calibStopBtn.hidden = !calibView;
    recalBtn.textContent = calibLocked && calib ? '較正をやり直す' : '較正する';
    if (calibLocked && calib) {
      calibInfo.append(`較正：${calibPx(calib)} pixels = ${fmtLen(calib.len, calib.unit)}`);
      if (copiedCalib) {
        const hint = document.createElement('span');
        hint.className = 'sb-hint';
        hint.textContent = '（他画像からコピー）';
        calibInfo.append(hint);
      }
      calibOkBtn.hidden = true;
      recalBtn.hidden = false;
    } else if (!calibView) {
      const dpx = draftPxOf();
      calibInfo.append(dpx ? `較正なし（${dpx} pixels）` : '較正なし');
      calibOkBtn.hidden = true;
      recalBtn.hidden = false;
    } else {
      const dpx = draftPxOf();
      const v = parseLen(lenStr());
      if (dpx && v && v.len > 0) {
        calibInfo.append(`較正（未確定）：${dpx} pixels = ${fmtLen(v.len, v.unit)}`);
      } else if (dpx) {
        const hint = document.createElement('span');
        hint.className = 'sb-hint';
        hint.textContent = '（下の欄に長さを入力して「較正を確定」を押してください）';
        calibInfo.append(`較正（未確定）：${dpx} pixels`, hint);
      } else {
        const hint = document.createElement('span');
        hint.className = 'sb-hint';
        hint.textContent = '画像上の基準バーに合わせて横にドラッグし、長さを入力して「較正を確定」を押してください';
        calibInfo.append(hint);
      }
      calibOkBtn.hidden = false;
      calibOkBtn.disabled = !(dpx && v && v.len > 0);
      recalBtn.hidden = true;
    }
    scaleRow.hidden = !(calibLocked && calib) || !scaleRefs.some((p) => p.items.length);
  };
  // 開いたときに書く（ダイアログは使い回すので、書かないと前に開いた画像の較正が残る）
  showCalib();
  // 画面の 1 pt が、このダイアログの画像の上で何 px か
  // 範囲が広い（まだトリミングしていないなど）と、スライドでの比率どおりでは文字と線が大きくなりすぎて、画像や基準の線が見えなくなるので、
  // 上限（文字 10 pt で 25 px、線 3 pt で 7.5 px）を付ける。この画面の中の表示だけで、スライドと書き出しの大きさは変わらない
  const SB_MAX_PX_PER_PT = 2.5;
  const pxPerPt = () => Math.min(SB_MAX_PX_PER_PT, (img.clientWidth / natural.w) / (ptPerNatNow() || ptPerNatural || 0.05));
  const shadow = (g, k) => [0.12, 0.12, 0.2, 0.2, 0.3, 0.3, 0.45, 0.65, 1].map((b) => `0 0 ${(g.size * b * k).toFixed(2)}px ${g.color}`).join(',');
  const drawSB = (preview) => {
    const W = img.clientWidth;
    const kn = W / natural.w; // 元画像の 1 画素 → px
    layer.replaceChildren();
    layer.hidden = !sbOK || (!sb && !preview && sbTools.hidden);
    // 新しく線を引けるのは、較正中だけ。
    // それ以外では、画像の上のドラッグはトリミングの範囲を動かす（引き直すときは「較正をやり直す」）。
    // できている線・両端（長さ変更）・文字は、いつでもつかめる
    layer.style.pointerEvents = calibView ? 'auto' : 'none';
    if (preview) {
      const d = document.createElement('div');
      Object.assign(d.style, { position: 'absolute', left: `${Math.min(preview.x1, preview.x2) * kn}px`, top: `${preview.y * kn - 1.5}px`, width: `${Math.abs(preview.x2 - preview.x1) * kn}px`, height: '3px', background: '#2563eb' });
      layer.append(d);
      return;
    }
    if (!sb) return;
    placeAuto();
    const px = calibLocked && calib ? barPx({ ...sb, calib }) : draftPxOf();
    if (!px) return;
    const st = sbStyle({ ...sb, ...look() });
    const k = pxPerPt();
    const x = sb.x * natural.w * kn;
    const y = sb.y * natural.h * kn;
    const w = px * kn;
    const lw = st.width * k;
    const line = document.createElement('div');
    Object.assign(line.style, {
      position: 'absolute', left: `${x}px`, top: `${y - lw / 2}px`, width: `${w}px`, height: `${lw}px`, background: st.color, pointerEvents: 'none',
      filter: st.glow ? [0.25, 0.5, 1].map((m) => `drop-shadow(0 0 ${st.glow.size * k * m}px ${st.glow.color})`).join(' ') : '',
    });
    layer.append(line);
    // 線をつかむ所（細い線でもつかめるよう、上下に広げた透明の帯）。つかむと、文字ごと動く
    const hit = document.createElement('div');
    const hh = Math.max(14, lw + 10);
    Object.assign(hit.style, { position: 'absolute', left: `${x}px`, top: `${y - hh / 2}px`, width: `${w}px`, height: `${hh}px`, cursor: 'move', pointerEvents: 'auto' });
    hit.title = 'ドラッグして、線と文字を一緒に動かす';
    const grabBar = (e) => {
      e.preventDefault();
      e.stopPropagation();
      barDrag = { p0: natPt(e), x0: sb.x, y0: sb.y, wN: px / natural.w };
      setTarget('sb', true);
    };
    hit.onpointerdown = grabBar;
    layer.append(hit);
    // バーの両端：ドラッグしてバーの長さを変える（確定前は較正用のピクセル長を調整、確定後は較正を反映して数値欄と連動）
    for (const side of ['l', 'r']) {
      const eh = document.createElement('div');
      eh.className = `sb-end${sbPicked || calibView ? ' show' : ''}`;
      const ew = 12;
      const ex = side === 'l' ? (w < 20 ? x - ew + 2 : x - ew / 2) : (w < 20 ? x + w - 2 : x + w - ew / 2);
      Object.assign(eh.style, { left: `${ex}px`, top: `${y - hh / 2}px`, width: `${ew}px`, height: `${hh}px` });
      eh.title = calibLocked ? 'ドラッグしてスケールバーの長さを変更（数値と連動）' : 'ドラッグして較正する線の長さを調整';
      eh.onpointerdown = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const leftPx = sb.x * natural.w;
        endDrag = { side, fixedX: side === 'l' ? leftPx + px : leftPx };
        setTarget('sb', true);
      };
      layer.append(eh);
    }
    let boxL = x;
    let boxR = x + w;
    let boxT = y - lw / 2;
    let boxB = y + lw / 2;
    const label = !hideText && sb.len > 0 && sb.unit ? fmtLen(sb.len, sb.unit) : '';
    if (label) {
      const lh = st.size * 1.2 * k;
      const t = document.createElement('div');
      t.className = 'sb-label';
      t.textContent = label;
      t.title = 'ドラッグして、線と文字を一緒に動かす';
      Object.assign(t.style, {
        position: 'absolute', left: `${x + w / 2 + st.dx * k}px`, pointerEvents: 'auto', cursor: 'move', userSelect: 'none', top: `${y - lw / 2 - st.gap * k - lh}px`, transform: 'translateX(-50%)', whiteSpace: 'nowrap',
        fontFamily: 'Arial, Helvetica, sans-serif', fontSize: `${st.size * k}px`, fontWeight: st.bold ? '700' : '400', lineHeight: `${lh}px`, color: st.color,
        textShadow: st.glow ? shadow(st.glow, k) : 'none',
      });
      t.onpointerdown = grabBar;
      layer.append(t);
      const tl = t.offsetLeft - t.offsetWidth / 2;
      boxL = Math.min(boxL, tl);
      boxR = Math.max(boxR, tl + t.offsetWidth);
      boxT = Math.min(boxT, t.offsetTop);
      boxB = Math.max(boxB, t.offsetTop + t.offsetHeight);
      if (sbPicked) {
        // 数値だけを動かすつまみ（数値の右上の角）
        const g = document.createElement('div');
        g.className = 'sb-grip';
        g.title = 'ドラッグして、数値だけを動かす';
        g.innerHTML = '<svg viewBox="0 0 10 10" width="8" height="8" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M5 1v8M1 5h8"/><path d="M3.5 2.5L5 1l1.5 1.5M3.5 7.5L5 9l1.5-1.5M2.5 3.5L1 5l1.5 1.5M7.5 3.5L9 5l-1.5 1.5"/></svg>';
        // 行の高さの上の空きを除いた、文字の上端の右に置く
        Object.assign(g.style, { left: `${tl + t.offsetWidth}px`, top: `${t.offsetTop + (lh - st.size * k) / 2 - 6}px` });
        g.onpointerdown = (e) => {
          e.preventDefault();
          e.stopPropagation();
          textDrag = { x: e.clientX, y: e.clientY, gap: look().gap, dx: textDx };
          setTarget('sb', true);
        };
        layer.append(g);
      }
    }
    const pad = 5;
    const frame = { left: `${boxL - pad}px`, top: `${boxT - pad}px`, width: `${boxR - boxL + pad * 2}px`, height: `${boxB - boxT + pad * 2}px` };
    // 線と文字を囲む四角の中は、文字の左右の空いた所も、スケールバーとしてつかむ（下のトリミングの枠より優先する）。
    // 較正中は、文字のわきからも新しい線を引けるように、置かない
    if (!calibView) {
      const area = document.createElement('div');
      area.title = hit.title;
      Object.assign(area.style, { position: 'absolute', cursor: 'move', pointerEvents: 'auto', ...frame });
      area.onpointerdown = grabBar;
      layer.prepend(area);
    }
    if (cropTarget === 'sb') {
      const selBox = document.createElement('div');
      selBox.className = 'sb-sel-box';
      Object.assign(selBox.style, frame);
      layer.append(selBox);
    }
  };
  // バーを置ける範囲（割合）。回しているときは、枠が 0〜1 の外に出ることがある
  const spanX = () => (calibView ? [0, 1] : [Math.min(0, l), Math.max(1, r)]);
  const spanY = () => (calibView ? [0, 1] : [Math.min(0, t), Math.max(1, b)]);
  const natPt = (e) => {
    // 画像は回っていることがあるので、画像を置いた枠（回らない）を基準にする
    const R = areaEl.getBoundingClientRect();
    const k = natural.w / img.clientWidth;
    const inR = (v, [lo, hi], n) => Math.min(Math.max(lo * n, v), hi * n);
    const [sx, sy] = calibView ? [0, 0] : [ox, oy];
    return { x: inR((e.clientX - R.left) * k - sx * natural.w, spanX(), natural.w), y: inR((e.clientY - R.top) * k - sy * natural.h, spanY(), natural.h) };
  };
  sbBtn.onclick = () => {
    const on = sbTools.hidden;
    const from = snap();
    setSbOn(on);
    // 切にしたら、スケールバーを外す（⌘Z で戻せる）
    if (!on) {
      endCalib();
      sb = null;
      setTarget('crop', true);
    } else {
      // 較正が確定していて長さも入っていれば、入にした時点でバーを出す（出さないと、適用したときに初めて現れる）
      if (!sb && calibLocked && calib) syncLenInput();
      // 較正がまだなら、較正を始める
      if (!sb && !(calibLocked && calib)) startCalib(from);
      if (sb) setTarget('sb', true);
      else focusCanvas();
    }
    showCalib();
    draw();
    drawSB();
  };
  calibStopBtn.onclick = () => calibFrom && restore(calibFrom);
  calibOkBtn.onclick = () => {
    const dpx = draftPxOf();
    const v = parseLen(lenStr());
    if (!sb || !dpx || !v || !(v.len > 0)) return;
    calib = { px: dpx, len: v.len, unit: v.unit };
    calibLocked = true;
    copiedCalib = false;
    sb.len = v.len;
    sb.unit = v.unit;
    delete sb.px;
    endCalib();
    setTarget('sb', true);
    showCalib();
    draw();
    drawSB();
  };
  recalBtn.onclick = () => {
    startCalib(snap());
    // 「較正をやり直す」が押されたときのみ確定を解除する（いまのバーのピクセル長は仮の線として引き継ぐ）
    if (sb && calib) {
      const curPx = barPx({ ...sb, calib });
      if (curPx > 0) sb.px = Math.max(1, Math.round(curPx));
      // 仮の線は、画像の中に収める
      sb.x = Math.max(0, Math.min(sb.x, 1 - (sb.px || 0) / natural.w));
      sb.y = Math.max(0, Math.min(sb.y, 0.98));
    }
    calibLocked = false;
    calib = null;
    copiedCalib = false;
    focusCanvas();
    showCalib();
    draw();
    drawSB();
  };
  // 長さ・単位を書き換えた：確定後は較正を反映してバーの長さを連動させる（再較正しない）。確定前は仮の数値として保持するだけ
  // ボタンが切のときは何もしない（外したバーを、欄に残っている長さから作り直さない）
  const syncLenInput = () => {
    if (sbTools.hidden) return;
    const v = parseLen(lenStr());
    if (calibLocked && calib) {
      if (v && v.len > 0) {
        const r4 = (val) => Math.round(val * 10000) / 10000;
        if (!sb) {
          sb = { x: r4(l + 0.05 * (r - l)), y: r4(t + 0.92 * (b - t)) };
          autoSpot = true;
        }
        sb.len = v.len;
        sb.unit = v.unit;
        delete sb.px;
      }
      drawSB();
      return;
    }
    if (sb) {
      if (v && v.len > 0) {
        sb.len = v.len;
        sb.unit = v.unit;
      } else {
        delete sb.len;
      }
    }
    showCalib();
    drawSB();
  };
  lenIn.oninput = () => {
    if (sb) setTarget('sb', false);
    syncLenInput();
  };
  lenIn.onchange = () => {
    if (sb) setTarget('sb', false);
    syncLenInput();
  };
  unitSel.onchange = () => {
    if (sb) setTarget('sb', true);
    syncLenInput();
  };
  for (const el of [glowChk, glowSize, sizeIn, widthIn, gapIn, boldChk]) {
    el.oninput = el.onchange = () => {
      if (sb) setTarget('sb', el.type === 'checkbox');
      drawSB();
    };
  }
  // 小さすぎる値・空の欄は、欄を離れたときに、実際に使う値に直す（刻みに合わない小数は、そのまま使う）
  const fixField = { size: sizeIn, width: widthIn, gap: gapIn, glow: glowSize };
  for (const [key, el] of Object.entries(fixField)) {
    const was = el.onchange;
    el.onchange = () => {
      const v = look()[key];
      if (el.value === '' || +el.value !== v) el.value = String(v);
      was();
    };
  }
  glowChk.onchange = glowChk.oninput = () => {
    if (sb) setTarget('sb', true);
    syncGlow();
    drawSB();
  };
  colorSel.onchange = () => {
    // 光彩の既定：黒は有り、白は無し
    glowChk.checked = colorSel.value === 'black';
    if (sb) setTarget('sb', true);
    syncGlow();
    drawSB();
  };
  hideTextBtn.onclick = () => {
    hideText = !hideText;
    syncHideText();
    if (sb) {
      if (hideText) sb.hide_text = true;
      else delete sb.hide_text;
      setTarget('sb', true);
    } else {
      focusCanvas();
    }
    drawSB();
  };
  // ほかのバーの設定を使う：見た目に加えて、位置（画像の中の割合）と長さも写す。
  // この画像をまだ較正していなければ、そのバーの較正も写す（倍率が違う画像なら、較正をやり直す）
  // ほかのバーの設定を使う：見た目・位置・長さを写す。この画像を自分で較正していなければ、そのバーの較正も写す
  // （前にほかのバーから写した較正は、選び直したバーの較正に置き換える）
  const applyPreset = (p) => {
    const src = p.sb;
    const [was, from] = [calibView, calibFrom];
    endCalib();
    setFields(src);
    setSbOn(true);
    sb = { ...(sb || {}) };
    // ほかのバーの位置：トリミングした範囲の中の割合なら、この画像の今の範囲の中の同じ割合にする
    // （範囲の外にあるバーの位置は写さない。写すと、この画像でもバーが見えない所に置かれる）
    const outside = src.frame === 'crop' && (src.x < 0 || src.x > 1 || src.y < 0 || src.y > 1);
    const copyXY = src.x != null && src.y != null && !outside;
    if (copyXY) autoSpot = false;
    if (copyXY) Object.assign(sb, src.frame === 'crop' ? { x: l + src.x * (r - l), y: t + src.y * (b - t) } : { x: src.x, y: src.y });
    else if (sb.x == null) {
      Object.assign(sb, { x: l + 0.05 * (r - l), y: t + 0.92 * (b - t) });
      autoSpot = true;
    }
    if (src.len > 0 && src.unit) {
      Object.assign(sb, { len: src.len, unit: src.unit });
      setLenStr(fmtLen(src.len, src.unit));
    }
    // いまの較正では、バーが画像の幅より長くなるとき（倍率の違う画像の較正が残っているなど）も、そのバーの較正に置き換える
    const tooLong = calibLocked && calib && sb.len > 0 && (barPx({ ...sb, calib }) || 0) > natural.w;
    if ((!calibLocked || !calib || copiedCalib || tooLong) && src.calib && metersPerPx(src.calib)) {
      calib = { ...src.calib, px: calibPx(src.calib) };
      calibLocked = true;
      copiedCalib = true;
    }
    if (calibLocked && calib) delete sb.px;
    else if (src.px > 0) sb.px = src.px;
    // 較正中に、較正のない設定を選んだときは、較正を続ける
    if (was && !(calibLocked && calib)) startCalib(from);
    showCalib();
    draw();
    drawSB();
  };
  // 一覧の先頭は、この画像の今の設定（較正も）。選ぶと、開いたときの設定に戻す
  const calibOpen = calib ? { ...calib } : null;
  const calibLockedOpen = calibLocked;
  const ownPx = sbOpen ? barPx({ ...sbOpen, calib: calibOpen }) : null;
  const ownLabel = sbOpen && sbOpen.len > 0 && sbOpen.unit
    ? `${fmtLen(sbOpen.len, sbOpen.unit)}${ownPx ? ` = ${Math.round(ownPx)} pixels` : ''}（現在：この画像）`
    : null;
  const applyOwn = () => {
    endCalib();
    setFields(sbOpen);
    setSbOn(true);
    sb = { ...JSON.parse(JSON.stringify(sbOpen)), x: sb?.x ?? sbOpen.x, y: sb?.y ?? sbOpen.y };
    setLenStr(fmtLen(sbOpen.len, sbOpen.unit));
    calib = calibOpen ? { ...calibOpen } : null;
    calibLocked = calibLockedOpen;
    copiedCalib = false;
    showCalib();
    draw();
    drawSB();
  };
  const presetItems = [...(ownLabel ? [{ label: ownLabel, own: true }] : []), ...(sbPresets || [])];
  hoverMenu(presetSel, presetItems.map((p) => p.label), (i) => (presetItems[i].own ? applyOwn() : applyPreset(presetItems[i])), null, presetItems.map((p) => p.title || ''));
  // 別のページの、同じ場所の画像のバーと同じ位置にする。大きさは、いまの範囲と収め方で決まる、スライドでの大きさ（pt）で比べる
  const pageGeom = () => {
    const px = !sb ? null : calibLocked && calib ? barPx({ ...sb, calib }) : draftPxOf();
    const k = ptPerNatNow();
    if (!px || !k) return null;
    let [vl, vt, vr, vb] = [l, t, r, b]; // 実際に見える範囲（「ボックスいっぱいに広げる」では、はみ出す分が切れる）
    let kx = k;
    let ky = k;
    if (boxSel.value === 'none' && cellPt && fitSel.value === 'cover') {
      const c = coverPt || cellPt;
      const head = (pos) => (pos === 'left' || pos === 'top' ? 0 : pos === 'right' || pos === 'bottom' ? 1 : 0.5);
      const w = Math.min(r - l, c.w / (k * natural.w));
      const h = Math.min(b - t, c.h / (k * natural.h));
      vl = l + (r - l - w) * head(align);
      vt = t + (b - t - h) * head(valign);
      vr = vl + w;
      vb = vt + h;
    } else if (boxSel.value === 'none' && cellPt && fitSel.value === 'stretch') {
      ky = cellPt.h / ((b - t) * natural.h);
    }
    return { vl, vt, kx, ky, w: (vr - vl) * natural.w * kx, h: (vb - vt) * natural.h * ky, len: px * kx };
  };
  // 新しいバーを、直前のバーと同じ所に置く（直前のバーが無ければ、範囲の左下のまま）
  const placeAuto = () => {
    if (!autoSpot || !sbSpot || !sb || calibView) return;
    const g = pageGeom();
    if (!g) return;
    const { x, y } = sbSpotXY(sbSpot, g);
    const r5 = (v) => Math.round(v * 100000) / 100000;
    sb.x = r5(g.vl + x / (natural.w * g.kx));
    sb.y = r5(g.vt + y / (natural.h * g.ky));
  };
  // いまのバーの位置（次の新しいバーに使う）
  const spotNow = () => {
    const g = pageGeom();
    return g && sbSpotOf({ ...g, x: (sb.x - g.vl) * natural.w * g.kx, y: (sb.y - g.vt) * natural.h * g.ky });
  };
  const pageWhy = (i) => {
    const g = pageGeom();
    return g ? sbPeerWhy(g, sbPages[i].peer) : 'この画像にバーがない';
  };
  const applyPage = (i) => {
    const g = pageGeom();
    if (!g || pageWhy(i)) return;
    const { peer } = sbPages[i];
    autoSpot = false;
    const r5 = (v) => Math.round(v * 100000) / 100000;
    sb.x = r5(g.vl + sbPeerX(peer, g.len) / (natural.w * g.kx));
    sb.y = r5(g.vt + peer.y / (natural.h * g.ky));
    setTarget('sb');
    drawSB();
  };
  $('#sb-page-row').hidden = !sbPages.length;
  hoverMenu($('#sb-page'), sbPages.map((p) => p.label), applyPage, pageWhy);
  // 選んだ画像と同じスケール（スライドの上で 1 m が何 pt か）になるように、範囲の中心を保って範囲を広げる／狭める。
  // 画像からはみ出す分は、範囲を内側へずらす。画像全体でも足りないときは変えない
  const applyScale = (ref) => {
    const mpp = metersPerPx(calib);
    const now = ptPerNatNow();
    if (!mpp || !now || !(ref.ptPerMeter > 0)) return;
    if (boxSel.value === 'wh') {
      // 範囲は変えず、ボックスごと拡大縮小する
      scaleMsg.textContent = '';
      whK = ref.ptPerMeter * mpp;
      draw();
      drawSB();
      return;
    }
    const f = now / (ref.ptPerMeter * mpp);
    const w = (r - l) * f;
    const h = (b - t) * f;
    const mid = [(l + r) / 2, (t + b) / 2];
    const want = [mid[0] - w / 2, mid[1] - h / 2, mid[0] + w / 2, mid[1] + h / 2];
    // 画像の真ん中に置いても収まらない大きさなら、できない
    if (!covers([0.5 - w / 2, 0.5 - h / 2, 0.5 + w / 2, 0.5 + h / 2], natural, ang, 1e-4)) {
      scaleMsg.textContent = 'その画像に合わせるには、画像全体を使っても足りません（そこまで縮小できない）';
      return;
    }
    scaleMsg.textContent = '';
    [l, t, r, b] = want;
    clampMove();
    draw();
    // スケールバーも、範囲の中の同じ位置に動かす（範囲をドラッグしたときと同じ）
    onCropMoved();
    drawSB();
  };
  // 相手の画像は、はじめはこのページのものだけを出す。右の欄で、ほかのページに切り替える
  const scalePage = $('#sb-scale-page');
  scalePage.replaceChildren(...scaleRefs.map((p, i) => new Option(p.label, i)));
  scalePage.hidden = scaleRefs.length < 2;
  const listScales = () => {
    const items = scaleRefs[scalePage.value]?.items || [];
    if (items.length) hoverMenu($('#sb-scale-from'), items.map((x) => x.label), (i) => applyScale(items[i]), null, items.map((x) => x.title));
    else hoverMenu($('#sb-scale-from'), ['較正した画像'], () => {}, () => 'このページにはない');
  };
  scalePage.onchange = listScales;
  listScales();
  // トリミングの範囲を画像全体に戻す（画面は閉じない）
  $('#crop-clear').onclick = () => {
    [l, t, r, b] = [0, 0, 1, 1];
    ang = ox = oy = 0;
    angMsg.textContent = '';
    applyLock(null);
    setTarget('crop', true);
    draw();
  };
  img.onpointerdown = () => {
    if (layer.style.pointerEvents === 'none') setTarget('crop', true);
  };
  layer.onpointerdown = (e) => {
    e.preventDefault();
    e.stopPropagation();
    sbPicked = false;
    const p = natPt(e);
    // 線の両端は元画像の画素の境目にそろえる（較正の pixels 数が元画像の整数の画素になるように）
    sbDrag = { x0: Math.round(p.x), y: p.y, x1: Math.round(p.x) };
  };
  const onSbMove = (e) => {
    if (textDrag) {
      gapIn.value = String(Math.max(0, Math.round((textDrag.gap - (e.clientY - textDrag.y) / pxPerPt()) * 2) / 2));
      textDx = Math.round((textDrag.dx + (e.clientX - textDrag.x) / pxPerPt()) * 2) / 2;
      return drawSB();
    }
    if (endDrag && sb) {
      if (!calibView) autoSpot = false;
      const mx = Math.round(natPt(e).x);
      const fx = Math.round(endDrag.fixedX);
      const xL = endDrag.side === 'l' ? Math.min(mx, fx - 1) : fx;
      const newPx = Math.max(1, endDrag.side === 'l' ? fx - xL : Math.max(fx + 1, mx) - fx);
      const r4 = (val) => Math.round(val * 10000) / 10000;
      sb.x = r4(Math.max(spanX()[0], xL / natural.w));
      if (calibLocked && calib) {
        const mpp = metersPerPx(calib);
        const u = unitSel.value || sb.unit || calib.unit || 'µm';
        const uf = unitFactor(u) || 1e-6;
        const newLen = Math.max(0.001, Math.round(((newPx * mpp) / uf) * 1000) / 1000);
        sb.len = newLen;
        sb.unit = u;
        delete sb.px;
        lenIn.value = String(newLen);
        unitSel.value = u;
      } else {
        sb.px = newPx;
        showCalib();
      }
      return drawSB();
    }
    if (barDrag) {
      if (!calibView) autoSpot = false;
      const p = natPt(e);
      const r4 = (v) => Math.round(v * 10000) / 10000;
      sb.x = r4(Math.min(Math.max(spanX()[0], barDrag.x0 + (p.x - barDrag.p0.x) / natural.w), Math.max(spanX()[0], spanX()[1] - barDrag.wN)));
      sb.y = r4(Math.min(Math.max(spanY()[0], barDrag.y0 + (p.y - barDrag.p0.y) / natural.h), spanY()[1]));
      return drawSB();
    }
    if (!sbDrag) return;
    sbDrag.x1 = Math.round(natPt(e).x);
    drawSB({ x1: sbDrag.x0, x2: sbDrag.x1, y: sbDrag.y });
  };
  const onSbUp = () => {
    if (textDrag || barDrag || endDrag || sbDrag) setTimeout(commit);
    textDrag = null;
    barDrag = null;
    endDrag = null;
    if (!sbDrag) return;
    const d = sbDrag;
    sbDrag = null;
    const px = Math.abs(d.x1 - d.x0);
    const left = Math.min(d.x0, d.x1);
    if (px < 3) return drawSB();
    const r4 = (v) => Math.round(v * 10000) / 10000;
    const v = parseLen(lenStr());
    sb = { ...(sb || {}), x: r4(left / natural.w), y: r4(d.y / natural.h), px, ...(v && v.len > 0 ? { len: v.len, unit: v.unit } : {}) };
    setTarget('sb', !!v);
    if (!v) lenIn.focus();
    showCalib();
    drawSB();
  };
  window.addEventListener('pointermove', onSbMove);
  window.addEventListener('pointerup', onSbUp);
  // 閉じるときの、スケールバーの値（「較正を確定」が押されていない較正は確定させない）
  const sbResult = () => {
    if (!sbOK) return undefined;
    endCalib();
    syncLenInput();
    if (!sb) return null;
    if (!(calibLocked && calib) && !(sb.px > 0)) return null;
    const o = { ...sb, ...look() };
    // 位置は、トリミングした範囲の中の割合で書く
    if (o.x != null && o.y != null) Object.assign(o, sbRelXY(o.x, o.y, [l, t, r, b]));
    if (calibLocked && calib) {
      o.calib = copiedCalib ? { ...calib, copied: true } : calib;
      delete o.px;
    } else {
      delete o.calib;
    }
    // 既定と同じ値は書かない
    if (o.color === 'black') delete o.color;
    if (o.glow === (colorSel.value === 'white' ? 0 : SB_DEFAULT.glow)) delete o.glow;
    for (const key of ['size', 'width']) if (o[key] === SB_DEFAULT[key]) delete o[key];
    if (o.gap === SB_DEFAULT.gap) delete o.gap;
    if (!o.bold) delete o.bold;
    if (!o.dx) delete o.dx;
    if (!o.hide_text) delete o.hide_text;
    return o;
  };
  const sbLook = () => (sbOK ? look() : null);

  // 枠の真ん中から見た、マウスの向き（度）
  const dirOf = (e) => {
    const R = rectEl.getBoundingClientRect();
    return (Math.atan2(e.clientY - (R.top + R.height / 2), e.clientX - (R.left + R.width / 2)) * 180) / Math.PI;
  };
  const onDown = (e) => {
    e.preventDefault();
    setTarget('crop', true);
    if (e.target.closest?.('#crop-rot')) {
      drag = { kind: 'rot', dir: dirOf(e), st: startSpin(ang), snap: e.shiftKey };
      angMsg.textContent = '';
      angLabel.hidden = false;
      dlg.classList.add('rotating');
      return;
    }
    drag = { kind: e.target.dataset.h || 'move', x: e.clientX, y: e.clientY, start: place() };
  };
  const onMove = (e) => {
    if (!drag) return;
    if (drag.kind === 'rot') {
      // 前の位置からの回り分を足していく（何周しても続く）。Shift で 15 度ごと
      const d = dirOf(e);
      let step = d - drag.dir;
      step -= Math.round(step / 360) * 360;
      drag.dir = d;
      if (drag.snap !== e.shiftKey) {
        drag.snap = e.shiftKey;
        drag.st = startSpin(ang);
      }
      turnTo(spinBy(drag.st, step, [l, t, r, b], natural, e.shiftKey));
      return draw();
    }
    const W = img.clientWidth;
    const H = img.clientHeight;
    const dx = (e.clientX - drag.x) / W;
    const dy = (e.clientY - drag.y) / H;
    const st = drag.start;
    const w0 = st.c[2] - st.c[0];
    const h0 = st.c[3] - st.c[1];
    const min = 0.02;
    if (drag.kind === 'move') {
      setFrom(st, dx, dy, w0, h0);
      clampMove();
    } else {
      // 画面での枠。動かしている角 (x, y) と、固定する反対側の角 (ax, ay)
      const k = drag.kind;
      const west = k.includes('w');
      const north = k.includes('n');
      const [l0, t0, r0, b0] = [st.c[0] + st.ox, st.c[1] + st.oy, st.c[2] + st.ox, st.c[3] + st.oy];
      const [ax, ay, x0, y0] = [west ? r0 : l0, north ? b0 : t0, west ? l0 : r0, north ? t0 : b0];
      let x = west ? Math.min(Math.max(0, x0 + dx), ax - min) : Math.max(Math.min(1, x0 + dx), ax + min);
      let y = north ? Math.min(Math.max(0, y0 + dy), ay - min) : Math.max(Math.min(1, y0 + dy), ay + min);
      if (lock.checked) {
        const A = fracAspect();
        let w = Math.abs(x - ax);
        let h = Math.abs(y - ay);
        if (w / h > A) w = h * A;
        else h = w / A;
        x = west ? ax - w : ax + w;
        y = north ? ay - h : ay + h;
      }
      const put = (px, py) => {
        setFrom(st, (px + ax - l0 - r0) / 2, (py + ay - t0 - b0) / 2, Math.abs(px - ax), Math.abs(py - ay));
        return covers([l, t, r, b], natural, ang);
      };
      if (!put(x, y)) {
        // 欠けが出る大きさなら、出ない所まで。斜めに寄せてから、縦横比を保つのでなければ、横・縦にそれぞれ伸ばせる所まで伸ばす
        const reach = (from, to) => {
          let lo = 0;
          let hi = 1;
          for (let i = 0; i < 24; i++) {
            const m = (lo + hi) / 2;
            if (put(from[0] + (to[0] - from[0]) * m, from[1] + (to[1] - from[1]) * m)) lo = m;
            else hi = m;
          }
          return [from[0] + (to[0] - from[0]) * lo, from[1] + (to[1] - from[1]) * lo];
        };
        let p = reach([x0, y0], [x, y]);
        if (!lock.checked) {
          p = reach(p, [x, p[1]]);
          p = reach(p, [p[0], y]);
        }
        put(...p);
      }
    }
    draw();
  };
  const onUp = () => {
    if (!drag) return;
    const rot = drag.kind === 'rot';
    drag = null;
    angLabel.hidden = true;
    dlg.classList.remove('rotating');
    if (rot) draw();
    setTimeout(commit);
  };

  // プルダウンの代わりの一覧：押すと開き、項目にマウスを乗せると apply(i) でその設定を画面に出す（離れたら開いたときの状態に戻す）。
  // 項目を押すと、その設定に決める。一覧の外を押すと閉じて元に戻す
  // why(i)：その項目を使えない理由（使えるなら null）。一覧を開くたびに調べ、使えない項目は理由を添えてグレーにする
  // titles：項目にマウスを乗せたままにすると出る説明
  function hoverMenu(sel, labels, apply, why, titles) {
    sel.hidden = true;
    let w = sel._hm;
    if (!w) {
      w = document.createElement('span');
      w.className = 'hm';
      sel.after(w);
      sel._hm = w;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hm-btn';
    btn.textContent = '選ぶ… ▾';
    const list = document.createElement('div');
    list.className = 'hm-list';
    list.hidden = true;
    let saved = null;
    const close = (keep) => {
      if (list.hidden) return;
      list.hidden = true;
      if (!keep && saved != null) restore(saved);
      saved = null;
      document.removeEventListener('mousedown', outside, true);
    };
    const outside = (e) => {
      if (!w.contains(e.target)) close(false);
    };
    labels.forEach((text, i) => {
      const it = document.createElement('div');
      it.className = 'hm-item';
      it.textContent = text;
      if (titles) it.title = titles[i];
      it.onmouseenter = () => {
        restore(saved);
        if (!it.classList.contains('off')) apply(i);
      };
      it.onclick = () => {
        if (it.classList.contains('off')) return;
        restore(saved);
        apply(i);
        close(true);
        commit();
      };
      list.append(it);
    });
    list.onmouseleave = () => saved != null && restore(saved);
    btn.onclick = () => {
      if (!list.hidden) return close(false);
      saved = snap();
      if (why) {
        [...list.children].forEach((it, i) => {
          const no = why(i);
          it.classList.toggle('off', !!no);
          it.textContent = labels[i] + (no ? `（${no}）` : '');
        });
      }
      // 一覧は、開いた位置に固定する。項目にマウスを乗せて設定を画面に出すと、画面の欄が出入りして一覧が動き、
      // マウスの下の項目が入れ替わって、出す・戻すを繰り返していた（画面が揺れ続けた）
      const br = btn.getBoundingClientRect();
      Object.assign(list.style, { position: 'fixed', left: '0px', top: '0px', bottom: 'auto', minWidth: `${br.width}px`, maxHeight: '' });
      list.hidden = false;
      list.scrollTop = 0;
      // 画面の中に収め、入らない分はスクロールで見る。上に出すと、項目を乗せて試している画像が隠れるので、
      // 上に出すのは、下が 160px より狭くて入りきらないときだけ
      const gap = 8;
      const below = window.innerHeight - br.bottom - gap;
      const above = br.top - gap;
      const up = below < 160 && list.offsetHeight > below && above > below;
      Object.assign(list.style, {
        left: `${Math.max(gap, Math.min(br.left, window.innerWidth - gap - list.offsetWidth))}px`,
        top: up ? 'auto' : `${br.bottom}px`,
        bottom: up ? `${window.innerHeight - br.top}px` : 'auto',
        maxHeight: `${Math.min(window.innerHeight * 0.5, up ? above : below)}px`,
      });
      document.addEventListener('mousedown', outside, true);
    };
    w.replaceChildren(btn, list);
  }

  // この画面の中の「元に戻す」（⌘Z）・「やり直す」（⇧⌘Z）。トリミングの範囲・スケールバーの位置・長さ・見た目を、操作ごとに記録する
  const hist = [];
  const fwd = [];
  const snap = () => JSON.stringify({ c: [l, t, r, b], a: [ang, ox, oy], sb, calib, calibLocked, copiedCalib, tgt: cropTarget, lk: sbOK ? look() : null, len: lenStr(), lock: lock.checked, box: boxSel.value, whK, fit: fitSel.value, on: !sbTools.hidden, cut, cv: calibView, cf: calibFrom, bh: barHome, as: autoSpot });
  // 範囲・角度・収め方・大きさを変えたか。はじめから「幅・高さを変える」で開いたとき、スケールバーだけを直してもボックスが変わらないようにする
  const rangeNow = () => JSON.stringify([[l, t, r, b].map(r3), ang, fitSel.value, whK]);
  let rangeAtOpen = '';
  let cur = null;
  let nudging = false;
  const commit = () => {
    nudging = false;
    const s = snap();
    if (cur != null && s !== cur) {
      hist.push(cur);
      fwd.length = 0;
    }
    cur = s;
  };
  // 矢印キーを続けて押した分は、1 回の履歴にまとめる（⌘Z 1 回で押し始める前に戻る）
  const nudgeCommit = () => {
    const s = snap();
    if (!nudging) {
      if (cur != null && s !== cur) {
        hist.push(cur);
        fwd.length = 0;
      }
      nudging = true;
    } else {
      fwd.length = 0;
    }
    cur = s;
  };
  const restore = (j) => {
    nudging = false;
    const o = JSON.parse(j);
    [l, t, r, b] = o.c;
    [ang, ox, oy] = o.a;
    sbCrop0 = [l, t, r, b]; // 戻したバーの位置は、戻した範囲のときのもの（動かし直さない）
    sb = o.sb;
    calib = o.calib;
    calibLocked = !!o.calibLocked;
    copiedCalib = o.copiedCalib;
    calibView = !!o.cv;
    calibFrom = o.cf;
    barHome = o.bh;
    autoSpot = !!o.as;
    if (o.lk) setFields(o.lk);
    if (cutout) setCut(o.cut || []);
    setLenStr(o.len);
    setSbOn(sbOK && (!!o.sb || !!o.on));
    setTarget(o.tgt || 'crop', false);
    lock.checked = o.lock;
    boxSel.value = o.box;
    whK = o.whK;
    fitSel.value = o.fit;
    syncRatio();
    draw();
    if (sbOK) {
      showCalib();
      drawSB();
    }
  };
  const undo = (redo) => {
    const from = redo ? fwd : hist;
    const to = redo ? hist : fwd;
    if (!from.length) return;
    to.push(cur);
    cur = from.pop();
    restore(cur);
  };
  // 欄を変えた・ボタンを押したあとに記録する（それぞれの処理が済んでから）
  // （ダイアログは開くたびに使い回すので、addEventListener ではなく、毎回置き換える）
  dlg.onchange = () => setTimeout(commit);
  dlg.onclick = (e) => {
    if (e.target.closest?.('button[type=button]')) setTimeout(commit);
  };

  rectEl.onpointerdown = onDown;
  cutBtn.onclick = async () => {
    // 中の画像を回しているときは、枠が傾いて重なるので、範囲の点線は出さない
    // 背景の削除の画面を出しているあいだは、トリミングの画面を隠す
    dlg.classList.add('behind');
    const next = await cutout.edit(cut, ang ? null : [l, t, r, b]).finally(() => dlg.classList.remove('behind'));
    if (!next) return;
    await setCut(next);
    commit();
  };
  // 角度の欄
  angIn.onchange = () => {
    const want = angIn.value === '' ? 0 : normDeg(+angIn.value || 0);
    const got = setAng(want);
    angMsg.textContent = got === want ? '' : `${want}° では欠けが出るので、いちばん近い ${got}° にしました`;
    angIn.value = String(got);
    setTarget('crop', false);
    draw();
  };
  $('#crop-angle-0').onclick = () => {
    const got = setAng(0);
    angMsg.textContent = got ? `0° では欠けが出るので、いちばん近い ${got}° にしました` : '';
    draw();
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  lock.onchange = () => {
    syncRatio();
    applyLock(null);
    setTarget('crop', true);
    draw();
  };

  return new Promise((resolve) => {
    img.onload = () => {
      draw();
      drawSB();
    };
    img.src = url;
    if (img.complete && img.naturalWidth) {
      draw();
      drawSB();
    }
    rangeAtOpen = rangeNow();
    dlg.returnValue = '';
    dlg.showModal();
    setTarget('crop', true);
    hist.length = 0;
    fwd.length = 0;
    cur = null;
    commit();
    // Enter は適用（form の既定では、最初の送信ボタンになってしまう）
    // Backspace は「戻る」（変えたことを当てずに閉じる）
    // 矢印キーは、選ばれている対象（トリミングボックスまたはスケールバー）を画面の 1 画素ずつ動かす（Shift で 10 画素）
    dlg.onkeydown = (e) => {
      if (e.isComposing) return;
      const inTextInput = !!e.target.matches?.('input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea');
      if ((e.metaKey || e.ctrlKey) && (e.key === 'z' || e.key === 'Z')) {
        // 文字の入力欄の中では、その欄の文字の「元に戻す」にする
        if (inTextInput) return;
        e.preventDefault();
        e.stopPropagation();
        return undo(e.shiftKey);
      }
      const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (dir && !e.metaKey && !e.ctrlKey && !e.altKey && !inTextInput) {
        e.preventDefault();
        e.stopPropagation();
        focusCanvas();
        const stepPx = e.shiftKey ? 10 : 1;
        const W = img.clientWidth || 1;
        const H = img.clientHeight || 1;
        const dx = (dir[0] * stepPx) / W;
        const dy = (dir[1] * stepPx) / H;
        if (cropTarget === 'sb' && sbOK && sb && !sbTools.hidden) {
          const px = (calibLocked && calib ? barPx({ ...sb, calib }) : draftPxOf()) || 0;
          const wN = px / natural.w;
          if (!calibView) autoSpot = false;
          const r5 = (v) => Math.round(v * 100000) / 100000;
          sb.x = r5(Math.min(Math.max(spanX()[0], sb.x + dx), Math.max(spanX()[0], spanX()[1] - wN)));
          sb.y = r5(Math.min(Math.max(spanY()[0], sb.y + dy), spanY()[1]));
          drawSB();
          nudgeCommit();
        } else if (!calibView) {
          setFrom(place(), dx, dy, r - l, b - t);
          clampMove();
          draw();
          nudgeCommit();
        }
        return;
      }
      // 文字を書く欄で文字を消すときは、閉じない。押し続けた分（欄で消していた続きなど）でも閉じない
      if (e.key === 'Backspace') {
        if (inTextInput) return;
        e.preventDefault();
        e.stopPropagation(); // 閉じたあとに、後ろのスライドで選んでいるボックスの中身まで消さない
        if (!e.repeat) dlg.close('cancel');
        return;
      }
      if (e.key !== 'Enter') return;
      // 押し続けた分では動かさない（背景の削除の画面を Enter で閉じたあと、押したままで適用したり、また開いたりしない）
      if (e.repeat) return e.preventDefault();
      // 数値・文字の入力欄やプルダウンにカーソルがあるときの Enter は、その欄の値を反映するだけでトリミング画面は閉じない
      if (e.target.matches?.('input:not([type=checkbox]):not([type=radio]), select, textarea')) {
        e.preventDefault();
        e.stopPropagation();
        e.target.dispatchEvent(new Event('change', { bubbles: true }));
        commit();
        return;
      }
      // ボタン（「較正を確定」「戻る」など）にフォーカスがあるときの Enter は、そのボタン自身の操作に任せる
      if (e.target.closest?.('button')) return;
      e.preventDefault();
      dlg.close('ok');
    };
    dlg.onclose = () => {
      dlg.classList.remove('rotating');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointermove', onSbMove);
      window.removeEventListener('pointerup', onSbUp);
      const v = dlg.returnValue;
      if (v === 'ok') {
        if (boxFitOpt && !boxFitFixed) setPref('crop_box_fit', boxSel.value);
        const r5 = (v) => Math.round(v * 1e5) / 1e5;
        const rd = ang ? r5 : r3; // 回しているときは、丸めで端に欠けが出ないように細かく書く
        const full = l <= 0.0005 && t <= 0.0005 && r >= 0.9995 && b >= 0.9995;
        resolve({ crop: full ? 'clear' : [rd(l), rd(t), rd(r), rd(b)], rotate: rotate === undefined ? undefined : ang, fit: fitSel.value, scalebar: sbResult(), sbSpot: sbOK && sb ? spotNow() : null, sbLook: sbLook(), sbAll: sbOK && allChk.checked, cropAll: cropAllChk.checked, boxFit: boxFitFixed === boxSel.value && rangeNow() === rangeAtOpen ? 'none' : boxSel.value, boxScale: whK / whK0, cutout: cutout ? cut : undefined });
      } else if (v === 'graph') resolve({ switchTo: 'graph' });
      else resolve(null);
    };
  });
}
