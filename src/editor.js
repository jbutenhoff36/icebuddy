/* Lake markup editor: draw and edit roads, trails, ridges, bridges, hazards, areas and labels by hand,
   record or import GPS tracks, and reconfirm or check markup.
   Opened from "Mark up lake" on the lake card or the floating Mark up button. */
import * as markup from './markup.js';
import * as gps from './gps.js';

const $ = s => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const fc = f => ({ type: 'FeatureCollection', features: f });
const store = { get(k) { try { return localStorage.getItem('icebuddy.' + k); } catch { return null; } }, set(k, v) { try { localStorage.setItem('icebuddy.' + k, v); } catch { } } };

/* What each kind is drawn as, and the hint shown while drawing. */
const TOOLS = [
  { kind: 'road', label: 'Plowed road', short: 'Road', shape: 'line', hint: 'Tap along the road to add points. Drag a point to move it.' },
  { kind: 'trail', label: 'Snowmobile / ATV trail', short: 'Trail', shape: 'line', hint: 'Tap along the trail to add points. Drag a point to move it.' },
  { kind: 'ridge', label: 'Pressure ridge', short: 'Ridge', shape: 'line', hint: 'Tap along the ridge or heave. Drag a point to move it.' },
  { kind: 'bridge', label: 'Bridge / crossing', short: 'Bridge', shape: 'line', hint: 'Tap both ends of the bridge, or tap once for a spot.' },
  { kind: 'hazard', label: 'Hazard', shape: 'point', hint: 'Tap the hazard. Switch to Outline for a bigger spot.' },
  { kind: 'area', label: 'Area', shape: 'poly', hint: 'Tap around the edge of the area. Fish house villages, parking, and so on.' },
  { kind: 'label', label: 'Text label', short: 'Label', shape: 'point', hint: 'Tap where the name should go.' },
  // Only offered for a recorded or imported track, which can also be saved as a road, trail or ridge.
  { kind: 'track', label: 'GPS track', short: 'GPS track', shape: 'line', gpsOnly: true,
    hint: 'Save it as a GPS track, or pick Road or Trail above. Drag a point to fix a GPS jump.' },
];
const TOOL = Object.fromEntries(TOOLS.map(t => [t.kind, t]));
const HAS_VEHICLE = new Set(['road', 'trail', 'bridge', 'track']);
const CLOSABLE = new Set(['road', 'trail', 'bridge']);
const SWATCH = { road: 'road', trail: 'trail', ridge: 'ridge', bridge: 'bridge', hazard: 'haz', area: 'area', label: 'label', track: 'track' };

let map, supabase, o;
let lake = null;                      // the selected lake
let st = null;                        // editor state while open
let sheet;

/* ---------- geometry ---------- */
const r6 = v => Math.round(v * 1e6) / 1e6;
const xy = p => `${r6(p[0])} ${r6(p[1])}`;
function draftGeom() {
  const p = st.pts;
  if (st.shape === 'point' || (st.kind === 'bridge' && p.length === 1)) return p.length ? { type: 'Point', coordinates: p[0] } : null;
  if (st.shape === 'line') return p.length >= 2 ? { type: 'LineString', coordinates: p } : null;
  if (st.shape === 'poly') return p.length >= 3 ? { type: 'Polygon', coordinates: [[...p, p[0]]] } : null;
  return null;
}
function ewkt(g) {
  if (g.type === 'Point') return `SRID=4326;POINT(${xy(g.coordinates)})`;
  if (g.type === 'LineString') return `SRID=4326;LINESTRING(${g.coordinates.map(xy).join(',')})`;
  return `SRID=4326;POLYGON((${g.coordinates[0].map(xy).join(',')}))`;
}
const distTxt = m => { const mi = m / 1609.344; return mi >= 0.1 ? mi.toFixed(mi < 10 ? 2 : 1) + ' mi' : Math.round(m * 3.28084) + ' ft'; };
function lengthTxt() {
  if (st.shape !== 'line' || st.pts.length < 2) return '';
  return distTxt(gps.lineMeters(st.pts));
}
function fromGeojson(g) {
  if (g.type === 'Point') return { shape: 'point', pts: [g.coordinates.slice()] };
  if (g.type === 'LineString') return { shape: 'line', pts: g.coordinates.map(c => c.slice()) };
  const ring = g.coordinates[0].map(c => c.slice()); ring.pop();
  return { shape: 'poly', pts: ring };
}

