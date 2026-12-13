// Main process: owns the window, the tabs (one WebContentsView per tab), the floating
// dock, bookmarks, permissions and the application menu.
//
// Layout: every tab's page fills the whole window. The browser UI is a separate,
// transparent view that floats on top. It is only as big as the dock needs, so the
// rest of the page stays clickable. The dock has four modes:
//   rest    a small line at the bottom center (the page has your full attention)
//   bottom  the full capsule at the bottom (cursor nearby, editing, or just navigated)
//   center  the capsule in the middle of the window, as the search field (new tab)
//   hidden  page is in full-screen (e.g. video)
// Panels (search suggestions, the tab spread, downloads) rise above the capsule, or drop
// below it when the capsule is in the middle (new tab). The UI reports how tall the open
// panel is, and the dock view grows by that much, upward or downward.
const {
  app, BaseWindow, WebContentsView, Menu, ipcMain, dialog, session, shell, clipboard,
  nativeTheme, screen,
} = require('electron');
const path = require('path');
const fs = require('fs');

// ---- Settings you may want to change ----------------------------------------
const APP_NAME = 'My Browser';
const SEARCH_URL = 'https://www.google.com/search?q=';
const HOME_PAGE = 'newtab'; // 'newtab' or a URL such as 'https://example.com'
// -----------------------------------------------------------------------------

const IS_MAC = process.platform === 'darwin';
const NEWTAB_FILE = path.join(__dirname, 'ui', 'newtab.html');
const NEWTAB_URL = require('url').pathToFileURL(NEWTAB_FILE).href;

// Dock geometry, in px. Keep in step with ui/style.css.
const DOCK = {
  width: 760,      // the dock view's width (capsule + room for its shadow)
  height: 112,     // the dock view's height
  restWidth: 200,  // the view around the resting line
  restHeight: 30,
  nearX: 380,      // how close (horizontally from center) the cursor must come to wake it
  nearY: 120,      //   ...and how close to the bottom edge
  centerAt: 0.36,  // new tab: capsule's vertical position, as a fraction of window height
  peekMs: 1600,    // after navigating, show the dock this long so you see where you are
};

app.setName(APP_NAME);

// ---- Bookmarks (stored as JSON in the user's app-data folder) ---------------
const bookmarksFile = () => path.join(app.getPath('userData'), 'bookmarks.json');
let bookmarks = [];
function loadBookmarks() {
  try { bookmarks = JSON.parse(fs.readFileSync(bookmarksFile(), 'utf8')); } catch { bookmarks = []; }
}
function saveBookmarks() {
  fs.mkdirSync(path.dirname(bookmarksFile()), { recursive: true });
  fs.writeFileSync(bookmarksFile(), JSON.stringify(bookmarks, null, 2));
}

// ---- Window ------------------------------------------------------------------
let win;          // BaseWindow
let uiView;       // the floating dock
const tabs = [];  // [{ id, view, title, favicon, loading, themeColor, failedUrl }]
let activeId = null;
let isPageFullscreen = false;

const windowBackground = () => (nativeTheme.shouldUseDarkColors ? '#16181d' : '#ffffff');

function createWindow() {
  win = new BaseWindow({
    width: 1280,
    height: 820,
    minWidth: 560,
    minHeight: 400,
    title: APP_NAME,
    backgroundColor: windowBackground(),
    // No title bar or frame: pages fill the window, and the dock holds the window controls.
    ...(IS_MAC ? { titleBarStyle: 'hidden' } : { frame: false }),
    icon: path.join(__dirname, 'build', 'icon.png'),
  });
  if (IS_MAC) win.setWindowButtonVisibility(false);

  uiView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  uiView.setBackgroundColor('#00000000'); // transparent: only the capsule is drawn
  win.contentView.addChildView(uiView);
  uiView.webContents.loadFile(path.join(__dirname, 'ui', 'index.html'), {
    query: { platform: process.platform },
  });
  uiView.webContents.once('did-finish-load', () => newTab(homeUrl()));

  win.on('resize', layout);
  win.on('maximize', pushState);
  win.on('unmaximize', pushState);
  win.on('closed', () => { win = null; uiView = null; tabs.length = 0; stopCursorWatch(); });
  startCursorWatch();
  layout();
}

function homeUrl() { return HOME_PAGE === 'newtab' ? NEWTAB_URL : HOME_PAGE; }

nativeTheme.on('updated', () => win?.setBackgroundColor(windowBackground()));

function layout() {
  if (!win) return;
  const { width, height } = win.getContentBounds();
  for (const t of tabs) t.view.setBounds({ x: 0, y: 0, width, height });
  if (dock.mode !== 'hidden') uiView.setBounds(dockRect(dock.boundsMode));
  if (dock.mode && dock.mode !== 'hidden') uiView.webContents.send('dock', { mode: dock.mode, room: panelRoom(dock.mode) });
}

