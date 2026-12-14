// Runs in every web page frame (in its own isolated world, so the page can't see or change it).
// - When you sign in, it tells main.js the user name and password, which then offers to save them.
// - When you click into a sign-in field, it asks main.js for this site's saved passwords and fills
//   one in. main.js decides which site the frame is on itself; nothing the page says is trusted.
const { ipcRenderer } = require('electron');

const SECURE = location.protocol === 'https:' || (location.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname));

if (SECURE) {
  const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const isPassword = (el) => el instanceof HTMLInputElement && el.type === 'password';
  const isUserField = (el) => el instanceof HTMLInputElement && !el.disabled
    && (['email', 'tel'].includes(el.type) || (el.type === 'text' && !/one-time-code/.test(el.autocomplete)));
  const scopeOf = (el) => el.form || el.closest('[role=dialog], main, section, div') || document.body;

  // The user-name field that goes with a password field: one marked as such, else the
  // nearest text/email field before it in the same form.
  function userFieldFor(pw) {
    const scope = scopeOf(pw);
    const fields = [...scope.querySelectorAll('input')];
    const marked = fields.find((el) => isUserField(el) && /username|email/.test(el.autocomplete) && visible(el));
    if (marked) return marked;
    const i = fields.indexOf(pw);
    for (let j = i - 1; j >= 0; j--) if (isUserField(fields[j]) && visible(fields[j])) return fields[j];
    return null;
  }
  function passwordFieldsIn(scope) {
    return [...scope.querySelectorAll('input[type=password]')].filter((el) => visible(el) && !el.disabled);
  }

  // ---- Offer to save after a sign-in --------------------------------------------------
  // A site that signs in with two pages (name first, then password) loses the name field
  // before the password is typed, so remember the last name typed.
  let lastUser = '';
  document.addEventListener('change', (e) => { if (isUserField(e.target) && e.target.value.trim()) lastUser = e.target.value.trim(); }, true);

  let lastSent = '';
  function report(scope) {
    const pws = passwordFieldsIn(scope).filter((el) => el.value);
    if (!pws.length) return;
    // Changing a password: [current, new, confirm] — save the new one.
    const pw = pws.find((el) => el.autocomplete === 'new-password') || pws[pws.length > 2 ? 1 : 0];
    const user = userFieldFor(pw)?.value.trim() || lastUser;
    const key = `${user}\u0000${pw.value}`;
    if (key === lastSent) return;
    lastSent = key;
    ipcRenderer.send('pw-signin', { username: user.slice(0, 1000), password: pw.value.slice(0, 1000) });
  }
  document.addEventListener('submit', (e) => report(e.target), true);
  // Sites that sign in with a script instead of a form: the Enter key, or a click on a button, near a filled password field.
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && isPassword(e.target)) report(scopeOf(e.target)); }, true);
  // Only buttons that look like they sign in (not, say, one that shows the password as you type).
  const SIGN_IN = /sign|log|next|continue|submit|enter|go\b|weiter|suivant|continuar|entrar|anmelden|connexion/i;
  document.addEventListener('click', (e) => {
    const b = e.target instanceof Element && e.target.closest('button, input[type=submit], input[type=button], [role=button]');
    if (!b) return;
    const submits = (b.type === 'submit' && b.form) || SIGN_IN.test(`${b.textContent || ''} ${b.value || ''} ${b.getAttribute('aria-label') || ''}`);
    if (submits) report(b.form || scopeOf(b));
  }, true);

  // ---- Fill in a saved password -------------------------------------------------------
  const asked = new WeakSet(); // fields already offered on this page
  function setValue(el, value) {
    // Set it the way typing does, so pages built with frameworks notice.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  document.addEventListener('focusin', async (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement) || asked.has(el) || el.value) return;
    let pw = null, user = null;
    if (isPassword(el)) { pw = el; user = userFieldFor(el); } else if (isUserField(el)) {
      pw = passwordFieldsIn(scopeOf(el))[0] || null;
      if (!pw || userFieldFor(pw) !== el) {
        // A name-only first page: only fields marked for a user name.
        if (!/username|email/.test(el.autocomplete)) return;
        pw = null;
      }
      user = el;
    } else return;
    asked.add(el);
    if (pw?.autocomplete === 'new-password') return; // signing up, not signing in
    const r = await ipcRenderer.invoke('pw-fill', { typed: user?.value || '' });
    if (!r) return;
    if (user && r.username && !user.value) setValue(user, r.username);
    if (pw) setValue(pw, r.password);
    lastSent = `${r.username}\u0000${r.password}`; // nothing new to save
  }, true);
}
