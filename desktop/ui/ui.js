// The floating dock: renders the state main.js sends and forwards clicks back to it.
const $ = (id) => document.getElementById(id);
const { send, on } = window.browser;

const capsule = $('capsule');
const address = $('address');
const display = $('display');
const host = $('host');
const dotsEl = $('dots');
const panelEl = $('panel');
let lastState = null;
let previewing = false;
const thumbs = new Map(); // tab id -> snapshot (data URL)
let downloads = [];
let bookmarks = [];
let extensions = [];
const PLATFORM = new URLSearchParams(location.search).get('platform') || '';
const IS_MAC = PLATFORM === 'darwin';
document.body.classList.toggle('mac', IS_MAC);
const topBar = () => document.body.dataset.mode === 'top';

// ---- Small helpers ----
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
function svg(markup, cls) {
  const wrap = document.createElement('span');
  wrap.innerHTML = markup; // only ever our own static markup
  const node = wrap.firstElementChild;
  if (cls) node.classList.add(cls);
  return node;
}
const ICON_SEARCH = '<svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.25"/><path d="m10.25 10.25 3 3"/></svg>';
const ICON_GLOBE = '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5c1.6 1.6 2.3 3.4 2.3 5.5S9.6 11.9 8 13.5C6.4 11.9 5.7 10.1 5.7 8S6.4 4.1 8 2.5"/></svg>';
const ICON_X = '<svg viewBox="0 0 16 16"><path d="m5 5 6 6m0-6-6 6"/></svg>';
const ICON_FOLDER = '<svg viewBox="0 0 16 16"><path d="M2.5 4.5h4l1.5 1.5h5.5v6.5h-11z"/></svg>';
const ICON_DOTS = '<svg viewBox="0 0 16 16"><circle cx="3.5" cy="8" r=".9"/><circle cx="8" cy="8" r=".9"/><circle cx="12.5" cy="8" r=".9"/></svg>';

function siteName(url) {
  if (!url) return '';
  try {
    const u = new URL(url);
    if (u.protocol === 'file:') return decodeURIComponent(u.pathname.split('/').pop() || u.pathname);
    return u.hostname.replace(/^www\./, '') || url;
  } catch { return url; }
}
// What follows the site in an address, as the toolbar at the top shows it: "/docs/page?q=1".
function sitePath(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return '';
    const rest = decodeURI(u.pathname + u.search + u.hash);
    return rest === '/' ? '' : rest;
  } catch { return ''; }
}
function bareUrl(url) { return String(url).replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, ''); }

// A site icon, or the site's first letter if there is none (or it fails to load).
function siteIcon(favicon, name, cls = '') {
  const letter = () => el('span', `letter ${cls}`.trim(), (name || '?').charAt(0).toUpperCase());
  if (!favicon) return letter();
  const img = el('img', cls || null);
  img.alt = '';
  img.src = favicon;
  img.onerror = () => img.replaceWith(letter());
  return img;
}

// Put <b> around the parts of `text` that match any of the typed words.
function highlight(text, query) {
  const frag = document.createDocumentFragment();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const lower = text.toLowerCase();
  const marks = new Array(text.length).fill(false);
  for (const w of words) {
    let i = lower.indexOf(w);
    while (i !== -1) { marks.fill(true, i, i + w.length); i = lower.indexOf(w, i + w.length); }
  }
  let i = 0;
  while (i < text.length) {
    let j = i;
    while (j < text.length && marks[j] === marks[i]) j++;
    frag.append(marks[i] ? el('b', null, text.slice(i, j)) : text.slice(i, j));
    i = j;
  }
  return frag;
}

// Use the site's brand color only if it stands out against the capsule; otherwise ink.
function usableColor(color) {
  if (!color) return null;
  const probe = document.createElement('i');
  probe.style.color = color;
  document.body.append(probe);
  const rgb = getComputedStyle(probe).color.match(/\d+(\.\d+)?/g)?.map(Number);
  probe.remove();
  if (!rgb || rgb.length < 3 || rgb[3] === 0) return null;
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  const capsuleL = matchMedia('(prefers-color-scheme: dark)').matches ? 0.02 : 1;
  const contrast = (Math.max(L, capsuleL) + 0.05) / (Math.min(L, capsuleL) + 0.05);
  return contrast >= 2.2 ? color : null;
}

// ---- Buttons ----
$('back').onclick = () => send('back');
$('forward').onclick = () => send('forward');
$('newtab').onclick = () => send('newTab');
$('star').onclick = () => send('toggleBookmark');
$('reload').onclick = () => send(lastState?.active?.loading ? 'stop' : 'reload');
$('winclose').onclick = () => send('winClose');
$('winmin').onclick = () => send('winMinimize');
$('winmax').onclick = () => send('winMaximize');
$('dl').onclick = () => toggleLibrary('downloads');
$('libsettings').onclick = () => { closePanel('library', { now: true }); send('pageMenu'); };
$('menubtn').onmousedown = (e) => e.preventDefault();
$('menubtn').onclick = () => {
  if (document.activeElement === address) address.blur();
  if (panel === 'pagemenu') closePanel('pagemenu'); else send('pageMenu');
};
$('bmimport').onclick = () => { closePanel('library', { now: true }); send('openSettings', 'bookmarks'); };
// Pressing the button doesn't take focus from the address field, so the dock doesn't change
// shape under the pointer; the click then leaves the field and opens the library.
$('profile').onmousedown = (e) => e.preventDefault();
$('profile').onclick = () => { if (document.activeElement === address) address.blur(); send('profileMenu'); };
$('more').onmousedown = (e) => e.preventDefault();
$('more').onclick = () => { if (document.activeElement === address) address.blur(); toggleLibrary(); };

// ---- Panels (one at a time) rise above the capsule ----
let panel = null;
let panelCloseTimer = null;
function openPanel(kind) {
  clearTimeout(panelCloseTimer);
  const changed = panel !== kind;
  if (changed && panel === 'pagemenu') send('pageMenuClosed');
  panel = kind;
  panelEl.dataset.kind = kind;
  if (kind === 'suggest') renderSuggest();
  if (kind === 'spread') { renderSpread(); if (changed) send('spreadOpen'); }
  if (kind === 'library') { renderLibrary(); if (changed) send('menuOpened'); }
  if (kind === 'pagemenu') renderPageMenu();
  if (kind === 'siteask') renderSiteAsk();
  panelEl.hidden = false;
  placePanel();
  syncMoreButton();
  address.setAttribute('aria-expanded', String(kind === 'suggest'));
  reportPanel();
  requestAnimationFrame(() => requestAnimationFrame(() => panelEl.classList.add('show')));
}
function closePanel(kind, { now = false } = {}) {
  if (!panel || (kind && panel !== kind)) return;
  if (panel === 'pagemenu') send('pageMenuClosed');
  if (panel === 'library') stopHistory();
  panel = null;
  address.setAttribute('aria-expanded', 'false');
  syncMoreButton();
  bmSearch.value = ''; // the next time the library opens, show every bookmark, from the top
  bmFolder = [];
  bmPrompt = null;
  panelEl.classList.remove('show');
  clearTimeout(panelCloseTimer);
  // A site's question waits for whatever was open to close, then comes back.
  const finish = () => { if (!panel) { panelEl.hidden = true; send('panel', 0); if (siteAsk) openPanel('siteask'); } };
  if (now) finish(); else panelCloseTimer = setTimeout(finish, 170);
}
// Tell main.js how much room the panel needs (its height, the gap, and its shadow).
function reportPanel() {
  if (panel) send('panel', Math.ceil(panelEl.offsetHeight) + 10 + 14);
  placePanel();
}
new ResizeObserver(reportPanel).observe(panelEl);
// With the toolbar at the top, a panel drops below what opened it: suggestions under the address
// field, at its width; the others under their button, kept inside the window.
function placePanel() {
  if (!panel || !topBar()) { panelEl.style.removeProperty('--panel-x'); panelEl.style.removeProperty('--pw'); return; }
  const anchor = { suggest: $('field'), spread: $('tabsgrp'), library: $('more'), pagemenu: $('menubtn'), siteask: $('field') }[panel];
  if (!anchor) return;
  const r = anchor.getBoundingClientRect();
  if (panel === 'suggest') panelEl.style.setProperty('--pw', `${Math.round(r.width)}px`);
  else panelEl.style.removeProperty('--pw');
  const w = panelEl.offsetWidth;
  const want = panel === 'suggest' || panel === 'siteask' ? r.left : panel === 'spread' ? r.left + r.width / 2 - w / 2 : r.right - w;
  const x = Math.max(8, Math.min(innerWidth - w - 8, Math.round(want)));
  panelEl.style.setProperty('--panel-x', `${x}px`);
}
window.addEventListener('resize', () => placePanel());

