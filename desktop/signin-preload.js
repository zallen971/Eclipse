// Runs in every page before its own scripts. On Google's sign-in pages only (see setupSignIn
// in main.js), make navigator describe Firefox so it matches the user agent sent there.
const { contextBridge, ipcRenderer } = require('electron');

if (location.hostname === 'accounts.google.com') {
  const ua = ipcRenderer.sendSync('sign-in-ua');
  if (ua) {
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
      args: [ua],
    });
  }
}
