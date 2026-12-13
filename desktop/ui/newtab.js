// Renders the sites under the search field: what you chose in Settings (bookmarks, a folder,
// most visited, or nothing). main.js calls showFavorites(list, emptyText) after the page loads
// and whenever they change; emptyText is what to say when there are none (null: say nothing).
window.showFavorites = (list, emptyText) => {
  const nav = document.getElementById('favorites');
  // At most 24; the rest are in the library (an import can bring hundreds).
  const items = (Array.isArray(list) ? list : []).filter((b) => /^https?:\/\//.test(b?.url)).slice(0, 24);
  if (typeof emptyText === 'string') document.getElementById('emptytext').textContent = emptyText;
  document.getElementById('empty').hidden = items.length > 0 || emptyText === null;

  nav.replaceChildren(...items.map((b) => {
    const url = new URL(b.url);
    const site = url.hostname.replace(/^www\./, '');
    const a = document.createElement('a');
    a.href = b.url;
    a.title = `${b.title}\n${site}`;

    const icon = document.createElement('span');
    icon.className = 'icon';
    const letter = () => {
      const span = document.createElement('span');
      span.className = 'letter';
      span.textContent = site.charAt(0).toUpperCase();
      icon.replaceChildren(span);
    };
    const img = document.createElement('img');
    img.alt = '';
    img.src = `${url.origin}/favicon.ico`;
    img.onerror = letter;
    icon.append(img);

    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = shortTitle(b.title, site);

    a.append(icon, name);
    return a;
  }));
};

// "GitHub - electron/electron: Build cross-platform…" -> "GitHub"
function shortTitle(title, site) {
  const t = String(title || '').split(/\s[-–—|·:]\s/)[0].trim();
  return t && t.length <= 40 ? t : site;
}
