// Runs in every page before its own scripts. On Google's sites only (see setupSignIn in main.js),
// make what the page's scripts see match what the requests say:
//   chrome mode: the "Google Chrome" brand in navigator.userAgentData, as Chrome reports it, and on
//                the sign-in pages the parts of window.chrome that Chrome has;
//   firefox mode (sign-in pages only): navigator describes Firefox.
const { contextBridge, ipcRenderer } = require('electron');

const GOOGLE = /(^|\.)(google\.com|gstatic\.com|googleapis\.com|googleusercontent\.com|youtube\.com)$/;
if (location.protocol === 'https:' && GOOGLE.test(location.hostname)) {
  let info = null;
  try { info = JSON.parse(ipcRenderer.sendSync('sign-in-ua') || 'null'); } catch { /* leave the page as it is */ }

  if (info?.mode === 'firefox') {
    contextBridge.executeInMainWorld({
      func: (ua) => {
        const os = /\(([^;)]+(?:; [^;)]+)*); rv:/.exec(ua)?.[1] || '';
        const nav = Navigator.prototype;
        const set = (name, value) => Object.defineProperty(nav, name, { get: () => value, configurable: true, enumerable: true });
        set('userAgent', ua);
        set('appVersion', `5.0 (${os.startsWith('Windows') ? 'Windows' : os.startsWith('Macintosh') ? 'Macintosh' : 'X11'})`);
        set('vendor', '');
        set('productSub', '20100101');
        set('oscpu', os.replace(/^(Macintosh|X11); /, ''));
        delete nav.userAgentData; // Firefox has no client hints
      },
      args: [info.ua],
    });
  } else if (info?.mode === 'chrome') {
    contextBridge.executeInMainWorld({
      func: (major, full, signIn) => {
        const add = (list, version) => (list.some((b) => b.brand === 'Google Chrome') ? list : [...list, { brand: 'Google Chrome', version }]);
        const proto = window.NavigatorUAData?.prototype;
        if (proto) {
          const brands = Object.getOwnPropertyDescriptor(proto, 'brands');
          if (brands?.get) {
            Object.defineProperty(proto, 'brands', { get() { return add(brands.get.call(this), major); }, configurable: true, enumerable: true });
          }
          const high = proto.getHighEntropyValues;
          if (high) {
            proto.getHighEntropyValues = function getHighEntropyValues(hints) {
              return high.call(this, hints).then((v) => {
                if (v.brands) v.brands = add(v.brands, major);
                if (v.fullVersionList) v.fullVersionList = add(v.fullVersionList, full);
                return v;
              });
            };
          }
          const toJSON = proto.toJSON;
          if (toJSON) proto.toJSON = function toJSON2() { const v = toJSON.call(this); v.brands = add(v.brands || [], major); return v; };
        }
        // Chrome's window.chrome has these; Electron's is empty.
        if (signIn && window.chrome) {
          const c = window.chrome;
          if (!('app' in c)) {
            c.app = {
              isInstalled: false,
              InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
              RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
              getDetails() { return null; },
              getIsInstalled() { return false; },
              runningState() { return 'cannot_run'; },
            };
          }
          if (!('csi' in c)) {
            c.csi = function csi() {
              const t = performance.timing;
              return { startE: t.navigationStart, onloadT: t.domContentLoadedEventEnd, pageT: performance.now(), tran: 15 };
            };
          }
          if (!('loadTimes' in c)) {
            c.loadTimes = function loadTimes() {
              const t = performance.timing;
              const nav = performance.getEntriesByType('navigation')[0];
              return {
                requestTime: t.navigationStart / 1000, startLoadTime: t.navigationStart / 1000,
                commitLoadTime: t.responseStart / 1000, finishDocumentLoadTime: t.domContentLoadedEventEnd / 1000,
                finishLoadTime: t.loadEventEnd / 1000, firstPaintTime: 0, firstPaintAfterLoadTime: 0,
                navigationType: 'Other', wasFetchedViaSpdy: nav?.nextHopProtocol === 'h2',
                wasNpnNegotiated: nav?.nextHopProtocol === 'h2', npnNegotiatedProtocol: nav?.nextHopProtocol || 'unknown',
                wasAlternateProtocolAvailable: false, connectionInfo: nav?.nextHopProtocol || 'http/1.1',
              };
            };
          }
        }
      },
      args: [info.major, info.full, !!info.signIn],
    });
  }
}
