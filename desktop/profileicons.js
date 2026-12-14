// Each profile's own icon and launcher, so a profile can sit in the taskbar, Dock, Start menu or app
// list as an app of its own, and opening it opens that profile:
//
//   Windows  The profile's windows get a taskbar button of their own (their own app ID), with the
//            Eclipse icon wearing the profile's badge. Pinning it keeps it, and clicking it opens the
//            profile. A Start menu shortcut "Eclipse (Work)" opens it too.
//   Mac      Each profile is its own app instance, so it already has a Dock icon of its own; it gets
//            the badge. A small launcher app, ~/Applications/Eclipse (Work).app, can be kept in the Dock.
//   Linux    A launcher in the app list, "Eclipse (Work)", with the badged icon. (Windows of every
//            profile still group under Eclipse's own icon in most docks: the window class can't differ.)
//
// The badge (a circle in the profile's color with its initial) is drawn by the caller (main.js) and
// handed here as PNGs of several sizes; this module only writes files.
const fs = require('fs');
const path = require('path');

// ---- Icon file formats ----
// .ico with PNG images inside (Windows Vista and later read these).
function ico(pngs) {
  const list = [...pngs].sort((a, b) => a.size - b.size);
  const head = Buffer.alloc(6 + 16 * list.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(list.length, 4);
  let offset = head.length;
  list.forEach((p, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(p.size >= 256 ? 0 : p.size, e);     // 0 means 256
    head.writeUInt8(p.size >= 256 ? 0 : p.size, e + 1);
    head.writeUInt8(0, e + 2); head.writeUInt8(0, e + 3);
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(p.buf.length, e + 8); head.writeUInt32LE(offset, e + 12);
    offset += p.buf.length;
  });
  return Buffer.concat([head, ...list.map((p) => p.buf)]);
}

// .icns with PNG images inside (macOS 10.7 and later).
const ICNS_TYPES = { 16: 'icp4', 32: 'icp5', 64: 'icp6', 128: 'ic07', 256: 'ic08', 512: 'ic09', 1024: 'ic10' };
function icns(pngs) {
  const parts = pngs.filter((p) => ICNS_TYPES[p.size]).map((p) => {
    const h = Buffer.alloc(8);
    h.write(ICNS_TYPES[p.size], 0, 'ascii');
    h.writeUInt32BE(p.buf.length + 8, 4);
    return Buffer.concat([h, p.buf]);
  });
  const body = Buffer.concat(parts);
  const h = Buffer.alloc(8);
  h.write('icns', 0, 'ascii');
  h.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([h, body]);
}

// ---- Names ----
const displayName = (appName, profile) => `${appName} (${profile.name})`;
// Safe as a file name on every system.
const fileName = (s) => String(s).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^[.\s]+|[.\s]+$/g, '') || 'Profile';
const appUserModelId = (baseId, profileId) => `${baseId}.profile.${profileId}`;

// ---- Linux: a .desktop launcher ----
const quoteExec = (s) => (/[\s"'\\$`]/.test(s) ? `"${String(s).replace(/(["`$\\])/g, '\\$1')}"` : s);
function desktopEntry({ name, exec, args = [], icon, comment = '' }) {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    `Name=${name}`,
    comment ? `Comment=${comment}` : null,
    `Exec=${[exec, ...args].map(quoteExec).join(' ')} %U`,
    `Icon=${icon}`,
    'Terminal=false',
    'Categories=Network;WebBrowser;',
    'StartupNotify=true',
    '',
  ].filter((l) => l !== null).join('\n');
}

// ---- Mac: a launcher app ----
// A tiny app whose only job is to open Eclipse with this profile. Keep it in the Dock to have the
// profile there.
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function writeMacLauncher(dir, { name, bundleId, appBundle, args, icnsBuf }) {
  const app = path.join(dir, `${fileName(name)}.app`);
  const tmp = `${app}.tmp-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(path.join(tmp, 'Contents', 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'Contents', 'Resources'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>${xml(name)}</string>
  <key>CFBundleDisplayName</key><string>${xml(name)}</string>
  <key>CFBundleIdentifier</key><string>${xml(bundleId)}</string>
  <key>CFBundleExecutable</key><string>launch</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSUIElement</key><true/>
</dict>
</plist>
`);
  const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  fs.writeFileSync(path.join(tmp, 'Contents', 'MacOS', 'launch'),
    `#!/bin/sh\n# Opens ${name.replace(/\n/g, ' ')}.\nexec /usr/bin/open -n -a ${sh(appBundle)} --args ${args.map(sh).join(' ')}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(tmp, 'Contents', 'Resources', 'icon.icns'), icnsBuf);
  fs.rmSync(app, { recursive: true, force: true });
  fs.renameSync(tmp, app);
  return app;
}

// ---- Where launchers go ----
function places({ platform, home, appData, xdgDataHome }) {
  if (platform === 'win32') return { dir: path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), ext: '.lnk' };
  if (platform === 'darwin') return { dir: path.join(home, 'Applications'), ext: '.app' };
  return { dir: path.join(xdgDataHome || path.join(home, '.local', 'share'), 'applications'), ext: '.desktop' };
}
// Linux launchers are named by profile ID (stable across renames); the others by the name you see.
const launcherPath = (where, platform, appName, profile, desktopPrefix) => (platform === 'linux'
  ? path.join(where.dir, `${desktopPrefix}-${profile.id}.desktop`)
  : path.join(where.dir, `${fileName(displayName(appName, profile))}${where.ext}`));

module.exports = { ico, icns, desktopEntry, writeMacLauncher, places, launcherPath, displayName, fileName, appUserModelId };