// ---- Address and suggestions ----
let suggestion = { kind: 'search', items: [], query: '' };
let selected = 0;   // 0 = the "Search for…/Open…" row; 1… = suggestions
let suggestSeq = 0;

$('addressform').onsubmit = (e) => {
  e.preventDefault();
  // Only follow a suggestion that is on screen right now.
  const pick = panel === 'suggest' && selected > 0 ? suggestion.items[selected - 1] : null;
  const target = pick ? pick.url : address.value;
  if (!target.trim()) return;
  closePanel('suggest', { now: true });
  // Alt+Enter (⌘↩ on a Mac) opens it in a new tab.
  send('navigate', submitInNewTab ? { text: target, newTab: true } : target);
  submitInNewTab = false;
  address.blur();
};
let submitInNewTab = false;
function resetSuggestions() {
  suggestSeq++;
  suggestion = { kind: 'search', items: [], query: '' };
  selected = 0;
}
// Right after a new tab opens, its page takes the focus for a moment (main.js puts it back). Meanwhile
// the address field keeps what's typed and stays open, unless the hold ends (a click in the page).
let addressHoldUntil = 0;
const holding = () => Date.now() < addressHoldUntil;
address.addEventListener('focus', () => {
  if (holding() && capsule.classList.contains('editing')) return; // back after that moment: carry on typing
  enterAddress();
});
function enterAddress() {
  resetSuggestions();
  capsule.classList.add('editing');
  address.value = lastState?.active?.url || '';
  address.select();
  send('editing', true);
}
address.addEventListener('blur', () => {
  if (holding() && !document.hasFocus()) { setTimeout(endHoldIfAway, addressHoldUntil - Date.now() + 50); return; }
  leaveAddress();
});
function endHoldIfAway() {
  if (!holding() && !document.hasFocus() && capsule.classList.contains('editing')) leaveAddress();
}
on('address-hold-end', () => { addressHoldUntil = 0; endHoldIfAway(); });
function leaveAddress() {
  capsule.classList.remove('editing');
  address.value = lastState?.active?.url || '';
  closePanel('suggest');
  send('editing', false);
}
address.addEventListener('input', async () => {
  const query = address.value;
  if (!query.trim()) { resetSuggestions(); closePanel('suggest'); return; }
  const seq = ++suggestSeq;
  const result = await window.browser.suggest(query);
  if (seq !== suggestSeq || document.activeElement !== address) return; // a newer keystroke won
  suggestion = { ...result, query };
  // If the best match starts with what you typed (e.g. "git" → github.com), pick it by default.
  selected = result.items[0]?.completes ? 1 : 0;
  openPanel('suggest');
});
address.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    submitInNewTab = IS_MAC ? e.metaKey : e.altKey;
    // Chromium doesn't submit a form on Enter with a modifier held: do it here.
    if (submitInNewTab) { e.preventDefault(); $('addressform').requestSubmit(); return; }
  }
  const rows = 1 + suggestion.items.length;
  if (panel === 'suggest' && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault();
    selected = (selected + (e.key === 'ArrowDown' ? 1 : -1) + rows) % rows;
    renderSuggest();
  } else if (e.key === 'Escape') {
    if (panel === 'suggest') { closePanel('suggest'); selected = 0; }
    else { address.blur(); send('focusPage'); }
  }
});

function renderSuggest() {
  const { kind, items, query } = suggestion;
  const box = $('suggest');
  const rows = [];

  const action = el('div', 'row');
  action.append(el('span', 'ic'));
  action.firstChild.append(svg(kind === 'open' ? ICON_GLOBE : ICON_SEARCH));
  if (kind === 'open') action.append(el('span', 't', bareUrl(query.trim())), el('span', 'u', 'Open'));
  else action.append(el('span', 't', query.trim()), el('span', 'u', 'Search'));
  rows.push(action);

  for (const item of items) {
    const row = el('div', 'row');
    const ic = el('span', 'ic');
    ic.append(siteIcon(item.favicon, siteName(item.url)));
    const title = el('span', 't');
    title.append(highlight(item.title || siteName(item.url), query));
    const url = el('span', 'u');
    url.append(highlight(bareUrl(item.url), query));
    row.append(ic, title, url);
    if (item.favorite) {
      row.append(svg('<svg viewBox="0 0 16 16"><path d="m8 2.5 1.7 3.6 3.9.5-2.9 2.7.8 3.9L8 11.3l-3.5 1.9.8-3.9-2.9-2.7 3.9-.5z"/></svg>', 'fav-star'));
    }
    rows.push(row);
  }

  rows.forEach((row, i) => {
    row.id = `sg-${i}`;
    row.role = 'option';
    row.classList.toggle('sel', i === selected);
    row.setAttribute('aria-selected', String(i === selected));
    row.onmousemove = () => { if (selected !== i) { selected = i; renderSuggest(); } };
    row.onmousedown = (e) => { e.preventDefault(); selected = i; submitInNewTab = e.metaKey || e.ctrlKey || e.button === 1; $('addressform').requestSubmit(); };
  });
  box.replaceChildren(...rows);
  address.setAttribute('aria-activedescendant', `sg-${selected}`);
}

// ---- Tab spread: hover the dots (or press Ctrl+Tab) to see your tabs as snapshots ----
let spreadTimer = null;
function spreadWanted() { return dotsEl.matches(':hover') || panelEl.matches(':hover'); }
dotsEl.addEventListener('mouseenter', () => {
  clearTimeout(spreadTimer);
  if (panel && panel !== 'spread') return;
  spreadTimer = setTimeout(() => { if (!dragging?.moved) openPanel('spread'); }, 260);
});
const leaveSpread = () => {
  clearTimeout(spreadTimer);
  if (dragging) return; // a tab is being moved: the spread stays open
  spreadTimer = setTimeout(() => { if (panel === 'spread' && !spreadWanted()) closePanel('spread'); }, 380);
};
dotsEl.addEventListener('mouseleave', leaveSpread);
panelEl.addEventListener('mouseleave', () => { if (panel === 'spread') leaveSpread(); });
panelEl.addEventListener('mouseenter', () => { if (panel === 'spread') clearTimeout(spreadTimer); });
on('spread-peek', () => {
  if (panel && panel !== 'spread') return;
  openPanel('spread');
  leaveSpreadAfter(1300);
});
function leaveSpreadAfter(ms) {
  clearTimeout(spreadTimer);
  spreadTimer = setTimeout(() => { if (panel === 'spread' && !spreadWanted()) closePanel('spread'); }, ms);
}

