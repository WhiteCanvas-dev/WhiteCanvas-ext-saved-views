// saved-views: 今のタブの状態を名前を付けて覚え、サイドパネルの一覧から新しいタブで開き直す（T328）。
//
// 役割の分け方:
// - この本体（QuickJS）: 保存（app.storage）・今のタブを読む / 開く（app.tabs。権限が要るのはここだけ）・ツリーの書き換え
// - パネルのページ（pages/panel.*。sandbox iframe）: 一覧の描画・ドラッグ・名前の入力。wcPage.call でここを呼ぶ
// ページは状態を持たない（パネルを閉じると捨てられる）。ツリーを書き換える API は、書いたあとのツリーを返す

var PANEL_ID = 'saved-views';
var TREE_KEY = 'tree_v1';
// 読めなかった保存の値の退避先（黙って消さない。利用者が中身を取り出せるように残す）
var BROKEN_KEY = 'tree_v1_broken';
var MAX_NAME = 80;
// フォルダの深さの上限（フォルダの中のフォルダ…が 5 段まで。ビューはどの段のフォルダにも入る）
var MAX_DEPTH = 5;

function t(key) {
  return app.i18n.t(key);
}

// ── ID ──────────────────────────────────────────────────────────
var idSeq = 0;
function newId() {
  idSeq += 1;
  return 'sv_' + Date.now().toString(36) + '_' + Math.floor(Math.random() * 0x7fffffff).toString(36) + idSeq.toString(36);
}

// ── 保存の読み書き ───────────────────────────────────────────────
function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * 保存から読んだ値を確かめながら写す。形が違えば例外（呼ぶ側が「壊れている」として退避する）。
 * 知らない項目は落とす。state の中身は確かめない（開くときに本体の app.tabs.open が確かめる）
 */
function cleanNodes(raw, depth, seen) {
  if (!Array.isArray(raw)) throw new Error('items is not an array');
  var out = [];
  for (var i = 0; i < raw.length; i++) {
    var n = raw[i];
    if (!isObject(n) || typeof n.id !== 'string' || !n.id) throw new Error('bad node');
    if (seen[n.id]) throw new Error('duplicate id');
    seen[n.id] = true;
    var name = typeof n.name === 'string' ? n.name.slice(0, MAX_NAME) : '';
    if (n.type === 'folder') {
      if (depth > MAX_DEPTH) throw new Error('too deep');
      out.push({
        id: n.id,
        type: 'folder',
        name: name,
        open: n.open !== false,
        children: cleanNodes(n.children === undefined ? [] : n.children, depth + 1, seen),
      });
    } else if (n.type === 'view') {
      out.push({ id: n.id, type: 'view', name: name, state: isObject(n.state) ? n.state : {} });
    } else {
      throw new Error('unknown type');
    }
  }
  return out;
}

function loadTree() {
  var raw = app.storage.get(TREE_KEY);
  if (raw === null || raw === undefined || raw === '') return [];
  try {
    var parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!isObject(parsed)) throw new Error('not an object');
    return cleanNodes(parsed.items, 1, {});
  } catch (e) {
    // 壊れた値は空として扱う。元の値は別のキーに残し、次に保存したとき上書きで失われないようにする。
    // 前に退避した値が残っていれば上書きせず、時刻を付けた別のキーに置く（2 回目で 1 回目を消さない）
    var prev = app.storage.get(BROKEN_KEY);
    var key = prev === null || prev === undefined || prev === '' ? BROKEN_KEY : BROKEN_KEY + '_' + Date.now();
    app.storage.set(key, typeof raw === 'string' ? raw : JSON.stringify(raw));
    app.storage.set(TREE_KEY, '');
    // 一覧が空になった理由を知らせる（黙って空にすると、消えたように見える）
    app.notify.post({
      type: 'warning',
      title: t('savedViews.notify.brokenTitle'),
      body: t('savedViews.notify.brokenBody').replace('{key}', key),
    });
    return [];
  }
}

function saveTree(items) {
  app.storage.set(TREE_KEY, JSON.stringify({ version: 1, items: items }));
}

// ── ツリーの操作 ─────────────────────────────────────────────────
/** id の項目を探す。{ node, list（入っている配列）, index, depth（フォルダなら自分の段。ルート直下が 1）, parent } */
function find(items, id, depth, parent) {
  for (var i = 0; i < items.length; i++) {
    var n = items[i];
    if (n.id === id) return { node: n, list: items, index: i, depth: depth, parent: parent || null };
    if (n.type === 'folder') {
      var r = find(n.children, id, depth + 1, n);
      if (r) return r;
    }
  }
  return null;
}

