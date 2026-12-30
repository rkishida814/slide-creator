// グラデーションの設定。色を選ぶ欄に置くボタン（btn）と、押したときだけ開く設定欄（panel）を作る。
//   usage … 使う所。'fill'（塗り・背景：9 通り）/ 'ring'（枠線：時計回り・反時計回り）/ 'text'（文字：左から・右から）/ 'line'（線：始点から・終点から）
//   value … いまの色（"#RRGGBB" か "gradient(…)" か無し）
//   key   … どの欄か。書き換えのたびにパネルが作り直されても、開いたまま・同じ点を選んだままにするために使う
// ボタンを押すと、1 色なら、その色から始まるグラデーションを付けて開く。もう一度押すと閉じるだけで、色は変えない
import { DIRS, MIXES, defaultGrad, dirOf, formatGrad, gradAt, gradCSS, parseGrad, solidOf, svgRing } from '../src/core/gradient.js';
import { btn, candColors, h, normColor, numEl, refreshColorList, selectEl } from './state.js';

// 色・グラデーション → CSS の background の値
export const paintCSS = (v) => (parseGrad(v) ? gradCSS(v, 'bar') : normColor(v));

const DIR_LABEL = {
  right: '左から右へ', left: '右から左へ', down: '上から下へ', up: '下から上へ',
  'right-down': '左上から右下へ', 'left-down': '右上から左下へ', 'right-up': '左下から右上へ', 'left-up': '右下から左上へ', center: '中心から外へ',
  cw: '時計回り', ccw: '反時計回り', forward: '始点から終点へ', back: '終点から始点へ',
};
// 9 通りのタイルの並び：終点の色が来る側に置く
const TILES = ['left-up', 'up', 'right-up', 'left', 'center', 'right', 'left-down', 'down', 'right-down'];

let open = null; // 開いている欄の key
let picked = 0; // 選んでいる点（何番目か）

