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
    if (p.key === 'text' || p.key === 'place' || p.key === 'priority' || p.key === 'website') continue;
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
  out.push(isEvent ? 'END:VEVENT' : 'END:VTODO');
  return out;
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
