// Planner – right-hand editor (title, dates, properties, links, templates), the day agenda and the
// link picker. Every edit mutates the selected object in place and is saved through queueSave().

const LINK_ICON = { map: '🗺', design: '🎨', layer: '▭' };
let addingCustomProp = false;
let filePickTarget = null; // { obj, propId } while the hidden <input type=file> is open

// Custom properties the user has created before (name/type/choices), kept locally so they can be added to
// other todos from the "Custom property…" panel. Standard properties (key != null) are never listed here.
const CUSTOM_PROPS_KEY = 'secondmap-planner-custom-props-v1';
function loadCustomPropDefs() {
  try { return JSON.parse(localStorage.getItem(CUSTOM_PROPS_KEY) || '[]'); } catch { return []; }
}
function rememberCustomProp(def) {
  const defs = loadCustomPropDefs();
  const n = def.name.trim().toLowerCase();
  if (defs.some(d => d.name.trim().toLowerCase() === n && d.type === def.type)) return;
  defs.push({ name: def.name, type: def.type, ...(def.options ? { options: [...def.options] } : {}) });
  localStorage.setItem(CUSTOM_PROPS_KEY, JSON.stringify(defs));
}
function importExistingCustomProps() {
  for (const o of [...P.items, ...P.templates]) for (const p of o.props || []) {
    if (!p.key && p.name.trim()) rememberCustomProp({ name: p.name, type: p.type, options: p.options });
  }
}

function findProp(obj, pid) { return obj.props.find(p => p.id === pid); }

// ─── creating / selecting ───
function selectObj(type, id) {
  P.sel = id ? { type, id } : null;
  if (!P.draft || P.draft.id !== id) P.draft = null; // leaving an unsaved new todo discards it
  addingCustomProp = false;
  renderAll();
  renderEditor();
}

function revealItem(item) {
  if (item.kind === 'event') {
    gotoDay(item.start.slice(0, 10));
    if (P.view !== 'calendar') setView('calendar');
  } else {
    const pred = FILTERS.find(f => f[0] === P.filter)[2];
    if (!pred(item) || P.query) { P.filter = 'all'; P.query = ''; $('p-search').value = ''; }
    if (P.view !== 'todos') setView('todos');
  }
}

// A new todo/event is a draft: it only appears in the planner (and is stored/synced) once "Save" is pressed.
// Quick-add passes draft:false because typing a title and pressing Enter is already an explicit save.
async function createItem(kind, { day = null, template = null, title = '', draft = true } = {}) {
  const item = template ? itemFromTemplate(template, day) : newItem(kind, day);
  if (title) item.title = title;
  if (draft) P.draft = item;
  else {
    P.items.push(item);
    await plannerPut('items', item);
    plannerChanged();
  }
  revealItem(item);
  selectObj('item', item.id);
  if (draft) $('p-right').querySelector('[data-f="title"]')?.focus();
  return item;
}

async function saveDraft() {
  const item = P.draft;
  if (!item) return;
  P.draft = null;
  item.updated = Date.now();
  P.items.push(item);
  await plannerPut('items', item);
  plannerChanged();
  showToast('Saved', 'ok');
  renderAll();
  renderEditor();
}

function discardDraft() {
  P.draft = null;
  P.sel = null;
  renderAll();
  renderEditor();
}

// Duplicate of a todo/event (Ctrl+C / Ctrl+V): fresh ids and creation date; PDF attachments stay with the original.
async function pasteItem() {
  const src = P.clipboard;
  if (!src) return;
  const item = structuredClone(src);
  item.id = designUid();
  item.created = item.updated = Date.now();
  item.props = src.props.map(p => { const c = cloneProp(p); if (c.type === 'file') c.value = null; return c; });
  const created = getProp(item, 'created');
  if (created) created.value = nowLocal();
  P.draft = null;
  P.items.push(item);
  await plannerPut('items', item);
  plannerChanged();
  revealItem(item);
  selectObj('item', item.id);
  showToast('Duplicated', 'ok');
}

function copySelectedItem() {
  const obj = selectedObj();
  if (!obj || P.sel.type !== 'item') return false;
  P.clipboard = structuredClone(obj);
  showToast('Copied – press Ctrl+V to duplicate', 'ok');
  return true;
}

