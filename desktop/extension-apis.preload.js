// Chrome extension APIs that Electron and electron-chrome-extensions don't provide, so that
// extensions built for Chrome work here too: chrome.sidePanel, chrome.tabGroups (+ tabs.group),
// chrome.identity, chrome.debugger, side panels in runtime.getContexts, tabs.discard and
// tabs.captureVisibleTab, and messages from websites (externally_connectable). main.js and
// extension-apis.js do the work; this only gives each extension the functions.
//
// It's registered before the library's own preload, so it runs first. New namespaces are added
// right away; ones the library replaces (tabs, runtime) are patched at the moment the library
// freezes `chrome` (it replaces them with copies, then calls Object.freeze(chrome)).
const { contextBridge, ipcRenderer } = require('electron');

const isWorker = process.type === 'service-worker';
const href = isWorker ? '' : String(globalThis.location?.href || '');

// ---- In an extension's own pages and its service worker -------------------------------
function extensionWorld() {
  const bridge = globalThis.__eclipseCrx;
  try { delete globalThis.__eclipseCrx; } catch {}
  const chrome = globalThis.chrome;
  if (!bridge || !chrome || !chrome.runtime || !chrome.runtime.id) return;
  const extensionId = chrome.runtime.id;
  const manifest = (chrome.runtime.getManifest && chrome.runtime.getManifest()) || {};
  const perms = new Set([...(manifest.permissions || []), ...(manifest.optional_permissions || [])]);

  // chrome.runtime.lastError is set while a callback runs, as in Chrome.
  const withLastError = (message, cb, ...args) => {
    const rt = chrome.runtime;
    let set = false;
    try { Object.defineProperty(rt, 'lastError', { value: { message }, configurable: true }); set = true; } catch {}
    try { cb(...args); } finally { if (set) { try { delete rt.lastError; } catch {} } }
  };
  // A Chrome-style function: takes an optional callback last, otherwise returns a promise.
  const fn = (name, prepare) => function (...args) {
    const cb = typeof args[args.length - 1] === 'function' ? args.pop() : null;
    const run = async () => {
      if (prepare) args = await prepare(...args);
      const r = await bridge.invoke(name, ...args);
      if (r && r.error) throw new Error(r.error);
      return r ? r.value : undefined;
    };
    const p = run();
    if (!cb) return p;
    p.then((v) => cb(v), (err) => withLastError(String(err && err.message || err), cb));
    return undefined;
  };

  class Ev {
    constructor(name) { this.name = name; this.fns = []; this.on = false; }
    addListener(f) {
      if (typeof f !== 'function' || this.fns.includes(f)) return;
      this.fns.push(f);
      if (!this.on) { this.on = true; bridge.listen(extensionId, this.name, (...a) => this.dispatch(...a)); }
    }
    removeListener(f) { this.fns = this.fns.filter((x) => x !== f); }
    hasListener(f) { return this.fns.includes(f); }
    hasListeners() { return this.fns.length > 0; }
    dispatch(...a) { for (const f of [...this.fns]) { try { f(...a); } catch (e) { console.error(e); } } }
  }
  // runtime.onMessageExternal: listeners get (message, sender, sendResponse), as with onMessage.
  class MessageEv extends Ev {
    dispatch(requestId, message, sender) {
      let done = false;
      let waiting = false;
      const reply = (answered, value) => { if (done) return; done = true; bridge.invoke('runtime.reply', requestId, answered, value); };
      const sendResponse = (value) => reply(true, value === undefined ? null : JSON.parse(JSON.stringify(value)));
      for (const f of [...this.fns]) {
        let r;
        try { r = f(message, sender, sendResponse); } catch (e) { console.error(e); continue; }
        if (r === true) waiting = true;
        else if (r && typeof r.then === 'function') {
          waiting = true;
          r.then((v) => sendResponse(v), (e) => reply(true, { __error: String(e && e.message || e) }));
        }
      }
      if (!waiting) reply(false); // nobody will answer from here
    }
  }

  const define = (name, value) => {
    try { Object.defineProperty(chrome, name, { value, enumerable: true, configurable: true }); } catch {}
  };

  // ---- New namespaces (the library doesn't touch these) ----
  if (perms.has('tabGroups')) {
    define('tabGroups', {
      TAB_GROUP_ID_NONE: -1,
      Color: { GREY: 'grey', BLUE: 'blue', RED: 'red', YELLOW: 'yellow', GREEN: 'green', PINK: 'pink', PURPLE: 'purple', CYAN: 'cyan', ORANGE: 'orange' },
      get: fn('tabGroups.get'),
      query: fn('tabGroups.query'),
      update: fn('tabGroups.update'),
      move: fn('tabGroups.move'),
      onCreated: new Ev('tabGroups.onCreated'),
      onUpdated: new Ev('tabGroups.onUpdated'),
      onRemoved: new Ev('tabGroups.onRemoved'),
      onMoved: new Ev('tabGroups.onMoved'),
    });
  }
  if (perms.has('sidePanel')) {
    define('sidePanel', {
      setOptions: fn('sidePanel.setOptions'),
      getOptions: fn('sidePanel.getOptions'),
      setPanelBehavior: fn('sidePanel.setPanelBehavior'),
      getPanelBehavior: fn('sidePanel.getPanelBehavior'),
      open: fn('sidePanel.open'),
      close: fn('sidePanel.close'),
      getLayout: fn('sidePanel.getLayout'),
      onOpened: new Ev('sidePanel.onOpened'),
      onClosed: new Ev('sidePanel.onClosed'),
      Side: { LEFT: 'left', RIGHT: 'right' },
    });
  }
  if (perms.has('identity')) {
    define('identity', {
      // Synchronous in Chrome too: https://<id>.chromiumapp.org/<path>
      getRedirectURL: (p) => `https://${extensionId}.chromiumapp.org/${String(p || '').replace(/^\//, '')}`,
      launchWebAuthFlow: fn('identity.launchWebAuthFlow'),
      getAuthToken: fn('identity.getAuthToken'),
      removeCachedAuthToken: fn('identity.removeCachedAuthToken'),
      clearAllCachedAuthTokens: fn('identity.clearAllCachedAuthTokens'),
      getProfileUserInfo: fn('identity.getProfileUserInfo'),
      getAccounts: fn('identity.getAccounts'),
      onSignInChanged: new Ev('identity.onSignInChanged'),
      AccountStatus: { SYNC: 'SYNC', ANY: 'ANY' },
    });
  }
  if (perms.has('debugger')) {
    define('debugger', {
      attach: fn('debugger.attach'),
      detach: fn('debugger.detach'),
      sendCommand: fn('debugger.sendCommand'),
      getTargets: fn('debugger.getTargets'),
      onEvent: new Ev('debugger.onEvent'),
      onDetach: new Ev('debugger.onDetach'),
      DetachReason: { CANCELED_BY_USER: 'canceled_by_user', TARGET_CLOSED: 'target_closed' },
      TargetInfoType: { PAGE: 'page', BACKGROUND_PAGE: 'background_page', WORKER: 'worker', OTHER: 'other' },
    });
  }

  // A side panel closes itself with window.close(), which Chromium may refuse once the page has
  // navigated; tell main.js too, which closes the panel as Chrome does.
  if (typeof window !== 'undefined' && window.top === window && typeof window.close === 'function') {
    const close = window.close.bind(window);
    window.close = function () { bridge.invoke('window.close'); return close(); };
  }

  // ---- Message senders as Chrome describes them ----
  const tabKnown = new Map(); // webContents id -> is it a browser tab?
  const fixSender = (sender) => {
    try {
      if (!sender || !sender.tab || typeof sender.url !== 'string' || !sender.url.startsWith('chrome-extension://')) return sender;
      const id = sender.tab.id;
      if (!tabKnown.has(id)) tabKnown.set(id, !!bridge.isTab(id));
      if (tabKnown.get(id)) return sender;
      const { tab, ...rest } = sender;
      return rest;
    } catch { return sender; }
  };
  const senderFixingEvent = (ev, kind) => {
    const wrapped = new Map();
    const wrap = (cb) => {
      if (typeof cb !== 'function') return cb;
      if (!wrapped.has(cb)) {
        wrapped.set(cb, kind === 'message'
          ? function (message, sender, sendResponse) { return cb.call(this, message, fixSender(sender), sendResponse); }
          : function (port) {
            const fixed = fixSender(port && port.sender);
            if (port && fixed !== port.sender) { try { Object.defineProperty(port, 'sender', { value: fixed, configurable: true, enumerable: true }); } catch {} }
            return cb.call(this, port);
          });
      }
      return wrapped.get(cb);
    };
    const out = Object.create(Object.getPrototypeOf(ev));
    out.addListener = (cb, ...rest) => ev.addListener(wrap(cb), ...rest);
    out.removeListener = (cb) => { const w = wrapped.get(cb); if (w) ev.removeListener(w); wrapped.delete(cb); };
    out.hasListener = (cb) => wrapped.has(cb) && ev.hasListener(wrapped.get(cb));
    out.hasListeners = () => ev.hasListeners();
    return out;
  };

  // ---- Additions to namespaces the library replaces: done when it freezes `chrome` ----
  const onMessageExternal = new MessageEv('runtime.onMessageExternal');
  const patch = () => {
    const tabs = chrome.tabs;
    if (tabs && typeof tabs === 'object' && !Object.isFrozen(tabs)) {
      tabs.group = fn('tabs.group');
      tabs.ungroup = fn('tabs.ungroup');
      tabs.TAB_ID_NONE = -1;
      if (!tabs.discard) tabs.discard = fn('tabs.discard');
      if (!tabs.captureVisibleTab) tabs.captureVisibleTab = fn('tabs.captureVisibleTab');
      if (!tabs.move) tabs.move = fn('tabs.move');
      if (!tabs.highlight) tabs.highlight = fn('tabs.highlight');
    }
    const rt = chrome.runtime;
    if (rt && typeof rt === 'object' && !Object.isFrozen(rt)) {
      // Chrome's own list doesn't know about side panels here: add them.
      const nativeGetContexts = rt.getContexts;
      if (typeof nativeGetContexts === 'function') {
        rt.getContexts = fn('runtime.getContexts', async (filter = {}) => {
          let native = [];
          try { native = await nativeGetContexts.call(rt, filter || {}); } catch {}
          return [filter || {}, native || []];
        });
      }
      try { Object.defineProperty(rt, 'onMessageExternal', { value: onMessageExternal, enumerable: true, configurable: true }); } catch {}
      // Senders: Chrome gives a message from a side panel or a popup no `tab` (extensions such as
      // Claude refuse their own panel otherwise); Electron calls every page a tab. Drop it there.
      for (const [name, kind] of [['onMessage', 'message'], ['onConnect', 'port']]) {
        const ev = rt[name];
        if (ev && typeof ev.addListener === 'function') {
          try { Object.defineProperty(rt, name, { value: senderFixingEvent(ev, kind), enumerable: true, configurable: true }); } catch {}
        }
      }
    }
  };
  const freeze = Object.freeze;
  let patched = false;
  Object.freeze = function (o) {
    if (!patched && o === chrome) { patched = true; Object.freeze = freeze; try { patch(); } catch (e) { console.error(e); } }
    return freeze.apply(this, arguments);
  };
}

