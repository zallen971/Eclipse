// Renders favorites. main.js calls showFavorites(list) after the page loads
// and whenever bookmarks change.
window.showFavorites = (list) => {
  const nav = document.getElementById('favorites');
  // The first 24 bookmarks; the rest are in the library (an import can bring hundreds).
  const items = (Array.isArray(list) ? list : []).filter((b) => /^https?:\/\//.test(b?.url)).slice(0, 24);
  document.getElementById('empty').hidden = items.length > 0;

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