// ---- The dock ------------------------------------------------------------------
const dock = {
  mode: null,         // what the UI is showing
  boundsMode: 'rest', // what the view's bounds currently fit
  editing: false,     // the address field has focus
  near: false,        // the cursor is close to the dock
  peekUntil: 0,
  menuOpen: false,
  finding: false,     // find-in-page is open
  panel: 0,           // height of the open panel above the capsule, in px
  restTimer: null,
  leaveTimer: null,
  anim: null,
};

function dockRect(mode) {
  const { width: W, height: H } = win.getContentBounds();
  if (mode === 'rest') {
    return { x: Math.round((W - DOCK.restWidth) / 2), y: H - DOCK.restHeight, width: DOCK.restWidth, height: DOCK.restHeight };
  }
  const width = Math.min(DOCK.width, W);
  const x = Math.round((W - width) / 2);
  if (mode === 'center') {
    // The capsule's center sits 49px above the view's top edge + 112 - 49 (see style.css);
    // panels hang below it, so the view grows downward.
    const y = Math.max(0, Math.round(H * DOCK.centerAt) - (DOCK.height - 49));
    return { x, y, width, height: Math.min(H - y, DOCK.height + dock.panel) };
  }
  const height = Math.min(H, DOCK.height + dock.panel);
  return { x, y: H - height, width, height };
}

// How tall a panel may be in each mode, so it fits inside the window.
function panelRoom(mode) {
  if (!win) return 400;
  const { height: H } = win.getContentBounds();
  if (mode === 'center') return Math.max(120, H - dockRect('center').y - DOCK.height - 24);
  return Math.max(120, H - DOCK.height - 24);
}

function desiredDockMode() {
  if (isPageFullscreen) return 'hidden';
  const tab = getTab();
  if (!tab) return 'rest';
  if (isNewTabPage(tab)) return 'center';
  if (dock.editing || dock.finding || dock.panel > 0 || dock.near || dock.menuOpen
    || Date.now() < dock.peekUntil) return 'bottom';
  if (isErrorPage(tab)) return 'bottom';
  return 'rest';
}

function updateDock() {
  if (!win || !uiView) return;
  const mode = desiredDockMode();
  if (mode === dock.mode) return;
  const prev = dock.mode;
  dock.mode = mode;
  clearTimeout(dock.restTimer);

  if (mode === 'hidden') { uiView.setVisible(false); return; }
  uiView.setVisible(true);
  uiView.webContents.send('dock', { mode, room: panelRoom(mode) });

  if (mode === 'rest') {
    // Let the capsule shrink into the line first, then shrink the view so the page is clickable again.
    dock.restTimer = setTimeout(() => { if (dock.mode === 'rest') setDockBounds('rest'); }, 320);
  } else if ((prev === 'center' && mode === 'bottom') || (prev === 'bottom' && mode === 'center')) {
    animateDockBounds(mode); // the capsule glides between the middle and the bottom
  } else {
    setDockBounds(mode);
  }
}

function setDockBounds(mode) {
  if (dock.anim) { clearInterval(dock.anim); dock.anim = null; }
  dock.boundsMode = mode;
  uiView.setBounds(dockRect(mode));
  resyncPointer();
}

// When the dock view moves or grows, Chromium still has the pointer at its old position
// inside the view, so hover states go wrong until the mouse moves. Tell it where the pointer is now.
function resyncPointer() {
  if (!win || !uiView || dock.mode === 'rest' || dock.mode === 'hidden') return;
  const p = screen.getCursorScreenPoint();
  const b = win.getContentBounds();
  const v = uiView.getBounds();
  const x = p.x - b.x - v.x;
  const y = p.y - b.y - v.y;
  const inside = x >= 0 && y >= 0 && x < v.width && y < v.height;
  uiView.webContents.sendInputEvent({ type: inside ? 'mouseMove' : 'mouseLeave', x: Math.round(x), y: Math.round(y) });
}

function animateDockBounds(mode, ms = 340) {
  if (dock.anim) clearInterval(dock.anim);
  const from = uiView.getBounds();
  const start = Date.now();
  dock.boundsMode = mode;
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  dock.anim = setInterval(() => {
    if (!win || !uiView) { clearInterval(dock.anim); dock.anim = null; return; }
    const to = dockRect(mode);
    const t = Math.min(1, (Date.now() - start) / ms);
    const k = ease(t);
    uiView.setBounds({ ...to, y: Math.round(from.y + (to.y - from.y) * k) });
    if (t === 1) { clearInterval(dock.anim); dock.anim = null; resyncPointer(); }
  }, 16);
}