// ---- Moving tabs: drag a dot in the dock, or a picture in the tab spread ----
// The row reorders live under the pointer; when it's let go, main.js gets the tab's new place.
let dragging = null; // { box, item, id, x, y, moved }
function reorderable(box, selector) {
  box.addEventListener('pointerdown', (e) => {
    const item = e.target.closest(selector);
    if (e.button !== 0 || !item || e.target.closest('.x')) return;
    dragging = { box, item, id: Number(item.dataset.id), x: e.clientX, y: e.clientY, moved: false, pointer: e.pointerId };
  });
  box.addEventListener('pointermove', (e) => {
    const d = dragging;
    if (!d || d.box !== box) return;
    if (!d.moved) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
      d.moved = true;
      if (box === dotsEl) clearTimeout(spreadTimer); // don't open the spread (and grow the dock) mid-drag
      send('tabDragging', true);
      box.setPointerCapture(d.pointer);
      box.classList.add('reordering');
      d.item.classList.add('dragging');
    }
    // Its place: after every other item that comes before the pointer (rows above, or to its left).
    const others = [...box.querySelectorAll(selector)].filter((n) => n !== d.item);
    const before = others.filter((n) => {
      const r = n.getBoundingClientRect();
      if (r.bottom < e.clientY) return true;
      return r.top <= e.clientY + r.height / 2 && r.bottom >= e.clientY - r.height / 2 && r.left + r.width / 2 < e.clientX;
    }).length;
    const ref = others[before] || null;
    if (d.item.nextElementSibling !== ref || (!ref && box.lastElementChild !== d.item)) box.insertBefore(d.item, ref);
  });
  const end = (e) => {
    const d = dragging;
    if (!d || d.box !== box) return;
    dragging = null;
    if (!d.moved) { setTimeout(() => lastState && render(lastState), 0); return; } // a click: catch up after it
    box.classList.remove('reordering');
    d.item.classList.remove('dragging');
    send('tabDragging', false);
    if (box.hasPointerCapture(d.pointer)) box.releasePointerCapture(d.pointer);
    // The click that ends a drag (if one comes, right after) doesn't switch tabs.
    const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
    const to = [...box.querySelectorAll(selector)].indexOf(d.item);
    if (e.type === 'pointerup') send('moveTab', { id: d.id, to }); else render(lastState); // cancelled: put it back
    if (box === dotsEl && !spreadWanted()) leaveSpread();
  };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
}

reorderable(dotsEl, '.dot');
reorderable($('spread'), '.card');
const dotsOrderChanged = (state) => [...dotsEl.children].map((n) => Number(n.dataset.id)).join() !== state.tabs.map((t) => t.id).join();

// A tab an extension put in a group (chrome.tabGroups) gets the group's color; one an extension is
// controlling (chrome.debugger) is marked too. Chrome's group colors:
const GROUP_COLORS = { grey: '#5f6368', blue: '#1a73e8', red: '#d93025', yellow: '#f9ab00', green: '#188038', pink: '#d01884', purple: '#a142f4', cyan: '#007b83', orange: '#fa903e' };
function markGroup(node, t) {
  if (t.group) {
    node.classList.add('grouped');
    node.style.setProperty('--group', GROUP_COLORS[t.group.color] || GROUP_COLORS.grey);
    if (t.group.title) node.title = `${t.group.title} · ${t.title}`;
  }
  if (t.controlled) node.classList.add('controlled');
}

function renderSpread() {
  const state = lastState;
  if (!state) return;
  const box = $('spread');
  if (dragging?.box === box) return; // don't redraw under a pressed or moving picture (the click would be lost)
  box.style.setProperty('--cols', Math.min(4, Math.max(1, state.tabs.length)));
  box.replaceChildren(...state.tabs.map((t) => {
    const name = t.url ? siteName(t.url) : 'New tab';
    const card = el('div', 'card' + (t.id === state.activeId ? ' active' : ''));
    card.dataset.id = t.id;
    markGroup(card, t);
    card.tabIndex = 0;
    card.role = 'button';
    card.setAttribute('aria-label', t.title);

    const shot = el('div', 'shot');
    if (thumbs.has(t.id)) {
      const img = el('img', 'page');
      img.alt = '';
      img.src = thumbs.get(t.id);
      shot.append(img);
    } else {
      shot.append(siteIcon(t.favicon, name, 'big'));
    }
    const label = el('div', 'label');
    label.append(siteIcon(t.favicon, name), el('span', 'title', t.url ? t.title : 'New tab'));
    const x = el('button', 'x');
    x.title = 'Close tab';
    x.setAttribute('aria-label', `Close ${t.title}`);
    x.tabIndex = -1;
    x.append(svg(ICON_X));
    x.onclick = (e) => { e.stopPropagation(); send('closeTab', t.id); };

    card.append(shot, label, x);
    card.onclick = () => { closePanel('spread', { now: true }); send('switchTab', t.id); };
    card.onauxclick = (e) => { if (e.button === 1) send('closeTab', t.id); };
    card.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); card.click(); } };
    return card;
  }));
}
on('thumb', ({ id, data }) => {
  if (data) thumbs.set(id, data); else thumbs.delete(id);
  if (panel === 'spread') renderSpread();
});

// ---- Find on page ----
const findInput = $('findinput');
const findCount = $('findcount');
let findText = '';
on('find-open', () => {
  closePanel();
  document.body.classList.add('finding');
  findInput.focus();
  findInput.select();
  if (findInput.value) { findText = ''; runFind(true); }
});
on('find-close', () => {
  document.body.classList.remove('finding');
  findCount.textContent = '';
});
on('find-step', (dir) => runFind(dir > 0));
on('find-result', ({ active, matches }) => {
  findCount.classList.toggle('none', !!findInput.value && matches === 0);
  findCount.textContent = !findInput.value ? '' : matches ? `${active} of ${matches}` : 'No matches';
});
function runFind(forward = true) {
  const text = findInput.value;
  const newSession = text !== findText;
  findText = text;
  send('find', { text, forward, newSession });
}
findInput.addEventListener('input', () => runFind(true));
$('findbar').onsubmit = (e) => e.preventDefault();
findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); runFind(!e.shiftKey); }
  if (e.key === 'Escape') { e.preventDefault(); send('findStop'); }
});
$('findnext').onclick = () => runFind(true);
$('findprev').onclick = () => runFind(false);
$('findclose').onclick = () => send('findStop');

