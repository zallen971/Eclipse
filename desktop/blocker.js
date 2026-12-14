// Built-in ad and tracker blocking, with the Ghostery adblocker engine (MPL-2.0) and the
// EasyList, EasyPrivacy and uBlock Origin filter lists.
// - The lists are downloaded once, compiled, and cached in a file shared by every profile; they're
//   refreshed every few days in the background. Until the first download finishes nothing is blocked.
// - Requests a page makes to ad and tracking servers are cancelled; ad spaces left behind are
//   hidden (cosmetic filters, through the engine's own page script).
// - The page itself is never blocked, and a site you turn blocking off for loads everything.
const fs = require('fs');
const path = require('path');

const MAX_AGE = 4 * 864e5; // refresh the lists after 4 days

/**
 * @param {object} o
 * @param {Electron.Session} o.session
 * @param {Electron.IpcMain} o.ipcMain
 * @param {string} o.cacheFile    where the compiled lists are kept
 * @param {(url: string) => Promise<Response>} o.fetch
 * @param {() => boolean} o.enabled           the setting
 * @param {(host: string) => boolean} o.allowed  sites where blocking is off
 * @param {(wc: Electron.WebContents, count: number) => void} [o.onBlocked]
 * @param {() => Promise<any>} [o.build]      for tests: make the engine another way
 */
function createBlocker(o) {
  const { ElectronBlocker, adsAndTrackingLists } = require('@ghostery/adblocker-electron');
  let engine = null;
  let updating = null;
  const blockedBy = new Map(); // webContents id -> count on the current page

  const read = () => { try { return { data: fs.readFileSync(o.cacheFile), age: Date.now() - fs.statSync(o.cacheFile).mtimeMs }; } catch { return null; } };
  function load() {
    const c = read();
    if (c) {
      try { engine = ElectronBlocker.deserialize(new Uint8Array(c.data)); } catch { engine = null; } // older format: rebuild
    }
    if (!engine || c.age > MAX_AGE) update();
  }
  function update() {
    if (updating) return updating;
    const build = o.build || (() => ElectronBlocker.fromLists(o.fetch, adsAndTrackingLists, { loadCosmeticFilters: true, loadNetworkFilters: true }));
    updating = build().then((e) => {
      engine = e;
      fs.mkdirSync(path.dirname(o.cacheFile), { recursive: true });
      const tmp = `${o.cacheFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, Buffer.from(e.serialize()));
      fs.renameSync(tmp, o.cacheFile);
    }).catch((err) => console.error('Ad blocker lists couldn’t be updated:', err.message))
      .finally(() => { updating = null; });
    return updating;
  }

  // The site of the page a request belongs to (its tab's address), or '' for none.
  function pageHost(wc) {
    try { return new URL(wc.getURL()).hostname; } catch { return ''; }
  }
  const active = (wc) => {
    if (!engine || !o.enabled() || !wc || wc.isDestroyed?.()) return false;
    const url = wc.getURL();
    if (!/^https?:/.test(url)) return false; // the browser's own pages, extension pages
    return !o.allowed(pageHost(wc));
  };

  o.session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    const wc = details.webContents;
    if (details.resourceType === 'mainFrame' || !active(wc) || /^chrome-extension:/.test(details.url)) { callback({}); return; }
    engine.onBeforeRequest(details, (r) => {
      if (r.cancel || r.redirectURL) {
        const n = (blockedBy.get(wc.id) || 0) + 1;
        blockedBy.set(wc.id, n);
        o.onBlocked?.(wc, n);
      }
      callback(r);
    });
  });
  o.session.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (details, callback) => {
    if (!active(details.webContents)) { callback({}); return; }
    engine.onHeadersReceived(details, callback);
  });
  // Hiding leftover ad spaces: the engine's page script asks for the rules for its page.
  o.session.registerPreloadScript({ type: 'frame', filePath: require.resolve('@ghostery/adblocker-electron-preload') });
  o.ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', (event, url, msg) => {
    if (!active(event.sender)) return undefined;
    return engine.onInjectCosmeticFilters(event, url, msg);
  });
  o.ipcMain.handle('@ghostery/adblocker/is-mutation-observer-enabled', () => !!engine?.config.enableMutationObserver);

  load();
  return {
    update,
    ready: () => !!engine,
    // How many requests were blocked on a tab's current page (reset when it loads a new page).
    count: (wc) => blockedBy.get(wc.id) || 0,
    resetCount: (wc) => blockedBy.delete(wc.id),
  };
}

module.exports = { createBlocker };