function peekDock(ms = DOCK.peekMs) {
  dock.peekUntil = Math.max(dock.peekUntil, Date.now() + ms);
  updateDock();
  setTimeout(updateDock, ms + 30);
}

function setPanelHeight(px) {
  const h = Math.max(0, Math.min(640, Math.round(Number(px) || 0)));
  if (h === dock.panel) return;
  dock.panel = h;
  updateDock();
  if (dock.mode && dock.mode !== 'rest' && dock.mode !== 'hidden' && !dock.anim) setDockBounds(dock.mode);
}

// ---- History (stored on this computer only, in history.json) ---------------------
const historyFile = () => path.join(app.getPath('userData'), 'history.json');
const HISTORY_LIMIT = 5000;
let history = []; // [{ url, title, favicon, visits, last }], most recent first
let historySaveTimer = null;
function loadHistory() {
  try { history = JSON.parse(fs.readFileSync(historyFile(), 'utf8')); } catch { history = []; }
}
function saveHistorySoon() {
  clearTimeout(historySaveTimer);
  historySaveTimer = setTimeout(() => {
    fs.mkdirSync(path.dirname(historyFile()), { recursive: true });
    fs.writeFile(historyFile(), JSON.stringify(history), () => {});
  }, 1000);
}
function recordVisit(url, title) {
  if (!/^https?:/.test(url)) return;
  const i = history.findIndex((h) => h.url === url);
  const entry = i >= 0 ? history.splice(i, 1)[0] : { url, title: '', favicon: null, visits: 0 };
  entry.visits += 1;
  entry.last = Date.now();
  if (title) entry.title = title;
  history.unshift(entry);
  if (history.length > HISTORY_LIMIT) history.length = HISTORY_LIMIT;
  saveHistorySoon();
}
function updateHistory(url, fields) {
  const entry = history.find((h) => h.url === url);
  if (entry) { Object.assign(entry, fields); saveHistorySoon(); }
}
function clearHistory() {
  dialog.showMessageBox(win, {
    type: 'question', buttons: ['Cancel', 'Clear History'], defaultId: 0, cancelId: 0,
    message: 'Clear your browsing history?',
    detail: 'This removes every page from the suggestions shown as you type. Favorites are kept.',
  }).then(({ response }) => {
    if (response !== 1) return;
    history = [];
    clearTimeout(historySaveTimer);
    fs.rm(historyFile(), { force: true }, () => {});
  });
}

// What to show under the address as you type: past pages and favorites that match
// every word, ranked by how often and how recently you visited them.
function suggest(query) {
  const text = String(query || '').trim().toLowerCase();
  if (!text) return { items: [] };
  const terms = text.split(/\s+/);
  const now = Date.now();
  const pool = new Map();
  for (const h of history) pool.set(h.url, { ...h, favorite: false });
  for (const b of bookmarks) {
    const e = pool.get(b.url) || { url: b.url, title: b.title, favicon: null, visits: 0, last: 0 };
    e.favorite = true;
    e.title = e.title || b.title;
    pool.set(b.url, e);
  }
  const scored = [];
  for (const e of pool.values()) {
    const bare = e.url.replace(/^https?:\/\/(www\.)?/i, '').toLowerCase();
    const title = (e.title || '').toLowerCase();
    if (!terms.every((t) => bare.includes(t) || title.includes(t))) continue;
    let score = Math.log2(2 + e.visits) * 2 + (e.favorite ? 4 : 0);
    if (e.last) score += Math.max(0, 4 - Math.log2(1 + (now - e.last) / 864e5));
    if (bare.startsWith(text)) score += 10;
    else if (bare.split('/')[0].includes(text)) score += 4;
    if (title.startsWith(text)) score += 3;
    score -= bare.length / 60; // prefer home pages over deep links
    scored.push({ score, e, bare });
  }
  scored.sort((a, b) => b.score - a.score);
  const items = scored.slice(0, 6).map(({ e, bare }) => ({
    url: e.url, title: e.title || '', favicon: e.favicon || null, favorite: e.favorite,
    completes: !/\s/.test(text) && text.length >= 2 && bare.startsWith(text),
  }));
  const asUrl = toUrl(query);
  const kind = asUrl && !asUrl.startsWith(SEARCH_URL) ? 'open' : 'search';
  return { kind, items };
}

// ---- Page snapshots for the tab spread ----------------------------------------
const thumbTimers = new Map();
function captureThumbSoon(tab, ms = 700) {
  clearTimeout(thumbTimers.get(tab.id));
  thumbTimers.set(tab.id, setTimeout(() => captureThumb(tab), ms));
}
async function captureThumb(tab) {
  if (!tab || tab.id !== activeId || isPageFullscreen || !uiView) return;
  try {
    const img = await tab.view.webContents.capturePage();
    if (img.isEmpty() || !uiView) return;
    const data = 'data:image/jpeg;base64,' + img.resize({ width: 360, quality: 'good' }).toJPEG(72).toString('base64');
    uiView.webContents.send('thumb', { id: tab.id, data });
  } catch { /* the tab may have closed meanwhile */ }
}