// ---- On websites an extension lets talk to it (manifest "externally_connectable") ---------
function websiteWorld() {
  const bridge = globalThis.__eclipseCrxPage;
  try { delete globalThis.__eclipseCrxPage; } catch {}
  if (!bridge) return;
  const w = globalThis;
  if (!w.chrome) { try { Object.defineProperty(w, 'chrome', { value: {}, writable: true, configurable: true, enumerable: true }); } catch { return; } }
  // Chromium may already have put its own chrome.runtime here; its sendMessage can't reach
  // extensions in this browser, so ours replaces it.
  const rt = () => w.chrome.runtime;
  const setLastError = (message) => { try { Object.defineProperty(rt(), 'lastError', { value: message ? { message } : undefined, configurable: true, writable: true }); } catch {} };
  // chrome.runtime.sendMessage(extensionId, message, options?, callback?)
  function sendMessage(...args) {
    const cb = typeof args[args.length - 1] === 'function' ? args.pop() : null;
    const [extensionId, message] = args;
    const run = async () => {
      if (typeof extensionId !== 'string') throw new Error('chrome.runtime.sendMessage() called from a webpage must specify an Extension ID (string) for its first argument.');
      const r = await bridge.send(extensionId, message === undefined ? null : JSON.parse(JSON.stringify(message)));
      if (r && r.error) throw new Error(r.error);
      return r || {};
    };
    const p = run();
    if (!cb) return p.then((r) => r.value);
    const call = (message, value) => { setLastError(message); try { cb(value); } finally { setLastError(null); } };
    p.then((r) => (r.noResponse ? call('The message port closed before a response was received.') : call(null, r.value)),
      (err) => call(String(err && err.message || err)));
    return undefined;
  }
  const native = rt();
  if (native && typeof native === 'object') {
    try { Object.defineProperty(native, 'sendMessage', { value: sendMessage, configurable: true, writable: true, enumerable: true }); } catch {}
  }
  if (!rt() || rt().sendMessage !== sendMessage) {
    try { Object.defineProperty(w.chrome, 'runtime', { value: { sendMessage, lastError: undefined }, configurable: true, writable: true, enumerable: true }); } catch {}
  }
}

