// Finds the folders that cloud services keep in step on this computer (Google Drive, iCloud
// Drive, OneDrive, Dropbox), so sync can be set up with one click instead of a folder picker.
// Only looks where each service's own app puts its folder; nothing is read inside them.
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * @returns {Promise<{ id: string, name: string, folder: string }[]>} Google Drive first. `name` says
 * which account when a service has more than one here.
 * The options are for tests: another system's layout, a made-up home folder.
 */
async function find({ platform = process.platform, home = os.homedir(), env = process.env, exists = isDir, list = listDir, read = readText } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const candidates = [];
  // known: the service's own app is known to have made it (no need to check, see below).
  const add = (id, service, folder, account, known = false) => {
    if (folder && !candidates.some((f) => f.folder === folder)) candidates.push({ id, name: account ? `${service} (${account})` : service, folder, known });
  };
  // Folders in ~/Library/CloudStorage (Mac), e.g. "GoogleDrive-name@example.com", "OneDrive-Personal".
  const cloudStorage = (prefix) => {
    const dir = p.join(home, 'Library', 'CloudStorage');
    return list(dir).filter((n) => n === prefix || n.startsWith(`${prefix}-`))
      .map((n) => ({ dir: p.join(dir, n), account: n.slice(prefix.length + 1) }));
  };

  // Google Drive for desktop.
  if (platform === 'darwin') {
    const drives = cloudStorage('GoogleDrive');
    for (const d of drives) add('google', 'Google Drive', p.join(d.dir, 'My Drive'), drives.length > 1 ? d.account : '', true);
    add('google', 'Google Drive', '/Volumes/GoogleDrive/My Drive');
    add('google', 'Google Drive', p.join(home, 'Google Drive')); // the older Backup and Sync app
  } else if (platform === 'win32') {
    // It shows Drive as its own drive letter (G: unless changed), with "My Drive" at the top.
    for (const letter of 'GHIJKLMNOPQRSTUVWXYZDEF') add('google', 'Google Drive', `${letter}:\\My Drive`);
    add('google', 'Google Drive', p.join(home, 'My Drive'));     // "mirror files" mode
    add('google', 'Google Drive', p.join(home, 'Google Drive')); // the older Backup and Sync app
  }

  // iCloud Drive.
  if (platform === 'darwin') add('icloud', 'iCloud Drive', p.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'));
  else if (platform === 'win32') add('icloud', 'iCloud Drive', p.join(home, 'iCloudDrive'));

  // OneDrive.
  if (platform === 'win32') {
    add('onedrive', 'OneDrive', env.OneDriveConsumer || env.OneDrive);
    if (env.OneDriveCommercial && env.OneDriveCommercial !== (env.OneDriveConsumer || env.OneDrive)) {
      add('onedrive', 'OneDrive', env.OneDriveCommercial, p.basename(env.OneDriveCommercial).replace(/^OneDrive - /, ''));
    }
  } else if (platform === 'darwin') {
    const drives = cloudStorage('OneDrive');
    for (const d of drives) add('onedrive', 'OneDrive', d.dir, drives.length > 1 ? d.account : '', true);
    // Older versions of the OneDrive app: ~/OneDrive, or ~/OneDrive - <organization>.
    for (const n of list(home).filter((x) => x === 'OneDrive' || x.startsWith('OneDrive - '))) {
      add('onedrive', 'OneDrive', p.join(home, n), n.slice('OneDrive - '.length));
    }
  }

  // Dropbox: its app says where its folders are.
  const infoFiles = platform === 'win32'
    ? [env.APPDATA, env.LOCALAPPDATA].filter(Boolean).map((d) => p.join(d, 'Dropbox', 'info.json'))
    : [p.join(home, '.dropbox', 'info.json')];
  for (const file of infoFiles) {
    let info = null;
    try { info = JSON.parse(read(file)); } catch { /* no Dropbox here */ }
    if (info?.personal?.path) add('dropbox', 'Dropbox', info.personal.path, info.business?.path ? 'Personal' : '');
    if (info?.business?.path) add('dropbox', 'Dropbox', info.business.path, info.personal?.path ? 'Business' : '');
  }
  if (platform === 'darwin') for (const d of cloudStorage('Dropbox')) add('dropbox', 'Dropbox', d.dir, d.account, true);
  add('dropbox', 'Dropbox', p.join(home, 'Dropbox'));

  // Check the others all at once, and give up on any that doesn't answer quickly (a disconnected
  // network drive can take a long time to say it isn't there). Folders in ~/Library/CloudStorage
  // aren't checked: there the service's app made the folder, and looking inside can wait on a
  // macOS permission prompt or on the app starting up, which would hide them.
  const timeout = new Promise((resolve) => { setTimeout(resolve, 1500, false); });
  const there = await Promise.all(candidates.map((c) => c.known || Promise.race([Promise.resolve(exists(c.folder)).catch(() => false), timeout])));
  return candidates.filter((_, i) => there[i] === true).map(({ known, ...c }) => c);
}

// Where the folder picker opens on a Mac: the cloud services' folders, if there are any.
function pickerStart({ platform = process.platform, home = os.homedir() } = {}) {
  const dir = path.join(home, 'Library', 'CloudStorage');
  return platform === 'darwin' && listDir(dir).length ? dir : undefined;
}

async function isDir(dir) { try { return (await fs.promises.stat(dir)).isDirectory(); } catch { return false; } }
function listDir(dir) { try { return fs.readdirSync(dir); } catch { return []; } }
function readText(file) { return fs.readFileSync(file, 'utf8'); }

module.exports = { find, pickerStart };