// ---- Downloads (saved straight to the Downloads folder) -------------------------
const downloads = []; // newest first
let downloadSeq = 0;
let downloadsPushTimer = null;
function uniqueDownloadPath(name) {
  const dir = app.getPath('downloads');
  const ext = path.extname(name);
  const base = path.basename(name, ext) || 'download';
  const taken = (p) => fs.existsSync(p) || downloads.some((d) => d.path === p);
  let candidate = path.join(dir, base + ext);
  for (let n = 1; taken(candidate); n++) candidate = path.join(dir, `${base} (${n})${ext}`);
  return candidate;
}
function setupDownloads() {
  session.defaultSession.on('will-download', (_e, item) => {
    const savePath = uniqueDownloadPath(item.getFilename());
    item.setSavePath(savePath);
    const d = {
      id: ++downloadSeq, name: path.basename(savePath), path: savePath,
      received: 0, total: item.getTotalBytes(), state: 'progressing', item,
    };
    downloads.unshift(d);
    item.on('updated', (_ev, state) => {
      d.received = item.getReceivedBytes();
      d.total = item.getTotalBytes();
      d.state = state === 'interrupted' ? 'interrupted' : 'progressing';
      pushDownloads();
    });
    item.once('done', (_ev, state) => {
      d.state = state; // completed, cancelled or interrupted
      d.received = item.getReceivedBytes();
      d.item = null;
      pushDownloads(true);
      if (state === 'completed') peekDock(2500);
    });
    pushDownloads(true);
    peekDock(2500);
  });
}
function pushDownloads(now = false) {
  const send = () => {
    downloadsPushTimer = null;
    uiView?.webContents.send('downloads', downloads.map(({ item, ...d }) => d));
  };
  if (now) { clearTimeout(downloadsPushTimer); send(); } else if (!downloadsPushTimer) downloadsPushTimer = setTimeout(send, 200);
}
function downloadAction(action, id) {
  const d = downloads.find((x) => x.id === Number(id));
  if (action === 'dlClear') {
    for (let i = downloads.length - 1; i >= 0; i--) if (downloads[i].state !== 'progressing') downloads.splice(i, 1);
    return pushDownloads(true);
  }
  if (!d) return;
  if (action === 'dlOpen' && d.state === 'completed') shell.openPath(d.path);
  if (action === 'dlShow' && d.state === 'completed') shell.showItemInFolder(d.path);
  if (action === 'dlCancel') d.item?.cancel();
}

// ---- Find in page --------------------------------------------------------------
function openFind() {
  const tab = getTab();
  if (!tab || isNewTabPage(tab) || !uiView) return;
  dock.finding = true;
  updateDock();
  uiView.webContents.focus();
  uiView.webContents.send('find-open');
}
function stopFind({ focusPage = true } = {}) {
  if (!dock.finding) return;
  dock.finding = false;
  const wc = getTab()?.view.webContents;
  wc?.stopFindInPage('keepSelection');
  uiView?.webContents.send('find-close');
  updateDock();
  if (focusPage) wc?.focus();
}

// Wake the dock when the cursor comes near the bottom center of the window.
let cursorTimer = null;
function startCursorWatch() {
  cursorTimer = setInterval(() => {
    if (!win || win.isMinimized() || !win.isVisible()) return;
    const p = screen.getCursorScreenPoint();
    const b = win.getContentBounds();
    const x = p.x - b.x;
    const y = p.y - b.y;
    const near = x >= 0 && x <= b.width && y <= b.height && y >= b.height - DOCK.nearY
      && Math.abs(x - b.width / 2) <= DOCK.nearX;
    if (near === dock.near) { clearTimeout(dock.leaveTimer); dock.leaveTimer = null; return; }
    if (near) {
      clearTimeout(dock.leaveTimer); dock.leaveTimer = null;
      dock.near = true; updateDock();
    } else if (!dock.leaveTimer) {
      // A short grace period so the dock doesn't flicker as the cursor passes by.
      dock.leaveTimer = setTimeout(() => { dock.leaveTimer = null; dock.near = false; updateDock(); }, 650);
    }
  }, 90);
}
function stopCursorWatch() { clearInterval(cursorTimer); }

// ---- Tabs ----------------------------------------------------------------------
function getTab(id = activeId) { return tabs.find((t) => t.id === id); }

