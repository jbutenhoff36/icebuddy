// Draws public/og.jpg, the 1200×630 picture shown when an IceBuddy link is shared (texts, Facebook, X).
// The map is every lake in lake_index.json as a dot; colors are illustrative (thicker up north), not real reports.
// Run: node scripts/make-og-image.mjs   (needs Playwright with Chromium installed)
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const root = new URL('..', import.meta.url).pathname;
const idx = JSON.parse(readFileSync(root + 'public/data/mn/lake_index.json', 'utf8'));
const C = Object.fromEntries(idx.columns.map((c, i) => [c, i]));
const STOPS = [[0, '#d23b2e'], [3, '#d23b2e'], [5.5, '#ec872a'], [9.5, '#e3bd2c'], [13, '#3e9a5a'], [16.5, '#24724c'], [20, '#1f4aa8']];
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
function ice(v) {
  for (let i = 1; i < STOPS.length; i++) if (v <= STOPS[i][0]) {
    const [a, ca] = STOPS[i - 1], [b, cb] = STOPS[i], t = (v - a) / (b - a || 1), x = hex(ca), y = hex(cb);
    return `rgb(${x.map((n, k) => Math.round(n + (y[k] - n) * t)).join(',')})`;
  }
  return STOPS.at(-1)[1];
}
// Deterministic noise so the picture is the same every run.
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const W0 = -97.3, E0 = -89.4, S0 = 43.45, N0 = 49.45, K = Math.cos(46.5 * Math.PI / 180);
const H = 560, sc = H / (N0 - S0), Wd = (E0 - W0) * K * sc;
const dots = idx.lakes.filter(l => l[C.acres] >= 40).sort((a, b) => b[C.acres] - a[C.acres]).map(l => {
  const x = (l[C.lon] - W0) * K * sc, y = (N0 - l[C.lat]) * sc, r = Math.min(9, 0.9 + Math.sqrt(l[C.acres]) / 22);
  const v = 3 + (l[C.lat] - S0) * 2.7 + (rnd() - 0.5) * 6;
  return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="${ice(v)}"/>`;
}).join('');
const icon = readFileSync(root + 'public/icons/icon.svg', 'utf8');
const html = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,700&family=Inter:wght@500;600&display=block">
<style>
html,body{margin:0}
body{width:1200px;height:630px;overflow:hidden;background:radial-gradient(120% 140% at 80% 40%,#174a6b 0%,#0f3b57 45%,#0a2638 100%);color:#fff;font-family:Inter,system-ui,sans-serif;position:relative}
.txt{position:absolute;left:72px;top:92px;width:560px}
.brand{display:flex;align-items:center;gap:20px}
.brand svg{width:88px;height:88px;border-radius:22px;box-shadow:0 8px 24px rgba(0,0,0,.35)}
h1{font-family:"Bricolage Grotesque",system-ui,sans-serif;font-size:96px;line-height:1;margin:0;letter-spacing:-.02em}
h2{font-family:"Bricolage Grotesque",system-ui,sans-serif;font-size:50px;line-height:1.08;margin:42px 0 22px;font-weight:700;letter-spacing:-.01em}
p{font-size:26px;line-height:1.4;margin:0;color:#cfe0ec;font-weight:500}
.ramp{display:flex;align-items:center;gap:12px;margin-top:40px;font-size:20px;color:#cfe0ec;font-weight:600}
.ramp i{display:block;width:240px;height:14px;border-radius:7px;background:linear-gradient(90deg,#d23b2e 0%,#d23b2e 15%,#ec872a 27%,#e3bd2c 47%,#3e9a5a 65%,#24724c 82%,#1f4aa8 100%)}
.url{position:absolute;left:72px;bottom:46px;font-size:24px;font-weight:600;color:#9cc7e4}
.map{position:absolute;right:56px;top:35px;opacity:.97}
</style></head><body>
<div class="txt">
  <div class="brand">${icon}<h1>IceBuddy</h1></div>
  <h2>How thick is the ice on your lake?</h2>
  <p>Free, shared ice reports for every Minnesota lake. See what anglers measured and add your own.</p>
  <div class="ramp"><span>0</span><i></i><span>20+ in</span></div>
</div>
<div class="url">icebuddy.onrender.com</div>
<svg class="map" width="${Wd.toFixed(0)}" height="${H}" viewBox="0 0 ${Wd.toFixed(0)} ${H}">${dots}</svg>
</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.setContent(html, { waitUntil: 'networkidle' }).catch(() => {});
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: root + 'public/og.jpg', type: 'jpeg', quality: 86 });
await browser.close();
console.log('wrote public/og.jpg');
