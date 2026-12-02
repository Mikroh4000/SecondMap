// iCalendar (.ics, RFC 5545) export: events become VEVENTs, todos become VTODOs.
// Times are written as floating local times (no timezone), which every calendar app accepts.

function icsEscape(s) {
  return String(s ?? '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,');
}

// Lines must be folded at 75 octets; continuation lines start with a space.
function icsFold(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const parts = [];
  let cur = '', curBytes = 0, limit = 75;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (curBytes + b > limit) { parts.push(cur); cur = ''; curBytes = 0; limit = 74; }
    cur += ch; curBytes += b;
  }
  parts.push(cur);
  return parts.join('\r\n ');
}

function icsDateTime(s) { const d = parseLocal(s); return `${icsDate(d)}T${pad2(d.getHours())}${pad2(d.getMinutes())}00`; }
function icsDate(d) { return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`; }
function icsUtcStamp(ms) { return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'); }

// RFC 5545: 1 is the highest priority, 9 the lowest.
const ICS_PRIORITY = { Urgent: 1, High: 3, Medium: 5, Low: 9 };
const ICS_TODO_STATUS = { 'Open': 'NEEDS-ACTION', 'In progress': 'IN-PROCESS', 'Blocked': 'NEEDS-ACTION', 'Done': 'COMPLETED' };

function propText(p) {
  const v = p.value;
  if (Array.isArray(v)) return v.join(', ');
  if (p.type === 'file') return v ? v.name : '';
  if (p.type === 'checkbox') return v ? 'yes' : 'no';
  if (p.type === 'datetime' || p.type === 'date') {
    const d = parseLocal(v);
    return d ? (v.length === 10 ? d.toLocaleDateString() : d.toLocaleString()) : '';
  }
  return String(v ?? '');
}

const ICS_FREQ = { daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY', yearly: 'YEARLY' };

// RRULE (with the "stop repeating" date as UNTIL, inclusive) and EXDATE lines for a recurring event.
function icsRepeat(item) {
  const rep = item.repeat;
  if (!rep) return [];
  let rule = `RRULE:FREQ=${ICS_FREQ[rep.freq]};INTERVAL=${Math.max(1, rep.interval | 0)}`;
  if (rep.until) rule += item.allDay ? `;UNTIL=${rep.until.replace(/-/g, '')}` : `;UNTIL=${rep.until.replace(/-/g, '')}T235959`;
  const out = [rule];
  if (rep.exceptions.length) {
    const time = item.start.split('T')[1];
    const days = rep.exceptions.map(d => item.allDay ? d.replace(/-/g, '') : icsDateTime(`${d}T${time}`));
    out.push(item.allDay ? `EXDATE;VALUE=DATE:${days.join(',')}` : `EXDATE:${days.join(',')}`);
  }
  return out;
}

function icsDescription(item) {
  const lines = [];
  const text = getProp(item, 'text');
  if (text && text.value) lines.push(text.value, '');
  for (const p of item.props) {
    if (p.key === 'text' || p.key === 'place' || p.key === 'priority' || p.key === 'website' || p.key === 'reminder') continue;
    const t = propText(p);
    if (t) lines.push(`${p.name}: ${t}`);
  }
  if (item.links.length) lines.push('', 'Links: ' + item.links.map(l => l.name).join(', '));
  return lines.join('\n').trim();
}

function icsComponent(item, stamp) {
  const out = [];
  const isEvent = item.kind === 'event';
  out.push(isEvent ? 'BEGIN:VEVENT' : 'BEGIN:VTODO');
  out.push(`UID:${item.id}@secondmap`, `DTSTAMP:${stamp}`, `CREATED:${icsUtcStamp(item.created)}`, `LAST-MODIFIED:${icsUtcStamp(item.updated || item.created)}`);
  out.push(`SUMMARY:${icsEscape(item.title || '(untitled)')}`);
  if (isEvent) {
    if (item.allDay) {
      const s = parseLocal(item.start.slice(0, 10));
      const e = parseLocal((item.end || item.start).slice(0, 10)) || s;
      out.push(`DTSTART;VALUE=DATE:${icsDate(s)}`, `DTEND;VALUE=DATE:${icsDate(addDays(e, 1))}`);
    } else {
      out.push(`DTSTART:${icsDateTime(item.start)}`, `DTEND:${icsDateTime(item.end || item.start)}`);
    }
    out.push(...icsRepeat(item));
  } else {
    const due = getProp(item, 'due');
    if (due && due.value) out.push(due.value.length === 10 ? `DUE;VALUE=DATE:${icsDate(parseLocal(due.value))}` : `DUE:${icsDateTime(due.value)}`);
    const status = getProp(item, 'status')?.value;
    out.push(`STATUS:${item.done ? 'COMPLETED' : (ICS_TODO_STATUS[status] || 'NEEDS-ACTION')}`);
    if (item.done) out.push('PERCENT-COMPLETE:100');
  }
  const desc = icsDescription(item);
  if (desc) out.push(`DESCRIPTION:${icsEscape(desc)}`);
  const place = getProp(item, 'place');
  if (place && place.value) out.push(`LOCATION:${icsEscape(place.value)}`);
  const site = normalizeUrl(getProp(item, 'website')?.value);
  if (site) out.push(`URL:${site}`);
  const prio = ICS_PRIORITY[getProp(item, 'priority')?.value];
  if (prio) out.push(`PRIORITY:${prio}`);
  const emails = getProp(item, 'emails');
  for (const mail of (emails && emails.value) || []) out.push(`ATTENDEE:mailto:${mail}`);
  const lead = reminderLeadMinutes(item);
  if (lead !== null && (isEvent || getProp(item, 'due')?.value)) {
    out.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(item.title || '(untitled)')}`, `TRIGGER:${lead ? '-PT' + lead + 'M' : 'PT0S'}`, 'END:VALARM');
  }
  out.push(isEvent ? 'END:VEVENT' : 'END:VTODO');
  return out;
}