function newTab(url = homeUrl(), { activate = true } = {}) {
  const view = new WebContentsView({
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  view.setBackgroundColor(windowBackground());
  const wc = view.webContents;
  const tab = {
    id: wc.id, view, title: 'New Tab', favicon: null, loading: false, themeColor: null,
    failedUrl: null, pendingNewTab: url === NEWTAB_URL,
  };
  tabs.push(tab);
  win.contentView.addChildView(view);
  win.contentView.addChildView(uiView); // keep the dock on top
  view.setVisible(false);
  layout();

  // Keep the UI in sync with what the page is doing.
  wc.on('page-title-updated', (_e, title) => {
    tab.title = title;
    updateHistory(wc.getURL(), { title });
    pushState();
  });
  wc.on('page-favicon-updated', (_e, icons) => {
    tab.favicon = icons[0] || null;
    if (tab.favicon) updateHistory(wc.getURL(), { favicon: tab.favicon });
    pushState();
  });
  wc.on('did-change-theme-color', (_e, color) => { tab.themeColor = color || null; pushState(); });
  wc.on('did-start-loading', () => { tab.loading = true; pushState(); });
  wc.on('did-stop-loading', () => { tab.loading = false; pushState(); captureThumbSoon(tab); });
  wc.on('did-navigate', (_e, url) => {
    tab.favicon = null;
    tab.pendingNewTab = false;
    if (!url.startsWith('data:')) tab.failedUrl = null;
    recordVisit(url, '');
    uiView?.webContents.send('thumb', { id: tab.id, data: null }); // old snapshot no longer matches
    pushState();
    if (tab.id === activeId) { updateDock(); if (!isNewTabPage(tab)) peekDock(); }
  });
  wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
    if (isMainFrame) { recordVisit(url, wc.getTitle()); captureThumbSoon(tab, 900); }
    pushState();
  });
  wc.on('found-in-page', (_e, r) => {
    if (tab.id === activeId) uiView?.webContents.send('find-result', { active: r.activeMatchOrdinal, matches: r.matches });
  });
  wc.on('did-finish-load', () => { if (wc.getURL() === NEWTAB_URL) showFavorites(wc); });
  wc.on('did-fail-load', (_e, code, desc, failedUrl, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3 = aborted (e.g. user pressed stop)
    tab.failedUrl = failedUrl;
    wc.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(errorPage(failedUrl, code, desc)));
  });

  // Links that want a new window (target=_blank, window.open) open as a new tab.
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) newTab(url);
    return { action: 'deny' };
  });

  // HTML5 fullscreen (e.g. videos): hide the dock.
  wc.on('enter-html-full-screen', () => { isPageFullscreen = true; updateDock(); });
  wc.on('leave-html-full-screen', () => { isPageFullscreen = false; updateDock(); });

  wc.on('context-menu', (_e, params) => showPageContextMenu(wc, params));

  wc.loadURL(url);
  if (activate) switchTab(tab.id);
  else pushState();
  return tab;
}

function switchTab(id) {
  const tab = getTab(id);
  if (!tab) return;
  if (id !== activeId) stopFind({ focusPage: false });
  activeId = id;
  for (const t of tabs) t.view.setVisible(t.id === id);
  pushState();
  updateDock();
  if (isNewTabPage(tab)) {
    focusAddress();
  } else {
    tab.view.webContents.focus();
    peekDock();
  }
}

function closeTab(id = activeId) {
  const i = tabs.findIndex((t) => t.id === id);
  if (i === -1) return;
  const [tab] = tabs.splice(i, 1);
  win.contentView.removeChildView(tab.view);
  tab.view.webContents.close();
  if (tabs.length === 0) { win.close(); return; }
  if (activeId === id) switchTab(tabs[Math.min(i, tabs.length - 1)].id);
  else pushState();
}

function closeOtherTabs(keepId) {
  for (const t of [...tabs]) if (t.id !== keepId) closeTab(t.id);
  switchTab(keepId);
}

// Reload; on an error page, retry the address that failed instead.
function reloadTab(ignoreCache = false) {
  const tab = getTab();
  if (!tab) return;
  const wc = tab.view.webContents;
  if (isErrorPage(tab)) wc.loadURL(tab.failedUrl);
  else if (ignoreCache) wc.reloadIgnoringCache();
  else wc.reload();
}

function cycleTab(step) {
  if (tabs.length < 2) return;
  const i = tabs.findIndex((t) => t.id === activeId);
  switchTab(tabs[(i + step + tabs.length) % tabs.length].id);
  uiView?.webContents.send('spread-peek');
}

function focusAddress() {
  if (!uiView) return;
  uiView.webContents.focus();
  uiView.webContents.send('focus-address');
}

