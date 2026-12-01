// Planner – recurring events. An event may carry
//   repeat: { freq: 'daily'|'weekly'|'monthly'|'yearly', interval: n, until: 'YYYY-MM-DD' | '', exceptions: ['YYYY-MM-DD', ...] }
// "until" is the last day an occurrence may start on (stop repeating); "exceptions" are start days that are skipped.
// Occurrences are computed on demand for a date window, never stored.

const REPEAT_FREQS = [['daily', 'Daily', 'day(s)'], ['weekly', 'Weekly', 'week(s)'], ['monthly', 'Monthly', 'month(s)'], ['yearly', 'Yearly', 'year(s)']];
const MAX_OCCURRENCE_STEPS = 5000;

function newRepeat(freq) { return { freq, interval: 1, until: '', exceptions: [] }; }

function repeatLabel(rep) {
  const [, label, unit] = REPEAT_FREQS.find(f => f[0] === rep.freq);
  return rep.interval > 1 ? `Every ${rep.interval} ${unit}` : label;
}

function dayDiff(a, b) { return Math.round((b - a) / 86400000); }

// Start day of the k-th occurrence, or null when that month has no such day (e.g. the 31st, Feb 29);
// such occurrences are skipped, like RRULE does.
function occurrenceDay(first, rep, k) {
  const n = k * Math.max(1, rep.interval | 0);
  if (rep.freq === 'daily') return addDays(first, n);
  if (rep.freq === 'weekly') return addDays(first, 7 * n);
  const d = new Date(first.getFullYear(), first.getMonth() + (rep.freq === 'monthly' ? n : 12 * n), first.getDate());
  return d.getDate() === first.getDate() ? d : null;
}

function eventSpanDays(item) {
  const s = parseLocal(item.start.slice(0, 10));
  const e = parseLocal((item.end || item.start).slice(0, 10)) || s;
  return Math.max(0, dayDiff(s, e));
}

// Start days of every occurrence whose span touches [fromDay, toDay].
function occurrenceStarts(item, fromDay, toDay) {
  const first = parseLocal(item.start.slice(0, 10));
  if (!first) return [];
  const span = eventSpanDays(item);
  const rep = item.repeat;
  const out = [];
  if (!rep) {
    if (ymd(first) <= toDay && ymd(addDays(first, span)) >= fromDay) out.push(ymd(first));
    return out;
  }
  const interval = Math.max(1, rep.interval | 0);
  const step = rep.freq === 'daily' ? interval : rep.freq === 'weekly' ? 7 * interval : 0;
  let k = 0;
  if (step) { // jump close to the window instead of walking from the first occurrence
    const lead = dayDiff(first, parseLocal(fromDay)) - span;
    if (lead > 0) k = Math.floor(lead / step);
  }
  for (let n = 0; n < MAX_OCCURRENCE_STEPS; n++, k++) {
    const d = occurrenceDay(first, rep, k);
    if (!d) continue;
    const day = ymd(d);
    if (day > toDay || (rep.until && day > rep.until)) break;
    if (rep.exceptions.includes(day)) continue;
    if (ymd(addDays(d, span)) >= fromDay) out.push(day);
  }
  return out;
}

// True when `day` is a regular (not yet skipped) occurrence start of the event.
function isRepeatStart(item, day) {
  if (!item.repeat) return false;
  const bare = { ...item, repeat: { ...item.repeat, exceptions: [] } };
  return occurrenceStarts(bare, day, day).includes(day);
}

// Keep the stop date from lying before the first occurrence.
function fixRepeat(item) {
  if (item.repeat && item.repeat.until && item.repeat.until < item.start.slice(0, 10)) item.repeat.until = item.start.slice(0, 10);
}
