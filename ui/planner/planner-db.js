// Planner storage (todos, calendar events, templates, attached PDFs) in its own IndexedDB
// ('secondmap-planner'), plus the standard-property definitions every new todo/event starts with.
// Relies on designUid() from ../design/design-db.js.

const PLANNER_DB_NAME = 'secondmap-planner';
const PLANNER_DB_VERSION = 3;

// 'items' and 'templates' also hold deletion markers ({ id, deleted: true, updated }) so a delete can sync to
// other devices (see planner-sync.js); use isLive() to tell them apart. 'conflicts' is the sync conflict history.
function openPlannerDB() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(PLANNER_DB_NAME, PLANNER_DB_VERSION);
    r.onupgradeneeded = () => {
      const d = r.result;
      for (const name of ['items', 'templates', 'books', 'files', 'conflicts']) if (!d.objectStoreNames.contains(name)) d.createObjectStore(name, { keyPath: 'id' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function plannerGetAll(store) {
  const db = await openPlannerDB();
  return new Promise(resolve => {
    const req = db.transaction(store).objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => resolve([]);
  });
}

async function plannerPut(store, obj) {
  const db = await openPlannerDB();
  return new Promise(resolve => { db.transaction(store, 'readwrite').objectStore(store).put(obj).onsuccess = resolve; });
}

async function plannerDelete(store, id) {
  const db = await openPlannerDB();
  return new Promise(resolve => { db.transaction(store, 'readwrite').objectStore(store).delete(id).onsuccess = resolve; });
}

async function plannerGet(store, id) {
  const db = await openPlannerDB();
  return new Promise(resolve => {
    const req = db.transaction(store).objectStore(store).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => resolve(null);
  });
}

function isLive(rec) { return !rec.deleted; }

// Property types: text, longtext, number, checkbox, date, datetime, select, url, people, email, phone, file.
// people/email/phone hold a list of strings; file holds { fileId, name, size } or null.
const PROP_TYPES = [
  ['text', 'Text'], ['longtext', 'Long text'], ['number', 'Number'], ['checkbox', 'Checkbox'],
  ['date', 'Date'], ['datetime', 'Date & time'], ['select', 'Choice'], ['url', 'Website'],
  ['people', 'Persons'], ['email', 'Emails'], ['phone', 'Phone numbers'], ['file', 'PDF file'],
];

// [label, minutes before]
const REMINDER_OPTIONS = [['At time', 0], ['5 minutes before', 5], ['15 minutes before', 15], ['30 minutes before', 30], ['1 hour before', 60], ['1 day before', 1440]];

const STANDARD_PROPS = [
  { key: 'created', name: 'Date created', type: 'datetime' },
  { key: 'due', name: 'Has to be finished until', type: 'datetime' },
  { key: 'isl', name: 'ISL PDF', type: 'file' },
  { key: 'status', name: 'Status', type: 'select', options: ['Open', 'In progress', 'Blocked', 'Done'] },
  { key: 'text', name: 'Text', type: 'longtext' },
  { key: 'priority', name: 'Priority', type: 'select', options: ['Low', 'Medium', 'High', 'Urgent'] },
  { key: 'people', name: 'Persons working on it together', type: 'people' },
  { key: 'emails', name: 'Emails', type: 'email' },
  { key: 'phones', name: 'Phone numbers', type: 'phone' },
  { key: 'place', name: 'Place', type: 'text' },
  { key: 'website', name: 'Website', type: 'url' },
  { key: 'reminder', name: 'Reminder', type: 'select', options: REMINDER_OPTIONS.map(o => o[0]) },
];

// Events remind relative to their start (every occurrence), todos relative to "Has to be finished until".
const DEFAULT_REMINDER = { event: '15 minutes before', todo: 'At time' };

// Bare "example.com" is accepted and opened as https; only http(s) links are ever opened.
function normalizeUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : 'https://' + s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch { return null; }
}

// ─── date helpers (local time, 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:mm') ───
const pad2 = n => String(n).padStart(2, '0');
function ymd(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
function nowLocal() { const d = new Date(); return `${ymd(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`; }
function parseLocal(s) {
  if (!s) return null;
  const [date, time] = s.split('T');
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time ? time.split(':').map(Number) : [0, 0];
  const out = new Date(y, m - 1, d, hh || 0, mm || 0);
  return isNaN(out) ? null : out;
}
function addDays(d, n) { const o = new Date(d); o.setDate(o.getDate() + n); return o; }

function emptyPropValue(type) {
  if (type === 'people' || type === 'email' || type === 'phone') return [];
  if (type === 'checkbox') return false;
  if (type === 'file') return null;
  return '';
}

function makeProp(def) {
  const prop = { id: designUid(), key: def.key || null, name: def.name, type: def.type, value: emptyPropValue(def.type) };
  if (def.options) prop.options = [...def.options];
  if (def.key === 'created') prop.value = nowLocal();
  if (def.key === 'status') prop.value = 'Open';
  return prop;
}

function standardProps() { return STANDARD_PROPS.map(makeProp); }

function getProp(obj, key) { return (obj.props || []).find(p => p.key === key) || null; }

function cloneProp(p) {
  const copy = { ...p, id: designUid(), value: structuredClone(p.value) };
  if (p.options) copy.options = [...p.options];
  return copy;
}

// ─── item / template factories ───
function newItem(kind, day) {
  const now = Date.now();
  const item = { id: designUid(), kind, title: '', done: false, props: standardProps(), links: [], created: now, updated: now };
  getProp(item, 'reminder').value = DEFAULT_REMINDER[kind];
  if (kind === 'event') {
    const d = day || ymd(new Date());
    item.allDay = false;
    item.start = `${d}T09:00`;
    item.end = `${d}T10:00`;
  } else if (day) {
    getProp(item, 'due').value = `${day}T17:00`;
  }
  return item;
}

function newTemplate(kind) {
  const t = newItem(kind);
  t.name = kind === 'event' ? 'New event template' : 'New todo template';
  delete t.start; delete t.end; delete t.allDay; delete t.done;
  return t;
}

// Fresh item cloned from a template (new ids, "Date created" re-stamped).
function itemFromTemplate(tpl, day) {
  const item = newItem(tpl.kind, day);
  item.title = tpl.title || '';
  item.props = (tpl.props || []).map(cloneProp);
  const created = getProp(item, 'created');
  if (created) created.value = nowLocal();
  const due = getProp(item, 'due');
  if (due && !due.value && day && tpl.kind === 'todo') due.value = `${day}T17:00`;
  item.links = (tpl.links || []).map(l => ({ ...l }));
  item.done = getProp(item, 'status')?.value === 'Done';
  return item;
}

// A template is an item without anything that only makes sense for one concrete entry
// (dates of events, completion, attached PDFs).
function templateFromItem(item, name) {
  const now = Date.now();
  const t = { id: designUid(), name: name || item.title || 'Template', kind: item.kind, title: item.title, created: now, updated: now, links: item.links.map(l => ({ ...l })) };
  t.props = item.props.map(p => { const c = cloneProp(p); if (c.type === 'file') c.value = null; return c; });
  return t;
}
