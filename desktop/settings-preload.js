// Runs in every page, but only gives the browser's own Settings page (ui/settings.html) a
// way to talk to main.js. main.js also checks that calls come from that page.
const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'file:' && /\/ui\/settings\.html$/.test(location.pathname)) {
  contextBridge.exposeInMainWorld('settingsApi', {
    call: (action, arg) => ipcRenderer.invoke('settings', action, arg),
    onState: (cb) => ipcRenderer.on('settings-state', (_e, state) => cb(state)),
  });
}