/** フォルダの中に何段のフォルダが重なっているか（自分を 1 と数える。ビューは 0） */
function folderHeight(node) {
  if (node.type !== 'folder') return 0;
  var h = 0;
  for (var i = 0; i < node.children.length; i++) h = Math.max(h, folderHeight(node.children[i]));
  return h + 1;
}

function contains(node, id) {
  if (node.id === id) return true;
  if (node.type !== 'folder') return false;
  for (var i = 0; i < node.children.length; i++) if (contains(node.children[i], id)) return true;
  return false;
}

/**
 * 今のタブの状態から、保存する中身を作る。title は入れない: 名前は項目の name に持ち、開くとき opts.title で渡す。
 * 入れておくと、タブの名前が長いとき（100 文字超）に app.tabs.open が断り、保存はできたのに開けないビューになる
 */
function stateToSave(state) {
  var out = {};
  for (var k in state) {
    if (Object.prototype.hasOwnProperty.call(state, k) && k !== 'title') out[k] = state[k];
  }
  return out;
}

// ── 元に戻す ─────────────────────────────────────────────────────
// 上書きと削除はダイアログで尋ねずにすぐ行うので、直前の 1 回分だけ戻せるようにする。
// 覚えるのは書き換える前のツリーの写し。ほかの書き換えをしたら捨てる（古い「元に戻す」で新しい変更を消さない）
var undoSnapshot = null;

function rememberUndo(items) {
  undoSnapshot = JSON.stringify(items);
}
function forgetUndo() {
  undoSnapshot = null;
}

function cleanName(v) {
  if (typeof v !== 'string') return '';
  return v.replace(/\s+/g, ' ').replace(/^ | $/g, '').slice(0, MAX_NAME);
}

// ── 登録 ─────────────────────────────────────────────────────────
app.hooks.register('app-started', function () {
  app.ui.registerNavItem({
    id: PANEL_ID,
    icon: '<path d="M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" fill="none"/>' +
      '<path d="M9.5 9h5M9.5 12h3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none"/>',
    tooltip: t('savedViews.nav.tooltip'),
  });
  // page を渡して、パネルを manifest の pages のページで描く（中でドラッグの JS を動かすため）
  app.ui.registerSidePanel({ id: PANEL_ID, page: 'panel' });
});

// ── 公開 API（パネルのページが wcPage.call で呼ぶ）───────────────
app.ext.provide('savedViews.load', function () {
  return { items: loadTree() };
});

app.ext.provide('savedViews.saveCurrent', function (params) {
  var state = app.tabs.getActive();
  // メディアのタブ（一覧）でなければ保存しない（設定・URL・ページのタブには覚える状態が無い）
  if (!state) return { error: 'no_media_tab' };
  var items = loadTree();
  var node = { id: newId(), type: 'view', name: cleanName(state.title) || t('savedViews.untitled'), state: stateToSave(state) };
  var parent = params && typeof params.parentId === 'string' ? find(items, params.parentId, 1) : null;
  if (parent && parent.node.type === 'folder') {
    parent.node.children.push(node);
    parent.node.open = true;
  } else {
    items.push(node);
  }
  forgetUndo();
  saveTree(items);
  return { items: items, id: node.id };
});

app.ext.provide('savedViews.open', function (params) {
  var items = loadTree();
  var hit = params && typeof params.id === 'string' ? find(items, params.id, 1) : null;
  if (!hit || hit.node.type !== 'view') return { error: 'not_found' };
  var res = app.tabs.open(hit.node.state, { title: hit.node.name });
  var skinMissing = !!(res && res.skinMissing);
  if (skinMissing) {
    // スキンなしで開いた理由を知らせる。保存した skinId は書き換えない（入れ直せば元のスキンで開く）
    app.notify.post({
      type: 'warning',
      title: t('savedViews.notify.skinMissingTitle'),
      body: t('savedViews.notify.skinMissingBody').replace('{skin}', String(hit.node.state.skinId || '')),
    });
  }
  return { ok: true, skinMissing: skinMissing };
});

app.ext.provide('savedViews.overwrite', function (params) {
  var state = app.tabs.getActive();
  if (!state) return { error: 'no_media_tab' };
  var items = loadTree();
  var hit = params && typeof params.id === 'string' ? find(items, params.id, 1) : null;
  if (!hit || hit.node.type !== 'view') return { error: 'not_found' };
  rememberUndo(items);
  // 名前はそのまま。中身だけ今のタブの状態にする
  hit.node.state = stateToSave(state);
  saveTree(items);
  return { items: items, undo: true };
});

