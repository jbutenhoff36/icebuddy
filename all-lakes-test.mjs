import { chromium } from 'playwright-core';
import { readFileSync, mkdirSync } from 'node:fs';
mkdirSync('shots', { recursive: true });
const axe = readFileSync('node_modules/axe-core/axe.min.js', 'utf8');
const IDX = JSON.parse(readFileSync('public/data/mn/lake_index.json')).lakes;
let bad = 0; const ok = (n, c, x = '') => { console.log((c ? 'PASS ' : 'FAIL ') + n + ' ' + x); if (!c) bad++; };
const pick = (n, c) => IDX.find(l => l[1] === n && (!c || l[2] === c));
const REP = [['Mille Lacs', null, 14, 5], ['Mille Lacs', null, 13, 9], ['Lake of the Woods', 'Lake of the Woods', 17, 3], ['Gull Lake', 'Cass', 11, 20], ['Mud Lake', 'Otter Tail', 9, 30]]
  .map(([n, c, inches, h], i) => { const l = pick(n, c); return { id: 'r' + i, lake_id: l[0], user_id: 'u' + i, inches, snow_inches: 2, ice: 'clear', note: null, observed_at: new Date(Date.now() - h * 36e5).toISOString(), lon: l[3], lat: l[4], photo_path: null, display_name: 'Sam', flag: null, confirms: 1, disputes: 0, hidden_at: null, edited_at: null, video_url: null, updated_at: null }; });