async function createTemplate(kind) {
  const t = newTemplate(kind);
  P.templates.push(t);
  await plannerPut('templates', t);
  plannerChanged();
  selectObj('template', t.id);
  $('p-right').querySelector('[data-f="name"]')?.select();
}

function createFromTemplate(tpl) {
  const day = P.view === 'calendar' ? P.selDay : null;
  return createItem(tpl.kind, { day, template: tpl });
}

function toggleDone(item, done) {
  item.done = done;
  const status = getProp(item, 'status');
  if (status && status.type === 'select') {
    if (done && (status.options || []).includes('Done')) status.value = 'Done';
    else if (!done && status.value === 'Done') status.value = 'Open';
  }
  queueSave('item', item);
  renderAll();
  if (selectedObj() === item) renderEditor();
}

async function removeObj(type, obj) {
  if (obj === P.draft) { discardDraft(); return; }
  const label = obj.title || obj.name || 'this entry';
  if (!confirm(`Delete "${label}"?`)) return;
  await deleteObj(type, obj);
  if (P.sel && P.sel.id === obj.id) P.sel = null;
  renderAll();
  renderEditor();
}

// ─── editor rendering ───
function renderEditor() {
  const host = $('p-right');
  const obj = selectedObj();
  if (IS_MOBILE) syncMobileEditor(!!obj);
  if (!obj) { host.innerHTML = P.view === 'calendar' ? dayAgendaHtml() : (IS_MOBILE ? '' : '<div class="d-empty pad">Select a todo to edit its properties, or create a new one.</div>'); return; }
  const isTpl = P.sel.type === 'template';
  const isEvent = obj.kind === 'event';
  const parts = [];
  if (IS_MOBILE) parts.push('<div class="p-m-bar"><button class="d-btn" data-act="m-back">‹ Back</button></div>');
  if (obj === P.draft) parts.push(`<div class="p-draft-bar"><span class="p-hint">New ${isEvent ? 'event' : 'todo'} – not saved yet</span>
    <div class="p-addprop-btns"><button class="d-wide d-primary" data-act="save-draft" title="Save (Ctrl+S)">Save</button><button class="d-wide" data-act="discard-draft">Discard</button></div></div>`);
  if (isTpl) parts.push(`<div class="p-field"><label>Template name</label><input type="text" data-f="name" value="${esc(obj.name)}"></div>`);
  parts.push(`<div class="p-ed-top">
    ${!isTpl && !isEvent ? `<input type="checkbox" class="p-check" data-f="done" ${obj.done ? 'checked' : ''} title="Done">` : ''}
    <input type="text" class="p-title" data-f="title" placeholder="${isTpl ? 'Default title' : 'Title'}" value="${esc(obj.title)}">
  </div>
  <div class="d-seg"><button data-act="kind-todo" class="${!isEvent ? 'on' : ''}">☑ Todo</button><button data-act="kind-event" class="${isEvent ? 'on' : ''}">📅 Event</button></div>`);
  if (isEvent && !isTpl) {
    const t = obj.allDay ? 'date' : 'datetime-local';
    const cut = v => obj.allDay ? v.slice(0, 10) : v;
    parts.push(`<label class="p-check-line"><input type="checkbox" data-f="allday" ${obj.allDay ? 'checked' : ''}> All day</label>
      <div class="p-field"><label>Starts</label><input type="${t}" data-f="start" value="${cut(obj.start)}"></div>
      <div class="p-field"><label>Ends</label><input type="${t}" data-f="end" value="${cut(obj.end)}"></div>`);
    parts.push(repeatHtml(obj));
  }
  parts.push('<div class="p-sec-title">Properties</div>');
  parts.push(obj.props.map(propRowHtml).join('') || '<div class="d-empty">No properties.</div>');
  parts.push(addPropHtml(obj));
  parts.push(`<div class="p-sec-title">Links ${IS_MOBILE ? '' : '<button class="d-icon-btn" data-act="add-link" title="Link a mind map or design">+</button>'}</div>`);
  parts.push(obj.links.length ? obj.links.map((l, i) => linkRowHtml(l, i)).join('') : '<div class="d-empty">No linked files.</div>');
  parts.push(`<div class="p-actions">${isTpl ? `<button class="d-wide" data-act="use-tpl">Create ${obj.kind} from template</button>` : '<button class="d-wide" data-act="save-tpl">Save as template</button>'}
    <button class="d-wide p-danger" data-act="del-obj">${obj === P.draft ? 'Discard' : 'Delete'} ${isTpl ? 'template' : (isEvent ? 'event' : 'todo')}</button></div>`);
  host.innerHTML = parts.join('');
}

