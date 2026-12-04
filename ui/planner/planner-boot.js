// Planner – event wiring and startup.

// Tries the native save dialog first (works on desktop, and on Android where it hands back a content://
// URI that only tauriWriteTextFile can write to). Falls back to a browser download when there is no
// Tauri runtime at all (e.g. testing planner.html in a plain browser).
async function saveTextFile(content, defaultName, filterName, extensions) {
  if (window.__TAURI_INTERNALS__?.invoke) {
    try {
      const path = await tauriInvoke('plugin:dialog|save', { options: { defaultPath: defaultName, filters: [{ name: filterName, extensions }] } });
      if (!path) return false;
      await tauriWriteTextFile(path, content);
      return true;
    } catch (e) { console.error('Save dialog error:', e); }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type: 'text/calendar;charset=utf-8' }));
  a.download = defaultName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return true;
}

async function exportIcs(scope) {
  const { text, count } = buildIcs(P.items, scope);
  if (!count) { showToast('Nothing to export'); return; }
  const name = { all: 'secondmap-planner', events: 'secondmap-events', todos: 'secondmap-todos' }[scope] + '.ics';
  if (await saveTextFile(text, name, 'iCalendar', ['ics'])) showToast(`Exported ${count} entr${count === 1 ? 'y' : 'ies'}`, 'ok');
}

async function applyImportedIcs(text) {
  let items;
  try { items = parseIcs(text); } catch (e) { console.error('Import error:', e); showToast('Could not read that file', 'err'); return; }
  if (!items.length) { showToast('Nothing to import'); return; }
  for (const item of items) { P.items.push(item); await plannerPut('items', item); }
  plannerChanged();
  renderAll();
  showToast(`Imported ${items.length} entr${items.length === 1 ? 'y' : 'ies'}`, 'ok');
}

async function importIcsFile(file) {
  let text;
  try { text = await file.text(); } catch (e) { console.error('Import error:', e); showToast('Could not read that file', 'err'); return; }
  await applyImportedIcs(text);
}

// Tries the native open dialog first (works on desktop and Android); falls back to the hidden
// <input type=file> below when there is no Tauri runtime.
async function importIcs() {
  if (window.__TAURI_INTERNALS__?.invoke) {
    try {
      const path = await tauriInvoke('plugin:dialog|open', { options: { multiple: false, filters: [{ name: 'iCalendar', extensions: ['ics'] }] } });
      if (!path) return;
      await applyImportedIcs(await tauriReadTextFile(path));
    } catch (e) { console.error('Open dialog error:', e); showToast('Could not read that file', 'err'); }
    return;
  }
  $('p-import-input').click();
}

