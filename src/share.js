// Sharing: one dialog for the app, a lake or a single report. It offers the phone's own share sheet
// (Web Share API) when there is one, a copy-link button that always works, and a QR code to scan in
// person. Links are plain ?lake=<id>[&r=<report id>] URLs that main.js opens on load.
import qrcode from 'qrcode-generator';
import { isNative, SITE } from './native.js';

const $ = s => document.querySelector(s);
const dlg = () => $('#shareDlg');

/** The public link for the app, a lake, or one report on a lake. */
export function shareLink(lakeId, reportId) {
  // In the store apps the page's own address is internal to the phone, so links use the public site.
  const base = isNative ? SITE : new URL(import.meta.env.BASE_URL, location.origin).href;
  if (!lakeId) return base;
  // Keep the colon in ids like mn:48000200 readable; it is allowed in a query string.
  const enc = v => encodeURIComponent(v).replace(/%3A/gi, ':');
  return base + '?lake=' + enc(lakeId) + (reportId != null ? '&r=' + enc(String(reportId)) : '');
}

function qrSvg(url) {
  const q = qrcode(0, 'M');
  q.addData(url, 'Byte');
  q.make();
  // Dark modules on white with a 4-module quiet zone, so phones scan it even in dark mode.
  return q.createSvgTag({ cellSize: 6, margin: 24, scalable: true, alt: 'QR code for ' + url });
}

let cur = null;

/**
 * Open the share dialog.
 * @param {{url:string,title:string,text:string,heading?:string,lead?:string}} what
 */
export function openShare(what) {
  cur = what;
  const d = dlg();
  $('#shareTitle').textContent = what.heading || 'Share IceBuddy';
  $('#shareLead').textContent = what.lead || '';
  $('#shareLead').hidden = !what.lead;
  $('#shareUrl').value = what.url;
  $('#shareMsg').textContent = '';
  $('#shareQr').innerHTML = qrSvg(what.url);
  $('#shareNativeRow').hidden = $('#shareNative').hidden = !navigator.share;
  // Private links (a friend's markup) never go on a printed sign.
  $('#sharePrint').hidden = !!what.noSign;
  d.showModal();
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* fall through */ }
  // Older browsers and non-https pages: select the field and use execCommand.
  const f = $('#shareUrl'); f.focus(); f.select();
  try { return document.execCommand('copy'); } catch (e) { return false; }
}

function printSign() {
  const url = cur?.url || shareLink();
  const name = cur?.signName || '';
  const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>IceBuddy sign</title>
<style>
@page{size:letter;margin:0.5in}
body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#122430;text-align:center;margin:0}
.wrap{max-width:7in;margin:0 auto;padding-top:.2in}
h1{font-size:54px;margin:0 0 6px;letter-spacing:-.01em}
h2{font-size:26px;margin:0 0 24px;font-weight:600;color:#1f5f8b}
.qr{width:4.6in;height:4.6in;margin:0 auto}
.qr svg{width:100%;height:100%}
.url{font-size:22px;font-weight:600;margin:14px 0 20px}
p{font-size:17px;line-height:1.45;margin:0 auto 10px;max-width:6in}
.fine{font-size:13px;color:#4b5f6c;margin-top:22px}
.bar{display:flex;gap:10px;justify-content:center;margin:16px 0}
.bar button{font:inherit;font-size:16px;padding:10px 18px;border-radius:10px;border:1px solid #7f8f99;background:#1f5f8b;color:#fff;cursor:pointer}
@media print{.bar{display:none}}
</style></head><body><div class="wrap">
<div class="bar"><button onclick="print()">Print this sign</button></div>
<h1>IceBuddy</h1>
<h2>${name ? 'Ice reports for ' + esc(name) : 'Free ice reports for Minnesota lakes'}</h2>
<div class="qr">${qrSvg(url)}</div>
<div class="url">${esc(url.replace(/^https?:\/\//, '').replace(/\/$/, ''))}</div>
<p>Scan with your phone camera to see how thick other anglers say the ice is, and add what you measure.</p>
<p class="fine">Reports come from people on the ice and can be wrong or out of date. No ice is ever guaranteed safe. Check it yourself as you go.</p>
</div></body></html>`;
  const w = window.open(URL.createObjectURL(new Blob([html], { type: 'text/html' })), '_blank');
  if (!w) $('#shareMsg').textContent = 'Your browser blocked the new tab. Allow pop-ups for IceBuddy to print a sign.';
}

export function initShare(toast) {
  const d = dlg();
  d.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => d.close()));
  // Tap outside the dialog to close it.
  d.addEventListener('click', e => { if (e.target === d) d.close(); });
  $('#shareCopy').addEventListener('click', async () => {
    if (await copy(cur.url)) { d.close(); toast('Link copied. Paste it in a text, post or email.'); }
    else $('#shareMsg').textContent = 'Couldn’t copy. Press and hold the link above to copy it.';
  });
  $('#shareNative').addEventListener('click', async () => {
    try {
      await navigator.share({ title: cur.title, text: cur.text, url: cur.url });
      d.close();
    } catch (e) {
      if (e.name !== 'AbortError') $('#shareMsg').textContent = 'Sharing didn’t open. Use Copy link instead.';
    }
  });
  $('#sharePrint').addEventListener('click', printSign);
  $('#shareUrl').addEventListener('focus', e => e.target.select());
}