// Turn what the user typed into a URL: a web address, or a search.
function toUrl(input) {
  const text = input.trim();
  if (!text) return null;
  if (/^(https?|file|about|data|view-source):/i.test(text)) return text;
  const looksLikeHost = !/\s/.test(text)
    && (/^localhost(:\d+)?(\/|$)/i.test(text)
      || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(text)
      || /^[^\s/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text));
  if (looksLikeHost) return (/^localhost|^\d/.test(text) ? 'http://' : 'https://') + text;
  return SEARCH_URL + encodeURIComponent(text);
}

function isNewTabPage(tab) {
  const url = tab.view.webContents.getURL();
  return url === '' ? tab.pendingNewTab : url === NEWTAB_URL;
}
function isErrorPage(tab) {
  return !!tab.failedUrl && tab.view.webContents.getURL().startsWith('data:');
}
function displayUrl(url, tab) {
  if (url === NEWTAB_URL) return '';
  if (url.startsWith('data:') && tab?.failedUrl) return tab.failedUrl;
  return url;
}

function pushState() {
  if (!win || !uiView) return;
  const active = getTab();
  const wc = active?.view.webContents;
  const url = wc ? wc.getURL() : '';
  uiView.webContents.send('state', {
    tabs: tabs.map((t) => ({
      id: t.id,
      title: t.title || displayUrl(t.view.webContents.getURL(), t) || 'New Tab',
      url: displayUrl(t.view.webContents.getURL(), t),
      favicon: t.favicon,
      loading: t.loading,
      themeColor: t.themeColor,
    })),
    activeId,
    active: wc ? {
      url: displayUrl(url, active),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      loading: active.loading,
      bookmarked: bookmarks.some((b) => b.url === url),
      canBookmark: /^https?:/.test(url),
      secure: url.startsWith('https:'),
      themeColor: active.themeColor,
    } : null,
    maximized: win.isMaximized(),
  });
  if (active) win.setTitle(`${active.title || 'New Tab'} — ${APP_NAME}`);
}

// ---- Bookmarks ---------------------------------------------------------------
function toggleBookmark() {
  const wc = getTab()?.view.webContents;
  if (!wc) return;
  const url = wc.getURL();
  if (!/^https?:/.test(url)) return;
  const i = bookmarks.findIndex((b) => b.url === url);
  if (i >= 0) bookmarks.splice(i, 1);
  else bookmarks.push({ title: wc.getTitle() || url, url });
  bookmarksChanged();
}

function removeBookmark(url) {
  bookmarks = bookmarks.filter((b) => b.url !== url);
  bookmarksChanged();
}

function bookmarksChanged() {
  saveBookmarks();
  pushState();
  for (const t of tabs) {
    if (t.view.webContents.getURL() === NEWTAB_URL) showFavorites(t.view.webContents);
  }
}

// The new-tab page shows bookmarks as favorites. It has no access to Node or IPC,
// so main hands it the list (as plain JSON data) after it loads.
function showFavorites(wc) {
  wc.executeJavaScript(`window.showFavorites && window.showFavorites(${JSON.stringify(bookmarks)})`).catch(() => {});
}