// ---- Downloads ----
function formatBytes(n) {
  if (!n) return '0 KB';
  const units = ['bytes', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n < 10 && i > 0 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}
function fileGlyph(name) {
  const ext = (name.split('.').pop() || '').slice(0, 4).toUpperCase();
  const g = svg('<svg class="file" viewBox="0 0 28 32"><path d="M4 2.5h13l7 7V29.5H4z"/><text x="14" y="23"></text></svg>');
  g.querySelector('text').textContent = name.includes('.') ? ext : '';
  return g;
}
// The ring shows while files download, and for a few seconds after the last one finishes.
let dlHideTimer = null;
on('downloads', (list) => {
  downloads = list;
  const btn = $('dl');
  const active = list.filter((d) => d.state === 'progressing');
  clearTimeout(dlHideTimer);
  if (active.length) btn.hidden = false;
  else if (!btn.hidden) dlHideTimer = setTimeout(() => { btn.hidden = true; }, 4000);
  const total = active.reduce((a, d) => a + (d.total || 0), 0);
  const got = active.reduce((a, d) => a + (d.received || 0), 0);
  btn.classList.toggle('idle', active.length === 0);
  btn.querySelector('.progress').style.strokeDashoffset = String(total ? 100 - (got / total) * 100 : 75);
  btn.title = active.length ? `Downloading ${active.length === 1 ? active[0].name : `${active.length} files`}` : 'Downloads';
  if (panel === 'library' && libTab === 'downloads') renderDownloads();
});
function renderDownloads() {
  const box = $('downloads');
  const rows = downloads.map((d) => {
    const row = el('div', 'dlrow' + (d.state === 'completed' ? ' done' : ''));
    const meta = el('div', 'meta');
    meta.append(el('div', 'name', d.name));
    if (d.state === 'progressing') {
      const bar = el('div', 'bar');
      const fill = el('i');
      fill.style.width = d.total ? `${(d.received / d.total) * 100}%` : '30%';
      bar.append(fill);
      meta.append(bar, el('div', 'sub', d.total ? `${formatBytes(d.received)} of ${formatBytes(d.total)}` : formatBytes(d.received)));
    } else {
      const text = { completed: formatBytes(d.received || d.total), cancelled: 'Cancelled', interrupted: 'Failed' }[d.state] || '';
      meta.append(el('div', 'sub', text));
    }
    row.append(fileGlyph(d.name), meta);
    if (d.state === 'progressing') {
      const b = el('button', 'icon');
      b.title = 'Cancel download';
      b.setAttribute('aria-label', `Cancel ${d.name}`);
      b.append(svg(ICON_X));
      b.onclick = () => send('dlCancel', d.id);
      row.append(b);
    } else if (d.state === 'completed') {
      const b = el('button', 'icon');
      b.title = 'Show in folder';
      b.setAttribute('aria-label', `Show ${d.name} in folder`);
      b.append(svg(ICON_FOLDER));
      b.onclick = (e) => { e.stopPropagation(); send('dlShow', d.id); };
      row.append(b);
      row.title = 'Open';
      row.onclick = () => send('dlOpen', d.id);
    }
    return row;
  });
  if (!rows.length) {
    box.replaceChildren(emptyState('No downloads yet', 'Files you download are saved to your Downloads folder and listed here.'));
    return;
  }
  const foot = el('div', 'dlfoot');
  if (downloads.some((d) => d.state !== 'progressing')) {
    const clear = el('button', 'textbtn', 'Clear list');
    clear.onclick = () => send('dlClear');
    foot.append(clear);
  }
  box.replaceChildren(...rows, foot);
}

// ---- The library: bookmarks, downloads and extensions ----
let libTab = 'bookmarks';
let libHold = false; // a native menu or dialog is open on top; don't close on blur
const libTabs = ['bookmarks', 'history', 'downloads', 'extensions'];

function syncMoreButton() {
  $('more').classList.toggle('open', panel === 'library');
  $('more').setAttribute('aria-expanded', String(panel === 'library'));
  $('menubtn').classList.toggle('open', panel === 'pagemenu');
  $('menubtn').setAttribute('aria-expanded', String(panel === 'pagemenu'));
}
function toggleLibrary(tab) {
  if (panel === 'library' && (!tab || tab === libTab)) { closePanel('library'); return; }
  openLibrary(tab);
}
function openLibrary(tab) {
  if (tab) libTab = tab;
  openPanel('library');
  if (libTab === 'bookmarks' && tab) $('bmsearch').focus();
  if (libTab === 'history' && tab) $('histsearch').focus();
}
on('library-open', (tab) => openLibrary(tab || libTab));

function renderLibrary() {
  for (const t of libTabs) {
    const b = $(`lt-${t}`);
    b.setAttribute('aria-selected', String(t === libTab));
    b.tabIndex = t === libTab ? 0 : -1;
    $(`lib-${t}`).classList.toggle('on', t === libTab);
  }
  if (libTab === 'bookmarks') renderBookmarks();
  if (libTab === 'history') askHistory(); else stopHistory();
  if (libTab === 'downloads') renderDownloads();
  if (libTab === 'extensions') renderExtensions();
}
for (const t of libTabs) {
  const b = $(`lt-${t}`);
  b.onclick = () => { libTab = t; renderLibrary(); };
  b.onkeydown = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    libTab = libTabs[(libTabs.indexOf(libTab) + (e.key === 'ArrowRight' ? 1 : libTabs.length - 1)) % libTabs.length];
    renderLibrary();
    $(`lt-${libTab}`).focus();
  };
}
// Like a popover: close when you click back into the page, or press Esc.
// (A moment's wait: a tab opening behind can take the focus briefly, and main.js gives it back.)
window.addEventListener('blur', () => {
  setTimeout(() => {
    if (document.hasFocus()) return;
    if (panel === 'library' && !libHold) closePanel('library');
    if (panel === 'pagemenu') closePanel('pagemenu');
  }, 120);
});
window.addEventListener('focus', () => { libHold = false; });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && (panel === 'library' || panel === 'pagemenu')) { e.preventDefault(); closePanel(panel); send('focusPage'); }
});

// ---- A site asks for your location, camera, … (main.js remembers the answer) ----
let siteAsk = null;
const ASK_ICONS = {
  geolocation: '<svg class="g" viewBox="0 0 16 16"><path d="M8 14.25s4.5-4.1 4.5-7.75a4.5 4.5 0 0 0-9 0c0 3.65 4.5 7.75 4.5 7.75z"/><circle cx="8" cy="6.5" r="1.6"/></svg>',
  camera: '<svg class="g" viewBox="0 0 16 16"><rect x="1.75" y="4" width="9" height="8" rx="1.5"/><path d="m10.75 7 3.5-2v6l-3.5-2"/></svg>',
  microphone: '<svg class="g" viewBox="0 0 16 16"><rect x="5.75" y="1.75" width="4.5" height="8" rx="2.25"/><path d="M3.5 8a4.5 4.5 0 0 0 9 0M8 12.5v2"/></svg>',
  notifications: '<svg class="g" viewBox="0 0 16 16"><path d="M4 11.5V7a4 4 0 0 1 8 0v4.5l1 1.25H3zM6.5 14a1.6 1.6 0 0 0 3 0"/></svg>',
  other: '<svg class="g" viewBox="0 0 16 16"><path d="M8 1.75 13 3.5v4c0 3.2-2.1 5.6-5 6.75C5.1 13.1 3 10.7 3 7.5v-4z"/></svg>',
};
on('site-ask', (a) => {
  siteAsk = a;
  if (!a) { if (panel === 'siteask') closePanel('siteask', { now: true }); return; }
  if (panel === 'siteask') renderSiteAsk();
  else if (!panel || panel === 'spread') openPanel('siteask'); // otherwise it waits for that panel to close
});
function answerSite(answer) {
  if (!siteAsk) return;
  send('siteAnswer', { id: siteAsk.id, answer });
  siteAsk = null; // main.js sends the next question, if there is one
  closePanel('siteask', { now: true });
}
function renderSiteAsk() {
  const box = $('siteask');
  const a = siteAsk;
  if (!a) { box.replaceChildren(); return; }
  const q = el('div', 'q');
  q.append(svg(ASK_ICONS[a.kinds[0]] || ASK_ICONS.other));
  const words = el('div');
  const p = el('p');
  p.id = 'siteasktext';
  p.append(el('b', null, a.host), ` wants to ${a.text}`);
  words.append(p, el('small', null, lastState?.private
    ? 'Remembered until you close this private window.'
    : 'Your answer is remembered for this site. Change it in Settings › Privacy.'));
  q.append(words);
  const btns = el('div', 'btns');
  const block = el('button', null, 'Block');
  block.onclick = () => answerSite('block');
  const allow = el('button', 'primary', 'Allow');
  allow.onclick = () => answerSite('allow');
  btns.append(block, allow);
  box.replaceChildren(q, btns);
  box.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); answerSite('dismiss'); send('focusPage'); } };
}

