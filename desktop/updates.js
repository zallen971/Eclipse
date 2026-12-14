// Automatic updates, from the public repository's GitHub releases.
// - Windows and Linux: electron-updater downloads the new version in the background and installs it
//   when you quit (or right away if you choose Restart).
// - Mac: the app isn't signed with an Apple Developer ID, and macOS's own updater (Squirrel) only
//   installs signed updates. So it downloads the new .dmg itself, checks it against the checksum
//   GitHub lists for it, and on Restart replaces the app with the one in the .dmg and opens it again.
//   If replacing isn't possible (say, the app is somewhere it can't write), it opens the .dmg instead,
//   to drag Eclipse into Applications.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const CHECK_EVERY = 6 * 36e5; // 6 hours

// "1.2.10" > "1.2.9"
function newer(a, b) {
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}
// The .dmg for this Mac in a release: Apple silicon builds end in -arm64.
function macAsset(release, arch) {
  const v = String(release.tag_name || '').replace(/^v/, '');
  const want = arch === 'arm64' ? `Eclipse-${v}-arm64.dmg` : `Eclipse-${v}.dmg`;
  return (release.assets || []).find((a) => a.name === want) || null;
}

/**
 * @param {object} o
 * @param {Electron.App} o.app
 * @param {(url: string, init?: object) => Promise<Response>} o.fetch
 * @param {{ owner: string, repo: string }} o.repo
 * @param {() => boolean} o.auto              the setting: download and install by itself
 * @param {(state: object) => void} o.onState
 * @param {(version: string) => Promise<boolean>} o.askRestart  true: restart now
 * @param {string} [o.feedUrl]   for tests (Windows and Linux): where to look instead of GitHub
 * @param {string} [o.bundle]    for tests (Mac): the app to replace
 * @param {object} [o.env]       for tests (Mac): the install script's environment
 * @param {number} [o.firstCheck] ms after starting to check first (30 s)
 */