export function gradField({ key, usage, value, onCommit, onResize }) {
  const b = h('button', 'grad-btn');
  b.type = 'button';
  b.onmousedown = (e) => e.preventDefault(); // 文字の選択を保つ
  const chip = h('i');
  b.append(chip, '▾');
  const panel = h('div', 'grad-panel');
  // 欄（数値・色・プルダウン）のほかを押しても、文字の選択を外さない
  // （この関数から false を返すと、ブラウザは押した操作を取り消し、色の画面もプルダウンも開かなくなる。何も返さないこと）
  panel.onmousedown = (e) => {
    if (!e.target.closest('input, select')) e.preventDefault();
  };
  let g = parseGrad(value) && structuredClone(parseGrad(value));
  if (g) delete g.r;

  const str = () => formatGrad(g);
  const showBtn = () => {
    const on = !!g;
    chip.style.background = on ? gradCSS(str(), 'bar') : 'linear-gradient(to right,#e5e7eb,#6b7280)';
    b.classList.toggle('on', on);
    b.title = on ? 'グラデーションの設定を開く・閉じる' : 'グラデーションにする';
  };
  const commit = () => {
    showBtn();
    draw();
    onCommit(str());
  };
  const colorOf = (i) => {
    if (g.stops[i].c) return g.stops[i].c;
    // auto の点の色は、点の位置の色（位置が重なっているときも、その点の色になる）
    return gradAt(parseGrad(str()), g.stops[i].p);
  };

  function draw() {
    // 位置を続けて打てるように、作り直しても数値の欄にカーソルを残す
    const typing = panel.contains(document.activeElement) && document.activeElement.type === 'number';
    panel.innerHTML = '';
    panel.hidden = !g || open !== key;
    if (panel.hidden) return;
    picked = Math.max(0, Math.min(picked, g.stops.length - 1));
    const last = g.stops.length - 1;
    // 色の帯と点
    const bar = h('div', 'grad-bar');
    bar.title = '押した所に点を足す';
    const at = (e) => {
      const r = bar.getBoundingClientRect();
      return Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * 100) / 100;
    };
    const paint = () => (bar.style.background = gradCSS(str(), 'bar'));
    paint();
    bar.onpointerdown = (e) => {
      if (e.target !== bar || e.button) return;
      const p = at(e);
      if (p <= 0 || p >= 1) return;
      // いまの見た目の色で足す。自動の点は、となりが変わると色が変わるので、いまの色に決めておく（足しただけで見た目が変わらないように）
      const c = gradAt(parseGrad(str()), p);
      const now = g.stops.map((_, i) => colorOf(i));
      g.stops.forEach((x, i) => (x.c = now[i]));
      const i = g.stops.findIndex((s) => s.p > p);
      g.stops.splice(i, 0, { c, p });
      picked = i;
      commit();
    };
    g.stops.forEach((s, i) => {
      const end = i === 0 || i === last;
      let moved = false; // 押したまま動かしたか
      const k = h('button', `grad-stop${end ? ' end' : ''}${s.c ? '' : ' auto'}${i === picked ? ' on' : ''}`);
      k.type = 'button';
      k.style.left = `${s.p * 100}%`;
      k.style.background = colorOf(i);
      k.title = `${i === 0 ? '始点（押すと色を選ぶ）' : i === last ? '終点（押すと色を選ぶ）' : '途中の点（押すと色を選ぶ。ドラッグで動かす）'}`;
      k.onpointerdown = (e) => {
        if (e.button) return;
        picked = i;
        bar.querySelectorAll('.grad-stop').forEach((x) => x.classList.toggle('on', x === k));
        const p0 = s.p;
        moved = false;
        k.setPointerCapture(e.pointerId);
        if (!end) k.onpointermove = (ev) => {
          if (Math.abs(ev.clientX - e.clientX) > 3) moved = true;
          if (!moved) return;
          s.p = Math.max(g.stops[i - 1].p + 0.01, Math.min(g.stops[i + 1].p - 0.01, at(ev)));
          k.style.left = `${s.p * 100}%`;
          paint();
        };
        k.onpointerup = k.onpointercancel = () => {
          k.onpointermove = k.onpointerup = k.onpointercancel = null;
          if (s.p !== p0) commit();
        };
      };
      // 動かさずに押したら、その点の色を選ぶ画面を開く
      k.onclick = () => {
        picked = i;
        draw();
        if (moved) return;
        // キー入力がプレビューに向いたままだと、ブラウザは色を選ぶ画面を開かない。先に欄へ向ける
        const ci = panel.querySelector('input[type=color]');
        ci.focus();
        ci.click();
      };
      bar.append(k);
    });
    // 選んでいる点
    const s = g.stops[picked];
    const isEnd = picked === 0 || picked === last;
    const row1 = h('div', 'grad-row');
    const c = document.createElement('input');
    c.type = 'color';
    c.setAttribute('list', refreshColorList());
    c.value = colorOf(picked);
    // 色の画面で色を動かしているあいだも、帯と点に出す（図に書くのは、色を決めたとき）
    c.oninput = () => {
      s.c = c.value.toUpperCase();
      paint();
      bar.querySelectorAll('.grad-stop').forEach((x, i) => (x.style.background = colorOf(i)));
    };
    c.onchange = () => {
      s.c = c.value.toUpperCase();
      commit();
    };
    row1.append(h('span', null, picked === 0 ? '始点' : picked === last ? '終点' : '途中の点'), colorPick(c, (v) => {
      s.c = v;
      commit();
    }));
    if (!isEnd) {
      const p = numEl(Math.round(s.p * 100), '', (v) => {
        const lo = g.stops[picked - 1].p + 0.01;
        const hi = g.stops[picked + 1].p - 0.01;
        if (v === '' || !Number.isFinite(+v)) return draw();
        s.p = Math.max(lo, Math.min(hi, +v / 100));
        commit();
      }, 1);
      p.title = '点の位置';
      const act = (label, title, fn, on) => {
        const x = btn(label, fn);
        x.className = 'grad-act';
        x.title = title;
        x.disabled = !!on;
        return x;
      };
      row1.append(p, h('span', null, '%'),
        act('自動の色', '両どなりの点の、ちょうど中間の色に戻す', () => {
          s.c = null;
          commit();
        }, !s.c),
        act('点を削除', 'この点だけを消す（グラデーションは残る）', () => {
          g.stops.splice(picked, 1);
          picked = Math.max(0, picked - 1);
          commit();
        }));
    }
    // 補間と方向
    const row2 = h('div', 'grad-row');
    const mix = selectEl(MIXES, g.mix, (v) => {
      g.mix = v;
      commit();
    });
    mix.title = '点と点の間の色の決め方';
    row2.append(h('span', null, '補間'), mix, h('span', null, usage === 'ring' ? '回り' : '方向'), dirPick());
    panel.append(bar, row1, row2);
    if (typing) panel.querySelector('input[type=number]')?.focus();
  }

  // 選んだ点の色の四角：乗せると、候補の色と「任意の色」を出す。四角を押すと、そのまま色を選ぶ画面が開く
  function colorPick(c, onPick) {
    const wrap = h('span', 'grad-color');
    const pop = h('span', 'grad-cands');
    for (const v of candColors()) {
      const x = h('button', 'grad-cand');
      x.type = 'button';
      x.title = v;
      x.style.background = v;
      x.onclick = () => onPick(v);
      pop.append(x);
    }
    let timer = null;
    const hide = () => wrap.classList.remove('open');
    const any = btn('任意の色…', () => {
      hide();
      c.focus();
      c.click();
    });
    any.className = 'grad-act';
    pop.append(any);
    c.addEventListener('mousedown', hide);
    wrap.onmouseenter = (e) => {
      clearTimeout(timer);
      if (e.buttons) return;
      wrap.classList.add('open');
      placePop(pop, c);
    };
    // 四角から一覧へ斜めに動かすと、途中でいったん外れる。すぐには閉じない
    wrap.onmouseleave = () => {
      timer = setTimeout(hide, 300);
    };
    wrap.append(c, pop);
    return wrap;
  }
  // 乗せたものの下（入らなければ上）に、画面からはみ出さないように出す
  function placePop(pop, at) {
    const r = at.getBoundingClientRect();
    const w = pop.offsetWidth;
    const hh = pop.offsetHeight;
    pop.style.left = `${Math.max(4, Math.min(r.left, innerWidth - w - 4))}px`;
    pop.style.top = `${r.bottom + hh + 4 > innerHeight ? r.top - hh : r.bottom}px`;
  }

  function dirTile(d) {
    const t = h('button', `grad-tile${d === dirOf(g, usage) ? ' on' : ''}`);
    t.type = 'button';
    t.title = DIR_LABEL[d];
    const v = formatGrad({ ...g, dir: d });
    if (usage === 'ring') {
      t.innerHTML = `<svg viewBox="0 0 30 24">${svgRing(v, [[6, 5], [24, 5], [24, 19], [6, 19]], 5, 0)}</svg>`;
      t.style.background = '#fff';
    } else t.style.background = gradCSS(v, usage);
    t.onclick = () => {
      g.dir = d;
      commit();
    };
    return t;
  }
  // 塗りは、いまの方向のタイルに乗せると 9 通りを出す。ほかは 2 通りなので、そのまま並べる
  function dirPick() {
    const wrap = h('span', 'grad-dir');
    if (usage !== 'fill') {
      wrap.style.gap = '6px';
      wrap.append(...DIRS[usage].map(dirTile));
      return wrap;
    }
    const cur = dirTile(dirOf(g, usage));
    cur.classList.remove('on');
    cur.title = `${DIR_LABEL[dirOf(g, usage)]}（乗せると一覧を出す）`;
    const pop = h('span', 'grad-tiles');
    pop.append(...TILES.map(dirTile));
    const show = () => {
      wrap.classList.add('open');
      placePop(pop, cur);
    };
    wrap.onmouseenter = show;
    wrap.onmouseleave = () => wrap.classList.remove('open');
    cur.onclick = show;
    wrap.append(cur, pop);
    return wrap;
  }

  b.onclick = () => {
    if (g && open === key) open = null;
    else {
      open = key;
      picked = 0;
      document.querySelectorAll('.grad-panel').forEach((x) => (x.hidden = true)); // 開くのは 1 つだけ
    }
    if (open && !g) {
      g = defaultGrad(normColor(solidOf(value)));
      commit();
    } else draw();
    // 開いて画面の下にはみ出すときは、メニューは開く向きを変え、パネルは上へずらす
    if (onResize) return onResize();
    const host = panel.closest('.support');
    const r = host?.getBoundingClientRect();
    if (open && r && r.bottom > innerHeight - 4) host.style.top = `${Math.max(4, Math.round(innerHeight - 4 - r.height))}px`;
  };
  showBtn();
  draw();
  return { btn: b, panel };
}