function emptyState(title, text) {
  const box = el('div', 'empty');
  box.append(el('b', null, title), el('span', null, text));
  return box;
}

// Bookmarks
const bmSearch = $('bmsearch');
on('bookmarks', (list) => {
  bookmarks = list.map((b) => ({ ...b, folder: Array.isArray(b.folder) ? b.folder : [] }));
  if (panel === 'library' && libTab === 'bookmarks') renderBookmarks();
});
bmSearch.addEventListener('input', () => renderBookmarks());
bmSearch.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); $('bmlist').querySelector('.bmrow')?.click(); }
  if (e.key === 'ArrowDown') { e.preventDefault(); $('bmlist').querySelector('.bmhead button, .bmrow')?.focus(); }
});
// Folders: a bookmark's folder is a path of names (none: the top level). The library shows one
// folder at a time; searching looks through all of them.
let bmFolder = [];   // the folder being shown
let bmPrompt = null; // naming a folder: { kind: 'newFolder', url, parent } or { kind: 'rename', path }
const inPath = (b, path) => path.every((n, i) => b.folder[i] === n);
const ICON_BACK = '<svg viewBox="0 0 16 16"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg>';
const ICON_CHEVRON = '<svg viewBox="0 0 16 16"><path d="m6 3.5 4.5 4.5L6 12.5"/></svg>';
function openFolder(path) {
  bmFolder = path;
  bmSearch.value = '';
  renderBookmarks();
  $('bmlist').scrollTop = 0;
  $('bmlist').querySelector('.bmrow')?.focus();
}
on('bm-prompt', (p) => {
  bmPrompt = p;
  if (panel !== 'library' || libTab !== 'bookmarks') openLibrary('bookmarks');
  renderBookmarks();
  const input = $('bmlist').querySelector('.bmprompt input');
  input?.focus();
  input?.select();
});
function promptRow() {
  const p = bmPrompt;
  const form = el('form', 'bmprompt');
  const input = el('input');
  input.type = 'text';
  input.spellcheck = false;
  input.maxLength = 200;
  const title = p.kind === 'newFolder' ? bookmarks.find((b) => b.url === p.url)?.title : '';
  input.placeholder = title ? `New folder for “${title}”` : 'Folder name';
  input.setAttribute('aria-label', p.kind === 'rename' ? 'New folder name' : 'Name of the new folder');
  if (p.kind === 'rename') input.value = p.path[p.path.length - 1];
  const save = el('button', 'textbtn strong', p.kind === 'rename' ? 'Rename' : 'Create');
  save.type = 'submit';
  const cancel = el('button', 'textbtn', 'Cancel');
  cancel.type = 'button';
  const done = () => { bmPrompt = null; renderBookmarks(); $('bmlist').querySelector('.bmrow')?.focus(); };
  cancel.onclick = done;
  input.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); } };
  form.onsubmit = (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (!name) { input.focus(); return; }
    if (p.kind === 'rename') {
      // Still showing the renamed folder (or one inside it)? Follow it.
      if (inPath({ folder: bmFolder }, p.path)) bmFolder = [...p.path.slice(0, -1), name, ...bmFolder.slice(p.path.length)];
      send('renameFolder', { path: p.path, name });
    } else {
      send('moveBookmark', { url: p.url, folder: [...p.parent, name] });
    }
    done();
  };
  form.append(svg(ICON_FOLDER, 'fic'), input, save, cancel);
  return form;
}
function bookmarkRow(b, q, showPath) {
  const row = el('div', 'bmrow');
  row.tabIndex = 0;
  row.role = 'link';
  const ic = el('span', 'ic');
  ic.append(siteIcon(b.favicon, siteName(b.url)));
  const title = el('span', 't');
  title.append(highlight(b.title || siteName(b.url), q));
  const url = el('span', 'u');
  url.append(highlight(bareUrl(b.url), q));
  if (showPath && b.folder.length) url.append(` · ${b.folder.join(' › ')}`);
  const more = el('button', 'icon');
  more.title = 'More';
  more.setAttribute('aria-label', `More options for ${b.title}`);
  more.append(svg(ICON_DOTS));
  const menu = () => { libHold = true; send('bookmarkMenu', { url: b.url, here: bmFolder }); };
  more.onclick = (e) => { e.stopPropagation(); menu(); };
  row.oncontextmenu = (e) => { e.preventDefault(); menu(); };
  row.append(ic, title, url, more);
  const open = (newTab) => {
    if (!newTab) closePanel('library', { now: true });
    send('openUrl', { url: b.url, newTab });
  };
  row.onclick = (e) => open(e.ctrlKey || e.metaKey);
  row.onauxclick = (e) => { if (e.button === 1) open(true); };
  row.onkeydown = (e) => {
    if (e.key === 'Enter') open(e.ctrlKey || e.metaKey);
    if (e.key === 'Delete') send('removeBookmark', b.url);
    listKeys(e, row);
  };
  return row;
}
function folderRow(path, count) {
  const row = el('div', 'bmrow folder');
  row.tabIndex = 0;
  row.role = 'button';
  row.setAttribute('aria-label', `${path[path.length - 1]}, folder, ${count} bookmark${count === 1 ? '' : 's'}`);
  const ic = el('span', 'ic');
  ic.append(svg(ICON_FOLDER, 'fic'));
  const name = el('span', 't', path[path.length - 1]);
  const n = el('span', 'u', String(count));
  const more = el('button', 'icon');
  more.title = 'More';
  more.setAttribute('aria-label', `More options for the folder ${path[path.length - 1]}`);
  more.append(svg(ICON_DOTS));
  const menu = () => { libHold = true; send('folderMenu', path); };
  more.onclick = (e) => { e.stopPropagation(); menu(); };
  row.oncontextmenu = (e) => { e.preventDefault(); menu(); };
  row.append(ic, name, n, more, svg(ICON_CHEVRON, 'chev'));
  row.onclick = () => openFolder(path);
  row.onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === 'ArrowRight') { e.preventDefault(); openFolder(path); }
    listKeys(e, row);
  };
  return row;
}
// ---- History (main.js sends the pages that match the search, newest first) ----
let historyData = { items: [], total: 0, q: '' };
let historyAsked = false;
const histSearch = $('histsearch');
function askHistory() { historyAsked = true; send('historyList', { q: histSearch.value.trim() }); renderHistory(); }
function stopHistory() { if (historyAsked) { historyAsked = false; send('historyClosed'); } }
let histTimer = null;
histSearch.oninput = () => { clearTimeout(histTimer); histTimer = setTimeout(askHistory, 120); };
histSearch.onkeydown = (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); $('histlist').querySelector('.bmrow')?.focus(); }
  if (e.key === 'Enter') { const first = historyData.items[0]; if (first) openHistory(first, e.ctrlKey || e.metaKey); }
};
$('histclear').onclick = () => { closePanel('library', { now: true }); send('historyClear'); };
on('history-list', (data) => { historyData = data; if (panel === 'library' && libTab === 'history') renderHistory(); });
function openHistory(h, newTab) {
  if (!newTab) closePanel('library', { now: true });
  send('openUrl', { url: h.url, newTab });
}
function dayLabel(t) {
  const d = new Date(t), today = new Date();
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(today) - start(d)) / 864e5);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) });
}
function renderHistory() {
  const box = $('histlist');
  // Keep the keyboard on the same page when the list is refreshed.
  const focused = document.activeElement?.closest?.('#histlist .bmrow')?.dataset.url;
  const { items, total, q } = historyData;
  const typed = histSearch.value.trim();
  $('histcount').textContent = total > items.length ? `Showing the latest ${items.length} of ${total}` : '';
  if (!items.length) {
    box.replaceChildren(typed
      ? emptyState('No matches', `No pages you’ve visited match “${typed}”.`)
      : emptyState('No history yet', lastState?.private
        ? 'Pages you visit in this private window are listed here until you close it.'
        : 'Pages you visit are listed here, newest first.'));
    return;
  }
  const rows = [];
  let day = '';
  for (const h of items) {
    const label = dayLabel(h.last);
    if (label !== day) { day = label; rows.push(el('div', 'hday', label)); }
    const row = el('div', 'bmrow');
    row.tabIndex = 0;
    row.role = 'link';
    const ic = el('span', 'ic');
    ic.append(siteIcon(h.favicon, siteName(h.url)));
    const title = el('span', 't');
    title.append(highlight(h.title || siteName(h.url), q));
    const url = el('span', 'u');
    url.append(highlight(bareUrl(h.url), q));
    const when = el('span', 'when', new Date(h.last).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }));
    const x = el('button', 'icon');
    x.title = 'Remove from history';
    x.setAttribute('aria-label', `Remove ${h.title || bareUrl(h.url)} from history`);
    x.append(svg(ICON_X));
    const remove = () => {
      const i = historyData.items.findIndex((x) => x.url === h.url);
      const next = historyData.items[i + 1] || historyData.items[i - 1];
      send('historyRemove', h.url);
      historyData = { ...historyData, items: historyData.items.filter((x) => x.url !== h.url), total: Math.max(0, historyData.total - 1) };
      if (next && row.contains(document.activeElement)) {
        renderHistory();
        [...$('histlist').querySelectorAll('.bmrow')].find((r) => r.dataset.url === next.url)?.focus();
      } else renderHistory();
    };
    x.onclick = (e) => { e.stopPropagation(); remove(); };
    row.dataset.url = h.url;
    row.append(ic, title, url, when, x);
    row.onclick = (e) => openHistory(h, e.ctrlKey || e.metaKey);
    row.onauxclick = (e) => { if (e.button === 1) openHistory(h, true); };
    row.onkeydown = (e) => {
      if (e.key === 'Enter') openHistory(h, e.ctrlKey || e.metaKey);
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); let n = row.nextElementSibling; while (n && !n.classList.contains('bmrow')) n = n.nextElementSibling; n?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); let p = row.previousElementSibling; while (p && !p.classList.contains('bmrow')) p = p.previousElementSibling; (p || histSearch).focus(); }
    };
    rows.push(row);
  }
  box.replaceChildren(...rows);
  if (focused) {
    const all = [...box.querySelectorAll('.bmrow')];
    all.find((r) => r.dataset.url === focused)?.focus({ preventScroll: true });
  }
}

