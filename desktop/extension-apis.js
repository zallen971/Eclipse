// The main-process half of extension-apis.preload.js: Chrome extension APIs that Electron and
// electron-chrome-extensions don't have. main.js owns the tabs, the window and the side panel's
// views; it passes them in as `host`. Everything here acts only for the extension that asked
// (checked from the page or service worker the call came from), with that extension's permissions.
const { ipcMain, BrowserWindow, nativeImage } = require('electron');
const crypto = require('crypto');

const IS_MAC = process.platform === 'darwin';
const PLATFORM = { darwin: 'mac', win32: 'windows', linux: 'linux' }[process.platform] || 'default';
const GROUP_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];

// ---- Chrome match patterns ("https://*.example.com/*", "<all_urls>") ----
const escapeRe = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
function matchesPattern(pattern, url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  const scheme = u.protocol.slice(0, -1);
  if (pattern === '<all_urls>') return ['http', 'https', 'ws', 'wss', 'ftp', 'file'].includes(scheme);
  const m = /^(\*|[a-z-]+):\/\/([^/]*)(\/.*)$/.exec(String(pattern));
  if (!m) return false;
  if (m[1] === '*' ? !['http', 'https'].includes(scheme) : m[1] !== scheme) return false;
  const host = m[2];
  const actual = host.includes(':') ? u.host : u.hostname;
  if (host && host !== '*') {
    if (host.startsWith('*.')) {
      const base = host.slice(2);
      if (actual !== base && !actual.endsWith(`.${base}`)) return false;
    } else if (actual !== host) return false;
  }
  return new RegExp(`^${m[3].split('*').map(escapeRe).join('.*')}$`).test(u.pathname + u.search);
}
const hostPatterns = (m) => [...(m.host_permissions || []), ...(m.permissions || []).filter((p) => p === '<all_urls>' || /:\/\//.test(p))];
const mayAccess = (m, url) => hostPatterns(m).some((p) => matchesPattern(p, url));

// ---- Keyboard shortcuts, in Chrome's form: "Ctrl+Shift+Y" (Ctrl is Command on a Mac; MacCtrl is
// the Mac's Control key). Electron's form ("CmdOrCtrl+Shift+Y") is used for the menu. ----
const KEY_NAMES = { Comma: ',', Period: '.', Space: 'Space', Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Up: 'Up', Down: 'Down', Left: 'Left', Right: 'Right', MediaNextTrack: 'MediaNextTrack', MediaPlayPause: 'MediaPlayPause', MediaPrevTrack: 'MediaPreviousTrack', MediaStop: 'MediaStop' };
function toAccelerator(key) {
  const parts = String(key || '').split('+').map((s) => s.trim()).filter(Boolean);
  if (parts.length < 1) return null;
  const k = parts.pop();
  const mods = [];
  for (const p of parts) {
    const lower = p.toLowerCase();
    if (lower === 'ctrl' || lower === 'command') mods.push(IS_MAC ? 'Cmd' : 'Ctrl');
    else if (lower === 'macctrl') { if (!IS_MAC) return null; mods.push('Ctrl'); } else if (lower === 'alt') mods.push('Alt');
    else if (lower === 'shift') mods.push('Shift');
    else return null; // e.g. Search (Chromebooks)
  }
  let keyName;
  if (/^[A-Za-z]$/.test(k)) keyName = k.toUpperCase();
  else if (/^[0-9]$/.test(k)) keyName = k;
  else if (KEY_NAMES[k]) keyName = KEY_NAMES[k];
  else return null;
  const media = /^Media/.test(k);
  if (!media && !mods.some((x) => x === 'Ctrl' || x === 'Cmd' || x === 'Alt')) return null; // Chrome needs Ctrl or Alt
  return [...new Set(mods), keyName].join('+');
}
// The same key combination written the same way, to compare.
function normAccelerator(accel) {
  const order = ['Ctrl', 'Alt', 'Shift', 'Cmd'];
  const parts = String(accel || '').split(/\+(?!$)/);
  const key = parts.pop();
  const mods = new Set(parts.map((p) => {
    const l = p.toLowerCase();
    if (l === 'cmdorctrl' || l === 'commandorcontrol') return IS_MAC ? 'Cmd' : 'Ctrl';
    if (l === 'cmd' || l === 'command' || l === 'super' || l === 'meta') return 'Cmd';
    if (l === 'ctrl' || l === 'control') return 'Ctrl';
    if (l === 'alt' || l === 'option') return 'Alt';
    if (l === 'shift') return 'Shift';
    return p;
  }));
  return [...order.filter((m) => mods.has(m)), String(key).length === 1 ? key.toUpperCase() : key].join('+');
}
function suggestedKey(cmd) {
  const s = cmd?.suggested_key;
  if (!s) return '';
  if (typeof s === 'string') return s;
  return s[PLATFORM] || s.default || '';
}

function createExtensionApis({ session, extensions, host }) {
  const sessionExtensions = session.extensions || session;
  const router = extensions.ctx.router;
  const getExtension = (id) => sessionExtensions.getExtension(id);
  const tabDetails = (wc) => { try { return extensions.api.tabs.createTabDetails(wc); } catch { return undefined; } };
  const extUrl = (id, p) => `chrome-extension://${id}/${String(p).replace(/^\//, '')}`;
  const send = (id, name, ...args) => router.sendEvent(id, name, ...args);
  const broadcast = (name, ...args) => router.broadcastEvent(name, ...args);

  // ---- Tab groups ----
  const groups = new Map(); // groupId -> { id, title, color, collapsed, windowId }
  const tabGroup = new Map(); // tabId -> groupId
  let nextGroup = 1;
  const groupOf = (tabId) => tabGroup.get(tabId) ?? -1;
  const groupInfo = (tabId) => { const g = groups.get(groupOf(tabId)); return g ? { id: g.id, color: g.color, title: g.title } : null; };
  const groupDetails = (g) => ({ id: g.id, title: g.title, color: g.color, collapsed: g.collapsed, windowId: host.windowId() });
  function tabsChangedGroup(tabIds) {
    for (const id of tabIds) {
      const wc = host.tabWebContents(id);
      if (wc) broadcast('tabs.onUpdated', id, { groupId: groupOf(id) }, tabDetails(wc));
    }
    host.groupsChanged();
  }
  function ungroupTabs(tabIds, { quiet = false } = {}) {
    const touched = new Set();
    for (const id of tabIds) {
      const g = tabGroup.get(id);
      if (g == null) continue;
      tabGroup.delete(id);
      touched.add(g);
    }
    for (const g of touched) {
      if (![...tabGroup.values()].includes(g)) {
        const group = groups.get(g);
        groups.delete(g);
        if (group) broadcast('tabGroups.onRemoved', groupDetails(group));
      }
    }
    if (!quiet) tabsChangedGroup(tabIds);
  }
  function watchTab(id) {
    const wc = host.tabWebContents(id);
    if (!wc || wc.__eclipseGroupWatch) return;
    wc.__eclipseGroupWatch = true;
    wc.once('destroyed', () => { ungroupTabs([id], { quiet: true }); host.groupsChanged(); });
  }

  // ---- Side panels ----
  const panelState = new Map(); // extensionId -> { global: { path, enabled }, tabs: Map(tabId -> { path, enabled }), openOnAction }
  function panelsOf(id) {
    if (!panelState.has(id)) {
      const m = getExtension(id)?.manifest || {};
      panelState.set(id, { global: { path: m.side_panel?.default_path || '', enabled: true }, tabs: new Map(), openOnAction: false });
    }
    return panelState.get(id);
  }
  function panelOptions(id, tabId) {
    const st = panelsOf(id);
    const t = tabId != null ? st.tabs.get(tabId) : null;
    return t ? { path: t.path || st.global.path, enabled: t.enabled !== false, tabSpecific: true } : { ...st.global, tabSpecific: false };
  }
  const openPanelFor = (id, tabId) => host.panels().find((p) => p.extensionId === id && (tabId == null ? p.tabId == null : p.tabId === tabId));
  function openPanel(id, tabId) {
    const o = panelOptions(id, tabId);
    if (!o.path || !o.enabled) return false;
    host.openPanel({ extensionId: id, tabId: o.tabSpecific ? tabId : null, url: extUrl(id, o.path) });
    send(id, 'sidePanel.onOpened', { path: o.path, windowId: host.windowId(), ...(o.tabSpecific ? { tabId } : {}) });
    return true;
  }
  // The toolbar button or a shortcut: open the panel for the current tab, or close it.
  function togglePanel(id) {
    const tabId = host.activeTabId();
    const shown = host.panels().find((p) => p.extensionId === id && p.visible);
    if (shown) { host.closePanel({ extensionId: id, tabId: shown.tabId }); return true; }
    return openPanel(id, tabId);
  }
  // main.js tells us when a panel goes away, whoever closed it.
  function panelClosed({ extensionId, tabId, url }) {
    let p = '';
    try { p = new URL(url).pathname.replace(/^\//, ''); } catch {}
    send(extensionId, 'sidePanel.onClosed', { path: p, windowId: host.windowId(), ...(tabId != null ? { tabId } : {}) });
  }
  // The toolbar button opens the side panel when the extension asked for that (setPanelBehavior).
  const activateClick = extensions.api.browserAction.activateClick.bind(extensions.api.browserAction);
  extensions.api.browserAction.activateClick = (details) => {
    const id = details?.extensionId;
    if (id && panelsOf(id).openOnAction && panelOptions(id, host.activeTabId()).path) { togglePanel(id); return; }
    return activateClick(details);
  };

  // ---- Debugger ----
  const targetIds = new WeakMap(); // webContents -> target id
  const targetId = (wc) => { if (!targetIds.has(wc)) targetIds.set(wc, crypto.randomBytes(16).toString('hex').toUpperCase()); return targetIds.get(wc); };
  const attached = new Map(); // `${extensionId}|${wcId}` -> { wc, source, off }
  function debugTargets(id) {
    const list = [];
    for (const tabId of host.tabIds()) {
      const wc = host.tabWebContents(tabId);
      if (!wc || wc.isDestroyed()) continue;
      list.push({ type: 'page', id: targetId(wc), tabId, url: wc.getURL(), title: wc.getTitle(), attached: wc.debugger.isAttached() });
    }
    for (const p of host.panels()) {
      if (p.extensionId !== id || p.wc.isDestroyed()) continue; // its own panels only
      list.push({ type: 'page', id: targetId(p.wc), extensionId: id, url: p.wc.getURL(), title: p.wc.getTitle(), attached: p.wc.debugger.isAttached() });
    }
    return list;
  }
  function debugTarget(id, target = {}) {
    if (target.tabId != null) {
      const wc = host.tabWebContents(Number(target.tabId));
      if (!wc) throw new Error(`No tab with given id ${target.tabId}.`);
      return { wc, source: { tabId: Number(target.tabId) }, kind: 'tab' };
    }
    if (target.targetId) {
      for (const tabId of host.tabIds()) {
        const wc = host.tabWebContents(tabId);
        if (wc && targetId(wc) === target.targetId) return { wc, source: { targetId: target.targetId }, kind: 'tab', tabId };
      }
      const p = host.panels().find((x) => x.extensionId === id && !x.wc.isDestroyed() && targetId(x.wc) === target.targetId);
      if (p) return { wc: p.wc, source: { targetId: target.targetId }, kind: 'panel' };
      throw new Error(`No target with given id ${target.targetId}.`);
    }
    throw new Error('Either tab id or extension id must be specified.');
  }
  function detachAll(id) {
    for (const [key, a] of attached) {
      if (!key.startsWith(`${id}|`)) continue;
      a.off();
      attached.delete(key);
      try { if (!a.wc.isDestroyed()) a.wc.debugger.detach(); } catch {}
    }
  }

  // ---- Sign-in windows (identity.launchWebAuthFlow) ----
  function launchWebAuthFlow(id, details = {}) {
    const start = String(details.url || '');
    if (!/^https?:\/\//.test(start)) return Promise.reject(new Error('Authorization page could not be loaded.'));
    const prefix = `https://${id}.chromiumapp.org/`;
    const interactive = !!details.interactive;
    const abortOnLoad = details.abortOnLoadForNonInteractive !== false;
    const waitMs = Math.max(0, Number(details.timeoutMsForNonInteractive) || 0);
    return new Promise((resolve, reject) => {
      let done = false;
      let shown = false;
      let timer = null; // gives up on a page that never finishes
      let waitTimer = null; // non-interactive: how long a loaded page may take to redirect
      const parent = host.window();
      const w = new BrowserWindow({
        show: false, width: 520, height: 680, title: 'Sign in',
        ...(parent && !parent.isDestroyed() ? { parent } : {}),
        autoHideMenuBar: true,
        webPreferences: { session, contextIsolation: true, sandbox: true, nodeIntegration: false },
      });
      const finish = (err, url) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearTimeout(waitTimer);
        if (!w.isDestroyed()) w.destroy();
        if (err) reject(new Error(err)); else resolve(url);
      };
      const check = (event, url) => {
        if (String(url).startsWith(prefix)) { event?.preventDefault?.(); finish(null, String(url)); return true; }
        return false;
      };
      const wc = w.webContents;
      wc.on('will-redirect', (e) => check(e, e.url));
      wc.on('will-navigate', (e) => check(e, e.url));
      wc.on('did-start-navigation', (e) => { if (e.isMainFrame) check(null, e.url); });
      wc.setWindowOpenHandler(() => ({ action: 'deny' }));
      wc.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
        if (!isMainFrame || code === -3 || String(url).startsWith(prefix)) return;
        finish('Authorization page could not be loaded.');
      });
      wc.on('did-finish-load', () => {
        if (done) return;
        if (interactive) { if (!shown) { shown = true; w.show(); } return; }
        // Not allowed to ask: the page needed you, so it's over (now, or after the wait asked for).
        if (abortOnLoad) finish('User interaction required.');
        else if (!waitTimer) waitTimer = setTimeout(() => finish('User interaction required.'), waitMs || 1000);
      });
      w.on('closed', () => finish('The user did not approve access.'));
      if (!interactive) timer = setTimeout(() => finish('Authorization page load timed out.'), 60000);
      wc.loadURL(start).catch(() => {});
    });
  }

  // ---- Messages from websites (externally_connectable) ----
  const pendingReplies = new Map(); // requestId -> { resolve, expected, declined, timer }
  const externalIds = (url) => sessionExtensions.getAllExtensions()
    .filter((e) => (e.manifest.externally_connectable?.matches || []).some((p) => matchesPattern(p, url)))
    .map((e) => e.id);
  ipcMain.on('eclipse-crx-external-ids', (event) => {
    let ids = [];
    try { if (event.sender.session === session) ids = externalIds(event.senderFrame?.url || ''); } catch {}
    event.returnValue = JSON.stringify(ids);
  });
  ipcMain.handle('eclipse-crx-external', async (event, extensionId, message) => {
    const frame = event.senderFrame;
    const url = frame?.url || '';
    if (event.sender.session !== session || !frame) return { error: 'Could not establish connection. Receiving end does not exist.' };
    const ext = getExtension(String(extensionId));
    if (!ext || !(ext.manifest.externally_connectable?.matches || []).some((p) => matchesPattern(p, url))) {
      return { error: 'Could not establish connection. Receiving end does not exist.' };
    }
    const listeners = (router.listeners.get('runtime.onMessageExternal') || []).filter((l) => l.extensionId === ext.id);
    if (!listeners.length) return { error: 'Could not establish connection. Receiving end does not exist.' };
    const wc = event.sender;
    const isTab = host.tabIds().includes(wc.id);
    // As in Chrome: a frame in a tab has the tab; one in an extension's side panel has none.
    const frameId = frame.parent ? (frame.frameTreeNodeId || frame.routingId || 1) : 0;
    const sender = { url, origin: new URL(url).origin, frameId, documentLifecycle: 'active', ...(isTab ? { tab: tabDetails(wc) } : {}) };
    const requestId = crypto.randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => { pendingReplies.delete(requestId); resolve({ noResponse: true }); }, 5 * 60 * 1000);
      pendingReplies.set(requestId, { resolve, expected: listeners.length, declined: 0, timer, extensionId: ext.id });
      send(ext.id, 'runtime.onMessageExternal', requestId, message, sender);
    });
  });
  function reply(id, requestId, answered, value) {
    const p = pendingReplies.get(requestId);
    if (!p || p.extensionId !== id) return;
    if (answered) {
      pendingReplies.delete(requestId);
      clearTimeout(p.timer);
      if (value && typeof value === 'object' && typeof value.__error === 'string') p.resolve({ error: value.__error });
      else p.resolve({ value });
    } else if (++p.declined >= p.expected) {
      pendingReplies.delete(requestId);
      clearTimeout(p.timer);
      p.resolve({ noResponse: true });
    }
  }

  // ---- The calls ----
  const needs = { tabGroups: 'tabGroups', sidePanel: 'sidePanel', debugger: 'debugger', identity: 'identity' };
  const contextIds = new WeakMap();
  const contextId = (wc) => { if (!contextIds.has(wc)) contextIds.set(wc, crypto.randomUUID()); return contextIds.get(wc); };

  const handlers = {
    // Tab groups
    'tabs.group': (ext, options = {}) => {
      const ids = [].concat(options.tabIds ?? []).map(Number);
      if (!ids.length) throw new Error('No tabs specified.');
      for (const id of ids) if (!host.tabWebContents(id)) throw new Error(`No tab with id: ${id}.`);
      let gid = options.groupId;
      if (gid != null) {
        if (!groups.has(gid)) throw new Error(`No group with id: ${gid}.`);
      } else {
        gid = nextGroup++;
        const g = { id: gid, title: '', color: GROUP_COLORS[(gid - 1) % GROUP_COLORS.length], collapsed: false };
        groups.set(gid, g);
        broadcast('tabGroups.onCreated', groupDetails(g));
      }
      const old = ids.filter((id) => tabGroup.has(id) && tabGroup.get(id) !== gid);
      if (old.length) ungroupTabs(old, { quiet: true });
      for (const id of ids) { tabGroup.set(id, gid); watchTab(id); }
      tabsChangedGroup(ids);
      return gid;
    },
    'tabs.ungroup': (ext, tabIds) => { ungroupTabs([].concat(tabIds ?? []).map(Number)); },
    'tabGroups.get': (ext, gid) => {
      const g = groups.get(gid);
      if (!g) throw new Error(`No group with id: ${gid}.`);
      return groupDetails(g);
    },
    'tabGroups.query': (ext, q = {}) => [...groups.values()].filter((g) => (q.collapsed == null || g.collapsed === q.collapsed)
      && (q.color == null || g.color === q.color)
      && (q.title == null || new RegExp(`^${String(q.title).split('*').map(escapeRe).join('.*')}$`).test(g.title))
      && (q.windowId == null || q.windowId === -2 || q.windowId === host.windowId())).map(groupDetails),
    'tabGroups.update': (ext, gid, props = {}) => {
      const g = groups.get(gid);
      if (!g) throw new Error(`No group with id: ${gid}.`);
      if (props.title != null) g.title = String(props.title);
      if (props.color != null) { if (!GROUP_COLORS.includes(props.color)) throw new Error(`Invalid color: ${props.color}`); g.color = props.color; }
      if (props.collapsed != null) g.collapsed = !!props.collapsed;
      broadcast('tabGroups.onUpdated', groupDetails(g));
      host.groupsChanged();
      return groupDetails(g);
    },
    'tabGroups.move': (ext, gid, props = {}) => {
      const g = groups.get(gid);
      if (!g) throw new Error(`No group with id: ${gid}.`);
      const ids = host.tabIds().filter((id) => tabGroup.get(id) === gid);
      let index = Number(props.index);
      if (!Number.isFinite(index) || index < 0) index = host.tabIds().length - 1;
      ids.forEach((id, i) => host.moveTab(id, index + i));
      broadcast('tabGroups.onMoved', groupDetails(g));
      return groupDetails(g);
    },

    // Other tab calls the library lacks
    'tabs.discard': (ext, tabId) => {
      const wc = host.tabWebContents(tabId ?? host.activeTabId());
      if (!wc) throw new Error(`No tab with id: ${tabId}.`);
      return tabDetails(wc); // tabs aren't unloaded here; the tab stays as it is
    },
    'tabs.move': (ext, tabIds, props = {}) => {
      const ids = [].concat(tabIds ?? []).map(Number);
      let index = Number(props.index);
      if (!Number.isFinite(index) || index < 0) index = host.tabIds().length - 1;
      ids.forEach((id, i) => host.moveTab(id, index + i));
      const out = ids.map((id) => host.tabWebContents(id)).filter(Boolean).map(tabDetails);
      return Array.isArray(tabIds) ? out : out[0];
    },
    'tabs.highlight': (ext, info = {}) => {
      const idx = [].concat(info.tabs ?? [])[0];
      const id = host.tabIds()[Number(idx)];
      if (id == null) throw new Error(`No tab at index: ${idx}.`);
      host.selectTab(id);
      return { id: host.windowId(), focused: true, type: 'normal', state: 'normal', incognito: false, alwaysOnTop: false };
    },
    'tabs.captureVisibleTab': async (ext, windowId, options) => {
      if (windowId && typeof windowId === 'object') { options = windowId; }
      const m = ext.manifest;
      const wc = host.tabWebContents(host.activeTabId());
      if (!wc) throw new Error('No active tab.');
      if (!mayAccess(m, wc.getURL()) && !(m.permissions || []).includes('activeTab')) {
        throw new Error('Either the \'<all_urls>\' or \'activeTab\' permission is required.');
      }
      if (host.isOwnPage(wc.getURL())) throw new Error('Cannot access contents of this page.');
      const image = await wc.capturePage();
      const o = options || {};
      if (o.format === 'png') return image.toDataURL();
      const q = Number.isFinite(o.quality) ? Math.max(0, Math.min(100, o.quality)) : 92;
      return `data:image/jpeg;base64,${image.toJPEG(q).toString('base64')}`;
    },

    // runtime
    'runtime.getContexts': (ext, filter = {}, native = []) => {
      const f = filter || {};
      const panels = host.panels().filter((p) => p.extensionId === ext.id && !p.wc.isDestroyed());
      const panelUrls = new Set(panels.map((p) => p.wc.getURL()));
      const ours = panels.map((p) => {
        const url = p.wc.getURL();
        return { contextId: contextId(p.wc), contextType: 'SIDE_PANEL', documentId: contextId(p.wc).replace(/-/g, '').toUpperCase(), documentOrigin: `chrome-extension://${ext.id}`, documentUrl: url, frameId: 0, incognito: false, tabId: p.tabId ?? -1, windowId: host.windowId() };
      });
      const has = (list, v) => !Array.isArray(list) || list.includes(v);
      const keep = (c) => has(f.contextTypes, c.contextType) && has(f.contextIds, c.contextId) && has(f.tabIds, c.tabId)
        && has(f.windowIds, c.windowId) && has(f.documentIds, c.documentId) && has(f.frameIds, c.frameId)
        && has(f.documentUrls, c.documentUrl) && has(f.documentOrigins, c.documentOrigin) && (f.incognito == null || f.incognito === c.incognito);
      return [...(Array.isArray(native) ? native : []).filter((c) => !panelUrls.has(c.documentUrl)), ...ours.filter(keep)];
    },
    'runtime.reply': (ext, requestId, answered, value) => { reply(ext.id, String(requestId), !!answered, value); },

    // Side panel
    'sidePanel.setOptions': (ext, o = {}) => {
      const st = panelsOf(ext.id);
      const tabId = o.tabId != null ? Number(o.tabId) : null;
      if (tabId != null && !host.tabWebContents(tabId)) throw new Error(`No tab with tabId: ${tabId}`);
      const entry = tabId != null ? (st.tabs.get(tabId) || { path: undefined, enabled: true }) : st.global;
      const before = panelOptions(ext.id, tabId);
      if (o.path != null) entry.path = String(o.path);
      if (o.enabled != null) entry.enabled = !!o.enabled;
      if (tabId != null) st.tabs.set(tabId, entry);
      const after = panelOptions(ext.id, tabId);
      const open = openPanelFor(ext.id, tabId);
      if (open && !after.enabled) host.closePanel({ extensionId: ext.id, tabId });
      else if (open && after.path !== before.path) host.openPanel({ extensionId: ext.id, tabId, url: extUrl(ext.id, after.path) });
    },
    'sidePanel.getOptions': (ext, o = {}) => {
      const tabId = o.tabId != null ? Number(o.tabId) : null;
      const { path, enabled } = panelOptions(ext.id, tabId);
      return { ...(tabId != null ? { tabId } : {}), path, enabled };
    },
    'sidePanel.setPanelBehavior': (ext, b = {}) => { if (b.openPanelOnActionClick != null) panelsOf(ext.id).openOnAction = !!b.openPanelOnActionClick; },
    'sidePanel.getPanelBehavior': (ext) => ({ openPanelOnActionClick: panelsOf(ext.id).openOnAction }),
    'sidePanel.getLayout': () => ({ side: 'right' }),
    'sidePanel.open': (ext, o = {}) => {
      if (o.tabId == null && o.windowId == null) throw new Error('At least one of "tabId" and "windowId" must be provided');
      const tabId = o.tabId != null ? Number(o.tabId) : null;
      if (tabId != null && !host.tabWebContents(tabId)) throw new Error(`No tab with tabId: ${tabId}`);
      if (!openPanel(ext.id, tabId ?? host.activeTabId())) {
        throw new Error(`No active side panel for ${tabId != null ? `tabId: ${tabId}` : `windowId: ${o.windowId}`}`);
      }
    },
    'sidePanel.close': (ext, o = {}) => {
      const tabId = o.tabId != null ? Number(o.tabId) : null;
      const p = (tabId != null && openPanelFor(ext.id, tabId)) || openPanelFor(ext.id, null);
      if (!p) throw new Error(`No active side panel for ${tabId != null ? `tabId: ${tabId}` : `windowId: ${o.windowId}`}`);
      host.closePanel({ extensionId: ext.id, tabId: p.tabId });
    },

    // Identity: no Google account in this browser, but web sign-in works.
    'identity.launchWebAuthFlow': (ext, details) => launchWebAuthFlow(ext.id, details),
    'identity.getAuthToken': () => { throw new Error('The user is not signed in.'); },
    'identity.removeCachedAuthToken': () => undefined,
    'identity.clearAllCachedAuthTokens': () => undefined,
    'identity.getProfileUserInfo': () => ({ email: '', id: '' }),
    'identity.getAccounts': () => [],

    // Debugger (Chrome DevTools Protocol), for the extension's own work on a tab
    'debugger.getTargets': (ext) => debugTargets(ext.id),
    'debugger.attach': (ext, target, version) => {
      const t = debugTarget(ext.id, target);
      const url = t.wc.getURL();
      if (t.kind === 'tab' && (host.isOwnPage(url) || (/^chrome-extension:/.test(url) && !url.startsWith(`chrome-extension://${ext.id}/`)))) {
        throw new Error(`Cannot access contents of url "${url}". Extension manifest must request permission to access this host.`);
      }
      if (t.kind === 'tab' && /^https?:|^file:/.test(url) && !mayAccess(ext.manifest, url)) {
        throw new Error(`Cannot access contents of url "${url}". Extension manifest must request permission to access this host.`);
      }
      const key = `${ext.id}|${t.wc.id}`;
      if (attached.has(key) || t.wc.debugger.isAttached()) {
        throw new Error(`Another debugger is already attached to the ${t.kind === 'tab' ? `tab with id: ${t.source.tabId ?? t.tabId}` : 'target'}.`);
      }
      t.wc.debugger.attach(String(version || '1.3'));
      const onMessage = (_e, method, params, sessionId) => send(ext.id, 'debugger.onEvent', sessionId ? { ...t.source, sessionId } : t.source, method, params);
      const onDetach = (_e, reason) => {
        if (!attached.has(key)) return;
        attached.get(key).off();
        attached.delete(key);
        send(ext.id, 'debugger.onDetach', t.source, reason === 'target closed' ? 'target_closed' : 'canceled_by_user');
      };
      const onGone = () => onDetach(null, 'target closed');
      t.wc.debugger.on('message', onMessage);
      t.wc.debugger.on('detach', onDetach);
      t.wc.once('destroyed', onGone);
      attached.set(key, { wc: t.wc, source: t.source, off: () => { t.wc.debugger.off('message', onMessage); t.wc.debugger.off('detach', onDetach); t.wc.off('destroyed', onGone); } });
      host.debuggingChanged();
    },
    'debugger.detach': (ext, target) => {
      const t = debugTarget(ext.id, target);
      const key = `${ext.id}|${t.wc.id}`;
      const a = attached.get(key);
      if (!a) throw new Error(`Debugger is not attached to the ${t.kind === 'tab' ? `tab with id: ${t.source.tabId ?? t.tabId}` : 'target'}.`);
      a.off();
      attached.delete(key);
      try { t.wc.debugger.detach(); } catch {}
      host.debuggingChanged();
    },
    'debugger.sendCommand': async (ext, target, method, params) => {
      const t = debugTarget(ext.id, target);
      if (!attached.has(`${ext.id}|${t.wc.id}`)) throw new Error(`Debugger is not attached to the ${t.kind === 'tab' ? `tab with id: ${t.source.tabId ?? t.tabId}` : 'target'}.`);
      // Bring the tab (or side panel) forward ourselves: the page can't do that from inside.
      if (method === 'Page.bringToFront') {
        if (t.kind === 'panel') host.focusPanel(t.wc);
        else { const id = t.source.tabId ?? t.tabId; if (id != null) host.selectTab(id); }
        return {};
      }
      return t.wc.debugger.sendCommand(String(method), params || {}, target?.sessionId);
    },
  };

  // Which extension a call comes from: its own page, or its service worker.
  function callerOf(event) {
    let url = '';
    if (event.type === 'service-worker' || event.serviceWorker) url = event.serviceWorker?.scope || '';
    else url = event.senderFrame?.url || '';
    const m = /^chrome-extension:\/\/([a-p]{32})\//.exec(url);
    if (!m) return null;
    if (event.sender && event.sender.session && event.sender.session !== session) return null;
    return getExtension(m[1]) || null;
  }
  async function onCall(event, name, ...args) {
    const ext = callerOf(event);
    if (!ext) return { error: 'This call is only for extensions.' };
    if (name === 'window.close') {
      const p = event.sender && host.panels().find((x) => x.wc === event.sender && x.extensionId === ext.id);
      if (p) host.closePanel({ extensionId: ext.id, tabId: p.tabId });
      return { value: undefined };
    }
    const handler = Object.hasOwn(handlers, name) ? handlers[name] : null;
    if (!handler) return { error: `${name} is not supported.` };
    const need = needs[name.split('.')[0]];
    if (need && !(ext.manifest.permissions || []).includes(need) && !(ext.manifest.optional_permissions || []).includes(need)) {
      return { error: `'${need}' permission is required.` };
    }
    try {
      return { value: await handler(ext, ...args) };
    } catch (err) {
      return { error: String(err?.message || err) };
    }
  }
  ipcMain.handle('eclipse-crx', onCall);
  // For message senders: is this webContents a browser tab (and not a side panel or popup)?
  const isTab = (event, id) => { event.returnValue = !!host.tabWebContents(Number(id)); };
  ipcMain.on('eclipse-crx-is-tab', isTab);
  const workers = new WeakSet();
  session.serviceWorkers.on('running-status-changed', ({ runningStatus, versionId }) => {
    if (runningStatus !== 'starting') return;
    const sw = session.serviceWorkers.getWorkerFromVersionID(versionId);
    if (!sw || workers.has(sw) || !String(sw.scope).startsWith('chrome-extension://')) return;
    workers.add(sw);
    try { sw.ipc.handle('eclipse-crx', (e, ...a) => onCall({ ...e, type: 'service-worker', serviceWorker: sw }, ...a)); } catch {}
    try { sw.ipc.on('eclipse-crx-is-tab', isTab); } catch {}
  });

  sessionExtensions.on('extension-unloaded', (_e, ext) => {
    detachAll(ext.id);
    for (const p of host.panels().filter((x) => x.extensionId === ext.id)) host.closePanel({ extensionId: ext.id, tabId: p.tabId });
    panelState.delete(ext.id);
  });

  // ---- Keyboard shortcuts (manifest "commands") ----
  let assigned = new Map(); // `${id}|${name}` -> { accelerator, key }
  // Gives each command its key (yours, else the extension's suggestion), skipping keys the browser
  // or an earlier extension already uses. Returns the menu items that make the keys work.
  function assignShortcuts(reserved /* Map norm -> label */) {
    assigned = new Map();
    const taken = new Map();
    for (const ext of host.extensionOrder()) {
      const cmds = ext.manifest.commands || {};
      for (const [name, cmd] of Object.entries(cmds)) {
        const own = host.shortcutOverride(ext.id, name);
        const key = own !== undefined ? own : suggestedKey(cmd);
        const accelerator = key ? toAccelerator(key) : null;
        if (!accelerator) continue;
        const n = normAccelerator(accelerator);
        if (reserved.has(n) || taken.has(n)) continue;
        taken.set(n, `${ext.id}|${name}`);
        assigned.set(`${ext.id}|${name}`, { accelerator, key });
      }
    }
    return [...assigned].map(([k, a]) => {
      const i = k.indexOf('|');
      return { extensionId: k.slice(0, i), name: k.slice(i + 1), accelerator: a.accelerator };
    });
  }
  const commandLabel = (id, name, cmd) => {
    if (name === '_execute_action' || name === '_execute_browser_action' || name === '_execute_page_action') return host.localize(id, cmd?.description) || 'Activate the extension';
    if (name === '_execute_side_panel') return host.localize(id, cmd?.description) || 'Open the side panel';
    return host.localize(id, cmd?.description) || name;
  };
  // For the Settings page.
  function shortcutList() {
    return host.extensionOrder().filter((e) => e.manifest.commands && Object.keys(e.manifest.commands).length).map((e) => ({
      id: e.id,
      name: host.extensionName(e.id),
      commands: Object.entries(e.manifest.commands).map(([name, cmd]) => {
        const a = assigned.get(`${e.id}|${name}`);
        return { name, description: commandLabel(e.id, name, cmd), key: a?.key || '', label: a ? host.keyLabel(a.accelerator) : '' };
      }),
    }));
  }
  // Checks a key you chose in Settings. Returns an error to show, or null.
  function checkShortcut(id, name, key, reserved) {
    if (key === '') return null;
    const accelerator = toAccelerator(key);
    if (!accelerator) return 'Use Ctrl or Alt with a letter, number or one of the keys Chrome allows.';
    const n = normAccelerator(accelerator);
    if (reserved.has(n)) return `${host.keyLabel(accelerator)} is used by ${reserved.get(n)}.`;
    for (const [k, a] of assigned) {
      if (k === `${id}|${name}` || normAccelerator(a.accelerator) !== n) continue;
      const i = k.indexOf('|');
      const other = getExtension(k.slice(0, i));
      const cmd = other?.manifest.commands?.[k.slice(i + 1)];
      return `${host.keyLabel(accelerator)} is used by ${host.extensionName(k.slice(0, i))} (${commandLabel(k.slice(0, i), k.slice(i + 1), cmd)}).`;
    }
    return null;
  }
  // A shortcut was pressed.
  function runCommand(id, name) {
    if (!getExtension(id)) return;
    if (name === '_execute_action' || name === '_execute_browser_action' || name === '_execute_page_action') { host.activateAction(id); return; }
    if (name === '_execute_side_panel') { togglePanel(id); return; }
    const wc = host.tabWebContents(host.activeTabId());
    send(id, 'commands.onCommand', name, wc ? tabDetails(wc) : undefined);
  }
  // Chrome's shortcuts page (extensions link to it, e.g. "Configure shortcuts") is our Settings ›
  // Extension shortcuts. The library refuses chrome:// addresses, so catch that one first.
  const createTab = extensions.api.tabs.create.bind(extensions.api.tabs);
  router.handle('tabs.create', async (event, details = {}) => {
    if (/^chrome:\/\/extensions\/shortcuts\b/i.test(String(details?.url || ''))) {
      const wc = host.openShortcutsPage();
      return wc ? tabDetails(wc) : undefined;
    }
    return createTab(event, details);
  });

  // commands.getAll, with the keys as they are.
  router.handle('commands.getAll', ({ extension }) => Object.entries(extension.manifest.commands || {}).map(([name, cmd]) => {
    const a = assigned.get(`${extension.id}|${name}`);
    return { name, description: host.localize(extension.id, cmd?.description) || '', shortcut: a ? host.keyLabel(a.accelerator) : '' };
  }));

  return {
    groupInfo,
    groupOf,
    panelClosed,
    togglePanel,
    isDebugging: (wcId) => [...attached.values()].some((a) => !a.wc.isDestroyed() && a.wc.id === wcId),
    debuggingExtensions: (wcId) => [...attached].filter(([, a]) => !a.wc.isDestroyed() && a.wc.id === wcId).map(([k]) => k.split('|')[0]),
    detach: (wcId) => { for (const [k, a] of attached) if (a.wc.id === wcId) { a.off(); attached.delete(k); try { a.wc.debugger.detach(); } catch {} send(k.split('|')[0], 'debugger.onDetach', a.source, 'canceled_by_user'); } host.debuggingChanged(); },
    assignShortcuts,
    shortcutList,
    checkShortcut,
    runCommand,
    toAccelerator,
    normAccelerator,
  };
}

module.exports = { createExtensionApis, matchesPattern, toAccelerator, normAccelerator };
