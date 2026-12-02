// Planner – phone ("mobile lite") behaviour: bottom tab bar, "+" button with its sheet, and the Android
// back button closing the editor. The layout itself is CSS (body.mobile in planner.css).

let mobileEditorPushed = false;

// Called by renderEditor(): the editor is a full-screen page on the phone, so opening it adds a history entry
// that the Android back button then pops.
function syncMobileEditor(open) {
  document.body.classList.toggle('editing', open);
  if (open && !mobileEditorPushed) { history.pushState({ editing: true }, ''); mobileEditorPushed = true; }
  else if (!open && mobileEditorPushed) { mobileEditorPushed = false; history.back(); }
  if (open) $('p-right').scrollTop = 0;
}

function openNewSheet() {
  const sheet = $('p-sheet');
  const day = P.view === 'calendar' ? P.selDay : null;
  const tpls = P.templates.map(t => `<button data-tpl="${t.id}"><span>${t.kind === 'event' ? '📅' : '☑'}</span> ${esc(t.name)}</button>`).join('');
  sheet.innerHTML = `<div class="p-sheet-card">
    <button data-new="todo"><span>☑</span> New todo</button>
    <button data-new="event"><span>📅</span> New event${day ? ' on ' + esc(fmtDateTime(day)) : ''}</button>
    ${tpls ? `<div class="p-sheet-title">From a template</div>${tpls}` : ''}
  </div>`;
  sheet.hidden = false;
}

function closeNewSheet() { $('p-sheet').hidden = true; }

function initMobile() {
  window.addEventListener('popstate', () => {
    if (!mobileEditorPushed) return;
    mobileEditorPushed = false;
    if (P.sel) selectObj(null);
  });

  $('p-tabbar').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.view) { if (P.sel) P.sel = null; setView(b.dataset.view); }
    else if (b.id === 'p-tab-sync') openSyncDialog();
  });
  $('p-fab').addEventListener('click', openNewSheet);
  $('p-sheet').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) { closeNewSheet(); return; }
    closeNewSheet();
    const day = P.view === 'calendar' ? P.selDay : null;
    if (b.dataset.new) createItem(b.dataset.new, { day });
    else if (b.dataset.tpl) createFromTemplate(P.templates.find(t => t.id === b.dataset.tpl));
  });
  $('p-agenda-list').addEventListener('click', e => {
    const row = e.target.closest('.p-agenda-row');
    if (row) selectObj('item', row.dataset.id);
  });
}