function listKeys(e, row) {
  if (e.key === 'ArrowDown') { e.preventDefault(); row.nextElementSibling?.focus(); }
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    const prev = row.previousElementSibling;
    (prev?.tabIndex >= 0 ? prev : prev?.querySelector('button') || bmSearch).focus();
  }
  if ((e.key === 'ArrowLeft' || e.key === 'Backspace') && bmFolder.length) { e.preventDefault(); openFolder(bmFolder.slice(0, -1)); }
}
function renderBookmarks() {
  const box = $('bmlist');
  const q = bmSearch.value.trim().toLowerCase();
  if (!bookmarks.length && !bmPrompt) {
    bmFolder = [];
    box.replaceChildren(emptyState('No bookmarks yet', 'Click the star next to the address to save the page you’re on, or import your bookmarks from another browser.'));
    return;
  }
  const rows = [];
  if (q) {
    if (bmPrompt) rows.push(promptRow());
    const words = q.split(/\s+/).filter(Boolean);
    const shown = [...bookmarks].reverse() // newest first
      .filter((b) => words.every((w) => (b.title + ' ' + b.url + ' ' + b.folder.join(' ')).toLowerCase().includes(w)));
    if (!shown.length) rows.push(emptyState('No matches', `No bookmarks match “${bmSearch.value.trim()}”.`));
    rows.push(...shown.map((b) => bookmarkRow(b, q, true)));
    box.replaceChildren(...rows);
    return;
  }
  // The folder may be gone (moved, renamed, deleted, or changed by sync): go up to one that exists.
  while (bmFolder.length && !bookmarks.some((b) => inPath(b, bmFolder))) bmFolder = bmFolder.slice(0, -1);
  if (bmFolder.length) {
    const head = el('div', 'bmhead');
    const back = el('button', 'icon');
    back.title = 'Back';
    back.setAttribute('aria-label', bmFolder.length > 1 ? `Back to ${bmFolder[bmFolder.length - 2]}` : 'Back to all bookmarks');
    back.append(svg(ICON_BACK));
    back.onclick = () => openFolder(bmFolder.slice(0, -1));
    back.onkeydown = (e) => { if (e.key === 'ArrowDown') { e.preventDefault(); head.nextElementSibling?.focus(); } };
    const where = el('span', 'where');
    where.append(el('b', null, bmFolder[bmFolder.length - 1]));
    if (bmFolder.length > 1) where.append(el('span', 'path', bmFolder.slice(0, -1).join(' › ')));
    head.append(back, where);
    rows.push(head);
  }
  if (bmPrompt) rows.push(promptRow());
  // Folders here (by name), then the bookmarks here (newest first).
  const sub = new Map();
  for (const b of bookmarks) {
    if (b.folder.length > bmFolder.length && inPath(b, bmFolder)) {
      const name = b.folder[bmFolder.length];
      sub.set(name, (sub.get(name) || 0) + 1);
    }
  }
  const names = [...sub.keys()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
  rows.push(...names.map((name) => folderRow([...bmFolder, name], sub.get(name))));
  const here = bookmarks.filter((b) => b.folder.length === bmFolder.length && inPath(b, bmFolder)).reverse();
  rows.push(...here.map((b) => bookmarkRow(b, '', false)));
  box.replaceChildren(...rows);
}

// Extensions
on('extensions', (list) => { extensions = list; if (panel === 'library' && libTab === 'extensions') renderExtensions(); });
$('extget').onclick = () => { closePanel('library', { now: true }); send('extGet'); };
$('extload').onclick = () => { libHold = true; send('extLoadUnpacked'); };
function renderExtensions() {
  const box = $('extlist');
  if (!extensions.length) {
    box.replaceChildren(emptyState('No extensions yet', 'Add ad blockers, password managers and more from the Chrome Web Store.'));
    return;
  }
  box.replaceChildren(...extensions.map((x) => {
    const row = el('div', 'extrow' + (x.enabled ? '' : ' off'));
    const run = el('button', 'run');
    run.disabled = !x.enabled || (!x.hasAction && !x.hasOptions);
    run.title = !x.enabled ? '' : x.hasAction ? `Open ${x.name}` : 'Options';
    const eic = el('span', 'eic');
    eic.append(siteIcon(x.icon, x.name));
    if (x.enabled && x.badge) eic.append(el('span', 'badge', x.badge));
    const meta = el('span', 'meta');
    meta.append(el('span', 'name', x.name));
    const sub = !x.enabled ? 'Off' : x.store ? `Version ${x.version}` : 'Loaded from a folder';
    meta.append(el('span', 'sub', sub));
    run.append(eic, meta);
    run.onclick = () => {
      // Tell main where the capsule is first, so the popup lines up with it, then close the menu.
      const r = (topBar() ? $('more') : capsule).getBoundingClientRect();
      send('extActivate', { id: x.id, rect: { x: r.x, y: r.y, width: r.width, height: r.height } });
      closePanel('library', { now: true });
    };
    const more = el('button', 'icon more');
    more.title = 'More';
    more.setAttribute('aria-label', `More options for ${x.name}`);
    more.append(svg(ICON_DOTS));
    more.onclick = () => { libHold = true; send('extMenu', x.id); };
    const sw = el('button', 'switch');
    sw.role = 'switch';
    sw.setAttribute('aria-checked', String(x.enabled));
    sw.setAttribute('aria-label', `${x.name} on`);
    sw.title = x.enabled ? 'Turn off' : 'Turn on';
    sw.onclick = () => {
      x.enabled = !x.enabled; // show it at once; main confirms with a fresh list
      renderExtensions();
      send('extToggle', { id: x.id, enabled: x.enabled });
    };
    row.append(run, more, sw);
    return row;
  }));
}

// ---- The menu (•••) ----
// main.js sends what it shows (and again whenever that changes while it's open); each choice goes
// back to main.js by name. Updates show their progress here instead of in a dialog.
let pageMenu = null;
// A shortcut as each system writes it: ⇧⌘P on a Mac, Ctrl+Shift+P elsewhere.
const kb = (key, shift = false) => (IS_MAC ? `${shift ? '⇧' : ''}⌘${key}` : `Ctrl+${shift ? 'Shift+' : ''}${key}`);
const G = {
  tab: '<svg class="g" viewBox="0 0 16 16"><path d="M8 4v8M4 8h8"/></svg>',
  priv: '<svg class="g" viewBox="0 0 16 16"><path d="M2.5 7c0-.8.6-1.4 1.4-1.4h8.2c.8 0 1.4.6 1.4 1.4v.4c0 1.7-1.1 3-2.6 3-1 0-1.6-.7-2.1-1.5-.2-.4-.5-.6-.8-.6s-.6.2-.8.6c-.5.8-1.1 1.5-2.1 1.5-1.5 0-2.6-1.3-2.6-3z"/></svg>',
  print: '<svg class="g" viewBox="0 0 16 16"><path d="M4.5 6V2.5h7V6M4.5 11.5h-2v-5.5h11v5.5h-2M4.5 9.5h7v4h-7z"/></svg>',
  pdf: '<svg class="g" viewBox="0 0 16 16"><path d="M4 1.75h5.5l3 3v9.5H4zM9.5 1.75v3h3M8 7.5v4.5m-2-2 2 2 2-2"/></svg>',
  shield: '<svg class="g" viewBox="0 0 16 16"><path d="M8 1.75 13 3.5v4c0 3.2-2.1 5.6-5 6.75C5.1 13.1 3 10.7 3 7.5v-4z"/></svg>',
  update: '<svg class="g" viewBox="0 0 16 16"><path d="M12.5 8a4.5 4.5 0 1 1-1.4-3.25M12.5 3v2.75H9.75"/></svg>',
  gear: '<svg class="g" viewBox="0 0 16 16"><circle cx="8" cy="8" r="2"/><path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.6 3.6l1.05 1.05M11.35 11.35l1.05 1.05M3.6 12.4l1.05-1.05M11.35 4.65l1.05-1.05"/></svg>',
};
on('page-menu', (data) => {
  pageMenu = data;
  if (data.open) {
    if (panel === 'pagemenu') renderPageMenu(); else openPanel('pagemenu');
    requestAnimationFrame(() => $('pagemenu').querySelector('button:not(:disabled)')?.focus({ focusVisible: false }));
  } else if (panel === 'pagemenu') renderPageMenu();
});
function menuAction(name, { keepOpen = false } = {}) {
  if (!keepOpen) closePanel('pagemenu', { now: true });
  send('pageMenuAction', name);
}
function menuItem(glyph, label, { kbd = '', sub = '', action, disabled = false, keepOpen = false } = {}) {
  const b = el('button', 'mi');
  b.role = 'menuitem';
  b.disabled = disabled;
  b.append(svg(glyph));
  const l = el('span', 'l');
  l.append(el('b', null, label));
  if (sub) l.append(el('small', null, sub));
  b.append(l);
  if (kbd) b.append(el('kbd', null, kbd));
  b.onclick = () => menuAction(action, { keepOpen });
  return b;
}
// A row that says something, with a button of its own (blocking, updates).
function menuStatus(glyph, label, sub, extra) {
  const row = el('div', 'mi');
  row.append(svg(glyph));
  const l = el('span', 'l');
  l.append(el('b', null, label));
  if (sub) l.append(typeof sub === 'string' ? el('small', null, sub) : sub);
  row.append(l);
  if (extra) row.append(extra);
  return row;
}
function actButton(text, action, { primary = false, keepOpen = true } = {}) {
  const b = el('button', 'act' + (primary ? ' primary' : ''), text);
  b.role = 'menuitem';
  b.onclick = () => menuAction(action, { keepOpen });
  return b;
}
function blockingRow(b) {
  if (!b.on) {
    return menuStatus(G.shield, 'Ad and tracker blocking is off', 'Turn it on in Settings.', actButton('Settings', 'blockingSettings', { keepOpen: false }));
  }
  const count = b.count ? `${b.count} blocked on this page` : 'Nothing blocked on this page';
  if (!b.site) return menuStatus(G.shield, 'Blocking ads and trackers', 'On for every site.', null);
  const sw = el('button', 'switch');
  sw.role = 'menuitemcheckbox';
  sw.setAttribute('aria-checked', String(!b.allowed));
  sw.setAttribute('aria-label', `Block ads and trackers on ${b.site}`);
  sw.title = b.allowed ? `Block on ${b.site}` : `Allow on ${b.site}`;
  sw.onclick = () => {
    pageMenu.blocking.allowed = !b.allowed; // show it at once; main.js confirms
    renderPageMenu();
    $('pagemenu').querySelector('.switch')?.focus();
    menuAction('siteBlocking', { keepOpen: true });
  };
  return menuStatus(G.shield, `Block ads and trackers on ${b.site}`, b.allowed ? 'Allowed on this site. Turn on to block again.' : count, sw);
}
function updateRow(u) {
  if (!u.available) {
    const why = {
      dev: ['Updates are off in this copy', 'It runs from the source code, so it doesn’t update itself.'],
      package: ['Updates come with your package manager', 'Or download the newest version from the releases page.'],
    }[u.why] || ['Updates are off', ''];
    return menuStatus(G.update, why[0], why[1], u.why === 'package' ? actButton('Releases', 'updatePage', { keepOpen: false }) : null);
  }
  const v = u.version ? `Eclipse ${u.version}` : 'A new version';
  switch (u.status) {
    case 'checking': {
      const row = menuStatus(G.update, 'Checking for updates…', `You have ${u.current}.`, null);
      row.append(el('span', 'spin'));
      return row;
    }
    case 'available': return menuStatus(G.update, `${v} is available`, `You have ${u.current}.`, actButton('Download', 'updateDownload', { primary: true }));
    case 'downloading': {
      const sub = el('span');
      const meter = el('span', 'meter');
      const fill = el('i');
      fill.style.width = `${u.progress || 0}%`;
      meter.append(fill);
      sub.append(el('small', null, `Downloading… ${u.progress || 0}%`), meter);
      sub.style.display = 'flex';
      sub.style.flexDirection = 'column';
      sub.style.gap = '4px';
      return menuStatus(G.update, `Updating to ${u.version || 'a new version'}`, sub, null);
    }
    case 'ready': return menuStatus(G.update, `${v} is ready`, 'Restart to update, or it updates when you quit. Your tabs will close.', actButton('Restart', 'updateRestart', { primary: true, keepOpen: false }));
    case 'error': return menuStatus(G.update, 'Couldn’t check for updates', u.error || '', actButton('Try again', 'updateCheck'));
    default: {
      const sub = u.status === 'none' ? `Eclipse ${u.current} is the newest version.` : `You have Eclipse ${u.current}.`;
      return menuStatus(G.update, u.status === 'none' ? 'Eclipse is up to date' : 'Updates', sub, actButton('Check now', 'updateCheck'));
    }
  }
}
function renderPageMenu() {
  const m = pageMenu;
  const box = $('pagemenu');
  if (!m) return;
  const focused = document.activeElement && box.contains(document.activeElement)
    ? [...box.querySelectorAll('button')].indexOf(document.activeElement) : -1;
  const rows = [
    menuItem(G.tab, 'New Tab', { kbd: kb('T'), action: 'newTab' }),
    menuItem(G.priv, 'New Private Window', { kbd: kb('N', true), action: 'private' }),
    el('div', 'sep'),
    menuItem(G.print, 'Print…', { kbd: kb('P'), action: 'print', disabled: !m.canPage }),
    menuItem(G.pdf, 'Save as PDF…', { kbd: kb('P', true), action: 'pdf', disabled: !m.canPage }),
    el('div', 'sep'),
    blockingRow(m.blocking),
  ];
  if (m.update) rows.push(updateRow(m.update));
  rows.push(el('div', 'sep'), menuItem(G.gear, 'Settings', { kbd: kb(','), action: 'settings' }));
  box.replaceChildren(...rows);
  if (focused >= 0) box.querySelectorAll('button')[Math.min(focused, box.querySelectorAll('button').length - 1)]?.focus();
}
// Up and down move through the menu's buttons.
$('pagemenu').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
  e.preventDefault();
  const items = [...$('pagemenu').querySelectorAll('button:not(:disabled)')];
  const i = items.indexOf(document.activeElement);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
    : (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  items[next]?.focus();
});

