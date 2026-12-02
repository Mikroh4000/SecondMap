// Planner – file sync between devices (laptop <-> phone), designed to run on top of Syncthing.
//
// Every device writes ONE file, planner-<deviceId>.json, into a shared folder and only ever reads the files
// of the other devices; Syncthing just moves the files around, so two devices never write the same file.
// Merging is per record (todo / event / template): the record with the newer `updated` wins, and a deletion
// marker { id, deleted: true, updated } is just a record like any other. PDF attachments are never synced.
//
// The functions down to "sync runner" are pure (no DOM / storage) so they can be tested on their own.
// The runner and the status/dialog UI (planner-sync-ui.js) sit on top of them.

const SYNC_FORMAT = 1;
const SYNC_APP_ID = 'secondmap-planner';
const TOMBSTONE_MAX_AGE_MS = 90 * 86400000;   // deletion markers older than this are dropped
const FUTURE_TOLERANCE_MS = 86400000;         // a record "from the future" beyond this is a wrong clock
const MAX_CONFLICTS_KEPT = 30;

// ─── pure merge core ───
function stableStringify(v) {
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
  return JSON.stringify(v);
}

// The form of a record that travels between devices: attachments (file property values) stay on their device.
function exportRecord(rec) {
  if (rec.deleted) return { id: rec.id, deleted: true, updated: rec.updated };
  const out = structuredClone(rec);
  for (const p of out.props || []) if (p.type === 'file') p.value = null;
  return out;
}

function recordContentKey(rec) {
  const { updated, ...rest } = exportRecord(rec);
  return stableStringify(rest);
}

// True when `remote` should replace `mine`. Equal timestamps fall back to comparing the content so that
// both devices pick the same winner.
function remoteWins(mine, remote) {
  if (!mine) return true;
  if (remote.updated !== mine.updated) return remote.updated > mine.updated;
  return stableStringify(exportRecord(remote)) > stableStringify(exportRecord(mine));
}

// Takes over a remote record but keeps this device's own attachments (matched by property id).
// `orphans` lists local attachment ids that no longer belong to any record and can be deleted.
function adoptRecord(mine, remote) {
  const mineFiles = new Map();
  if (mine && !mine.deleted) for (const p of mine.props || []) if (p.type === 'file' && p.value) mineFiles.set(p.id, p.value);
  const rec = remote.deleted ? exportRecord(remote) : structuredClone(remote);
  const kept = new Set();
  if (!rec.deleted) {
    for (const p of rec.props) {
      if (p.type !== 'file') continue;
      p.value = mineFiles.get(p.id) || null;
      if (p.value) kept.add(p.value.fileId);
    }
  }
  const orphans = [...mineFiles.values()].map(v => v.fileId).filter(id => !kept.has(id));
  return { rec, orphans };
}

function isValidRemoteRecord(r) {
  if (!r || typeof r.id !== 'string' || !Number.isFinite(r.updated)) return false;
  if (r.deleted) return true;
  return (r.kind === 'todo' || r.kind === 'event') && Array.isArray(r.props) && Array.isArray(r.links);
}

// Merges `remoteList` into `map` (id -> record, modified in place) and records what happened in `out`:
// { changed:Set<id>, conflicts:[{ loser, winnerIsRemote }], orphans:[fileId], rejected:number }.
// lastMerge is when this device last merged (0 = never); a conflict is only reported when both sides
// changed the record after that moment.
function mergeInto(map, remoteList, { now, lastMerge }, out) {
  for (const remote of remoteList) {
    if (!isValidRemoteRecord(remote)) { out.rejected++; continue; }
    const mine = map.get(remote.id);
    let r = remote;
    if (remote.updated > now + FUTURE_TOLERANCE_MS) {
      out.rejected++;
      if (mine) continue; // wrong clock on the other device: keep what we have
      r = { ...remote, updated: now };
    }
    if (r.deleted && !mine && now - r.updated > TOMBSTONE_MAX_AGE_MS) continue;
    const win = remoteWins(mine, r);
    if (lastMerge && mine && mine.updated > lastMerge && r.updated > lastMerge && recordContentKey(mine) !== recordContentKey(r)) {
      const loser = win ? mine : r;
      if (!loser.deleted) out.conflicts.push({ loser: exportRecord(loser), winnerIsRemote: win });
    }
    if (!win) continue;
    const { rec, orphans } = adoptRecord(mine, r);
    map.set(rec.id, rec);
    out.changed.add(rec.id);
    out.orphans.push(...orphans);
  }
}

// Removes deletion markers that every device has had ample time to see; returns the removed ids.
function pruneMarkers(map, now) {
  const gone = [];
  for (const [id, rec] of map) if (rec.deleted && now - rec.updated > TOMBSTONE_MAX_AGE_MS) { map.delete(id); gone.push(id); }
  return gone;
}

