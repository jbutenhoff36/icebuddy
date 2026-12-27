/* The "Before you head out" notice, shown once per device. */
const KEY = 'ib-safety-v1';
const $ = s => document.querySelector(s);

export function safetyCheck() {
  const d = $('#safetyDlg');
  $('#safetyOk').addEventListener('click', () => { try { localStorage.setItem(KEY, 'yes'); } catch (e) { /* storage blocked: it shows again next time */ } d.close(); });
  d.addEventListener('cancel', e => e.preventDefault());
  let ok = false;
  try { ok = localStorage.getItem(KEY) === 'yes'; } catch (e) { /* storage blocked */ }
  if (ok) return;
  // Open with focus on the "I understand" button (autofocus), not the DNR link.
  // Hide its focus outline until someone uses the keyboard, so nothing looks highlighted.
  d.classList.add('quietfocus'); d.showModal(); $('#safetyOk').focus({ preventScroll: true }); d.scrollTop = 0;
  d.addEventListener('keydown', () => d.classList.remove('quietfocus'), { once: true });
}