// ---- Dock mode and state ----
on('focus-address', (o) => {
  if (o?.hold) addressHoldUntil = Date.now() + o.hold;
  const typing = document.activeElement === address && capsule.classList.contains('editing');
  address.focus();
  // keep: the same tab's page took the focus for a moment; carry on. Otherwise start afresh, with
  // this tab's address (another tab may have been left with something typed).
  if (!o?.keep || !typing) enterAddress();
});
on('dock', ({ mode, room, overlay }) => {
  // A toolbar at the top that hides ('tophide') keeps its look while it slides away.
  document.body.dataset.mode = mode === 'tophide' ? 'top' : mode;
  document.body.classList.toggle('tucked', mode === 'tophide');
  document.body.classList.toggle('overlay', !!overlay);
  document.documentElement.style.setProperty('--room', `${room}px`);
  if (mode === 'rest' || mode === 'hidden' || mode === 'tophide') closePanel();
  placePanel();
});
on('state', render);

function showSite(text, { empty = false, preview = false, secure = false, path = '' } = {}) {
  host.textContent = text;
  $('path').textContent = path;
  display.classList.toggle('empty', empty);
  display.classList.toggle('preview', preview);
  display.classList.toggle('secure', secure);
}
function showActiveSite() {
  const a = lastState?.active || {};
  const site = siteName(a.url);
  showSite(site || 'Search or type an address', { empty: !site, secure: !!a.secure, path: site ? sitePath(a.url) : '' });
}