app.ext.provide('savedViews.rename', function (params) {
  var items = loadTree();
  var hit = params && typeof params.id === 'string' ? find(items, params.id, 1) : null;
  if (!hit) return { error: 'not_found' };
  var name = cleanName(params.name);
  // 空の名前には変えない（名前の無い行は押せず、何の項目か分からなくなる）
  if (name && name !== hit.node.name) {
    hit.node.name = name;
    forgetUndo();
    saveTree(items);
  }
  return { items: items };
});

app.ext.provide('savedViews.remove', function (params) {
  var items = loadTree();
  var hit = params && typeof params.id === 'string' ? find(items, params.id, 1) : null;
  if (!hit) return { error: 'not_found' };
  rememberUndo(items);
  if (hit.node.type === 'folder') {
    // フォルダを消しても中身は消さず、ひとつ上の階層の同じ場所へ出す（まとめて失わせない）
    var args = [hit.index, 1].concat(hit.node.children);
    Array.prototype.splice.apply(hit.list, args);
  } else {
    hit.list.splice(hit.index, 1);
  }
  saveTree(items);
  return { items: items, undo: true };
});

app.ext.provide('savedViews.createFolder', function (params) {
  var items = loadTree();
  var parent = params && typeof params.parentId === 'string' ? find(items, params.parentId, 1) : null;
  var node = { id: newId(), type: 'folder', name: t('savedViews.newFolder'), open: true, children: [] };
  if (parent && parent.node.type === 'folder') {
    if (parent.depth + 1 > MAX_DEPTH) return { error: 'too_deep' };
    parent.node.children.push(node);
    parent.node.open = true;
  } else {
    items.push(node);
  }
  forgetUndo();
  saveTree(items);
  return { items: items, id: node.id };
});

// position: 'before' / 'after'（targetId の前後）/ 'inside'（targetId のフォルダの中のいちばん下。targetId が無ければルートのいちばん下）
app.ext.provide('savedViews.move', function (params) {
  var items = loadTree();
  var id = params && params.id;
  var targetId = params && typeof params.targetId === 'string' ? params.targetId : null;
  var position = params && params.position;
  var src = typeof id === 'string' ? find(items, id, 1) : null;
  if (!src) return { error: 'not_found' };
  if (position !== 'before' && position !== 'after' && position !== 'inside') return { error: 'invalid_move' };

  var target = null;
  if (targetId !== null) {
    target = find(items, targetId, 1);
    if (!target) return { error: 'not_found' };
    // 自分自身・自分の中（子孫）へは動かせない
    if (contains(src.node, targetId)) return { error: 'invalid_move' };
    if (position === 'inside' && target.node.type !== 'folder') return { error: 'invalid_move' };
  } else if (position !== 'inside') {
    return { error: 'invalid_move' };
  }

  // 動かした先でフォルダの段が上限を超えないか（動かすのがフォルダのときだけ関係する）
  var height = folderHeight(src.node);
  if (height > 0) {
    var newDepth = target === null ? 1 : (position === 'inside' ? target.depth + 1 : target.depth);
    if (newDepth + height - 1 > MAX_DEPTH) return { error: 'too_deep' };
  }

  // 抜いてから差し込む（抜くと位置がずれるので、差し込む先は抜いたあとで探し直す）
  src.list.splice(src.index, 1);
  if (target === null) {
    items.push(src.node);
  } else {
    var dst = find(items, targetId, 1);
    if (position === 'inside') {
      dst.node.children.push(src.node);
      dst.node.open = true;
    } else {
      dst.list.splice(dst.index + (position === 'after' ? 1 : 0), 0, src.node);
    }
  }
  forgetUndo();
  saveTree(items);
  return { items: items };
});

// フォルダの開閉を覚える（次にパネルを開いたときも同じ見た目にする）。「元に戻す」は捨てない（中身は変えていない）
app.ext.provide('savedViews.setOpen', function (params) {
  var items = loadTree();
  var hit = params && typeof params.id === 'string' ? find(items, params.id, 1) : null;
  if (!hit || hit.node.type !== 'folder') return { error: 'not_found' };
  hit.node.open = !!params.open;
  // 「元に戻す」の写しにも同じ開閉を当てておく必要は無い（戻したとき開閉が少し前の状態になるだけ）
  saveTree(items);
  return { ok: true };
});

app.ext.provide('savedViews.undo', function () {
  if (undoSnapshot === null) return { error: 'nothing_to_undo' };
  var items = JSON.parse(undoSnapshot);
  undoSnapshot = null;
  saveTree(items);
  return { items: items };
});
