// グラデーションの設定。色を選ぶ欄に置くボタン（btn）と、押したときだけ開く設定欄（panel）を作る。
//   usage … 使う所。'fill'（塗り・背景：9 通り）/ 'ring'（枠線：時計回り・反時計回り）/ 'text'（文字：左から・右から）/ 'line'（線：始点から・終点から）
//   value … いまの色（"#RRGGBB" か "gradient(…)" か無し）
//   key   … どの欄か。書き換えのたびにパネルが作り直されても、開いたまま・同じ点を選んだままにするために使う
// ボタンを押すと、1 色なら、その色から始まるグラデーションを付けて開く。もう一度押すと閉じるだけで、色は変えない
import { DIRS, MIXES, defaultGrad, dirOf, formatGrad, gradAt, gradCSS, parseGrad, solidOf, svgRing } from '../src/core/gradient.js';
import { btn, candColors, h, normColor, numEl, selectEl, trackPicker, usedGrads } from './state.js';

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
// 押したあと、まだマウスが外れていないか。押すと設定欄が作り直され、乗ったままなのに「乗せた」と知らされるので、
// 本当に外れて乗せ直したのと見分ける（手は押すあいだにも少し動くので、位置では見分けられない）
let staying = false;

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
    const nameOf = (i) => (i === 0 ? '始点' : i === last ? '終点' : '途中の点');
    // 色の帯と点
    const bar = h('div', 'grad-bar');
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
      let wasOpen = false; // 押す前に、この点の色を選ぶ画面が開いていたか（もう一度押したら、閉じるだけにする）
      const k = h('button', `grad-stop${end ? ' end' : ''}${s.c ? '' : ' auto'}${i === picked ? ' on' : ''}`);
      k.type = 'button';
      k.style.left = `${s.p * 100}%`;
      k.style.background = colorOf(i);
      k.onpointerdown = (e) => {
        if (e.button) return;
        wasOpen = i === picked && !!panel.querySelector('input[type=color]')?.pickerOpen();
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
      // この点を選ぶ。帯と点は作り直さず、下の設定だけを替える
      // （押した点ごと作り直すと、乗ったままなのに「乗せた」と知らされ、開いた色の画面を閉じてしまう）
      const choose = () => {
        picked = i;
        bar.querySelectorAll('.grad-stop').forEach((x) => x.classList.toggle('on', x === k));
        drawRest();
      };
      // 動かさずに押したら、その点の色を選ぶ画面を開く
      k.onclick = () => {
        choose();
        if (!moved && !wasOpen) openPicker();
      };
      bar.append(k, hoverCands(k, {
        label: nameOf(i),
        // 帯のすぐ上に出す（下の設定を隠さない）
        place: (pop) => {
          placePop(pop, k);
          const top = bar.getBoundingClientRect().top - pop.offsetHeight;
          if (top >= 4) pop.style.top = `${top}px`;
        },
        onPick: (v) => {
          picked = i;
          s.c = v;
          commit();
        },
        onAny: () => {
          choose();
          openPicker();
        },
        again: () => panel.querySelectorAll('.grad-stop')[i],
      }));
    });
    // 選んでいる点と、補間・方向
    const rest = h('div', 'grad-rest');
    const drawRest = () => {
      rest.innerHTML = '';
      const s = g.stops[picked];
      const isEnd = picked === 0 || picked === last;
      const row1 = h('div', 'grad-row');
      const c = document.createElement('input');
      c.type = 'color';
      // 候補（list）は付けない。付けると、ブラウザは任意の色を選ぶ画面の代わりに、小さな候補の一覧を出す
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
      trackPicker(c);
      // 「始点」などの名前を押しても、四角を押したのと同じ
      const nm = h('span', 'grad-name', nameOf(picked));
      let nmOpen = false;
      nm.onpointerdown = () => (nmOpen = c.pickerOpen());
      nm.onclick = () => (nmOpen ? c.closePicker() : openPicker());
      row1.append(nm, c, hoverCands(c, {
        place: (pop) => placePop(pop, c),
        onPick: (v) => {
          s.c = v;
          commit();
        },
        onAny: openPicker,
        again: () => panel.querySelector('input[type=color]'),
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
      rest.append(row1, row2);
    };
    drawRest();
    panel.append(bar, rest);
    if (typing) panel.querySelector('input[type=number]')?.focus();
  }

  // el に乗せると、候補の色と「任意の色…」の一覧を出す。
  //   place(pop) … 一覧を置く、onPick(色) … 候補を押した、onAny() … 「任意の色…」を押した、
  //   again()    … 設定欄が作り直されたあとの、同じ役目の要素（一覧を出し直すため）、label … 一覧の頭に書く名前
  // grads なら、色の代わりに、このスライドで使っているグラデーションを並べる（無ければ、一覧を出さない）
  function hoverCands(el, { place, onPick, onAny, again, label, grads }) {
    const pop = h('span', 'grad-cands');
    // 並べるものは、出すたびに調べ直す
    const fill = () => {
      pop.innerHTML = '';
      const list = grads ? candGrads() : candColors();
      if (label) pop.append(h('span', null, label));
      for (const v of list) {
        const x = h('button', grads ? 'grad-tile' : 'grad-cand');
        x.type = 'button';
        if (grads) tileLook(x, v);
        else {
          x.title = v;
          x.style.background = v;
        }
        x.onclick = () => {
          if (grads) hide();
          onPick(v);
        };
        pop.append(x);
      }
      if (any) pop.append(any);
      return list.length > 0;
    };
    let timer = null;
    const hide = () => {
      clearTimeout(timer);
      pop.classList.remove('open');
    };
    const any = onAny && btn('任意の色…', () => {
      hide();
      onAny();
    });
    if (any) any.className = 'grad-act';
    el.showCands = () => {
      document.querySelectorAll('.grad-cands.open').forEach((x) => x.classList.remove('open')); // 出すのは 1 つだけ
      if (!fill()) return;
      pop.classList.add('open');
      place(pop);
    };
    el.addEventListener('pointerdown', () => {
      staying = true;
      hide();
    });
    el.addEventListener('mouseenter', (e) => {
      clearTimeout(timer);
      if (e.buttons || staying) return;
      const c = panel.querySelector('input[type=color]');
      if (!c?.pickerOpen()) return el.showCands();
      // 色を選ぶ画面が開いているときに乗せ直したら、閉じてから候補を出す
      timer = setTimeout(() => {
        c.closePicker();
        (el.isConnected ? el : again?.())?.showCands(); // 選びかけていた色を決めると、設定欄は作り直される
      }, 120);
    });
    pop.addEventListener('mouseenter', () => clearTimeout(timer));
    // 一覧へ移る途中で、いったん外れることがある。すぐには閉じない
    for (const x of [el, pop]) x.addEventListener('mouseleave', () => {
      if (!x.isConnected) return; // 作り直しで消えた要素からの知らせ
      staying = false;
      clearTimeout(timer);
      timer = setTimeout(hide, 300);
    });
    return pop;
  }
  // 選んでいる点の色を選ぶ画面を開く。キー入力がプレビューに向いたままだと、ブラウザは開かないので、先に欄へ向ける
  function openPicker() {
    const ci = panel.querySelector('input[type=color]');
    ci.focus();
    ci.click();
  }
  // 乗せたものの下（入らなければ上）に、画面からはみ出さないように出す
  function placePop(pop, at) {
    const r = at.getBoundingClientRect();
    const w = pop.offsetWidth;
    const hh = pop.offsetHeight;
    pop.style.left = `${Math.max(4, Math.min(r.left, innerWidth - w - 4))}px`;
    pop.style.top = `${r.bottom + hh + 4 > innerHeight ? r.top - hh : r.bottom}px`;
  }

  // グラデーション v を、この欄で使ったときの見た目を、タイル t に付ける
  function tileLook(t, v) {
    if (usage === 'ring') {
      t.innerHTML = `<svg viewBox="0 0 30 24">${svgRing(v, [[6, 5], [24, 5], [24, 19], [6, 19]], 5, 0)}</svg>`;
      t.style.background = '#fff';
    } else t.style.background = gradCSS(v, usage);
  }
  // このスライドで使っているグラデーション（多く使っている順）。この欄で使えない方向は、この欄の既定の方向にして、同じものは 1 つにまとめる
  function candGrads() {
    const count = new Map();
    for (const v of usedGrads()) {
      const x = parseGrad(v);
      if (!x) continue;
      const k = formatGrad({ ...x, dir: dirOf(x, usage) });
      count.set(k, (count.get(k) || 0) + 1);
    }
    return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  }

  function dirTile(d) {
    const t = h('button', `grad-tile${d === dirOf(g, usage) ? ' on' : ''}`);
    t.type = 'button';
    t.title = DIR_LABEL[d];
    tileLook(t, formatGrad({ ...g, dir: d }));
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
  // ボタンに乗せると、使っているグラデーションを出す。押すと、それを付ける（設定欄は、開いていなければ開かない）
  const wrap = h('span', 'grad-wrap');
  const cands = hoverCands(b, {
    grads: true,
    label: '使用中',
    place: (pop) => placePop(pop, b),
    onPick: (v) => {
      g = structuredClone(parseGrad(v));
      delete g.r;
      picked = 0;
      commit();
    },
  });
  cands.onmousedown = (e) => e.preventDefault(); // 文字の選択を保つ
  wrap.append(b, cands);
  return { btn: wrap, panel };
}