// ---- Set up for the kind of page this is ------------------------------------------------
try {
  if (isWorker || href.startsWith('chrome-extension://')) {
    contextBridge.exposeInMainWorld('__eclipseCrx', {
      invoke: (name, ...args) => ipcRenderer.invoke('eclipse-crx', name, ...args),
      isTab: (id) => ipcRenderer.sendSync('eclipse-crx-is-tab', id) === true,
      // Through the extension library's router, so events wake the service worker.
      listen: (extensionId, name, cb) => {
        ipcRenderer.send('crx-add-listener', extensionId, name);
        ipcRenderer.on(`crx-${name}`, (_e, ...args) => cb(...args));
      },
    });
    contextBridge.executeInMainWorld({ func: extensionWorld });
  } else if (/^https?:/.test(href)) { // a page or a frame in one (e.g. claude.ai in Claude's side panel)
    // Only on sites an installed extension lists; main.js checks the site again on every message.
    const ids = JSON.parse(ipcRenderer.sendSync('eclipse-crx-external-ids') || '[]');
    if (ids.length) {
      contextBridge.exposeInMainWorld('__eclipseCrxPage', {
        send: (extensionId, message) => ipcRenderer.invoke('eclipse-crx-external', extensionId, message),
      });
      contextBridge.executeInMainWorld({ func: websiteWorld });
    }
  }
} catch (err) {
  console.error('Eclipse extension APIs:', err);
}