function buildExport(device, itemsMap, templatesMap, now) {
  const list = map => [...map.values()].map(exportRecord).sort((a, b) => (a.id < b.id ? -1 : 1));
  return { app: SYNC_APP_ID, format: SYNC_FORMAT, device, exported: now, items: list(itemsMap), templates: list(templatesMap) };
}

// What identifies the synced data of an export (everything but the export time).
function exportDataKey(exp) { return stableStringify([exp.items, exp.templates]); }

function parseExport(text) {
  let data;
  try { data = JSON.parse(text); } catch { return { error: 'is not valid JSON' }; }
  if (!data || data.app !== SYNC_APP_ID || !Number.isFinite(data.format)) return { error: 'is not a SecondMap planner file' };
  if (data.format > SYNC_FORMAT) return { error: 'was written by a newer version of SecondMap – please update this app' };
  if (!Array.isArray(data.items) || !Array.isArray(data.templates)) return { error: 'is incomplete' };
  return { data };
}

// ─── sync runner ───
const SYNC_KEY = 'secondmap-planner-sync-v1';
const SYNC_ANDROID_FOLDER = '/storage/emulated/0/SecondMapSync';
const SYNC_INTERVAL_MS = 120000;

function randomDeviceId() {
  const b = crypto.getRandomValues(new Uint8Array(4));
  return [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}

const syncCfg = (() => {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(SYNC_KEY) || '{}'); } catch { /* start fresh */ }
  const cfg = {
    deviceId: randomDeviceId(), deviceName: IS_MOBILE ? 'Phone' : 'Computer', folder: IS_MOBILE ? SYNC_ANDROID_FOLDER : '',
    auto: true, lastMerge: 0, lastStats: null, lastError: '', ...saved,
  };
  localStorage.setItem(SYNC_KEY, JSON.stringify(cfg));
  return cfg;
})();
function saveSyncCfg() { localStorage.setItem(SYNC_KEY, JSON.stringify(syncCfg)); }

const SYNC = { running: false, again: false, debounce: null };

function syncConfigured() { return !!syncCfg.folder.trim(); }
function syncOwnFileName() { return `planner-${syncCfg.deviceId}.json`; }

function tauriInvoke(cmd, args) {
  const inv = window.__TAURI_INTERNALS__?.invoke;
  if (!inv) return Promise.reject(new Error('This needs the SecondMap app (not available in a plain browser)'));
  return inv(cmd, args);
}

// Low-level fs-plugin calls for arbitrary, user-picked paths (e.g. from a native save/open dialog).
// @tauri-apps/plugin-fs isn't usable here since withGlobalTauri is off (see tauriInvoke above), so these
// talk to the same `plugin:fs|*` commands directly. Used by planner-boot.js for ICS export/import.
async function tauriReadTextFile(path) {
  const arr = await tauriInvoke('plugin:fs|read_text_file', { path, options: null });
  return new TextDecoder('utf-8').decode(arr instanceof ArrayBuffer ? arr : Uint8Array.from(arr));
}
async function tauriWriteTextFile(path, text) {
  const inv = window.__TAURI_INTERNALS__?.invoke;
  if (!inv) throw new Error('This needs the SecondMap app (not available in a plain browser)');
  // write_text_file reads the path from a header and the content from the raw request body (like
  // @tauri-apps/plugin-fs's writeTextFile() does internally) instead of a plain JSON argument.
  await inv('plugin:fs|write_text_file', new TextEncoder().encode(text), { headers: { path: encodeURIComponent(path) } });
}

function syncErrorText(e) {
  const msg = String(e?.message || e);
  if (/denied|os error 13|EACCES/i.test(msg)) return msg + ' – on Android, allow "All files access" for SecondMap in the system settings.';
  return msg;
}

function applyToMemory(store, rec) {
  const list = store === 'items' ? P.items : P.templates;
  const i = list.findIndex(o => o.id === rec.id);
  if (rec.deleted) { if (i >= 0) list.splice(i, 1); return; }
  if (i >= 0) list[i] = rec; else list.push(rec);
  if (store === 'templates') P.templates.sort((a, b) => a.created - b.created);
}

async function recordConflicts(store, conflicts, now) {
  for (const c of conflicts) {
    await plannerPut('conflicts', {
      id: designUid(), savedAt: now, store, title: c.loser.title || c.loser.name || 'Untitled',
      winnerIsRemote: c.winnerIsRemote, record: c.loser,
    });
  }
  const all = (await plannerGetAll('conflicts')).sort((a, b) => b.savedAt - a.savedAt);
  for (const old of all.slice(MAX_CONFLICTS_KEPT)) await plannerDelete('conflicts', old.id);
}

