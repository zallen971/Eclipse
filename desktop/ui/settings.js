// The Settings page. It talks to main.js through window.settingsApi (settings-preload.js),
// which exists only on this page.
const $ = (id) => document.getElementById(id);
const api = window.settingsApi;
let state = null;
let setup = null; // while setting up sync: { folder, existing, busy, error }

const SYNC_KINDS = ['bookmarks', 'history', 'settings', 'extensions', 'passwords'];
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
// "34 bookmarks · 2 extensions · 5 passwords", for the kinds being synced.
function countsText(c, kinds) {
  if (!c) return '';
  return [['bookmarks', 'bookmark'], ['extensions', 'extension'], ['passwords', 'password']]
    .filter(([k]) => kinds?.[k] && Number.isFinite(c[k])).map(([k, w]) => plural(c[k], w)).join(' · ');
}

function timeAgo(t) {
  if (!t) return 'never';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

function render() {
  if (!state) return;
  // General
  const engine = $('engine');
  if (engine.options.length !== state.engines.length) {
    engine.replaceChildren(...state.engines.map((e) => new Option(e.name, e.id)));
  }
  engine.value = state.searchEngine;
  $('toolbar').value = state.toolbar;
  $('toolbarhide').checked = state.toolbarHide === 'on';
  $('toolbarhiderow').hidden = state.toolbar !== 'top';
  const custom = state.homePage !== 'newtab';
  if (document.activeElement !== $('homeurl') && !$('home-url').matches(':focus')) {
    $('home-newtab').checked = !custom;
    $('home-url').checked = custom;
    $('homeurl').value = custom ? state.homePage : $('homeurl').value;
  }
  renderStartPage();
  renderPrivacyNotes();
  renderSync();
  renderPasswords();
  renderProfiles();
  renderBlocking();
  renderUpdates();
  $('about-name').textContent = state.about.name;
  $('about-detail').textContent = `Version ${state.about.version} · Chromium ${state.about.chromium} · Electron ${state.about.electron}`;
  // A private window: what's kept for good (sync, passwords, profiles) isn't changed from here.
  $('privatenote').hidden = !state.private;
  for (const id of ['sync', 'passwords', 'profiles']) $(id).hidden = !!state.private;
}

// ---- Ad and tracker blocking ----
function renderBlocking() {
  renderSitePerms();
  renderShortcuts();
  renderExtShortcuts();
  $('adblock').checked = state.adblock === 'on';
  const allow = state.adblockAllow || [];
  $('allowblock').hidden = state.adblock !== 'on' || !allow.length;
  $('allowlist').replaceChildren(...allow.map((host) => {
    const r = document.createElement('div');
    r.className = 'pw';
    const label = document.createElement('div');
    label.className = 'label';
    const b = document.createElement('b');
    b.textContent = host;
    label.append(b);
    const btn = document.createElement('button');
    btn.textContent = 'Block again';
    btn.setAttribute('aria-label', `Block ads and trackers on ${host} again`);
    btn.onclick = () => api.call('set', { name: 'adblockAllow', value: JSON.stringify(allow.filter((h) => h !== host)) });
    r.append(label, btn);
    return r;
  }));
}
// ---- Keyboard shortcuts (made from the menu by main.js) ----
function renderShortcuts() {
  const groups = state.shortcuts || [];
  $('shortcutlist').replaceChildren(...groups.flatMap((g) => {
    const head = document.createElement('div');
    head.className = 'hint';
    head.style.margin = '18px 4px 8px';
    head.textContent = g.name;
    const box = document.createElement('div');
    box.className = 'group';
    box.append(...g.items.map((it) => {
      const r = document.createElement('div');
      r.className = 'row key';
      const label = document.createElement('div');
      label.className = 'label';
      label.textContent = it.label;
      const keys = document.createElement('div');
      keys.className = 'keys';
      for (const k of it.keys) { const kb = document.createElement('kbd'); kb.textContent = k; keys.append(kb); }
      r.append(label, keys);
      return r;
    }));
    return [head, box];
  }));
}

// ---- Extension shortcuts (manifest "commands"; chrome://extensions/shortcuts in Chrome) ----
// Click a shortcut, then press keys. While it waits, main.js sends the keys here instead of letting
// the menu act on them. Keys are written Chrome's way: "Ctrl" is Command on a Mac, "MacCtrl" is Control.
const IS_MAC = /Mac/.test(navigator.platform);
let recording = null; // { id, name, partial }
let shortcutError = null; // { id, name, text }
const MAC_KEYS = { MacCtrl: '⌃', Alt: '⌥', Shift: '⇧', Ctrl: '⌘', Comma: ',', Period: '.', Up: '↑', Down: '↓', Left: '←', Right: '→' };
const PC_KEYS = { Comma: ',', Period: '.', Up: '↑', Down: '↓', Left: '←', Right: '→' };
const KEY_CODES = { Comma: 'Comma', Period: 'Period', Space: 'Space', Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', MediaTrackNext: 'MediaNextTrack', MediaTrackPrevious: 'MediaPrevTrack', MediaPlayPause: 'MediaPlayPause', MediaStop: 'MediaStop' };
function keyText(parts) {
  if (!IS_MAC) return parts.map((p) => PC_KEYS[p] || p).join('+');
  const order = ['MacCtrl', 'Alt', 'Shift', 'Ctrl'];
  const mods = parts.filter((p) => order.includes(p)).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return [...mods, ...parts.filter((p) => !order.includes(p))].map((p) => MAC_KEYS[p] || p).join('');
}
function stopRecording() {
  if (!recording) return;
  recording = null;
  api.call('recordKeys', false);
  renderExtShortcuts();
}
function startRecording(id, name) {
  recording = { id, name, partial: [] };
  shortcutError = null;
  api.call('recordKeys', true);
  renderExtShortcuts();
}
async function chooseShortcut(id, name, key) {
  const r = await api.call('extShortcut', { id, name, key });
  shortcutError = r?.error ? { id, name, text: r.error } : null;
  renderExtShortcuts();
}
api.onKey?.((k) => {
  if (!recording) return;
  const { id, name } = recording;
  const plain = !k.meta && !k.control && !k.alt && !k.shift;
  if (k.key === 'Escape' && plain) { stopRecording(); return; }
  if ((k.key === 'Backspace' || k.key === 'Delete') && plain) { stopRecording(); chooseShortcut(id, name, ''); return; }
  const mods = [];
  if (IS_MAC ? k.meta : k.control) mods.push('Ctrl');
  if (IS_MAC && k.control) mods.push('MacCtrl');
  if (k.alt) mods.push('Alt');
  if (k.shift) mods.push('Shift');
  const c = k.code || '';
  const key = /^Key[A-Z]$/.test(c) ? c.slice(3) : /^Digit[0-9]$/.test(c) ? c.slice(5) : KEY_CODES[c] || null;
  if (!key) { recording.partial = mods; renderExtShortcuts(); return; } // only modifiers so far
  if (!/^Media/.test(key) && !mods.some((m) => m === 'Ctrl' || m === 'Alt' || m === 'MacCtrl')) {
    shortcutError = { id, name, text: IS_MAC ? 'Include ⌘, ⌃ or ⌥.' : 'Include Ctrl or Alt.' };
    recording.partial = [];
    renderExtShortcuts();
    return;
  }
  stopRecording();
  chooseShortcut(id, name, [...mods, key].join('+'));
});
window.addEventListener('blur', stopRecording);

function renderExtShortcuts() {
  const list = state.extShortcuts || [];
  $('extshortcuthint').textContent = list.length
    ? `Click a shortcut, then press the keys you want (with ${IS_MAC ? '⌘, ⌃ or ⌥' : 'Ctrl or Alt'}). Esc cancels; Backspace removes it.`
    : 'Extensions you add can offer keyboard shortcuts. They’ll appear here, and you can change them.';
  $('extshortcutlist').replaceChildren(...list.flatMap((ext) => {
    const head = document.createElement('div');
    head.className = 'hint';
    head.style.margin = '18px 4px 8px';
    head.textContent = ext.name;
    const box = document.createElement('div');
    box.className = 'group';
    box.append(...ext.commands.map((c) => {
      const r = document.createElement('div');
      r.className = 'row key';
      const label = document.createElement('div');
      label.className = 'label';
      label.textContent = c.description;
      const keys = document.createElement('div');
      keys.className = 'keys';
      const rec = recording && recording.id === ext.id && recording.name === c.name;
      const btn = document.createElement('button');
      btn.className = 'keybtn' + (rec ? ' recording' : c.label ? '' : ' unset');
      btn.textContent = rec ? (recording.partial.length ? `${keyText(recording.partial)}…` : 'Press keys…') : c.label || 'Not set';
      btn.setAttribute('aria-label', `${c.description}: ${c.label || 'no shortcut'}. Change`);
      btn.onclick = () => (rec ? stopRecording() : startRecording(ext.id, c.name));
      keys.append(btn);
      if (c.label && !rec) {
        const clear = document.createElement('button');
        clear.textContent = 'Remove';
        clear.setAttribute('aria-label', `Remove the shortcut for ${c.description}`);
        clear.onclick = () => chooseShortcut(ext.id, c.name, '');
        keys.append(clear);
      }
      r.append(label, keys);
      if (shortcutError && shortcutError.id === ext.id && shortcutError.name === c.name) {
        r.classList.add('haserror');
        const e = document.createElement('div');
        e.className = 'error';
        e.textContent = shortcutError.text;
        r.append(e);
      }
      return r;
    }));
    return [head, box];
  }));
  if (recording) $('extshortcutlist').querySelector('.keybtn.recording')?.focus();
}

// ---- Site permissions (location, camera, …): what you answered, per site ----
function renderSitePerms() {
  const sites = state.sitePerms || [];
  const list = $('permlist');
  if (!sites.length) {
    const r = document.createElement('div');
    r.className = 'row';
    const label = document.createElement('div');
    label.className = 'label';
    const small = document.createElement('small');
    small.textContent = state.private
      ? 'Sites ask before they use your location, camera, microphone or notifications. In a private window your answers are kept only until it closes.'
      : 'Sites ask before they use your location, camera, microphone or notifications. Your answers are remembered and listed here.';
    label.append(small);
    r.append(label);
    list.replaceChildren(r);
    return;
  }
  list.replaceChildren(...sites.flatMap((site) => site.perms.map((p) => {
    const r = document.createElement('div');
    r.className = 'pw';
    const label = document.createElement('div');
    label.className = 'label';
    const b = document.createElement('b');
    b.textContent = site.host;
    const small = document.createElement('small');
    small.textContent = p.name;
    label.append(b, small);
    const sel = document.createElement('select');
    sel.setAttribute('aria-label', `${p.name} for ${site.host}`);
    for (const [v, t] of [['allow', 'Allowed'], ['block', 'Blocked']]) {
      const o = document.createElement('option');
      o.value = v; o.textContent = t; o.selected = p.value === v;
      sel.append(o);
    }
    sel.onchange = () => api.call('sitePerm', { origin: site.origin, kind: p.kind, value: sel.value });
    const btn = document.createElement('button');
    btn.textContent = 'Forget';
    btn.title = 'Ask again next time';
    btn.setAttribute('aria-label', `Forget your answer for ${p.name} on ${site.host}`);
    btn.onclick = () => api.call('sitePerm', { origin: site.origin, kind: p.kind, value: null });
    r.append(label, sel, btn);
    return r;
  })));
}
$('adblock').onchange = () => api.call('set', { name: 'adblock', value: $('adblock').checked ? 'on' : 'off' });

// ---- Updates ----
const UPDATE_WHY = {
  dev: 'Updates are for the installed app (not one started with npm start).',
  package: 'Installed from a .deb package: update it with your system’s software updater, or use the AppImage for automatic updates.',
  private: 'Updates are managed from a normal window.',
  off: 'Automatic updates aren’t available here.',
};
function renderUpdates() {
  const u = state.update || { available: false, why: 'off' };
  const action = $('update-action');
  $('autoupdate-row').hidden = !u.available;
  if (!u.available) {
    $('update-status').textContent = 'Updates';
    $('update-detail').textContent = UPDATE_WHY[u.why] || UPDATE_WHY.off;
    action.hidden = true;
    return;
  }
  $('autoupdate').checked = !!u.auto;
  const [title, detail, button] = {
    idle: ['Updates', 'Eclipse checks for new versions every few hours.', 'Check for Updates'],
    checking: ['Checking for updates…', '', null],
    none: ['Eclipse is up to date', u.checked ? `Checked ${timeAgo(u.checked)}.` : '', 'Check Again'],
    available: [`Eclipse ${u.version} is available`, `You have ${u.current}.`, 'Download'],
    downloading: [`Downloading Eclipse ${u.version}…`, `${u.progress || 0}%`, null],
    ready: [`Eclipse ${u.version} is ready`, 'Restart to finish updating.', 'Restart to Update'],
    error: ['Couldn’t check for updates', u.error || '', 'Try Again'],
  }[u.status] || ['Updates', '', 'Check for Updates'];
  $('update-status').textContent = title;
  $('update-detail').textContent = detail;
  action.hidden = !button;
  if (button) action.textContent = button;
  action.className = u.status === 'ready' || u.status === 'available' ? 'primary' : '';
  action.onclick = () => api.call(u.status === 'ready' ? 'updateRestart' : u.status === 'available' ? 'updateDownload' : 'updateCheck');
}
$('autoupdate').onchange = () => api.call('set', { name: 'autoUpdate', value: $('autoupdate').checked ? 'on' : 'off' });

// ---- General ----
const DEFAULT_NOTES = {
  yes: 'Eclipse is your default browser. Links you click in other apps open here.',
  no: 'Make Eclipse the browser that opens links from other apps.',
  dev: 'Only the installed app can be your default browser (not one started with npm start).',
  installer: 'Install Eclipse with its installer to choose it as your default browser.',
  unknown: 'This computer doesn’t say which browser is the default.',
  mac: 'Confirm in the window that appeared.',
  win: 'In Settings, choose Eclipse for “Set default” (or for HTTP and HTTPS).',
};
async function renderDefaultBrowser(after) {
  const d = await api.call('defaultBrowser').catch(() => null);
  const note = !d ? 'unknown' : d.isDefault ? 'yes' : d.canSet ? (after || 'no') : d.why || 'unknown';
  $('default-note').textContent = DEFAULT_NOTES[note];
  $('makedefault').hidden = !d || d.isDefault || !d.canSet;
}
$('makedefault').onclick = async () => {
  $('makedefault').disabled = true;
  const r = await api.call('makeDefault').catch(() => null);
  $('makedefault').disabled = false;
  renderDefaultBrowser(r?.asked ? 'mac' : r?.opened ? 'win' : null);
};
// Check again when you come back from the system's dialog or Settings.
window.addEventListener('focus', () => renderDefaultBrowser());
renderDefaultBrowser();
$('toolbarhide').onchange = () => api.call('set', { name: 'toolbarHide', value: $('toolbarhide').checked ? 'on' : 'off' });
$('toolbar').onchange = () => api.call('set', { name: 'toolbar', value: $('toolbar').value });
$('engine').onchange = () => api.call('set', { name: 'searchEngine', value: $('engine').value });
$('home-newtab').onchange = () => { $('homeerr').hidden = true; api.call('set', { name: 'homePage', value: 'newtab' }); };
$('home-url').onchange = () => $('homeurl').focus();
async function saveHome() {
  let v = $('homeurl').value.trim();
  if (v && !/^[a-z]+:\/\//i.test(v)) v = `https://${v}`;
  const ok = v && await api.call('set', { name: 'homePage', value: v });
  $('homeerr').hidden = !!ok;
  if (ok) { $('home-url').checked = true; $('homeurl').value = v; }
}
$('homesave').onclick = saveHome;
$('homeurl').onkeydown = (e) => { if (e.key === 'Enter') saveHome(); };
$('homeurl').onfocus = () => { $('home-url').checked = true; };

// Start page: what shows under the search field. "Bookmarks" means the top-level ones.
const folderKey = (f) => JSON.stringify(f);
function renderStartPage() {
  $('startshows').value = state.startShows;
  const folder = state.startShows === 'folder';
  $('startfolderrow').hidden = !folder;
  if (!folder) return;
  const sel = $('startfolder');
  const opts = state.folders.map((f) => new Option(f.join(' › '), folderKey(f)));
  const cur = state.startFolder ? folderKey(state.startFolder) : '';
  // The chosen folder is gone (or none chosen yet): say so in the list.
  if (!state.folders.some((f) => folderKey(f) === cur)) opts.unshift(new Option(state.startFolder ? `${state.startFolder.join(' › ')} (empty)` : 'Choose a folder', cur));
  sel.replaceChildren(...opts);
  sel.value = cur;
  sel.disabled = !state.folders.length;
  $('startfolder-note').textContent = state.folders.length ? 'Its bookmarks show on the start page.'
    : 'You have no bookmark folders yet. Make one by moving a bookmark into a new folder in the library.';
}
$('startshows').onchange = async () => {
  const v = $('startshows').value;
  // Choosing "a folder" for the first time picks the first one.
  if (v === 'folder' && !state.startFolder && state.folders.length) await api.call('set', { name: 'startFolder', value: folderKey(state.folders[0]) });
  api.call('set', { name: 'startShows', value: v });
};
$('startfolder').onchange = () => { if ($('startfolder').value) api.call('set', { name: 'startFolder', value: $('startfolder').value }); };

// ---- Privacy ----
const checks = ['history', 'cookies', 'cache', 'downloads', 'permissions'];
function renderPrivacyNotes() {
  const partial = $('range').value !== 'all' && ($('c-cookies').checked || $('c-cache').checked);
  $('allnote').hidden = !partial;
  $('syncnote').hidden = !($('c-history').checked && state?.sync.on && state.sync.kinds.history);
  $('clear').disabled = !checks.some((c) => $(`c-${c}`).checked);
}
$('range').onchange = renderPrivacyNotes;
for (const c of checks) $(`c-${c}`).onchange = () => { $('clearstatus').textContent = ''; renderPrivacyNotes(); };
$('clear').onclick = async () => {
  const opts = { range: $('range').value };
  for (const c of checks) opts[c] = $(`c-${c}`).checked;
  $('clear').disabled = true;
  $('clearstatus').className = 'status';
  $('clearstatus').textContent = 'Clearing…';
  const r = await api.call('clear', opts).catch(() => null);
  $('clearstatus').className = r?.ok ? 'status ok' : 'status error';
  $('clearstatus').textContent = r?.ok ? 'Cleared.' : 'Something went wrong. Please try again.';
  renderPrivacyNotes();
};

// ---- Sync ----
function renderSync() {
  const s = state.sync;
  // Each profile has its own sync: say which one this is when there's more than one.
  const me = state.profiles.list.find((p) => p.id === state.profiles.current);
  const many = state.profiles.list.length > 1;
  $('h-sync').textContent = many && me ? `Sync for ${me.name}` : 'Sync';
  $('sync-profile-note').hidden = !many;
  $('sync-off').hidden = s.on || !!setup;
  $('sync-setup').hidden = s.on || !setup;
  $('sync-on').hidden = !s.on;
  if (!s.on && setup) {
    $('setup-folder').textContent = setup.folder;
    // Which sync in the folder this profile joins: the syncs already there, and a new one of its own.
    const choices = setup.groups.map((g) => ({
      value: g.dirName,
      text: `${g.label} — ${g.devices} device${g.devices === 1 ? '' : 's'}${g.usedBy ? ` (your ${g.usedBy} profile here)` : ''}`,
    }));
    if (!setup.groups.some((g) => g.dirName === setup.own)) choices.push({ value: setup.own, text: `New sync for this profile (“${setup.ownLabel}”)` });
    $('setup-grouprow').hidden = choices.length < 2;
    const sel = $('setup-group');
    if (sel.dataset.folder !== setup.folder) {
      sel.replaceChildren(...choices.map((c) => new Option(c.text, c.value)));
      sel.dataset.folder = setup.folder;
    }
    sel.value = setup.dirName;
    const group = setup.groups.find((g) => g.dirName === setup.dirName);
    setup.existing = !!group;
    if (!setup.busy && !setup.error && group?.problem) setup.error = PROBLEMS[group.problem];
    $('setup-join-text').hidden = !setup.existing;
    $('setup-new-text').hidden = setup.existing;
    $('pass2').hidden = setup.existing;
    $('pass1').autocomplete = setup.existing ? 'current-password' : 'new-password';
    $('setup-go').textContent = setup.existing ? 'Join' : 'Start syncing';
    $('setup-error').hidden = !setup.error;
    $('setup-error').textContent = setup.error || '';
    for (const id of ['setup-go', 'setup-change', 'setup-cancel', 'pass1', 'pass2', 'setup-group']) $(id).disabled = !!setup.busy;
    $('setup-status').textContent = setup.busy ? 'Setting up… this takes a moment.' : '';
  }
  if (!s.on && !setup && cloudPlaces === null) findCloudPlaces();
  if (s.on) {
    setup = null;
    $('sync-folder').textContent = s.folder;
    $('sync-group').textContent = s.dirName;
    $('sync-status').textContent = s.busy ? 'Syncing…' : s.error ? 'Sync isn’t working' : `Synced ${timeAgo(s.last)}`;
    $('sync-status').className = s.error && !s.busy ? 'error' : '';
    $('sync-detail').textContent = s.error || 'Checks for changes every minute, and whenever you come back to the browser.';
    $('syncnow').disabled = s.busy;
    for (const k of SYNC_KINDS) $(`k-${k}`).checked = !!s.kinds[k];
    const row = (name, detail, when) => {
      const r = document.createElement('div');
      r.className = 'row device';
      const b = document.createElement('b');
      b.textContent = name;
      const d = document.createElement('small');
      d.className = 'hint';
      d.style.margin = '0';
      d.textContent = detail;
      const w = document.createElement('span');
      w.className = 'when';
      w.textContent = when;
      r.append(b, d, w);
      return r;
    };
    $('devices').replaceChildren(
      row(s.device.name, [`${s.device.platform} · this device`, countsText(s.counts, s.kinds)].filter(Boolean).join(' · '), s.wrote ? `saved ${timeAgo(s.wrote)}` : ''),
      ...s.devices.map((d) => row(d.name, [d.platform, countsText(d.counts, s.kinds)].filter(Boolean).join(' · '), `updated ${timeAgo(d.updated)}`)),
    );
    if (!s.devices.length) {
      const r = row('No other devices yet', 'Set up sync with the same folder and passphrase on your other devices.', '');
      r.querySelector('b').style.fontWeight = '400';
      $('devices').append(r);
    }
    $('unreadable').hidden = !s.unreadable;
    $('unreadable').textContent = s.unreadable
      ? `Couldn’t read the data from ${s.unreadable} device${s.unreadable === 1 ? '' : 's'}. ${s.unreadable === 1 ? 'It' : 'They'} may still be saving, or use a different passphrase.`
      : '';
  }
}

// One button for each cloud folder found on this computer (Google Drive first), then "Choose a folder…".
let cloudPlaces = null;
async function findCloudPlaces() {
  cloudPlaces = await api.call('syncPlaces').catch(() => []) || [];
  const buttons = cloudPlaces.map((place, i) => {
    const b = document.createElement('button');
    b.className = i === 0 ? 'primary' : '';
    b.textContent = `Use ${place.name}`;
    b.title = place.folder;
    b.onclick = () => chooseFolder(place.folder);
    return b;
  });
  $('setup').textContent = buttons.length ? 'Choose a folder…' : 'Set up sync…';
  $('setup').className = buttons.length ? '' : 'primary';
  $('cloudplaces').replaceChildren(...buttons, $('setup'));
}

const PROBLEMS = {
  unsupported: 'This sync was set up by a newer version of the browser. Update the browser, or choose another.',
  unreadable: 'This sync’s data can’t be read. It may still be downloading. Try again in a moment.',
};
// The sync this profile joins in a folder: its own if it's there; else one no other profile here
// uses (likely this profile on your other computer, under another name); else a new one.
function defaultGroup(r) {
  if (r.groups.some((g) => g.dirName === r.own)) return r.own;
  const free = r.groups.filter((g) => !g.usedBy);
  return free.length === 1 ? free[0].dirName : r.own;
}
async function chooseFolder(place) {
  $('places-error').hidden = true;
  const r = await api.call(typeof place === 'string' ? 'syncUse' : 'syncChoose', place);
  if (!r) return;
  if (r.error) { $('places-error').textContent = r.error; $('places-error').hidden = false; return; }
  setup = { ...r, dirName: defaultGroup(r), error: null };
  $('pass1').value = '';
  $('pass2').value = '';
  renderSync();
  $('pass1').focus();
}
$('setup').onclick = () => chooseFolder();
$('setup-change').onclick = () => chooseFolder();
$('setup-cancel').onclick = () => { setup = null; renderSync(); };
$('setup-group').onchange = () => { setup.dirName = $('setup-group').value; setup.error = null; $('pass2').value = ''; renderSync(); };
async function startSync() {
  if (!setup || setup.busy) return;
  const p = $('pass1').value;
  if (p.length < 8) { setup.error = 'Use a passphrase of at least 8 characters.'; renderSync(); return; }
  if (!setup.existing && p !== $('pass2').value) { setup.error = 'The two passphrases don’t match.'; renderSync(); return; }
  setup.busy = true;
  setup.error = null;
  renderSync();
  const r = await api.call('syncStart', { folder: setup.folder, passphrase: p, dirName: setup.dirName }).catch((e) => ({ error: e.message }));
  if (r?.ok) { $('pass1').value = ''; $('pass2').value = ''; setup = null; state = await api.call('get'); render(); return; }
  setup.busy = false;
  setup.error = r?.error || 'Couldn’t set up sync.';
  renderSync();
}
$('setup-go').onclick = startSync;
$('pass1').onkeydown = $('pass2').onkeydown = (e) => { if (e.key === 'Enter') startSync(); };
$('syncnow').onclick = () => api.call('syncNow');
$('showfolder').onclick = () => api.call('openFolder');
for (const k of SYNC_KINDS) {
  $(`k-${k}`).onchange = () => api.call('syncKinds', { [k]: $(`k-${k}`).checked });
}
$('syncoff').onclick = () => { $('offconfirm').hidden = false; $('syncoff').hidden = true; $('offno').focus(); };
$('offno').onclick = () => { $('offconfirm').hidden = true; $('syncoff').hidden = false; };
$('offyes').onclick = async () => { $('offconfirm').hidden = true; $('syncoff').hidden = false; await api.call('syncOff'); };

// ---- Bookmarks: import ----
async function findImportSources() {
  const sources = await api.call('importFind') || [];
  const sel = $('import-source');
  if (sources.length) {
    sel.replaceChildren(...sources.map((s) => new Option(`${s.name} (${s.count.toLocaleString()} bookmark${s.count === 1 ? '' : 's'})`, s.id)));
  } else sel.replaceChildren();
  sel.hidden = $('import-go').hidden = !sources.length;
  sel.disabled = $('import-go').disabled = !sources.length;
  $('import-none').hidden = !!sources.length;
}
function showImportResult(r) {
  if (!r) return; // the file dialog was cancelled
  $('import-error').hidden = !r.error;
  $('import-error').textContent = r.error || '';
  $('import-status').hidden = !!r.error;
  if (r.error) return;
  const n = (k) => `${k.toLocaleString()} bookmark${k === 1 ? '' : 's'}`;
  const moved = r.moved || 0;
  const parts = [];
  if (r.added) parts.push(`Imported ${n(r.added)} from ${r.from}.`);
  if (moved) parts.push(`${r.added ? '' : `From ${r.from}: `}${n(moved)} you already had ${moved === 1 ? 'was' : 'were'} put in ${moved === 1 ? 'its folder' : 'their folders'}.`);
  if (r.skipped && (r.added || moved)) parts.push(`${n(r.skipped)} you already had ${r.skipped === 1 ? 'was' : 'were'} skipped.`);
  $('import-status').className = r.added || moved ? 'status ok' : 'status';
  $('import-status').textContent = parts.length ? parts.join(' ') : `You already have all ${n(r.skipped)} from ${r.from}.`;
}
async function runImport(action, arg) {
  const buttons = [$('import-go'), $('import-file')];
  const was = buttons.map((b) => b.disabled);
  buttons.forEach((b) => { b.disabled = true; });
  try { showImportResult(await api.call(action, arg)); } finally { buttons.forEach((b, i) => { b.disabled = was[i]; }); }
}
$('import-go').onclick = () => runImport('importFrom', $('import-source').value);
$('import-file').onclick = () => runImport('importFile');
findImportSources();

// ---- Profiles ----
let renaming = null; // the id of the profile being renamed
function profileError(text) {
  $('profile-error').textContent = text || '';
  $('profile-error').hidden = !text;
}
function renderProfiles() {
  const ps = state.profiles;
  const many = ps.list.length > 1;
  const kept = renaming && document.getElementById('renameinput');
  const keptValue = kept ? kept.value : null;
  const hadFocus = kept && document.activeElement === kept;
  $('profilelist').replaceChildren(...ps.list.map((p) => {
    const row = document.createElement('div');
    row.className = 'row';
    const swatch = document.createElement('button');
    swatch.className = 'swatch';
    swatch.style.setProperty('--c', p.color);
    swatch.title = 'Change color';
    swatch.setAttribute('aria-label', `Change the color of ${p.name}`);
    swatch.onclick = () => {
      const next = ps.colors[(ps.colors.indexOf(p.color) + 1) % ps.colors.length];
      api.call('profileColor', { id: p.id, color: next });
    };
    row.append(swatch);
    if (renaming === p.id) {
      const box = document.createElement('div');
      box.className = 'rename';
      const input = document.createElement('input');
      input.type = 'text';
      input.id = 'renameinput';
      input.maxLength = 40;
      input.value = keptValue ?? p.name;
      input.setAttribute('aria-label', `New name for ${p.name}`);
      const save = async () => {
        const r = await api.call('profileRename', { id: p.id, name: input.value });
        if (r?.error) { profileError(r.error); return; }
        profileError('');
        renaming = null;
        render();
      };
      const cancel = () => { renaming = null; profileError(''); render(); };
      input.onkeydown = (e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') cancel(); };
      const ok = document.createElement('button'); ok.className = 'primary'; ok.textContent = 'Save'; ok.onclick = save;
      const no = document.createElement('button'); no.textContent = 'Cancel'; no.onclick = cancel;
      box.append(input, ok, no);
      row.append(box);
      if (!kept || hadFocus) requestAnimationFrame(() => { input.focus(); if (!kept) input.select(); });
      return row;
    }
    const label = document.createElement('div');
    label.className = 'label';
    const b = document.createElement('b');
    b.textContent = p.name;
    if (p.id === ps.current && many) {
      const tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = 'This window'; b.append(tag);
    }
    label.append(b);
    const notes = [];
    if (p.id !== ps.current && p.open) notes.push('Open in another window');
    if (many) notes.push(p.sync ? `Syncs through ${p.sync.place}${p.sync.group !== p.name ? ` as “${p.sync.group}”` : ''}` : 'Not syncing');
    if (notes.length) { const small = document.createElement('small'); small.textContent = notes.join(' · '); label.append(small); }
    row.append(label);
    const button = (text, onclick, cls) => {
      const el = document.createElement('button'); el.textContent = text; el.onclick = onclick; if (cls) el.className = cls; return el;
    };
    if (p.id !== ps.current) row.append(button('Open', () => api.call('profileOpen', p.id)));
    row.append(button('Rename', () => { renaming = p.id; profileError(''); render(); }));
    if (!p.first && p.id !== ps.current) {
      row.append(button('Remove…', async () => {
        const r = await api.call('profileRemove', p.id);
        profileError(r?.error || '');
      }, 'danger'));
    }
    return row;
  }));
}
async function addProfile() {
  const r = await api.call('profileAdd', { name: $('newprofile').value });
  if (r?.error) { profileError(r.error); return; }
  profileError('');
  $('newprofile').value = '';
}
$('addprofile').onclick = addProfile;
$('newprofile').onkeydown = (e) => { if (e.key === 'Enter') addProfile(); };

// ---- Passwords ----
const shown = new Map(); // `${origin} ${username}` -> password, while shown
function renderPasswords() {
  const p = state.passwords || { items: [], never: [] };
  $('savepw').checked = state.savePasswords === 'on';
  $('pw-count').textContent = p.items.length ? `Saved passwords (${p.items.length.toLocaleString()})` : 'Saved passwords';
  $('pw-searchrow').hidden = p.items.length < 8;
  const q = $('pw-search').value.trim().toLowerCase();
  const items = p.items.filter((it) => !q || it.host.toLowerCase().includes(q) || it.username.toLowerCase().includes(q));
  const button = (text, onclick, cls) => { const b = document.createElement('button'); b.textContent = text; b.onclick = onclick; if (cls) b.className = cls; return b; };
  $('pwlist').replaceChildren(...(items.length ? items.map((it) => {
    const key = `${it.origin} ${it.username}`;
    const r = document.createElement('div');
    r.className = 'pw';
    const label = document.createElement('div');
    label.className = 'label';
    const b = document.createElement('b');
    b.textContent = it.host;
    b.title = it.origin;
    const small = document.createElement('small');
    small.textContent = it.username || '(no user name)';
    label.append(b, small);
    const secret = document.createElement('span');
    secret.className = 'secret';
    secret.textContent = shown.has(key) ? shown.get(key) : '••••••••';
    const show = button(shown.has(key) ? 'Hide' : 'Show', async () => {
      if (shown.has(key)) shown.delete(key);
      else { const pw = await api.call('passwordShow', it); if (pw != null) shown.set(key, pw); }
      renderPasswords();
    });
    show.setAttribute('aria-label', `${shown.has(key) ? 'Hide' : 'Show'} password for ${it.host}`);
    const copy = button('Copy', async (e) => {
      const ok = await api.call('passwordCopy', it);
      e.target.textContent = ok ? 'Copied' : 'Copy';
      setTimeout(() => { e.target.textContent = 'Copy'; }, 1500);
    });
    copy.setAttribute('aria-label', `Copy password for ${it.host}`);
    const del = button('Delete', async (e) => {
      if (e.target.dataset.sure !== '1') { e.target.dataset.sure = '1'; e.target.textContent = 'Delete?'; return; }
      shown.delete(key);
      await api.call('passwordDelete', it);
    }, 'danger');
    del.setAttribute('aria-label', `Delete password for ${it.host}`);
    r.append(label, secret, show, copy, del);
    return r;
  }) : [(() => {
    const r = document.createElement('div');
    r.className = 'pw';
    r.innerHTML = '<div class="label"><small></small></div>';
    r.querySelector('small').textContent = q ? 'No saved passwords match.' : 'No saved passwords yet.';
    return r;
  })()]));
  $('neverblock').hidden = !p.never.length;
  $('neverlist').replaceChildren(...p.never.map((n) => {
    const r = document.createElement('div');
    r.className = 'pw';
    const label = document.createElement('div');
    label.className = 'label';
    const b = document.createElement('b');
    b.textContent = n.host;
    label.append(b);
    r.append(label, button('Remove', () => api.call('passwordNeverRemove', n.origin)));
    return r;
  }));
}
$('savepw').onchange = () => api.call('set', { name: 'savePasswords', value: $('savepw').checked ? 'on' : 'off' });
$('pw-search').oninput = () => renderPasswords();

// ---- Sections (main.js calls showSection when it opens Settings at one) ----
window.showSection = (id) => {
  const sec = document.getElementById(id);
  if (!sec || sec.tagName !== 'SECTION') return;
  sec.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  sec.classList.add('flash');
  setTimeout(() => sec.classList.remove('flash'), 1200);
  if (id === 'profiles') $('newprofile').focus({ preventScroll: true });
};

api.onState((s) => { state = s; render(); });
api.call('get').then((s) => {
  state = s;
  render();
  if (location.hash) showSection(location.hash.slice(1));
});
setInterval(() => { if (state?.sync.on) renderSync(); }, 30000); // keep "x minutes ago" current
