/* Lake markup editor (step 2): draw and edit roads, trails, ridges, bridges, hazards, areas and labels by hand.
   Opened from "Mark up this lake" on the lake card or the floating Mark up button. */
import * as markup from './markup.js';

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
  { kind: 'hazard', label: 'Hazard', shape: 'point', hint: 'Tap the hazard. Switch to Area to outline a bigger spot.' },
  { kind: 'area', label: 'Area', shape: 'poly', hint: 'Tap around the edge of the area. Fish house villages, parking, and so on.' },
  { kind: 'label', label: 'Text label', short: 'Label', shape: 'point', hint: 'Tap where the name should go.' },
];
const TOOL = Object.fromEntries(TOOLS.map(t => [t.kind, t]));
const HAS_VEHICLE = new Set(['road', 'trail', 'bridge']);
const CLOSABLE = new Set(['road', 'trail', 'bridge']);
const SWATCH = { road: 'road', trail: 'trail', ridge: 'ridge', bridge: 'bridge', hazard: 'haz', area: 'area', label: 'label' };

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
function meters(a, b) {
  const R = 6371008, t = Math.PI / 180, dLat = (b[1] - a[1]) * t, dLon = (b[0] - a[0]) * t;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * t) * Math.cos(b[1] * t) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function lengthTxt() {
  if (st.shape !== 'line' || st.pts.length < 2) return '';
  let m = 0; for (let i = 1; i < st.pts.length; i++) m += meters(st.pts[i - 1], st.pts[i]);
  const mi = m / 1609.344;
  return mi >= 0.1 ? mi.toFixed(mi < 10 ? 2 : 1) + ' mi' : Math.round(m * 3.28084) + ' ft';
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
  map.addLayer({ id: 'ed-vtx', type: 'circle', source: 'ed', filter: ['==', ['get', 'r'], 'vtx'],
    paint: { 'circle-radius': ['case', ['get', 'sel'], 10, 8], 'circle-color': ['case', ['get', 'sel'], accent, '#fff'],
             'circle-stroke-color': accent, 'circle-stroke-width': 3 } });
}
function render() {
  if (!st) { map.getSource('ed')?.setData(fc([])); return; }
  const f = [], g = draftGeom(), p = st.pts;
  if (g && g.type !== 'Point') f.push({ type: 'Feature', properties: { r: 'shape' }, geometry: g });
  // Half-way handles: tap one to add a point there.
  if (st.shape !== 'point' && !(st.kind === 'bridge' && p.length < 2)) {
    const n = st.shape === 'poly' && p.length >= 3 ? p.length : p.length - 1;
    for (let i = 0; i < n; i++) {
      const a = p[i], b = p[(i + 1) % p.length];
      f.push({ type: 'Feature', properties: { r: 'mid', i }, geometry: { type: 'Point', coordinates: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] } });
    }
  }
  p.forEach((c, i) => f.push({ type: 'Feature', properties: { r: 'vtx', i, sel: i === st.sel }, geometry: { type: 'Point', coordinates: c } }));
  map.getSource('ed').setData(fc(f));
  drawBar();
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
  const x = el('button', 'x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Stop marking up'); x.onclick = () => close();
  h.append(t, x); return h;
}
function drawPick() { st.step = 'pick'; st.kind = null; st.pts = []; st.sel = -1; st.lake = null; drawSheet(); }
function kindChips() {
  const g = el('div', 'ed-kinds'); g.setAttribute('role', 'group'); g.setAttribute('aria-label', 'What to add');
  for (const t of TOOLS) {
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
  if (!keep) { st.lake = null; st.lakes = null; }
  if (existing) st.lake = o.lakeInfo ? o.lakeInfo(existing.lake_id, {}) : null;
  if (existing) Object.assign(st, fromGeojson(existing.geojson));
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
    return;
  }
  const t = TOOL[st.kind];
  const len = lengthTxt();
  if (st.editing) sheet.replaceChildren(sheetHead('Edit ' + t.label.toLowerCase(), lakeName(L) + (len ? ' · ' + len : '')));
  else sheet.replaceChildren(sheetHead('Mark up ' + lakesTitle(L), t.label + (len ? ' · ' + len : '')), kindChips());
  const hint = st.kind === 'hazard' && st.shape === 'poly' ? 'Tap around the edge of the hazard. Drag a point to move it.' : t.hint;
  const far = map.getZoom() < 12.5 && !st.pts.length;
  sheet.append(el('p', 'ed-hint', far ? 'Tap the spot on the lake where you want to start. The map will zoom in.'
    : st.pts.length && st.shape !== 'point' ? 'Tap a hollow dot to add a point between two others. Tap a point to select it.' : hint));
  const row = el('div', 'ed-row');
  if (st.kind === 'hazard' && !st.editing) {
    const seg = el('div', 'seg'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Hazard shape');
    for (const [v, txt] of [['point', 'Spot'], ['poly', 'Area']]) {
      const b = el('button', null, txt); b.type = 'button'; b.setAttribute('aria-pressed', String(st.shape === v));
      b.onclick = () => { st.shape = v; st.pts = v === 'point' ? st.pts.slice(0, 1) : st.pts; st.sel = -1; store.set('hazShape', v); render(); };
      seg.append(b);
    }
    row.append(seg);
  }
  if (st.sel >= 0) row.append(btn('Delete point', '', () => { st.pts.splice(st.sel, 1); st.sel = -1; render(); }));
  else if (st.pts.length && st.shape !== 'point') row.append(btn('Undo', '', () => { st.pts.pop(); render(); }));
  row.append(el('span', 'grow'));
  if (st.editing) row.append(btn('Cancel', '', () => close()));
  else if (st.pts.length) row.append(btn('Start over', '', () => { st.pts = []; st.sel = -1; st.lake = null; st.lakes = null; render(); }));
  const done = btn(st.editing ? 'Next' : 'Next', 'primary', () => details());
  done.disabled = !draftGeom();
  row.append(done);
  sheet.append(row);
}
function details() {
  const g = draftGeom(); if (!g) return;
  st.step = 'form'; st.sel = -1; render();
  const t = TOOL[st.kind], m = st.editing;
  const len = lengthTxt();
  sheet.replaceChildren(sheetHead((m ? 'Edit ' : 'Save ') + t.label.toLowerCase(), 'On ' + lakesTitle(curLake()) + (len ? ' · ' + len : '')));
  const f = el('form', 'ed-form');
  const field = (label, input) => { const l = el('label', 'fl'); l.append(el('span', null, label), input); return l; };
  const name = el('input'); name.maxLength = 60; name.value = m?.name || '';
  name.placeholder = { road: 'Main Road', trail: 'Trail 7', ridge: 'Big ridge', bridge: 'North bridge', hazard: 'Open water', area: 'Fish house village', label: 'Walleye Flats' }[st.kind];
  f.append(field(st.kind === 'label' ? 'Text to show' : 'Name (optional)', name));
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
  // New markup starts private; people choose Public themselves.
  let vis = m?.visibility || 'private';
  const seg = el('div', 'seg ed-vis'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Who can see it');
  const visTxt = el('p', 'ed-note');
  const setVis = v => { vis = v; seg.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === v)));
    visTxt.textContent = v === 'public' ? 'Everyone can see it. Only you can change it.' : 'Only you can see it. Switch to Public to share it.'; };
  for (const [v, txt] of [['private', 'Private'], ['public', 'Public']]) { const b = el('button', null, txt); b.type = 'button'; b.dataset.v = v; b.onclick = () => setVis(v); seg.append(b); }
  setVis(vis);
  const vl = el('div', 'fl'); vl.append(el('span', null, 'Who can see it'), seg); f.append(vl, visTxt);
  const msg = el('p', 'ed-msg'); msg.setAttribute('role', 'status');
  const row = el('div', 'ed-row');
  row.append(btn('Back', '', () => { st.step = 'draw'; render(); }), el('span', 'grow'));
  const save = el('button', 'btn primary', m ? 'Save changes' : 'Save'); save.type = 'submit'; row.append(save);
  f.append(msg, row);
  f.onsubmit = async e => {
    e.preventDefault();
    if (st.kind === 'label' && !name.value.trim()) { msg.textContent = 'Type the text for the label.'; name.focus(); return; }
    save.disabled = true; msg.textContent = 'Saving…';
    const row = { kind: st.kind, geom: ewkt(g), name: name.value.trim() || null, note: note.value.trim() || null,
                  vehicle: veh?.value || null, visibility: vis };
    const q = m ? supabase.from('markups').update(row).eq('id', m.id) : supabase.from('markups').insert(row);
    const { error } = await q;
    save.disabled = false;
    if (error) { msg.textContent = friendly(error); return; }
    o.toast(m ? 'Saved your changes.' : `${TOOL[st.kind].label} saved${vis === 'private' ? ' (only you can see it)' : ''}.`);
    markup.reload();
    if (m) close(); else { const k = st.kind; st.step = 'pick'; startDraw(k); }
  };
  sheet.append(f);
  if (st.kind === 'label' || !m) setTimeout(() => name.focus({ preventScroll: true }), 50);
}
function friendly(e) {
  const t = e.message || '';
  if (/has to be on a lake/i.test(t)) return 'That’s not on a lake. Keep the points on the ice.';
  if (/crosses itself/i.test(t)) return 'That outline crosses itself. Go back and move a point.';
  if (/JWT|auth|permission|row-level/i.test(t)) return 'You need to be signed in to save. Sign in and try again.';
  return 'Couldn’t save: ' + t;
}

