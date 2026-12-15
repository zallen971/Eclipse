// Sync through a folder that a cloud service keeps in step across devices (iCloud Drive,
// OneDrive, Dropbox, Google Drive). There is no server: each device writes its own
// encrypted file into the folder and reads everyone else's. Writing only your own file
// means two devices never edit the same file, so cloud services never make conflicting
// copies. Each file holds that device's full, merged view, so data also travels through
// a device that is offline for a while.
//
// The iOS app reads and writes the same format (ios/Eclipse/Sync.swift). Keep them in step.
//
//   <folder>/Eclipse Sync/key.json         how to turn the passphrase into the key
//   <folder>/Eclipse Sync/<device id>.sync one per device: base64(nonce | ciphertext | tag)
//
// Encryption: AES-256-GCM with a 12-byte random nonce per write. The key comes from the
// passphrase through PBKDF2-HMAC-SHA256 with a random salt. Nobody without the passphrase,
// the cloud service included, can read the files.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const FOLDER_NAME = 'Eclipse Sync';
const FORMAT = 1;
const ITERATIONS = 600000;
const CHECK_TEXT = 'my-browser-sync';
const TOMBSTONE_DAYS = 90;     // how long deletions are remembered
const SYNC_HISTORY_LIMIT = 2000;

// The folder the files go in, inside the folder you pick. Each profile uses its own (see profiles.js).
let folderName = FOLDER_NAME;
const useFolderName = (name) => { folderName = String(name || FOLDER_NAME); };
const syncDir = (folder) => path.join(folder, folderName);
const keyFile = (folder) => path.join(syncDir(folder), 'key.json');
const deviceFile = (folder, id) => path.join(syncDir(folder), `${id}.sync`);

// ---- Encryption -------------------------------------------------------------------
function deriveKey(passphrase, salt, iterations = ITERATIONS) {
  return new Promise((resolve, reject) => {
    crypto.pbkdf2(String(passphrase).normalize('NFC'), salt, iterations, 32, 'sha256', (err, key) => (err ? reject(err) : resolve(key)));
  });
}
function seal(key, text) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  const body = Buffer.concat([cipher.update(Buffer.from(text, 'utf8')), cipher.final()]);
  return Buffer.concat([nonce, body, cipher.getAuthTag()]).toString('base64');
}
function open(key, b64) {
  const data = Buffer.from(String(b64).trim(), 'base64');
  if (data.length < 28) throw new Error('too short');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  decipher.setAuthTag(data.subarray(data.length - 16));
  return Buffer.concat([decipher.update(data.subarray(12, data.length - 16)), decipher.final()]).toString('utf8');
}

// Is there already a sync set up in this folder? Returns its key file, or null.
function readKeyFile(folder) {
  try {
    const k = JSON.parse(fs.readFileSync(keyFile(folder), 'utf8'));
    if (k.v !== FORMAT || k.kdf !== 'pbkdf2-sha256' || !k.salt || !k.check) return { unsupported: true };
    return k;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    return { unreadable: true };
  }
}
// Starts a new sync in the folder. Returns the key.
async function createSync(folder, passphrase) {
  fs.mkdirSync(syncDir(folder), { recursive: true });
  const salt = crypto.randomBytes(16);
  const key = await deriveKey(passphrase, salt);
  const k = { v: FORMAT, kdf: 'pbkdf2-sha256', iterations: ITERATIONS, salt: salt.toString('base64'), check: seal(key, CHECK_TEXT) };
  writeAtomic(keyFile(folder), JSON.stringify(k, null, 2));
  return key;
}
// Joins the sync in the folder. Returns the key, or null if the passphrase is wrong.
async function joinSync(folder, passphrase) {
  const k = readKeyFile(folder);
  if (!k || k.unsupported || k.unreadable) throw new Error('No sync found in this folder');
  const key = await deriveKey(passphrase, Buffer.from(k.salt, 'base64'), k.iterations);
  try { return open(key, k.check) === CHECK_TEXT ? key : null; } catch { return null; }
}

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

