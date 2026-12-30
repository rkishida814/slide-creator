// 編集画面の設定（ボックスの線の表示・フリーレイアウトモード・書き出す形式・直前に使った書式など）。
// layout.yaml の editor: に書き、フォルダを開いたときに読む。ブラウザには覚えない（消えることがあり、ほかのブラウザ・パソコンに引き継がれないため）
import { stringify, setProp, YAML } from './edit.js';
import { S, $ } from './state.js';
import { anyDirty } from './loader.js';

// 前の版がブラウザに覚えた値。layout.yaml にまだ無い項目だけ、最初の値として使う（ここから先は書かない）
function oldPrefs(source) {
  const out = {};
  const get = (key, name, conv) => {
    const v = localStorage.getItem(key);
    if (v != null) out[name] = conv(v);
  };
  try {
    get('slide-creator.outline', 'outline', (v) => v !== '0');
    get('slide-creator.lockRatio', 'lock_ratio', (v) => v !== '0');
    get('slide-creator.scaleFont', 'scale_font', (v) => v === '1');
    get('export-kind', 'export_kind', String);
    get('crop-boxfit', 'crop_box_fit', String);
    get('slideCreator.underImgs', 'under_images', JSON.parse);
    if (!source.memory) get(`slide-creator.last.${source.name}`, 'last_use', JSON.parse);
  } catch {
    // 読めない値は使わない
  }
  return out;
}

const clean = (v) => JSON.parse(JSON.stringify(v));
const written = () => S.files['layout.yaml']?.doc?.get?.('editor')?.toJSON?.() || {};

// 図を開いたとき
export function loadPrefs(source) {
  S.prefs = { ...oldPrefs(source), ...written() };
  const lu = S.prefs.last_use;
  S.lastUse = lu && typeof lu === 'object' ? lu : {};
  S.freeLayout = S.prefs.free_layout === true;
  S.outline = $('#chk-outline').checked = S.prefs.outline !== false;
  const kind = $('#export-kind');
  kind.value = S.prefs.export_kind;
  if (kind.selectedIndex < 0) kind.value = 'pptx';
  kind.dispatchEvent(new Event('blur')); // 閉じているときの短い名前にする
}
export const pref = (name, dflt) => S.prefs?.[name] ?? dflt;

// いまの設定を layout.yaml の中身に写す。設定は編集の内容ではないので、⌘Z の 1 回には数えず、
// ⌘Z・⌘⇧Z で移ったときも、いまの設定のままにする（戻したあとに、もう一度これを呼ぶ）
export function writePrefs() {
  const f = S.files['layout.yaml'];
  if (!f || !S.prefs || !YAML.isMap(f.doc.contents)) return;
  const next = clean(S.prefs);
  if (JSON.stringify(next) === JSON.stringify(written())) return;
  setProp(f.doc, [], 'editor', next);
  f.text = stringify(f.doc);
  f.dirty = f.text !== S.saved?.['layout.yaml'];
  $('#btn-save').disabled = !anyDirty();
}
export function setPref(name, value) {
  S.prefs = { ...(S.prefs || {}), [name]: value };
  writePrefs();
}
// 直前に使った書式を覚える。書き換えの途中で呼ばれるので、その書き換えが済んでから写す
export function saveLastUse() {
  S.prefs = { ...(S.prefs || {}), last_use: S.lastUse || {} };
  queueMicrotask(writePrefs);
}