/* ---------- map input ---------- */
let drag = null, justDragged = false;
function hit(e, layer, pad = 12) {
  if (!map.getLayer(layer)) return null;
  const p = e.point;
  return map.queryRenderedFeatures([[p.x - pad, p.y - pad], [p.x + pad, p.y + pad]], { layers: [layer] })[0] || null;
}
export function click(e) {
  if (!st) return false;
  if (justDragged) { justDragged = false; return true; }
  if (st.step !== 'draw') return true;
  const ll = [e.lngLat.lng, e.lngLat.lat];
  // Too far out to place things accurately: zoom in on that spot first.
  if (map.getZoom() < 12.5) {
    map.easeTo({ center: e.lngLat, zoom: 14, duration: 700 });
    o.toast('Zoomed in so you can place it exactly. Now tap again.');
    return true;
  }
  const v = hit(e, 'ed-vtx');
  if (v) { const i = v.properties.i; st.sel = st.sel === i ? -1 : i; render(); return true; }
  const mid = hit(e, 'ed-mid', 10);
  if (mid) { st.pts.splice(mid.properties.i + 1, 0, ll); st.sel = -1; render(); return true; }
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
function open(existing) {
  o.needUser('Sign in to mark up lakes', () => {
    markup.closePop();
    if (!st) {
      prevSat = o.getSatellite();
      o.setSatellite(true, false);
      o.collapse(true, false);
      document.body.classList.add('editing');
    }
    st = { step: 'pick', pts: [], sel: -1, kind: null, lake: null };
    sheet.hidden = false;
    if (existing) {
      startDraw(existing.kind, existing);
    } else {
      drawPick();
      // Bring the lake into view. Big lakes stay zoomed out; the first tap zooms in on the spot.
      if (lake?.bbox) {
        const b = lake.bbox, c = map.getCenter(), inLake = c.lng > b[0] && c.lng < b[2] && c.lat > b[1] && c.lat < b[3];
        if (!inLake) map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: { top: 60, bottom: 260, left: 30, right: 70 }, maxZoom: 15, duration: 900 });
      }
    }
    render(); syncButton();
  });
}
export function close() {
  if (!st) return;
  st = null; render();
  if (shownLake?.id && shownLake.id !== lake?.id) o.select?.(shownLake.id); else o.highlight?.(lake?.id || null);
  shownLake = null;
  sheet.hidden = true;
  o.setSatellite(prevSat, false);
  document.body.classList.remove('editing');
  syncButton();
}
export const active = () => !!st;

