/* "Get the Official badge": resorts and plow crews ask to be verified.
   Admins approve or decline in the app (Your account → Admin → Review resort requests).
   Approved accounts' markup shows "Official resort markup" with the business name. */
const $ = s => document.querySelector(s);
let supabase, o;

const STATUS_TXT = {
  official: 'Your account is verified. Your markup shows "Official resort markup".',
  pending: 'Your request is in. We’ll check it and get back to you, usually within a couple of days.',
  declined: 'We couldn’t verify your last request. Send another with more detail if you like.',
  none: 'Resorts, outfitters and plow crews can get an Official badge on their markup.',
};
export async function status() {
  const { data, error } = await supabase.rpc('my_resort_status');
  return error ? 'none' : data || 'none';
}
export async function renderStatus() {
  const p = $('#resortStatus'), b = $('#acctResort'); if (!p) return;
  const s = await status();
  p.textContent = STATUS_TXT[s] || STATUS_TXT.none;
  b.hidden = s === 'official' || s === 'pending';
  renderAdmin();
}
/* ---------- admin review ---------- */
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const when = t => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
async function renderAdmin() {
  const box = $('#adminBox'); if (!box) return;
  const { data: admin } = await supabase.rpc('is_admin');
  box.hidden = !admin;
  if (!admin) return;
  const { data } = await supabase.rpc('admin_resort_requests');
  const n = (data || []).filter(r => r.status === 'pending').length;
  $('#adminSum').textContent = n ? `${n} request${n === 1 ? '' : 's'} waiting for you.` : 'No requests waiting.';
}
async function openAdmin() {
  const ul = $('#adminList'), msg = $('#adminMsg');
  msg.textContent = 'Loading…'; ul.replaceChildren();
  if (!$('#adminDlg').open) $('#adminDlg').showModal();
  const { data, error } = await supabase.rpc('admin_resort_requests');
  msg.textContent = error ? 'Couldn’t load requests: ' + error.message : '';
  if (error) return;
  if (!data.length) { ul.append(el('li', 'empty', 'No requests yet. They show up here when a resort taps “Get the Official badge”.')); return; }
  for (const r of data) {
    const li = el('li');
    li.append(el('span', 'st ' + r.status, { pending: 'Waiting', approved: 'Approved', declined: 'Declined' }[r.status]), el('b', null, r.business));
    const who = [r.contact, r.display_name && r.display_name !== r.contact ? `(${r.display_name})` : null, r.email].filter(Boolean).join(' · ');
    li.append(el('span', null, who));
    const call = [r.phone, r.website].filter(Boolean);
    if (call.length) {
      const c = el('span');
      if (r.phone) { const a = el('a', null, r.phone); a.href = 'tel:' + r.phone.replace(/[^\d+]/g, ''); c.append(a); }
      if (r.website) {
        if (r.phone) c.append(' · ');
        const a = el('a', null, r.website); a.href = /^https?:/i.test(r.website) ? r.website : 'https://' + r.website; a.target = '_blank'; a.rel = 'noopener noreferrer'; c.append(a);
      }
      li.append(c);
    }
    if (r.shoutout_url) {
      const c = el('span', null, 'IceBuddy post: '), a = el('a', null, r.shoutout_url);
      a.href = /^https?:/i.test(r.shoutout_url) ? r.shoutout_url : 'https://' + r.shoutout_url; a.target = '_blank'; a.rel = 'noopener noreferrer';
      c.append(a); li.append(c);
    } else li.append(el('span', 'meta', 'No IceBuddy post linked yet.'));
    if (r.lakes) li.append(el('span', null, 'Lakes: ' + r.lakes));
    if (r.note) li.append(el('span', null, '“' + r.note + '”'));
    li.append(el('span', 'meta', `Asked ${when(r.created_at)} · ${r.markup_count} markup item${r.markup_count === 1 ? '' : 's'}` + (r.decided_at ? ` · decided ${when(r.decided_at)}` : '')));
    const row = el('div', 'btns');
    const act = (label, decision, cls) => {
      const b = el('button', 'btn ' + (cls || ''), label); b.type = 'button';
      b.onclick = async () => {
        b.disabled = true; msg.textContent = 'Saving…';
        const { error } = await supabase.rpc('admin_decide_resort', { req: r.id, decision });
        if (error) { msg.textContent = 'Couldn’t save that: ' + error.message; b.disabled = false; return; }
        o.toast(decision === 'approved' ? `${r.business} is now Official.` : decision === 'declined' ? `Declined ${r.business}.` : `${r.business} is back to waiting.`);
        o.onOfficialChange?.();
        openAdmin(); renderAdmin();
      };
      return b;
    };
    if (r.status !== 'approved') row.append(act('Approve', 'approved', 'primary'));
    if (r.status !== 'declined') row.append(act(r.status === 'approved' ? 'Remove badge' : 'Decline', 'declined'));
    li.append(row);
    ul.append(li);
  }
}

export function open() {
  o.needUser('Sign in to get the Official badge', async () => {
    const d = $('#resortDlg'), f = $('#resortForm'), msg = $('#resortMsg');
    msg.textContent = '';
    const s = await status();
    f.hidden = s === 'official' || s === 'pending';
    $('#resortLead').textContent = s === 'none' ? 'Once we confirm who you are, everything you mark up shows “Official resort markup” with your business name, so customers know the roads are yours.' : STATUS_TXT[s];
    if (!d.open) d.showModal();
    if (!f.hidden) setTimeout(() => $('#resBiz').focus(), 50);
  });
}
export function init(sb, options) {
  supabase = sb; o = options;
  $('#acctResort')?.addEventListener('click', () => open());
  $('#adminOpen')?.addEventListener('click', () => openAdmin());
  $('#resortForm').addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('#resortMsg'), btn = $('#resortSend'), v = id => $(id).value.trim() || null;
    const row = { business: v('#resBiz'), contact: v('#resWho'), phone: v('#resPhone'), website: v('#resWeb'), lakes: v('#resLakes'), note: v('#resNote'), shoutout_url: v('#resShout') };
    if (!row.business || row.business.length < 2) { msg.textContent = 'Type the business name.'; return; }
    if ((row.phone || '').replace(/\D/g, '').length < 10) { msg.textContent = 'Add the business phone number, with area code. We may call it to confirm it’s you.'; $('#resPhone').focus(); return; }
    btn.disabled = true; msg.textContent = 'Sending…';
    const { error } = await supabase.from('resort_requests').insert(row);
    btn.disabled = false;
    if (error) {
      msg.textContent = /duplicate|one_pending/i.test(error.message) ? 'You already have a request waiting. We’ll get back to you.'
        : /resort_requests|schema cache|does not exist/i.test(error.message) ? 'Requests aren’t switched on yet. Try again in a day or two.'
        : 'Couldn’t send it: ' + error.message;
      return;
    }
    $('#resortDlg').close(); e.target.reset();
    o.toast('Request sent. We’ll check it and get back to you.', 4500);
    renderStatus();
  });
}
