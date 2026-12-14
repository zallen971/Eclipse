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
  panel = kind;
  panelEl.dataset.kind = kind;
  if (kind === 'suggest') renderSuggest();
  if (kind === 'spread') { renderSpread(); if (changed) send('spreadOpen'); }
  if (kind === 'library') { renderLibrary(); if (changed) send('menuOpened'); }
  panelEl.hidden = false;
  syncMoreButton();
  address.setAttribute('aria-expanded', String(kind === 'suggest'));
  reportPanel();
  requestAnimationFrame(() => requestAnimationFrame(() => panelEl.classList.add('show')));
}
function closePanel(kind, { now = false } = {}) {
  if (!panel || (kind && panel !== kind)) return;
  panel = null;
  address.setAttribute('aria-expanded', 'false');
  syncMoreButton();
  bmSearch.value = ''; // the next time the library opens, show every bookmark, from the top
  bmFolder = [];
  bmPrompt = null;
  panelEl.classList.remove('show');
  clearTimeout(panelCloseTimer);
  const finish = () => { if (!panel) { panelEl.hidden = true; send('panel', 0); } };
  if (now) finish(); else panelCloseTimer = setTimeout(finish, 170);
}
// Tell main.js how much room the panel needs (its height, the gap, and its shadow).
function reportPanel() {
  if (panel) send('panel', Math.ceil(panelEl.offsetHeight) + 10 + 14);
}
new ResizeObserver(reportPanel).observe(panelEl);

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
  send('navigate', target);
  address.blur();
};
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
    row.onmousedown = (e) => { e.preventDefault(); selected = i; $('addressform').requestSubmit(); };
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
const libTabs = ['bookmarks', 'downloads', 'extensions'];

function syncMoreButton() {
  $('more').classList.toggle('open', panel === 'library');
  $('more').setAttribute('aria-expanded', String(panel === 'library'));
}
function toggleLibrary(tab) {
  if (panel === 'library' && (!tab || tab === libTab)) { closePanel('library'); return; }
  openLibrary(tab);
}
function openLibrary(tab) {
  if (tab) libTab = tab;
  openPanel('library');
  if (libTab === 'bookmarks' && tab) $('bmsearch').focus();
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
  if (libTab === 'downloads') renderDownloads();
  if (libTab === 'extensions') renderExtensions();
}
for (const t of libTabs) {
  const b = $(`lt-${t}`);
  b.onclick = () => { libTab = t; renderLibrary(); };
  b.onkeydown = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    libTab = libTabs[(libTabs.indexOf(libTab) + (e.key === 'ArrowRight' ? 1 : 2)) % 3];
    renderLibrary();
    $(`lt-${libTab}`).focus();
  };
}
// Like a popover: close when you click back into the page, or press Esc.
window.addEventListener('blur', () => { if (panel === 'library' && !libHold) closePanel('library'); });
window.addEventListener('focus', () => { libHold = false; });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && panel === 'library') { e.preventDefault(); closePanel('library'); send('focusPage'); }
});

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
    box.replaceChildren(emptyState('No bookmarks yet', 'Click the star in the dock to save the page you’re on, or import your bookmarks from another browser.'));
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
      const r = capsule.getBoundingClientRect();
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

// ---- Dock mode and state ----
on('focus-address', (o) => {
  if (o?.hold) addressHoldUntil = Date.now() + o.hold;
  const typing = document.activeElement === address && capsule.classList.contains('editing');
  address.focus();
  // keep: the same tab's page took the focus for a moment; carry on. Otherwise start afresh, with
  // this tab's address (another tab may have been left with something typed).
  if (!o?.keep || !typing) enterAddress();
});
on('dock', ({ mode, room }) => {
  document.body.dataset.mode = mode;
  document.documentElement.style.setProperty('--room', `${room}px`);
  if (mode === 'rest' || mode === 'hidden') closePanel();
});
on('state', render);

function showSite(text, { empty = false, preview = false, secure = false } = {}) {
  host.textContent = text;
  display.classList.toggle('empty', empty);
  display.classList.toggle('preview', preview);
  display.classList.toggle('secure', secure);
}
function showActiveSite() {
  const a = lastState?.active || {};
  const site = siteName(a.url);
  showSite(site || 'Search or type an address', { empty: !site, secure: !!a.secure });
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
