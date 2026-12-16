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
// Panels (search suggestions, the tab spread, the library menu) rise above the capsule, or drop
// below it when the capsule is in the middle (new tab). The UI reports how tall the open
// panel is, and the dock view grows by that much, upward or downward.
const {
  app, BaseWindow, WebContentsView, Menu, ipcMain, dialog, session, shell, clipboard,
  nativeTheme, screen, nativeImage, safeStorage, net,
} = require('electron');
const path = require('path');
const fs = require('fs');
// Chrome extension support (MIT-licensed): extension APIs, and installing from the Chrome Web Store.
const { ElectronChromeExtensions } = require('electron-chrome-extensions');
const { installChromeWebStore, uninstallExtension, downloadExtension } = require('electron-chrome-web-store');
// What the library lacks (side panels, tab groups, sign-in windows, debugger, shortcuts): see extension-apis.js.
const { createExtensionApis, normAccelerator } = require('./extension-apis');

// ---- Settings you may want to change ----------------------------------------
const APP_NAME = 'Eclipse';
// Defaults; each can be changed on the Settings page.
const SEARCH_ENGINE = 'google'; // one of SEARCH_ENGINES below
const HOME_PAGE = 'newtab'; // 'newtab' or a URL such as 'https://example.com'
const WEB_STORE_URL = 'https://chromewebstore.google.com/category/extensions';
const SEARCH_ENGINES = {
  google: { name: 'Google', url: 'https://www.google.com/search?q=' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=' },
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=' },
  ecosia: { name: 'Ecosia', url: 'https://www.ecosia.org/search?q=' },
};
// -----------------------------------------------------------------------------

const IS_MAC = process.platform === 'darwin';
const NEWTAB_FILE = path.join(__dirname, 'ui', 'newtab.html');
const NEWTAB_URL = require('url').pathToFileURL(NEWTAB_FILE).href;
const SETTINGS_URL = require('url').pathToFileURL(path.join(__dirname, 'ui', 'settings.html')).href;
const SETTINGS_ADDRESS = 'browser://settings'; // what the address shows for it, and what you can type
const isSettingsUrl = (url) => String(url).split('#')[0] === SETTINGS_URL;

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
// The toolbar at the top (Settings › Toolbar › At the top): pages sit below it. The dock view is the
// bar, and grows downward over the page while a panel or find is open below the bar.
const TOOLBAR = {
  height: 52,      // ui/style.css matches it (--barh)
  findRoom: 64,    // room below the bar for the find box
  nearY: 6,        // with "Hide it while you read": how close to the top edge the cursor must come
};
const topStyle = () => getSetting('toolbar') === 'top';
// Settings › Toolbar › Hide it while you read: the bar slides away (the page fills the window) and comes
// back at the top edge, for the address (Ctrl/Cmd+L), a new tab, find, a menu, or briefly after you go somewhere.
const topAuto = () => topStyle() && getSetting('toolbarHide') === 'on';
// The modes in which the toolbar or dock is put away.
const tucked = (mode) => mode === 'rest' || mode === 'hidden' || mode === 'tophide';

// The bar that slides in at the top when the cursor reaches the window's top edge: drag it to
// move the window. It has the page's title and the window buttons.
const TOPBAR = {
  height: 38,      // the bar's height (ui/topbar.html matches it)
  nearY: 8,        // how close to the top edge the cursor must come to show it
  leaveMs: 450,    // how long it stays after the cursor leaves it
};

app.setName(APP_NAME);
// Present as plain Chrome: some sites (and the Chrome Web Store) refuse or degrade for "Electron".
app.userAgentFallback = app.userAgentFallback.replace(/ (Electron|Eclipse|eclipse-browser|my-browser|MyBrowser|My Browser)\/[^ ]+/g, '');

// Where profiles live, when it isn't the usual data folder (passed on to other profiles' instances).
const PROFILES_DIR_ARG = process.argv.find((a) => a.startsWith('--eclipse-profiles-dir='));
if (PROFILES_DIR_ARG) app.setPath('userData', path.resolve(PROFILES_DIR_ARG.slice('--eclipse-profiles-dir='.length)));

// The browser used to be called "My Browser", and its data (bookmarks, history, extensions, settings,
// sign-ins) is in a folder with that name. If that's where your data is, keep using it.
(function keepOldDataFolder() {
  const appData = app.getPath('appData');
  if (path.dirname(app.getPath('userData')) !== appData) return; // chosen elsewhere (e.g. tests)
  const hasData = (dir) => ['bookmarks.json', 'history.json', 'settings.json', 'Preferences'].some((f) => fs.existsSync(path.join(dir, f)));
  const old = path.join(appData, 'My Browser');
  const current = path.join(appData, APP_NAME);
  app.setPath('userData', hasData(old) && !hasData(current) ? old : current);
})();

// ---- Private windows ---------------------------------------------------------------
// A private window is its own instance of the app with a new, empty data folder in the system's
// temporary folder: its cookies, sign-ins, cache, history and downloads list are kept there and
// deleted when it closes. It starts with a copy of your bookmarks and settings (changes to them
// aren't kept), and has no sync, saved passwords or extensions.
//   --eclipse-private=<data folder it was opened from>  --eclipse-private-base=<the app's data folder>
const PRIVATE_ARG = '--eclipse-private=';
const PRIVATE_BASE_ARG = '--eclipse-private-base=';
const argValue = (prefix) => { const a = process.argv.find((x) => x.startsWith(prefix)); return a ? a.slice(prefix.length) : null; };
const PRIVATE_OF = argValue(PRIVATE_ARG);
const PRIVATE = !!PRIVATE_OF;
const PRIVATE_DIR_PREFIX = 'eclipse-private-';
if (PRIVATE) {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), PRIVATE_DIR_PREFIX));
  for (const f of ['settings.json', 'bookmarks.json']) {
    try { fs.copyFileSync(path.join(PRIVATE_OF, f), path.join(dir, f)); } catch { /* none yet */ }
  }
  app.setPath('userData', dir);
}
// The data folder shared by all profiles (and private windows opened from them).
const SHARED_BASE = PRIVATE ? (argValue(PRIVATE_BASE_ARG) || PRIVATE_OF) : null;

// ---- Profiles (see profiles.js) ------------------------------------------------
// Each profile (e.g. Work, Personal) has its own data folder and runs as its own instance of the
// app, so its bookmarks, history, sign-ins, extensions, settings and sync stay apart.
const Profiles = require('./profiles');
const PROFILE_BASE = app.getPath('userData');
const PROFILE = Profiles.fromArgs(process.argv, PROFILE_BASE);
if (PROFILE !== Profiles.DEFAULT_ID) app.setPath('userData', Profiles.dirFor(PROFILE_BASE, PROFILE));
// One instance per profile: opening a profile that's already open brings its window forward.
const FIRST_INSTANCE = app.requestSingleInstanceLock();
if (!FIRST_INSTANCE) app.quit();
let profiles = Profiles.list(PROFILE_BASE);
const currentProfile = () => profiles.find((p) => p.id === PROFILE) || profiles[0];
// Each profile is an app of its own on the taskbar (Windows): its own app ID, so its windows get
// their own taskbar button, which can be pinned. See profileicons.js.
const ProfileIcons = require('./profileicons');
const APP_ID = require('./package.json').build?.appId || 'com.example.mybrowser';
const IS_WIN = process.platform === 'win32';
if (IS_WIN) app.setAppUserModelId(PROFILE === Profiles.DEFAULT_ID ? APP_ID : ProfileIcons.appUserModelId(APP_ID, PROFILE));

// ---- Google sign-in ---------------------------------------------------------
// Google refuses to sign in browsers built on Electron ("This browser or app may not be
// secure"). Two ways past that, tried in turn:
//   chrome   (first) On Google's sites, present as Google Chrome, which this browser is
//            underneath: add the "Google Chrome" brand Chrome reports (Electron reports only
//            "Chromium"), and, on the sign-in pages, the window.chrome parts Chrome has.
//   firefox  On the sign-in pages only, present as Firefox, which Google serves a different flow.
// If Google still shows "Couldn't sign you in", switch to the other way and start the sign-in
// again, once; the way last switched to is remembered (per profile). Sites other than Google's
// see this browser as it is.
const SIGN_IN_HOSTS = new Set(['accounts.google.com']);
const GOOGLE_URLS = ['https://google.com/*', 'https://*.google.com/*', 'https://*.gstatic.com/*', 'https://*.googleapis.com/*',
  'https://*.googleusercontent.com/*', 'https://*.youtube.com/*'];
const isGoogleHost = (h) => /(^|\.)(google\.com|gstatic\.com|googleapis\.com|googleusercontent\.com|youtube\.com)$/.test(h);
const CHROME_MAJOR = process.versions.chrome.split('.')[0];
// The browser's own brand list, as last seen on a request (the first entry is a placeholder that changes between versions).
let chBrands = `"Not:A-Brand";v="8", "Chromium";v="${CHROME_MAJOR}"`;
const CH_PLATFORM = { darwin: 'macOS', win32: 'Windows' }[process.platform] || 'Linux';
const signInFile = () => path.join(app.getPath('userData'), 'sign-in.json');
let signInMode = 'chrome';
function loadSignInMode() {
  try { const m = JSON.parse(fs.readFileSync(signInFile(), 'utf8')).mode; if (m === 'chrome' || m === 'firefox') signInMode = m; } catch { /* first time */ }
}
function setSignInMode(mode) {
  signInMode = mode;
  try { fs.writeFileSync(signInFile(), JSON.stringify({ mode, changed: Date.now() })); } catch { /* not critical */ }
}
// Adds Google Chrome to a client-hints brand list, e.g. `"Not:A-Brand";v="8", "Chromium";v="156"`.
const withChromeBrand = (value, version) => (/"Google Chrome"/.test(value) ? value : `${value}, "Google Chrome";v="${version}"`);
// Follows a tab through Google's sign-in: remembers where it started, and if Google turns it down,
// switches to the other way and starts again (once).
function watchSignIn(tab, url) {
  let u;
  try { u = new URL(url); } catch { return; }
  if (!SIGN_IN_HOSTS.has(u.hostname)) { tab.signIn = null; return; }
  if (/rejected/i.test(u.pathname)) {
    const s = tab.signIn;
    if (s && !s.retried) {
      s.retried = true;
      setSignInMode(signInMode === 'chrome' ? 'firefox' : 'chrome');
      tab.view.webContents.loadURL(s.start);
    }
    return;
  }
  if (!tab.signIn) tab.signIn = { start: url, retried: false };
}
// An outdated Firefox looks suspicious to Google, so present as the current release. Mozilla publishes
// its version number; ask once a day and remember it. Until then, estimate from the release schedule
// (Firefox 162 came out on 8 December 2026; releases are at least 4 weeks apart, so the estimate
// can fall behind but never claims a version that isn't out yet).
const firefoxEstimate = () => 162 + Math.max(0, Math.floor((Date.now() - Date.UTC(2026, 11, 8)) / (28 * 864e5)));
let firefoxVersion = firefoxEstimate();
const firefoxVersionFile = () => path.join(app.getPath('userData'), 'firefox-version.json');
function firefoxUA() {
  const os = process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64'
    : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10.15' : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${os}; rv:${firefoxVersion}.0) Gecko/20100101 Firefox/${firefoxVersion}.0`;
}
// A believable version: not older than the one we know of, not years ahead of the estimate.
const plausibleFirefox = (v) => Number.isInteger(v) && v >= 162 && v <= firefoxEstimate() + 26;
async function refreshFirefoxVersion() {
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(firefoxVersionFile(), 'utf8')); } catch { /* not asked yet */ }
  if (plausibleFirefox(saved?.version)) firefoxVersion = Math.max(saved.version, firefoxEstimate());
  if (plausibleFirefox(saved?.version) && Date.now() - saved.checked < 864e5) return;
  try {
    const res = await net.fetch('https://product-details.mozilla.org/1.0/firefox_versions.json', { cache: 'no-store' });
    const v = parseInt((await res.json())?.LATEST_FIREFOX_VERSION, 10);
    if (!plausibleFirefox(v)) return;
    firefoxVersion = Math.max(v, firefoxEstimate());
    fs.writeFileSync(firefoxVersionFile(), JSON.stringify({ version: v, checked: Date.now() }));
  } catch { /* offline: keep the estimate, try again next start */ }
}
const isSignInUrl = (url) => { try { return SIGN_IN_HOSTS.has(new URL(url).hostname); } catch { return false; } };
function setupSignIn() {
  loadSignInMode();
  refreshFirefoxVersion();
  // Requests to Google: in Firefox mode, the sign-in pages get Firefox's user agent and none of
  // Chrome's client hints; otherwise every Google request gets Chrome's brand in its client hints.
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: GOOGLE_URLS }, (details, callback) => {
    const headers = details.requestHeaders;
    if (signInMode === 'firefox' && isSignInUrl(details.url)) {
      for (const name of Object.keys(headers)) if (/^sec-ch-ua/i.test(name)) delete headers[name];
      headers['User-Agent'] = firefoxUA();
    } else {
      let hints = false;
      for (const name of Object.keys(headers)) {
        const n = name.toLowerCase();
        if (n === 'sec-ch-ua') { hints = true; chBrands = headers[name]; headers[name] = withChromeBrand(chBrands, CHROME_MAJOR); }
        else if (n === 'sec-ch-ua-full-version-list') headers[name] = withChromeBrand(headers[name], process.versions.chrome);
      }
      // Electron leaves these out when loading a page; Chrome always sends them, so add them.
      if (!hints) {
        headers['sec-ch-ua'] = withChromeBrand(chBrands, CHROME_MAJOR);
        headers['sec-ch-ua-mobile'] = '?0';
        headers['sec-ch-ua-platform'] = `"${CH_PLATFORM}"`;
      }
    }
    callback({ requestHeaders: headers });
  });
  // What the page's own scripts see (navigator.userAgent and friends) has to match.
  ipcMain.on('sign-in-ua', (event) => {
    let host = '';
    try { host = new URL(event.senderFrame?.url || '').hostname; } catch { /* not a web page */ }
    if (!isGoogleHost(host)) { event.returnValue = ''; return; }
    const signIn = SIGN_IN_HOSTS.has(host);
    event.returnValue = JSON.stringify(signIn && signInMode === 'firefox'
      ? { mode: 'firefox', ua: firefoxUA() }
      : { mode: 'chrome', major: CHROME_MAJOR, full: process.versions.chrome, signIn });
  });
  session.defaultSession.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'signin-preload.js') });
  // The Settings page's bridge to main (it only does anything on that page).
  session.defaultSession.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'settings-preload.js') });
  // Saving and filling passwords (see passwords-preload.js).
  session.defaultSession.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'passwords-preload.js') });
}

// ---- Bookmarks (stored as JSON in the user's app-data folder) ---------------
const bookmarksFile = () => path.join(app.getPath('userData'), 'bookmarks.json');
let bookmarks = [];
function loadBookmarks() {
  try { bookmarks = JSON.parse(fs.readFileSync(bookmarksFile(), 'utf8')); } catch { bookmarks = []; }
  // Sync needs to know when each bookmark was added and changed; older files lack it.
  // Save the times right away, so they don't change on the next start.
  const now = Date.now();
  if (bookmarks.some((b) => b.added == null || b.modified == null)) {
    bookmarks.forEach((b, i) => { b.added ??= now - (bookmarks.length - i); b.modified ??= b.added; });
    saveBookmarks();
  }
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
// What shows under a page that paints no background of its own. Websites get white, as in other
// browsers (many rely on it and set only dark text); Eclipse's own pages follow the system theme.
const UI_DIR_URL = require('url').pathToFileURL(path.join(__dirname, 'ui')).href + '/';
const isOwnPageUrl = (url) => String(url).startsWith(UI_DIR_URL) || String(url).startsWith('data:');
const pageBackground = (url) => (isOwnPageUrl(url) ? windowBackground() : '#ffffff');
function setPageBackground(tab, url) {
  const color = pageBackground(url);
  if (tab.background !== color) { tab.background = color; tab.view.setBackgroundColor(color); }
}
// With more than one profile, every window says which profile it is.
const windowTitle = (page) => {
  const name = PRIVATE ? `${APP_NAME} (Private)` : profiles.length > 1 ? `${APP_NAME} (${currentProfile().name})` : APP_NAME;
  return page ? `${page} — ${name}` : name;
};

function createWindow() {
  win = new BaseWindow({
    width: 1280,
    height: 820,
    minWidth: 560,
    minHeight: 400,
    title: windowTitle(),
    backgroundColor: windowBackground(),
    // No title bar or frame: pages fill the window, and the dock holds the window controls.
    ...(IS_MAC ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 14, y: 12 } } : { frame: false }),
    icon: path.join(__dirname, 'build', 'icon.png'),
  });
  toolbarStyle = `${getSetting('toolbar')}|${getSetting('toolbarHide')}`;
  macWindowButtons();

  uiView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      session: session.fromPartition('dock-ui'), // kept apart from web pages and extensions
    },
  });
  uiView.setBackgroundColor('#00000000'); // transparent: only the capsule is drawn
  win.contentView.addChildView(uiView);
  uiView.webContents.loadFile(path.join(__dirname, 'ui', 'index.html'), {
    query: { platform: process.platform },
  });
  // When the toolbar last lost the focus (see the background-tab focus fix in newTab).
  uiView.webContents.on('blur', () => { uiBlurAt = Date.now(); });
  uiView.webContents.once('did-finish-load', () => {
    // This profile's icon, and (a little later, once) every profile's launcher.
    applyProfileIcon();
    if (!PRIVATE) setTimeout(syncProfileLaunchers, process.env.ECLIPSE_LAUNCHERS_TEST ? 500 : 8000);
    // Links that started the browser (see "Links from other apps") open instead of the home page.
    const urls = launchUrls.splice(0);
    if (urls.length) for (const url of urls) newTab(url); else newTab(homeUrl());
  });
  createTopBar();

  win.on('resize', layout);
  win.on('focus', () => { if (Date.now() - syncRun.last > 15000) syncNow(); }); // catch up with other devices
  win.on('maximize', pushState);
  win.on('unmaximize', pushState);
  win.on('enter-full-screen', pushState);
  win.on('leave-full-screen', pushState);
  win.on('closed', () => { win = null; uiView = null; topView = null; sidePanelHead = null; sidePanels.length = 0; topbar.shown = false; tabs.length = 0; stopCursorWatch(); });
  startCursorWatch();
  layout();
}

function homeUrl() {
  const home = getSetting('homePage');
  return home === 'newtab' ? NEWTAB_URL : home;
}

nativeTheme.on('updated', () => {
  win?.setBackgroundColor(windowBackground());
  for (const t of tabs) setPageBackground(t, t.view.webContents.getURL() || NEWTAB_URL);
});

// Pages fill the window, below the toolbar when it's at the top.
// (A toolbar that hides lies over the page when it shows, so the page doesn't jump.)
const pageTop = () => (dock.mode === 'top' && !topAuto() ? TOOLBAR.height : 0);
function layoutPages() {
  if (!win) return;
  const { width, height } = win.getContentBounds();
  const y = pageTop();
  const w = Math.max(0, width - sidePanelRoom()); // an extension's side panel sits beside the page
  for (const t of tabs) t.view.setBounds({ x: 0, y, width: w, height: Math.max(0, height - y) });
  layoutSidePanel();
}
function layout() {
  if (!win) return;
  const { width } = win.getContentBounds();
  layoutPages();
  if (dock.mode !== 'hidden') uiView.setBounds(dockRect(dock.boundsMode));
  if (dock.mode && dock.mode !== 'hidden') uiView.webContents.send('dock', { mode: dock.mode, room: panelRoom(dock.mode), overlay: topAuto() });
  if (topbar.shown) topView?.setBounds({ x: 0, y: 0, width, height: TOPBAR.height });
}

// ---- The top bar (move the window) ----------------------------------------------
let topView;
const topbar = { shown: false, leaveTimer: null, hideTimer: null };

function createTopBar() {
  topView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      session: session.fromPartition('dock-ui'),
    },
  });
  topView.setBackgroundColor('#00000000');
  topView.setVisible(false);
  win.contentView.addChildView(topView);
  topView.webContents.loadFile(path.join(__dirname, 'ui', 'topbar.html'), { query: { platform: process.platform } });
  topView.webContents.on('did-finish-load', pushTopBar);
}

// Keeps the dock, then the top bar, above the pages.
function raiseOverlays() {
  if (uiView) win.contentView.addChildView(uiView);
  if (topView) win.contentView.addChildView(topView);
}