// ---- Reading and writing device files ----------------------------------------------
// Device files are written in place, not through a temporary file and a rename: cloud drives
// (Google Drive above all) handle a plain change to a file reliably, but can miss a file that
// is replaced by a rename. A reader that catches the file half-written can't decrypt it (the
// encryption checks every byte) and simply tries again next time.
function writeDevice(folder, key, snapshot) {
  fs.mkdirSync(syncDir(folder), { recursive: true });
  fs.writeFileSync(deviceFile(folder, snapshot.device.id), seal(key, JSON.stringify(snapshot)));
}
// This device's own file as it is in the folder now, or null if it is missing or can't be read.
function readOwn(folder, key, ownId) {
  try { return JSON.parse(open(key, fs.readFileSync(deviceFile(folder, ownId), 'utf8'))); } catch { return null; }
}
// Every other device's snapshot. Files that can't be read are counted, not fatal.
function readDevices(folder, key, ownId) {
  const out = { snapshots: [], unreadable: 0 };
  let names = [];
  try { names = fs.readdirSync(syncDir(folder)); } catch { return out; }
  const byDevice = new Map();
  for (const name of names) {
    // Skips this device's file, and copies a cloud service made of it ("<id> (1).sync").
    if (!name.endsWith('.sync') || name.startsWith(ownId)) continue;
    try {
      const s = JSON.parse(open(key, fs.readFileSync(path.join(syncDir(folder), name), 'utf8')));
      if (s?.v !== FORMAT || !s.device?.id || s.device.id === ownId) continue;
      // A device can have more than one file if the cloud service made a conflicting copy: use the newest.
      const cur = byDevice.get(s.device.id);
      if (!cur || num(s.updated) > num(cur.updated)) byDevice.set(s.device.id, s);
    } catch { out.unreadable++; }
  }
  out.snapshots = [...byDevice.values()];
  return out;
}

// ---- Merging ---------------------------------------------------------------------------
// The data a device keeps for sync, and what goes in its file:
//   bookmarks          [{ url, title, added, modified, folder? }]  in the order they were added;
//                      folder is the path of folder names it's in, e.g. ["Work", "Projects"] (none: top level)
//   bookmarkDeletions  [{ url, deleted }]                   so a removal reaches every device
//   history            [{ url, title, visits, last }]       most recent first
//   historyClears      [{ from, to, url?, at? }]            so clearing history (or one page) reaches every device
//   settings           { name: { value, modified } }
//   extensions         [{ id, name, enabled, modified }]    Chrome Web Store extensions (desktop only)
//   extensionRemovals  [{ id, removed }]
//   passwords          [{ origin, username, password, added, modified }]
//   passwordDeletions  [{ origin, username, deleted }]
// Every rule picks a winner the same way on every device, so all devices settle on the
// same result whatever order they sync in.
const num = (v) => (Number.isFinite(v) ? v : 0);
// A folder path: up to 20 non-empty names. An empty path (top level) is left out.
function cleanFolder(f) {
  if (!Array.isArray(f)) return [];
  return f.map((n) => String(n ?? '').trim().slice(0, 200)).filter(Boolean).slice(0, 20);
}
// For breaking ties the same way on every device: the title, then the folder.
const tieKey = (b) => `${b.title}\u0000${(b.folder || []).join('\u001f')}`;

function mergeBookmarks(lists, deletionLists) {
  const deletions = new Map();
  for (const d of deletionLists.flat()) {
    if (d?.url && num(d.deleted) > (deletions.get(d.url) || 0)) deletions.set(d.url, num(d.deleted));
  }
  const best = new Map();
  for (const b of lists.flat()) {
    if (!b?.url || !/^https?:/.test(b.url)) continue;
    const next = { url: b.url, title: String(b.title || b.url), added: num(b.added), modified: num(b.modified) };
    const folder = cleanFolder(b.folder);
    if (folder.length) next.folder = folder;
    const cur = best.get(b.url);
    if (!cur) { best.set(b.url, next); continue; }
    // The newest edit wins (ties: the larger title, then folder, so every device picks the same one);
    // the bookmark keeps its earliest added time, so its place in the list is stable.
    const added = Math.min(cur.added, next.added);
    if (next.modified > cur.modified || (next.modified === cur.modified && tieKey(next) > tieKey(cur))) best.set(b.url, { ...next, added });
    else cur.added = added;
  }
  const bookmarks = [...best.values()]
    .filter((b) => !(deletions.get(b.url) >= b.modified))
    .sort((a, b) => a.added - b.added || (a.url < b.url ? -1 : 1));
  const cutoff = Date.now() - TOMBSTONE_DAYS * 864e5;
  const bookmarkDeletions = [...deletions].filter(([url, t]) => t >= cutoff && !bookmarks.some((b) => b.url === url))
    .map(([url, deleted]) => ({ url, deleted }));
  return { bookmarks, bookmarkDeletions };
}