function zoom(delta) {
  const wc = getTab()?.view.webContents;
  if (!wc) return;
  wc.setZoomLevel(delta === 0 ? 0 : wc.getZoomLevel() + delta);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// A calm, theme-aware error page that says what went wrong and offers a retry.
function errorPage(url, code, desc) {
  let site = url;
  try { site = new URL(url).hostname.replace(/^www\./, ''); } catch {}
  const reasons = {
    '-105': 'The address couldn’t be found. Check the spelling, or your internet connection.',
    '-106': 'You’re offline. Check your internet connection, then try again.',
    '-102': 'The site refused the connection.',
    '-118': 'The site took too long to respond.',
    '-7': 'The site took too long to respond.',
    '-109': 'The site couldn’t be reached.',
  };
  const reason = reasons[code] || (code <= -200 && code > -300
    ? 'The site’s security certificate isn’t valid, so the page wasn’t opened to protect your information.'
    : 'The page couldn’t be loaded.');
  return `<!doctype html><html><head><meta charset="utf-8"><title>Can’t reach ${escapeHtml(site)}</title>
<style>
  :root { color-scheme: light dark; --bg:#ffffff; --ink:#16181d; --muted:#8a8f98; }
  @media (prefers-color-scheme: dark) { :root { --bg:#16181d; --ink:#ecedef; --muted:#8e939c; } }
  body { margin:0; min-height:100vh; background:var(--bg); color:var(--ink);
    font:16px/1.55 system-ui,-apple-system,"Segoe UI Variable Text","Segoe UI",sans-serif; -webkit-font-smoothing:antialiased; }
  main { max-width:440px; margin:0 auto; padding:28vh 32px 0; }
  h1 { font-size:26px; font-weight:600; letter-spacing:-.02em; margin:0 0 10px; }
  p { margin:0 0 26px; color:var(--muted); }
  a { display:inline-block; padding:10px 20px; border-radius:999px; background:var(--ink); color:var(--bg);
    text-decoration:none; font-weight:500; font-size:14px; }
  a:focus-visible { outline:2px solid var(--ink); outline-offset:3px; }
  small { display:block; margin-top:44px; color:var(--muted); font-size:12px; }
</style></head><body><main>
  <h1>Can’t reach ${escapeHtml(site)}</h1>
  <p>${escapeHtml(reason)}</p>
  <a href="${escapeHtml(url)}">Try again</a>
  <small>${escapeHtml(desc)}</small>
</main></body></html>`;
}

// ---- Messages from the dock ----------------------------------------------------
ipcMain.on('ui', (event, action, arg) => {
  if (event.sender !== uiView?.webContents) return; // only the trusted UI may drive tabs
  const wc = getTab()?.view.webContents;
  switch (action) {
    case 'navigate': { const url = toUrl(String(arg || '')); if (url && wc) { wc.loadURL(url); wc.focus(); } break; }
    case 'back': wc?.navigationHistory.goBack(); break;
    case 'forward': wc?.navigationHistory.goForward(); break;
    case 'reload': reloadTab(); break;
    case 'stop': wc?.stop(); break;
    case 'newTab': newTab(); break;
    case 'closeTab': closeTab(Number(arg) || activeId); break;
    case 'switchTab': switchTab(Number(arg)); break;
    case 'tabMenu': showTabMenu(Number(arg)); break;
    case 'toggleBookmark': toggleBookmark(); break;
    case 'focusPage': wc?.focus(); break;
    case 'editing': dock.editing = !!arg; updateDock(); break;
    case 'winClose': win?.close(); break;
    case 'winMinimize': win?.minimize(); break;
    case 'panel': setPanelHeight(arg); break;
    case 'spreadOpen': captureThumb(getTab()); break;
    case 'find': {
      const { text, forward = true, newSession = false } = arg || {};
      if (!wc) break;
      if (!text) { wc.stopFindInPage('clearSelection'); uiView.webContents.send('find-result', { active: 0, matches: 0 }); }
      else wc.findInPage(String(text), { forward: !!forward, findNext: !!newSession });
      break;
    }
    case 'findStop': stopFind(); break;
    case 'dlOpen': case 'dlShow': case 'dlCancel': case 'dlClear': downloadAction(action, arg); break;
    case 'winMaximize': if (win) { if (win.isMaximized()) win.unmaximize(); else win.maximize(); } break;
  }
});

ipcMain.handle('suggest', (event, query) => {
  if (event.sender !== uiView?.webContents) return { items: [] };
  return suggest(query);
});

function showTabMenu(id) {
  if (!getTab(id)) return;
  dock.menuOpen = true;
  Menu.buildFromTemplate([
    { label: 'Close Tab', click: () => closeTab(id) },
    { label: 'Close Other Tabs', enabled: tabs.length > 1, click: () => closeOtherTabs(id) },
  ]).popup({ callback: () => { dock.menuOpen = false; updateDock(); } });
}

// ---- Right-click menu inside web pages --------------------------------------
function showPageContextMenu(wc, p) {
  const items = [];
  if (p.linkURL && wc.getURL() === NEWTAB_URL && bookmarks.some((b) => b.url === p.linkURL)) {
    items.push({ label: 'Remove from Favorites', click: () => removeBookmark(p.linkURL) }, { type: 'separator' });
  }
  if (p.linkURL) {
    items.push(
      { label: 'Open Link in New Tab', click: () => newTab(p.linkURL, { activate: false }) },
      { label: 'Copy Link Address', click: () => clipboard.writeText(p.linkURL) },
      { type: 'separator' },
    );
  }
  if (p.mediaType === 'image' && p.srcURL) {
    items.push(
      { label: 'Open Image in New Tab', click: () => newTab(p.srcURL) },
      { label: 'Copy Image', click: () => wc.copyImageAt(p.x, p.y) },
      { type: 'separator' },
    );
  }
  if (p.isEditable) {
    items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' });
  } else if (p.selectionText) {
    const q = p.selectionText.trim().slice(0, 60);
    items.push(
      { role: 'copy' },
      { label: `Search for “${q}”`, click: () => newTab(SEARCH_URL + encodeURIComponent(p.selectionText.trim())) },
      { type: 'separator' },
    );
  }
  items.push(
    { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
    { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
    { label: 'Reload', click: () => wc.reload() },
    { type: 'separator' },
    { label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) },
  );
  Menu.buildFromTemplate(items).popup();
}

// ---- Application menu (also provides the keyboard shortcuts) ----------------
function buildMenu() {
  const template = [
    ...(IS_MAC ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => newTab() },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => closeTab() },
        { type: 'separator' },
        { label: 'Open Location…', accelerator: 'CmdOrCtrl+L', click: focusAddress },
        { label: 'Open Location…', accelerator: 'F6', visible: false, acceleratorWorksWhenHidden: true, click: focusAddress },
        { type: 'separator' },
        IS_MAC ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
        { type: 'separator' },
        { id: 'find', label: 'Find on Page…', accelerator: 'CmdOrCtrl+F', click: openFind },
        { label: 'Find Next', accelerator: 'CmdOrCtrl+G', click: () => { if (!dock.finding) openFind(); else uiView?.webContents.send('find-step', 1); } },
        { label: 'Find Previous', accelerator: 'CmdOrCtrl+Shift+G', click: () => { if (dock.finding) uiView?.webContents.send('find-step', -1); } },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => reloadTab() },
        { label: 'Reload', accelerator: 'F5', visible: false, acceleratorWorksWhenHidden: true, click: () => reloadTab() },
        { label: 'Hard Reload', accelerator: 'CmdOrCtrl+Shift+R', click: () => reloadTab(true) },
        { type: 'separator' },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => zoom(0.5) },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', visible: false, acceleratorWorksWhenHidden: true, click: () => zoom(0.5) },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => zoom(-0.5) },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => zoom(0) },
        { type: 'separator' },
        { label: 'Developer Tools', accelerator: IS_MAC ? 'Alt+Cmd+I' : 'Ctrl+Shift+I', click: () => getTab()?.view.webContents.toggleDevTools() },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Navigate',
      submenu: [
        { label: 'Back', accelerator: IS_MAC ? 'Cmd+[' : 'Alt+Left', click: () => getTab()?.view.webContents.navigationHistory.goBack() },
        { label: 'Forward', accelerator: IS_MAC ? 'Cmd+]' : 'Alt+Right', click: () => getTab()?.view.webContents.navigationHistory.goForward() },
        { label: 'Home', accelerator: IS_MAC ? 'Cmd+Shift+H' : 'Alt+Home', click: () => getTab()?.view.webContents.loadURL(homeUrl()) },
        { type: 'separator' },
        { id: 'next-tab', label: 'Next Tab', accelerator: 'Ctrl+Tab', click: () => cycleTab(1) },
        { label: 'Previous Tab', accelerator: 'Ctrl+Shift+Tab', click: () => cycleTab(-1) },
      ],
    },
    {
      label: 'Bookmarks',
      submenu: [{ label: 'Bookmark This Page', accelerator: 'CmdOrCtrl+D', click: toggleBookmark }],
    },
    {
      label: 'History',
      submenu: [{ label: 'Clear History…', accelerator: 'CmdOrCtrl+Shift+Delete', click: clearHistory }],
    },
    ...(IS_MAC ? [{ role: 'windowMenu' }] : []),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- Site permissions: ask the user instead of silently allowing ------------