function repeatHtml(obj) {
  const rep = obj.repeat;
  let html = `<div class="p-field"><label>Repeats</label><select data-f="repeat-freq">
    <option value="">Does not repeat</option>${REPEAT_FREQS.map(([v, l]) => `<option value="${v}"${rep && rep.freq === v ? ' selected' : ''}>${l}</option>`).join('')}</select></div>`;
  if (!rep) return html;
  const unit = REPEAT_FREQS.find(f => f[0] === rep.freq)[2];
  const startDay = obj.start.slice(0, 10);
  html += `<div class="p-field"><label>Every (${unit})</label><input type="number" min="1" max="999" data-f="repeat-interval" value="${rep.interval}"></div>
    <div class="p-field"><label>Stop repeating on</label>
      <div class="p-filebox"><input type="date" data-f="repeat-until" value="${esc(rep.until)}" min="${startDay}">
      ${rep.until ? '<button class="d-icon-btn" data-act="clear-until" title="Repeat forever">×</button>' : ''}</div></div>
    <div class="p-field"><label>Exceptions (skipped dates)</label>
      <div class="p-tags">${rep.exceptions.map((d, i) => `<span class="p-tagchip">${esc(fmtDateTime(d))}<button data-act="rm-exc" data-i="${i}">×</button></span>`).join('') || '<span class="p-hint">none</span>'}</div>
      <div class="p-filebox"><input type="date" id="p-exc-date" value="${esc(isRepeatStart(obj, P.selDay) ? P.selDay : '')}">
      <button class="d-icon-btn" data-act="add-exc" title="Skip this date">＋</button></div></div>`;
  return html;
}