function render(state) {
  lastState = state;
  const a = state.active || {};

  // A private window keeps its own colors: light violet accents that read on its dark dock.
  document.documentElement.style.setProperty('--site', state.private ? '#c4b5fd' : usableColor(a.themeColor) || 'var(--ink)');
  document.body.classList.toggle('loading', !!a.loading);

  if (!previewing) showActiveSite();
  if (document.activeElement !== address) address.value = a.url || '';

  $('back').disabled = !a.canGoBack;
  $('forward').disabled = !a.canGoForward;
  $('reload').classList.toggle('loading', !!a.loading);
  $('reload').title = a.loading ? 'Stop' : 'Reload';
  $('reload').hidden = !a.url;
  $('star').hidden = !a.canBookmark || !!state.private; // bookmarks can't be added in a private window
  $('star').classList.toggle('on', !!a.bookmarked);
  $('star').title = a.bookmarked ? 'Remove bookmark' : 'Bookmark this page';
  $('winmax').title = state.maximized ? 'Restore' : 'Maximize';
  document.body.classList.toggle('fullscreen', !!state.fullscreen);
  // An update is ready: a dot on the buttons that lead to the menu, which offers Restart.
  for (const id of ['more', 'menubtn', 'libsettings']) $(id).classList.toggle('newsdot', !!state.updateReady && (id !== 'more' || !topBar()));
  const prof = state.profile;
  $('profile').hidden = !prof;
  // A private window looks different, so it's never mistaken for a normal one.
  capsule.classList.toggle('private', !!state.private);
  $('profile').classList.toggle('private', !!prof?.private);
  if (prof?.private) {
    $('profileinit').textContent = '';
    $('profile').title = 'Private window';
    $('profile').setAttribute('aria-label', 'Private window. Show options');
  } else if (prof) {
    $('profileinit').textContent = ([...prof.name][0] || '?').toUpperCase();
    $('profile').style.setProperty('--profile', prof.color);
    $('profile').title = `Profile: ${prof.name}`;
    $('profile').setAttribute('aria-label', `Profile: ${prof.name}. Switch profile`);
  }

  // Forget snapshots of closed tabs.
  for (const id of thumbs.keys()) if (!state.tabs.some((t) => t.id === id)) thumbs.delete(id);

  // Tabs as dots. Hovering one previews its name in the address area.
  const dots = state.tabs.map((t) => {
    const dot = el('button', 'dot' + (t.id === state.activeId ? ' active' : '') + (t.loading ? ' loading' : ''));
    dot.role = 'tab';
    dot.dataset.id = t.id;
    markGroup(dot, t);
    dot.setAttribute('aria-label', t.title);
    dot.setAttribute('aria-selected', String(t.id === state.activeId));
    dot.onclick = () => send('switchTab', t.id);
    dot.onauxclick = (e) => { if (e.button === 1) send('closeTab', t.id); };
    dot.oncontextmenu = (e) => { e.preventDefault(); send('tabMenu', t.id); };
    dot.onmouseenter = () => {
      if (capsule.classList.contains('editing')) return;
      previewing = true;
      showSite(t.id === state.activeId ? (siteName(t.url) || t.title) : t.title, { preview: t.id !== state.activeId });
    };
    dot.onmouseleave = () => { previewing = false; showActiveSite(); };
    return dot;
  });
  if (dragging?.box === dotsEl) { /* a dot is pressed or being moved: redraw when it's let go */ }
  else if (!dotsEl.querySelector('.dot:hover') || dotsOrderChanged(state)) dotsEl.replaceChildren(...dots);
  else previewing = true; // keep the preview steady until the cursor leaves
  dotsEl.querySelector('.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });

  if (panel === 'spread') renderSpread();
}