function createUpdater(o) {
  const platform = o.platform || process.platform;
  const arch = o.arch || process.arch;
  const state = { status: 'idle', current: o.app.getVersion(), version: null, progress: 0, error: null, checked: 0, mac: platform === 'darwin' };
  const set = (patch) => { Object.assign(state, patch); o.onState({ ...state }); };
  let asked = false;

  // ---- Windows and Linux: electron-updater ----
  let eu = null;
  if (platform !== 'darwin') {
    eu = require('electron-updater').autoUpdater;
    // feedUrl (tests): a folder of installers and latest*.yml served over HTTP, instead of GitHub.
    eu.setFeedURL(o.feedUrl ? { provider: 'generic', url: o.feedUrl } : { provider: 'github', owner: o.repo.owner, repo: o.repo.repo });
    eu.autoInstallOnAppQuit = true;
    eu.logger = null;
    eu.on('checking-for-update', () => set({ status: 'checking', error: null }));
    eu.on('update-not-available', () => set({ status: 'none', checked: Date.now() }));
    eu.on('update-available', (info) => set({ status: eu.autoDownload ? 'downloading' : 'available', version: info.version, progress: 0, checked: Date.now() }));
    eu.on('download-progress', (p) => set({ status: 'downloading', progress: Math.round(p.percent || 0) }));
    eu.on('update-downloaded', (info) => { set({ status: 'ready', version: info.version, progress: 100 }); offerRestart(); });
    eu.on('error', (err) => set({ status: 'error', error: short(err) }));
  }
  const short = (err) => String(err?.message || err).split('\n')[0].slice(0, 200);

  async function offerRestart() {
    if (asked) return;
    asked = true;
    if (await o.askRestart(state.version)) restart();
  }

  // ---- Mac: download the .dmg ourselves ----
  let macDmg = null;
  async function macCheck(download) {
    set({ status: 'checking', error: null });
    const r = await o.fetch(`https://api.github.com/repos/${o.repo.owner}/${o.repo.repo}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error(r.status === 404 ? 'No releases yet' : `GitHub answered ${r.status}`);
    const release = await r.json();
    const version = String(release.tag_name || '').replace(/^v/, '');
    if (!newer(version, state.current)) { set({ status: 'none', checked: Date.now() }); return; }
    const asset = macAsset(release, arch);
    if (!asset) throw new Error(`The ${version} release has no installer for this Mac yet`);
    set({ version, checked: Date.now(), status: download ? 'downloading' : 'available', progress: 0 });
    macRelease = { version, asset };
    // The download goes on in the background, so a check answers as soon as it knows.
    if (download) macDownload(asset).catch((err) => set({ status: 'error', error: short(err) }));
  }
  let macRelease = null;
  async function macDownload(asset) {
    set({ status: 'downloading', progress: 0 });
    const dir = path.join(o.app.getPath('userData'), 'Updates');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, asset.name);
    const res = await o.fetch(asset.browser_download_url);
    if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
    const total = Number(res.headers.get('content-length')) || asset.size || 0;
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(`${file}.part`);
    let got = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value);
      got += value.length;
      if (!out.write(value)) await new Promise((ok) => out.once('drain', ok));
      if (total) set({ progress: Math.min(99, Math.round((got / total) * 100)) });
    }
    await new Promise((ok, fail) => out.end((err) => (err ? fail(err) : ok())));
    // GitHub lists each file's checksum ("sha256:…"); the download must match it.
    const digest = String(asset.digest || '');
    if (digest.startsWith('sha256:') && digest.slice(7) !== hash.digest('hex')) {
      fs.rmSync(`${file}.part`, { force: true });
      throw new Error('The download didn’t match its checksum, so it wasn’t used');
    }
    fs.renameSync(`${file}.part`, file);
    macDmg = file;
    set({ status: 'ready', progress: 100 });
    offerRestart();
  }

  // Replace this app with the one in the .dmg, after we quit, then open it (reopen: false when
  // the app is quitting anyway: the next start is the new version).
  function macInstall({ reopen = true } = {}) {
    const bundle = o.bundle || path.resolve(process.execPath, '..', '..', '..'); // …/Eclipse.app
    const canReplace = bundle.endsWith('.app') && (() => { try { fs.accessSync(path.dirname(bundle), fs.constants.W_OK); return true; } catch { return false; } })();
    if (!canReplace) { if (reopen) { require('electron').shell.openPath(macDmg); o.app.quit(); } return; }
    const script = path.join(os.tmpdir(), `eclipse-update-${process.pid}.sh`);
    fs.writeFileSync(script, [
      '#!/bin/sh',
      // Wait for this app to quit.
      `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.3; done`,
      'MNT=$(mktemp -d /tmp/eclipse-update.XXXXXX)',
      'if hdiutil attach -nobrowse -readonly -mountpoint "$MNT" "$1" >/dev/null; then',
      '  APP=$(ls -d "$MNT"/*.app 2>/dev/null | head -n 1)',
      '  if [ -n "$APP" ] && rm -rf "$2.old" && mv "$2" "$2.old"; then',
      '    if ditto "$APP" "$2"; then rm -rf "$2.old"; rm -f "$1"',
      '    else rm -rf "$2"; mv "$2.old" "$2"', // copying failed: put the old one back
      '    fi',
      '  fi',
      '  hdiutil detach "$MNT" >/dev/null 2>&1',
      'fi',
      'rmdir "$MNT" 2>/dev/null',
      ...(reopen ? ['open "$2"'] : []),
      'rm -f "$0"',
      '',
    ].join('\n'), { mode: 0o755 });
    spawn('/bin/sh', [script, macDmg, bundle], { detached: true, stdio: 'ignore', env: o.env || process.env }).unref();
    installed = true;
    if (reopen) o.app.quit();
  }
  let installed = false;
  // Quitting with an update downloaded installs it, as electron-updater does on Windows and Linux.
  function installOnQuit() {
    if (eu || installed || state.status !== 'ready' || !macDmg) return;
    try { macInstall({ reopen: false }); } catch { /* it updates from the menu next time */ }
  }

  async function check({ download = o.auto() } = {}) {
    if (['checking', 'downloading', 'ready'].includes(state.status)) return; // busy, or already has the new version
    try {
      if (eu) { eu.autoDownload = download; await eu.checkForUpdates(); } else await macCheck(download);
    } catch (err) {
      set({ status: 'error', error: short(err) });
    }
  }
  function restart() {
    if (state.status !== 'ready') return;
    if (eu) eu.quitAndInstall(false, true); else macInstall();
  }
  async function download() {
    if (state.status !== 'available') return;
    if (eu) { set({ status: 'downloading', progress: 0 }); eu.downloadUpdate().catch((err) => set({ status: 'error', error: short(err) })); } else if (macRelease) macDownload(macRelease.asset).catch((err) => set({ status: 'error', error: short(err) }));
  }

  // First check a little after starting, then every few hours.
  setTimeout(() => check(), o.firstCheck ?? 30e3);
  setInterval(() => check(), CHECK_EVERY);

  return { check: () => check(), download, restart, installOnQuit, state: () => ({ ...state }) };
}

module.exports = { createUpdater, newer, macAsset };
