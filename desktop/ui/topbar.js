// The top bar: shows the page's title and, on Windows and Linux, the window buttons.
const { send, on } = window.browser;
const $ = (id) => document.getElementById(id);
const platform = new URLSearchParams(location.search).get('platform');
document.body.classList.toggle('mac', platform === 'darwin');

const RESTORE = '<svg viewBox="0 0 10 10"><path d="M2.5 2.5V.5h7v7h-2"/><rect x=".5" y="2.5" width="7" height="7"/></svg>';
const MAXIMIZE = '<svg viewBox="0 0 10 10"><rect x=".5" y=".5" width="9" height="9"/></svg>';

$('min').onclick = () => send('winMinimize');
$('max').onclick = () => send('winMaximize');
$('close').onclick = () => send('winClose');

let maximized = null;
on('top', (s) => {
  document.body.classList.toggle('shown', !!s.shown);
  $('title').textContent = s.title || '';
  if (s.maximized !== maximized) {
    maximized = s.maximized;
    $('max').innerHTML = maximized ? RESTORE : MAXIMIZE;
    $('max').title = $('max').ariaLabel = maximized ? 'Restore' : 'Maximize';
  }
});
