// Planner – left panel (lists + templates), todo list and month calendar rendering.

const PRIORITY_RANK = { Urgent: 0, High: 1, Medium: 2, Low: 3 };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function dueOf(item) {
  const v = getProp(item, 'due')?.value;
  return v ? parseLocal(v) : null;
}
function dueDay(item) { const v = getProp(item, 'due')?.value; return v ? v.slice(0, 10) : null; }

function isOverdue(item) {
  const due = dueOf(item);
  if (!due || item.done) return false;
  const v = getProp(item, 'due').value;
  return (v.length === 10 ? addDays(due, 1) : due) < new Date();
}

function fmtDateTime(v) {
  const d = parseLocal(v);
  if (!d) return '';
  const date = d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: '2-digit' });
  return v.length === 10 ? date : `${date} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

const FILTERS = [
  ['open', 'Open', it => !it.done],
  ['today', 'Due today', it => !it.done && dueDay(it) === ymd(new Date())],
  ['overdue', 'Overdue', it => isOverdue(it)],
  ['done', 'Done', it => it.done],
  ['all', 'All todos', () => true],
];

function visibleTodos() {
  const pred = FILTERS.find(f => f[0] === P.filter)[2];
  const q = P.query.trim().toLowerCase();
  const list = P.items.filter(it => it.kind === 'todo' && pred(it) && (!q || todoSearchText(it).includes(q)));
  const by = sortComparator(P.sort);
  return list.sort((a, b) => by(a, b) || a.title.localeCompare(b.title));
}

// Comparator for a sort key: one of the 4 built-ins, or the id of a user-defined custom sort (see below).
function sortComparator(key) {
  const builtins = {
    due: (a, b) => (dueOf(a)?.getTime() ?? Infinity) - (dueOf(b)?.getTime() ?? Infinity),
    priority: (a, b) => (PRIORITY_RANK[getProp(a, 'priority')?.value] ?? 9) - (PRIORITY_RANK[getProp(b, 'priority')?.value] ?? 9),
    created: (a, b) => b.created - a.created,
    title: (a, b) => a.title.localeCompare(b.title),
  };
  if (builtins[key]) return builtins[key];
  const def = P.customSorts.find(s => s.id === key);
  return def ? customSortComparator(def) : builtins.due;
}

function todoSearchText(item) {
  return [item.title, ...item.props.map(p => propText(p))].join(' ').toLowerCase();
}

function renderAll() {
  renderFilters();
  renderTemplates();
  if (P.view === 'todos') renderTodoList();
  else if (P.view === 'agenda') renderAgenda();
  else renderCalendar();
}

function setView(view) {
  P.view = view;
  $('p-todos-view').hidden = view !== 'todos';
  $('p-agenda-view').hidden = view !== 'agenda';
  $('p-calendar-view').hidden = view !== 'calendar';
  document.body.dataset.view = view;
  document.querySelectorAll('#p-views button, #p-tabbar button[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  renderAll();
  renderEditor();
}

// ─── left panel ───
function renderFilters() {
  const todos = P.items.filter(it => it.kind === 'todo');
  $('p-filters').innerHTML = FILTERS.map(([key, label, pred]) => `
    <button class="p-filter${P.view === 'todos' && P.filter === key ? ' active' : ''}" data-filter="${key}">
      <span>${label}</span><span class="p-count">${todos.filter(pred).length}</span>
    </button>`).join('');
}

function renderTemplates() {
  const host = $('p-templates');
  if (!P.templates.length) { host.innerHTML = '<div class="d-empty">No templates yet. Create one with the buttons above, or use "Save as template" on any todo/event.</div>'; return; }
  host.innerHTML = P.templates.map(t => `
    <div class="p-tpl${P.sel && P.sel.type === 'template' && P.sel.id === t.id ? ' sel' : ''}" data-id="${t.id}">
      <span class="p-tpl-icon">${t.kind === 'event' ? '📅' : '☑'}</span>
      <span class="p-tpl-name">${esc(t.name)}</span>
      <button class="d-icon-btn" data-act="use" title="Create from this template">＋</button>
      <button class="d-icon-btn" data-act="edit" title="Edit template">✎</button>
      <button class="d-icon-btn" data-act="del" title="Delete template">×</button>
    </div>`).join('');
}

// ─── todo list ───
function renderTodoList() {
  const host = $('p-list');
  const todos = visibleTodos();
  if (!todos.length) { host.innerHTML = '<div class="d-empty pad">Nothing here. Type a title above to add a todo.</div>'; return; }
  host.innerHTML = todos.map(it => {
    const prio = getProp(it, 'priority')?.value;
    const status = getProp(it, 'status')?.value;
    const due = getProp(it, 'due')?.value;
    const meta = [
      prio ? `<span class="p-chip-prio prio-${prio.toLowerCase()}">${esc(prio)}</span>` : '',
      status && status !== 'Open' ? `<span class="p-tag">${esc(status)}</span>` : '',
      due ? `<span class="p-due${isOverdue(it) ? ' overdue' : ''}">${esc(fmtDateTime(due))}</span>` : '',
      it.links.length ? `<span class="p-tag">🔗 ${it.links.length}</span>` : '',
    ].join('');
    return `<div class="p-row${it.done ? ' done' : ''}${P.sel && P.sel.type === 'item' && P.sel.id === it.id ? ' sel' : ''}" data-id="${it.id}">
      <input type="checkbox" class="p-check" ${it.done ? 'checked' : ''}>
      <div class="p-row-main"><div class="p-row-title">${esc(it.title) || '<i>Untitled</i>'}</div><div class="p-row-meta">${meta}</div></div>
      <button class="d-icon-btn p-row-del" title="Delete">×</button>
    </div>`;
  }).join('');
}

// ─── calendar ───
// Entries per 'YYYY-MM-DD' inside [fromDay, toDay]: events on every day they span (recurring ones once per
// occurrence), todos on their due day.
function calendarEntries(fromDay, toDay) {
  const map = new Map();
  const push = (day, item) => { if (!map.has(day)) map.set(day, []); map.get(day).push(item); };
  for (const it of P.items) {
    if (it.kind === 'event') {
      if (!parseLocal(it.start)) continue;
      const span = eventSpanDays(it);
      for (const startDay of occurrenceStarts(it, fromDay, toDay)) {
        for (let i = 0, d = parseLocal(startDay); i <= span; i++, d = addDays(d, 1)) {
          const day = ymd(d);
          if (day >= fromDay && day <= toDay) push(day, it);
        }
      }
    } else {
      const day = dueDay(it);
      if (day && day >= fromDay && day <= toDay) push(day, it);
    }
  }
  for (const list of map.values()) list.sort((a, b) => entrySortKey(a).localeCompare(entrySortKey(b)));
  return map;
}
function entrySortKey(it) {
  if (it.kind === 'todo') return '9' + (getProp(it, 'due')?.value || '');
  return (it.allDay ? '0' : '1') + (it.start.split('T')[1] || '');
}

function entriesOn(day) { return calendarEntries(day, day).get(day) || []; }

function chipLabel(it) {
  if (it.kind === 'event') return (it.repeat ? '↻ ' : '') + (it.allDay ? '' : (it.start.split('T')[1] || '') + ' ') + (it.title || 'Untitled');
  return it.title || 'Untitled';
}

function renderCalendar() {
  const m = P.month;
  $('p-cal-title').textContent = `${MONTHS[m.getMonth()]} ${m.getFullYear()}`;
  $('p-cal-weekdays').innerHTML = WEEKDAYS.map(d => `<div>${d}</div>`).join('');
  const first = new Date(m.getFullYear(), m.getMonth(), 1);
  const start = addDays(first, -((first.getDay() + 6) % 7));
  const entries = calendarEntries(ymd(start), ymd(addDays(start, 41)));
  const today = ymd(new Date());
  let html = '';
  for (let i = 0; i < 42; i++) {
    const d = addDays(start, i), key = ymd(d);
    const list = entries.get(key) || [];
    const chips = list.slice(0, 3).map(it => `<div class="p-chip ${it.kind}${it.done ? ' done' : ''}${P.sel && P.sel.type === 'item' && P.sel.id === it.id ? ' sel' : ''}" data-id="${it.id}" title="${esc(chipLabel(it))}">${esc(chipLabel(it))}</div>`).join('');
    html += `<div class="p-cell${d.getMonth() !== m.getMonth() ? ' other' : ''}${key === today ? ' today' : ''}${key === P.selDay && !P.sel ? ' sel' : ''}" data-day="${key}">
      <div class="p-cell-head"><span class="p-daynum">${d.getDate()}</span><button class="d-icon-btn p-cell-add" title="New event">+</button></div>
      ${chips}${list.length > 3 ? `<div class="p-more">+${list.length - 3} more</div>` : ''}
    </div>`;
  }
  $('p-cal-grid').innerHTML = html;
}

function shiftMonth(delta) {
  P.month = new Date(P.month.getFullYear(), P.month.getMonth() + delta, 1);
  renderCalendar();
}

function gotoDay(day) {
  const d = parseLocal(day);
  P.selDay = day;
  P.month = new Date(d.getFullYear(), d.getMonth(), 1);
}

// ─── agenda (phone): overdue todos, then everything in the next 30 days grouped by day ───
const AGENDA_DAYS = 30;

function agendaDayLabel(day, today) {
  if (day === today) return 'Today';
  if (day === ymd(addDays(parseLocal(today), 1))) return 'Tomorrow';
  return parseLocal(day).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

function agendaRowHtml(it, extra = '') {
  const dueV = it.kind === 'todo' ? (getProp(it, 'due')?.value || '') : '';
  const time = it.kind === 'event' ? (it.allDay ? 'all day' : it.start.split('T')[1]) : (dueV.length > 10 ? '☑ ' + dueV.slice(11, 16) : '☑');
  return `<div class="p-agenda-row ${it.kind}${it.done ? ' done' : ''}" data-id="${it.id}">
    <span class="p-agenda-time">${esc(time)}</span><span class="p-agenda-title">${it.repeat ? '↻ ' : ''}${esc(it.title) || '<i>Untitled</i>'}${extra}</span></div>`;
}

function renderAgenda() {
  const today = ymd(new Date());
  const entries = calendarEntries(today, ymd(addDays(new Date(), AGENDA_DAYS)));
  const overdue = P.items.filter(it => it.kind === 'todo' && isOverdue(it)).sort((a, b) => dueOf(a) - dueOf(b));
  let html = '';
  if (overdue.length) html += `<div class="p-agenda-day overdue">Overdue</div>${overdue.map(it => agendaRowHtml(it, ` <span class="p-due overdue">${esc(fmtDateTime(getProp(it, 'due').value))}</span>`)).join('')}`;
  for (const [day, list] of [...entries].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const open = list.filter(it => !it.done && !(it.kind === 'todo' && isOverdue(it)));
    if (open.length) html += `<div class="p-agenda-day">${esc(agendaDayLabel(day, today))}</div>${open.map(it => agendaRowHtml(it)).join('')}`;
  }
  $('p-agenda-list').innerHTML = html || `<div class="d-empty pad">Nothing planned in the next ${AGENDA_DAYS} days.</div>`;
}

// ─── custom sorts ───
// A custom sort is a user-defined "sort by this property" rule: { id, name, propName, propType, options? }.
// propName/propType come from one of the properties on the user's todos (standard or custom); custom
// properties have no shared key across items, so matching is done by name (see findPropByName). Saved
// locally (not synced between devices, like the sync settings in planner-sync.js).
const CUSTOM_SORTS_KEY = 'secondmap-planner-custom-sorts-v1';

function loadCustomSorts() {
  try { return JSON.parse(localStorage.getItem(CUSTOM_SORTS_KEY) || '[]'); } catch { return []; }
}
function saveCustomSorts() { localStorage.setItem(CUSTOM_SORTS_KEY, JSON.stringify(P.customSorts)); }

function findPropByName(obj, name) {
  const n = name.trim().toLowerCase();
  return (obj.props || []).find(p => p.name.trim().toLowerCase() === n) || null;
}

// Sortable rank for one item's matching property: numbers/dates/checkboxes become numbers, a "choice"
// property ranks by its saved option order (just like PRIORITY_RANK above), everything else becomes a
// lowercase string so it sorts the same way the title does. null means "no such property" (sorts last).
function customSortKey(item, def) {
  const prop = findPropByName(item, def.propName);
  if (!prop) return null;
  const v = prop.value;
  switch (def.propType) {
    case 'number': { const n = parseFloat(v); return Number.isFinite(n) ? n : null; }
    case 'checkbox': return v ? 1 : 0;
    case 'date': case 'datetime': { const d = v ? parseLocal(v) : null; return d ? d.getTime() : null; }
    case 'select': { const i = (def.options || []).indexOf(v); return i >= 0 ? i : null; }
    case 'file': { const s = v?.name || ''; return s ? s.toLowerCase() : null; }
    default: { const s = Array.isArray(v) ? v.join(', ') : String(v ?? ''); return s ? s.toLowerCase() : null; }
  }
}

function customSortComparator(def) {
  return (a, b) => {
    const ka = customSortKey(a, def), kb = customSortKey(b, def);
    if (ka === null) return kb === null ? 0 : 1;
    if (kb === null) return -1;
    return typeof ka === 'string' ? ka.localeCompare(kb) : ka - kb;
  };
}

// Rebuilds the "Sort:" dropdown: the 4 built-ins (already in planner.html) plus one option per saved
// custom sort. Keeps the current selection if it still exists, otherwise falls back to "due date".
function renderSortOptions() {
  const sel = $('p-sort');
  const current = P.sort;
  sel.querySelectorAll('option[data-custom]').forEach(o => o.remove());
  for (const s of P.customSorts) {
    const opt = document.createElement('option');
    opt.value = s.id;
    opt.dataset.custom = '1';
    opt.textContent = 'Sort: ' + s.name;
    sel.appendChild(opt);
  }
  sel.value = [...sel.options].some(o => o.value === current) ? current : 'due';
  P.sort = sel.value;
}

// Property names (+ type/choices) seen on existing todos, used to auto-fill the "new custom sort" form
// so the user doesn't have to retype a choice property's options by hand.
function distinctPropDefs() {
  const byName = new Map();
  for (const it of P.items) {
    if (it.kind !== 'todo') continue;
    for (const p of it.props || []) {
      const key = p.name.trim().toLowerCase();
      if (key && !byName.has(key)) byName.set(key, { name: p.name, type: p.type, options: p.options });
    }
  }
  return [...byName.values()];
}

function customSortRowHtml(s) {
  const label = PROP_TYPES.find(t => t[0] === s.propType)?.[1] || s.propType;
  return `<div class="p-link"><span class="p-link-name">${esc(s.name)}</span><span class="p-link-where">${esc(s.propName)} · ${esc(label)}</span>
    <button class="d-icon-btn" data-act="del-sort" data-id="${s.id}" title="Delete this custom sort">×</button></div>`;
}

function customSortManagerHtml() {
  const names = distinctPropDefs();
  return `<div class="p-modal-back" id="p-sort-modal"><div class="p-modal">
    <div class="p-modal-head"><b>Custom sorts</b><button class="d-icon-btn" data-close>×</button></div>
    <div id="p-sort-list">${P.customSorts.map(customSortRowHtml).join('') || '<div class="d-empty">No custom sorts yet.</div>'}</div>
    <div class="p-sec-title">New custom sort</div>
    <div class="p-addprop">
      <input type="text" id="p-sort-new-prop" placeholder="Property name on your todos (e.g. Category)" list="p-sort-propnames">
      <datalist id="p-sort-propnames">${names.map(n => `<option value="${esc(n.name)}">`).join('')}</datalist>
      <input type="text" id="p-sort-new-name" placeholder="Sort name (shown in the dropdown)">
      <select id="p-sort-new-type">${PROP_TYPES.filter(([v]) => !(IS_MOBILE && v === 'file')).map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
      <input type="text" id="p-sort-new-options" placeholder="Choices in order, comma separated" hidden>
      <div class="p-addprop-btns"><button class="d-wide d-primary" data-act="save-sort">Save custom sort</button></div>
    </div>
  </div></div>`;
}

function openCustomSortManager() {
  document.body.insertAdjacentHTML('beforeend', customSortManagerHtml());
  const back = $('p-sort-modal');
  const names = distinctPropDefs();
  const close = () => back.remove();

  // Typing a name that matches an existing property auto-fills its type (and choices, for select props).
  $('p-sort-new-prop').addEventListener('input', e => {
    const match = names.find(n => n.name.toLowerCase() === e.target.value.trim().toLowerCase());
    if (!match) return;
    $('p-sort-new-type').value = match.type;
    $('p-sort-new-options').hidden = match.type !== 'select';
    if (match.type === 'select') $('p-sort-new-options').value = (match.options || []).join(', ');
    if (!$('p-sort-new-name').value) $('p-sort-new-name').value = match.name;
  });
  back.addEventListener('change', e => {
    if (e.target.id === 'p-sort-new-type') $('p-sort-new-options').hidden = e.target.value !== 'select';
  });

  back.addEventListener('click', e => {
    if (e.target === back || e.target.closest('[data-close]')) { close(); return; }
    const del = e.target.closest('[data-act="del-sort"]');
    if (del) {
      const id = del.dataset.id;
      P.customSorts = P.customSorts.filter(s => s.id !== id);
      saveCustomSorts();
      if (P.sort === id) P.sort = 'due';
      renderSortOptions();
      renderTodoList();
      del.closest('.p-link').remove();
      if (!P.customSorts.length) $('p-sort-list').innerHTML = '<div class="d-empty">No custom sorts yet.</div>';
      return;
    }
    if (e.target.closest('[data-act="save-sort"]')) {
      const propName = $('p-sort-new-prop').value.trim();
      if (!propName) { showToast('Enter the property name to sort by', 'err'); return; }
      const def = { id: designUid(), name: $('p-sort-new-name').value.trim() || propName, propName, propType: $('p-sort-new-type').value };
      if (def.propType === 'select') def.options = $('p-sort-new-options').value.split(',').map(s => s.trim()).filter(Boolean);
      P.customSorts.push(def);
      saveCustomSorts();
      renderSortOptions();
      P.sort = def.id;
      $('p-sort').value = def.id;
      renderTodoList();
      showToast('Custom sort saved', 'ok');
      close();
    }
  });
  back.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  $('p-sort-new-prop').focus();
}
