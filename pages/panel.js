// Saved Views のサイドパネルのページ（sandbox iframe の中で動く。T140 の「ページのパネル」）。
//
// ここは描画と操作だけを持つ。保存・今のタブを読む・タブを開くのは Extension 本体（plugins/main.js）で、
// wcPage.call で頼む。ツリーを書き換える API は書いたあとのツリーを返すので、それで描き直す。
// パネルを閉じるとこのページは捨てられる（開くたびに読み直す）ので、ここに覚えておく状態は置かない

(function () {
  'use strict';

  var listEl = document.getElementById('sv-list');
  var emptyEl = document.getElementById('sv-empty');
  var messageEl = document.getElementById('sv-message');
  var t = wcPage.t;
  var esc = wcPage.escapeHtml;

  // 掴んだ扱いにするまでの動き（これより小さい動きはクリック）
  var DRAG_THRESHOLD_PX = 4;
  // 閉じたフォルダの上で止めてから開くまで
  var HOVER_OPEN_MS = 600;
  // 一覧の上下の端からこの幅に入ったら自動でスクロールする
  var AUTOSCROLL_EDGE_PX = 28;
  var AUTOSCROLL_STEP_PX = 8;
  // 知らせ（「元に戻す」など）を出しておく時間
  var MESSAGE_MS = 6000;
  var MAX_NAME = 80;

  var items = [];
  var selectedId = null;
  var renamingId = null;

  // ── 文言 ──────────────────────────────────────────────────────
  document.getElementById('sv-title').textContent = t('savedViews.title');
  document.getElementById('sv-save-label').textContent = t('savedViews.save');
  document.getElementById('sv-save').title = t('savedViews.saveTooltip');
  var folderBtn = document.getElementById('sv-new-folder');
  folderBtn.title = t('savedViews.newFolder');
  folderBtn.setAttribute('aria-label', t('savedViews.newFolder'));
  document.getElementById('sv-empty-title').textContent = t('savedViews.empty.title');
  document.getElementById('sv-empty-body').textContent = t('savedViews.empty.body');

  // ── ツリーの読み取り ──────────────────────────────────────────
  function findNode(list, id, parent) {
    for (var i = 0; i < list.length; i++) {
      var n = list[i];
      if (n.id === id) return { node: n, parent: parent || null };
      if (n.type === 'folder') {
        var r = findNode(n.children, id, n);
        if (r) return r;
      }
    }
    return null;
  }

  function contains(node, id) {
    if (node.id === id) return true;
    if (node.type !== 'folder') return false;
    for (var i = 0; i < node.children.length; i++) if (contains(node.children[i], id)) return true;
    return false;
  }

  /** 見えている行（閉じたフォルダの中は入れない）を上から順に */
  function visibleRows(list, depth, out) {
    for (var i = 0; i < list.length; i++) {
      var n = list[i];
      out.push({ node: n, depth: depth });
      if (n.type === 'folder' && n.open !== false) visibleRows(n.children, depth + 1, out);
    }
    return out;
  }

  /**
   * 並び・表示の値を表示言語の言葉にする（T335）。本体が値を足したなどで訳が無いものは、値をそのまま出す
   * （要約が欠けるより、内部の名前でも出るほうが条件を確かめられる）
   */
  function valueLabel(kind, value) {
    var key = 'savedViews.summary.' + kind + '.' + value;
    var text = t(key);
    return text && text !== key ? text : value;
  }

  /** 項目に乗せたときに出す、保存した中身の要約（開かずに条件を確かめられるように） */
  function summary(state) {
    var s = state || {};
    var lines = [];
    if (typeof s.query === 'string' && s.query) lines.push(t('savedViews.summary.query') + ': ' + s.query);
    if (Array.isArray(s.filters) && s.filters.length) {
      lines.push(t('savedViews.summary.filters') + ': ' + s.filters.map(function (f) { return f && (f.label || f.value); }).filter(Boolean).join(' / '));
    }
    if (lines.length === 0) lines.push(t('savedViews.summary.none'));
    if (s.sort && s.sort.key) {
      // ランダムは並びの値に種が付く（random:<種>）。種は利用者には意味が無いので出さない。
      // 向きもランダムでは意味が無いので付けない
      var isRandom = /^random:/.test(s.sort.key);
      lines.push(t('savedViews.summary.sort') + ': ' + valueLabel('sort', isRandom ? 'random' : s.sort.key) +
        (isRandom ? '' : ' ' + t(s.sort.dir === 'asc' ? 'savedViews.summary.asc' : 'savedViews.summary.desc')));
    }
    if (s.view && s.view.mode) lines.push(t('savedViews.summary.view') + ': ' + valueLabel('view', s.view.mode));
    if (s.skinId) lines.push(t('savedViews.summary.skin') + ': ' + s.skinId);
    return lines.join('\n');
  }

  // ── 描画 ──────────────────────────────────────────────────────
  var ICON_VIEW = '<svg class="sv-row__icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  var ICON_FOLDER = '<svg class="sv-row__icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  var ICON_CHEVRON = '<svg viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M4 2l4 4-4 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function render() {
    var rows = visibleRows(items, 0, []);
    var html = '';
    for (var i = 0; i < rows.length; i++) {
      var n = rows[i].node;
      var isFolder = n.type === 'folder';
      var cls = 'sv-row' + (n.id === selectedId ? ' sv-row--selected' : '') + (isFolder && n.open !== false ? ' sv-row--open' : '');
      html += '<div class="' + cls + '" role="treeitem" data-id="' + esc(n.id) + '" data-type="' + n.type + '" data-depth="' + rows[i].depth + '"' +
        ' style="--sv-depth:' + rows[i].depth + '"' +
        (isFolder ? ' aria-expanded="' + (n.open !== false) + '"' : ' title="' + esc(summary(n.state)) + '"') + '>' +
        '<span class="sv-row__chevron">' + (isFolder ? ICON_CHEVRON : '') + '</span>' +
        (isFolder ? ICON_FOLDER : ICON_VIEW) +
        (n.id === renamingId
          ? '<input class="sv-rename" type="text" maxlength="' + MAX_NAME + '" value="' + esc(n.name) + '">'
          : '<span class="sv-row__name">' + esc(n.name) + '</span>') +
        '</div>';
    }
    listEl.innerHTML = html;
    var empty = items.length === 0;
    emptyEl.hidden = !empty;
    listEl.hidden = empty;
    // 回帰が「読み終わった」を待つ目印
    listEl.dataset.loaded = '1';
    if (renamingId) {
      var input = listEl.querySelector('.sv-rename');
      if (input) {
        input.focus();
        input.select();
      }
    }
  }

  function setItems(next) {
    items = Array.isArray(next) ? next : [];
    if (selectedId && !findNode(items, selectedId)) selectedId = null;
    render();
  }

  // ── 知らせ ────────────────────────────────────────────────────
  var messageTimer = null;
  function hideMessage() {
    if (messageTimer) clearTimeout(messageTimer);
    messageTimer = null;
    messageEl.hidden = true;
    messageEl.innerHTML = '';
  }

  /** opts.undo: 「元に戻す」のボタンを付ける。opts.warn: 注意の色にする */
  function showMessage(text, opts) {
    hideMessage();
    var o = opts || {};
    messageEl.className = 'sv-message' + (o.warn ? ' sv-message--warn' : '');
    messageEl.innerHTML = '<span class="sv-message__text">' + esc(text) + '</span>' +
      (o.undo ? '<button type="button" class="sv-undo">' + esc(t('savedViews.undo')) + '</button>' : '');
    messageEl.hidden = false;
    messageTimer = setTimeout(hideMessage, MESSAGE_MS);
  }

  var ERROR_KEYS = {
    no_media_tab: 'savedViews.message.noMediaTab',
    too_deep: 'savedViews.message.tooDeep',
    invalid_move: 'savedViews.message.invalidMove',
    not_found: 'savedViews.message.notFound',
    nothing_to_undo: 'savedViews.message.nothingToUndo',
  };

  /**
   * Extension 本体を呼ぶ。{ error } が返ったら理由を出し、null を返す。
   * 通信そのものの失敗（Extension が止まった等）も、黙って捨てずに知らせる
   */
  function call(api, params) {
    return wcPage.call('savedViews.' + api, params || {}).then(function (res) {
      if (res && res.error) {
        showMessage(t(ERROR_KEYS[res.error] || 'savedViews.message.failed'), { warn: true });
        // 項目が無い = 一覧が古い（別の窓や設定のインポートで変わった）。読み直して合わせる
        if (res.error === 'not_found') reload();
        return null;
      }
      return res;
    }, function (e) {
      showMessage(t('savedViews.message.failed') + ': ' + String(e && e.message ? e.message : e), { warn: true });
      return null;
    });
  }

  function reload() {
    return wcPage.call('savedViews.load', {}).then(function (res) { setItems(res && res.items); }, function (e) {
      showMessage(t('savedViews.message.failed') + ': ' + String(e && e.message ? e.message : e), { warn: true });
      setItems([]);
    });
  }

  // ── 操作 ──────────────────────────────────────────────────────
  /** 選んでいるのがフォルダならその ID（保存・フォルダの作成は、選んでいるフォルダの中へ入れる） */
  function selectedFolderId() {
    var hit = selectedId ? findNode(items, selectedId) : null;
    return hit && hit.node.type === 'folder' ? hit.node.id : null;
  }

  // 保存・フォルダの作成の途中（Extension の返事を待っている間）。連打で 2 件できないようにする
  var creating = false;

  function saveCurrent(parentId) {
    if (creating) return Promise.resolve();
    creating = true;
    hideMessage();
    return call('saveCurrent', { parentId: parentId || null }).then(function (res) {
      creating = false;
      if (!res) return;
      selectedId = res.id;
      // 保存したらすぐ名前を付けられるようにする（既定は今のタブの名前）
      renamingId = res.id;
      setItems(res.items);
    });
  }

  function createFolder(parentId) {
    if (creating) return Promise.resolve();
    creating = true;
    hideMessage();
    return call('createFolder', { parentId: parentId || null }).then(function (res) {
      creating = false;
      if (!res) return;
      selectedId = res.id;
      renamingId = res.id;
      setItems(res.items);
    });
  }

  function openView(id) {
    return call('open', { id: id });
  }

  function toggleFolder(id) {
    var hit = findNode(items, id);
    if (!hit || hit.node.type !== 'folder') return;
    hit.node.open = hit.node.open === false;
    render();
    // 開閉は見た目だけなので、覚えるのは失敗しても知らせない
    wcPage.call('savedViews.setOpen', { id: id, open: hit.node.open }).catch(function () {});
  }

  function startRename(id) {
    hideMessage();
    selectedId = id;
    renamingId = id;
    render();
  }

  function finishRename(commit) {
    if (!renamingId) return;
    var id = renamingId;
    var input = listEl.querySelector('.sv-rename');
    var name = input ? input.value : '';
    renamingId = null;
    if (!commit) {
      render();
      listEl.focus();
      return;
    }
    call('rename', { id: id, name: name }).then(function (res) {
      if (res) setItems(res.items); else render();
      listEl.focus();
    });
  }

  function overwrite(id) {
    return call('overwrite', { id: id }).then(function (res) {
      if (!res) return;
      setItems(res.items);
      showMessage(t('savedViews.message.overwritten'), { undo: true });
    });
  }

  function removeNode(id) {
    return call('remove', { id: id }).then(function (res) {
      if (!res) return;
      setItems(res.items);
      showMessage(t('savedViews.message.removed'), { undo: true });
    });
  }

  function undo() {
    hideMessage();
    return call('undo', {}).then(function (res) { if (res) setItems(res.items); });
  }

  function move(id, targetId, position) {
    return call('move', { id: id, targetId: targetId, position: position }).then(function (res) {
      if (res) {
        selectedId = id;
        setItems(res.items);
      }
    });
  }

  // ── ボタン ────────────────────────────────────────────────────
  document.getElementById('sv-save').addEventListener('click', function () { saveCurrent(selectedFolderId()); });
  folderBtn.addEventListener('click', function () { createFolder(selectedFolderId()); });
  messageEl.addEventListener('click', function (e) {
    if (e.target.closest('.sv-undo')) undo();
  });

  // ── クリック ──────────────────────────────────────────────────
  // ドラッグのあとに来る click は捨てる（落とした先の行を開いてしまうため）
  var suppressClick = false;

  listEl.addEventListener('click', function (e) {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    if (e.target.closest('.sv-rename')) return;
    var row = e.target.closest('.sv-row');
    if (!row) {
      // 何もない所を押したら選択を外す（保存・フォルダの作成の先をルートに戻せるように）
      if (selectedId) {
        selectedId = null;
        render();
      }
      return;
    }
    if (renamingId) finishRename(true);
    selectedId = row.dataset.id;
    if (row.dataset.type === 'folder') {
      toggleFolder(row.dataset.id);
    } else {
      render();
      // ダブルクリックの 2 回目では開かない（同じタブが 2 枚開いてしまう）
      if (e.detail <= 1) openView(row.dataset.id);
    }
  });

  // ── 名前の入力 ────────────────────────────────────────────────
  listEl.addEventListener('keydown', function (e) {
    if (!e.target.closest || !e.target.closest('.sv-rename')) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      finishRename(true);
    } else if (e.key === 'Escape') {
      // 入力の取り消しに使うので、本体へ「Esc が押された」と知らせない（preventDefault するとランタイムが知らせない）
      e.preventDefault();
      e.stopPropagation();
      finishRename(false);
    } else {
      // 入力欄の中のキー（Delete・矢印）で一覧の操作が動かないようにする
      e.stopPropagation();
    }
  }, true);

  listEl.addEventListener('focusout', function (e) {
    // 入力欄の外を押したら決定する（ブラウザのタブの名前の変更と同じ）
    if (e.target.closest && e.target.closest('.sv-rename') && renamingId) finishRename(true);
  });

  // ── キーボード ────────────────────────────────────────────────
  listEl.addEventListener('keydown', function (e) {
    if (renamingId || drag) return;
    var rows = visibleRows(items, 0, []);
    if (rows.length === 0) return;
    var index = -1;
    for (var i = 0; i < rows.length; i++) if (rows[i].node.id === selectedId) index = i;
    var current = index >= 0 ? rows[index].node : null;

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      var next = e.key === 'ArrowDown' ? Math.min(rows.length - 1, index + 1) : Math.max(0, index < 0 ? 0 : index - 1);
      selectedId = rows[next].node.id;
      render();
      var el = listEl.querySelector('.sv-row--selected');
      if (el) el.scrollIntoView({ block: 'nearest' });
    } else if (!current) {
      return;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (current.type === 'folder') toggleFolder(current.id); else openView(current.id);
    } else if (e.key === 'F2') {
      e.preventDefault();
      startRename(current.id);
    } else if (e.key === 'Delete') {
      e.preventDefault();
      removeNode(current.id);
    } else if (e.key === 'ArrowRight' && current.type === 'folder' && current.open === false) {
      e.preventDefault();
      toggleFolder(current.id);
    } else if (e.key === 'ArrowLeft' && current.type === 'folder' && current.open !== false) {
      e.preventDefault();
      toggleFolder(current.id);
    }
  });

  // ── 右クリックのメニュー（本体が iframe の外に描く。狭いパネルの中で描くと端で切れる）──────
  // document で受ける: 一覧が空のときは一覧そのものが隠れているので、空の案内の上でも「何もない所」のメニューを出す。
  // ブラウザのメニューは、どこを右クリックしても出さない
  document.addEventListener('contextmenu', function (e) {
    e.preventDefault();
    // 見出しのボタン・知らせの上では出さない（そこには対象が無い）
    if (e.target.closest('.sv-header') || e.target.closest('.sv-message') || e.target.closest('.sv-rename')) return;
    if (renamingId) finishRename(true);
    var row = e.target.closest('.sv-row');
    var menu;
    var id = row ? row.dataset.id : null;
    if (row && row.dataset.type === 'view') {
      menu = [
        { id: 'open', label: t('savedViews.menu.open') },
        { id: 'overwrite', label: t('savedViews.menu.overwrite') },
        { separator: true },
        { id: 'rename', label: t('savedViews.menu.rename') },
        { id: 'remove', label: t('savedViews.menu.remove'), danger: true },
      ];
    } else if (row) {
      menu = [
        { id: 'saveHere', label: t('savedViews.menu.saveHere') },
        { id: 'newFolder', label: t('savedViews.newFolder') },
        { separator: true },
        { id: 'rename', label: t('savedViews.menu.rename') },
        { id: 'remove', label: t('savedViews.menu.remove'), danger: true },
      ];
    } else {
      menu = [
        { id: 'saveRoot', label: t('savedViews.menu.saveCurrent') },
        { id: 'newFolderRoot', label: t('savedViews.newFolder') },
      ];
    }
    if (id) {
      selectedId = id;
      render();
    }
    wcPage.ui.showContextMenu(menu, { x: e.clientX, y: e.clientY }).then(function (picked) {
      if (picked === 'open') openView(id);
      else if (picked === 'overwrite') overwrite(id);
      else if (picked === 'rename') startRename(id);
      else if (picked === 'remove') removeNode(id);
      else if (picked === 'saveHere') saveCurrent(id);
      else if (picked === 'newFolder') createFolder(id);
      else if (picked === 'saveRoot') saveCurrent(null);
      else if (picked === 'newFolderRoot') createFolder(null);
    }, function () { /* メニューを出せなかった（本体が断った）ときは何もしない */ });
  });

  // ── ドラッグ & ドロップ ────────────────────────────────────────
  // HTML の drag & drop ではなく pointer イベントで書く（落とす先の線・フォルダの中へ・端での自動スクロールを自分で決めるため）
  // drag: { id, pointerId, startX, startY, active, drop: { targetId, position } | null, hoverId, hoverTimer, scrollTimer, lastY }
  var drag = null;
  // Esc で取り消したあと、ボタンを離すまでの間。離したときに来る click を捨てる（取り消したのに行が開いてしまう）
  var cancelledUntilUp = false;

  function swallowNextClick() {
    suppressClick = true;
    setTimeout(function () { suppressClick = false; }, 0);
  }

  function clearDropMarks() {
    var marked = listEl.querySelectorAll('.sv-row--drop-before, .sv-row--drop-after, .sv-row--drop-inside');
    for (var i = 0; i < marked.length; i++) marked[i].classList.remove('sv-row--drop-before', 'sv-row--drop-after', 'sv-row--drop-inside');
    listEl.classList.remove('sv-list--drop-end');
  }

  /** ポインタの位置から落とす先を決める。落とせない所は null */
  function dropAt(y) {
    var rowEls = listEl.querySelectorAll('.sv-row');
    var src = findNode(items, drag.id);
    if (!src) return null;
    for (var i = 0; i < rowEls.length; i++) {
      var el = rowEls[i];
      var r = el.getBoundingClientRect();
      if (y < r.top || y > r.bottom) continue;
      var targetId = el.dataset.id;
      // 自分自身・自分の中（フォルダを自分の子孫の所へ）には落とせない
      if (contains(src.node, targetId)) return null;
      var rel = (y - r.top) / r.height;
      var position;
      if (el.dataset.type === 'folder') {
        // フォルダは上 1/4・下 1/4 が前後、真ん中が「中へ」
        position = rel < 0.25 ? 'before' : rel > 0.75 ? 'after' : 'inside';
        // 開いているフォルダの下 1/4 は、見た目では「中の先頭の上」なので、中へ入れる
        if (position === 'after' && el.classList.contains('sv-row--open') && findNode(items, targetId).node.children.length > 0) position = 'inside';
      } else {
        position = rel < 0.5 ? 'before' : 'after';
      }
      return { targetId: targetId, position: position, el: el };
    }
    // どの行の上でもない: 最後の行より下なら、ルートのいちばん下へ
    if (rowEls.length > 0 && y > rowEls[rowEls.length - 1].getBoundingClientRect().bottom) {
      return { targetId: null, position: 'inside', el: null };
    }
    return null;
  }

  function stopHoverTimer() {
    if (drag && drag.hoverTimer) clearTimeout(drag.hoverTimer);
    if (drag) {
      drag.hoverTimer = null;
      drag.hoverId = null;
    }
  }

  function updateDrop(y) {
    clearDropMarks();
    drag.lastY = y;
    var drop = dropAt(y);
    drag.drop = drop;
    if (!drop) {
      stopHoverTimer();
      return;
    }
    if (drop.el) drop.el.classList.add('sv-row--drop-' + drop.position);
    else listEl.classList.add('sv-list--drop-end');

    // 閉じたフォルダの上でしばらく止めたら開く（中の決まった場所へ落とせるように）
    var closedFolder = drop.el && drop.el.dataset.type === 'folder' && !drop.el.classList.contains('sv-row--open') ? drop.targetId : null;
    if (closedFolder !== drag.hoverId) {
      stopHoverTimer();
      if (closedFolder) {
        drag.hoverId = closedFolder;
        drag.hoverTimer = setTimeout(function () {
          if (!drag) return;
          var hit = findNode(items, closedFolder);
          if (hit && hit.node.open === false) {
            hit.node.open = true;
            render();
            markDragging();
            updateDrop(drag.lastY);
            wcPage.call('savedViews.setOpen', { id: closedFolder, open: true }).catch(function () {});
          }
        }, HOVER_OPEN_MS);
      }
    }
  }

  function markDragging() {
    listEl.classList.add('sv-list--dragging');
    // ID は保存から読んだ値（インポートした設定には、セレクタを壊す文字が入り得る）
    var el = listEl.querySelector('.sv-row[data-id="' + CSS.escape(drag.id) + '"]');
    if (el) el.classList.add('sv-row--dragging');
  }

  /** 一覧の上下の端に寄せている間、少しずつスクロールする */
  function scrollDir(y) {
    var r = listEl.getBoundingClientRect();
    return y < r.top + AUTOSCROLL_EDGE_PX ? -1 : y > r.bottom - AUTOSCROLL_EDGE_PX ? 1 : 0;
  }

  function autoScroll(y) {
    if (scrollDir(y) === 0) {
      if (drag.scrollTimer) clearInterval(drag.scrollTimer);
      drag.scrollTimer = null;
      return;
    }
    if (drag.scrollTimer) return;
    drag.scrollTimer = setInterval(function () {
      if (!drag) return;
      // 向きは毎回、今の位置から決める（上端から下端へ一気に動いたとき、逆へ進み続けないように）
      var dir = scrollDir(drag.lastY);
      if (dir === 0) return;
      listEl.scrollTop += dir * AUTOSCROLL_STEP_PX;
      updateDrop(drag.lastY);
    }, 16);
  }

  function endDrag(commit) {
    if (!drag) return;
    var d = drag;
    if (d.hoverTimer) clearTimeout(d.hoverTimer);
    if (d.scrollTimer) clearInterval(d.scrollTimer);
    drag = null;
    clearDropMarks();
    listEl.classList.remove('sv-list--dragging');
    var el = listEl.querySelector('.sv-row--dragging');
    if (el) el.classList.remove('sv-row--dragging');
    if (!d.active) return;
    try { listEl.releasePointerCapture(d.pointerId); } catch (err) { /* もう離れている */ }
    // 掴んで動かしたあとの click は、行を開く操作ではない
    swallowNextClick();
    if (commit && d.drop) move(d.id, d.drop.targetId, d.drop.position);
  }

  listEl.addEventListener('pointerdown', function (e) {
    if (e.button !== 0 || renamingId) return;
    var row = e.target.closest('.sv-row');
    if (!row) return;
    // 前のドラッグが残っていたら片付ける（ボタンを離した知らせを取り逃したとき。タイマーを止めずに上書きしない）
    endDrag(false);
    cancelledUntilUp = false;
    // ここではポインタを掴まない: 掴むと、ただのクリックの click が行ではなく一覧に届き、ビューが開かなくなる。
    // 掴むのは、動かし始めてドラッグになった時点（pointermove）
    drag = { id: row.dataset.id, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, active: false, drop: null, hoverId: null, hoverTimer: null, scrollTimer: null, lastY: e.clientY };
  });

  listEl.addEventListener('pointermove', function (e) {
    if (!drag) return;
    // ボタンを離した知らせを取り逃した（窓の外で離したなど）。ボタンが押されていない動きでドラッグを続けない
    if (e.buttons === 0) {
      endDrag(false);
      return;
    }
    if (!drag.active) {
      if (Math.abs(e.clientX - drag.startX) < DRAG_THRESHOLD_PX && Math.abs(e.clientY - drag.startY) < DRAG_THRESHOLD_PX) return;
      drag.active = true;
      // ドラッグになったので、一覧の外へ出ても動きを追えるようにポインタを掴む
      try { listEl.setPointerCapture(drag.pointerId); } catch (err) { /* 掴めなくても動く（一覧の外へ出たときに追えないだけ） */ }
      hideMessage();
      markDragging();
    }
    updateDrop(e.clientY);
    autoScroll(e.clientY);
  });

  listEl.addEventListener('pointerup', function () {
    // Esc で取り消したあとに離した: このあと来る click は捨てる
    if (cancelledUntilUp) {
      cancelledUntilUp = false;
      swallowNextClick();
    }
    endDrag(true);
  });
  listEl.addEventListener('pointercancel', function () { endDrag(false); });
  // 窓がフォーカスを失ったら、離した知らせが来ないことがあるので取り消す
  window.addEventListener('blur', function () { endDrag(false); });
  // ドラッグの取り消し。捕まえている間の Esc は入力にも本体にも渡さない
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && drag && drag.active) {
      e.preventDefault();
      e.stopPropagation();
      endDrag(false);
      cancelledUntilUp = true;
    }
  }, true);

  // ── 最初の読み込み ────────────────────────────────────────────
  reload();
})();
