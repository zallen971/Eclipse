// Importing bookmarks from other browsers installed on this computer, or from a bookmarks
// file (the HTML file every browser can export). Folders are kept: each bookmark comes with
// the path of folders it's in. What's on the other browser's bookmarks bar (toolbar) goes
// to the top level; its other top-level folders ("Other bookmarks" and so on) stay folders.
//
// Each source is read on its own; a browser that isn't installed, or a profile that can't
// be read, is simply left out of the list.
const fs = require('fs');
const os = require('os');
const path = require('path');

// Where Chromium-based browsers keep their profiles. win: under %LOCALAPPDATA% (Opera:
// %APPDATA%), mac: under ~/Library/Application Support, linux: under ~/.config (plus Snap
// and Flatpak copies, relative to the home folder).
const CHROMIUM = [
  { name: 'Google Chrome', win: 'Google/Chrome/User Data', mac: 'Google/Chrome', linux: ['google-chrome', '~/.var/app/com.google.Chrome/config/google-chrome'] },
  { name: 'Microsoft Edge', win: 'Microsoft/Edge/User Data', mac: 'Microsoft Edge', linux: ['microsoft-edge', '~/.var/app/com.microsoft.Edge/config/microsoft-edge'] },
  { name: 'Brave', win: 'BraveSoftware/Brave-Browser/User Data', mac: 'BraveSoftware/Brave-Browser', linux: ['BraveSoftware/Brave-Browser', '~/.var/app/com.brave.Browser/config/BraveSoftware/Brave-Browser'] },
  { name: 'Vivaldi', win: 'Vivaldi/User Data', mac: 'Vivaldi', linux: ['vivaldi'] },
  { name: 'Opera', winRoaming: 'Opera Software/Opera Stable', mac: 'com.operasoftware.Opera', linux: ['opera'] },
  { name: 'Chromium', win: 'Chromium/User Data', mac: 'Chromium', linux: ['chromium', '~/snap/chromium/common/chromium', '~/.var/app/org.chromium.Chromium/config/chromium'] },
];
const FIREFOX = { win: 'Mozilla/Firefox', mac: 'Firefox', linux: ['~/.mozilla/firefox', '~/snap/firefox/common/.mozilla/firefox', '~/.var/app/org.mozilla.firefox/.mozilla/firefox'] };

// dirs: { home, appData (Roaming on Windows), localAppData (Windows only) }; platform: process.platform.
function browserDirs(dirs, platform = process.platform) {
  const rel = (base, p) => (p.startsWith('~/') ? path.join(dirs.home, p.slice(2)) : path.join(base, p));
  const pick = (b) => {
    if (platform === 'win32') {
      if (b.winRoaming) return [path.join(dirs.appData, b.winRoaming)];
      return b.win ? [path.join(dirs.localAppData || path.join(dirs.home, 'AppData', 'Local'), b.win)] : [];
    }
    if (platform === 'darwin') return b.mac ? [path.join(dirs.appData, b.mac)] : [];
    return (b.linux || []).map((p) => rel(dirs.appData, p));
  };
  const firefox = platform === 'win32' ? [path.join(dirs.appData, FIREFOX.win)]
    : platform === 'darwin' ? [path.join(dirs.appData, FIREFOX.mac)]
      : FIREFOX.linux.map((p) => rel(dirs.appData, p));
  return { chromium: CHROMIUM.map((b) => ({ name: b.name, dirs: pick(b) })), firefox };
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const isWebUrl = (u) => /^https?:\/\/[^\s]+$/i.test(String(u || ''));
const subdirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; } };

// ---- Chromium-based browsers: <profile>/Bookmarks is JSON ----
// date_added is microseconds since 1601-01-01.
const chromeTime = (v) => { const n = Number(v); return n > 0 ? Math.round(n / 1000 - 11644473600000) : null; };
function readChromiumFile(file) {
  const data = readJson(file);
  if (!data?.roots) return null;
  const out = [];
  const walk = (node, folder) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'url') { if (isWebUrl(node.url)) out.push({ title: String(node.name || ''), url: node.url, added: chromeTime(node.date_added), folder }); return; }
    for (const c of Array.isArray(node.children) ? node.children : []) {
      walk(c, c?.type === 'folder' ? [...folder, String(c.name || 'Untitled folder')] : folder);
    }
  };
  const r = data.roots;
  walk(r.bookmark_bar, []);
  walk(r.other, [String(r.other?.name || 'Other bookmarks')]);
  walk(r.synced, [String(r.synced?.name || 'Mobile bookmarks')]);
  return out;
}
function chromiumSources(browser) {
  const found = [];
  for (const dir of browser.dirs) {
    const names = readJson(path.join(dir, 'Local State'))?.profile?.info_cache || {};
    // Opera keeps its bookmarks in the top folder; the others in Default, Profile 1, ...
    for (const sub of ['', ...subdirs(dir)]) {
      const file = path.join(dir, sub, 'Bookmarks');
      if (!fs.existsSync(file)) continue;
      const list = readChromiumFile(file);
      if (!list?.length) continue;
      found.push({ kind: 'chromium', file, browser: browser.name, profile: names[sub]?.name || (sub && sub !== 'Default' ? sub : ''), count: list.length });
    }
  }
  return found;
}