const b = await chromium.launch({ channel: 'chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const SIZES = { phone: [412, 915, true], small: [360, 640, true], laptop: [1366, 768, false] };
for (const [name, [width, height, mobile]] of Object.entries(SIZES).filter(([n]) => !process.env.SIZE || n === process.env.SIZE)) {
  for (const theme of name === 'phone' ? ['light', 'dark'] : ['light']) {
  const tag = name + (theme === 'dark' ? '-dark' : '');
  const ctx = await b.newContext({ viewport: { width, height }, hasTouch: mobile, isMobile: mobile, deviceScaleFactor: mobile ? 2 : 1, colorScheme: theme, serviceWorkers: 'block' });
  const user = { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'test@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  await ctx.addInitScript(([u]) => { localStorage.setItem('ib-safety-v1', 'yes');
    localStorage.setItem('icebuddy.tipsSeen', JSON.stringify({ guest: { seen: ['map', 'lake', 'alerts'], off: true } }));
    localStorage.setItem('sb-rjtuvyxiaflqsmrjhscs-auth-token', JSON.stringify({ access_token: 'x.y.z', refresh_token: 'r', token_type: 'bearer', expires_in: 360000, expires_at: Math.floor(Date.now() / 1000) + 360000, user: u })); }, [user]);
  await ctx.route(/supabase\.co/, r => { const u = r.request().url();
    if (/readings_history/.test(u)) return r.fulfill({ json: /updated_at=gt/.test(u) ? [] : REP });
    if (/lake_outlines/.test(u)) { const h = { ...r.request().headers() }; h.authorization = 'Bearer ' + h.apikey; return r.continue({ headers: h }); }
    if (/auth\/v1\/user/.test(u)) return r.fulfill({ json: user });
    if (/profiles/.test(u)) { const o = { user_id: user.id, id: user.id, display_name: 'Sam', name_asked: true, asked: true }; return r.fulfill({ json: /object/.test(r.request().headers().accept || '') ? o : [o] }); }
    return r.fulfill({ json: [] }); });
  const p = await ctx.newPage(); p.setDefaultTimeout(8000); const errs = []; p.on('pageerror', e => errs.push(e.message));
  const shot = n => p.screenshot({ path: `shots/${tag}-${n}.jpg`, type: 'jpeg', quality: 70 });
  await p.goto('http://localhost:4173/'); await p.waitForSelector('#list .row'); await p.waitForTimeout(5000);

  if (await p.locator('#nameDlg').evaluate(d => d.open)) await p.click('#nameSkip');
  const wrap = () => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  await shot('1-reports');
  ok(tag + ' reports list still first', (await p.locator('#list .row').count()) === 4, await p.locator('#list .row').count());
  ok(tag + ' show all button in list', await p.locator('#list .more button').count() === 1);
  const h0 = await p.locator('#panel').evaluate(e => e.offsetHeight);
  await p.click('#allBtn'); await p.waitForTimeout(400); await shot('2-all');
  ok(tag + ' main lakes on top', (await p.locator('#list li').first().textContent()) === 'Main lakes' && /Lake of the Woods/.test(await p.locator('#list .row .nm').first().textContent()));
  const box = await p.locator('#allBtn').boundingBox(); ok(tag + ' button size', box.height >= 44 && box.width >= 44 && box.x + box.width <= width, JSON.stringify(box));
  ok(tag + ' no sideways scroll', await wrap());
  const n1 = await p.locator('#list .row').count();
  // scroll to the very end: every named lake must turn up
  if (name !== 'small') { const t = Date.now();
    for (let i = 0; i < 400; i++) { const done = await p.evaluate(() => { const l = document.querySelector('#list'); l.scrollTop = l.scrollHeight; return !l.querySelector('.more'); }); if (done) break; await p.waitForTimeout(30); }
    const ids = await p.evaluate(() => [...document.querySelectorAll('#list .row')].map(r => r.dataset.id)); const want = IDX.filter(l => l[1]).length;
    ok(tag + ' every named lake in the list', new Set(ids).size === want && ids.length === want, `${n1} at first, ${ids.length} of ${want}, ${Date.now() - t} ms`); await shot('3-end');
    await p.click('#allBtn'); await p.click('#allBtn'); }
  await p.selectOption('#order', 'az'); await p.waitForTimeout(200); await shot('4-az');
  await p.selectOption('#order', 'main'); await p.selectOption('#county', 'Cass'); await p.waitForTimeout(300); await shot('5-county');
  ok(tag + ' county list', /in Cass County/.test(await p.locator('#count').textContent()), await p.locator('#count').textContent());
  // pick a lake far down, go back, same place
  await p.selectOption('#county', ''); await p.evaluate(() => { document.querySelector('#list').scrollTop = 4000; }); await p.waitForTimeout(500);
  const before = await p.evaluate(() => { const l = document.querySelector('#list'), t = l.getBoundingClientRect().top; const r = [...l.querySelectorAll('.row')].find(x => x.getBoundingClientRect().top > t + 20); r.querySelector('.nm').click(); return [r.dataset.id, l.scrollTop]; });
  await p.waitForTimeout(2500); await shot('6-card');
  ok(tag + ' card shows the picked lake', (await p.locator('#list .row.on').getAttribute('data-id')) === before[0]);
  await p.click('#backBtn'); await p.waitForTimeout(400);
  const vis = await p.evaluate(id => { const l = document.querySelector('#list').getBoundingClientRect(), r = document.querySelector(`#list .row[data-id="${id}"]`)?.getBoundingClientRect(); return !!r && r.top >= l.top - 5 && r.bottom <= l.bottom + 80; }, before[0]);
  ok(tag + ' back keeps the place', vis); await shot('7-back');
  // search
  await p.fill('#q', 'mud'); await p.waitForTimeout(500); await shot('8-search');
  ok(tag + ' search counts all', /^200 matches/.test(await p.locator('#count').textContent()), await p.locator('#count').textContent());
  await p.fill('#q', 'upper red'); await p.waitForTimeout(400); ok(tag + ' Upper Red finds Red Lake', /Red Lake/.test(await p.locator('#list .row .nm').first().textContent()));
  await p.fill('#q', ''); await p.waitForTimeout(400);
  await p.evaluate(axe); const ax = async (n, sel) => { const v = await p.evaluate(async s => (await axe.run(s, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] })).violations.map(v => v.id + ' ' + v.nodes.length + ' ' + v.nodes[0].html.slice(0, 160) + ' ' + (v.nodes[0].failureSummary || '').slice(0, 200)), sel); ok(tag + ' accessibility ' + n, !v.length, v.join(' || ')); };
  await ax('list', '#panel');
  await p.click('#allBtn'); await p.waitForTimeout(300); ok(tag + ' back to reports', (await p.locator('#list .row').count()) === 4);
  // alert picker
  await p.click('#alertsBtn'); await p.waitForTimeout(700);
  ok(tag + ' alert dialog opens', await p.locator('#alertDlg').evaluate(d => d.open));
  if (await p.locator('#alertLakeHits').isHidden()) await p.click('#alertLakeQ'); await p.waitForTimeout(300); await shot('9-alert');
  ok(tag + ' alert main first', /Lake of the Woods/.test(await p.locator('#alertLakeHits [role=option]').first().textContent()));
  for (let i = 0; i < 70; i++) await p.keyboard.press('ArrowDown');
  const act = await p.evaluate(() => { const i = document.querySelector('#alertLakeQ').getAttribute('aria-activedescendant'); const e = document.getElementById(i), u = document.querySelector('#alertLakeHits').getBoundingClientRect(), r = e?.getBoundingClientRect(); return [i, !!e && r.top >= u.top - 1 && r.bottom <= u.bottom + 1]; });
  ok(tag + ' keyboard moves past the first batch', act[0] === 'alertHit69' && act[1], JSON.stringify(act));
  await ax('alert', '#alertDlg');
  await p.fill('#alertLakeQ', 'mud lake otter'); await p.waitForTimeout(200); await shot('10-alert-search'); await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter');
  ok(tag + ' alert picks a lake', /Mud Lake/.test(await p.inputValue('#alertLakeQ')) && await p.locator('#alertLakeHits').isHidden(), await p.inputValue('#alertLakeQ'));
  ok(tag + ' no page errors', !errs.length, errs.join(' | '));
  await ctx.close(); }
}
await b.close(); console.log(bad ? bad + ' FAILED' : 'ALL PASSED'); process.exitCode = bad ? 1 : 0;