function wireEvents() {
  document.querySelectorAll('#p-views button').forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));
  $('p-new-todo').addEventListener('click', () => createItem('todo', { day: P.view === 'calendar' ? P.selDay : null }));
  $('p-new-event').addEventListener('click', () => createItem('event', { day: P.view === 'calendar' ? P.selDay : null }));

  $('p-file-btn').addEventListener('click', e => { e.stopPropagation(); $('p-file-menu').classList.toggle('open'); });
  document.addEventListener('click', () => $('p-file-menu').classList.remove('open'));
  $('p-file-menu').querySelector('.d-menu-list').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.scope) exportIcs(b.dataset.scope);
    else if (b.id === 'p-import-btn') importIcs();
    else if (b.id === 'p-sync-open') openSyncDialog();
  });
  $('p-sync-btn').addEventListener('click', () => { if (syncConfigured()) syncNow({ manual: true }); else openSyncDialog(); });
  $('p-import-input').addEventListener('change', e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) importIcsFile(file);
  });
  $('p-file-input').addEventListener('change', e => { storeAttachedFile(e.target.files[0]); e.target.value = ''; });

  // left panel
  $('p-filters').addEventListener('click', e => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    P.filter = b.dataset.filter;
    if (P.view !== 'todos') setView('todos'); else renderAll();
  });
  $('p-add-tpl-todo').addEventListener('click', () => createTemplate('todo'));
  $('p-add-tpl-event').addEventListener('click', () => createTemplate('event'));
  $('p-templates').addEventListener('click', e => {
    const row = e.target.closest('.p-tpl');
    if (!row) return;
    const tpl = P.templates.find(t => t.id === row.dataset.id);
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'use') createFromTemplate(tpl);
    else if (act === 'del') removeObj('template', tpl);
    else selectObj('template', tpl.id);
  });

  // todo list
  $('p-quickadd-input').addEventListener('keydown', e => {
    e.stopPropagation();
    const title = e.target.value.trim();
    if (e.key !== 'Enter' || !title) return;
    e.target.value = '';
    createItem('todo', { title, draft: false }).then(() => $('p-quickadd-input').focus());
  });
  $('p-search').addEventListener('input', e => { P.query = e.target.value; renderTodoList(); });
  $('p-sort').addEventListener('change', e => { P.sort = e.target.value; renderTodoList(); });
  $('p-sort-manage').addEventListener('click', openCustomSortManager);
  $('p-list').addEventListener('click', e => {
    const row = e.target.closest('.p-row');
    if (!row) return;
    const item = P.items.find(i => i.id === row.dataset.id);
    if (e.target.closest('.p-check')) return;
    if (e.target.closest('.p-row-del')) removeObj('item', item); else selectObj('item', item.id);
  });
  $('p-list').addEventListener('change', e => {
    const row = e.target.closest('.p-row');
    if (row && e.target.classList.contains('p-check')) toggleDone(P.items.find(i => i.id === row.dataset.id), e.target.checked);
  });

  // calendar
  $('p-cal-prev').addEventListener('click', () => shiftMonth(-1));
  $('p-cal-next').addEventListener('click', () => shiftMonth(1));
  $('p-cal-today').addEventListener('click', () => { gotoDay(ymd(new Date())); P.sel = null; renderAll(); renderEditor(); });
  $('p-cal-grid').addEventListener('click', e => {
    const cell = e.target.closest('.p-cell');
    if (!cell) return;
    const chip = e.target.closest('.p-chip');
    if (chip) { P.selDay = cell.dataset.day; selectObj('item', chip.dataset.id); return; }
    if (e.target.closest('.p-cell-add')) { createItem('event', { day: cell.dataset.day }); return; }
    gotoDay(cell.dataset.day);
    P.sel = null;
    renderAll();
    renderEditor();
  });
  $('p-cal-grid').addEventListener('dblclick', e => {
    const cell = e.target.closest('.p-cell');
    if (cell && !e.target.closest('.p-chip, .p-cell-add')) createItem('event', { day: cell.dataset.day });
  });

  document.addEventListener('keydown', e => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
    const modalOpen = !!document.querySelector('.p-modal-back');
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 's' && P.draft) { e.preventDefault(); saveDraft(); return; }
      // Ctrl+C / Ctrl+V keep their normal text behaviour while typing or when text is selected
      if (typing || modalOpen || String(getSelection()).trim()) return;
      if (k === 'c' && copySelectedItem()) e.preventDefault();
      else if (k === 'v' && P.clipboard) { e.preventDefault(); pasteItem(); }
      return;
    }
    if (e.altKey || typing || modalOpen) return;
    if (e.key === 'Backspace' && P.sel && P.sel.type === 'item') { e.preventDefault(); removeObj('item', selectedObj()); }
    else if (e.key === 'n') { e.preventDefault(); $('p-new-todo').click(); }
    else if (e.key === 'e') { e.preventDefault(); $('p-new-event').click(); }
    else if (e.key === 'Escape' && P.sel) selectObj(null);
  });

  // keep link names fresh after the library sidebar renamed/deleted something
  const refreshAfterSidebar = () => refreshLibrary().then(renderEditor);
  $('sidebar-close-btn').addEventListener('click', refreshAfterSidebar);
  $('sidebar-overlay').addEventListener('click', refreshAfterSidebar);
}

(async function boot() {
  const live = async store => (await plannerGetAll(store)).filter(isLive);
  [P.items, P.templates] = await Promise.all([live('items'), live('templates')]);
  P.templates.sort((a, b) => a.created - b.created);
  P.customSorts = loadCustomSorts();
  importExistingCustomProps();
  if (!IS_MOBILE) await refreshLibrary(); // the phone has no mind maps/designs; links show their stored title
  wireEvents();
  initEditorEvents();
  if (IS_MOBILE) initMobile();
  renderSortOptions();
  setView('todos');
  const linkedTodo = new URLSearchParams(location.search).get('todo');
  if (linkedTodo && P.items.some(item => item.id === linkedTodo && item.kind === 'todo')) {
    P.filter = 'all';
    selectObj('item', linkedTodo);
  }
  renderSyncStatus();
  startSyncTriggers();
  scheduleReminders(1000);
})();
