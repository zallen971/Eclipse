// Profiles, e.g. Work and Personal: separate bookmarks, history, sign-ins (cookies), extensions,
// settings and sync. Each profile keeps its data in its own folder and runs as its own instance of
// the app, in its own windows, so nothing can leak from one to the other.
//
//   <data folder>/                    the first profile ("Personal"): the data folder the app always used
//   <data folder>/profiles.json       the list of profiles (shared by every profile's instance)
//   <data folder>/Profiles/<id>/      every other profile
//
// A profile's instance is started with --eclipse-profile=<id>. Opening a profile that's already
// open brings its window forward (each profile folder holds its own single-instance lock).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ARG = '--eclipse-profile=';
const DEFAULT_ID = 'default';
const FILE = 'profiles.json';
const PID_FILE = 'profile.pid';
const COLORS = ['#3b82f6', '#e0663a', '#16a34a', '#9333ea', '#db2777', '#0891b2', '#ca8a04', '#64748b'];
const NAME_MAX = 40;

const validId = (id) => id === DEFAULT_ID || /^p-[0-9a-f]{8}$/.test(String(id));
const cleanName = (name) => String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);

function dirFor(base, id) {
  return id === DEFAULT_ID ? base : path.join(base, 'Profiles', id);
}

// The list, always with the first profile in it.
function list(base) {
  let saved = [];
  try { saved = JSON.parse(fs.readFileSync(path.join(base, FILE), 'utf8')).profiles; } catch { /* none yet */ }
  const out = [];
  for (const p of Array.isArray(saved) ? saved : []) {
    if (!p || !validId(p.id) || out.some((q) => q.id === p.id)) continue;
    const name = cleanName(p.name);
    out.push({ id: p.id, name: name || 'Profile', color: COLORS.includes(p.color) ? p.color : COLORS[out.length % COLORS.length] });
  }
  if (!out.some((p) => p.id === DEFAULT_ID)) out.unshift({ id: DEFAULT_ID, name: 'Personal', color: COLORS[0] });
  return out;
}

function save(base, profiles) {
  fs.mkdirSync(base, { recursive: true });
  const file = path.join(base, FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ v: 1, profiles }, null, 2));
  fs.renameSync(tmp, file);
}

function nameProblem(profiles, name, exceptId) {
  if (!name) return 'Give the profile a name.';
  if (profiles.some((p) => p.id !== exceptId && p.name.toLowerCase() === name.toLowerCase())) return `There’s already a profile called “${name}”.`;
  return null;
}

// Adds a profile. Returns { profile } or { error }.
function add(base, name) {
  const profiles = list(base);
  const clean = cleanName(name);
  const error = nameProblem(profiles, clean);
  if (error) return { error };
  let id;
  do { id = `p-${crypto.randomBytes(4).toString('hex')}`; } while (profiles.some((p) => p.id === id));
  const used = new Set(profiles.map((p) => p.color));
  const color = COLORS.find((c) => !used.has(c)) || COLORS[profiles.length % COLORS.length];
  const profile = { id, name: clean, color };
  fs.mkdirSync(dirFor(base, id), { recursive: true });
  save(base, [...profiles, profile]);
  return { profile };
}

function rename(base, id, name) {
  const profiles = list(base);
  const p = profiles.find((q) => q.id === id);
  if (!p) return { error: 'That profile no longer exists.' };
  const clean = cleanName(name);
  const error = nameProblem(profiles, clean, id);
  if (error) return { error };
  p.name = clean;
  save(base, profiles);
  return { profile: p };
}

function setColor(base, id, color) {
  const profiles = list(base);
  const p = profiles.find((q) => q.id === id);
  if (!p || !COLORS.includes(color)) return { error: 'Can’t use that color.' };
  p.color = color;
  save(base, profiles);
  return { profile: p };
}

// Removes a profile and everything in it. The first profile can't be removed, and an open
// profile has to be closed first.
function remove(base, id) {
  if (id === DEFAULT_ID) return { error: 'The first profile can’t be removed.' };
  const profiles = list(base);
  if (!profiles.some((p) => p.id === id)) return { error: 'That profile no longer exists.' };
  if (isRunning(base, id)) return { error: 'That profile is open. Close its window first.' };
  save(base, profiles.filter((p) => p.id !== id));
  fs.rmSync(dirFor(base, id), { recursive: true, force: true });
  return { ok: true };
}

// The profile this instance was started for (the first profile unless told otherwise).
function fromArgs(argv, base) {
  const arg = (argv || []).find((a) => String(a).startsWith(ARG));
  const id = arg ? String(arg).slice(ARG.length) : DEFAULT_ID;
  return validId(id) && list(base).some((p) => p.id === id) ? id : DEFAULT_ID;
}

// Which profile instances are open: each writes its process id into its folder while it runs.
function markRunning(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, PID_FILE), String(process.pid)); } catch { /* not critical */ }
}
function markStopped(dir) {
  try {
    const file = path.join(dir, PID_FILE);
    if (fs.readFileSync(file, 'utf8').trim() === String(process.pid)) fs.rmSync(file, { force: true });
  } catch { /* not critical */ }
}
function isRunning(base, id) {
  let pid;
  try { pid = Number(fs.readFileSync(path.join(dirFor(base, id), PID_FILE), 'utf8')); } catch { return false; }
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

// Starts (or brings forward) a profile's window, as a separate instance of this app.
//   exe: the app's executable; appArgs: what comes before our own arguments (the app folder,
//   when running from source). In an AppImage, start the AppImage itself: the folder this
//   instance runs from goes away when it quits.
function launch(id, { exe, appArgs = [], env = process.env } = {}) {
  if (!validId(id)) return false;
  const program = env.APPIMAGE || exe;
  const child = spawn(program, [...appArgs, `${ARG}${id}`], { detached: true, stdio: 'ignore', env });
  child.on('error', () => {});
  child.unref();
  return true;
}

// The name of the folder this profile syncs in, inside the folder the user picks. The first profile
// uses the usual name, so phones and older versions find it; others get their own, so two profiles
// syncing through the same cloud folder never mix.
function syncFolderName(base, id, defaultName) {
  if (id === DEFAULT_ID) return defaultName;
  const p = list(base).find((q) => q.id === id);
  const safe = (p?.name || id).replace(/[\\/:*?"<>|]/g, '-').replace(/^[.\s]+|[.\s]+$/g, '') || id;
  return `${defaultName} (${safe})`;
}

module.exports = {
  ARG, DEFAULT_ID, COLORS, NAME_MAX, dirFor, list, add, rename, setColor, remove, fromArgs,
  markRunning, markStopped, isRunning, launch, syncFolderName, cleanName,
};
