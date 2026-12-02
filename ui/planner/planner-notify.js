// Planner – reminders (phone app). After every sync/merge and after local edits, the pending Android
// notifications are replaced by the reminders due in the next 30 days: events remind before each occurrence
// (repeats expanded with planner-repeat.js), todos before their "Has to be finished until" time.
// Needs the notification plugin, so this does nothing in a browser or on the desktop.

const REMINDER_HORIZON_DAYS = 30;
const MAX_SCHEDULED_REMINDERS = 150; // well below Android's per-app alarm limits
let reminderTimer = null;
let reminderRunning = false;
let reminderAgain = false;
let reminderDenied = false;

function reminderLeadMinutes(item) {
  const label = getProp(item, 'reminder')?.value;
  const opt = REMINDER_OPTIONS.find(o => o[0] === label);
  return opt ? opt[1] : null;
}

function reminderWhen(day, time) {
  return `${parseLocal(day).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}${time ? ' ' + time : ''}`;
}

// Reminders of one item that fire between `now` and `horizon`: [{ at: Date, title, body }]
function itemReminders(item, now, horizon) {
  const lead = reminderLeadMinutes(item);
  if (lead === null) return [];
  const title = item.title || 'Untitled';
  const place = getProp(item, 'place')?.value;
  const suffix = place ? ' · ' + place : '';
  const out = [];
  const add = (target, body) => {
    const at = new Date(target.getTime() - lead * 60000);
    if (at > now && at <= horizon) out.push({ at, title, body: body + suffix });
  };
  if (item.kind === 'event') {
    if (!item.start || !parseLocal(item.start)) return [];
    const time = item.allDay ? '' : item.start.split('T')[1];
    for (const day of occurrenceStarts(item, ymd(now), ymd(addDays(horizon, 2)))) {
      add(parseLocal(`${day}T${time || '09:00'}`), item.allDay ? `All day · ${reminderWhen(day)}` : reminderWhen(day, time));
    }
  } else {
    const due = getProp(item, 'due')?.value;
    if (item.done || !due || !parseLocal(due)) return [];
    add(due.length === 10 ? parseLocal(due + 'T09:00') : parseLocal(due), 'Due ' + reminderWhen(due.slice(0, 10), due.length > 10 ? due.slice(11, 16) : ''));
  }
  return out;
}

// Same item + time + text always gives the same id, so unchanged reminders are left alone and edited ones
// are replaced.
function reminderId(rem, taken) {
  const s = `${rem.title}|${rem.body}|${rem.at.getTime()}`;
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  let id = (h >>> 1) || 1;
  while (taken.has(id)) id = (id % 2147483646) + 1;
  taken.add(id);
  return id;
}

function planReminders(items, now = new Date()) {
  const horizon = addDays(now, REMINDER_HORIZON_DAYS);
  const all = [];
  for (const it of items) all.push(...itemReminders(it, now, horizon));
  all.sort((a, b) => a.at - b.at);
  const taken = new Set();
  return all.slice(0, MAX_SCHEDULED_REMINDERS).map(r => ({ ...r, id: reminderId(r, taken) }));
}

async function ensureNotificationPermission() {
  if (reminderDenied) return false;
  const granted = await tauriInvoke('plugin:notification|is_permission_granted');
  if (granted) return true;
  const state = await tauriInvoke('plugin:notification|request_permission');
  if (state === 'granted') return true;
  reminderDenied = true;
  showToast('Notifications are blocked – allow them for SecondMap to get reminders', 'err');
  return false;
}

async function rescheduleReminders() {
  if (!IS_MOBILE || !window.__TAURI_INTERNALS__) return;
  if (reminderRunning) { reminderAgain = true; return; }
  reminderRunning = true;
  try {
    const plan = planReminders(P.items);
    if (plan.length && !(await ensureNotificationPermission())) return;
    const pending = (await tauriInvoke('plugin:notification|get_pending')) || [];
    const wanted = new Set(plan.map(r => r.id));
    const have = new Set(pending.map(n => n.id));
    const stale = [...have].filter(id => !wanted.has(id));
    if (stale.length) await tauriInvoke('plugin:notification|cancel', { notifications: stale });
    for (const r of plan) {
      if (have.has(r.id)) continue;
      await tauriInvoke('plugin:notification|notify', {
        options: { id: r.id, title: r.title, body: r.body, schedule: { at: { date: r.at.toISOString(), repeating: false, allowWhileIdle: true } } },
      });
    }
  } catch (e) {
    console.error('Reminder scheduling failed:', e);
  } finally {
    reminderRunning = false;
    if (reminderAgain) { reminderAgain = false; scheduleReminders(500); }
  }
}

function scheduleReminders(delay = 2000) {
  if (!IS_MOBILE) return;
  clearTimeout(reminderTimer);
  reminderTimer = setTimeout(rescheduleReminders, delay);
}
