// Planner – sync status line and the sync dialog (folder, test, manual sync, conflict history, reset).
// The merge logic itself lives in planner-sync.js.

function fmtClock(ms) {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function syncStatusText() {
  if (!syncConfigured()) return 'Sync off';
  if (SYNC.running) return 'Syncing…';
  if (syncCfg.lastError && !syncCfg.lastStats) return 'Sync failed';
  const s = syncCfg.lastStats;
  if (!s) return 'Not synced yet';
  const bits = [`Synced ${fmtClock(s.at)}`];
  if (s.changed) bits.push(`${s.changed} updated`);
  if (s.conflicts) bits.push(`${s.conflicts} conflict${s.conflicts > 1 ? 's' : ''}`);
  if (syncCfg.lastError) bits.push('problem');
  return bits.join(' · ');
}

function renderSyncStatus() {
  const btn = $('p-sync-btn');
  if (!btn) return;
  $('p-sync-text').textContent = syncStatusText();
  btn.classList.toggle('syncing', SYNC.running);
  btn.classList.toggle('bad', !!syncCfg.lastError && syncConfigured());
  btn.title = syncConfigured() ? 'Sync now' : 'Set up sync';
  if ($('p-sync-detail')) renderSyncDialogBody();
}

function syncDetailHtml() {
  const s = syncCfg.lastStats;
  const lines = [`<b>${esc(syncStatusText())}</b>`];
  if (s) lines.push(`Last merge ${esc(new Date(s.at).toLocaleString())}: ${s.changed} record${s.changed === 1 ? '' : 's'} updated from ${s.devices} other file${s.devices === 1 ? '' : 's'}${s.rejected ? `, ${s.rejected} ignored (wrong clock / invalid)` : ''}.`);
  if (syncCfg.lastError) lines.push(`<span class="p-sync-err">${esc(syncCfg.lastError).replace(/\n/g, '<br>')}</span>`);
  return lines.join('<br>');
}

async function conflictListHtml() {
  const list = (await plannerGetAll('conflicts')).sort((a, b) => b.savedAt - a.savedAt);
  if (!list.length) return '<div class="d-empty">No conflicts. When both devices edit the same entry, the newer edit wins and the other version is kept here.</div>';
  return list.map(c => `<div class="p-conflict" data-id="${c.id}">
    <div class="p-conflict-main"><div class="p-row-title">${esc(c.title)}</div>
      <div class="p-hint">${c.winnerIsRemote ? 'Your version' : 'The other device\'s version'} was replaced by a newer edit · ${esc(new Date(c.savedAt).toLocaleString())}</div></div>
    <button class="d-btn" data-sync-act="restore" title="Add the replaced version back as a copy">Restore</button>
    <button class="d-icon-btn" data-sync-act="dismiss" title="Forget this">×</button></div>`).join('');
}

function renderSyncDialogBody() {
  const el = $('p-sync-detail');
  if (!el) return;
  el.innerHTML = syncDetailHtml();
  conflictListHtml().then(html => { const host = $('p-sync-conflicts'); if (host) host.innerHTML = html; });
}

function openSyncDialog() {
  if ($('p-sync-dialog')) return;
  const back = document.createElement('div');
  back.className = 'p-modal-back';
  back.id = 'p-sync-dialog';
  const canBrowse = !IS_MOBILE && !!window.__TAURI_INTERNALS__;
  back.innerHTML = `<div class="p-modal p-sync">
    <div class="p-modal-head"><b>Sync with Syncthing</b><button class="d-icon-btn" data-close>×</button></div>
    <div class="p-sync-body">
      <div id="p-sync-detail" class="p-sync-detail"></div>
      <div class="p-field"><label>Sync folder (the folder Syncthing shares)</label>
        <div class="p-filebox"><input type="text" id="p-sync-folder" value="${esc(syncCfg.folder)}" placeholder="${IS_MOBILE ? SYNC_ANDROID_FOLDER : 'C:\\Users\\you\\SecondMapSync'}" autocomplete="off" spellcheck="false">
        ${canBrowse ? '<button class="d-btn" data-sync-act="browse">Browse…</button>' : ''}</div>
        <div class="p-hint">${IS_MOBILE ? 'Needs "All files access" for SecondMap (Android settings → Apps → SecondMap → Permissions). Leave empty to turn sync off.' : 'Use a dedicated folder that is set to "Send &amp; Receive" in Syncthing. Leave empty to turn sync off.'}</div></div>
      <div class="p-field"><label>This device's name</label><input type="text" id="p-sync-name" value="${esc(syncCfg.deviceName)}" autocomplete="off"></div>
      <label class="p-check-line"><input type="checkbox" id="p-sync-auto" ${syncCfg.auto ? 'checked' : ''}> Sync automatically (on start, on focus, every 2 minutes and after edits)</label>
      <div class="p-addprop-btns p-sync-btns">
        <button class="d-wide" data-sync-act="test">Test folder</button>
        <button class="d-wide d-primary" data-sync-act="sync">Sync now</button>
      </div>
      <div id="p-sync-testresult" class="p-hint"></div>
      <div class="p-sec-title">Conflicts</div>
      <div id="p-sync-conflicts"></div>
      <div class="p-sec-title">Advanced</div>
      <button class="d-wide p-danger" data-sync-act="reset">Reset sync state</button>
      <div class="p-hint">Forgets the last-sync time and the conflict history and merges everything again on the next sync. Your todos and events are not deleted. Device ID: ${esc(syncCfg.deviceId)}</div>
    </div></div>`;
  document.body.appendChild(back);
  renderSyncDialogBody();
  const close = () => back.remove();
  const saveFolder = () => {
    syncCfg.folder = $('p-sync-folder').value.trim();
    syncCfg.deviceName = $('p-sync-name').value.trim() || syncCfg.deviceName;
    syncCfg.auto = $('p-sync-auto').checked;
    saveSyncCfg();
    renderSyncStatus();
  };
  back.addEventListener('change', e => { if (e.target.closest('input')) { saveFolder(); if (e.target.id === 'p-sync-folder' || e.target.id === 'p-sync-auto') scheduleSync(500); } });
  back.addEventListener('click', async e => {
    if (e.target === back || e.target.closest('[data-close]')) return close();
    const btn = e.target.closest('[data-sync-act]');
    if (!btn) return;
    const act = btn.dataset.syncAct;
    if (act === 'browse') {
      try {
        const picked = await tauriInvoke('plugin:dialog|open', { options: { directory: true, title: 'Choose the Syncthing folder' } });
        if (picked) { $('p-sync-folder').value = typeof picked === 'string' ? picked : picked.path; saveFolder(); scheduleSync(500); }
      } catch (err) { showToast('Could not open the folder picker', 'err'); console.error(err); }
    } else if (act === 'test') { saveFolder(); testSyncFolder(); }
    else if (act === 'sync') { saveFolder(); if (!syncConfigured()) { showToast('Enter a sync folder first', 'err'); return; } await syncNow({ manual: true }); }
    else if (act === 'reset') resetSyncState();
    else if (act === 'restore' || act === 'dismiss') {
      const id = btn.closest('.p-conflict').dataset.id;
      if (act === 'restore') await restoreConflict(id); else await plannerDelete('conflicts', id);
      renderSyncDialogBody();
    }
  });
  back.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') close(); });
}

// Feasibility check: write a small file into the folder, read it back and list the test files other devices left.
async function testSyncFolder() {
  const out = $('p-sync-testresult');
  const folder = syncCfg.folder.trim();
  if (!folder) { out.textContent = 'Enter a sync folder first.'; return; }
  const name = `secondmap-test-${syncCfg.deviceId}.json`;
  const payload = JSON.stringify({ device: syncCfg.deviceName, deviceId: syncCfg.deviceId, time: new Date().toISOString() });
  try {
    await tauriInvoke('sync_write', { folder, name, text: payload });
    const back = await tauriInvoke('sync_read', { folder, name });
    if (back !== payload) throw new Error('The file was written but reads back differently');
    const others = [];
    for (const n of await tauriInvoke('sync_list', { folder })) {
      if (!n.startsWith('secondmap-test-') || n === name) continue;
      try { const t = JSON.parse(await tauriInvoke('sync_read', { folder, name: n })); others.push(`${t.device} (${new Date(t.time).toLocaleString()})`); } catch { /* ignore unreadable test files */ }
    }
    out.textContent = 'Folder works: wrote and re-read a test file. ' + (others.length ? 'Test file from another device found: ' + others.join(', ') + ' – syncing between the devices works.' : 'Run this test on the other device too; each device lists the other one\'s test file once Syncthing has delivered it.');
  } catch (e) { out.textContent = 'Folder test failed: ' + syncErrorText(e); }
}

async function resetSyncState() {
  if (!confirm('Reset the sync state? Nothing is deleted; the next sync merges everything again.')) return;
  syncCfg.lastMerge = 0; syncCfg.lastStats = null; syncCfg.lastError = '';
  saveSyncCfg();
  for (const c of await plannerGetAll('conflicts')) await plannerDelete('conflicts', c.id);
  renderSyncStatus();
  if (syncConfigured()) syncNow({ manual: true });
}

async function restoreConflict(id) {
  const c = await plannerGet('conflicts', id);
  if (!c) return;
  const copy = structuredClone(c.record);
  copy.id = designUid();
  copy.updated = Date.now();
  if (copy.name !== undefined) copy.name += ' (restored)'; else copy.title = (copy.title || 'Untitled') + ' (restored)';
  for (const p of copy.props || []) if (p.type === 'file') p.value = null;
  await plannerPut(c.store, copy);
  applyToMemory(c.store, copy);
  await plannerDelete('conflicts', id);
  plannerChanged();
  renderAll();
  showToast('Restored as a copy', 'ok');
}