// ─── import (.ics -> new items) ───

function icsUnescape(s) {
  return String(s ?? '').replace(/\\[nN]/g, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
}

// Reverses icsFold: lines starting with a space/tab are continuations of the previous line.
function icsUnfold(text) {
  const out = [];
  for (const raw of text.split(/\r\n|\r|\n/)) {
    if (/^[ \t]/.test(raw) && out.length) out[out.length - 1] += raw.slice(1);
    else if (raw !== '') out.push(raw);
  }
  return out;
}

// "NAME;PARAM=VAL;...:VALUE" -> { name, params, value }. Splits on the first colon.
function icsSplitLine(line) {
  const idx = line.indexOf(':');
  if (idx < 0) return null;
  const segs = line.slice(0, idx).split(';');
  const params = {};
  for (let i = 1; i < segs.length; i++) {
    const eq = segs[i].indexOf('=');
    if (eq >= 0) params[segs[i].slice(0, eq).toUpperCase()] = segs[i].slice(eq + 1);
  }
  return { name: segs[0].toUpperCase(), params, value: line.slice(idx + 1) };
}

// DATE (YYYYMMDD) or DATE-TIME (YYYYMMDDTHHmmss[Z]) into our 'YYYY-MM-DD' / 'YYYY-MM-DDTHH:mm'.
// A trailing Z (UTC) is converted to local time; floating times are taken as-is.
function icsParseDate(value) {
  const m = String(value).match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?/);
  if (!m) return null;
  const [, y, mo, d, hh, mm, , z] = m;
  if (hh == null) return `${y}-${mo}-${d}`;
  if (z) {
    const u = new Date(Date.UTC(+y, +mo - 1, +d, +hh, +mm));
    return `${u.getFullYear()}-${pad2(u.getMonth() + 1)}-${pad2(u.getDate())}T${pad2(u.getHours())}:${pad2(u.getMinutes())}`;
  }
  return `${y}-${mo}-${d}T${hh}:${mm}`;
}