function pushTopBar() {
  if (!win || !topView) return;
  const active = getTab();
  topView.webContents.send('top', {
    shown: topbar.shown,
    title: active ? active.title || 'New Tab' : '',
    maximized: win.isMaximized(),
  });
}

function setTopBar(show) {
  if (!win || !topView || show === topbar.shown) return;
  topbar.shown = show;
  clearTimeout(topbar.hideTimer);
  if (show) {
    topView.setBounds({ x: 0, y: 0, width: win.getContentBounds().width, height: TOPBAR.height });
    topView.setVisible(true);
    if (IS_MAC) win.setWindowButtonVisibility(true);
    pushTopBar();
  } else {
    pushTopBar(); // slides it out, then it's taken away so it doesn't catch clicks
    if (IS_MAC && !topStyle()) win.setWindowButtonVisibility(false);
    topbar.hideTimer = setTimeout(() => { if (!topbar.shown) topView?.setVisible(false); }, 180);
  }
}

// On a Mac, the window's own buttons sit in the toolbar when it's at the top; with the dock,
// they show only in the top bar.
function macWindowButtons() {
  if (!IS_MAC || !win) return;
  const top = topStyle();
  win.setWindowButtonVisibility((top && dock.mode !== 'tophide' && dock.mode !== 'hidden') || (!top && topbar.shown));
  win.setWindowButtonPosition?.(top ? { x: 18, y: 19 } : { x: 14, y: 12 });
}
// Settings › Toolbar changed (here, or by sync): redraw in the new style.
let toolbarStyle = null;
function applyToolbarStyle() {
  if (!win || !uiView) return;
  const style = `${getSetting('toolbar')}|${getSetting('toolbarHide')}`;
  if (style === toolbarStyle) return;
  toolbarStyle = style;
  if (topStyle()) setTopBar(false);
  macWindowButtons();
  dock.near = false;
  dock.mode = null;
  updateDock();
  layout();
  refreshStartPages();
}

// Called with the cursor's position in the window (see startCursorWatch).
function watchTopBar(x, y, width) {
  const blocked = isPageFullscreen || win.isFullScreen();
  // Show it at the top edge; keep it while the cursor is on it (or just above, while dragging).
  const reach = topbar.shown ? TOPBAR.height + 6 : TOPBAR.nearY;
  const near = !blocked && x >= 0 && x <= width && y >= -12 && y < reach;
  if (near) {
    clearTimeout(topbar.leaveTimer); topbar.leaveTimer = null;
    setTopBar(true);
  } else if (topbar.shown && !topbar.leaveTimer) {
    topbar.leaveTimer = setTimeout(() => { topbar.leaveTimer = null; setTopBar(false); }, blocked ? 0 : TOPBAR.leaveMs);
  }
}

// ---- The dock ------------------------------------------------------------------
const dock = {
  mode: null,         // what the UI is showing
  boundsMode: 'rest', // what the view's bounds currently fit
  editing: false,     // the address field has focus
  dragging: false,    // a tab is being dragged to a new place in the dock or tab spread
  near: false,        // the cursor is close to the dock
  peekUntil: 0,
  menuOpen: false,
  popup: false,       // an extension's popup is open
  finding: false,     // find-in-page is open
  panel: 0,           // height of the open panel above the capsule, in px
  restTimer: null,
  leaveTimer: null,
  anim: null,
};

function dockRect(mode) {
  const { width: full, height: H } = win.getContentBounds();
  // The floating dock stays over the page; the toolbar at the top spans the window.
  const W = mode === 'top' || mode === 'tophide' ? full : Math.max(DOCK.restWidth, full - sidePanelRoom());
  if (mode === 'tophide') return { x: 0, y: 0, width: W, height: 0 };
  if (mode === 'top') {
    const below = Math.max(dock.panel, dock.finding ? TOOLBAR.findRoom : 0);
    return { x: 0, y: 0, width: W, height: Math.min(H, TOOLBAR.height + below) };
  }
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
  if (mode === 'top') return Math.max(120, H - TOOLBAR.height - 24);
  if (mode === 'center') return Math.max(120, H - dockRect('center').y - DOCK.height - 24);
  return Math.max(120, H - DOCK.height - 24);
}

function desiredDockMode() {
  if (isPageFullscreen) return 'hidden';
  const tab = getTab();
  if (topStyle()) {
    if (!topAuto() || !tab || isNewTabPage(tab) || isErrorPage(tab)) return 'top';
    return dock.editing || dock.finding || dock.panel > 0 || dock.near || dock.menuOpen || dock.popup || dock.dragging
      || Date.now() < dock.peekUntil ? 'top' : 'tophide';
  }
  if (!tab) return 'rest';
  if (isNewTabPage(tab)) return 'center';
  if (dock.editing || dock.finding || dock.panel > 0 || dock.near || dock.menuOpen || dock.popup || dock.dragging
    || Date.now() < dock.peekUntil) return 'bottom';
  if (isErrorPage(tab)) return 'bottom';
  return 'rest';
}

function updateDock() {
  if (!win || !uiView) return;
  const mode = desiredDockMode();
  if (mode === dock.mode) {
    // The toolbar stays put, but grows below itself for find.
    if (mode === 'top' && !dock.anim && uiView.getBounds().height !== dockRect('top').height) setDockBounds('top');
    return;
  }
  const prev = dock.mode;
  dock.mode = mode;
  clearTimeout(dock.restTimer);
  if (prev === 'top' || mode === 'top') layoutPages();
  if (topStyle()) macWindowButtons();

  if (mode === 'hidden') { uiView.setVisible(false); return; }
  uiView.setVisible(true);
  uiView.webContents.send('dock', { mode, room: panelRoom(mode), overlay: topAuto() });

  if (mode === 'tophide') {
    // Let the bar slide up first, then take the view away so the page is clickable again.
    dock.restTimer = setTimeout(() => { if (dock.mode === 'tophide') setDockBounds('tophide'); }, 260);
  } else if (mode === 'rest') {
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
  if (!win || !uiView || tucked(dock.mode)) return;
  if (dock.dragging) return; // a move without the button held would end the drag of a tab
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
  if (dock.mode && !tucked(dock.mode) && !dock.anim) setDockBounds(dock.mode);
}

// ---- Extension side panels (chrome.sidePanel) -------------------------------------------
// As in Chrome: an extension's page at the right of the window, beside the page, under a header
// with the extension's name and a close button. A panel opened for one tab shows while that tab
// does; one opened for the window shows beside every tab (unless that tab has its own).
const SIDE_PANEL = { width: 400, minPage: 360, head: 40 };
const sidePanels = []; // { extensionId, tabId (null: the whole window), view }
let sidePanelHead = null; // ui/sidepanel.html: the header, and the line between page and panel

function visibleSidePanel() {
  return sidePanels.find((p) => p.tabId != null && p.tabId === activeId) || sidePanels.find((p) => p.tabId == null) || null;
}
// How wide the panel is (it leaves the page at least minPage).
function sidePanelRoom() {
  if (!win || !visibleSidePanel()) return 0;
  return Math.max(0, Math.min(SIDE_PANEL.width, win.getContentBounds().width - SIDE_PANEL.minPage));
}
function layoutSidePanel() {
  if (!win) return;
  const shown = visibleSidePanel();
  for (const p of sidePanels) p.view.setVisible(p === shown);
  if (!shown) { sidePanelHead?.setVisible(false); return; }
  const { width: W, height: H } = win.getContentBounds();
  const w = sidePanelRoom();
  const y = pageTop();
  sidePanelHead.setBounds({ x: W - w, y, width: w, height: Math.max(0, H - y) });
  sidePanelHead.setVisible(true);
  shown.view.setBounds({ x: W - w + 1, y: y + SIDE_PANEL.head, width: Math.max(0, w - 1), height: Math.max(0, H - y - SIDE_PANEL.head) });
}
function pushSidePanelHead() {
  const p = visibleSidePanel();
  if (!p || !sidePanelHead) return;
  const info = extKnown.get(p.extensionId);
  const controlling = activeId != null && extApis ? extApis.debuggingExtensions(activeId).includes(p.extensionId) : false;
  sidePanelHead.webContents.send('side-panel', { name: info ? extensionName(info) : '', icon: info ? extensionIcon(info) : null, controlling });
}
function openSidePanel({ extensionId, tabId = null, url }) {
  if (!win) return null;
  if (!sidePanelHead) {
    sidePanelHead = new WebContentsView({
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, session: session.fromPartition('dock-ui') },
    });
    sidePanelHead.setBackgroundColor(windowBackground());
    sidePanelHead.setVisible(false);
    win.contentView.addChildView(sidePanelHead);
    sidePanelHead.webContents.loadFile(path.join(__dirname, 'ui', 'sidepanel.html'), { query: { platform: process.platform } });
    sidePanelHead.webContents.on('did-finish-load', pushSidePanelHead);
  }
  // One panel per tab, and one for the window: a different extension's takes its place.
  let p = sidePanels.find((x) => (x.tabId ?? null) === (tabId ?? null));
  if (p && p.extensionId !== extensionId) { closeSidePanel(p); p = null; }
  if (p) {
    if (p.view.webContents.getURL() !== url) p.view.webContents.loadURL(url);
  } else {
    // nodeIntegrationInSubFrames: no Node anywhere (sandboxed); it lets the extension preloads run in
    // the panel's frames too, e.g. claude.ai, which Claude's panel shows in a frame and which talks
    // to the extension (externally_connectable).
    const view = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, nodeIntegrationInSubFrames: true } });
    view.setBackgroundColor(windowBackground());
    p = { extensionId, tabId, view, url };
    sidePanels.push(p);
    const wc = view.webContents;
    // The panel closed itself (window.close()).
    wc.once('destroyed', () => { if (sidePanels.includes(p)) closeSidePanel(p); });
    wc.setWindowOpenHandler(({ url: u, disposition }) => {
      if (/^https?:/i.test(u)) newTab(u, { activate: disposition !== 'background-tab' });
      return { action: 'deny' };
    });
    wc.on('did-navigate', (_e, u) => { p.url = u; });
    win.contentView.addChildView(view);
    raiseOverlays();
    wc.loadURL(url);
  }
  layout();
  pushSidePanelHead();
  if (visibleSidePanel() === p) p.view.webContents.focus();
  return p.view.webContents;
}
function closeSidePanel(p) {
  const i = sidePanels.indexOf(p);
  if (i === -1) return;
  sidePanels.splice(i, 1);
  const wc = p.view.webContents;
  const hadFocus = !!wc && !wc.isDestroyed() && wc.isFocused();
  win?.contentView.removeChildView(p.view);
  if (wc && !wc.isDestroyed()) wc.close();
  extApis?.panelClosed({ extensionId: p.extensionId, tabId: p.tabId, url: p.url });
  layout();
  pushSidePanelHead();
  if (hadFocus) getTab()?.view.webContents.focus();
}
function closeVisibleSidePanel() {
  const p = visibleSidePanel();
  if (p) closeSidePanel(p);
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
  pushHistoryList();
  if (PRIVATE) return; // a private window remembers pages only while it's open
  clearTimeout(historySaveTimer);
  historySaveTimer = setTimeout(() => {
    fs.mkdirSync(path.dirname(historyFile()), { recursive: true });
    fs.writeFile(historyFile(), JSON.stringify(history), () => {});
  }, 1000);
}
// ---- The History tab in the library ----
// While it's open, the UI is sent the pages matching its search (newest first) as they change.
let historyQuery = null; // what the History tab is searching for; null while it's closed
let historyPushTimer = null;
const HISTORY_PAGE = 300;
function historyMatches(q) {
  const terms = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const list = terms.length
    ? history.filter((h) => { const hay = `${h.title || ''} ${h.url}`.toLowerCase(); return terms.every((t) => hay.includes(t)); })
    : history;
  return { items: list.slice(0, HISTORY_PAGE).map(({ url, title, favicon, last }) => ({ url, title, favicon, last })), total: list.length, q: String(q || '') };
}
function pushHistoryList(now = false) {
  if (historyQuery === null || !uiView) return;
  const send = () => { historyPushTimer = null; if (historyQuery !== null) uiView?.webContents.send('history-list', historyMatches(historyQuery)); };
  if (now) { clearTimeout(historyPushTimer); send(); } else if (!historyPushTimer) historyPushTimer = setTimeout(send, 400);
}
// History › Remove: that page, here and (with sync) on your other devices.
function removeFromHistory(url) {
  const i = history.findIndex((h) => h.url === url);
  if (i === -1) return;
  const [h] = history.splice(i, 1);
  saveHistorySoon();
  if (!PRIVATE && h.last) {
    syncState.historyClears.push({ from: h.last, to: h.last, url: h.url, at: Date.now() });
    saveSyncState();
    syncSoon();
  }
  pushHistoryList(true);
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
  const kind = asUrl && !asUrl.startsWith(searchUrl()) ? 'open' : 'search';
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
      id: ++downloadSeq, name: path.basename(savePath), path: savePath, started: Date.now(),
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
// ---- Ad and tracker blocking (see blocker.js) ------------------------------------------
let blocker = null;
function setupBlocker() {
  try {
    blocker = require('./blocker').createBlocker({
      session: session.defaultSession,
      ipcMain,
      // Shared by every profile, so the lists are downloaded once.
      cacheFile: path.join(SHARED_BASE || PROFILE_BASE, 'adblock-engine.bin'),
      fetch: (url) => net.fetch(url),
      enabled: () => getSetting('adblock') === 'on',
      allowed: (host) => siteAllowed(host),
      onBlocked: (wc) => { if (wc === getTab()?.view.webContents) pushStateSoon(); },
    });
  } catch (err) { console.error('Ad blocker couldn’t start:', err.message); }
}
// Blocking off for a site covers its subdomains too (allowing example.com allows www.example.com).
const siteKey = (host) => String(host || '').replace(/^www\./, '').toLowerCase();
function siteAllowed(host) {
  const h = siteKey(host);
  return !!h && (parseHosts(getSetting('adblockAllow')) || []).some((a) => h === a || h.endsWith(`.${a}`));
}
function setSiteBlocking(host, block) {
  const h = siteKey(host);
  if (!h) return;
  const list = (parseHosts(getSetting('adblockAllow')) || []).filter((a) => a !== h && !(block && h.endsWith(`.${a}`)));
  if (!block) list.push(h);
  setSetting('adblockAllow', JSON.stringify(list.sort()));
}
// After blocking is turned on or off (everywhere, or for a site), reload the tabs it affects.
let blockingReloadTimer = null;
function reloadAfterBlockingChange() {
  clearTimeout(blockingReloadTimer);
  blockingReloadTimer = setTimeout(() => {
    const t = getTab();
    if (t && /^https?:/.test(t.view.webContents.getURL())) t.view.webContents.reload();
  }, 100);
}
let pushStateTimer = null;
function pushStateSoon() { if (!pushStateTimer) pushStateTimer = setTimeout(() => { pushStateTimer = null; pushState(); pushPageMenu(); }, 300); }
// What the page menu says about blocking on the current tab.
function blockingForTab(wc) {
  let host = '';
  try { const u = new URL(wc.getURL()); if (/^https?:$/.test(u.protocol)) host = u.hostname; } catch { /* not a web page */ }
  return { host, on: getSetting('adblock') === 'on', allowed: host ? siteAllowed(host) : false, count: blocker ? blocker.count(wc) : 0 };
}

// The dock's menu (the button at the top of the library): things that have no button of their own.
// The dock's ⋯ menu. It's drawn in the dock (ui.js renders it as a panel above the capsule), so it
// looks and moves like the rest of the dock; main.js sends what it shows and does what's chosen.
let pageMenuOpen = false;
function pageMenuData() {
  const tab = getTab();
  const wc = tab?.view.webContents;
  const b = wc ? blockingForTab(wc) : { host: '', on: getSetting('adblock') === 'on', allowed: false, count: 0 };
  return {
    private: PRIVATE,
    canPage: !!wc && !isNewTabPage(tab),
    blocking: { on: b.on, site: b.host ? siteKey(b.host) : '', allowed: b.allowed, count: b.count },
    update: PRIVATE ? null : updateState(),
  };
}
function pushPageMenu(open = false) {
  if (!uiView || (!pageMenuOpen && !open)) return;
  uiView.webContents.send('page-menu', { ...pageMenuData(), open });
}
function openPageMenu({ check = false } = {}) {
  if (!win || !uiView) return;
  showWindow();
  pageMenuOpen = true;
  peekDock(); // with the dock: wake it, so the menu has somewhere to open
  uiView.webContents.focus();
  pushPageMenu(true);
  if (check) updater?.check();
}
function pageMenuAction(name) {
  const t = getTab();
  const b = t ? blockingForTab(t.view.webContents) : null;
  switch (name) {
    case 'newTab': newTab(); break;
    case 'private': openPrivateWindow(); break;
    case 'print': printPage(); break;
    case 'pdf': savePageAsPdf(); break;
    case 'siteBlocking': if (b?.host) setSiteBlocking(b.host, b.allowed); break;
    case 'blockingSettings': openSettings('privacy'); break;
    case 'settings': openSettings(); break;
    case 'updateCheck': updater?.check(); break;
    case 'updateDownload': updater?.download(); break;
    case 'updateRestart': updater?.restart(); break;
    case 'updatePage': shell.openExternal(RELEASES_URL); break;
  }
  pushPageMenu();
}

// ---- Automatic updates (see updates.js) ------------------------------------------------
// New versions come from this (public) repository's releases.
const UPDATE_REPO = { owner: 'zallen971', repo: 'Eclipse' };
let updater = null;
let updateInfo = null;
function setupUpdates() {
  // Only the installed app updates itself (not one started with npm start, or a .deb, which the
  // system's package manager updates); ECLIPSE_NO_UPDATES turns it off.
  if (!app.isPackaged || process.env.ECLIPSE_NO_UPDATES) return;
  if (process.platform === 'linux' && !process.env.APPIMAGE) return;
  try {
    updater = require('./updates').createUpdater({
      app, repo: UPDATE_REPO,
      feedUrl: testUpdateFeed(), // for testing updates against a local server
      fetch: (url, init) => net.fetch(url, init),
      auto: () => getSetting('autoUpdate') === 'on',
      onState: (st) => { updateInfo = st; pushSettingsPage(); pushPageMenu(); pushStateSoon(); },
      // No dialog: the dock's menu buttons get a dot, and the menu offers Restart to Update. Otherwise
      // it updates the next time you quit.
      askRestart: async () => { peekDock(); return false; },
    });
  } catch (err) { console.error('Updates couldn’t start:', err.message); }
}
// Help › Check for Updates… (the Eclipse menu on a Mac): opens the dock's menu and checks there.
const RELEASES_URL = `https://github.com/${UPDATE_REPO.owner}/${UPDATE_REPO.repo}/releases/latest`;
function checkForUpdatesNow() { openPageMenu({ check: true }); }
// ECLIPSE_UPDATE_TEST_URL: test updates from a server on this computer (only localhost is accepted).
function testUpdateFeed() {
  try {
    const u = new URL(process.env.ECLIPSE_UPDATE_TEST_URL || '');
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname) ? u.href : undefined;
  } catch { return undefined; }
}
function updateState() {
  if (!updater) {
    const why = PRIVATE ? 'private' : !app.isPackaged ? 'dev' : (process.platform === 'linux' && !process.env.APPIMAGE) ? 'package' : 'off';
    return { available: false, why, current: app.getVersion() };
  }
  return { available: true, auto: getSetting('autoUpdate') === 'on', ...(updateInfo || updater.state()) };
}