// One full round: merge every other device's file into the local data, then rewrite this device's own file.
async function syncNow({ manual = false } = {}) {
  if (!syncConfigured()) { if (manual) openSyncDialog(); return; }
  if (SYNC.running) { SYNC.again = true; return; }
  SYNC.running = true;
  renderSyncStatus();
  const started = Date.now();
  const folder = syncCfg.folder.trim();
  const own = syncOwnFileName();
  try {
    await flushSaves();
    const maps = { items: new Map(), templates: new Map() };
    for (const store of Object.keys(maps)) for (const r of await plannerGetAll(store)) maps[store].set(r.id, r);
    const before = { items: new Map(maps.items), templates: new Map(maps.templates) };

    const names = (await tauriInvoke('sync_list', { folder })).filter(n => n.startsWith('planner-'));
    const orphans = [];
    let rejected = 0;
    const changedBy = { items: new Set(), templates: new Set() };
    const conflictsBy = { items: [], templates: [] };
    const problems = [];
    let ownData = null;
    for (const name of names) {
      let text;
      try { text = await tauriInvoke('sync_read', { folder, name }); } catch (e) { problems.push(`${name}: ${syncErrorText(e)}`); continue; }
      const parsed = parseExport(text);
      if (parsed.error) { problems.push(`${name} ${parsed.error}`); continue; }
      if (name === own) ownData = parsed.data;
      for (const store of Object.keys(maps)) {
        const part = { changed: new Set(), conflicts: [], orphans, rejected: 0 };
        mergeInto(maps[store], parsed.data[store], { now: started, lastMerge: syncCfg.lastMerge }, part);
        rejected += part.rejected;
        part.changed.forEach(id => changedBy[store].add(id));
        conflictsBy[store].push(...part.conflicts);
      }
    }

    // Write the merge result; skip anything the user edited while we were reading files (the next round picks it up).
    let changed = 0;
    for (const store of Object.keys(maps)) {
      const live = store === 'items' ? P.items : P.templates;
      const type = store === 'items' ? 'item' : 'template';
      for (const id of changedBy[store]) {
        const current = live.find(o => o.id === id);
        const snapshot = before[store].get(id);
        if (pendingSaves.has(type + ':' + id) || (current && (!snapshot || current.updated !== snapshot.updated))) {
          if (snapshot) maps[store].set(id, snapshot); else maps[store].delete(id);
          continue;
        }
        await plannerPut(store, maps[store].get(id));
        applyToMemory(store, maps[store].get(id));
        changed++;
      }
      for (const id of pruneMarkers(maps[store], started)) await plannerDelete(store, id);
      if (conflictsBy[store].length) await recordConflicts(store, conflictsBy[store], started);
    }
    const stillUsed = new Set();
    for (const store of Object.keys(maps)) for (const r of maps[store].values()) for (const p of r.props || []) if (p.type === 'file' && p.value) stillUsed.add(p.value.fileId);
    for (const fileId of orphans) if (!stillUsed.has(fileId)) await plannerDelete('files', fileId);
    const conflicts = conflictsBy.items.length + conflictsBy.templates.length;

    const exp = buildExport({ id: syncCfg.deviceId, name: syncCfg.deviceName }, maps.items, maps.templates, Date.now());
    const ownKey = ownData ? exportDataKey(ownData) : null;
    if (ownKey !== exportDataKey(exp)) await tauriInvoke('sync_write', { folder, name: own, text: JSON.stringify(exp) });

    syncCfg.lastMerge = started;
    syncCfg.lastError = problems.join('\n');
    syncCfg.lastStats = { at: Date.now(), changed, conflicts, rejected, devices: names.filter(n => n !== own).length };
    saveSyncCfg();
    if (changed) afterRemoteChanges();
    if (typeof scheduleReminders === 'function') scheduleReminders();
    if (manual) showToast(changed ? `Synced – ${changed} updated` : 'Synced – up to date', 'ok');
  } catch (e) {
    console.error('Sync error:', e);
    syncCfg.lastError = syncErrorText(e);
    saveSyncCfg();
    if (manual) showToast('Sync failed: ' + syncCfg.lastError, 'err');
  } finally {
    SYNC.running = false;
    renderSyncStatus();
    if (SYNC.again) { SYNC.again = false; scheduleSync(1000); }
  }
}

// Re-render after other devices changed data; don't rebuild the editor under the user's cursor.
function afterRemoteChanges() {
  if (P.sel && !selectedObj()) P.sel = null;
  renderAll();
  const typing = $('p-right').contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
  if (!typing || !P.sel) renderEditor();
}

function scheduleSync(delay = 4000) {
  if (!syncConfigured() || !syncCfg.auto) return;
  clearTimeout(SYNC.debounce);
  SYNC.debounce = setTimeout(() => syncNow(), delay);
}

function startSyncTriggers() {
  syncNow();
  setInterval(() => { if (syncCfg.auto && !document.hidden) syncNow(); }, SYNC_INTERVAL_MS);
  window.addEventListener('focus', () => scheduleSync(500));
  document.addEventListener('visibilitychange', () => { if (syncCfg.auto) { if (document.hidden) syncNow(); else scheduleSync(500); } });
}