function propRowHtml(p) {
  if (IS_MOBILE && p.type === 'file') return ''; // PDF attachments never leave the computer
  let input;
  const id = `data-pid="${p.id}"`;
  switch (p.type) {
    case 'longtext': input = `<textarea ${id} rows="4">${esc(p.value)}</textarea>`; break;
    case 'number': input = `<input type="number" ${id} value="${esc(p.value)}">`; break;
    case 'checkbox': input = `<input type="checkbox" ${id} ${p.value ? 'checked' : ''}>`; break;
    case 'date': input = `<input type="date" ${id} value="${esc(String(p.value).slice(0, 10))}">`; break;
    case 'datetime': input = `<input type="datetime-local" ${id} value="${esc(p.value)}">`; break;
    case 'select': {
      const opts = [...(p.options || [])];
      if (p.value && !opts.includes(p.value)) opts.push(p.value);
      input = `<select ${id}><option value=""></option>${opts.map(o => `<option${o === p.value ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
      break;
    }
    case 'url':
      input = `<div class="p-filebox"><input type="url" ${id} value="${esc(p.value)}" placeholder="https://…">
        <button class="d-icon-btn" data-act="open-url" data-pid="${p.id}" title="Open in browser">↗</button></div>`;
      break;
    case 'people': case 'email': case 'phone': {
      const ph = { people: 'Add person…', email: 'Add email…', phone: 'Add phone number…' }[p.type];
      input = `<div class="p-tags">${p.value.map((v, i) => `<span class="p-tagchip">${esc(v)}<button data-act="rm-tag" data-pid="${p.id}" data-i="${i}">×</button></span>`).join('')}
        <input type="text" class="p-taginput" data-tagpid="${p.id}" placeholder="${ph}"></div>`;
      break;
    }
    case 'file':
      input = p.value
        ? `<div class="p-filebox"><span class="p-filename" title="${esc(p.value.name)}">📄 ${esc(p.value.name)}</span>
            <button class="d-icon-btn" data-act="open-file" data-pid="${p.id}" title="Open">↗</button>
            <button class="d-icon-btn" data-act="save-file" data-pid="${p.id}" title="Save a copy">⭳</button>
            <button class="d-icon-btn" data-act="rm-file" data-pid="${p.id}" title="Remove file">×</button></div>`
        : `<button class="d-wide p-attach" data-act="attach" data-pid="${p.id}">Attach PDF…</button>`;
      break;
    default: input = `<input type="text" ${id} value="${esc(p.value)}">`;
  }
  return `<div class="p-prop">
    <div class="p-prop-head"><input type="text" class="p-prop-name" data-pname="${p.id}" value="${esc(p.name)}" title="Rename property">
      <button class="d-icon-btn" data-act="del-prop" data-pid="${p.id}" title="Delete property">×</button></div>
    ${input}</div>`;
}

function addPropHtml(obj) {
  if (addingCustomProp) {
    const onObj = new Set((obj.props || []).map(p => p.name.trim().toLowerCase()));
    const saved = loadCustomPropDefs().map((d, i) => ({ d, i })).filter(({ d }) => !onObj.has(d.name.trim().toLowerCase()) && !(IS_MOBILE && d.type === 'file'));
    const list = saved.length ? `<div class="p-hint">Your custom properties – click to add</div>
      ${saved.map(({ d, i }) => `<div class="p-link" data-act="use-custom" data-i="${i}" title="Add to this ${obj.kind || 'entry'}">
        <span class="p-link-name">${esc(d.name)}</span><span class="p-link-where">${esc(PROP_TYPES.find(t => t[0] === d.type)?.[1] || d.type)}</span>
        <button class="d-icon-btn" data-act="forget-custom" data-i="${i}" title="Remove from this list">×</button></div>`).join('')}
      <div class="p-hint">Or create a new one</div>` : '';
    return `<div class="p-addprop">
      ${list}      <input type="text" id="p-new-name" placeholder="Property name">
      <select id="p-new-type">${PROP_TYPES.filter(([v]) => !(IS_MOBILE && v === 'file')).map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
      <input type="text" id="p-new-options" placeholder="Choices, comma separated" hidden>
      <div class="p-addprop-btns"><button class="d-wide" data-act="add-custom">Add</button><button class="d-wide" data-act="cancel-custom">Cancel</button></div>
    </div>`;
  }
  const missing = STANDARD_PROPS.filter(def => !getProp(obj, def.key) && !(IS_MOBILE && def.type === 'file'));
  return `<select class="p-addsel" id="p-add-prop"><option value="">＋ Add property…</option>
    ${missing.map(d => `<option value="std:${d.key}">${esc(d.name)}</option>`).join('')}
    <option value="custom">Custom property…</option></select>`;
}

function linkRowHtml(l, i) {
  if (IS_MOBILE) { // no library on the phone: only the stored title is known
    return `<div class="p-link"><span>${LINK_ICON[l.kind]}</span><span class="p-link-name">${esc(l.name)}</span>
      <button class="d-icon-btn" data-act="rm-link" data-i="${i}" title="Remove link">×</button></div>`;
  }
  const r = resolveLink(l);
  return `<div class="p-link${r ? '' : ' missing'}" data-act="open-link" data-i="${i}" title="${r ? 'Open' : 'This file no longer exists'}">
    <span>${LINK_ICON[l.kind]}</span><span class="p-link-name">${esc(r ? r.name : l.name)}</span><span class="p-link-where">${esc(r ? r.where : 'missing')}</span>
    <button class="d-icon-btn" data-act="rm-link" data-i="${i}" title="Remove link">×</button></div>`;
}

function dayAgendaHtml() {
  const day = parseLocal(P.selDay);
  const list = entriesOn(P.selDay);
  const rows = list.map(it => `<div class="p-agenda-row ${it.kind}${it.done ? ' done' : ''}" data-act="agenda-entry" data-id="${it.id}">
    <span class="p-agenda-time">${it.kind === 'event' ? (it.allDay ? 'all day' : it.start.split('T')[1]) : '☑'}</span><span>${it.repeat ? '↻ ' : ''}${esc(it.title) || '<i>Untitled</i>'}</span></div>`).join('');
  const tpls = P.templates.length ? `<select class="p-addsel" id="p-agenda-tpl"><option value="">New from template…</option>${P.templates.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select>` : '';
  return `<div class="p-sec-title">${esc(day.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}</div>
    <div class="p-agenda-btns"><button class="d-wide" data-act="agenda-new-event">+ Event</button><button class="d-wide" data-act="agenda-new-todo">+ Todo due this day</button></div>
    ${tpls}${rows || '<div class="d-empty">Nothing planned for this day.</div>'}`;
}

// ─── link picker ───
async function openLinkPicker() {
  await refreshLibrary();
  const target = selectedObj();
  if (!target) return;
  const back = document.createElement('div');
  back.className = 'p-modal-back';
  back.innerHTML = `<div class="p-modal"><div class="p-modal-head"><b>Link a file</b><button class="d-icon-btn" data-close>×</button></div>
    <input type="text" id="p-link-search" placeholder="Search mind maps and designs…" autocomplete="off"><div id="p-link-list"></div></div>`;
  document.body.appendChild(back);
  const list = back.querySelector('#p-link-list');
  const entries = [];
  for (const m of P.lib.maps) entries.push({ kind: 'map', id: m.id, name: m.name, where: m.folder, depth: 0 });
  for (const d of P.lib.designs) {
    entries.push({ kind: 'design', id: d.id, name: d.name, where: '', depth: 0 });
    for (const l of d.layers) entries.push({ kind: 'layer', id: l.id, designId: d.id, name: l.name, where: `${l.component ? 'component' : 'screen'} · ${l.page}`, depth: 1 });
  }
  const render = () => {
    const q = back.querySelector('#p-link-search').value.trim().toLowerCase();
    const shown = entries.filter(e => !q || (e.name + ' ' + e.where).toLowerCase().includes(q));
    list.innerHTML = shown.map(e => `<div class="p-pick d${e.depth}" data-i="${entries.indexOf(e)}"><span>${LINK_ICON[e.kind]}</span><span class="p-link-name">${esc(e.name)}</span><span class="p-link-where">${esc(e.where)}</span></div>`).join('') || '<div class="d-empty">No mind maps or designs found.</div>';
  };
  render();
  const close = () => back.remove();
  back.addEventListener('click', e => {
    if (e.target === back || e.target.closest('[data-close]')) return close();
    const row = e.target.closest('.p-pick');
    if (!row) return;
    const { kind, id, designId, name } = entries[+row.dataset.i];
    if (target.links.some(l => l.kind === kind && l.id === id)) { showToast('Already linked'); return; }
    target.links.push({ kind, id, name, ...(designId ? { designId } : {}) });
    queueSave(P.sel.type, target);
    close();
    renderEditor();
    renderAll();
  });
  back.querySelector('#p-link-search').addEventListener('input', render);
  back.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  back.querySelector('#p-link-search').focus();
}

// ─── files (PDF attachments) ───
async function storeAttachedFile(file) {
  const { obj, propId } = filePickTarget || {};
  filePickTarget = null;
  const prop = obj && findProp(obj, propId);
  if (!prop || !file) return;
  if (prop.value) await plannerDelete('files', prop.value.fileId);
  const fileId = designUid();
  await plannerPut('files', { id: fileId, name: file.name, type: file.type, blob: file });
  prop.value = { fileId, name: file.name, size: file.size };
  queueSave(P.sel.type, obj);
  if (selectedObj() === obj) renderEditor();
}

async function fileAction(prop, act) {
  const rec = prop.value && await plannerGet('files', prop.value.fileId);
  if (!rec) { showToast('File not found', 'err'); return; }
  const url = URL.createObjectURL(rec.blob);
  if (act === 'open') {
    if (!window.open(url, '_blank')) act = 'save';
  }
  if (act === 'save') {
    const a = document.createElement('a');
    a.href = url; a.download = rec.name; a.click();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ─── editor events ───
function addTags(obj, prop, raw) {
  const parts = raw.split(/[,;]/).map(s => s.trim()).filter(Boolean);
  for (const v of parts) {
    if (prop.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { showToast(`"${v}" is not a valid email address`, 'err'); continue; }
    if (!prop.value.includes(v)) prop.value.push(v);
  }
  queueSave(P.sel.type, obj);
  renderEditor();
  $('p-right').querySelector(`[data-tagpid="${prop.id}"]`)?.focus();
}

function fixEventRange(obj, changed) {
  const s = parseLocal(obj.start), e = parseLocal(obj.end);
  if (s && e && e < s) {
    if (changed === 'end') obj.start = obj.end;
    else obj.end = obj.allDay ? obj.start : (() => { const d = new Date(s.getTime() + 3600000); return `${ymd(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`; })();
  }
  fixRepeat(obj);
}

function setKind(obj, kind) {
  if (obj.kind === kind) return;
  const isTpl = P.sel.type === 'template';
  obj.kind = kind;
  if (kind === 'event' && !isTpl) {
    const day = dueDay(obj) || ymd(new Date());
    obj.allDay = false; obj.start = `${day}T09:00`; obj.end = `${day}T10:00`;
  } else {
    delete obj.allDay; delete obj.start; delete obj.end; delete obj.repeat;
  }
  queueSave(P.sel.type, obj);
  if (!isTpl) revealItem(obj);
  renderAll();
  renderEditor();
}

function initEditorEvents() {
  const host = $('p-right');

  host.addEventListener('input', e => {
    const obj = selectedObj(), t = e.target;
    if (!obj) return;
    if (t.dataset.f === 'title' || t.dataset.f === 'name') obj[t.dataset.f] = t.value;
    else if (t.dataset.pname) { const p = findProp(obj, t.dataset.pname); if (p) p.name = t.value; }
    else if (t.dataset.pid && (t.tagName === 'TEXTAREA' || t.type === 'text' || t.type === 'number' || t.type === 'url')) { const p = findProp(obj, t.dataset.pid); if (p) p.value = t.value; }
    else if (t.dataset.tagpid && t.value.endsWith(',')) { addTags(obj, findProp(obj, t.dataset.tagpid), t.value); return; }
    else return;
    queueSave(P.sel.type, obj);
    renderAll();
  });

  host.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'p-new-type') { $('p-new-options').hidden = t.value !== 'select'; return; }
    if (t.id === 'p-agenda-tpl') { const tpl = P.templates.find(x => x.id === t.value); if (tpl) createFromTemplate(tpl); return; }
    const obj = selectedObj();
    if (t.id === 'p-add-prop') {
      if (!obj || !t.value) return;
      if (t.value === 'custom') { addingCustomProp = true; renderEditor(); $('p-new-name').focus(); return; }
      const def = STANDARD_PROPS.find(d => 'std:' + d.key === t.value);
      obj.props.push(makeProp(def));
      queueSave(P.sel.type, obj); renderEditor(); renderAll();
      return;
    }
    if (!obj) return;
    if (t.dataset.tagpid) { if (t.value.trim()) addTags(obj, findProp(obj, t.dataset.tagpid), t.value); return; }
    const f = t.dataset.f;
    if (f === 'done') { toggleDone(obj, t.checked); return; }
    if (f === 'allday') {
      obj.allDay = t.checked;
      if (obj.allDay) { obj.start = obj.start.slice(0, 10); obj.end = obj.end.slice(0, 10); }
      else { obj.start = obj.start.slice(0, 10) + 'T09:00'; obj.end = obj.end.slice(0, 10) + 'T10:00'; fixEventRange(obj, 'start'); }
      queueSave('item', obj); renderEditor(); renderAll();
      return;
    }
    if (f === 'start' || f === 'end') {
      if (!t.value) { renderEditor(); return; }
      obj[f] = t.value;
      fixEventRange(obj, f);
      queueSave('item', obj); renderEditor(); renderAll();
      return;
    }
    if (f === 'repeat-freq') {
      obj.repeat = t.value ? { ...(obj.repeat || newRepeat(t.value)), freq: t.value } : undefined;
      if (!obj.repeat) delete obj.repeat;
      queueSave('item', obj); renderEditor(); renderAll();
      return;
    }
    if (f === 'repeat-interval') {
      obj.repeat.interval = Math.min(999, Math.max(1, parseInt(t.value, 10) || 1));
      queueSave('item', obj); renderEditor(); renderAll();
      return;
    }
    if (f === 'repeat-until') {
      obj.repeat.until = t.value;
      fixRepeat(obj);
      queueSave('item', obj); renderEditor(); renderAll();
      return;
    }
    if (t.dataset.pid) {
      const p = findProp(obj, t.dataset.pid);
      if (!p) return;
      p.value = t.type === 'checkbox' ? t.checked : t.value;
      if (p.key === 'status' && obj.kind === 'todo' && P.sel.type === 'item') {
        obj.done = p.value === 'Done';
        const box = host.querySelector('[data-f="done"]');
        if (box) box.checked = obj.done;
      }
      queueSave(P.sel.type, obj); renderAll();
    }
  });

  host.addEventListener('click', async e => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    if (act === 'agenda-entry') { selectObj('item', el.dataset.id); return; }
    if (act === 'agenda-new-event') { createItem('event', { day: P.selDay }); return; }
    if (act === 'agenda-new-todo') { createItem('todo', { day: P.selDay }); return; }
    if (act === 'm-back') { selectObj(null); return; }
    if (act === 'save-draft') { saveDraft(); return; }
    if (act === 'discard-draft') { discardDraft(); return; }
    const obj = selectedObj();
    if (!obj) return;
    const pid = el.dataset.pid, i = +el.dataset.i;
    const save = () => { queueSave(P.sel.type, obj); renderEditor(); renderAll(); };
    switch (act) {
      case 'kind-todo': setKind(obj, 'todo'); break;
      case 'kind-event': setKind(obj, 'event'); break;
      case 'del-prop': {
        const p = findProp(obj, pid);
        if (p.type === 'file' && p.value) await plannerDelete('files', p.value.fileId);
        obj.props.splice(obj.props.indexOf(p), 1);
        save(); break;
      }
      case 'rm-tag': findProp(obj, pid).value.splice(i, 1); save(); break;
      case 'attach': filePickTarget = { obj, propId: pid }; $('p-file-input').click(); break;
      case 'open-file': case 'save-file': fileAction(findProp(obj, pid), act === 'open-file' ? 'open' : 'save'); break;
      case 'rm-file': {
        const p = findProp(obj, pid);
        await plannerDelete('files', p.value.fileId);
        p.value = null; save(); break;
      }
      case 'add-custom': {
        const name = $('p-new-name').value.trim();
        if (!name) { showToast('Give the property a name', 'err'); return; }
        const type = $('p-new-type').value;
        const def = { name, type };
        if (type === 'select') def.options = $('p-new-options').value.split(',').map(s => s.trim()).filter(Boolean);
        obj.props.push(makeProp(def));
        rememberCustomProp(def);
        addingCustomProp = false; save(); break;
      }
      case 'use-custom': {
        const def = loadCustomPropDefs()[i];
        if (!def) break;
        obj.props.push(makeProp(def));
        addingCustomProp = false; save(); break;
      }
      case 'forget-custom': {
        const defs = loadCustomPropDefs();
        defs.splice(i, 1);
        localStorage.setItem(CUSTOM_PROPS_KEY, JSON.stringify(defs));
        renderEditor(); break;
      }
      case 'cancel-custom': addingCustomProp = false; renderEditor(); break;
      case 'clear-until': obj.repeat.until = ''; save(); break;
      case 'add-exc': {
        const day = $('p-exc-date').value;
        if (!day) { showToast('Pick the date to skip', 'err'); return; }
        if (!obj.repeat.exceptions.includes(day)) obj.repeat.exceptions.push(day);
        obj.repeat.exceptions.sort();
        save(); break;
      }
      case 'rm-exc': obj.repeat.exceptions.splice(i, 1); save(); break;
      case 'open-url': {
        const url = normalizeUrl(findProp(obj, pid).value);
        if (!url) { showToast('Enter a valid http(s) website address', 'err'); return; }
        window.open(url, '_blank', 'noopener');
        break;
      }
      case 'add-link': openLinkPicker(); break;
      case 'open-link': if (!e.target.closest('[data-act="rm-link"]')) openLink(obj.links[i]); break;
      case 'rm-link': obj.links.splice(i, 1); save(); break;
      case 'save-tpl': {
        const t = templateFromItem(obj);
        P.templates.push(t);
        await plannerPut('templates', t);
        plannerChanged();
        showToast('Template saved', 'ok');
        selectObj('template', t.id);
        break;
      }
      case 'use-tpl': createFromTemplate(obj); break;
      case 'del-obj': removeObj(P.sel.type, obj); break;
    }
  });
}
