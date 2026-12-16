// Gives the browser UI (and only the UI) a small, safe API to talk to main.js.
const { contextBridge, ipcRenderer } = require('electron');

// Messages main.js may send to the dock.
const CHANNELS = new Set([
  'state', 'dock', 'focus-address', 'thumb', 'downloads',
  'find-open', 'find-close', 'find-result', 'find-step', 'spread-peek',
  'bookmarks', 'extensions', 'library-open', 'bm-prompt', 'top', 'address-hold-end', 'page-menu', 'site-ask', 'history-list', 'side-panel',
]);

contextBridge.exposeInMainWorld('browser', {
  send: (action, arg) => ipcRenderer.send('ui', action, arg),
  on: (channel, cb) => {
    if (CHANNELS.has(channel)) ipcRenderer.on(channel, (_e, data) => cb(data));
  },
  suggest: (query) => ipcRenderer.invoke('suggest', query),
});
