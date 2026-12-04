// Planner – shared state, persistence helpers and the cached "library" (mind maps + designs) that
// todos/events can link to. Loaded before planner-view.js / planner-editor.js / library-sidebar.js.

// The phone app runs the same planner in a reduced "mobile lite" mode (no map/design library, no PDF
// attachments, single-column layout). `?mobile=1` forces it for testing on a desktop browser.
const IS_MOBILE = /Android|iPhone|iPad/i.test(navigator.userAgent) || /[?&]mobile=1/.test(location.search);
if (IS_MOBILE) document.body.classList.add('mobile');

const $ = id => document.getElementById(id);

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function showToast(msg, kind = '') {
  const t = $('d-toast');
  t.textContent = msg;
  t.className = 'show ' + kind;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { t.className = ''; }, 2200);
}

const P = {
  view: 'todos',          // 'todos' | 'calendar' | 'agenda' (agenda is only reachable on the phone)
  items: [],
  templates: [],
  filter: 'open',         // all | open | done | today | overdue
  query: '',
  sort: 'due',
  customSorts: [],        // user-defined sorts, e.g. "sort by the Category choice property" (see planner-view.js)
  month: new Date(),      // any date inside the month shown in the calendar
  selDay: ymd(new Date()),
  sel: null,              // { type: 'item' | 'template', id }
  draft: null,            // a new todo/event that exists only in the editor until "Save" is pressed
  clipboard: null,        // todo/event copied with Ctrl+C, pasted as a duplicate with Ctrl+V
  lib: { maps: [], designs: [] },
};

function selectedObj() {
  if (!P.sel) return null;
  if (P.draft && P.sel.type === 'item' && P.draft.id === P.sel.id) return P.draft;
  return (P.sel.type === 'template' ? P.templates : P.items).find(o => o.id === P.sel.id) || null;
}

// Saves are debounced so typing in the editor doesn't hit IndexedDB on every keystroke.
const pendingSaves = new Map();
let saveTimer = null;
function queueSave(type, obj) {
  if (obj === P.draft) return; // drafts are only stored by saveDraft()
  obj.updated = Date.now();
  pendingSaves.set(type + ':' + obj.id, [type, obj]);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSaves, 250);
}
async function flushSaves() {
  clearTimeout(saveTimer);
  const jobs = [...pendingSaves.values()];
  pendingSaves.clear();
  for (const [type, obj] of jobs) await plannerPut(type === 'template' ? 'templates' : 'items', obj);
  if (jobs.length) plannerChanged();
}
window.addEventListener('beforeunload', flushSaves);

// Tells the sync layer (planner-sync.js) and the reminder scheduler (planner-notify.js) that local data changed.
function plannerChanged() {
  if (typeof scheduleSync === 'function') scheduleSync();
  if (typeof scheduleReminders === 'function') scheduleReminders();
}

// Deleting leaves a small marker so the deletion reaches the other devices; planner-sync.js prunes old ones.
async function deleteObj(type, obj) {
  for (const p of obj.props || []) if (p.type === 'file' && p.value) await plannerDelete('files', p.value.fileId);
  pendingSaves.delete(type + ':' + obj.id);
  await plannerPut(type === 'template' ? 'templates' : 'items', { id: obj.id, deleted: true, updated: Date.now() });
  const list = type === 'template' ? P.templates : P.items;
  list.splice(list.indexOf(obj), 1);
  plannerChanged();
}

// ─── library cache (what links can point to) ───
async function refreshLibrary() {
  const [maps, designs] = await Promise.all([listMapsLite(), getAllDesignDocs()]);
  const folders = await new Promise(res => {
    openMindDBLite().then(db => {
      const r = db.transaction('folders').objectStore('folders').getAll();
      r.onsuccess = () => res(r.result || []);
      r.onerror = () => res([]);
    }).catch(() => res([]));
  });
  const folderById = new Map(folders.map(f => [f.id, f]));
  const pathOf = id => {
    const names = [];
    for (let f = folderById.get(id); f && names.length < 20; f = folderById.get(f.parentId)) names.unshift(f.name);
    return names.join(' / ');
  };
  P.lib.maps = maps.map(m => ({ id: m.id, name: m.name, folder: m.folderId ? pathOf(m.folderId) : '' }));
  P.lib.designs = designs.map(d => ({ id: d.id, name: d.name, layers: listEmbeddableLayers(d) }));
}

// Link = { kind: 'map' | 'design' | 'layer', id, name, designId? }; resolves to the live name or null if gone.
function resolveLink(l) {
  if (l.kind === 'map') { const m = P.lib.maps.find(x => x.id === l.id); return m ? { name: m.name, where: m.folder } : null; }
  const d = P.lib.designs.find(x => x.id === (l.designId || l.id));
  if (!d) return null;
  if (l.kind === 'design') return { name: d.name, where: '' };
  const layer = d.layers.find(x => x.id === l.id);
  return layer ? { name: layer.name, where: d.name } : null;
}

function openLink(l) {
  if (IS_MOBILE) return; // no map/design library on the phone; links only show their stored title
  if (!resolveLink(l)) { showToast('That file no longer exists', 'err'); return; }
  flushSaves();
  if (l.kind === 'map') location.href = 'index.html?map=' + encodeURIComponent(l.id);
  else location.href = 'design.html?design=' + encodeURIComponent(l.designId || l.id) + (l.kind === 'layer' ? '#layer=' + encodeURIComponent(l.id) : '');
}