// ---- Print, and Save as PDF ---------------------------------------------------------
function printPage(wc = getTab()?.view.webContents) {
  if (!wc) return;
  // The system's print dialog (on a Mac it also has "Save as PDF").
  wc.print({}, (ok, reason) => { if (!ok && reason && reason !== 'cancelled' && reason !== 'Print job canceled') console.error('Print failed:', reason); });
}
// US-style countries print on Letter paper; everyone else on A4.
const LETTER_COUNTRIES = new Set(['US', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE', 'GT', 'CR', 'PR']);
// A tab showing a PDF in Chromium's own viewer.
const PDF_VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/';
function showsPdf(wc) {
  try { return wc.mainFrame.framesInSubtree.some((f) => f.url.startsWith(PDF_VIEWER)); } catch { return false; }
}
async function savePageAsPdf(wc = getTab()?.view.webContents) {
  if (!wc) return;
  // Already a PDF: save the file itself, not a reprint of the viewer.
  if (showsPdf(wc)) { wc.downloadURL(wc.getURL()); return; }
  const name = (wc.getTitle() || 'Page').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim().slice(0, 120) || 'Page';
  const r = await dialog.showSaveDialog(win, {
    title: 'Save as PDF', defaultPath: uniqueDownloadPath(`${name}.pdf`), filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (r.canceled || !r.filePath || wc.isDestroyed()) return;
  try {
    const data = await wc.printToPDF({
      printBackground: true, preferCSSPageSize: true,
      pageSize: LETTER_COUNTRIES.has(app.getLocaleCountryCode()) ? 'Letter' : 'A4',
    });
    await fs.promises.writeFile(r.filePath, data);
    // Listed with your downloads, so it's easy to open or find.
    downloads.unshift({ id: ++downloadSeq, name: path.basename(r.filePath), path: r.filePath, started: Date.now(), received: data.length, total: data.length, state: 'completed', item: null });
    pushDownloads(true);
    peekDock(2500);
  } catch (err) {
    dialog.showErrorBox('Couldn’t save the PDF', err.message);
  }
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

// ---- Extensions -------------------------------------------------------------------
// Chrome extensions run in the same session as web pages. Extensions from the Chrome Web
// Store live in userData/Extensions (managed by electron-chrome-web-store); extensions loaded
// from a folder stay where they are. Which ones are turned off is kept in extensions.json.
let extensions = null; // ElectronChromeExtensions
let extApis = null; // extension-apis.js
const extDir = () => path.join(app.getPath('userData'), 'Extensions');
const extPrefsFile = () => path.join(app.getPath('userData'), 'extensions.json');
let extPrefs = { disabled: [], unpacked: [], changed: {} }; // unpacked: [{ id, path }]; changed: id -> when you last added, turned on or off (for sync)
// extPrefs.shortcuts: id -> { command name -> key you chose (Chrome's form, '' for none) }
const extKnown = new Map(); // id -> { id, path, manifest, store }
const extIcons = new Map(); // `${id}@${version}` -> data URL
const justInstalled = new Set();
const sessionExtensions = () => session.defaultSession.extensions || session.defaultSession;

function loadExtPrefs() {
  try { extPrefs = { disabled: [], unpacked: [], changed: {}, ...JSON.parse(fs.readFileSync(extPrefsFile(), 'utf8')) }; } catch {}
}
function saveExtPrefs() {
  fs.mkdirSync(path.dirname(extPrefsFile()), { recursive: true });
  fs.writeFileSync(extPrefsFile(), JSON.stringify(extPrefs, null, 2));
}
function readManifest(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch { return null; }
}
function newerVersion(a, b) { // true if version a > b
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

// Find installed extensions without loading them: Extensions/<id>/<version>/manifest.json.
function discoverExtensions() {
  let ids = [];
  try { ids = fs.readdirSync(extDir(), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch {}
  for (const id of ids) {
    let best = null;
    let versions = [];
    try { versions = fs.readdirSync(path.join(extDir(), id), { withFileTypes: true }).filter((d) => d.isDirectory()); } catch {}
    for (const v of versions) {
      const dir = path.join(extDir(), id, v.name);
      const manifest = readManifest(dir);
      if (manifest && (!best || newerVersion(manifest.version, best.manifest.version))) best = { id, path: dir, manifest, store: true };
    }
    if (best) extKnown.set(id, best);
  }
  for (const u of extPrefs.unpacked) {
    const manifest = readManifest(u.path);
    if (manifest && u.id) extKnown.set(u.id, { id: u.id, path: u.path, manifest, store: false });
  }
}

async function loadExtension(info) {
  const ext = await sessionExtensions().loadExtension(info.path);
  // Manifest V3 extensions run in a service worker; start it so the extension is ready at once.
  // (Not waited for: some workers never report that they've started, and the next extension
  // would never load.)
  if (ext.manifest.manifest_version === 3 && ext.manifest.background?.service_worker) {
    session.defaultSession.serviceWorkers.startWorkerForScope(`chrome-extension://${ext.id}/`).catch(() => {});
  }
  return ext;
}

async function setupExtensions() {
  loadExtPrefs();
  // Before the library's own preload, so ours runs first (see extension-apis.preload.js).
  for (const type of ['frame', 'service-worker']) {
    session.defaultSession.registerPreloadScript({ id: `eclipse-extension-apis-${type}`, type, filePath: path.join(__dirname, 'extension-apis.preload.js') });
  }
  extensions = new ElectronChromeExtensions({
    session: session.defaultSession,
    // chrome.tabs / chrome.windows calls from extensions act on our tabs.
    createTab: async (details) => {
      const tab = newTab(details.url || homeUrl(), { activate: details.active !== false });
      return [tab.view.webContents, win];
    },
    // Where each tab is, and its group, for chrome.tabs.
    assignTabDetails: (details, wc) => {
      const i = tabs.findIndex((t) => t.id === wc.id);
      if (i >= 0) details.index = i;
      details.groupId = extApis ? extApis.groupOf(wc.id) : -1;
    },
    // (Adding a tab makes the library select it; newTab decides that itself.)
    selectTab: (wc) => { if (!addingTab && getTab(wc.id)) switchTab(wc.id); },
    removeTab: (wc) => { const id = wc?.id; if (id != null && getTab(id)) closeTab(id); },
    createWindow: async (details) => {
      const urls = [].concat(details.url || homeUrl());
      for (const u of urls) newTab(u);
      return win;
    },
    removeWindow: () => {}, // extensions may not close the browser window
  });
  extApis = createExtensionApis({
    session: session.defaultSession,
    extensions,
    host: {
      tabIds: () => tabs.map((t) => t.id),
      tabWebContents: (id) => { const wc = getTab(id)?.view.webContents; return wc && !wc.isDestroyed() ? wc : null; },
      activeTabId: () => activeId ?? null,
      selectTab: (id) => { if (getTab(id)) switchTab(id); },
      moveTab: (id, index) => moveTab(id, index),
      windowId: () => win?.id ?? -1,
      window: () => win,
      isOwnPage: (url) => isOwnPageUrl(url),
      openPanel: openSidePanel,
      closePanel: ({ extensionId, tabId }) => {
        const p = sidePanels.find((x) => x.extensionId === extensionId && (x.tabId ?? null) === (tabId ?? null));
        if (p) closeSidePanel(p);
      },
      panels: () => {
        const shown = visibleSidePanel();
        return sidePanels.filter((p) => p.view.webContents && !p.view.webContents.isDestroyed())
          .map((p) => ({ extensionId: p.extensionId, tabId: p.tabId, wc: p.view.webContents, visible: p === shown }));
      },
      focusPanel: (wc) => {
        const p = sidePanels.find((x) => x.view.webContents === wc);
        if (!p) return;
        if (p.tabId != null && p.tabId !== activeId) switchTab(p.tabId);
        wc.focus();
      },
      activateAction: (id) => { peekDock(); activateExtension(id); },
      groupsChanged: pushState,
      debuggingChanged: () => { pushState(); pushSidePanelHead(); },
      extensionOrder: () => [...extKnown.values()].map((i) => sessionExtensions().getExtension(i.id)).filter(Boolean),
      shortcutOverride: (id, name) => (Object.hasOwn(extPrefs.shortcuts?.[id] || {}, name) ? extPrefs.shortcuts[id][name] : undefined),
      extensionName: (id) => { const i = extKnown.get(id); return i ? extensionName(i) : id; },
      localize: (id, text) => { const i = extKnown.get(id); return i ? extensionMessage(i, text) : text; },
      keyLabel,
      openShortcutsPage: () => openSettings('extension-shortcuts')?.view.webContents,
    },
  });
  extensions.on('browser-action-popup-created', (popup) => {
    dock.popup = true;
    updateDock();
    const done = () => { dock.popup = false; updateDock(); };
    if (popup.browserWindow) popup.browserWindow.once('closed', done); else done();
  });

  sessionExtensions().on('extension-loaded', (_e, ext) => {
    if (!extKnown.has(ext.id)) {
      extKnown.set(ext.id, { id: ext.id, path: ext.path, manifest: ext.manifest, store: ext.path.startsWith(extDir()) });
    } else {
      Object.assign(extKnown.get(ext.id), { path: ext.path, manifest: ext.manifest }); // e.g. updated
    }
    pushExtensions();
    buildMenuSoon(); // its keyboard shortcuts
    if (justInstalled.delete(ext.id)) { openLibrary('extensions'); syncSoon(); }
  });
  sessionExtensions().on('extension-unloaded', () => { pushExtensions(); buildMenuSoon(); });

  await installChromeWebStore({
    session: session.defaultSession,
    extensionsPath: extDir(),
    loadExtensions: false, // we load them ourselves, skipping the ones you turned off
    autoUpdate: true,
    beforeInstall: confirmInstall,
  });

  discoverExtensions();
  for (const info of extKnown.values()) {
    if (extPrefs.disabled.includes(info.id)) continue;
    try { await loadExtension(info); } catch (err) { console.error(`Could not load extension ${info.id}:`, err.message); }
  }
  extReady = true;
  pushExtensions();
  syncSoon(500); // catch up on extensions added or changed on other devices
}

// Before a web-store install: show what the extension will be able to do, and ask.
async function confirmInstall({ id, localizedName, manifest, icon }) {
  const can = describePermissions(manifest);
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: ['Cancel', 'Add extension'], defaultId: 1, cancelId: 0,
    message: `Add “${localizedName}”?`,
    detail: can.length ? `It will be able to:\n• ${can.join('\n• ')}` : 'It doesn’t ask for any special access.',
    ...(icon && !icon.isEmpty() ? { icon: icon.resize({ width: 64 }) } : {}),
  });
  if (response !== 1) return { action: 'deny' };
  extPrefs.disabled = extPrefs.disabled.filter((x) => x !== id);
  extPrefs.changed[id] = Date.now();
  syncState.extensionRemovals = syncState.extensionRemovals.filter((r) => r.id !== id);
  saveExtPrefs();
  justInstalled.add(id);
  return { action: 'allow' };
}

// A plain-language summary of a manifest's permissions (like Chrome's install prompt).
function describePermissions(m) {
  const perms = new Set(m.permissions || []);
  const hosts = [...(m.host_permissions || []), ...(m.permissions || []).filter((p) => /[:/*]/.test(p) || p === '<all_urls>')];
  for (const cs of m.content_scripts || []) hosts.push(...(cs.matches || []));
  const out = [];
  const all = hosts.some((h) => h === '<all_urls>' || /^(\*|https?):\/\/\*\//.test(h));
  if (all) out.push('Read and change all your data on all websites');
  else {
    const sites = new Set(hosts.map((h) => h.replace(/^[^:]+:\/\//, '').split('/')[0].replace(/^\*\./, '')).filter(Boolean));
    if (sites.size) out.push(`Read and change your data on ${[...sites].slice(0, 3).join(', ')}${sites.size > 3 ? ` and ${sites.size - 3} more` : ''}`);
  }
  const map = {
    tabs: 'Read your browsing history', history: 'Read and change your browsing history',
    bookmarks: 'Read and change your bookmarks', downloads: 'Manage your downloads',
    clipboardRead: 'Read data you copy and paste', clipboardWrite: 'Change data you copy and paste',
    notifications: 'Display notifications', cookies: 'Read and change cookies on sites it can access',
    geolocation: 'Detect your physical location', management: 'Manage your apps, extensions and themes',
    privacy: 'Change your privacy-related settings', proxy: 'Change your network settings',
    nativeMessaging: 'Communicate with cooperating apps on your computer',
    webRequest: 'Watch the pages you load', declarativeNetRequest: 'Block content on any page',
  };
  for (const p of perms) if (map[p] && !out.includes(map[p])) out.push(map[p]);
  return out;
}

function extensionDeclares(id, permission) {
  const ext = sessionExtensions().getExtension(id);
  if (!ext) return false;
  const declared = new Set(ext.manifest.permissions || []);
  const need = { notifications: 'notifications', 'clipboard-read': 'clipboardRead', geolocation: 'geolocation' }[permission];
  return !!need && declared.has(need);
}

// Extension names can be placeholders like "__MSG_appName__", filled from _locales.
function extensionName(info) {
  const loaded = sessionExtensions().getExtension(info.id);
  if (loaded?.name && !loaded.name.startsWith('__MSG_')) return loaded.name;
  return extensionMessage(info, info.manifest.name || info.id);
}
function extensionMessage(info, raw) {
  const m = /^__MSG_(\w+)__$/.exec(String(raw ?? ''));
  if (!m) return raw;
  const locales = [app.getLocale().replace('-', '_'), app.getLocale().split('-')[0], info.manifest.default_locale, 'en'].filter(Boolean);
  for (const loc of locales) {
    try {
      const msgs = JSON.parse(fs.readFileSync(path.join(info.path, '_locales', loc, 'messages.json'), 'utf8'));
      const key = Object.keys(msgs).find((k) => k.toLowerCase() === m[1].toLowerCase());
      if (key) return msgs[key].message;
    } catch {}
  }
  return raw;
}

function extensionIcon(info) {
  const key = `${info.id}@${info.manifest.version}`;
  if (extIcons.has(key)) return extIcons.get(key);
  const m = info.manifest;
  const action = m.action || m.browser_action || {};
  let icons = m.icons || (typeof action.default_icon === 'object' ? action.default_icon : null);
  if (!icons && typeof action.default_icon === 'string') icons = { 32: action.default_icon };
  let data = null;
  if (icons) {
    const sizes = Object.keys(icons).map(Number).sort((a, b) => a - b);
    const size = sizes.find((s) => s >= 32) || sizes[sizes.length - 1];
    const file = path.join(info.path, String(icons[size]).replace(/^\//, ''));
    if (file.startsWith(info.path)) {
      const img = nativeImage.createFromPath(file);
      if (!img.isEmpty()) data = img.resize({ width: 32, height: 32, quality: 'best' }).toDataURL();
    }
  }
  extIcons.set(key, data);
  return data;
}

function pushExtensions() {
  if (!uiView || !extensions) return;
  const state = extensions.api.browserAction.getState();
  const activeWcId = getTab()?.view.webContents.id;
  const list = [...extKnown.values()].map((info) => {
    const m = info.manifest;
    const action = state.actions.find((a) => a.id === info.id);
    const badge = action ? (action.tabs[activeWcId]?.text ?? action.text ?? '') : '';
    return {
      id: info.id,
      name: extensionName(info),
      version: m.version,
      enabled: !!sessionExtensions().getExtension(info.id),
      icon: extensionIcon(info),
      badge: String(badge || '').slice(0, 4),
      hasAction: !!(m.action || m.browser_action),
      hasOptions: !!(m.options_ui?.page || m.options_page),
      store: info.store,
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
  uiView.webContents.send('extensions', list);
}

// Clicking an extension in the menu: show its popup above the dock, or tell it it was clicked.
function activateExtension(id, rect) {
  const info = extKnown.get(id);
  const tab = getTab();
  if (!info || !tab || !extensions || !sessionExtensions().getExtension(id)) return;
  const m = info.manifest;
  if (!(m.action || m.browser_action)) { openExtensionOptions(id); return; }
  const v = uiView.getBounds();
  const r = rect || { x: 0, y: 0, width: v.width, height: 46 };
  extensions.api.browserAction.activateClick({
    eventType: 'click',
    extensionId: id,
    tabId: tab.view.webContents.id,
    anchorRect: { x: Math.round(v.x + r.x), y: Math.round(v.y + r.y), width: Math.round(r.width), height: Math.round(r.height) },
    alignment: dock.mode === 'center' || dock.mode === 'top' ? 'bottom' : 'top',
  });
}

function openExtensionOptions(id) {
  const m = extKnown.get(id)?.manifest;
  const page = m?.options_ui?.page || m?.options_page;
  if (page && sessionExtensions().getExtension(id)) newTab(`chrome-extension://${id}/${page.replace(/^\//, '')}`);
}

async function setExtensionEnabled(id, enabled, changed = Date.now()) {
  const info = extKnown.get(id);
  if (!info) return;
  extPrefs.disabled = extPrefs.disabled.filter((x) => x !== id);
  extPrefs.changed[id] = changed;
  syncSoon();
  if (enabled) {
    saveExtPrefs();
    if (!sessionExtensions().getExtension(id)) {
      try { await loadExtension(info); } catch (err) { dialog.showErrorBox('Couldn’t turn on the extension', err.message); }
    }
  } else {
    extPrefs.disabled.push(id);
    saveExtPrefs();
    if (sessionExtensions().getExtension(id)) sessionExtensions().removeExtension(id);
  }
  pushExtensions();
}

function showExtensionMenu(id) {
  const info = extKnown.get(id);
  if (!info) return;
  const name = extensionName(info);
  dock.menuOpen = true;
  Menu.buildFromTemplate([
    { label: 'Options', enabled: !!(info.manifest.options_ui?.page || info.manifest.options_page) && !!sessionExtensions().getExtension(id), click: () => openExtensionOptions(id) },
    ...(info.store ? [{ label: 'View in Chrome Web Store', click: () => newTab(`https://chromewebstore.google.com/detail/${id}`) }] : []),
    { type: 'separator' },
    { label: `Remove “${name}”…`, click: () => removeExtension(id) },
  ]).popup({ callback: () => { dock.menuOpen = false; updateDock(); uiView?.webContents.focus(); } });
}

async function removeExtension(id) {
  const info = extKnown.get(id);
  if (!info) return;
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', buttons: ['Cancel', 'Remove'], defaultId: 0, cancelId: 0,
    message: `Remove “${extensionName(info)}”?`,
    detail: info.store
      ? `It will be deleted from this browser${syncState.folder && syncState.kinds.extensions ? ' and your other synced devices' : ''}.`
      : 'It will be removed from this browser. Its folder on your computer is not deleted.',
  });
  uiView?.webContents.focus();
  if (response !== 1) return;
  if (info.store) {
    // Remember the removal, so sync removes it on your other devices too.
    syncState.extensionRemovals = syncState.extensionRemovals.filter((r) => r.id !== id).concat({ id, removed: Date.now() });
    saveSyncState();
    syncSoon();
  }
  await forgetExtension(id, info);
}
async function forgetExtension(id, info) {
  if (info.store) {
    await uninstallExtension(id, { session: session.defaultSession, extensionsPath: extDir() }).catch((err) => console.error(err));
  } else if (sessionExtensions().getExtension(id)) {
    sessionExtensions().removeExtension(id);
  }
  extPrefs.disabled = extPrefs.disabled.filter((x) => x !== id);
  extPrefs.unpacked = extPrefs.unpacked.filter((u) => u.id !== id);
  delete extPrefs.changed[id];
  saveExtPrefs();
  extKnown.delete(id);
  pushExtensions();
}

// ---- Extensions through sync ----------------------------------------------------------
// Chrome Web Store extensions are synced by ID, with whether they're on. Another device gets
// them from the Chrome Web Store itself. Extensions loaded from a folder aren't synced.
let extReady = false; // installed extensions found and loaded
const extSyncing = new Map(); // id -> when an install from sync was started (so it isn't started twice)
function localExtensionsForSync() {
  return [...extKnown.values()].filter((info) => info.store).map((info) => ({
    id: info.id, name: extensionName(info), enabled: !extPrefs.disabled.includes(info.id), modified: extPrefs.changed[info.id] || 0,
  }));
}
function applySyncedExtensions(list, removals) {
  if (!extReady || !Array.isArray(list)) return; // extensions are still starting (they sync once they're ready)
  const wanted = new Set(list.map((e) => e.id));
  for (const e of list) {
    const info = extKnown.get(e.id);
    if (!info) { installFromSync(e); continue; }
    if (!info.store || e.modified <= (extPrefs.changed[e.id] || 0)) continue;
    const enabled = !extPrefs.disabled.includes(e.id);
    if (enabled !== e.enabled) setExtensionEnabled(e.id, e.enabled, e.modified);
    else { extPrefs.changed[e.id] = e.modified; saveExtPrefs(); }
  }
  // Removed on another device after it was last added or changed here.
  for (const r of removals || []) {
    const info = extKnown.get(r.id);
    if (info?.store && !wanted.has(r.id) && r.removed >= (extPrefs.changed[r.id] || 0)) forgetExtension(r.id, info);
  }
}
async function installFromSync(e) {
  if (Date.now() - (extSyncing.get(e.id) || 0) < 10 * 60e3) return; // started already, or failed a moment ago
  extSyncing.set(e.id, Date.now());
  extPrefs.changed[e.id] = e.modified;
  if (!e.enabled && !extPrefs.disabled.includes(e.id)) extPrefs.disabled.push(e.id);
  saveExtPrefs();
  try {
    const dir = await downloadExtension(e.id, extDir());
    const manifest = readManifest(dir);
    if (!manifest) throw new Error('no manifest');
    extKnown.set(e.id, { id: e.id, path: dir, manifest, store: true });
    if (e.enabled) await loadExtension(extKnown.get(e.id));
    extSyncing.delete(e.id);
    pushExtensions();
  } catch (err) {
    console.error(`Could not add synced extension ${e.id}:`, err.message);
  }
}

// For developers, or extensions that aren't in the Chrome Web Store.
async function loadUnpackedExtension() {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Choose an extension folder', buttonLabel: 'Add Extension', properties: ['openDirectory'],
  });
  uiView?.webContents.focus();
  if (canceled || !filePaths[0]) return;
  const dir = filePaths[0];
  const manifest = readManifest(dir);
  if (!manifest) { dialog.showErrorBox('That folder isn’t an extension', 'An extension folder contains a file named manifest.json.'); return; }
  try {
    const known = extPrefs.unpacked.find((u) => u.path === dir);
    if (known && sessionExtensions().getExtension(known.id)) sessionExtensions().removeExtension(known.id); // reload it
    const ext = await loadExtension({ path: dir });
    extKnown.set(ext.id, { id: ext.id, path: dir, manifest: ext.manifest, store: false });
    extPrefs.unpacked = extPrefs.unpacked.filter((u) => u.path !== dir).concat({ id: ext.id, path: dir });
    extPrefs.disabled = extPrefs.disabled.filter((x) => x !== ext.id);
    saveExtPrefs();
    pushExtensions();
  } catch (err) {
    dialog.showErrorBox('Couldn’t load the extension', err.message);
  }
}

// Open the library menu (bookmarks, downloads, extensions) from a shortcut or the app menu.
function openLibrary(tab) {
  if (!uiView) return;
  uiView.webContents.focus();
  uiView.webContents.send('library-open', tab);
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
    if (topStyle() && !topAuto()) { dock.near = false; return; } // the toolbar is always there
    if (!topStyle()) watchTopBar(x, y, b.width);
    // The dock wakes near the bottom center; a toolbar that hides, at the top edge, and stays
    // while the cursor is on it (or on what's open below it).
    const near = topStyle()
      ? x >= 0 && x <= b.width && y >= -12 && y < (dock.mode === 'top' ? TOOLBAR.height + dock.panel + 6 : TOOLBAR.nearY)
      : x >= 0 && x <= b.width && y <= b.height && y >= b.height - DOCK.nearY && Math.abs(x - (b.width - sidePanelRoom()) / 2) <= DOCK.nearX;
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

let addingTab = false;
let uiBlurAt = 0;
function newTab(url = homeUrl(), { activate = true, restore = null } = {}) {
  const view = new WebContentsView({
    // plugins: Chromium's own PDF viewer, so PDFs open in the tab instead of downloading.
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, plugins: true },
  });
  const wc = view.webContents;
  const wcId = wc.id;
  wc.once('destroyed', () => {
    dropAsks(wcId);
    // The page closed itself (window.close(), e.g. a sign-in or passkey popup when it's done): the
    // tab goes too. (When we close a tab, it's out of the list first, so this does nothing.)
    if (getTab(wcId)) closeTab(wcId);
  });
  const tab = {
    id: wc.id, view, title: 'New Tab', favicon: null, loading: false, themeColor: null,
    failedUrl: null, pendingNewTab: url === NEWTAB_URL,
  };
  setPageBackground(tab, url);
  tabs.push(tab);
  win.contentView.addChildView(view);
  raiseOverlays(); // keep the dock and the top bar on top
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
  wc.on('did-stop-loading', () => {
    tab.loading = false;
    // A reopened tab's page keeps the title from its saved history, so no title event comes.
    const title = wc.getTitle();
    if (title && tab.title === 'New Tab' && wc.getURL() !== NEWTAB_URL) tab.title = title;
    pushState();
    captureThumbSoon(tab);
  });
  wc.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) blocker?.resetCount(wc); // count blocked requests per page
    if (details.isMainFrame && !details.isSameDocument) dropAsks(wc.id);
    if (details.isMainFrame && !details.isSameDocument) setPageBackground(tab, details.url);
    // Going somewhere from a new tab: the page gets the focus, not the address field.
    if (details.isMainFrame && !details.isSameDocument && details.url !== NEWTAB_URL) endAddressHold(tab);
  });
  wc.on('did-navigate', (_e, url) => {
    watchSignIn(tab, url);
    tab.favicon = null;
    tab.pendingNewTab = false;
    if (!url.startsWith('data:')) tab.failedUrl = null;
    recordVisit(url, '');
    uiView?.webContents.send('thumb', { id: tab.id, data: null }); // old snapshot no longer matches
    pushState();
    if (tab.id === activeId) { updateDock(); if (!isNewTabPage(tab)) peekDock(); }
  });
  wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
    if (isMainFrame) watchSignIn(tab, url);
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
  wc.setWindowOpenHandler(({ url, disposition }) => {
    // Cmd/Ctrl-click (or a middle click) opens the link behind this tab; other new windows come forward.
    if (/^https?:/i.test(url)) newTab(url, { activate: disposition !== 'background-tab' });
    return { action: 'deny' };
  });

  // HTML5 fullscreen (e.g. videos): hide the dock.
  wc.on('enter-html-full-screen', () => { isPageFullscreen = true; updateDock(); });
  wc.on('leave-html-full-screen', () => { isPageFullscreen = false; updateDock(); });

  wc.on('context-menu', (_e, params) => showPageContextMenu(wc, params));

  // A new tab keeps the cursor in the address field: see switchTab.
  const holdsAddress = () => tab.id === activeId && tab.holdAddressFocus > Date.now() && !wc.isDestroyed() && isNewTabPage(tab);
  wc.on('focus', () => {
    if (holdsAddress()) setImmediate(() => { if (holdsAddress()) focusAddress({ keep: true }); });
  });
  // A tab opened behind takes the focus when its page starts (Chromium does that even for a hidden
  // page): give it back, so what you type goes where you're looking.
  wc.on('focus', () => {
    if (tab.id === activeId || !tabs.includes(tab)) return;
    setImmediate(() => {
      if (tab.id === activeId || !win || win.isDestroyed()) return;
      // Back to the toolbar if that's what it took the focus from (typing an address, a panel).
      if (dock.editing || Date.now() - uiBlurAt < 150) uiView?.webContents.focus();
      else getTab()?.view.webContents.focus();
    });
  });
  wc.on('input-event', (_e, input) => { if (input.type === 'mouseDown') endAddressHold(tab); });

  addingTab = true;
  try {
    extensions?.addTab(wc, win);
    // Opened behind: the tab you're on stays the active one for extensions too.
    const current = getTab()?.view.webContents;
    if (!activate && current) extensions?.selectTab(current);
  } finally { addingTab = false; }
  // Esc stops a page that's loading (and still reaches the page).
  wc.on('before-input-event', (_e, input) => {
    // Settings is waiting for a shortcut: the keys go to it, not to the menu.
    if (shortcutRecorder === wc.id && input.type === 'keyDown') {
      if (!isSettingsUrl(wc.getURL())) shortcutRecorder = null;
      else {
        _e.preventDefault();
        wc.send('settings-key', { key: input.key, code: input.code, shift: input.shift, control: input.control, alt: input.alt, meta: input.meta });
        return;
      }
    }
    if (input.type === 'keyDown' && input.key === 'Escape' && !input.control && !input.meta && !input.alt && !input.shift && tab.loading) wc.stop();
  });
  if (restore) {
    Promise.resolve().then(() => wc.navigationHistory.restore(restore)).catch(() => { if (!wc.isDestroyed()) wc.loadURL(url); });
  } else wc.loadURL(url);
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
  if (sidePanels.length) { layout(); pushSidePanelHead(); } // a tab's own side panel shows with it
  extensions?.selectTab(tab.view.webContents);
  pushState();
  pushAsk();
  updateDock();
  if (isNewTabPage(tab)) {
    // As its page starts loading, Chromium gives the page focus (once, when its page process starts;
    // even a hidden page does), which would take the cursor out of the address field. For a little
    // while (until you click in the page or go somewhere), the address field keeps what you type
    // and gets the focus back.
    tab.holdAddressFocus = Date.now() + ADDRESS_HOLD_MS;
    focusAddress({ hold: ADDRESS_HOLD_MS });
  } else {
    // Left a new tab (or closed it) while it was keeping the address field: that's over.
    for (const t of tabs) t.holdAddressFocus = 0;
    uiView?.webContents.send('address-hold-end');
    tab.view.webContents.focus();
    peekDock();
  }
}

function closeTab(id = activeId) {
  const i = tabs.findIndex((t) => t.id === id);
  if (i === -1) return;
  const [tab] = tabs.splice(i, 1);
  for (const p of sidePanels.filter((x) => x.tabId === id)) closeSidePanel(p); // its side panel goes with it
  // The page may already be gone (it closed itself): then there's no page to close, and the
  // view no longer has it (view.webContents is undefined).
  const wc = tab.view.webContents;
  const alive = !!wc && !wc.isDestroyed();
  if (alive) rememberClosedTab(tab, i);
  const remove = () => {
    win?.contentView.removeChildView(tab.view);
    if (alive) {
      try { extensions?.removeTab(wc); } catch (err) { console.error('Extensions: removing a tab failed:', err.message); }
      wc.close();
    }
  };
  if (tabs.length === 0) { remove(); win?.close(); return; }
  // Show (and focus) the next tab first: focus given while a view is being taken away is lost.
  if (activeId === id) switchTab(tabs[Math.min(i, tabs.length - 1)].id);
  else pushState();
  remove();
}

// Recently closed tabs, so Cmd/Ctrl+Shift+T brings them back with their back/forward history.
// Kept while the window is open (not saved).
const closedTabs = [];
function rememberClosedTab(tab, index) {
  try {
    const wc = tab.view.webContents;
    const url = wc.getURL();
    if (!url || url === NEWTAB_URL || url === 'about:blank') return;
    const entries = wc.navigationHistory.getAllEntries()
      .filter((e) => !e.url.startsWith('data:'))
      .map(({ url: u, title }) => ({ url: u, title }));
    if (!entries.length) return;
    const active = wc.navigationHistory.getActiveIndex();
    closedTabs.push({ url, index, entries, active: Math.max(0, Math.min(entries.length - 1, active)) });
    if (closedTabs.length > 25) closedTabs.shift();
  } catch { /* a page that never loaded */ }
}
function reopenClosedTab() {
  const c = closedTabs.pop();
  if (!c) return;
  const tab = newTab(c.url, { restore: { entries: c.entries, index: c.active } });
  moveTab(tab.id, c.index);
}
function goToTab(n) {
  // 1–8: that tab; 9: the last one.
  const t = n === 9 ? tabs[tabs.length - 1] : tabs[n - 1];
  if (t && t.id !== activeId) switchTab(t.id);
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

// Move a tab to another place in the row (dragged in the dock or the tab spread, or by the menu).
function moveTab(id, to) {
  const from = tabs.findIndex((t) => t.id === id);
  if (from < 0 || !Number.isInteger(to)) return;
  to = Math.max(0, Math.min(tabs.length - 1, to));
  if (to === from) return;
  const [tab] = tabs.splice(from, 1);
  tabs.splice(to, 0, tab);
  pushState();
}
function moveTabBy(step, id = activeId) {
  const i = tabs.findIndex((t) => t.id === id);
  if (i >= 0) moveTab(id, i + step);
}

function cycleTab(step) {
  if (tabs.length < 2) return;
  const i = tabs.findIndex((t) => t.id === activeId);
  switchTab(tabs[(i + step + tabs.length) % tabs.length].id);
  uiView?.webContents.send('spread-peek');
}

// keep: leave what's typed there as it is (rather than selecting it, to type over).
// hold: for this long, losing focus to the page doesn't end typing in the address field (see switchTab).
const ADDRESS_HOLD_MS = 2500;
function focusAddress({ keep = false, hold = 0 } = {}) {
  if (!uiView) return;
  if (dock.mode === 'tophide') peekDock(); // bring the toolbar back first
  uiView.webContents.focus();
  uiView.webContents.send('focus-address', { keep, hold });
}
function endAddressHold(tab) {
  if (!tab.holdAddressFocus) return;
  tab.holdAddressFocus = 0;
  if (tab.id === activeId) uiView?.webContents.send('address-hold-end');
}

// Turn what the user typed into a URL: a web address, or a search.
function toUrl(input) {
  const text = input.trim();
  if (!text) return null;
  if (/^browser:\/\/settings\/?$/i.test(text)) return SETTINGS_URL;
  if (/^(https?|file|about|data|view-source):/i.test(text)) return text;
  const looksLikeHost = !/\s/.test(text)
    && (/^localhost(:\d+)?(\/|$)/i.test(text)
      || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(text)
      || /^[^\s/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text));
  if (looksLikeHost) return (/^localhost|^\d/.test(text) ? 'http://' : 'https://') + text;
  return searchUrl() + encodeURIComponent(text);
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
  if (isSettingsUrl(url)) return SETTINGS_ADDRESS;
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
      group: extApis?.groupInfo(t.id) || null, // chrome.tabGroups
      controlled: !!extApis?.isDebugging(t.id), // an extension is using chrome.debugger on it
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
    profile: PRIVATE ? { name: 'Private', private: true } : profiles.length > 1 ? { name: currentProfile().name, color: currentProfile().color } : null,
    private: PRIVATE,
    updateReady: !PRIVATE && updater?.state().status === 'ready',
    fullscreen: win.isFullScreen(),
  });
  win.setTitle(windowTitle(active ? active.title || 'New Tab' : ''));
  if (topbar.shown) pushTopBar();
}

// ---- Bookmarks ---------------------------------------------------------------
function toggleBookmark() {
  if (PRIVATE) return; // bookmarks are read-only in a private window
  const wc = getTab()?.view.webContents;
  if (!wc) return;
  const url = wc.getURL();
  if (!/^https?:/.test(url)) return;
  const i = bookmarks.findIndex((b) => b.url === url);
  if (i >= 0) removeBookmark(url);
  else {
    const now = Date.now();
    bookmarks.push({ title: wc.getTitle() || url, url, added: now, modified: now });
    syncState.bookmarkDeletions = syncState.bookmarkDeletions.filter((d) => d.url !== url);
    bookmarksChanged();
    syncSoon();
  }
}

function removeBookmark(url) {
  bookmarks = bookmarks.filter((b) => b.url !== url);
  // Remember the removal, so sync removes it on your other devices too.
  syncState.bookmarkDeletions = syncState.bookmarkDeletions.filter((d) => d.url !== url).concat({ url, deleted: Date.now() });
  saveSyncState();
  bookmarksChanged();
  syncSoon();
}

function bookmarksChanged() {
  saveBookmarks();
  pushState();
  pushBookmarks();
  refreshStartPages();
  pushSettingsPage(); // its list of folders for the start page
}

// The library menu lists bookmarks, with the site icon remembered from history.
function pushBookmarks() {
  const icons = new Map(history.filter((h) => h.favicon).map((h) => [h.url, h.favicon]));
  const originIcon = (url) => {
    try {
      const origin = new URL(url).origin;
      return history.find((h) => h.favicon && h.url.startsWith(origin))?.favicon || null;
    } catch { return null; }
  };
  uiView?.webContents.send('bookmarks', bookmarks.map((b) => ({
    title: b.title, url: b.url, folder: b.folder || [], favicon: icons.get(b.url) || originIcon(b.url),
  })));
}

// ---- Bookmark folders ----------------------------------------------------------
// A bookmark's folder is a path of names (b.folder, e.g. ["Work", "Projects"]; none: the top
// level). A folder exists while something is in it.
const folderOf = (b) => b.folder || [];
const inFolder = (b, path) => path.every((n, i) => folderOf(b)[i] === n);
const samePath = (a, b) => a.length === b.length && a.every((n, i) => n === b[i]);
function allFolders() {
  const seen = new Map();
  for (const b of bookmarks) {
    const f = folderOf(b);
    for (let i = 1; i <= f.length; i++) seen.set(f.slice(0, i).join('\u001f'), f.slice(0, i));
  }
  return [...seen.values()].sort((a, b) => a.join(' › ').localeCompare(b.join(' › '), undefined, { sensitivity: 'base' }));
}
function setFolder(b, path, now) {
  const clean = Sync.cleanFolder(path);
  if (clean.length) b.folder = clean; else delete b.folder;
  b.modified = now;
}
function moveBookmark(url, path) {
  const b = bookmarks.find((x) => x.url === url);
  if (!b || samePath(folderOf(b), Sync.cleanFolder(path))) return;
  setFolder(b, path, Date.now());
  bookmarksChanged();
  syncSoon();
}
function renameFolder(path, name) {
  name = String(name || '').trim().slice(0, 200);
  if (!path.length || !name || name === path[path.length - 1]) return;
  const now = Date.now();
  for (const b of bookmarks) {
    if (inFolder(b, path)) setFolder(b, [...path.slice(0, -1), name, ...folderOf(b).slice(path.length)], now);
  }
  // The start page shows this folder (or one inside it)? Follow the new name.
  const start = parseFolder(getSetting('startFolder'));
  if (start && path.every((n, i) => start[i] === n)) {
    setSetting('startFolder', JSON.stringify([...path.slice(0, -1), name, ...start.slice(path.length)]));
  }
  bookmarksChanged();
  syncSoon();
}
async function deleteFolder(path) {
  const inside = bookmarks.filter((b) => inFolder(b, path));
  if (!inside.length) return;
  dock.menuOpen = true;
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', buttons: ['Cancel', 'Delete'], defaultId: 0, cancelId: 0,
    message: `Delete the folder “${path[path.length - 1]}”?`,
    detail: `The ${inside.length === 1 ? 'bookmark' : `${inside.length} bookmarks`} in it will be removed too.`,
  });
  dock.menuOpen = false; updateDock();
  uiView?.webContents.focus();
  if (response !== 1) return;
  const now = Date.now();
  const gone = new Set(inside.map((b) => b.url));
  bookmarks = bookmarks.filter((b) => !gone.has(b.url));
  syncState.bookmarkDeletions = syncState.bookmarkDeletions.filter((d) => !gone.has(d.url))
    .concat([...gone].map((url) => ({ url, deleted: now })));
  saveSyncState();
  bookmarksChanged();
  syncSoon();
}
async function openFolderInTabs(path) {
  const inside = bookmarks.filter((b) => inFolder(b, path));
  if (inside.length > 20) {
    dock.menuOpen = true;
    const { response } = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Cancel', 'Open'], defaultId: 1, cancelId: 0,
      message: `Open ${inside.length} tabs?`,
    });
    dock.menuOpen = false; updateDock();
    if (response !== 1) return;
  }
  for (const b of inside) newTab(b.url, { activate: false });
}
// "Move to" lists every folder; "New Folder…" asks for a name in the library (see ui.js).
function moveMenu(b, here) {
  const cur = folderOf(b);
  return [
    { label: 'Bookmarks (top level)', type: 'checkbox', checked: !cur.length, click: () => moveBookmark(b.url, []) },
    ...allFolders().map((f) => ({ label: f.join(' › '), type: 'checkbox', checked: samePath(f, cur), click: () => moveBookmark(b.url, f) })),
    { type: 'separator' },
    { label: 'New Folder…', click: () => uiView?.webContents.send('bm-prompt', { kind: 'newFolder', url: b.url, parent: here }) },
  ];
}
function showBookmarkMenu({ url, here }) {
  const b = bookmarks.find((x) => x.url === url);
  if (!b) return;
  here = Sync.cleanFolder(here);
  dock.menuOpen = true;
  Menu.buildFromTemplate([
    { label: 'Open in New Tab', click: () => newTab(b.url, { activate: false }) },
    { type: 'separator' },
    { label: 'Move to', submenu: moveMenu(b, here) },
    { type: 'separator' },
    { label: 'Remove Bookmark', click: () => removeBookmark(b.url) },
  ]).popup({ callback: () => { dock.menuOpen = false; updateDock(); uiView?.webContents.focus(); } });
}
function showFolderMenu(path) {
  path = Sync.cleanFolder(path);
  const count = bookmarks.filter((b) => inFolder(b, path)).length;
  if (!path.length || !count) return;
  dock.menuOpen = true;
  Menu.buildFromTemplate([
    { label: `Open All (${count}) in New Tabs`, click: () => openFolderInTabs(path) },
    { type: 'separator' },
    { label: 'Rename…', click: () => uiView?.webContents.send('bm-prompt', { kind: 'rename', path }) },
    { label: 'Delete Folder…', click: () => deleteFolder(path) },
  ]).popup({ callback: () => { dock.menuOpen = false; updateDock(); uiView?.webContents.focus(); } });
}

function openUrl(url, { inNewTab = false } = {}) {
  if (!/^https?:/i.test(String(url))) return;
  const tab = getTab();
  if (inNewTab || !tab) { newTab(url, { activate: !inNewTab }); return; }
  tab.view.webContents.loadURL(url);
  tab.view.webContents.focus();
}

// The new-tab page shows what you chose in Settings (startShows): the top-level bookmarks (what
// was on another browser's bookmarks bar, if imported), one bookmark folder, your most visited
// sites, or nothing. It has no access to Node or IPC, so main hands it the list (as plain JSON
// data) after it loads, with what to say if the list is empty.
function startPageContent() {
  const pick = ({ title, url }) => ({ title, url });
  switch (getSetting('startShows')) {
    case 'none': return { items: [], empty: null };
    case 'mostVisited': {
      // One per site, the page you visit most there; the most visited sites first.
      const best = new Map();
      for (const h of history) {
        let host;
        try { host = new URL(h.url).host; } catch { continue; }
        const cur = best.get(host);
        if (!cur || h.visits > cur.visits) best.set(host, h);
      }
      const items = [...best.values()].sort((a, b) => b.visits - a.visits || b.last - a.last).slice(0, 12).map(pick);
      return { items, empty: 'The sites you visit most will appear here.' };
    }
    case 'folder': {
      const path = parseFolder(getSetting('startFolder')) || [];
      const items = path.length ? bookmarks.filter((b) => samePath(folderOf(b), path)).map(pick) : [];
      return { items, empty: path.length ? `The folder “${path.join(' › ')}” is empty. Choose another in Settings.` : 'Choose a bookmark folder for this page in Settings.' };
    }
    default:
      return { items: bookmarks.filter((b) => !b.folder?.length).map(pick), empty: 'Bookmark a page with the star next to its address and it will appear here.' };
  }
}
function refreshStartPages() {
  for (const t of tabs) {
    if (t.view.webContents.getURL() === NEWTAB_URL) showFavorites(t.view.webContents);
  }
}
function showFavorites(wc) {
  const { items, empty } = startPageContent();
  // The page leaves room for the dock's search field in the middle, unless the toolbar is at the top.
  wc.executeJavaScript(`document.documentElement.dataset.toolbar = ${JSON.stringify(getSetting('toolbar'))}; window.showFavorites && window.showFavorites(${JSON.stringify(items)}, ${JSON.stringify(empty)})`).catch(() => {});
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
  // Only the trusted UI may drive tabs; the top bar only has the window buttons.
  const fromTopBar = topView && event.sender === topView.webContents;
  // The side panel's header: its close button, and "Stop" while its extension controls the tab.
  if (sidePanelHead && event.sender === sidePanelHead.webContents) {
    const p = visibleSidePanel();
    if (action === 'sidePanelClose') closeVisibleSidePanel();
    if (action === 'sidePanelStop' && p && activeId != null) extApis?.detach(activeId);
    return;
  }
  if (fromTopBar ? !['winClose', 'winMinimize', 'winMaximize'].includes(action) : event.sender !== uiView?.webContents) return;
  const wc = getTab()?.view.webContents;
  switch (action) {
    case 'navigate': {
      const newOne = typeof arg === 'object' && arg?.newTab;
      const url = toUrl(String(typeof arg === 'object' ? arg?.text || '' : arg || ''));
      if (url && newOne) newTab(url);
      else if (url && wc) { wc.loadURL(url); wc.focus(); }
      break;
    }
    case 'back': wc?.navigationHistory.goBack(); break;
    case 'forward': wc?.navigationHistory.goForward(); break;
    case 'reload': reloadTab(); break;
    case 'stop': wc?.stop(); break;
    case 'newTab': newTab(); break;
    case 'closeTab': closeTab(Number(arg) || activeId); break;
    case 'switchTab': switchTab(Number(arg)); break;
    case 'tabMenu': showTabMenu(Number(arg)); break;
    case 'moveTab': moveTab(Number(arg?.id), Number(arg?.to)); break;
    case 'tabDragging': dock.dragging = !!arg; updateDock(); break;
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
    case 'menuOpened': pushBookmarks(); pushDownloads(true); pushExtensions(); break;
    case 'openUrl': openUrl(arg?.url, { inNewTab: !!arg?.newTab }); break;
    case 'removeBookmark': removeBookmark(String(arg)); break;
    case 'bookmarkMenu': showBookmarkMenu({ url: String(arg?.url), here: arg?.here }); break;
    case 'folderMenu': showFolderMenu(arg); break;
    case 'moveBookmark': moveBookmark(String(arg?.url), arg?.folder); break;
    case 'renameFolder': renameFolder(Sync.cleanFolder(arg?.path), arg?.name); break;
    case 'extActivate': activateExtension(String(arg?.id), arg?.rect); break;
    case 'extToggle': setExtensionEnabled(String(arg?.id), !!arg?.enabled); break;
    case 'extMenu': showExtensionMenu(String(arg)); break;
    case 'extGet': newTab(WEB_STORE_URL); break;
    case 'extLoadUnpacked': loadUnpackedExtension(); break;
    case 'openSettings': openSettings(/^[a-z]+$/.test(String(arg)) ? String(arg) : ''); break;
    case 'profileMenu': showProfileMenu(); break;
    case 'pageMenu': openPageMenu(); break;
    case 'pageMenuClosed': pageMenuOpen = false; break;
    case 'siteAnswer': answerAsk(arg?.id, String(arg?.answer)); break;
    case 'historyList': historyQuery = String(arg?.q ?? ''); pushHistoryList(true); break;
    case 'historyClosed': historyQuery = null; break;
    case 'historyRemove': removeFromHistory(String(arg)); break;
    case 'historyClear': openSettings('privacy'); break;
    case 'pageMenuAction': pageMenuAction(String(arg)); break;
    case 'winMaximize': if (win) { if (win.isMaximized()) win.unmaximize(); else win.maximize(); } break;
  }
});

ipcMain.handle('suggest', (event, query) => {
  if (event.sender !== uiView?.webContents) return { items: [] };
  return suggest(query);
});

// ---- Profiles: opening, adding, renaming, removing ------------------------------------
function launchProfile(id) {
  if (id === PROFILE) { showWindow(); return; }
  // On a Mac, through the profile's own app (see profileicons.js), so it shows in the Dock as that app.
  const own = IS_MAC && profileApp(id);
  if (own) {
    const child = require('child_process').spawn('/usr/bin/open', [own], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return;
  }
  Profiles.launch(id, {
    exe: process.execPath,
    appArgs: [...(app.isPackaged ? [] : [app.getAppPath()]), ...(PROFILES_DIR_ARG ? [PROFILES_DIR_ARG] : [])],
  });
}
function openPrivateWindow() {
  const exe = process.env.APPIMAGE || process.execPath;
  const args = [...(app.isPackaged ? [] : [app.getAppPath()]),
    `${PRIVATE_ARG}${PRIVATE ? PRIVATE_OF : app.getPath('userData')}`, `${PRIVATE_BASE_ARG}${PRIVATE ? SHARED_BASE : PROFILE_BASE}`];
  const child = require('child_process').spawn(exe, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}
// A small helper (this app's own runtime, as plain Node) waits for this process to end, then
// deletes the private window's folder, retrying while Windows still has files open.
function deletePrivateDataAfterExit() {
  const script = `
    const fs = require('fs'); const [pid, dir] = process.argv.slice(-2);
    const alive = () => { try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code === 'EPERM'; } };
    let n = 0;
    const tick = () => {
      if (alive() && n++ < 300) return setTimeout(tick, 200);
      let tries = 0;
      const rm = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { if (tries++ < 20) setTimeout(rm, 500); } };
      rm();
    };
    tick();`;
  try {
    const child = require('child_process').spawn(process.execPath, ['-e', script, String(process.pid), app.getPath('userData')], {
      detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    child.unref();
  } catch { /* deleted the next time Eclipse starts */ }
}
// Delete the data of a private window that couldn't delete it itself (on Windows, files still in
// use when it closed; or the app was stopped). Only folders whose window is no longer open.
function cleanPrivateLeftovers() {
  const tmp = require('os').tmpdir();
  let names = [];
  try { names = fs.readdirSync(tmp).filter((n) => n.startsWith(PRIVATE_DIR_PREFIX)); } catch { return; }
  for (const n of names) {
    const dir = path.join(tmp, n);
    if (dir === app.getPath('userData')) continue;
    let pid = 0;
    try { pid = Number(fs.readFileSync(path.join(dir, 'profile.pid'), 'utf8')); } catch { /* none */ }
    let alive = false;
    if (pid > 0) { try { process.kill(pid, 0); alive = true; } catch (err) { alive = err.code === 'EPERM'; } }
    if (!alive) fs.rm(dir, { recursive: true, force: true }, () => {});
  }
}
function showWindow() {
  if (!win) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
// Another instance changed the list (or this one did): update menus, titles and Settings.
function profilesChanged() {
  profiles = Profiles.list(PROFILE_BASE);
  buildMenu();
  pushState();
  pushSettingsPage();
  applyProfileIcon(); // its name or color may have changed
}

// ---- Each profile's own icon and launcher (see profileicons.js) ----------------------
// The Eclipse icon with a badge: a circle in the profile's color, with its initial. Drawn in the
// dock's page (it has a canvas), as PNGs of the sizes asked for.
function drawProfileBadges(src, color, letter, sizes) {
  return (async () => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const out = [];
    for (const size of sizes) {
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, size, size);
      const r = size * 0.24;
      const cx = size - r - size * 0.03;
      const cy = size - r - size * 0.03;
      g.beginPath(); g.arc(cx, cy, r + Math.max(1, size * 0.035), 0, Math.PI * 2); g.fillStyle = '#ffffff'; g.fill();
      g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fillStyle = color; g.fill();
      if (size >= 24) {
        g.fillStyle = '#ffffff';
        g.font = `700 ${Math.round(r * 1.2)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(letter, cx, cy + r * 0.07);
      }
      out.push({ size, data: c.toDataURL('image/png').split(',')[1] });
    }
    return out;
  })();
}
let appIconData = null;
async function profileIconPngs(profile, sizes) {
  if (!uiView || uiView.webContents.isDestroyed()) return null;
  appIconData ??= `data:image/png;base64,${fs.readFileSync(path.join(__dirname, 'build', 'icon.png')).toString('base64')}`;
  const letter = ([...profile.name][0] || '?').toUpperCase();
  const args = [appIconData, profile.color, letter, sizes].map((a) => JSON.stringify(a)).join(', ');
  const out = await uiView.webContents.executeJavaScript(`(${drawProfileBadges.toString()})(${args})`);
  return out.map((o) => ({ size: o.size, buf: Buffer.from(o.data, 'base64') }));
}
const ICON_SIZES = { win32: [16, 24, 32, 48, 64, 256], darwin: [128, 256, 512, 1024], linux: [256] };
// Writes the profile's icon files into its own folder: icon.png, and icon.ico or icon.icns.
async function writeProfileIcons(profile) {
  const sizes = ICON_SIZES[process.platform] || ICON_SIZES.linux;
  const pngs = await profileIconPngs(profile, [...new Set([...sizes, 256])]);
  if (!pngs) return null;
  const dir = path.join(Profiles.dirFor(PROFILE_BASE, profile.id), 'Icon');
  fs.mkdirSync(dir, { recursive: true });
  const files = { png: path.join(dir, 'icon.png') };
  fs.writeFileSync(files.png, pngs.find((p) => p.size === 256).buf);
  if (process.platform === 'win32') fs.writeFileSync(files.ico = path.join(dir, 'icon.ico'), ProfileIcons.ico(pngs.filter((p) => sizes.includes(p.size))));
  if (process.platform === 'darwin') fs.writeFileSync(files.icns = path.join(dir, 'icon.icns'), ProfileIcons.icns(pngs.filter((p) => sizes.includes(p.size))));
  return { files, pngs };
}

// This window: the badged icon in the taskbar or Dock (not for the first profile, which is plain
// Eclipse). On Windows, pinning the taskbar button keeps this profile.
let profileIconKey = '';
async function applyProfileIcon() {
  if (!win || PROFILE === Profiles.DEFAULT_ID) return;
  const p = currentProfile();
  const key = `${p.name}|${p.color}`;
  if (key === profileIconKey) return;
  profileIconKey = key;
  try {
    const made = await writeProfileIcons(p);
    if (!made || !win) return;
    const big = made.pngs.reduce((a, b) => (b.size > a.size ? b : a));
    if (IS_MAC) app.dock?.setIcon(nativeImage.createFromBuffer(big.buf));
    else win.setIcon(nativeImage.createFromBuffer(made.pngs.find((x) => x.size === 256).buf));
    if (IS_WIN && !PRIVATE) {
      const launch = profileLaunchCommand(p.id);
      win.setAppDetails?.({
        appId: ProfileIcons.appUserModelId(APP_ID, p.id),
        appIconPath: made.files.ico, appIconIndex: 0,
        relaunchCommand: [launch.exe, ...launch.args].map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' '),
        relaunchDisplayName: ProfileIcons.displayName(APP_NAME, p),
      });
    }
  } catch (err) { console.error('Profile icon:', err.message); profileIconKey = ''; }
}

// How to start a profile: the installed app (or the AppImage) with its profile argument.
function profileLaunchCommand(id) {
  return { exe: process.env.APPIMAGE || process.execPath, args: [`${Profiles.ARG}${id}`] };
}

// Launchers: "Eclipse (Work)" in the Start menu (Windows), ~/Applications (Mac) or the app list
// (Linux), one for each profile but the first (that's Eclipse itself). Made for an installed copy;
// ECLIPSE_LAUNCHERS_TEST (tests only) makes them in a test folder instead.
const LAUNCHERS_FILE = 'launchers.json';
// A Mac profile's own app, if it's been made.
function profileApp(id) {
  const where = launcherPlaces();
  const p = profiles.find((q) => q.id === id);
  if (!where || !p || id === Profiles.DEFAULT_ID) return null;
  const file = ProfileIcons.launcherPath(where, process.platform, APP_NAME, p, '');
  return fs.existsSync(path.join(file, 'Contents', 'MacOS', 'launch')) ? file : null;
}
function launcherPlaces() {
  const test = process.env.ECLIPSE_LAUNCHERS_TEST;
  if (!app.isPackaged && !test) return null;
  if (process.platform === 'linux' && !process.env.APPIMAGE && !test) return null; // a .deb has its own menu entry
  return ProfileIcons.places({
    platform: process.platform, home: test || require('os').homedir(), appData: test || app.getPath('appData'),
    xdgDataHome: test ? null : process.env.XDG_DATA_HOME,
  });
}
let launchersBusy = Promise.resolve();
function syncProfileLaunchers() {
  launchersBusy = launchersBusy.then(syncProfileLaunchersNow, syncProfileLaunchersNow);
  return launchersBusy;
}
async function syncProfileLaunchersNow() {
  const where = launcherPlaces();
  if (!where || PRIVATE || !uiView) return;
  const record = path.join(PROFILE_BASE, LAUNCHERS_FILE);
  let made = [];
  let byId = {}; // profile → its launcher's path, so a renamed profile's launcher is moved, not remade
  try { ({ paths: made = [], byId = {} } = JSON.parse(fs.readFileSync(record, 'utf8'))); } catch { /* none yet */ }
  const want = [];
  const wantById = {};
  for (const p of Profiles.list(PROFILE_BASE)) {
    if (p.id === Profiles.DEFAULT_ID) continue;
    const file = ProfileIcons.launcherPath(where, process.platform, APP_NAME, p, DESKTOP_FILE.replace(/\.desktop$/, ''));
    want.push(file);
    wantById[p.id] = file;
    try {
      const icons = await writeProfileIcons(p);
      if (!icons) continue;
      const name = ProfileIcons.displayName(APP_NAME, p);
      const launch = profileLaunchCommand(p.id);
      fs.mkdirSync(where.dir, { recursive: true });
      if (process.platform === 'win32') {
        shell.writeShortcutLink(file, 'replace', {
          target: launch.exe, args: launch.args.join(' '), description: `Opens the profile ${p.name}`,
          icon: icons.files.ico, iconIndex: 0, appUserModelId: ProfileIcons.appUserModelId(APP_ID, p.id),
        }) || shell.writeShortcutLink(file, 'create', {
          target: launch.exe, args: launch.args.join(' '), description: `Opens the profile ${p.name}`,
          icon: icons.files.ico, iconIndex: 0, appUserModelId: ProfileIcons.appUserModelId(APP_ID, p.id),
        });
      } else if (process.platform === 'darwin') {
        ProfileIcons.writeMacLauncher(where.dir, {
          name, bundleId: ProfileIcons.appUserModelId(APP_ID, p.id), args: launch.args, version: app.getVersion(),
          executable: fs.realpathSync(process.execPath), icnsBuf: fs.readFileSync(icons.files.icns),
          previous: byId[p.id] || null,
        });
      } else {
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, ProfileIcons.desktopEntry({ name, exec: launch.exe, args: launch.args, icon: icons.files.png, comment: `Opens the profile ${p.name}` }), { mode: 0o755 });
        fs.renameSync(tmp, file);
      }
    } catch (err) { console.error('Profile launcher:', err.message); }
  }
  // Take away launchers of profiles that were removed or renamed.
  for (const old of made) if (!want.includes(old)) fs.rmSync(old, { recursive: true, force: true });
  try { fs.writeFileSync(record, JSON.stringify({ paths: want, byId: wantById }, null, 2)); } catch { /* next time */ }
}
function profileMenuItems() {
  return [
    ...profiles.map((p) => ({ label: p.name, type: 'checkbox', checked: p.id === PROFILE, click: () => launchProfile(p.id) })),
    { type: 'separator' },
    { id: 'add-profile', label: 'Add Profile…', click: () => openSettings('profiles') },
    { label: 'Manage Profiles…', click: () => openSettings('profiles') },
  ];
}
function showProfileMenu() {
  if (!win) return;
  dock.menuOpen = true;
  updateDock();
  const items = PRIVATE ? [
    { label: 'Private window', enabled: false },
    { label: 'History, cookies and sign-ins are deleted when it closes.', enabled: false },
    { type: 'separator' },
    { label: 'New Private Window', click: openPrivateWindow },
    { label: 'Close Private Window', click: () => app.quit() },
  ] : profileMenuItems();
  Menu.buildFromTemplate(items).popup({ window: win, callback: () => { dock.menuOpen = false; updateDock(); } });
}
function profilesPageState() {
  return {
    current: PROFILE,
    colors: Profiles.COLORS,
    list: profiles.map((p) => ({
      ...p, first: p.id === Profiles.DEFAULT_ID, open: p.id === PROFILE || Profiles.isRunning(PROFILE_BASE, p.id),
      sync: profileSyncSummary(p.id),
    })),
  };
}
// Where a profile on this computer syncs (each profile has its own sync): null if it doesn't.
function profileSync(id) {
  if (id === PROFILE) return syncState.folder ? { folder: syncState.folder, dirName: Sync.folderName() } : null;
  try {
    const st = JSON.parse(fs.readFileSync(path.join(Profiles.dirFor(PROFILE_BASE, id), 'sync.json'), 'utf8'));
    return st.folder ? { folder: st.folder, dirName: st.dirName || Profiles.syncFolderName(PROFILE_BASE, id, Sync.FOLDER_NAME) } : null;
  } catch { return null; }
}
function profileSyncSummary(id) {
  const s = profileSync(id);
  return s ? { folder: s.folder, place: path.basename(s.folder), group: syncGroupLabel(s.dirName) } : null;
}
// "Eclipse Sync" -> "Main"; "Eclipse Sync (Work)" -> "Work".
function syncGroupLabel(dirName) {
  const m = /^Eclipse Sync \((.+)\)$/.exec(dirName || '');
  return m ? m[1] : 'Main';
}
function addProfile(name) {
  const r = Profiles.add(PROFILE_BASE, name);
  if (r.error) return { error: r.error };
  profilesChanged();
  // Open it once its own app exists (on a Mac it opens through that).
  syncProfileLaunchers().finally(() => launchProfile(r.profile.id));
  return { ok: true };
}
function renameProfile(id, name) {
  const r = Profiles.rename(PROFILE_BASE, id, name);
  if (!r.error) { profilesChanged(); syncProfileLaunchers(); }
  return r.error ? { error: r.error } : { ok: true };
}
function setProfileColor(id, color) {
  const r = Profiles.setColor(PROFILE_BASE, id, color);
  if (!r.error) { profilesChanged(); syncProfileLaunchers(); }
  return r.error ? { error: r.error } : { ok: true };
}
async function removeProfile(id) {
  const p = profiles.find((q) => q.id === id);
  if (!p) return { error: 'That profile no longer exists.' };
  if (id === PROFILE) return { error: 'This is the profile you’re using. Remove it from another profile’s window.' };
  if (Profiles.isRunning(PROFILE_BASE, id)) return { error: `“${p.name}” is open. Close its window first.` };
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    message: `Remove the profile “${p.name}”?`,
    detail: 'Its bookmarks, history, sign-ins, extensions and settings on this computer will be deleted. Anything it synced stays in its sync folder.',
    buttons: ['Remove', 'Cancel'], defaultId: 1, cancelId: 1,
  });
  if (response !== 0) return { cancelled: true };
  const r = Profiles.remove(PROFILE_BASE, id);
  if (r.error) return { error: r.error };
  profilesChanged();
  syncProfileLaunchers();
  return { ok: true };
}

function showTabMenu(id) {
  if (!getTab(id)) return;
  dock.menuOpen = true;
  const i = tabs.findIndex((t) => t.id === id);
  Menu.buildFromTemplate([
    { label: 'Move Tab Left', enabled: i > 0, click: () => moveTabBy(-1, id) },
    { label: 'Move Tab Right', enabled: i < tabs.length - 1, click: () => moveTabBy(1, id) },
    { type: 'separator' },
    { label: 'Close Tab', click: () => closeTab(id) },
    { label: 'Close Other Tabs', enabled: tabs.length > 1, click: () => closeOtherTabs(id) },
    { type: 'separator' },
    { label: 'Reopen Closed Tab', enabled: closedTabs.length > 0, click: reopenClosedTab },
  ]).popup({ callback: () => { dock.menuOpen = false; updateDock(); } });
}

// ---- Right-click menu inside web pages --------------------------------------
function showPageContextMenu(wc, p) {
  const items = [];
  if (p.linkURL && wc.getURL() === NEWTAB_URL && ['bookmarks', 'folder'].includes(getSetting('startShows')) && bookmarks.some((b) => b.url === p.linkURL)) {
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
      { label: `Search for “${q}”`, click: () => newTab(searchUrl() + encodeURIComponent(p.selectionText.trim())) },
      { type: 'separator' },
    );
  }
  const extItems = extensions ? extensions.getContextMenuItems(wc, p) : [];
  if (extItems.length) items.push(...extItems, { type: 'separator' });
  items.push(
    { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
    { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
    { label: 'Reload', click: () => wc.reload() },
    { type: 'separator' },
    { label: 'Print…', click: () => printPage(wc) },
    { label: 'Save as PDF…', click: () => savePageAsPdf(wc) },
    { type: 'separator' },
    { label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) },
  );
  Menu.buildFromTemplate(items).popup();
}

// ---- Application menu (also provides the keyboard shortcuts) ----------------
// A key that works without its own line in the menu (another key for something already there).
const hidden = (label, accelerator, click) => ({ label, accelerator, click, visible: false, acceleratorWorksWhenHidden: true });

// The keyboard shortcuts, for Help › Keyboard Shortcuts (a section of Settings). Made from the
// menu, so the list always matches what the keys do.
let menuShortcuts = [];
const KEY_WORDS_MAC = { Cmd: '⌘', CmdOrCtrl: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Left: '←', Right: '→', Up: '↑', Down: '↓', Plus: '+', Delete: '⌦', Backspace: '⌫', PageUp: 'Page Up', PageDown: 'Page Down', Tab: '⇥', Enter: '↩', Escape: 'Esc' };
const KEY_WORDS = { CmdOrCtrl: 'Ctrl', Cmd: 'Ctrl', Left: '←', Right: '→', Up: '↑', Down: '↓', Plus: '+', PageUp: 'Page Up', PageDown: 'Page Down', Escape: 'Esc' };
function keyLabel(accelerator) {
  const parts = accelerator.split(/\+(?!$)/);
  // Cmd+} is Shift+Cmd+].
  const shifted = { '}': ']', '{': '[' }[parts[parts.length - 1]];
  if (shifted) parts.splice(-1, 1, 'Shift', shifted);
  if (IS_MAC) {
    const order = ['Ctrl', 'Alt', 'Shift', 'Cmd', 'CmdOrCtrl'];
    const mods = parts.filter((k) => order.includes(k)).sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const keys = parts.filter((k) => !order.includes(k));
    return [...mods, ...keys].map((k) => KEY_WORDS_MAC[k] ?? k).join('');
  }
  return parts.map((k) => KEY_WORDS[k] ?? k).join('+');
}
function shortcutList(template) {
  const groups = [];
  for (const top of template) {
    if (!Array.isArray(top.submenu)) continue;
    const name = top.role === 'appMenu' ? APP_NAME : top.label;
    const items = [];
    const add = (label, key) => {
      const row = items.find((r) => r.label === label);
      if (row) { if (!row.keys.includes(key)) row.keys.push(key); } else items.push({ label, keys: [key] });
    };
    for (const it of top.submenu) {
      if (!it.accelerator || !it.label) continue;
      const label = it.label.replace(/…$/, '');
      if (/^Tab \d$/.test(label)) { add('Go to Tab 1–8', IS_MAC ? '⌘1 – ⌘8' : 'Ctrl+1 – Ctrl+8'); continue; }
      add(label === 'Last Tab' ? 'Go to Last Tab' : label, keyLabel(it.accelerator));
    }
    if (items.length) groups.push({ name, items });
  }
  // Keys that aren't in the menu.
  groups.push({ name: 'In the address field', items: [
    { label: 'Go to the address or search', keys: [IS_MAC ? '↩' : 'Enter'] },
    { label: 'Open it in a new tab', keys: [IS_MAC ? '⌘↩' : 'Alt+Enter'] },
    { label: 'Pick a suggestion', keys: ['↑', '↓'] },
    { label: 'Back to the page', keys: ['Esc'] },
  ] });
  groups.push({ name: 'On a page', items: [
    { label: 'Stop loading', keys: ['Esc'] },
    { label: 'Open a link in a new tab', keys: [IS_MAC ? '⌘-click' : 'Ctrl+click'] },
  ] });
  return groups;
}

function buildMenu() {
  const template = [
    ...(IS_MAC ? [{
      role: 'appMenu',
      submenu: [
        { role: 'about' },
        ...(PRIVATE ? [] : [{ id: 'check-updates', label: 'Check for Updates…', click: checkForUpdatesNow }]),
        { type: 'separator' },
        { id: 'settings', label: 'Settings…', accelerator: 'Cmd+,', click: () => openSettings() },
        { type: 'separator' }, { role: 'services' }, { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => newTab() },
        { id: 'new-private', label: 'New Private Window', accelerator: 'CmdOrCtrl+Shift+N', click: openPrivateWindow },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => closeTab() },
        ...(IS_MAC ? [] : [hidden('Close Tab', 'Ctrl+F4', () => closeTab())]),
        { id: 'reopen-tab', label: 'Reopen Closed Tab', accelerator: 'CmdOrCtrl+Shift+T', click: reopenClosedTab },
        { type: 'separator' },
        { label: 'Open Location…', accelerator: 'CmdOrCtrl+L', click: () => focusAddress() },
        hidden('Open Location…', 'F6', () => focusAddress()),
        ...(IS_MAC ? [] : ['Alt+D', 'Ctrl+E', 'Ctrl+K'].map((k) => hidden('Open Location…', k, () => focusAddress()))),
        { type: 'separator' },
        { id: 'print', label: 'Print…', accelerator: 'CmdOrCtrl+P', click: () => printPage() },
        { id: 'save-pdf', label: 'Save as PDF…', accelerator: 'CmdOrCtrl+Shift+P', click: () => savePageAsPdf() },
        { type: 'separator' },
        ...(IS_MAC ? [] : [{ id: 'settings', label: 'Settings', accelerator: 'Ctrl+,', click: () => openSettings() }, { type: 'separator' }]),
        IS_MAC ? { role: 'close', label: 'Close Window', accelerator: 'Cmd+Shift+W' } : { role: 'quit' },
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
        hidden('Reload', 'F5', () => reloadTab()),
        ...(IS_MAC ? [] : [hidden('Hard Reload', 'Ctrl+F5', () => reloadTab(true))]),
        { label: 'Hard Reload', accelerator: 'CmdOrCtrl+Shift+R', click: () => reloadTab(true) },
        { type: 'separator' },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => zoom(0.5) },
        hidden('Zoom In', 'CmdOrCtrl+Plus', () => zoom(0.5)),
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => zoom(-0.5) },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => zoom(0) },
        { type: 'separator' },
        { label: 'Developer Tools', accelerator: IS_MAC ? 'Alt+Cmd+I' : 'Ctrl+Shift+I', click: () => getTab()?.view.webContents.toggleDevTools() },
        ...(IS_MAC ? [] : [hidden('Developer Tools', 'F12', () => getTab()?.view.webContents.toggleDevTools())]),
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { id: 'show-downloads', label: 'Downloads', accelerator: IS_MAC ? 'Cmd+Shift+J' : 'Ctrl+J', click: () => openLibrary('downloads') },
        { id: 'show-extensions', label: 'Extensions', click: () => openLibrary('extensions') },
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
        ...[...(IS_MAC ? ['Alt+Cmd+Right', 'Cmd+}'] : []), 'Ctrl+PageDown'].map((k) => hidden('Next Tab', k, () => cycleTab(1))),
        ...[...(IS_MAC ? ['Alt+Cmd+Left', 'Cmd+{'] : []), 'Ctrl+PageUp'].map((k) => hidden('Previous Tab', k, () => cycleTab(-1))),
        ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => hidden(`Tab ${n}`, `CmdOrCtrl+${n}`, () => goToTab(n))),
        hidden('Last Tab', 'CmdOrCtrl+9', () => goToTab(9)),
        { id: 'move-tab-left', label: 'Move Tab Left', accelerator: 'Ctrl+Shift+PageUp', click: () => moveTabBy(-1) },
        { id: 'move-tab-right', label: 'Move Tab Right', accelerator: 'Ctrl+Shift+PageDown', click: () => moveTabBy(1) },
      ],
    },
    {
      label: 'Bookmarks',
      submenu: [
        { label: 'Bookmark This Page', accelerator: 'CmdOrCtrl+D', enabled: !PRIVATE, click: toggleBookmark },
        { id: 'show-bookmarks', label: 'Show Bookmarks', accelerator: 'CmdOrCtrl+Shift+O', click: () => openLibrary('bookmarks') },
        { type: 'separator' },
        { id: 'import-bookmarks', label: 'Import Bookmarks…', click: () => openSettings('bookmarks') },
      ],
    },
    {
      label: 'History',
      submenu: [
        { id: 'show-history', label: 'Show History', accelerator: IS_MAC ? 'Cmd+Y' : 'Ctrl+H', click: () => openLibrary('history') },
        { type: 'separator' },
        { id: 'clear-data', label: 'Clear Browsing Data…', accelerator: IS_MAC ? 'Cmd+Shift+Backspace' : 'Ctrl+Shift+Delete', click: () => openSettings('privacy') },
      ],
    },
    ...(PRIVATE ? [] : [{ label: 'Profiles', submenu: profileMenuItems() }]),
    ...(IS_MAC ? [{ role: 'windowMenu' }] : []),
    { role: 'help', label: 'Help', submenu: [
      { id: 'shortcuts', label: 'Keyboard Shortcuts', accelerator: 'CmdOrCtrl+/', click: () => openSettings('shortcuts') },
      ...(IS_MAC || PRIVATE ? [] : [
        { type: 'separator' },
        { id: 'check-updates', label: 'Check for Updates…', click: checkForUpdatesNow },
        { label: `About ${APP_NAME}`, click: () => openSettings('about') },
      ]),
    ] },
  ];
  const extensionKeys = addExtensionShortcuts(template);
  menuShortcuts = shortcutList(template); // (without the extensions' keys: Settings lists those itself)
  template.find((t) => t.label === 'View').submenu.push(...extensionKeys);
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
let buildMenuTimer = null;
function buildMenuSoon() {
  clearTimeout(buildMenuTimer);
  buildMenuTimer = setTimeout(() => { buildMenuTimer = null; buildMenu(); pushSettingsPage(); }, 200);
}

// Extensions' keyboard shortcuts (manifest "commands"), as Chrome does them: each gets the key you
// chose in Settings › Extension shortcuts, or else the one the extension suggests, unless that key
// is taken by the browser or an earlier extension. A key that's only a second way to do something
// (like Ctrl+E for the address field) goes to the extension. Returns the menu items for the keys.
let reservedKeys = new Map(); // normalized accelerator -> what it does
function addExtensionShortcuts(template) {
  reservedKeys = new Map();
  const walk = (items) => {
    for (const it of items) {
      if (Array.isArray(it.submenu)) walk(it.submenu);
      if (it.accelerator && it.visible !== false) reservedKeys.set(normAccelerator(it.accelerator), (it.label || '').replace(/…$/, ''));
    }
  };
  walk(template);
  const roles = [['CmdOrCtrl+Z', 'Undo'], ['Shift+CmdOrCtrl+Z', 'Redo'], ['CmdOrCtrl+X', 'Cut'], ['CmdOrCtrl+C', 'Copy'], ['CmdOrCtrl+V', 'Paste'], ['CmdOrCtrl+A', 'Select All'],
    ...(IS_MAC ? [['Cmd+Q', 'Quit'], ['Cmd+H', 'Hide'], ['Alt+Cmd+H', 'Hide Others'], ['Cmd+M', 'Minimize'], ['Ctrl+Cmd+F', 'Full Screen']] : [['Ctrl+Y', 'Redo'], ['F11', 'Full Screen']])];
  for (const [k, label] of roles) reservedKeys.set(normAccelerator(k), label);
  if (!extApis) return [];
  const items = extApis.assignShortcuts(reservedKeys);
  if (!items.length) return [];
  const taken = new Set(items.map((i) => normAccelerator(i.accelerator)));
  for (const top of template) {
    if (Array.isArray(top.submenu)) top.submenu = top.submenu.filter((it) => !(it.visible === false && it.accelerator && taken.has(normAccelerator(it.accelerator))));
  }
  return items.map((i) => hidden(`${i.extensionId} ${i.name}`, i.accelerator, () => extApis.runCommand(i.extensionId, i.name)));
}

// ---- Settings (settings.json; the Settings page is ui/settings.html) ---------------
// Each setting is stored with when it last changed, so sync can tell which change is newest.
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const SETTING_DEFAULTS = { searchEngine: SEARCH_ENGINE, homePage: HOME_PAGE, startShows: 'bookmarks', startFolder: '', savePasswords: 'on', adblock: 'on', adblockAllow: '[]', autoUpdate: 'on', toolbar: 'top', toolbarHide: 'on' };
// toolbar: 'top', a bar across the top of the window with the page below it; or 'dock', the
// floating dock at the bottom that tucks away into a short line.
// adblockAllow: sites where ad blocking is off, as JSON, e.g. '["example.com"]'.
const parseHosts = (v) => { try { const a = JSON.parse(v); return Array.isArray(a) && a.length <= 5000 && a.every((h) => typeof h === 'string' && /^[a-z0-9.-]{1,253}$/i.test(h)) ? a : null; } catch { return null; } };
// startFolder is a folder path as JSON, e.g. '["Work","Projects"]' (settings are stored as text).
const parseFolder = (v) => { try { const f = JSON.parse(v); return Array.isArray(f) && f.length && f.every((n) => typeof n === 'string' && n) ? f : null; } catch { return null; } };
const SETTING_VALID = {
  searchEngine: (v) => Object.hasOwn(SEARCH_ENGINES, v),
  homePage: (v) => v === 'newtab' || /^https?:\/\/\S+$/i.test(v),
  startShows: (v) => ['bookmarks', 'folder', 'mostVisited', 'none'].includes(v),
  startFolder: (v) => v === '' || !!parseFolder(v),
  savePasswords: (v) => v === 'on' || v === 'off',
  adblock: (v) => v === 'on' || v === 'off',
  adblockAllow: (v) => !!parseHosts(v),
  autoUpdate: (v) => v === 'on' || v === 'off',
  toolbar: (v) => v === 'top' || v === 'dock',
  toolbarHide: (v) => v === 'on' || v === 'off',
};
let settings = {}; // name -> { value, modified }
function loadSettings() {
  try { settings = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) || {}; } catch { settings = {}; }
}
function saveSettings() {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
}
function getSetting(name) {
  const v = settings[name]?.value;
  return SETTING_VALID[name]?.(v) ? v : SETTING_DEFAULTS[name];
}
function setSetting(name, value) {
  if (!SETTING_VALID[name]?.(value)) return false;
  settings[name] = { value, modified: Date.now() };
  saveSettings();
  syncSoon();
  pushSettingsPage();
  if (name.startsWith('start')) refreshStartPages();
  if (name.startsWith('adblock')) reloadAfterBlockingChange();
  if (name === 'toolbar' || name === 'toolbarHide') applyToolbarStyle();
  return true;
}
const searchUrl = () => SEARCH_ENGINES[getSetting('searchEngine')].url;

function openSettings(section = '') {
  const url = SETTINGS_URL + (section ? `#${section}` : '');
  const open = tabs.find((t) => isSettingsUrl(t.view.webContents.getURL()));
  if (open) {
    switchTab(open.id);
    if (section) open.view.webContents.executeJavaScript(`window.showSection && showSection(${JSON.stringify(section)})`).catch(() => {});
    return open;
  }
  return newTab(url);
}

// What the Settings page shows. Sent when it asks, and again whenever something changes.
function settingsPageState() {
  return {
    searchEngine: getSetting('searchEngine'),
    toolbar: getSetting('toolbar'),
    toolbarHide: getSetting('toolbarHide'),
    shortcuts: menuShortcuts,
    extShortcuts: extApis ? extApis.shortcutList() : [],
    homePage: getSetting('homePage'),
    startShows: getSetting('startShows'),
    startFolder: parseFolder(getSetting('startFolder')),
    savePasswords: getSetting('savePasswords'),
    adblock: getSetting('adblock'),
    adblockAllow: parseHosts(getSetting('adblockAllow')),
    adblockReady: !!blocker?.ready(),
    sitePerms: sitePermsPageState(),
    private: PRIVATE,
    update: updateState(),
    passwords: passwordsPageState(),
    folders: allFolders(),
    engines: Object.entries(SEARCH_ENGINES).map(([id, e]) => ({ id, name: e.name })),
    sync: syncPageState(),
    profiles: profilesPageState(),
    about: { name: APP_NAME, version: app.getVersion(), chromium: process.versions.chrome, electron: process.versions.electron },
  };
}
function pushSettingsPage() {
  for (const t of tabs) {
    const wc = t.view.webContents;
    if (isSettingsUrl(wc.getURL())) wc.send('settings-state', settingsPageState());
  }
}

// Only the Settings page itself may call these (see settings-preload.js).
ipcMain.handle('settings', async (event, action, arg) => {
  if (!isSettingsUrl(event.senderFrame?.url || '') || event.senderFrame !== event.sender.mainFrame) return null;
  switch (action) {
    case 'get': return settingsPageState();
    case 'set': return setSetting(String(arg?.name), arg?.value);
    case 'clear': return clearBrowsingData(arg || {});
    case 'syncChoose': return chooseSyncFolder();
    case 'syncPlaces': return CloudFolders.find();
    case 'defaultBrowser': return defaultBrowserState();
    case 'makeDefault': return makeDefaultBrowser();
    case 'syncUse': return useCloudFolder(String(arg));
    case 'syncStart': return startSyncIn(arg || {});
    case 'syncNow': await syncNow(); return syncPageState();
    case 'syncKinds': return setSyncKinds(arg || {});
    case 'syncOff': return turnOffSync();
    case 'updateCheck': updater?.check(); return updateState();
    case 'updateDownload': updater?.download(); return updateState();
    case 'updateRestart': updater?.restart(); return true;
    case 'passwordShow': return pwStore.find(String(arg?.origin), String(arg?.username ?? ''))?.password ?? null;
    case 'passwordCopy': { const p = pwStore.find(String(arg?.origin), String(arg?.username ?? '')); if (p) clipboard.writeText(p.password); return !!p; }
    case 'passwordDelete': return deletePassword(String(arg?.origin), String(arg?.username ?? ''));
    case 'sitePerm': setSitePerm(String(arg?.origin), String(arg?.kind), arg?.value); return true;
    case 'passwordNeverRemove': pwStore.removeNever(String(arg)); pushSettingsPage(); return true;
    case 'openFolder': if (syncState.folder) shell.openPath(syncState.folder); return true;
    case 'importFind': return findImportSources();
    case 'importFrom': return importFromBrowser(String(arg));
    case 'importFile': return importFromFile();
    case 'profileAdd': return addProfile(arg?.name);
    case 'profileRename': return renameProfile(String(arg?.id), arg?.name);
    case 'profileColor': return setProfileColor(String(arg?.id), String(arg?.color));
    case 'profileRemove': return removeProfile(String(arg));
    case 'profileOpen': launchProfile(String(arg)); return true;
    case 'extShortcut': return setExtensionShortcut(String(arg?.id), String(arg?.name), arg?.key);
    case 'recordKeys': shortcutRecorder = arg ? event.sender.id : null; return true;
  }
  return null;
});

// Settings › Extension shortcuts. key: Chrome's form ("Ctrl+Shift+Y"), '' for none, null for the
// extension's own suggestion.
let shortcutRecorder = null; // the Settings page's webContents id while it waits for you to press keys
function setExtensionShortcut(id, name, key) {
  const ext = sessionExtensions().getExtension(id);
  if (!ext || !extApis || !Object.hasOwn(ext.manifest.commands || {}, name)) return { error: 'That extension isn’t on.' };
  extPrefs.shortcuts = extPrefs.shortcuts || {};
  const mine = extPrefs.shortcuts[id] || {};
  if (key == null) delete mine[name];
  else {
    const error = extApis.checkShortcut(id, name, String(key), reservedKeys);
    if (error) return { error };
    mine[name] = String(key);
  }
  extPrefs.shortcuts[id] = mine;
  saveExtPrefs();
  buildMenu();
  pushSettingsPage();
  return { ok: true };
}

// ---- Importing bookmarks (see import.js) ----------------------------------------------
const BookmarkImport = require('./import');
let importSources = [];
function findImportSources() {
  try {
    importSources = BookmarkImport.findSources({ home: app.getPath('home'), appData: app.getPath('appData'), localAppData: process.env.LOCALAPPDATA });
  } catch { importSources = []; }
  return importSources.map(({ id, name, count }) => ({ id, name, count }));
}
function importFromBrowser(id) {
  const source = importSources.find((s) => s.id === id);
  if (!source) return { error: 'That browser is no longer available. Reopen Settings and try again.' };
  let list;
  try { list = BookmarkImport.readSource(source); } catch { list = null; }
  if (!list) return { error: `Couldn’t read the bookmarks from ${source.name}.` };
  return { ...addImportedBookmarks(list), from: source.name };
}
async function importFromFile() {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: 'Import bookmarks',
    buttonLabel: 'Import',
    filters: [{ name: 'Bookmarks file', extensions: ['html', 'htm'] }],
    properties: ['openFile'],
  });
  if (canceled || !filePaths[0]) return null;
  let list;
  try {
    if (fs.statSync(filePaths[0]).size > 64 * 1024 * 1024) return { error: 'That file is too large to be a bookmarks file.' };
    list = BookmarkImport.parseBookmarksHtml(fs.readFileSync(filePaths[0], 'utf8'));
  } catch { return { error: 'Couldn’t read that file.' }; }
  if (!list.length) return { error: 'No bookmarks were found in that file. Choose a bookmarks file exported from a browser (.html).' };
  return { ...addImportedBookmarks(list), from: path.basename(filePaths[0]) };
}
// Adds what isn't already bookmarked, in the order given, in its folders. A bookmark you already
// have at the top level is put in the folder it's in there (that tidies up an import made before
// folders were kept); one you've already put in a folder is left alone.
function addImportedBookmarks(list) {
  const have = new Map(bookmarks.map((b) => [b.url, b]));
  const now = Date.now();
  const urls = new Set();
  let added = 0, moved = 0;
  for (const item of list) {
    const url = String(item.url).slice(0, 8192);
    if (urls.has(url)) continue;
    urls.add(url);
    const folder = Sync.cleanFolder(item.folder);
    const existing = have.get(url);
    if (existing) {
      if (folder.length && !folderOf(existing).length) { setFolder(existing, folder, now); moved++; }
      continue;
    }
    const title = String(item.title || '').trim().slice(0, 1000) || url;
    const b = { title, url, added: item.added > 0 && item.added <= now ? item.added : now, modified: now };
    if (folder.length) b.folder = folder;
    bookmarks.push(b);
    added++;
  }
  if (moved && !added) { bookmarksChanged(); syncSoon(); }
  if (added) {
    // An import brings back anything removed earlier, on your other devices too.
    syncState.bookmarkDeletions = syncState.bookmarkDeletions.filter((d) => !urls.has(d.url));
    saveSyncState();
    bookmarksChanged();
    syncSoon();
  }
  return { added, moved, skipped: urls.size - added - moved };
}

// ---- Clear browsing data ------------------------------------------------------------
const CLEAR_RANGES = { hour: 36e5, day: 864e5, week: 7 * 864e5, month: 28 * 864e5, all: Infinity };
async function clearBrowsingData({ range = 'hour', history: clearHist, cookies, cache, downloads: clearDl, permissions }) {
  const now = Date.now();
  const span = CLEAR_RANGES[range] ?? CLEAR_RANGES.hour;
  const from = span === Infinity ? 0 : now - span;
  const ses = session.defaultSession;
  if (clearHist) {
    history = history.filter((h) => !(h.last >= from));
    saveHistorySoon();
    // Remembered so sync clears the same time span on your other devices.
    syncState.historyClears.push({ from, to: now });
    saveSyncState();
    syncSoon();
  }
  // Electron can only clear cookies, site data and the cache entirely, whatever the range.
  // Extensions' own storage is kept: clearing it would reset or break them.
  const excludeOrigins = [...extKnown.keys()].map((id) => `chrome-extension://${id}`);
  if (cookies) {
    await ses.clearData({
      dataTypes: ['cookies', 'localStorage', 'indexedDB', 'serviceWorkers', 'fileSystems', 'webSQL', 'backgroundFetch'],
      ...(excludeOrigins.length ? { excludeOrigins } : {}),
    });
  }
  if (cache) {
    await ses.clearData({ dataTypes: ['cache'], ...(excludeOrigins.length ? { excludeOrigins } : {}) });
    await ses.clearCache();
  }
  if (clearDl) {
    for (let i = downloads.length - 1; i >= 0; i--) {
      if (downloads[i].state !== 'progressing' && downloads[i].started >= from) downloads.splice(i, 1);
    }
    pushDownloads(true);
  }
  if (permissions) clearSitePerms();
  return { ok: true };
}

// ---- Passwords (see passwords.js and passwords-preload.js) ----------------------------
const Passwords = require('./passwords');
let pwStore = null;
function setupPasswords() {
  // Encrypted by the operating system where it can; if it can't (a Linux desktop without a
  // keyring), stored as plain text in the profile folder, like Chrome does there.
  const osCrypt = safeStorage.isEncryptionAvailable();
  pwStore = Passwords.createStore({
    file: path.join(app.getPath('userData'), 'passwords.json'),
    encrypt: (text) => (osCrypt ? `os:${safeStorage.encryptString(text).toString('base64')}` : `plain:${Buffer.from(text).toString('base64')}`),
    decrypt: (secret) => {
      if (secret?.startsWith('os:')) return safeStorage.decryptString(Buffer.from(secret.slice(3), 'base64'));
      if (secret?.startsWith('plain:')) return Buffer.from(secret.slice(6), 'base64').toString('utf8');
      return null;
    },
  });
  pwStore.load();
}
// The tab a message came from, and the origin of the frame that sent it (decided here, from
// the frame itself, never taken from the page).
function passwordSender(event) {
  const tab = tabs.find((t) => t.view.webContents === event.sender);
  const origin = tab && Passwords.originOf(event.senderFrame?.url || '');
  return origin ? { tab, origin } : null;
}

// After a sign-in: ask to save the password once the page moves on (or a few seconds later,
// for sites that sign in without leaving the page).
const pwPending = new Map(); // webContents id -> { origin, username, password, timer }
const pwPrompt = { open: false };
ipcMain.on('pw-signin', (event, data) => {
  const from = passwordSender(event);
  if (!from || PRIVATE || getSetting('savePasswords') !== 'on') return;
  const username = String(data?.username ?? '').slice(0, 1000);
  const password = String(data?.password ?? '').slice(0, 1000);
  if (!password || !pwStore.offerFor(from.origin, username, password)) return;
  const wc = event.sender;
  const old = pwPending.get(wc.id);
  if (old) { clearTimeout(old.timer); wc.off('did-navigate', old.moved); wc.off('did-navigate-in-page', old.moved); }
  const pending = { origin: from.origin, username, password };
  pending.timer = setTimeout(() => offerToSave(wc), 4000);
  pending.moved = () => offerToSave(wc);
  wc.on('did-navigate', pending.moved);
  wc.on('did-navigate-in-page', pending.moved);
  pwPending.set(wc.id, pending);
});
async function offerToSave(wc) {
  const p = pwPending.get(wc.id);
  if (!p || pwPrompt.open || wc.isDestroyed()) return;
  pwPending.delete(wc.id);
  clearTimeout(p.timer);
  wc.off('did-navigate', p.moved);
  wc.off('did-navigate-in-page', p.moved);
  const kind = pwStore.offerFor(p.origin, p.username, p.password);
  if (!kind) return;
  pwPrompt.open = true;
  const host = Passwords.hostOf(p.origin);
  const buttons = kind === 'save' ? ['Save', 'Not now', 'Never for this site'] : ['Update', 'Not now'];
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', buttons, defaultId: 0, cancelId: 1,
    message: kind === 'save' ? `Save your password for ${host}?` : `Update your saved password for ${host}?`,
    detail: `${p.username ? `User name: ${p.username}\n` : ''}${syncState.folder && syncState.kinds.passwords ? 'It will be synced to your other devices, encrypted with your sync passphrase.' : 'It is stored encrypted on this computer.'}`,
  }).finally(() => { pwPrompt.open = false; });
  if (response === 0) {
    pwStore.put(p.origin, p.username, p.password);
    syncState.passwordDeletions = syncState.passwordDeletions.filter((d) => !(d.origin === p.origin && d.username === p.username));
    saveSyncState();
    syncSoon();
    pushSettingsPage();
  } else if (response === 2) pwStore.addNever(p.origin);
}

// Clicking into a sign-in field: fill the saved password for this site. With several saved
// for the site, a menu asks which one (unless what's typed already names one).
ipcMain.handle('pw-fill', async (event, data) => {
  const from = passwordSender(event);
  if (!from) return null;
  const list = pwStore.forOrigin(from.origin);
  if (!list.length) return null;
  const typed = String(data?.typed ?? '');
  let pick = list.find((p) => typed && p.username === typed) || (list.length === 1 ? list[0] : null);
  if (!pick) {
    pick = await new Promise((resolve) => {
      let chosen = null;
      dock.menuOpen = true;
      Menu.buildFromTemplate([
        { label: `Saved passwords for ${Passwords.hostOf(from.origin)}`, enabled: false },
        ...list.map((p) => ({ label: p.username || '(no user name)', click: () => { chosen = p; } })),
      ]).popup({ window: win, callback: () => { dock.menuOpen = false; updateDock(); setTimeout(() => resolve(chosen), 0); } });
    });
    if (!pick) return null;
  }
  pwStore.markUsed(pick.origin, pick.username);
  return { username: pick.username, password: pick.password };
});

function deletePassword(origin, username) {
  if (!pwStore.remove(origin, username)) return false;
  // Remember the deletion, so sync deletes it on your other devices too.
  syncState.passwordDeletions = syncState.passwordDeletions.filter((d) => !(d.origin === origin && d.username === username))
    .concat({ origin, username, deleted: Date.now() });
  saveSyncState();
  syncSoon();
  pushSettingsPage();
  return true;
}
// The Settings page gets sites and user names; a password only when you ask to see it.
function passwordsPageState() {
  if (!pwStore) return { items: [], never: [] };
  return {
    items: pwStore.all().map((p) => ({ origin: p.origin, host: Passwords.hostOf(p.origin), username: p.username, modified: p.modified }))
      .sort((a, b) => a.host.localeCompare(b.host) || a.username.localeCompare(b.username)),
    never: pwStore.never().map((origin) => ({ origin, host: Passwords.hostOf(origin) })),
  };
}

// ---- Sync through a cloud folder (see sync.js) -----------------------------------------
const Sync = require('./sync');
const CloudFolders = require('./cloudfolders');
const syncStateFile = () => path.join(app.getPath('userData'), 'sync.json');
const SYNC_KINDS = ['bookmarks', 'history', 'settings', 'extensions', 'passwords'];
let syncState = {
  deviceId: '', folder: null, key: null, kinds: Object.fromEntries(SYNC_KINDS.map((k) => [k, true])),
  bookmarkDeletions: [], historyClears: [], extensionRemovals: [], passwordDeletions: [], written: '',
};
const syncRun = { busy: false, last: 0, error: null, devices: [], unreadable: 0, timer: null, soon: null };
// Each profile syncs in its own folder inside the one you pick (see Profiles.syncFolderName); once
// sync is on, the name is kept, so renaming the profile doesn't move it.
function useSyncFolderName() {
  Sync.useFolderName(syncState.dirName || Profiles.syncFolderName(PROFILE_BASE, PROFILE, Sync.FOLDER_NAME));
}
function loadSyncState() {
  try { Object.assign(syncState, JSON.parse(fs.readFileSync(syncStateFile(), 'utf8'))); } catch { /* first run */ }
  // Kinds added in later versions start on.
  for (const k of SYNC_KINDS) if (typeof syncState.kinds[k] !== 'boolean') syncState.kinds[k] = true;
  for (const k of ['bookmarkDeletions', 'historyClears', 'extensionRemovals', 'passwordDeletions']) if (!Array.isArray(syncState[k])) syncState[k] = [];
  useSyncFolderName();
  if (!syncState.deviceId) { syncState.deviceId = require('crypto').randomUUID(); saveSyncState(); }
}
function saveSyncState() {
  fs.mkdirSync(path.dirname(syncStateFile()), { recursive: true });
  fs.writeFileSync(syncStateFile(), JSON.stringify(syncState, null, 2));
}
// The key is kept encrypted by the operating system (Keychain, Windows DPAPI, or the Linux keyring).
function storeKey(key) {
  const b64 = key.toString('base64');
  syncState.key = safeStorage.isEncryptionAvailable()
    ? { os: true, data: safeStorage.encryptString(b64).toString('base64') }
    : { os: false, data: b64 };
}
function loadKey() {
  const k = syncState.key;
  if (!k?.data) return null;
  try { return Buffer.from(k.os ? safeStorage.decryptString(Buffer.from(k.data, 'base64')) : k.data, 'base64'); } catch { return null; }
}
const PLATFORM_NAMES = { win32: 'Windows', darwin: 'Mac', linux: 'Linux' };
const thisDevice = () => ({ id: syncState.deviceId, name: require('os').hostname(), platform: PLATFORM_NAMES[process.platform] || process.platform });

function syncPageState() {
  return {
    on: !!syncState.folder,
    folder: syncState.folder,
    kinds: syncState.kinds,
    busy: syncRun.busy,
    last: syncRun.last,
    error: syncRun.error,
    unreadable: syncRun.unreadable,
    device: thisDevice(),
    counts: { bookmarks: bookmarks.length, extensions: localExtensionsForSync().length, passwords: pwStore.all().length },
    wrote: syncRun.wrote || 0,
    devices: syncRun.devices,
    dirName: Sync.folderName(),
  };
}

async function chooseSyncFolder() {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose a folder to sync through',
    message: 'Pick a folder inside iCloud Drive, OneDrive, Dropbox or Google Drive.',
    defaultPath: CloudFolders.pickerStart(),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return syncFolderInfo(r.filePaths[0]);
}
// A cloud folder found on this computer (see cloudfolders.js), picked in Settings with one click.
async function useCloudFolder(folder) {
  const places = await CloudFolders.find();
  const place = places.find((p) => p.folder === folder);
  if (!place) return null;
  // The first look inside can wait for the person to answer a macOS permission prompt, or for the
  // service's app to start; do it without holding up the browser.
  try {
    await fs.promises.readdir(folder);
  } catch (err) {
    return {
      error: err.code === 'ENOENT'
        ? `Couldn’t find the ${place.name} folder. Is ${place.name.replace(/ \(.*\)$/, '')} signed in? You can also choose a folder yourself.`
        : `Eclipse wasn’t allowed to open ${place.name}. ${IS_MAC ? 'If macOS asked, choose Allow, then try again; or choose a folder yourself.' : 'Try choosing the folder yourself.'}`,
    };
  }
  return syncFolderInfo(folder);
}
// What's in a folder you picked for sync: the syncs already there (one per synced profile), so
// you can pick which one this profile joins; by default its own.
function syncFolderInfo(folder) {
  useSyncFolderName();
  const own = Sync.folderName();
  const groups = syncGroupsIn(folder);
  const ownGroup = groups.find((g) => g.dirName === own);
  return {
    folder, own, ownLabel: syncGroupLabel(own), profileName: profiles.find((p) => p.id === PROFILE)?.name || '',
    groups, existing: !!ownGroup, problem: ownGroup?.problem || null,
  };
}
function syncGroupsIn(folder) {
  let names = [];
  try { names = fs.readdirSync(folder, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { /* not readable */ }
  const others = profiles.filter((p) => p.id !== PROFILE).map((p) => ({ p, s: profileSync(p.id) })).filter((x) => x.s?.folder === folder);
  const out = [];
  for (const dirName of names.filter(isSyncDirName).sort()) {
    const dir = path.join(folder, dirName);
    let k = null;
    try { k = JSON.parse(fs.readFileSync(path.join(dir, 'key.json'), 'utf8')); } catch (err) { if (err.code === 'ENOENT') continue; k = { unreadable: true }; }
    let devices = 0;
    try { devices = fs.readdirSync(dir).filter((n) => n.endsWith('.sync')).length; } catch { /* still there next time */ }
    out.push({
      dirName, label: syncGroupLabel(dirName), devices,
      usedBy: others.find((x) => x.s.dirName === dirName)?.p.name || null, // another profile on this computer
      problem: k.unreadable ? 'unreadable' : (k.v !== 1 || k.kdf !== 'pbkdf2-sha256') ? 'unsupported' : null,
    });
  }
  return out;
}
const isSyncDirName = (n) => n === Sync.FOLDER_NAME || (n.startsWith(`${Sync.FOLDER_NAME} (`) && n.endsWith(')') && !/[\\/]/.test(n));
async function startSyncIn({ folder, passphrase, dirName }) {
  if (!folder || !fs.existsSync(folder)) return { error: 'That folder is no longer there.' };
  if (String(passphrase || '').length < 8) return { error: 'Use a passphrase of at least 8 characters.' };
  useSyncFolderName();
  // Join another sync in the folder (e.g. a profile with another name on your other computer),
  // or this profile's own.
  if (dirName && dirName !== Sync.folderName()) {
    if (!isSyncDirName(String(dirName)) || !syncGroupsIn(folder).some((g) => g.dirName === dirName)) return { error: 'That sync is no longer in this folder.' };
    Sync.useFolderName(dirName);
  }
  const existing = Sync.readKeyFile(folder);
  let key;
  try {
    if (existing && !existing.unsupported && !existing.unreadable) {
      key = await Sync.joinSync(folder, passphrase);
      if (!key) { useSyncFolderName(); return { error: 'That passphrase doesn’t match the one used on your other devices.' }; }
    } else if (existing) {
      useSyncFolderName();
      return { error: 'The sync data in this folder can’t be read by this version of the browser.' };
    } else key = await Sync.createSync(folder, passphrase);
  } catch (err) { useSyncFolderName(); return { error: `Couldn’t set up sync: ${err.message}` }; }
  syncState.folder = folder;
  syncState.dirName = Sync.folderName();
  storeKey(key);
  syncState.written = '';
  saveSyncState();
  startSync();
  await syncNow();
  return { ok: true };
}
function setSyncKinds(kinds) {
  for (const k of SYNC_KINDS) if (typeof kinds[k] === 'boolean') syncState.kinds[k] = kinds[k];
  syncState.written = '';
  saveSyncState();
  syncSoon(500);
  return syncPageState();
}
function turnOffSync() {
  // Take this device out of the folder; the data stays on this device and the others.
  try { if (syncState.folder) fs.rmSync(path.join(Sync.syncDir(syncState.folder), `${syncState.deviceId}.sync`), { force: true }); } catch { /* folder gone */ }
  Object.assign(syncState, { folder: null, key: null, written: '', dirName: '' });
  saveSyncState();
  useSyncFolderName();
  clearInterval(syncRun.timer);
  Object.assign(syncRun, { timer: null, error: null, devices: [], unreadable: 0, last: 0 });
  pushSettingsPage();
  return syncPageState();
}

function startSync() {
  clearInterval(syncRun.timer);
  if (!syncState.folder) return;
  syncRun.timer = setInterval(syncNow, 60000);
  setTimeout(syncNow, 1500);
}
// After a change here, sync shortly (several quick changes go out together).
function syncSoon(ms = 4000) {
  if (!syncState.folder) return;
  clearTimeout(syncRun.soon);
  syncRun.soon = setTimeout(syncNow, ms);
}

const bookmarkKey = (list) => JSON.stringify(list.map((b) => [b.url, b.title, b.folder || []]));
const historyKey = (list) => JSON.stringify(list.map((h) => [h.url, h.title, h.visits, h.last]));
async function syncNow() {
  if (!syncState.folder || syncRun.busy) return;
  syncRun.busy = true;
  pushSettingsPage();
  try {
    const key = loadKey();
    if (!key) throw new Error('This device’s sync key is missing. Turn sync off and on again.');
    if (!fs.existsSync(Sync.syncDir(syncState.folder))) throw new Error('Can’t find the sync folder. Is the cloud drive connected?');
    const { snapshots, unreadable } = Sync.readDevices(syncState.folder, key, syncState.deviceId);
    const kinds = syncState.kinds;
    const local = {
      bookmarks, bookmarkDeletions: syncState.bookmarkDeletions, history, historyClears: syncState.historyClears, settings,
      extensions: localExtensionsForSync(), extensionRemovals: syncState.extensionRemovals,
      passwords: pwStore.forSync(), passwordDeletions: syncState.passwordDeletions,
    };
    const merged = Sync.merge(local, snapshots, kinds);

    if (kinds.bookmarks && bookmarkKey(merged.bookmarks) !== bookmarkKey(bookmarks)) { bookmarks = merged.bookmarks; bookmarksChanged(); }
    if (kinds.history && historyKey(merged.history) !== historyKey(history)) { history = merged.history; saveHistorySoon(); }
    if (kinds.settings && JSON.stringify(merged.settings) !== JSON.stringify(settings)) { settings = merged.settings; saveSettings(); pushSettingsPage(); refreshStartPages(); applyToolbarStyle(); }
    if (kinds.extensions) applySyncedExtensions(merged.extensions, merged.extensionRemovals);
    if (kinds.passwords && pwStore.replaceFromSync(merged.passwords)) pushSettingsPage();
    syncState.bookmarkDeletions = merged.bookmarkDeletions ?? syncState.bookmarkDeletions;
    syncState.historyClears = merged.historyClears ?? syncState.historyClears;
    syncState.extensionRemovals = merged.extensionRemovals ?? syncState.extensionRemovals;
    syncState.passwordDeletions = merged.passwordDeletions ?? syncState.passwordDeletions;

    // Write our file only when what's in it would change (or once a day, to show we're here).
    const snap = Sync.snapshotFor(thisDevice(), merged, kinds);
    const content = JSON.stringify({ ...snap, updated: 0 });
    const hash = require('crypto').createHash('sha256').update(content).digest('hex');
    // Also rewrite it if what's in the folder isn't what we last wrote (missing, half-saved, or an
    // old copy the cloud service brought back), or it's a day old.
    const own = hash === syncState.written ? Sync.readOwn(syncState.folder, key, syncState.deviceId) : null;
    const ownOk = own && require('crypto').createHash('sha256').update(JSON.stringify({ ...own, updated: 0 })).digest('hex') === hash
      && Date.now() - (Number(own.updated) || 0) < 864e5;
    if (!ownOk) { Sync.writeDevice(syncState.folder, key, snap); syncState.written = hash; syncRun.wrote = Date.now(); }
    saveSyncState();

    Object.assign(syncRun, {
      last: Date.now(), error: null, unreadable,
      devices: snapshots.map((x) => ({
        name: String(x.device.name || 'Device'), platform: String(x.device.platform || ''), updated: Number(x.updated) || 0,
        // What that device has, so you can see it arriving.
        counts: { bookmarks: (x.bookmarks || []).length, extensions: (x.extensions || []).length, passwords: (x.passwords || []).length },
      }))
        .sort((a, b) => b.updated - a.updated),
    });
  } catch (err) {
    syncRun.error = err.message;
  } finally {
    syncRun.busy = false;
    pushSettingsPage();
  }
}

// ---- Site permissions: ask once, in the browser, and remember the answer ------------
// Answers are kept per site in site-permissions.json (this profile, this computer; not synced):
// { "https://www.google.com": { "geolocation": "allow" } }. A private window keeps them only while
// it's open. Settings › Privacy lists them; Clear browsing data › Site permissions removes them.
const ALWAYS_OK = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);
const PERMISSION_WORDS = {
  geolocation: 'Location', camera: 'Camera', microphone: 'Microphone', notifications: 'Notifications',
  'clipboard-read': 'Clipboard', midi: 'MIDI devices', midiSysex: 'MIDI devices', idleDetection: 'Idle detection',
  'window-management': 'Window placement', 'display-capture': 'Screen sharing', 'keyboardLock': 'Keyboard',
};
const ASK_WORDS = {
  geolocation: 'know your location', camera: 'use your camera', microphone: 'use your microphone',
  notifications: 'show notifications', 'clipboard-read': 'see what you copy', midi: 'use your MIDI devices',
  midiSysex: 'use your MIDI devices', idleDetection: 'know when you’re away', 'window-management': 'place windows on your screens',
};
const sitePermsFile = () => path.join(app.getPath('userData'), 'site-permissions.json');
let sitePerms = {};
function loadSitePerms() {
  if (PRIVATE) return;
  try {
    const data = JSON.parse(fs.readFileSync(sitePermsFile(), 'utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) sitePerms = data;
  } catch { sitePerms = {}; }
}
function saveSitePerms() {
  if (PRIVATE) return;
  fs.mkdirSync(path.dirname(sitePermsFile()), { recursive: true });
  const tmp = `${sitePermsFile()}.tmp`;
  fs.writeFile(tmp, JSON.stringify(sitePerms, null, 1), (err) => { if (!err) fs.rename(tmp, sitePermsFile(), () => {}); });
}
function setSitePerm(origin, kind, value) {
  if (!/^https?:\/\/[^/]+$/.test(origin) || !/^[a-zA-Z-]{1,40}$/.test(kind)) return;
  if (value === 'allow' || value === 'block') (sitePerms[origin] ||= {})[kind] = value;
  else if (sitePerms[origin]) { delete sitePerms[origin][kind]; if (!Object.keys(sitePerms[origin]).length) delete sitePerms[origin]; }
  saveSitePerms();
  pushSettingsPage();
}
function clearSitePerms() { sitePerms = {}; saveSitePerms(); }
function sitePermsPageState() {
  return Object.keys(sitePerms).sort((a, b) => siteHost(a).localeCompare(siteHost(b))).map((origin) => ({
    origin, host: siteHost(origin),
    perms: Object.entries(sitePerms[origin]).map(([kind, value]) => ({ kind, name: PERMISSION_WORDS[kind] || kind, value })),
  }));
}
function siteHost(origin) { try { return new URL(origin).host; } catch { return origin; } }
// What a request is for: a camera-and-microphone request is two answers.
function permKinds(permission, details = {}) {
  if (permission !== 'media') return [permission];
  const types = details.mediaTypes || (details.mediaType ? [details.mediaType] : []);
  const kinds = types.map((t) => ({ video: 'camera', audio: 'microphone' }[t])).filter(Boolean);
  return kinds.length ? kinds : ['camera', 'microphone'];
}
// 'allow' if every part was allowed, 'block' if any part was blocked, otherwise null (ask).
function storedAnswer(origin, kinds) {
  const saved = sitePerms[origin] || {};
  if (kinds.some((k) => saved[k] === 'block')) return 'block';
  return kinds.every((k) => saved[k] === 'allow') ? 'allow' : null;
}
let askSeq = 0;
const asks = []; // waiting for an answer: { id, wcId, origin, kinds, callbacks }
function currentAsk() {
  const wc = getTab()?.view.webContents;
  return wc ? asks.find((a) => a.wcId === wc.id) || null : null;
}
function pushAsk() {
  const a = currentAsk();
  uiView?.webContents.send('site-ask', a ? {
    id: a.id, host: siteHost(a.origin),
    text: a.kinds.map((k) => ASK_WORDS[k] || `use “${k}”`).join(' and '),
    kinds: a.kinds,
  } : null);
  if (a) peekDock();
}
function answerAsk(id, answer) {
  const i = asks.findIndex((a) => a.id === Number(id));
  if (i === -1) return;
  const [a] = asks.splice(i, 1);
  const allow = answer === 'allow';
  // 'allow' and 'block' are remembered; 'dismiss' (closing the question) is a no for now.
  if (answer === 'allow' || answer === 'block') for (const k of a.kinds) (sitePerms[a.origin] ||= {})[k] = answer;
  if (answer === 'allow' || answer === 'block') { saveSitePerms(); pushSettingsPage(); }
  for (const cb of a.callbacks) cb(allow);
  // Other questions from the same site for the same thing have their answer now.
  for (let j = asks.length - 1; j >= 0; j--) {
    const b = asks[j];
    const saved = storedAnswer(b.origin, b.kinds);
    if (saved) { asks.splice(j, 1); for (const cb of b.callbacks) cb(saved === 'allow'); }
  }
  pushAsk();
}
// A tab that leaves its page (or closes) no longer wants an answer.
function dropAsks(wcId) {
  let dropped = false;
  for (let j = asks.length - 1; j >= 0; j--) {
    if (asks[j].wcId !== wcId) continue;
    for (const cb of asks.splice(j, 1)[0].callbacks) cb(false);
    dropped = true;
  }
  if (dropped) pushAsk();
}
const PERM_WORDS = { geolocation: 'know your location', camera: 'use your camera', microphone: 'use your microphone', notifications: 'show notifications', 'clipboard-read': 'see text and images you copy' };
const panelAsks = new Map(); // `${origin}|${kinds}` -> callbacks waiting on the open dialog
async function askForSidePanel(panel, origin, kinds, callback) {
  const saved = storedAnswer(origin, kinds);
  if (saved) return callback(saved === 'allow');
  const what = kinds.map((k) => PERM_WORDS[k]).filter(Boolean);
  if (!what.length || !/^https?:/.test(origin)) return callback(false);
  const key = `${origin}|${kinds.join()}`;
  if (panelAsks.has(key)) { panelAsks.get(key).push(callback); return; }
  panelAsks.set(key, [callback]);
  const info = extKnown.get(panel.extensionId);
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', buttons: ['Block', 'Allow'], defaultId: 1, cancelId: 0,
    message: `${new URL(origin).host} wants to ${what.join(' and ')}`,
    detail: `It's in the ${info ? extensionName(info) : 'extension'} side panel. You can change this later in Settings › Site permissions.`,
  });
  const answer = response === 1 ? 'allow' : 'block';
  for (const k of kinds) setSitePerm(origin, k, answer);
  for (const cb of panelAsks.get(key) || []) cb(answer === 'allow');
  panelAsks.delete(key);
}
function setupPermissions() {
  loadSitePerms();
  const originOf = (url) => { try { const o = new URL(url).origin; return o === 'null' ? '' : o; } catch { return ''; } };
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (wc === uiView?.webContents) return callback(false);
    if (ALWAYS_OK.has(permission)) return callback(true);
    const origin = originOf(details.requestingUrl || wc.getURL());
    if (!origin) return callback(false);
    // Extensions get what their manifest declared (approved when they were added); nothing else.
    if (origin.startsWith('chrome-extension://')) return callback(extensionDeclares(origin.slice(19), permission));
    // A site inside an extension's side panel (claude.ai in Claude's): asked in a dialog, remembered.
    const panel = sidePanels.find((p) => p.view.webContents === wc);
    if (panel) return askForSidePanel(panel, origin, permKinds(permission, details), callback);
    // Only tabs can ask (not a popup window an extension opened, say).
    if (!tabs.some((t) => t.view.webContents === wc)) return callback(false);
    const kinds = permKinds(permission, details);
    const saved = storedAnswer(origin, kinds);
    if (saved) return callback(saved === 'allow');
    const same = asks.find((a) => a.wcId === wc.id && a.origin === origin && a.kinds.join() === kinds.join());
    if (same) { same.callbacks.push(callback); return; }
    asks.push({ id: ++askSeq, wcId: wc.id, origin, kinds, callbacks: [callback] });
    if (wc === getTab()?.view.webContents) pushAsk();
  });
  // What a site sees when it looks (navigator.permissions, Notification.permission): what you
  // answered. With no answer yet it's left as before.
  session.defaultSession.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    if (ALWAYS_OK.has(permission)) return true;
    const origin = originOf(requestingOrigin || details?.requestingUrl || '');
    if (!origin || origin.startsWith('chrome-extension://') || wc === uiView?.webContents) return true;
    const saved = storedAnswer(origin, permKinds(permission, details));
    return saved ? saved === 'allow' : true;
  });
}

// ---- Links from other apps (Eclipse as the default browser) ----------------------
// Windows and Linux start the browser with the link as an argument (an instance that's already
// open gets it through 'second-instance'); a Mac sends 'open-url' or 'open-file'. The installer
// lists Eclipse as a browser on Windows (build/installer.nsh); package.json does it on Mac and Linux.
const launchUrls = []; // links that arrived before the window was ready
const OPENABLE_FILE = /\.(html?|xhtml|svg|txt|pdf)$/i;

function urlsFromArgs(argv) {
  const urls = [];
  let rest = false; // after "--" everything is a link (how the Windows installer passes them)
  for (const arg of argv.slice(1)) {
    if (arg === '--') { rest = true; continue; }
    if (!rest && arg.startsWith('-')) continue;
    const url = linkToOpen(arg);
    if (url) urls.push(url);
  }
  return urls;
}
// Only web pages and files a browser shows; never javascript: or other schemes.
function linkToOpen(text) {
  const s = String(text || '').trim();
  if (/^https?:\/\//i.test(s)) { try { return new URL(s).href; } catch { return null; } }
  if (/^file:\/\//i.test(s)) { try { const u = new URL(s); return OPENABLE_FILE.test(u.pathname) ? u.href : null; } catch { return null; } }
  if (path.isAbsolute(s) && OPENABLE_FILE.test(s)) {
    try { if (fs.statSync(s).isFile()) return require('url').pathToFileURL(s).href; } catch { /* not there */ }
  }
  return null;
}
function openFromOutside(urls) {
  if (!urls.length) return;
  if (!app.isReady() || !win || !uiView || !tabs.length) { launchUrls.push(...urls); if (app.isReady() && !win) showWindow(); return; }
  for (const url of urls) newTab(url);
  showWindow();
}
launchUrls.push(...urlsFromArgs(process.argv));
app.on('open-url', (event, url) => { event.preventDefault(); openFromOutside([linkToOpen(url)].filter(Boolean)); });
app.on('open-file', (event, file) => { event.preventDefault(); openFromOutside([linkToOpen(file)].filter(Boolean)); });

// Whether Eclipse is the default browser, and making it so. Only the installed app can be: a
// development copy (npm start) would register Electron itself.
const DESKTOP_FILE = require('./package.json').desktopName || 'eclipse-browser.desktop';
const WINDOWS_PROGID = 'EclipseURL'; // matches build/installer.nsh
function run(cmd, args) {
  return new Promise((resolve) => {
    require('child_process').execFile(cmd, args, { timeout: 8000, windowsHide: true }, (err, stdout) => resolve(err ? null : String(stdout)));
  });
}
async function regValue(key, name) {
  const out = await run('reg', ['query', key, '/v', name]);
  const line = out?.split(/\r?\n/).find((l) => l.trim().startsWith(`${name} `) || l.trim().startsWith(`${name}\t`));
  return line ? line.trim().split(/\s{2,}|\t/).pop() : null;
}
async function windowsRegistration() {
  if (await regValue('HKCU\\Software\\RegisteredApplications', APP_NAME)) return 'registeredAppUser';
  if (await regValue('HKLM\\Software\\RegisteredApplications', APP_NAME)) return 'registeredAppMachine';
  return null;
}
async function defaultBrowserState() {
  if (!app.isPackaged) return { isDefault: false, canSet: false, why: 'dev' };
  if (IS_MAC) return { isDefault: app.isDefaultProtocolClient('https'), canSet: true };
  if (process.platform === 'win32') {
    const registered = await windowsRegistration();
    const choice = await regValue('HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice', 'ProgId');
    return { isDefault: choice === WINDOWS_PROGID, canSet: !!registered, why: registered ? null : 'installer' };
  }
  const current = await run('xdg-settings', ['get', 'default-web-browser']);
  return { isDefault: current?.trim() === DESKTOP_FILE, canSet: current !== null };
}
async function makeDefaultBrowser() {
  const state = await defaultBrowserState();
  if (!state.canSet) return state;
  if (IS_MAC) {
    // macOS asks you to confirm.
    app.setAsDefaultProtocolClient('http');
    app.setAsDefaultProtocolClient('https');
    return { ...state, asked: true };
  }
  if (process.platform === 'win32') {
    // Windows only lets you choose in Settings; this opens Eclipse's page there.
    const which = await windowsRegistration();
    await shell.openExternal(`ms-settings:defaultapps?${which}=${APP_NAME}`).catch(() => shell.openExternal('ms-settings:defaultapps'));
    return { ...state, opened: true };
  }
  await run('xdg-settings', ['set', 'default-web-browser', DESKTOP_FILE]);
  return defaultBrowserState();
}

// ---- App lifecycle ------------------------------------------------------------
app.on('second-instance', (_event, argv) => {
  if (!app.isReady()) return;
  const urls = urlsFromArgs(argv);
  if (urls.length) openFromOutside(urls); else showWindow();
});

app.whenReady().then(() => {
  if (!FIRST_INSTANCE) return; // this profile is already open; its window was brought forward
  Profiles.markRunning(app.getPath('userData'));
  app.on('will-quit', () => { Profiles.markStopped(app.getPath('userData')); updater?.installOnQuit?.(); });
  if (PRIVATE) {
    // Delete everything the private window kept, once this instance has fully exited (Chromium still
    // writes its cache while shutting down). Anything left is deleted the next time Eclipse starts.
    app.on('quit', deletePrivateDataAfterExit);
  } else {
    setTimeout(cleanPrivateLeftovers, 5000);
    fs.watchFile(path.join(PROFILE_BASE, 'profiles.json'), { interval: 1500 }, profilesChanged);
  }
  loadSettings();
  setupPasswords();
  loadSyncState();
  loadBookmarks();
  loadHistory();
  setupPermissions();
  setupSignIn();
  setupBlocker();
  setupDownloads();
  if (!PRIVATE) setupExtensions().catch((err) => console.error('Extensions failed to start:', err));
  buildMenu();
  createWindow();
  if (!PRIVATE) startSync();
  if (!PRIVATE) setupUpdates();
  app.on('activate', () => { if (!win) createWindow(); });
});

// A private window's instance ends with its window, on a Mac too.
app.on('window-all-closed', () => { if (!IS_MAC || PRIVATE) app.quit(); });

app.on('web-contents-created', (_e, wc) => {
  wc.on('will-attach-webview', (ev) => ev.preventDefault());
  wc.on('will-navigate', (ev, url) => {
    // Never let the dock itself navigate away.
    if (wc === uiView?.webContents) { ev.preventDefault(); return; }
    // Open mailto:, tel: etc. in the system's default app.
    if (/^(mailto|tel|sms):/i.test(url)) { ev.preventDefault(); shell.openExternal(url); }
  });
});
