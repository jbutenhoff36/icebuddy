// Sends app crashes to public.client_errors so we can see problems after launch.
// At most 5 different errors per page load; nothing personal beyond the signed-in user id.
import { supabase } from './supabase.js';

const seen = new Set();
const MAX = 5;
const IGNORE = [/^Script error\.?$/i, /ResizeObserver loop/i, /^AbortError/i, /Load failed$/i, /Failed to fetch$/i, /NetworkError/i];
const cut = (s, n) => (s == null ? null : String(s).slice(0, n));

function send(message, source, stack, always) {
  message = cut(message || 'Unknown error', 500);
  if (IGNORE.some((r) => r.test(message))) return;
  const key = message + '|' + (source || '');
  if (seen.has(key) || (!always && seen.size >= MAX)) return;
  seen.add(key);
  const row = {
    message,
    source: cut(source, 300),
    stack: cut(stack, 2000),
    page: cut(location.pathname + location.search, 300),
    agent: cut(navigator.userAgent, 300),
    app_version: cut(__APP_BUILD__, 40),
  };
  // Never let logging throw or show anything to the user.
  try { supabase.from('client_errors').insert(row).then(() => {}, () => {}); } catch { /* ignore */ }
}

// always: send even after the 5-error limit (for one-off checks that must not be crowded out).
export function logError(err, where, always = false) {
  send(err && err.message ? err.message : String(err), where || null, err && err.stack, always);
}

window.addEventListener('error', (e) => {
  // Image and script load failures have no message; skip them.
  if (!e.message) return;
  send(e.message, e.filename ? `${e.filename}:${e.lineno}:${e.colno}` : null, e.error && e.error.stack);
});
window.addEventListener('unhandledrejection', (e) => {
  const r = e.reason;
  send(r && r.message ? r.message : String(r), 'promise', r && r.stack);
});