/* ---------- draft layers ---------- */
function addLayers() {
  map.addSource('ed', { type: 'geojson', data: fc([]) });
  const accent = '#f59e0b';
  map.addLayer({ id: 'ed-fill', type: 'fill', source: 'ed', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': accent, 'fill-opacity': 0.15 } });
  map.addLayer({ id: 'ed-line', type: 'line', source: 'ed', filter: ['in', ['geometry-type'], ['literal', ['LineString', 'Polygon']]],
    layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': accent, 'line-width': 3.5, 'line-dasharray': [2, 1] } });
  map.addLayer({ id: 'ed-mid', type: 'circle', source: 'ed', filter: ['==', ['get', 'r'], 'mid'],
    paint: { 'circle-radius': 6, 'circle-color': 'rgba(255,255,255,.55)', 'circle-stroke-color': accent, 'circle-stroke-width': 1.5 } });
  map.addLayer({ id: 'ed-here', type: 'circle', source: 'ed', filter: ['==', ['get', 'r'], 'here'],
    paint: { 'circle-radius': 8, 'circle-color': '#2563eb', 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
  map.addLayer({ id: 'ed-vtx', type: 'circle', source: 'ed', filter: ['==', ['get', 'r'], 'vtx'],
    // A single spot (hazard, label, bridge spot) gets a hollow ring around its icon so the icon stays visible.
    paint: { 'circle-radius': ['case', ['get', 'ring'], 18, ['get', 'sel'], 10, ['get', 'sm'], 4.5, 8],
             'circle-color': ['case', ['get', 'ring'], 'rgba(0,0,0,0)', ['get', 'sel'], accent, ['get', 'off'], '#dc2626', '#fff'],
             'circle-stroke-color': ['case', ['get', 'off'], '#fff', accent], 'circle-stroke-width': ['case', ['get', 'off'], 2, 3] } });
}

/* Points that fall off the lake (on shore or a GPS jump). The server only refuses markup that's entirely
   off the lakes, so these still save; we just point them out. Only points on screen can be checked. */
let offT = 0;
function checkOff() {
  clearTimeout(offT);
  offT = setTimeout(() => {
    if (!st || st.step !== 'draw' || st.shape === 'point' || st.pts.length < 2 || !map.getLayer('water')) { if (st?.off?.size) { st.off = new Set(); render(); } return; }
    const c = map.getContainer(), W = c.clientWidth, H = c.clientHeight, off = new Set();
    st.pts.forEach((pt, i) => {
      const q = map.project(pt);
      if (q.x < 0 || q.y < 0 || q.x > W || q.y > H) return;
      if (!lakeAtPoint(q)) off.add(i);
    });
    const before = [...(st.off || [])].join(), after = [...off].join();
    st.off = off;
    if (before !== after) render();
  }, 150);
}
function offNote() {
  const n = st?.off?.size || 0;
  if (!n || st.step !== 'draw') return null;
  return el('p', 'ed-warn', `${n === 1 ? '1 point is' : n + ' points are'} off the lake (red dots). It will still save. If ${n === 1 ? 'it’s' : 'they’re'} a GPS jump, drag ${n === 1 ? 'it' : 'them'} back onto the ice.`);
}
function render() {
  if (!st) { map.getSource('ed')?.setData(fc([])); markup.setDraft(null); return; }
  if (st.step === 'rec') { markup.setDraft(null); return renderRec(); }
  const f = [], g = draftGeom(), p = st.pts;
  // Show the drawing in the chosen tool's own style (road, trail, hazard...), exactly as it will look saved.
  markup.setDraft(g && st.kind ? { type: 'Feature', geometry: g,
    properties: { id: 'draft', kind: st.kind, old: false, closed: false, ...(st.kind === 'label' ? { name: 'Label' } : {}) } } : null,
    st.editing?.id || null);
  // Half-way handles: tap one to add a point there.
  if (st.shape !== 'point' && !st.gps && !(st.kind === 'bridge' && p.length < 2)) {
    const n = st.shape === 'poly' && p.length >= 3 ? p.length : p.length - 1;
    for (let i = 0; i < n; i++) {
      const a = p[i], b = p[(i + 1) % p.length];
      f.push({ type: 'Feature', properties: { r: 'mid', i }, geometry: { type: 'Point', coordinates: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] } });
    }
  }
  p.forEach((c, i) => f.push({ type: 'Feature', properties: { r: 'vtx', i, sel: i === st.sel, sm: !!st.gps, ring: g?.type === 'Point', off: !!st.off?.has(i) }, geometry: { type: 'Point', coordinates: c } }));
  map.getSource('ed').setData(fc(f));
  drawBar();
  checkOff();
}

/* ---------- which lake ---------- */
// The lake under a screen point, from the lake tiles. Null on land.
function lakeAtPoint(pt) {
  if (!map.getLayer('water')) return null;
  const f = map.queryRenderedFeatures(pt, { layers: ['water'] })[0];
  if (!f) return null;
  return o.lakeInfo ? o.lakeInfo(f.properties.id, f.properties) : { id: f.properties.id, name: f.properties.name || '' };
}
// While drawing, the lake is where the first point went; otherwise the lake in the middle of the screen.
function curLake() {
  if (st?.lake && (st.pts.length || st.editing)) return st.lake;
  // The lake that was picked, until the person moves the map. Its middle is often covered by a sheet or is an island,
  // and going by the screen alone named a neighbouring lake.
  if (st?.picked) return st.picked;
  const c = map.getContainer(), x = c.clientWidth / 2, y = c.clientHeight / 2;
  // Middle of the screen, or failing that the nearest lake close to it. Land in the middle means no lake.
  return lakeAtPoint([x, y]) || lakeAtPoint([[x - 50, y - 50], [x + 50, y + 50]]) || null;
}
const lakeName = l => !l ? 'a lake' : l.name || ('an unnamed lake' + (l.county ? ' in ' + l.county + ' County' : ''));
// "Mark up Lake A" or, for a road across connected lakes, "Mark up Lake A + Lake B".
const lakesTitle = L => (st?.lakes?.length > 1 && st.pts.length > 1) ? st.lakes.map(lakeName).join(' + ') : lakeName(L);

/* ---------- the sheet ---------- */
function btn(text, cls, on) { const b = el('button', 'btn ' + (cls || ''), text); b.type = 'button'; b.onclick = on; return b; }
function sheetHead(title, sub) {
  const h = el('div', 'ed-head');
  const t = el('div', 'ed-title'); t.append(el('b', null, title)); if (sub) t.append(el('span', null, sub));
  const x = el('button', 'x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Stop marking up'); x.onclick = () => tryClose();
  h.append(t, x); return h;
}
function drawPick() { stopRec(); Object.assign(st, { step: 'pick', kind: null, pts: [], sel: -1, lake: null, lakes: null, gps: false, editing: null }); render(); drawSheet(); }
function kindChips() {
  const g = el('div', 'ed-kinds'); g.setAttribute('role', 'group'); g.setAttribute('aria-label', 'What to add');
  // A GPS track can be saved as any line kind; drawing by hand offers everything but "GPS track".
  for (const t of TOOLS.filter(t => st.gps ? t.shape === 'line' && t.kind !== 'bridge' : !t.gpsOnly)) {
    const b = el('button', 'ed-kind'); b.type = 'button'; b.setAttribute('aria-pressed', String(st.kind === t.kind));
    b.append(el('i', 'sw ' + SWATCH[t.kind]), el('span', null, t.short || t.label));
    b.onclick = () => { if (st.kind === t.kind) return; startDraw(t.kind); b.scrollIntoView({ inline: 'nearest', block: 'nearest' }); };
    g.append(b);
  }
  return g;
}
function startDraw(kind, existing) {
  const t = TOOL[kind];
  // Switching between line kinds keeps what you've drawn so far.
  const keep = !existing && st.step === 'draw' && st.shape === 'line' && t.shape === 'line' && st.pts.length;
  const pts = keep ? st.pts : [];
  Object.assign(st, { step: 'draw', kind, shape: t.shape, pts, sel: -1, editing: existing || null });
  if (!keep) { st.lake = null; st.lakes = null; st.gps = false; }
  if (existing) st.lake = o.lakeInfo ? o.lakeInfo(existing.lake_id, {}) : null;
  if (existing) Object.assign(st, fromGeojson(existing.geojson));
  if (existing?.kind === 'track') st.gps = true;
  if (kind === 'hazard' && store.get('hazShape') === 'poly' && !existing) st.shape = 'poly';
  render();
}
function drawBar() { if (st && (st.step === 'draw' || st.step === 'pick')) drawSheet(); }
let shownLake = null;
function drawSheet() {
  const L = curLake();
  // Outline the lake being marked up, and make it the selected lake when you finish.
  if ((L?.id || null) !== (shownLake?.id || null)) { shownLake = L; o.highlight?.(L?.id || null); }
  if (st.step === 'pick') {
    sheet.replaceChildren(sheetHead(L ? 'Mark up ' + lakeName(L) : 'Mark up a lake', L ? 'Pick what to add, then tap the map' : 'Move the map to a lake'), kindChips());
    sheet.append(pickExtras(L));
    return;
  }
  if (st.step === 'rec') return recSheet();
  const t = TOOL[st.kind];
  const len = lengthTxt();
  if (st.suggest) sheet.replaceChildren(sheetHead('Suggest a change', `${t.label} by ${st.editing.by_name || 'another user'}. Move the points, then tap Next.`));
  else if (st.editing) sheet.replaceChildren(sheetHead('Edit ' + t.label.toLowerCase(), lakeName(L) + (len ? ' · ' + len : '')));
  else sheet.replaceChildren(sheetHead('Mark up ' + lakesTitle(L), t.label + (len ? ' · ' + len : '')), kindChips());
  const hint = st.kind === 'hazard' && st.shape === 'poly' ? 'Tap around the edge of the hazard. Drag a point to move it.' : t.hint;
  const far = map.getZoom() < 12.5 && !st.pts.length;
  sheet.append(el('p', 'ed-hint', st.gps ? (st.lake ? 'Save it as a GPS track, or pick Road or Trail above. Drag a point to fix a GPS jump.'
      : 'Checking which lake this is on… It has to cross a lake to be saved.')
    : far ? 'Tap the spot on the lake where you want to start. The map will zoom in.'
    : st.shape !== 'point' && st.pts.length && st.pts.length < (st.shape === 'poly' ? 3 : 2) ? (st.shape === 'poly' ? 'Keep tapping around the edge. An area needs at least 3 points.' : 'Now tap the next spot along the line. A line needs at least 2 points.')
    : st.pts.length && st.shape !== 'point' ? 'Tap a hollow dot to add a point between two others. Tap a point to select it.' : hint));
  const warn = offNote(); if (warn) sheet.append(warn);
  const row = el('div', 'ed-row');
  if (st.kind === 'hazard' && !st.editing) {
    const seg = el('div', 'seg'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Hazard shape');
    for (const [v, txt] of [['point', 'Spot'], ['poly', 'Outline']]) {
      const b = el('button', null, txt); b.type = 'button'; b.setAttribute('aria-pressed', String(st.shape === v));
      b.onclick = () => { st.shape = v; st.pts = v === 'point' ? st.pts.slice(0, 1) : st.pts; st.sel = -1; store.set('hazShape', v); render(); };
      seg.append(b);
    }
    row.append(seg);
  }
  if (st.sel >= 0 && st.shape !== 'point') row.append(btn('Delete point', '', () => { st.pts.splice(st.sel, 1); st.sel = -1; render(); }));
  else if (st.pts.length && st.shape !== 'point' && !st.gps) row.append(btn('Undo', '', () => { st.pts.pop(); render(); }));
  row.append(el('span', 'grow'));
  if (st.editing) row.append(btn('Cancel', '', () => close()));
  else if (st.gps) row.append(discardBtn('Discard track', () => { gps.forget(); drawPick(); }));
  else if (st.pts.length) row.append(btn('Start over', '', () => { st.pts = []; st.sel = -1; st.lake = null; st.lakes = null; render(); }));
  const done = btn(st.editing ? 'Next' : 'Next', 'primary', () => details());
  done.disabled = !draftGeom();
  row.append(done);
  sheet.append(row);
}
function details() {
  const g = draftGeom(); if (!g) return;
  if (st.suggest) return suggestForm(g);
  const offN = st.off?.size || 0;   // remembered for the save message; the check stops while the form is open
  st.step = 'form'; st.sel = -1; render();
  const t = TOOL[st.kind], m = st.editing;
  const len = lengthTxt();
  sheet.replaceChildren(sheetHead((m ? 'Edit ' : 'Save ') + t.label.toLowerCase(), 'On ' + lakesTitle(curLake()) + (len ? ' · ' + len : '')));
  const f = el('form', 'ed-form');
  const field = (label, input) => { const l = el('label', 'fl'); l.append(el('span', null, label), input); return l; };
  const name = el('input'); name.maxLength = 60; name.value = m?.name || '';
  name.placeholder = { road: 'Main Road', trail: 'Trail 7', ridge: 'Big ridge', bridge: 'North bridge', hazard: 'Open water', area: 'Fish house village', label: 'Walleye Flats', track: 'Drive out to the village' }[st.kind];
  f.append(field(st.kind === 'label' ? 'Text to show' : st.kind === 'hazard' ? 'What is it?' : 'Name (optional)', name));
  if (st.kind === 'hazard') {
    // One tap names the common ones, so nobody types in the cold.
    const picks = el('div', 'ed-picks'); picks.setAttribute('role', 'group'); picks.setAttribute('aria-label', 'Common hazards');
    const paint = () => picks.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.textContent === name.value.trim())));
    for (const t of ['Open water', 'Thin ice', 'Big crack', 'Slush']) {
      const b = el('button', 'btn sm', t); b.type = 'button';
      b.onclick = () => { name.value = name.value.trim() === t ? '' : t; paint(); };
      picks.append(b);
    }
    name.addEventListener('input', paint); paint(); f.append(picks);
  }
  let veh = null;
  if (HAS_VEHICLE.has(st.kind)) {
    veh = el('select');
    for (const [v, txt] of [['', 'Not given'], ['walk', 'Walking only'], ['atv', 'ATVs and sleds'], ['car', 'Cars and light trucks'], ['truck', 'Full-size trucks']]) {
      const op = el('option', null, txt); op.value = v; veh.append(op);
    }
    veh.value = m?.vehicle || ''; f.append(field('Good for', veh));
  }
  const note = el('input'); note.maxLength = 280; note.value = m?.note || '';
  note.placeholder = st.kind === 'hazard' ? 'Spring hole, stay 100 yards away' : 'Anything people should know';
  f.append(field('Note (optional)', note));
  // New markup starts private; people choose Public themselves. A hazard is a warning, so it starts public.
  let vis = m?.visibility || (st.kind === 'hazard' ? 'public' : 'private'), save = null;
  const seg = el('div', 'seg ed-vis'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Who can see it');
  const visTxt = el('p', 'ed-note');
  const setVis = v => { vis = v; seg.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
    visTxt.textContent = v === 'public' ? (st.kind === 'hazard' && !m ? 'Everyone can see it, so it warns others. Only you can change it.' : 'Everyone can see it. Only you can change it.') : 'Only you can see it. Switch to Public to share it.'; if (save && !m) save.textContent = v === 'public' ? 'Share with everyone' : 'Save for me'; };
  for (const [v, txt] of [['private', 'Private'], ['public', 'Public']]) { const b = el('button', null, txt); b.type = 'button'; b.dataset.v = v; b.onclick = () => setVis(v); seg.append(b); }
  setVis(vis);
  const vl = el('div', 'fl'); vl.append(el('span', null, 'Who can see it'), seg); f.append(vl, visTxt);
  const msg = el('p', 'ed-msg'); msg.setAttribute('role', 'status');
  // Progress shows in blue; only real problems are red.
  const say = (t, err = false) => { msg.textContent = t; msg.classList.toggle('err', err); };
  const row = el('div', 'ed-row');
  row.append(btn('Back', '', () => { st.step = 'draw'; render(); }), el('span', 'grow'));
  save = el('button', 'btn primary', m ? 'Save changes' : vis === 'public' ? 'Share with everyone' : 'Save for me'); save.type = 'submit'; row.append(save);
  f.append(msg, row);
  f.onsubmit = async e => {
    e.preventDefault();
    if (st.kind === 'label' && !name.value.trim()) { say('Type the text for the label.', true); name.focus(); return; }
    save.disabled = true; say('Saving…');
    const row = { kind: st.kind, geom: ewkt(g), name: name.value.trim() || null, note: note.value.trim() || null,
                  vehicle: veh?.value || null, visibility: vis };
    const q = m ? supabase.from('markups').update(row).eq('id', m.id) : supabase.from('markups').insert(row);
    const { error } = await q;
    save.disabled = false;
    if (error) { say(friendly(error), true); return; }
    o.toast((m ? 'Saved your changes.' : `${TOOL[st.kind].label} saved${vis === 'private' ? ' (only you can see it)' : ''}.`)
      + (offN ? ` ${offN === 1 ? '1 point is' : offN + ' points are'} off the lake.` : ''), offN ? 5000 : undefined);
    markup.reload();
    if (m) close();
    else if (st.gps) { gps.forget(); drawPick(); }
    else { const k = st.kind; st.step = 'pick'; startDraw(k); }
  };
  sheet.append(f);
  if (st.kind === 'label' || !m) setTimeout(() => name.focus({ preventScroll: true }), 50);
}
/* Suggest mode: the change goes to the person who drew it, who accepts or declines it. */
function suggestForm(g) {
  st.step = 'form'; st.sel = -1; render();
  const m = st.editing, t = TOOL[st.kind];
  const moved = JSON.stringify(g.coordinates) !== JSON.stringify(m.geojson.coordinates);
  sheet.replaceChildren(sheetHead('Suggest a change', `${t.label} by ${m.by_name || 'another user'}${moved ? ' · new shape' : ''}`));
  const f = el('form', 'ed-form');
  const field = (label, input) => { const l = el('label', 'fl'); l.append(el('span', null, label), input); return l; };
  const why = el('input'); why.maxLength = 280; why.required = true; why.placeholder = 'e.g. Road was moved east of the new ridge';
  const name = el('input'); name.maxLength = 60; name.value = m.name || '';
  const note = el('input'); note.maxLength = 280; note.value = m.note || '';
  f.append(field('What changed?', why), field(st.kind === 'label' ? 'Text to show' : 'Name', name), field('Note', note),
    el('p', 'ed-note', `${m.by_name || 'The person who drew it'} sees your suggestion and decides whether to use it. Nothing changes until they do.`));
  const msg = el('p', 'ed-msg'); msg.setAttribute('role', 'status');
  const say = (t, err = false) => { msg.textContent = t; msg.classList.toggle('err', err); };
  const row = el('div', 'ed-row');
  row.append(btn('Back', '', () => { st.step = 'draw'; render(); }), el('span', 'grow'));
  const send = el('button', 'btn primary', 'Send suggestion'); send.type = 'submit'; row.append(send);
  f.append(msg, row);
  f.onsubmit = async e => {
    e.preventDefault();
    if (!moved && name.value.trim() === (m.name || '') && note.value.trim() === (m.note || '')) { say('Nothing is different yet. Move a point or change the name or note.', true); return; }
    send.disabled = true; say('Sending…');
    const { error } = await supabase.from('markup_suggestions').insert({ markup_id: m.id, geom: moved ? ewkt(g) : null,
      name: name.value.trim() || null, note: note.value.trim() || null, message: why.value.trim() || null });
    send.disabled = false;
    if (error) { say(/markup_suggestions|schema cache/i.test(error.message) ? 'Suggestions aren’t switched on yet. Try again soon.' : friendly(error), true); return; }
    o.toast(`Sent. ${m.by_name || 'The person who drew it'} will see your suggestion.`, 4000);
    close();
  };
  sheet.append(f);
  setTimeout(() => why.focus({ preventScroll: true }), 50);
}

/* ---------- suggestions on my markup ---------- */
let sugg = null, suggAt = 0, suggToasted = false;
async function getSuggestions(force = false) {
  if (!force && sugg && Date.now() - suggAt < 60e3) return sugg;
  const { data, error } = await supabase.rpc('my_markup_suggestions');
  sugg = error ? [] : data || []; suggAt = Date.now();
  return sugg;
}
function suggestionBox(m, list) {
  const wrap = el('div', 'mksugg');
  wrap.append(el('div', 'k', list.length === 1 ? '1 suggested change' : `${list.length} suggested changes`));
  for (const s of list) {
    const item = el('div', 'it');
    item.append(el('div', 'l', `${s.by_name}: “${s.message || 'no reason given'}”`));
    const bits = [];
    if (s.geojson) bits.push('new shape');
    if ((s.name || '') !== (s.cur_name || '')) bits.push(`name → “${s.name || '(none)'}”`);
    if ((s.note || '') !== (s.cur_note || '')) bits.push('new note');
    if (bits.length) item.append(el('div', 'meta', bits.join(' · ')));
    const row = el('div', 'mkacts');
    if (s.geojson) {
      const show = el('button', 'btn sm', 'Show it'); show.type = 'button';
      show.onclick = () => {
        const on = show.textContent === 'Show it';
        markup.preview(on ? { type: 'Feature', geometry: s.geojson, properties: { id: 'draft', kind: s.kind, old: false, closed: false } } : null, m.id);
        show.textContent = on ? 'Show mine' : 'Show it';
      };
      row.append(show);
    }
    const decide = accept => async () => {
      const { error } = await supabase.rpc('decide_markup_suggestion', { sid: s.id, accept });
      if (error) { o.toast('Couldn’t save that: ' + error.message); return; }
      sugg = (sugg || []).filter(x => x.id !== s.id);
      markup.preview(null); markup.closePop();
      o.toast(accept ? 'Change applied. Your earlier version is kept in its history.' : 'Suggestion declined.');
      markup.reload();
    };
    const yes = el('button', 'btn sm primary', 'Accept'); yes.type = 'button'; yes.onclick = decide(true);
    const no = el('button', 'btn sm', 'Decline'); no.type = 'button'; no.onclick = decide(false);
    row.append(yes, no);
    item.append(row);
    wrap.append(item);
  }
  return wrap;
}

function friendly(e) {
  const t = e.message || '';
  if (/has to be on a lake/i.test(t)) return 'That’s not on a lake. Keep the points on the ice.';
  if (/crosses itself/i.test(t)) return 'That outline crosses itself. Go back and move a point.';
  if (/80 km/i.test(t)) return 'That line is longer than 50 miles. Split it into shorter pieces.';
  if (/too many points/i.test(t)) return 'That shape has too many points. Remove some and try again.';
  if (/check constraint|markups_kind_check/i.test(t)) return 'GPS tracks can’t be saved yet. Save it as a road or trail for now.';
  if (/JWT|auth|permission|row-level/i.test(t)) return 'You need to be signed in to save. Sign in and try again.';
  return 'Couldn’t save: ' + t;
}

function discardBtn(text, fn) {
  const b = btn(text, '', () => { if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Tap again to discard'; return; } fn(); });
  return b;
}

/* Under the kind chips when nothing is picked yet: GPS, reconfirm everything, resort badge. */
function pickExtras(L) {
  const box = el('div', 'ed-extras');
  const row = el('div', 'ed-row');
  const recB = btn('Record GPS track', 'rec', () => startRec());
  recB.prepend(el('i', 'dot'));
  const file = el('input'); file.type = 'file'; file.accept = '.gpx,.kml,application/gpx+xml,application/vnd.google-earth.kml+xml'; file.hidden = true;
  file.onchange = async () => {
    const f = file.files[0]; file.value = ''; if (!f) return;
    try { reviewTrack(await gps.readFile(f), 'file'); } catch (e) { o.toast(e.message, 5000); }
  };
  row.append(recB, btn('Import GPX / KML', '', () => file.click()), file);
  box.append(row);
  const left = gps.saved();
  if (left) {
    const r2 = el('div', 'ed-row');
    r2.append(el('span', 'ed-note grow', `Unsaved GPS recording, ${distTxt(gps.lineMeters(left.pts))}.`),
      btn('Keep recording', '', () => startRec(left)), btn('Finish it', 'primary', () => reviewTrack(left.pts, 'rec')));
    box.append(r2);
  }
  // "Everything's the same today": one tap reconfirms all of your markup on this lake.
  // Only offered when something of yours here hasn't been checked today, so it doesn't nag on every open.
  const mine = (L ? markup.mineOn(L.id) : []).filter(m => Date.now() - Date.parse(m.verified_at) > 20 * 3.6e6);
  if (mine.length) {
    const r3 = el('div', 'ed-row');
    const b = btn(mine.length === 1 ? 'Still good: my 1 item here' : `Still good: all ${mine.length} of mine here`, '', async () => {
      b.disabled = true;
      const n = await reconfirm(mine.map(m => m.id));
      b.disabled = false;
      if (!n) { o.toast('Couldn’t mark them checked. Try again in a minute.'); return; }
      o.toast(`Marked ${n} item${n === 1 ? '' : 's'} on ${lakeName(L)} as checked today.`); markup.reload();
    });
    r3.append(el('span', 'ed-note grow', 'Nothing changed out there today?'), b);
    box.append(r3);
  }
  const waiting = (sugg || []).filter(s => !L || s.lake_id === L.id);
  if (waiting.length) {
    const r4 = el('div', 'ed-row');
    r4.append(el('span', 'ed-note grow', waiting.length === 1 ? 'Someone suggested a change to your markup.' : `${waiting.length} suggested changes to your markup.`),
      btn('Review', 'primary', () => { const id = waiting[0].markup_id; close(); if (!markup.openItem(id)) o.toast('Move the map to that lake to see it.'); }));
    box.append(r4);
  }
  if (o.resortRequest) {
    const a = el('button', 'link ed-resort', 'Run a resort or plow roads? Get the Official badge'); a.type = 'button';
    a.onclick = () => o.resortRequest();
    box.append(a);
  }
  return box;
}

/* ---------- GPS recording ---------- */
let rec = null, followed = false;
function startRec(resume) {
  stopRec();
  Object.assign(st, { step: 'rec', kind: null, pts: [], sel: -1, gps: true, editing: null, lake: null, lakes: null });
  followed = false;
  rec = new gps.Recorder(onFix, resume);
  rec.start();
  render(); drawSheet();
}
function stopRec() { if (rec) { rec.stop(); rec = null; } }
function onFix(r) {
  if (!st || st.step !== 'rec' || r !== rec) return;
  // Keep your spot in view while you drive.
  if (r.here) {
    const p = map.project(r.here), c = map.getContainer(), top = (sheet.offsetHeight || 0) + 20;
    if (!followed && map.getZoom() < 14) map.easeTo({ center: r.here, zoom: 15, duration: 600 });
    else if (p.x < 40 || p.x > c.clientWidth - 40 || p.y < top || p.y > c.clientHeight - 40) map.easeTo({ center: r.here, duration: 500 });
    followed = true;
  }
  renderRec(); recSheet();
}
function renderRec() {
  const f = [];
  if (rec?.pts.length > 1) f.push({ type: 'Feature', properties: { r: 'shape' }, geometry: { type: 'LineString', coordinates: rec.pts } });
  if (rec?.here) f.push({ type: 'Feature', properties: { r: 'here' }, geometry: { type: 'Point', coordinates: rec.here } });
  map.getSource('ed').setData(fc(f));
}
function recSheet() {
  if (!rec) return;
  const mins = Math.round((Date.now() - rec.started) / 60e3);
  const sub = rec.paused ? 'Paused' : `${distTxt(rec.meters)} · ${mins < 60 ? mins + ' min' : Math.floor(mins / 60) + ' h ' + (mins % 60) + ' min'}`;
  sheet.replaceChildren(sheetHead('Recording GPS track', sub));
  const status = rec.error ? rec.error
    : rec.acc == null ? 'Finding your location…'
    : rec.acc > 25 ? `Weak GPS signal (±${Math.round(rec.acc)} m). Waiting for a better fix…`
    : `GPS good (±${Math.round(rec.acc)} m).`;
  sheet.append(el('p', 'ed-hint', status + ' Keep the screen on and IceBuddy open. Most phones stop recording when the screen turns off.'));
  const row = el('div', 'ed-row');
  row.append(btn(rec.paused ? 'Resume' : 'Pause', '', () => rec.pause(!rec.paused)));
  row.append(discardBtn('Discard', () => { stopRec(); gps.forget(); drawPick(); }));
  row.append(el('span', 'grow'));
  const done = btn('Stop and review', 'primary', () => { const p = rec.pts; stopRec(); reviewTrack(p, 'rec'); });
  done.disabled = rec.pts.length < 2;
  row.append(done);
  sheet.append(row);
}

/* A recorded or imported track: simplify it, show it, and let the user save it as a track, road or trail. */
function reviewTrack(raw, from) {
  stopRec();
  const pts = gps.simplify(gps.clean(raw));
  if (pts.length < 2) { o.toast('That track is too short to save.'); return; }
  if (from === 'file') gps.forget();
  Object.assign(st, { step: 'draw', kind: 'track', shape: 'line', pts, sel: -1, gps: true, editing: null, lake: null, lakes: null });
  let w = 180, s = 90, e = -180, n = -90;
  for (const [x, y] of pts) { w = Math.min(w, x); s = Math.min(s, y); e = Math.max(e, x); n = Math.max(n, y); }
  const side = besideMap(), top = side ? 30 : Math.max(sheet.getBoundingClientRect().bottom - map.getContainer().getBoundingClientRect().top, 140) + 40;
  map.stop();
  map.fitBounds([[w, s], [e, n]], { padding: { top, bottom: 50, left: side || 40, right: side ? 120 : 70 }, maxZoom: 16, duration: 0 });
  render();
  // Which lakes it crosses, from the lake tiles once they're drawn at the new view.
  map.once('idle', () => {
    if (!st?.gps) return;
    const step = Math.max(1, Math.floor(pts.length / 60)), seen = new Map();
    for (let i = 0; i < pts.length; i += step) { const l = lakeAtPoint(map.project(pts[i])); if (l && !seen.has(l.id)) seen.set(l.id, l); }
    st.lakes = [...seen.values()]; st.lake = st.lakes[0] || null;
    if (!st.lake) o.toast('This track doesn’t cross a lake, so it can’t be saved here.', 5000);
    drawSheet();
  });
}

/* ---------- checks ---------- */
// Marks your own markup as checked today. Returns how many were updated (0 on failure).
async function reconfirm(ids) {
  const { data, error } = await supabase.rpc('markup_reconfirm', { ids });
  if (!error) return data || 0;
  if (!/markup_reconfirm|schema cache|does not exist|Could not find/i.test(error.message || '')) return 0;
  // Before the database update: set the date directly, a minute back in case the phone clock runs fast.
  const r = await supabase.from('markups').update({ verified_at: new Date(Date.now() - 60e3).toISOString() }).in('id', ids).select('id');
  return r.error ? 0 : r.data?.length || 0;
}
/* "Still good" / "Problem here" on someone else's public markup. */
export function checkActions(m, box, fake) {
  const row = el('div', 'mkacts');
  const send = async (kind, note) => {
    if (fake) { o.toast('This is demo markup, so nothing was sent.'); return false; }
    const { error } = await supabase.from('markup_checks')
      .upsert({ markup_id: m.id, kind, note: note || null, created_at: new Date().toISOString() }, { onConflict: 'markup_id,user_id' });
    // The 3-day vote rule and hourly limits come back as plain sentences; show those as they are.
    if (error) { o.toast(error.code === 'P0001' || (error.code === '23514' && !/violates/i.test(error.message)) ? error.message : 'Couldn’t send that: ' + error.message, 5000); return false; }
    o.toast(kind === 'good' ? 'Thanks. It shows as checked today.' : 'Thanks. People will see there’s a problem.', 3500);
    markup.reload(); return true;
  };
  // On a hazard, "Still good" could read as safe ice, so it asks whether the hazard is still there.
  const good = el('button', 'btn sm primary', m.kind === 'hazard' ? 'Still there' : 'Still good'); good.type = 'button';
  good.title = 'You were just there and it matches';
  good.onclick = () => o.needUser('Sign in to confirm markup', async () => { good.disabled = true; await send('good'); good.disabled = false; });
  const bad = el('button', 'btn sm', m.kind === 'hazard' ? 'Not right' : 'Problem here'); bad.type = 'button';
  bad.onclick = () => o.needUser('Sign in to report a problem', () => {
    if (box.querySelector('.mkclose')) return;
    const f = el('form', 'mkclose');
    const inp = el('input'); inp.placeholder = 'What’s wrong? e.g. ridge across the road'; inp.maxLength = 200;
    const go = el('button', 'btn sm primary', 'Send'); go.type = 'submit';
    f.append(inp, go);
    f.onsubmit = async ev => { ev.preventDefault(); go.disabled = true; if (await send('problem', inp.value.trim())) f.remove(); else go.disabled = false; };
    row.after(f); inp.focus();
  });
  row.append(good, bad);
  if (!fake) {
    const sg = el('button', 'btn sm', 'Suggest a change'); sg.type = 'button';
    sg.onclick = () => open(m, true);
    row.append(sg);
  }
  box.append(row);
  if (!fake) adminRemove(m, box);
}

/* Admin override: remove someone else's markup. Deliberately slow: a small link, a reason,
   and typing REMOVE. The server checks the admin list and keeps a copy with the reason. */
let adminP = null;
const isAdmin = () => (adminP ||= supabase.rpc('is_admin').then(r => !r.error && r.data === true));
function adminRemove(m, box) {
  if (!o.signedIn?.()) return;
  isAdmin().then(yes => {
    if (!yes || !box.isConnected) return;
    const link = el('button', 'link mkadmin', 'Admin: remove this markup…'); link.type = 'button';
    link.onclick = () => {
      link.remove();
      const f = el('form', 'mkadminf');
      const why = el('input'); why.placeholder = 'Reason (kept in the log)'; why.maxLength = 200;
      const conf = el('input'); conf.placeholder = 'Type REMOVE'; conf.autocomplete = 'off';
      const go = el('button', 'btn sm danger', 'Remove for everyone'); go.type = 'submit'; go.disabled = true;
      const check = () => { go.disabled = conf.value.trim() !== 'REMOVE' || why.value.trim().length < 3; };
      why.oninput = check; conf.oninput = check;
      f.append(el('p', 'ed-note', `This deletes ${m.by_name || 'this user'}’s ${(TOOL[m.kind]?.label || 'markup').toLowerCase()} for everyone. It can’t be undone in the app.`), why, conf, go);
      f.onsubmit = async ev => {
        ev.preventDefault(); go.disabled = true;
        const { error } = await supabase.rpc('admin_remove_markup', { mid: m.id, reason: why.value.trim() });
        if (error) { o.toast('Couldn’t remove it: ' + error.message); go.disabled = false; return; }
        markup.closePop(); o.toast('Removed. A copy and your reason are kept in the log.'); markup.reload();
      };
      box.append(f); why.focus();
    };
    box.append(link);
  });
}

/* ---------- map input ---------- */
let drag = null, justDragged = false;
function hit(e, layer, pad = 12) {
  if (!map.getLayer(layer)) return null;
  const p = e.point;
  return map.queryRenderedFeatures([[p.x - pad, p.y - pad], [p.x + pad, p.y + pad]], { layers: [layer] })[0] || null;
}
// On a sideways phone the tools stand to the left of the map. Returns the room they take there, or 0.
const besideMap = () => matchMedia('(max-height:520px) and (min-width:761px)').matches ? sheet.offsetLeft + sheet.offsetWidth + 16 : 0;
export function click(e) {
  if (!st) return false;
  if (justDragged) { justDragged = false; return true; }
  if (st.step !== 'draw') return true;
  const ll = [e.lngLat.lng, e.lngLat.lat];
  // Too far out to place things accurately: zoom in on that spot first.
  if (map.getZoom() < 12.5) {
    // A tap well away from any lake would only zoom in on empty land.
    // A tap just off the shore counts as the nearest water, since 10 pixels can be miles out here.
    let to = e.lngLat;
    if (map.getLayer('water')) {
      const { x, y } = e.point, wet = (dx, dy) => map.queryRenderedFeatures([x + dx, y + dy], { layers: ['water'] }).length > 0;
      let at = wet(0, 0) ? [0, 0] : null;
      for (let r = 4; !at && r <= 20; r += 4) for (let a = 0; a < 16 && !at; a++) {
        const c = Math.cos(a * Math.PI / 8), s = Math.sin(a * Math.PI / 8);
        // A little past the shore, so the lake is in view after zooming in.
        if (wet(c * r, s * r)) at = wet(c * (r + 4), s * (r + 4)) ? [c * (r + 4), s * (r + 4)] : [c * r, s * r];
      }
      if (!at) { o.toast('That spot is on land. Tap the lake.'); return true; }
      if (at[0] || at[1]) to = map.unproject([x + at[0], y + at[1]]);
    }
    map.easeTo({ center: to, zoom: 14, duration: 700 });
    o.toast('Zoomed in so you can place it exactly. Now tap again.');
    return true;
  }
  o.toast('');
  const v = hit(e, 'ed-vtx');
  if (v) { const i = v.properties.i; st.sel = st.sel === i ? -1 : i; render(); return true; }
  const mid = hit(e, 'ed-mid', 10);
  if (mid) { st.pts.splice(mid.properties.i + 1, 0, ll); st.sel = -1; render(); return true; }
  // A GPS track is edited by dragging its points, not by adding more.
  if (st.gps) { if (st.sel >= 0) { st.sel = -1; render(); } return true; }
  // Keep each item on one lake. The first point sets which lake it is.
  const here = lakeAtPoint(e.point);
  const first = st.shape === 'point' || !st.pts.length;
  if (first) {
    if (!here) { o.toast('That spot is on land. Start on the lake.'); return true; }
    st.lake = here;
    st.lakes = [here];
  } else if (here && !st.lakes?.some(l => l.id === here.id)) {
    // Roads and trails can run from one lake into a connected one. It shows on both and is filed under the lake with most of it.
    st.lakes = [...(st.lakes || [st.lake]), here];
    o.toast(`This now runs onto ${lakeName(here)} too. That's fine; it shows on both lakes.`, 4000);
  }
  if (st.shape === 'point') st.pts = [ll];
  else if (st.kind === 'bridge' && st.pts.length >= 2) { st.pts = [st.pts[0], ll]; }
  else if (st.sel >= 0) { st.sel = -1; }
  else st.pts.push(ll);
  render();
  return true;
}
function startDrag(e) {
  if (!st || st.step !== 'draw') return;
  if (e.type === 'touchstart' && e.points.length !== 1) return;
  const f = e.features?.[0]; if (!f) return;
  e.preventDefault();
  drag = { i: f.properties.i, moved: false };
  map.getCanvas().style.cursor = 'grabbing';
  const move = ev => { drag.moved = true; st.pts[drag.i] = [ev.lngLat.lng, ev.lngLat.lat]; st.sel = drag.i; render(); };
  const up = () => {
    map.off('mousemove', move); map.off('touchmove', move); map.getCanvas().style.cursor = '';
    if (drag.moved) { justDragged = true; setTimeout(() => justDragged = false, 400); }
    drag = null;
  };
  map.on('mousemove', move); map.on('touchmove', move);
  map.once(e.type === 'touchstart' ? 'touchend' : 'mouseup', up);
}

/* ---------- open / close ---------- */
let prevSat = false;
function open(existing, suggest = false, forLake = false) {
  o.needUser(suggest ? 'Sign in to suggest a change' : 'Sign in to mark up lakes', () => {
    markup.closePop();
    if (!st) {
      prevSat = o.getSatellite();
      o.setSatellite(true, false);
      o.collapse(true, false);
      document.body.classList.add('editing');
    }
    st = { step: 'pick', pts: [], sel: -1, kind: null, lake: null, suggest, picked: lake };
    if (!suggest) getSuggestions().then(() => { if (st?.step === 'pick') drawSheet(); });
    sheet.hidden = false;
    if (existing) {
      startDraw(existing.kind, existing);
    } else {
      drawPick();
      // Bring the lake into view. Big lakes stay zoomed out; the first tap zooms in on the spot.
      if (lake?.bbox) {
        const b = lake.bbox, c = map.getCenter(), inLake = c.lng > b[0] && c.lng < b[2] && c.lat > b[1] && c.lat < b[3];
        // The toolbar covers the top of the map, so the lake goes in the part below it.
        const H = map.getContainer().clientHeight, side = besideMap(), top = side ? 24 : Math.min(H * 0.6, sheet.offsetTop + sheet.offsetHeight + 16);
        if (forLake || !inLake) map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: { top, bottom: 40, left: side || 30, right: side ? 150 : innerWidth > 760 ? 110 : 130 }, maxZoom: 15, duration: 900 });
      }
    }
    render(); syncButton();
    o.onOpen?.();
  });
}
/* Closing with something drawn throws it away, so the first try says so and the second one does it.
   (A GPS recording is kept on the phone, so it never asks.) */
let sureUntil = 0;
export function tryClose() {
  const drawn = st && st.step !== 'rec' && !st.editing && st.pts.length > 0;
  if (drawn && Date.now() > sureUntil) {
    sureUntil = Date.now() + 5000;
    o.toast('This isn’t saved yet. Close again to throw it away.', 5000);
    return;
  }
  sureUntil = 0;
  close();
}
export function close() {
  if (!st) return;
  if (st.step === 'rec' && rec?.pts.length > 1) o.toast('Your recording is kept on this phone. Open Mark up to finish it.', 4500);
  stopRec();
  st = null; render();
  if (shownLake?.id && shownLake.id !== lake?.id) o.select?.(shownLake.id); else o.highlight?.(lake?.id || null);
  shownLake = null;
  sheet.hidden = true;
  o.setSatellite(prevSat, false);
  document.body.classList.remove('editing');
  syncButton();
  o.unfold?.();
  o.onClose?.();
}
export const active = () => !!st;

/* Pencil in the map buttons: always there (hidden while the markup tools are open). With no lake
   selected, the tools pick the lake in the middle of the screen. */
let fab;
function syncButton() {
  if (!fab) return;
  fab.hidden = !!st;
  const t = lake ? 'Mark up ' + (lake.name || 'this lake') : 'Mark up a lake';
  fab.setAttribute('aria-label', t); fab.title = t;
}
export function setLake(l) { lake = l || null; syncButton(); }
export function openForLake(l) { if (l) lake = l; open(null, false, true); }

/* ---------- owner actions on a markup popup ---------- */
export function ownerActions(m, box) {
  getSuggestions().then(list => {
    const mine = list.filter(s => s.markup_id === m.id);
    if (mine.length && box.isConnected) box.append(suggestionBox(m, mine));
  });
  const row = el('div', 'mkacts');
  const still = el('button', 'btn sm primary', m.kind === 'hazard' ? 'Still there' : 'Still good'); still.type = 'button';
  still.title = 'Mark it as checked today';
  still.onclick = async () => {
    still.disabled = true;
    const n = await reconfirm([m.id]);
    still.disabled = false;
    if (!n) { o.toast('Couldn’t mark it checked. Try again in a minute.'); return; }
    o.toast('Marked as checked today.'); markup.reload();
  };
  const edit = el('button', 'btn sm', 'Edit'); edit.type = 'button'; edit.onclick = () => open(m);
  row.append(still, edit);
  if (CLOSABLE.has(m.kind)) {
    const closed = m.status === 'closed';
    const cb = el('button', 'btn sm', closed ? 'Reopen' : 'Close'); cb.type = 'button';
    cb.onclick = async () => {
      if (closed) return setStatus(m, 'open', null);
      const f = el('form', 'mkclose');
      const inp = el('input'); inp.placeholder = 'Why? e.g. ridge opened up'; inp.maxLength = 120;
      const go = el('button', 'btn sm primary', 'Close it'); go.type = 'submit';
      f.append(inp, go); f.onsubmit = ev => { ev.preventDefault(); setStatus(m, 'closed', inp.value.trim() || null); };
      row.after(f); cb.disabled = true; inp.focus();
    };
    row.append(cb);
  }
  const del = el('button', 'btn sm danger', 'Delete'); del.type = 'button';
  del.onclick = async () => {
    if (!del.dataset.sure) { del.dataset.sure = '1'; del.textContent = 'Tap again to delete'; return; }
    const { error } = await supabase.from('markups').delete().eq('id', m.id);
    if (error) { o.toast('Couldn’t delete it: ' + error.message); return; }
    markup.closePop(); o.toast('Deleted.'); markup.reload();
  };
  row.append(del);
  box.append(row);
  // Private markup: send a link to friends, and stop an earlier link.
  if (m.visibility === 'private' && o.sendPrivate) {
    const srow = el('div', 'mkacts');
    const send = el('button', 'btn sm', 'Send to friends'); send.type = 'button';
    send.title = 'Send a private link that shows your private markup on this lake';
    send.onclick = () => o.sendPrivate(m.lake_id);
    srow.append(send); box.append(srow);
    supabase.from('markup_shares').select('token').eq('lake_id', m.lake_id).maybeSingle().then(({ data }) => {
      if (!data || !srow.isConnected) return;
      const stop = el('button', 'link', 'Stop sharing'); stop.type = 'button';
      stop.title = 'Turn off the link you sent, so friends no longer see your private markup here';
      stop.onclick = async () => {
        const { error } = await supabase.from('markup_shares').delete().eq('token', data.token);
        if (error) { o.toast('Couldn’t stop sharing: ' + error.message); return; }
        stop.remove(); o.toast('Stopped. The link you sent no longer shows your private markup.', 4500);
      };
      srow.append(stop);
    });
  }
}
async function setStatus(m, status, reason) {
  const { error } = await supabase.from('markups').update({ status, closed_reason: reason }).eq('id', m.id);
  if (error) { o.toast('Couldn’t save that: ' + error.message); return; }
  o.toast(status === 'closed' ? 'Marked closed. People will see it crossed out.' : 'Reopened.'); markup.reload();
}

/* ---------- setup ---------- */
export function init(m, sb, options) {
  map = m; supabase = sb; o = options;
  sheet = $('#ed'); fab = $('#edFab');
  addLayers();
  // The title follows the lake in the middle of the screen until you place a first point.
  map.on('movestart', e => { if (st && e.originalEvent) st.picked = null; });
  map.on('moveend', () => checkOff());
  map.on('moveend', () => { if (st && (st.step === 'pick' || (st.step === 'draw' && !st.pts.length))) drawSheet(); else if (st?.step === 'draw') drawBar(); });
  new ResizeObserver(() => document.documentElement.style.setProperty('--edh', (sheet.hidden ? 0 : sheet.offsetHeight) + 'px')).observe(sheet);
  for (const t of ['mousedown', 'touchstart']) map.on(t, 'ed-vtx', startDrag);
  map.on('mouseenter', 'ed-vtx', () => { if (!drag) map.getCanvas().style.cursor = 'grab'; });
  map.on('mouseleave', 'ed-vtx', () => { if (!drag) map.getCanvas().style.cursor = ''; });
  map.on('mouseenter', 'ed-mid', () => map.getCanvas().style.cursor = 'copy');
  map.on('mouseleave', 'ed-mid', () => map.getCanvas().style.cursor = '');
  fab.onclick = () => open();
  document.addEventListener('keydown', e => {
    if (!st || e.target.closest('input,select,textarea')) return;
    if (e.key === 'Escape') { if (st.sel >= 0) { st.sel = -1; render(); } else tryClose(); }
    if ((e.key === 'Backspace' || e.key === 'Delete') && st.step === 'draw' && st.sel >= 0) { st.pts.splice(st.sel, 1); st.sel = -1; render(); }
    if (e.key === 'z' && (e.ctrlKey || e.metaKey) && st.step === 'draw') { st.pts.pop(); render(); }
  });
  syncButton();
}
// Markup on the map changed (saved, reloaded): the "Still good: all of mine" count may have too.
export function markupChanged() {
  if (st?.step === 'pick') drawSheet();
  if (!o.signedIn?.()) { adminP = null; sugg = null; suggToasted = false; }   // signed out: forget per-account state
  // Once per visit, let people know someone suggested a change to their markup.
  if (!suggToasted && o.signedIn?.()) {
    suggToasted = true;
    getSuggestions().then(list => { if (list.length) o.toast(list.length === 1 ? 'Someone suggested a change to your markup. Open Mark up to review it.' : `${list.length} suggested changes to your markup. Open Mark up to review them.`, 6000); });
  }
}