const ICS_FREQ_IN = { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' };
const ICS_TODO_STATUS_IN = { 'NEEDS-ACTION': 'Open', 'IN-PROCESS': 'In progress', 'COMPLETED': 'Done', 'CANCELLED': 'Open' };
// Reverse of ICS_PRIORITY's [1,3,5,9] bands.
const ICS_PRIORITY_IN = [[1, 2, 'Urgent'], [3, 4, 'High'], [5, 6, 'Medium'], [7, 9, 'Low']];
function icsPriorityName(raw) {
  const n = parseInt(raw, 10);
  return (ICS_PRIORITY_IN.find(([lo, hi]) => n >= lo && n <= hi) || [])[2] || null;
}

// Splits unfolded lines into { type: 'VEVENT'|'VTODO', fields: [{name, params, value}] } records.
function icsComponents(text) {
  const comps = [];
  let cur = null;
  let inAlarm = false; // a VALARM's own DESCRIPTION/TRIGGER lines are not fields of the event
  for (const raw of icsUnfold(text)) {
    if (raw === 'BEGIN:VEVENT' || raw === 'BEGIN:VTODO') { cur = { type: raw.slice(6), fields: [] }; continue; }
    if (raw === 'END:VEVENT' || raw === 'END:VTODO') { if (cur) comps.push(cur); cur = null; inAlarm = false; continue; }
    if (raw === 'BEGIN:VALARM') { inAlarm = true; continue; }
    if (raw === 'END:VALARM') { inAlarm = false; continue; }
    if (!cur || inAlarm) continue;
    const f = icsSplitLine(raw);
    if (f) cur.fields.push(f);
  }
  return comps;
}
function icsField(comp, name) { return comp.fields.find(f => f.name === name) || null; }
function icsFields(comp, name) { return comp.fields.filter(f => f.name === name); }

function icsBuildRepeat(comp) {
  const rrule = icsField(comp, 'RRULE');
  if (!rrule) return null;
  const parts = {};
  for (const kv of rrule.value.split(';')) { const [k, v] = kv.split('='); parts[k.toUpperCase()] = v; }
  const freq = ICS_FREQ_IN[parts.FREQ];
  if (!freq) return null;
  const rep = newRepeat(freq);
  rep.interval = Math.max(1, parseInt(parts.INTERVAL, 10) || 1);
  if (parts.UNTIL) rep.until = (icsParseDate(parts.UNTIL) || '').slice(0, 10);
  for (const ex of icsFields(comp, 'EXDATE')) {
    for (const v of ex.value.split(',')) { const d = icsParseDate(v.trim()); if (d) rep.exceptions.push(d.slice(0, 10)); }
  }
  return rep;
}

// One VEVENT/VTODO record -> a fresh planner item (new id; UIDs of re-imported files are not deduplicated).
function icsItemFromComponent(comp) {
  const isEvent = comp.type === 'VEVENT';
  const item = newItem(isEvent ? 'event' : 'todo', null);

  const summary = icsField(comp, 'SUMMARY');
  if (summary) item.title = icsUnescape(summary.value);

  const created = icsField(comp, 'CREATED');
  if (created) {
    const d = icsParseDate(created.value);
    if (d) { getProp(item, 'created').value = d.includes('T') ? d : d + 'T00:00'; item.created = parseLocal(d)?.getTime() ?? item.created; }
  }

  if (isEvent) {
    const dtstart = icsField(comp, 'DTSTART');
    const dtend = icsField(comp, 'DTEND');
    item.allDay = dtstart?.params.VALUE === 'DATE';
    if (dtstart) item.start = icsParseDate(dtstart.value);
    if (dtend) {
      let end = icsParseDate(dtend.value);
      if (item.allDay && end) end = ymd(addDays(parseLocal(end), -1)); // export stores an exclusive DTEND for all-day events
      item.end = end;
    }
    if (!item.end) item.end = item.start;
    const rep = icsBuildRepeat(comp);
    if (rep) item.repeat = rep;
  } else {
    const due = icsField(comp, 'DUE');
    if (due) getProp(item, 'due').value = icsParseDate(due.value);
    const status = icsField(comp, 'STATUS');
    const mapped = status && ICS_TODO_STATUS_IN[status.value.toUpperCase()];
    if (mapped) getProp(item, 'status').value = mapped;
    if (mapped === 'Done') item.done = true;
  }

  const desc = icsField(comp, 'DESCRIPTION');
  if (desc) getProp(item, 'text').value = icsUnescape(desc.value).replace(/\n*Links: [^\n]*$/, '').trim();
  const loc = icsField(comp, 'LOCATION');
  if (loc) getProp(item, 'place').value = icsUnescape(loc.value);
  const url = icsField(comp, 'URL');
  if (url) getProp(item, 'website').value = icsUnescape(url.value);
  const prio = icsField(comp, 'PRIORITY');
  const prioName = prio && icsPriorityName(prio.value);
  if (prioName) getProp(item, 'priority').value = prioName;
  const emails = icsFields(comp, 'ATTENDEE').map(f => icsUnescape(f.value).replace(/^mailto:/i, '')).filter(Boolean);
  if (emails.length) getProp(item, 'emails').value = emails;

  return item;
}

// Parses an .ics file (as produced by buildIcs, or from any standard calendar/todo app) into new
// planner items. Events without a usable DTSTART are dropped, mirroring buildIcs's export filter.
function parseIcs(text) {
  return icsComponents(text)
    .map(icsItemFromComponent)
    .filter(item => item.kind !== 'event' || parseLocal(item.start));
}

// scope: 'all' | 'events' | 'todos'. Events without a valid start are skipped.
function buildIcs(items, scope = 'all') {
  const stamp = icsUtcStamp(Date.now());
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SecondMap//Planner//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:SecondMap'];
  let count = 0;
  for (const item of items) {
    if (scope === 'events' && item.kind !== 'event') continue;
    if (scope === 'todos' && item.kind !== 'todo') continue;
    if (item.kind === 'event' && !parseLocal(item.start)) continue;
    lines.push(...icsComponent(item, stamp));
    count++;
  }
  lines.push('END:VCALENDAR');
  return { text: lines.map(icsFold).join('\r\n') + '\r\n', count };
}