// ---- Firefox: <profile>/places.sqlite ----
// Firefox keeps the database open, so it's copied first and the copy is read.
function readFirefoxFile(file) {
  const { DatabaseSync } = require('node:sqlite');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eclipse-import-'));
  try {
    for (const ext of ['', '-wal']) {
      if (fs.existsSync(file + ext)) fs.copyFileSync(file + ext, path.join(tmp, 'places.sqlite' + ext));
    }
    const db = new DatabaseSync(path.join(tmp, 'places.sqlite'));
    try {
      const rows = db.prepare(`SELECT b.id, b.type, b.parent, b.position, b.title, b.dateAdded, b.guid, p.url
        FROM moz_bookmarks b LEFT JOIN moz_places p ON p.id = b.fk ORDER BY b.parent, b.position`).all();
      const children = new Map();
      for (const r of rows) { if (!children.has(r.parent)) children.set(r.parent, []); children.get(r.parent).push(r); }
      const out = [];
      const walk = (row, folder) => {
        if (row.type === 1) { if (isWebUrl(row.url)) out.push({ title: String(row.title || ''), url: row.url, added: row.dateAdded ? Math.round(Number(row.dateAdded) / 1000) : null, folder }); return; }
        for (const c of children.get(row.id) || []) walk(c, c.type === 2 ? [...folder, String(c.title || 'Untitled folder')] : folder);
      };
      // Toolbar (to the top level), menu, other, mobile. The tags folder is left out: it repeats bookmarks.
      const roots = [['toolbar_____', []], ['menu________', ['Bookmarks Menu']], ['unfiled_____', ['Other Bookmarks']], ['mobile______', ['Mobile Bookmarks']]];
      for (const [guid, folder] of roots) {
        const root = rows.find((r) => r.guid === guid);
        if (root) walk(root, folder);
      }
      return out;
    } finally { db.close(); }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
function firefoxProfileNames(dir) {
  const names = {};
  try {
    let cur = {};
    const flush = () => { if (cur.Path) names[path.resolve(cur.IsRelative === '0' ? cur.Path : path.join(dir, cur.Path))] = cur.Name; cur = {}; };
    for (const line of fs.readFileSync(path.join(dir, 'profiles.ini'), 'utf8').split(/\r?\n/)) {
      if (/^\[/.test(line)) flush();
      const m = line.match(/^(\w+)=(.*)$/);
      if (m) cur[m[1]] = m[2].trim();
    }
    flush();
  } catch { /* no profiles.ini */ }
  return names;
}
function firefoxSources(dirs) {
  const found = [];
  for (const dir of dirs) {
    const names = firefoxProfileNames(dir);
    const candidates = [...subdirs(path.join(dir, 'Profiles')).map((s) => path.join(dir, 'Profiles', s)), ...subdirs(dir).map((s) => path.join(dir, s))];
    for (const prof of candidates) {
      const file = path.join(prof, 'places.sqlite');
      if (!fs.existsSync(file)) continue;
      let list;
      try { list = readFirefoxFile(file); } catch { continue; }
      if (!list.length) continue;
      found.push({ kind: 'firefox', file, browser: 'Firefox', profile: names[path.resolve(prof)] || path.basename(prof).replace(/^[^.]+\./, ''), count: list.length });
    }
  }
  return found;
}

// Every browser and profile with bookmarks to import, named for showing in a list.
function findSources(dirs, platform) {
  const where = browserDirs(dirs, platform);
  const all = [...where.chromium.flatMap(chromiumSources), ...firefoxSources(where.firefox)];
  return all.map((s, i) => {
    const several = all.filter((o) => o.browser === s.browser).length > 1;
    return { ...s, id: String(i), name: several && s.profile ? `${s.browser} — ${s.profile}` : s.browser };
  });
}

function readSource(source) {
  return source.kind === 'firefox' ? readFirefoxFile(source.file) : (readChromiumFile(source.file) || []);
}

// ---- A bookmarks file (the "Netscape" HTML format every browser exports) ----
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(code); } catch { return m; }
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}
// Folders are an <H3> followed by a <DL> list; the bookmarks bar (PERSONAL_TOOLBAR_FOLDER)
// at the top goes to the top level.
const attributes = (s) => {
  const attrs = {};
  for (const a of s.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4];
  return attrs;
};
const plainText = (s) => decodeEntities(s.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
function parseBookmarksHtml(html) {
  const out = [];
  const re = /<dl\b[^>]*>|<\/dl\s*>|<h3\b([^>]*)>([\s\S]*?)<\/h3>|<a\s([^>]*)>([\s\S]*?)<\/a>/gi;
  const stack = []; // one entry per open list: a folder name, or null (no folder)
  let pending = null; // the heading just read, waiting for its list
  let m;
  while ((m = re.exec(String(html)))) {
    const tag = m[0].slice(0, 3).toLowerCase();
    if (tag === '<dl') {
      const toolbar = pending && /^true$/i.test(pending.attrs.personal_toolbar_folder || '') && stack.every((n) => n === null);
      stack.push(pending && !toolbar ? (pending.name || 'Untitled folder') : null);
      pending = null;
      continue;
    }
    if (tag === '</d') { stack.pop(); pending = null; continue; }
    if (tag === '<h3') { pending = { attrs: attributes(m[1]), name: plainText(m[2]) }; continue; }
    pending = null;
    const attrs = attributes(m[3]);
    const url = decodeEntities(attrs.href || '').trim();
    if (!isWebUrl(url)) continue;
    const added = Number(attrs.add_date);
    out.push({
      title: plainText(m[4]),
      url,
      folder: stack.filter((n) => n !== null),
      // Seconds, though a few browsers write milliseconds or microseconds.
      added: added > 0 ? Math.round(added > 1e14 ? added / 1000 : added > 1e11 ? added : added * 1000) : null,
    });
  }
  return out;
}

module.exports = { findSources, readSource, parseBookmarksHtml, browserDirs, readChromiumFile, readFirefoxFile };
