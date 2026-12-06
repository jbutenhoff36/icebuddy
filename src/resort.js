/* "Get the Official badge": resorts and plow crews ask John to verify them.
   Once approved in the dashboard (resort_requests.status = 'approved'), their markup shows
   "Official resort markup" with the business name. */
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
  $('#resortForm').addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('#resortMsg'), btn = $('#resortSend'), v = id => $(id).value.trim() || null;
    const row = { business: v('#resBiz'), contact: v('#resWho'), phone: v('#resPhone'), website: v('#resWeb'), lakes: v('#resLakes'), note: v('#resNote') };
    if (!row.business || row.business.length < 2) { msg.textContent = 'Type the business name.'; return; }
    if (!row.phone && !row.website) { msg.textContent = 'Add a phone number or website so we can check it’s you.'; return; }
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