/* Floating button: shows whenever a lake is selected. */
let fab;
function syncButton() {
  if (!fab) return;
  fab.hidden = !lake || !!st;
  if (lake) fab.querySelector('span').textContent = 'Mark up ' + (lake.name ? lake.name : 'this lake');
}
export function setLake(l) { lake = l || null; syncButton(); }
export function openForLake(l) { if (l) lake = l; open(); }

/* ---------- owner actions on a markup popup ---------- */
export function ownerActions(m, box) {
  const row = el('div', 'mkacts');
  const still = el('button', 'btn sm primary', 'Still good'); still.type = 'button';
  still.title = 'Mark it as checked today';
  still.onclick = async () => {
    still.disabled = true;
    // The server never lets a check date go into the future, so allow for a phone clock that runs fast.
    const { data, error } = await supabase.from('markups').update({ verified_at: new Date(Date.now() - 60e3).toISOString() }).eq('id', m.id).select('verified_at');
    still.disabled = false;
    if (error || !data?.length) { o.toast('Couldn’t mark it checked. Try again in a minute.'); return; }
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
    if (e.key === 'Escape') { if (st.sel >= 0) { st.sel = -1; render(); } else close(); }
    if ((e.key === 'Backspace' || e.key === 'Delete') && st.step === 'draw' && st.sel >= 0) { st.pts.splice(st.sel, 1); st.sel = -1; render(); }
    if (e.key === 'z' && (e.ctrlKey || e.metaKey) && st.step === 'draw') { st.pts.pop(); render(); }
  });
  syncButton();
}
