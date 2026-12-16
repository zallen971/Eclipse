// The side panel's header: which extension it is, and a close button.
const { send, on } = window.browser;
const $ = (id) => document.getElementById(id);
$('close').onclick = () => send('sidePanelClose');
$('stop').onclick = () => send('sidePanelStop');
on('side-panel', (s) => {
  $('name').textContent = s.name || '';
  $('icon').src = s.icon || '';
  document.body.classList.toggle('controlling', !!s.controlling);
});
