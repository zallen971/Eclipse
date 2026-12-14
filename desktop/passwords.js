// Saved passwords. Kept in passwords.json in the profile's folder; each password is encrypted
// by the operating system (Keychain on Mac, DPAPI on Windows, the keyring on Linux) through
// Electron's safeStorage, so the file alone doesn't reveal them. Sync carries them inside the
// device files, which are encrypted with the sync passphrase (see sync.js).
//
//   { v: 1, items: [{ origin, username, secret, added, modified, used }], never: [origin] }
//
// origin is "https://example.com" (scheme, host and port): a password is only offered on the
// site it was saved on.
const fs = require('fs');
const path = require('path');

// Where a page is: its origin, if passwords may be saved or filled there. Only secure pages
// (https, or http on this computer) get passwords.
function originOf(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol === 'https:') return u.origin;
  if (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return u.origin;
  return null;
}
const hostOf = (origin) => { try { return new URL(origin).host; } catch { return origin; } };

function createStore({ file, encrypt, decrypt }) {
  let items = [];   // { origin, username, password, added, modified, used }
  let never = [];   // origins where the user said "never save"

  function load() {
    let data = {};
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* none yet */ }
    items = [];
    for (const it of Array.isArray(data.items) ? data.items : []) {
      let password = null;
      try { password = decrypt(it.secret); } catch { /* encrypted on another computer, or the key is gone */ }
      if (typeof password !== 'string' || !originOf(it.origin)) continue;
      items.push({ origin: it.origin, username: String(it.username ?? ''), password, added: +it.added || 0, modified: +it.modified || 0, used: +it.used || 0 });
    }
    never = Array.isArray(data.never) ? data.never.filter((o) => typeof o === 'string') : [];
  }
  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const out = { v: 1, items: items.map(({ password, ...rest }) => ({ ...rest, secret: encrypt(password) })), never };
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2));
    fs.renameSync(tmp, file);
  }

  const find = (origin, username) => items.find((p) => p.origin === origin && p.username === username);
  const forOrigin = (origin) => items.filter((p) => p.origin === origin).sort((a, b) => b.used - a.used || b.modified - a.modified);

  // What to ask after a sign-in: 'save' (new), 'update' (new password for a saved name), or null.
  function offerFor(origin, username, password) {
    if (!originOf(origin) || !password || never.includes(origin)) return null;
    const cur = find(origin, username);
    if (!cur) return 'save';
    return cur.password === password ? null : 'update';
  }
  function put(origin, username, password, now = Date.now()) {
    const cur = find(origin, username);
    if (cur) Object.assign(cur, { password, modified: now, used: now });
    else items.push({ origin, username, password, added: now, modified: now, used: now });
    never = never.filter((o) => o !== origin);
    save();
  }
  function remove(origin, username) {
    const before = items.length;
    items = items.filter((p) => !(p.origin === origin && p.username === username));
    if (items.length !== before) save();
    return items.length !== before;
  }
  function markUsed(origin, username, now = Date.now()) {
    const cur = find(origin, username);
    if (cur) { cur.used = now; save(); }
  }
  function addNever(origin) { if (!never.includes(origin)) { never.push(origin); save(); } }
  function removeNever(origin) { never = never.filter((o) => o !== origin); save(); }

  // For sync: the list without the "used" times (those stay on this device).
  const forSync = () => items.map(({ origin, username, password, added, modified }) => ({ origin, username, password, added, modified }));
  const syncKey = (list) => JSON.stringify(list.map((p) => [p.origin, p.username, p.password, p.modified]));
  // Takes the merged list from sync; keeps this device's "used" times. True if anything changed.
  function replaceFromSync(list) {
    if (syncKey(list) === syncKey(forSync())) return false;
    const used = new Map(items.map((p) => [`${p.origin}\u0000${p.username}`, p.used]));
    items = list.map((p) => ({ ...p, used: used.get(`${p.origin}\u0000${p.username}`) || 0 }));
    save();
    return true;
  }

  return {
    load, save, find, forOrigin, offerFor, put, remove, markUsed, addNever, removeNever, forSync, replaceFromSync,
    all: () => items.slice(), never: () => never.slice(),
  };
}

module.exports = { createStore, originOf, hostOf };