// A clear with a url removes only that page (History › Remove): from and to are both its last
// visit, so an older version, which doesn't know url, clears just that moment. `at` is when it was
// removed, which is what decides how long it's kept.
function mergeClears(lists) {
  const cutoff = Date.now() - TOMBSTONE_DAYS * 864e5;
  const seen = new Set();
  return lists.flat()
    .filter((c) => c && num(c.at ?? c.to) >= cutoff && num(c.to) >= num(c.from))
    .map((c) => (typeof c.url === 'string' && c.url
      ? { from: num(c.from), to: num(c.to), url: c.url, at: num(c.at ?? c.to) }
      : { from: num(c.from), to: num(c.to) }))
    .filter((c) => { const k = `${c.from}-${c.to}-${c.url || ''}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => a.to - b.to);
}
const isCleared = (h, clears) => clears.some((c) => h.last >= c.from && h.last <= c.to && (!c.url || c.url === h.url));

function mergeHistory(lists, clears, limit) {
  const best = new Map();
  for (const h of lists.flat()) {
    if (!h?.url || !/^https?:/.test(h.url)) continue;
    const cur = best.get(h.url);
    if (!cur) { best.set(h.url, { ...h, visits: num(h.visits), last: num(h.last) }); continue; }
    // Visits are a count each device has already merged, so take the largest, not the sum.
    if (num(h.last) > cur.last) { cur.last = num(h.last); if (h.title) cur.title = h.title; }
    cur.visits = Math.max(cur.visits, num(h.visits));
  }
  return [...best.values()].filter((h) => !isCleared(h, clears)).sort((a, b) => b.last - a.last).slice(0, limit);
}

function mergeSettings(maps) {
  const out = {};
  for (const m of maps) {
    for (const [name, s] of Object.entries(m || {})) {
      if (!s || typeof s !== 'object') continue;
      const cur = out[name];
      if (!cur || num(s.modified) > num(cur.modified)) out[name] = { value: s.value, modified: num(s.modified) };
    }
  }
  return out;
}

// Items with a key and a modified time, and deletions of them ("tombstones"): the newest edit
// of each item wins, and an item is gone if it was deleted at or after its newest edit.
// Deletions are remembered for TOMBSTONE_DAYS. `pick(a, b)` breaks ties the same way everywhere.
function mergeKeyed(lists, deletionLists, { key, clean, deleted, pick }) {
  const deletions = new Map();
  for (const d of deletionLists.flat()) {
    const k = d && key(d);
    if (k && num(deleted(d)) > (deletions.get(k)?.t || 0)) deletions.set(k, { t: num(deleted(d)), d });
  }
  const best = new Map();
  for (const raw of lists.flat()) {
    const item = raw && clean(raw);
    if (!item) continue;
    const k = key(item);
    const cur = best.get(k);
    if (!cur || item.modified > cur.modified || (item.modified === cur.modified && pick(item, cur))) best.set(k, item);
  }
  const items = [...best.values()].filter((it) => !(deletions.get(key(it))?.t >= it.modified));
  const cutoff = Date.now() - TOMBSTONE_DAYS * 864e5;
  const kept = new Set(items.map(key));
  const gone = [...deletions].filter(([k, { t }]) => t >= cutoff && !kept.has(k)).map(([, { d }]) => d);
  return { items, gone };
}

const EXTENSION_ID = /^[a-p]{32}$/;
function mergeExtensions(lists, removalLists) {
  const { items, gone } = mergeKeyed(lists, removalLists, {
    key: (x) => (EXTENSION_ID.test(x.id) ? x.id : ''),
    clean: (x) => EXTENSION_ID.test(x.id) && { id: x.id, name: String(x.name || x.id).slice(0, 200), enabled: x.enabled !== false, modified: num(x.modified) },
    deleted: (d) => d.removed,
    pick: (a, b) => (a.enabled !== b.enabled ? a.enabled : a.name > b.name),
  });
  return {
    extensions: items.sort((a, b) => (a.id < b.id ? -1 : 1)),
    extensionRemovals: gone.map((d) => ({ id: d.id, removed: num(d.removed) })),
  };
}

// A saved password is for one origin (https://example.com) and one user name there.
const passwordKey = (p) => (typeof p.origin === 'string' && /^https?:\/\/[^/]+$/.test(p.origin) ? `${p.origin}\u0000${p.username ?? ''}` : '');
function mergePasswords(lists, deletionLists) {
  const { items, gone } = mergeKeyed(lists, deletionLists, {
    key: passwordKey,
    clean: (p) => passwordKey(p) && typeof p.password === 'string' && {
      origin: p.origin, username: String(p.username ?? '').slice(0, 1000), password: p.password.slice(0, 1000),
      added: num(p.added), modified: num(p.modified),
    },
    deleted: (d) => d.deleted,
    pick: (a, b) => a.password > b.password,
  });
  return {
    passwords: items.sort((a, b) => (a.origin < b.origin ? -1 : a.origin > b.origin ? 1 : a.username < b.username ? -1 : 1)),
    passwordDeletions: gone.map((d) => ({ origin: d.origin, username: String(d.username ?? ''), deleted: num(d.deleted) })),
  };
}

// Merges this device's data with the other devices' snapshots. `kinds` says what is
// synced; what isn't is left exactly as it is here.
function merge(local, snapshots, kinds) {
  const all = [local, ...snapshots];
  const out = { ...local };
  if (kinds.bookmarks) Object.assign(out, mergeBookmarks(all.map((s) => s.bookmarks || []), all.map((s) => s.bookmarkDeletions || [])));
  if (kinds.history) {
    out.historyClears = mergeClears(all.map((s) => s.historyClears || []));
    // Keep everything this device had (up to its own limit); others' entries fill in.
    out.history = mergeHistory(all.map((s) => s.history || []), out.historyClears, Math.max(local.history?.length || 0, SYNC_HISTORY_LIMIT));
  }
  if (kinds.settings) out.settings = mergeSettings(all.map((s) => s.settings));
  if (kinds.extensions) Object.assign(out, mergeExtensions(all.map((s) => s.extensions || []), all.map((s) => s.extensionRemovals || [])));
  if (kinds.passwords) Object.assign(out, mergePasswords(all.map((s) => s.passwords || []), all.map((s) => s.passwordDeletions || [])));
  return out;
}

// What this device writes to its file.
function snapshotFor(device, data, kinds) {
  return {
    v: FORMAT,
    device,
    updated: Date.now(),
    bookmarks: kinds.bookmarks ? data.bookmarks : [],
    bookmarkDeletions: kinds.bookmarks ? data.bookmarkDeletions : [],
    history: kinds.history ? data.history.slice(0, SYNC_HISTORY_LIMIT).map(({ url, title, visits, last }) => ({ url, title: title || '', visits, last })) : [],
    historyClears: kinds.history ? data.historyClears : [],
    settings: kinds.settings ? data.settings : {},
    extensions: kinds.extensions ? data.extensions || [] : [],
    extensionRemovals: kinds.extensions ? data.extensionRemovals || [] : [],
    passwords: kinds.passwords ? data.passwords || [] : [],
    passwordDeletions: kinds.passwords ? data.passwordDeletions || [] : [],
  };
}

module.exports = {
  FOLDER_NAME, useFolderName, folderName: () => folderName, syncDir, readKeyFile, createSync, joinSync, writeDevice, readDevices, readOwn,
  merge, mergeExtensions, mergePasswords, passwordKey, snapshotFor, isCleared, mergeClears, mergeHistory, seal, open, deriveKey, cleanFolder,
};