const ALWAYS_OK = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);
const decisions = new Map(); // `${origin}|${permission}` -> true/false, for this session
function setupPermissions() {
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (wc === uiView?.webContents) return callback(false);
    if (ALWAYS_OK.has(permission)) return callback(true);
    let origin = '';
    try { origin = new URL(details.requestingUrl || wc.getURL()).origin; } catch { return callback(false); }
    const key = `${origin}|${permission}`;
    if (decisions.has(key)) return callback(decisions.get(key));
    const label = { media: 'use your camera/microphone', geolocation: 'know your location', notifications: 'show notifications', 'clipboard-read': 'read your clipboard' }[permission] || `use "${permission}"`;
    dialog.showMessageBox(win, {
      type: 'question', buttons: ['Block', 'Allow'], defaultId: 0, cancelId: 0,
      message: `${origin} wants to ${label}.`,
    }).then(({ response }) => { decisions.set(key, response === 1); callback(response === 1); });
  });
}

// ---- App lifecycle ------------------------------------------------------------
app.whenReady().then(() => {
  loadBookmarks();
  loadHistory();
  setupPermissions();
  setupDownloads();
  buildMenu();
  createWindow();
  app.on('activate', () => { if (!win) createWindow(); });
});

app.on('window-all-closed', () => { if (!IS_MAC) app.quit(); });

app.on('web-contents-created', (_e, wc) => {
  wc.on('will-attach-webview', (ev) => ev.preventDefault());
  wc.on('will-navigate', (ev, url) => {
    // Never let the dock itself navigate away.
    if (wc === uiView?.webContents) { ev.preventDefault(); return; }
    // Open mailto:, tel: etc. in the system's default app.
    if (/^(mailto|tel|sms):/i.test(url)) { ev.preventDefault(); shell.openExternal(url); }
  });
});
