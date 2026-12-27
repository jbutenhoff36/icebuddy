/* Lake markup: ice roads, trails, pressure ridges, bridges, hazards, areas and text labels.
   Step 1 shows what is in the database (or the built-in demo with ?demo=markup).
   Drawing and editing come in step 2. */
import maplibregl from 'maplibre-gl';

const DAY = 864e5;
export const FRESH_DAYS = 3;          // solid for 3 days after the last check, then grey and "old"
const MIN_ZOOM = 10;                  // markup loads and shows from here in
const FONT = ['NotoSansMedium'];      // glyphs are served from public/fonts

export const KINDS = {
  road:   { name: 'Plowed road' },
  trail:  { name: 'Snowmobile / ATV trail' },
  ridge:  { name: 'Pressure ridge / ice heave' },
  bridge: { name: 'Bridge / crossing' },
  hazard: { name: 'Hazard' },
  area:   { name: 'Area' },
  label:  { name: 'Label' },
  track:  { name: 'GPS track' },
};
export const PROBLEMS_MAKE_OLD = 3;   // this many "Problem here" since the last check greys it out early
export const HIDE_DAYS = 150;          // others stop seeing it after about 5 months unchecked
const VEHICLE = { walk: 'Walking only', atv: 'ATVs and sleds', car: 'Cars and light trucks', truck: 'Full-size trucks' };
// Hazards and ridges keep their color when old: an old warning is better than a faded one.
const KEEPS_COLOR = new Set(['hazard', 'ridge']);

let map, supabase, getUser, opts;
let items = [];                 // what is on the map now
let demo = false;
let pop = null, popAt = null;

const fc = f => ({ type: 'FeatureCollection', features: f });
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const days = t => Math.max(0, (Date.now() - t) / DAY);
const agoTxt = d => d < 1 / 24 ? 'just now' : d < 1 ? Math.round(d * 24) + ' h ago' : Math.round(d) === 1 ? 'yesterday' : Math.round(d) + ' days ago';

/* ---------- icons, drawn once on a canvas ---------- */
function icon(w, h, paint) {
  const r = 2, c = document.createElement('canvas'); c.width = w * r; c.height = h * r;
  const x = c.getContext('2d', { willReadFrequently: true }); x.scale(r, r); paint(x);
  return { img: x.getImageData(0, 0, w * r, h * r), pixelRatio: r };
}
function addIcons() {
  const add = (id, w, h, p) => { if (!map.hasImage(id)) { const { img, pixelRatio } = icon(w, h, p); map.addImage(id, img, { pixelRatio }); } };
  const tri = color => x => {
    x.beginPath(); x.moveTo(13, 2); x.lineTo(24.5, 22.5); x.lineTo(1.5, 22.5); x.closePath();
    x.fillStyle = color; x.strokeStyle = '#fff'; x.lineWidth = 2; x.lineJoin = 'round'; x.fill(); x.stroke();
    x.fillStyle = '#fff'; x.fillRect(12, 8.5, 2, 7.5); x.fillRect(12, 18, 2, 2);
  };
  add('mk-hazard', 26, 25, tri('#dc2626'));
  add('mk-hazard-old', 26, 25, tri('#9a6a6a'));
  const plank = color => x => {
    x.fillStyle = color; x.strokeStyle = '#fff'; x.lineWidth = 2;
    x.beginPath(); x.roundRect(1.5, 5, 25, 14, 3); x.fill(); x.stroke();
    x.strokeStyle = 'rgba(255,255,255,.75)'; x.lineWidth = 1.2;
    for (const px of [8, 14, 20]) { x.beginPath(); x.moveTo(px, 7); x.lineTo(px, 17); x.stroke(); }
  };
  add('mk-bridge', 28, 24, plank('#a16207'));
  add('mk-bridge-old', 28, 24, plank('#8a8f96'));
  // Zigzag for pressure ridges, repeated along the line.
  add('mk-ridge', 12, 10, x => {
    x.strokeStyle = '#fff'; x.lineWidth = 4; x.lineJoin = 'round';
    const zz = () => { x.beginPath(); x.moveTo(0, 7.5); x.lineTo(3, 2.5); x.lineTo(9, 7.5); x.lineTo(12, 2.5); x.stroke(); };
    zz(); x.strokeStyle = '#dc2626'; x.lineWidth = 2.2; zz();
  });
}

/* ---------- layers ---------- */
const OLD = ['==', ['get', 'old'], true];
const FRESH = ['!=', ['get', 'old'], true];
const OPEN = ['!=', ['get', 'closed'], true];
const kindIs = (...k) => ['in', ['get', 'kind'], ['literal', k]];
const geomIs = t => ['==', ['geometry-type'], t];
// Line widths by zoom. Official resort markup is drawn about 40% bolder so it stands out.
const OFFICIAL = ['==', ['get', 'official'], true];
const w = (a, b) => ['interpolate', ['linear'], ['zoom'], 10, ['case', OFFICIAL, a * 1.4, a], 15, ['case', OFFICIAL, b * 1.4, b]];
// Text stays small: readable up close, shrinking as you zoom out, gone below zoom 12.5.
const TEXT_SIZE = ['interpolate', ['linear'], ['zoom'], 12.5, 9, 13.5, 10.5, 14.5, 12.5, 15.5, 14];
const TEXT_OPACITY = ['interpolate', ['linear'], ['zoom'], 12.5, 0, 13, 1];
export const LAYERS = ['mk-area-fill', 'mk-area-line', 'mk-haz-fill', 'mk-haz-line', 'mk-track', 'mk-trail', 'mk-road-case', 'mk-road', 'mk-road-old',
  'mk-bridge-line', 'mk-ridge', 'mk-closed', 'mk-icons', 'mk-icons-line', 'mk-line-text', 'mk-text'];
const TAPPABLE = LAYERS.filter(l => l !== 'mk-road-case');

function addLayers(before) {
  map.addSource('mk', { type: 'geojson', data: fc([]) });
  const L = (spec) => map.addLayer({ source: 'mk', minzoom: MIN_ZOOM, ...spec }, before);
  L({ id: 'mk-area-fill', type: 'fill', filter: ['all', kindIs('area'), geomIs('Polygon')],
      paint: { 'fill-color': '#38bdf8', 'fill-opacity': ['case', OLD, 0.05, OFFICIAL, 0.18, 0.12] } });
  L({ id: 'mk-area-line', type: 'line', filter: ['all', kindIs('area'), geomIs('Polygon')],
      paint: { 'line-color': ['case', OLD, '#9ca3af', '#0ea5e9'], 'line-width': w(1, 2), 'line-dasharray': [3, 2] } });
  L({ id: 'mk-haz-fill', type: 'fill', filter: ['all', kindIs('hazard'), geomIs('Polygon')],
      paint: { 'fill-color': '#dc2626', 'fill-opacity': ['case', OLD, 0.14, 0.24] } });
  L({ id: 'mk-haz-line', type: 'line', filter: ['all', kindIs('hazard'), geomIs('Polygon')],
      paint: { 'line-color': '#dc2626', 'line-width': w(1.2, 2.5), 'line-dasharray': [2, 1.5], 'line-opacity': ['case', OLD, 0.6, 1] } });
  L({ id: 'mk-track', type: 'line', filter: kindIs('track'), layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['case', OLD, '#9ca3af', '#7c3aed'], 'line-width': w(1.2, 3), 'line-opacity': 0.9 } });
  L({ id: 'mk-trail', type: 'line', filter: ['all', kindIs('trail'), OPEN], layout: { 'line-cap': 'butt' },
      paint: { 'line-color': ['case', OLD, '#9ca3af', '#f97316'], 'line-width': w(1.5, 4), 'line-dasharray': [2, 1.4] } });
  L({ id: 'mk-road-case', type: 'line', filter: ['all', kindIs('road'), OPEN], layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['case', OLD, '#6b7280', '#0f3b57'], 'line-width': w(3, 10), 'line-opacity': ['case', OLD, 0.7, 1] } });
  L({ id: 'mk-road', type: 'line', filter: ['all', kindIs('road'), OPEN, FRESH], layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': w(1.4, 6) } });
  L({ id: 'mk-road-old', type: 'line', filter: ['all', kindIs('road'), OPEN, OLD], layout: { 'line-join': 'round' },
      paint: { 'line-color': '#e5e7eb', 'line-width': w(1.2, 5), 'line-dasharray': [2, 1.6] } });
  L({ id: 'mk-bridge-line', type: 'line', filter: ['all', kindIs('bridge'), geomIs('LineString'), OPEN], layout: { 'line-cap': 'round' },
      paint: { 'line-color': ['case', OLD, '#8a8f96', '#a16207'], 'line-width': w(4, 11) } });
  L({ id: 'mk-ridge', type: 'line', filter: kindIs('ridge'), layout: { 'line-join': 'round' },
      paint: { 'line-pattern': 'mk-ridge', 'line-width': w(5, 10), 'line-opacity': ['case', OLD, 0.75, 1] } });
  L({ id: 'mk-closed', type: 'line', filter: ['all', ['==', ['get', 'closed'], true], geomIs('LineString')],
      paint: { 'line-color': '#dc2626', 'line-width': w(1.5, 3.5), 'line-dasharray': [1, 1.5], 'line-opacity': 0.85 } });
  const ICON = { 'icon-image': ['concat', 'mk-', ['get', 'kind'], ['case', OLD, '-old', '']],
                 'icon-size': ['interpolate', ['linear'], ['zoom'], 10, ['case', kindIs('hazard'), 0.95, OFFICIAL, 0.68, 0.55], 15, ['case', OFFICIAL, 1.2, 1]],
                 'icon-rotation-alignment': 'viewport', 'icon-allow-overlap': true, 'icon-ignore-placement': true };
  L({ id: 'mk-icons', type: 'symbol', filter: ['all', geomIs('Point'), kindIs('hazard', 'bridge')],
      // A hazard stands above its spot, so a report pin on the same spot never hides it.
      layout: { ...ICON, 'icon-anchor': ['case', kindIs('hazard'), 'bottom', 'center'], 'icon-offset': ['case', kindIs('hazard'), ['literal', [0, -15]], ['literal', [0, 0]]] } });
  L({ id: 'mk-icons-line', type: 'symbol', filter: ['all', geomIs('LineString'), kindIs('bridge'), OPEN],
      layout: { ...ICON, 'symbol-placement': 'line-center' } });
  // Names along roads and trails.
  L({ id: 'mk-line-text', type: 'symbol', minzoom: 12.5, filter: ['all', geomIs('LineString'), ['has', 'name']],
      layout: { 'symbol-placement': 'line', 'text-field': ['concat', ['get', 'name'], ['case', ['get', 'closed'], ' (closed)', OLD, ' (old)', '']],
                'text-size': TEXT_SIZE, 'text-font': FONT, 'symbol-spacing': 320, 'text-max-angle': 35, 'text-padding': 4 },
      paint: { 'text-color': '#0f2533', 'text-halo-color': '#fff', 'text-halo-width': 1.6, 'text-opacity': TEXT_OPACITY } });
  // Labels, area names and hazard notes. Hazard and bridge notes sit beside their icon, clear of a report pin on the same spot.
  L({ id: 'mk-text', type: 'symbol', minzoom: 12.5, filter: ['all', ['!', geomIs('LineString')], ['has', 'name']],
      layout: { 'text-field': ['get', 'name'], 'text-size': ['interpolate', ['linear'], ['zoom'], 12.5, ['case', kindIs('hazard'), 12, 9], 13.5, ['case', kindIs('hazard'), 13, 10.5], 15.5, 14], 'text-font': FONT, 'text-max-width': 9,
                'symbol-sort-key': ['case', kindIs('hazard'), 0, 1],
                'text-offset': ['case', kindIs('hazard'), ['literal', [1.4, -2.2]], kindIs('bridge'), ['literal', [1.4, 0]], ['literal', [0, 0]]],
                'text-anchor': ['case', kindIs('hazard', 'bridge'), 'left', 'center'], 'text-padding': 3 },
      paint: { 'text-color': ['case', kindIs('hazard'), '#991b1b', '#0f2533'], 'text-halo-color': '#fff', 'text-halo-width': ['case', kindIs('hazard'), 2.4, 1.6],
               'text-opacity': ['interpolate', ['linear'], ['zoom'], 12.5, 0, 13, ['case', OLD, 0.7, 1]] } });
}

/* ---------- data ---------- */
// Old: not checked for 3 days, or several people said there's a problem since the last check.
const isOld = m => days(Date.parse(m.verified_at)) >= FRESH_DAYS || (m.problems || 0) >= PROBLEMS_MAKE_OLD;
function toFeature(m) {
  const props = { id: m.id, kind: m.kind, old: isOld(m) && !KEEPS_COLOR.has(m.kind), closed: m.status === 'closed', official: !!m.official };
  if (m.name) props.name = m.name;
  return { type: 'Feature', id: undefined, properties: props, geometry: m.geojson };
}
// The shape being drawn in the editor, shown in its real style (and the saved copy hidden while it's edited).
let draft = null, draftHide = null;
export function setDraft(f, hideId = null) {
  if (!f && !draft && !draftHide) return;
  draft = f; draftHide = hideId; show(false);
}
function show(notify = true) {
  const list = draftHide ? items.filter(m => m.id !== draftHide) : items;
  map.getSource('mk')?.setData(fc(draft ? [...list.map(toFeature), draft] : list.map(toFeature)));
  const key = document.getElementById('mkKey'); if (key) key.hidden = !items.length;
  if (notify) opts.onChange?.();
}
let loadT = 0, loadedBox = null, seq = 0;
let demoList = [];
async function load(force = false) {
  if (map.getZoom() < MIN_ZOOM - 0.5) return;
  const b = map.getBounds(), view = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
  if (!force && loadedBox && view[0] >= loadedBox[0] && view[1] >= loadedBox[1] && view[2] <= loadedBox[2] && view[3] <= loadedBox[3]) return;
  // Load a bit more than the screen so small pans don't reload.
  const dx = (view[2] - view[0]) * 0.5, dy = (view[3] - view[1]) * 0.5;
  const box = [view[0] - dx, view[1] - dy, view[2] + dx, view[3] + dy];
  const my = ++seq;
  const { data, error } = await supabase.rpc('markups_in', { w: box[0], s: box[1], e: box[2], n: box[3] });
  if (my !== seq) return;
  if (error) {
    // Before the database step is applied the function doesn't exist yet. Stay quiet.
    if (!/markups_in|schema cache|does not exist/i.test(error.message || '')) console.warn('markup', error);
    return;
  }
  // Private markup friends sent you by link (see addShare). Your own shows through markups_in already.
  let shared = [];
  const tokens = sharedTokens();
  if (tokens.length) {
    const r = await supabase.rpc('shared_markups', { tokens });
    if (my !== seq) return;
    if (!r.error) { const have = new Set(data.map(m => m.id)); shared = r.data.filter(m => !have.has(m.id)); }
  }
  // On the demo page, real markup (including what you just saved) shows alongside the made-up layout.
  loadedBox = box; items = demo ? [...demoList, ...data, ...shared] : [...data, ...shared]; show();
  if (popAt) { const m = items.find(x => x.id === popAt.id); m ? openPop(m, popAt.lngLat) : closePop(); }
}
export function reload() { loadedBox = null; hazards.clear(); load(true); }

/* ---------- private markup sent by link ----------
   A friend's link (?mk=<token>) is remembered on this device, so their private markup keeps showing
   (with their later changes) until they stop sharing or you remove it. */
const SHARES = 'icebuddy.mkshares', TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function sharedTokens() { try { return (JSON.parse(localStorage.getItem(SHARES) || '[]') || []).filter(t => TOKEN.test(t)).slice(-20); } catch { return []; } }
function saveTokens(list) { try { localStorage.setItem(SHARES, JSON.stringify(list.slice(-20))); } catch { } }
export const validToken = t => TOKEN.test(t || '');
/** Open a friend's link: returns what it holds ({n, by, bbox}), or null if it no longer works. */
export async function addShare(token) {
  if (!validToken(token)) return null;
  const { data, error } = await supabase.rpc('shared_markups', { tokens: [token] });
  if (error || !data?.length) return null;
  if (!data[0].mine) saveTokens([...sharedTokens().filter(t => t !== token), token]);
  let b = [180, 90, -180, -90];
  const walk = c => { if (typeof c[0] === 'number') b = [Math.min(b[0], c[0]), Math.min(b[1], c[1]), Math.max(b[2], c[0]), Math.max(b[3], c[1])]; else c.forEach(walk); };
  for (const m of data) walk(m.geojson.coordinates);
  reload();
  return { n: data.length, by: data[0].by_name, mine: data[0].mine, bbox: b };
}
function removeShare(token) { saveTokens(sharedTokens().filter(t => t !== token)); closePop(); reload(); }
/* Your own saved markup on a lake (for "Everything's the same today"). */
export const mineOn = lakeId => items.filter(m => m.mine && m.lake_id === lakeId && !String(m.id).startsWith('demo-'));

/* ---------- popup ---------- */
function whoLine(m) {
  if (m.official) return { cls: 'official', txt: `Official resort markup · ${m.by_name || 'Resort'}` };
  const by = m.mine ? 'You' : (m.by_name || 'An IceBuddy user');
  return m.by_trusted ? { cls: 'trusted', txt: `${by} · ✓ Trusted user` } : { cls: 'unverified', txt: `${by} · Unverified user` };
}
function openPop(m, lngLat) {
  closePop(false);
  popAt = { id: m.id, lngLat };
  const age = days(Date.parse(m.verified_at)), old = isOld(m);
  const box = el('div', 'mkpop glass');
  const x = el('button', 'x', '×'); x.setAttribute('aria-label', 'Close'); x.onclick = () => { closePop(); opts.onPopClose?.(); };
  const kind = el('div', 'k', KINDS[m.kind]?.name || m.kind);
  box.append(x, kind);
  if (m.name) box.append(el('div', 'n', m.name));
  if (m.status === 'closed') box.append(el('div', 'tag closed', 'Closed' + (m.closed_reason ? ': ' + m.closed_reason : '')));
  if (m.vehicle) box.append(el('div', 'l', VEHICLE[m.vehicle]));
  if (m.note) box.append(el('div', 'l', '“' + m.note + '”'));
  box.append(el('div', 'tag ' + (old ? 'old' : 'fresh'), (old ? 'Old · last checked ' : 'Checked ') + agoTxt(age)));
  if ((m.problems || 0) >= PROBLEMS_MAKE_OLD) box.append(el('div', 'tag closed', `${m.problems} people reported a problem. Treat it as old.`));
  const who = whoLine(m); box.append(el('div', 'who ' + who.cls, who.txt));
  if (m.goods || m.problems) {
    const bits = []; if (m.goods) bits.push(`${m.goods} said still ${m.kind === 'hazard' ? 'there' : 'good'}`); if (m.problems) bits.push(`${m.problems} reported a problem since`);
    box.append(el('div', 'l', bits.join(' · ')));
  }
  if (m.share_token && !m.mine) box.append(el('div', 'tag priv', 'Private markup sent to you by link'));
  else if (m.visibility === 'private') box.append(el('div', 'tag priv', 'Private: only you and friends you send a link to'));
  else if (m.mine && age >= HIDE_DAYS) box.append(el('div', 'tag priv', 'From last season, so only you see it now. Tap ' + (m.kind === 'hazard' ? 'Still there' : 'Still good') + ' to share it again.'));
  const fake = String(m.id).startsWith('demo-');
  if (fake) box.append(el('div', 'tag demo', 'Demo markup, not real'));
  box.append(el('p', 'warn', 'Drawn by people, not checked by IceBuddy. Ice changes fast. Check it yourself.'));
  if (m.mine && !fake && opts.ownerActions) opts.ownerActions(m, box);
  else if (!m.mine && opts.checkActions && m.visibility === 'public') opts.checkActions(m, box, fake);
  if (m.share_token && !m.mine) {
    const rm = el('button', 'link', 'Remove from my map'); rm.type = 'button';
    rm.title = 'Stop showing this person’s private markup on this device';
    rm.onclick = () => removeShare(m.share_token); box.append(rm);
  }
  if (!m.mine && !fake && opts.flag) {
    const f = el('button', 'link flaglink', 'Flag a problem'); f.type = 'button';
    f.onclick = () => opts.flag(m.id); box.append(f);
  }
  pop = new maplibregl.Marker({ element: box, anchor: 'bottom', offset: [0, -10] }).setLngLat(lngLat).addTo(map);
  box.addEventListener('click', e => e.stopPropagation());
}
export function closePop() { if (pop) { pop.remove(); pop = null; } popAt = null; if (previewing) { previewing = false; setDraft(null); } }
/* Show a suggested shape in place of the saved one while its popup is open. */
let previewing = false;
export function preview(f, hideId) { previewing = !!f; setDraft(f, f ? hideId : null); }
/* Open the popup for one of the loaded items (used to jump to a suggestion). */
export function openItem(id) {
  const m = items.find(x => x.id === id); if (!m) return false;
  const g = m.geojson, c = g.type === 'Point' ? g.coordinates : g.type === 'LineString' ? g.coordinates[Math.floor(g.coordinates.length / 2)] : g.coordinates[0][0];
  map.easeTo({ center: c, zoom: Math.max(map.getZoom(), 14), duration: 600 });
  map.once('moveend', () => openPop(m, { lng: c[0], lat: c[1] }));
  return true;
}

/* Hazards people marked on one lake, newest first, so its card can warn about them before anyone zooms in. */
const hazards = new Map();
export function hazardsOn(lakeId, [w, s, e, n]) {
  const c = hazards.get(lakeId);
  if (c && Date.now() - c.at < 3e5) return c.list;
  const list = Promise.resolve(supabase.rpc('markups_in', { w, s, e, n })).then(({ data, error }) => {
    if (error) { hazards.delete(lakeId); return []; }
    return data.filter(m => m.kind === 'hazard' && m.lake_id === lakeId).sort((a, b) => Date.parse(b.verified_at) - Date.parse(a.verified_at));
  }, () => { hazards.delete(lakeId); return []; });
  hazards.set(lakeId, { at: Date.now(), list });
  return list;
}
export const hazardAge = m => agoTxt(days(Date.parse(m.verified_at)));
/** Where a hazard is: its spot, or the start of its line or outline. */
export function hazardSpot(m) { const g = m.geojson; return g.type === 'Point' ? g.coordinates : g.type === 'LineString' ? g.coordinates[0] : g.coordinates[0][0]; }
/** Fly to one hazard and open it. */
export function openHazard(m) {
  const c = hazardSpot(m);
  map.easeTo({ center: c, zoom: Math.max(map.getZoom(), 14), duration: 900 });
  map.once('moveend', () => openPop(m, { lng: c[0], lat: c[1] }));
}

/* Called by the main map click handler. Returns true when it opened a markup popup. */
export function click(e) {
  if (!map.getSource('mk') || map.getZoom() < MIN_ZOOM) return false;
  const p = e.point, pad = 10;
  const hits = map.queryRenderedFeatures([[p.x - pad, p.y - pad], [p.x + pad, p.y + pad]], { layers: TAPPABLE.filter(l => map.getLayer(l)) });
  if (!hits.length) { closePop(); return false; }
  // Prefer points and lines over areas.
  const rank = f => f.geometry.type === 'Polygon' ? 1 : 0;
  hits.sort((a, b) => rank(a) - rank(b));
  const m = items.find(x => x.id === hits[0].properties.id);
  if (!m) return false;
  openPop(m, e.lngLat);
  return true;
}

/* While markup is on screen, the report color blend is lightened so roads read through it. */
export function onScreen() {
  if (!items.length || map.getZoom() < MIN_ZOOM) return false;
  const b = map.getBounds();
  return items.some(m => {
    const c = m.geojson.type === 'Point' ? m.geojson.coordinates : m.geojson.type === 'LineString' ? m.geojson.coordinates[0] : m.geojson.coordinates[0][0];
    return b.contains(c);
  });
}

/* ---------- demo (?demo=markup): a made-up layout on Mille Lacs so the look can be checked ---------- */
function demoItems() {
  const t = (d) => new Date(Date.now() - d * DAY).toISOString();
  const base = { visibility: 'public', status: 'open', official: false, mine: false, by_trusted: false, goods: 0, problems: 0, note: null, vehicle: null, closed_reason: null };
  const L = (kind, coords, more) => ({ ...base, id: 'demo-' + Math.random().toString(36).slice(2), kind, geojson: coords, verified_at: t(0.3), ...more });
  const line = c => ({ type: 'LineString', coordinates: c }), pt = c => ({ type: 'Point', coordinates: c }), poly = c => ({ type: 'Polygon', coordinates: [c] });
  return [
    L('road', line([[-93.672, 46.142], [-93.668, 46.152], [-93.662, 46.163], [-93.655, 46.175], [-93.648, 46.186]]), { name: 'Main Road', official: true, by_name: 'Sunset Bay Resort', vehicle: 'truck', goods: 4, note: 'Two lanes, plowed daily' }),
    L('road', line([[-93.662, 46.163], [-93.675, 46.170], [-93.690, 46.176]]), { name: 'West Spur', official: true, by_name: 'Sunset Bay Resort', vehicle: 'car' }),
    L('road', line([[-93.655, 46.175], [-93.640, 46.172], [-93.626, 46.171]]), { name: 'East Road', by_name: 'Dave', by_trusted: true, vehicle: 'car', verified_at: t(5) }),
    L('road', line([[-93.648, 46.186], [-93.645, 46.196], [-93.641, 46.205]]), { name: 'North Road', status: 'closed', closed_reason: 'ridge opened up', official: true, by_name: 'Sunset Bay Resort' }),
    L('trail', line([[-93.700, 46.150], [-93.690, 46.160], [-93.684, 46.172], [-93.672, 46.188], [-93.660, 46.200]]), { name: 'Sled Trail 7', by_name: 'Trailblazers Club', by_trusted: true, vehicle: 'atv' }),
    L('ridge', line([[-93.690, 46.181], [-93.676, 46.180], [-93.660, 46.181], [-93.646, 46.180], [-93.630, 46.182]]), { name: 'Pressure ridge', note: 'About 2 ft tall, cracking', by_name: 'Sunset Bay Resort', official: true, verified_at: t(4) }),
    L('bridge', line([[-93.6515, 46.1795], [-93.6497, 46.1815]]), { name: 'Bridge', official: true, by_name: 'Sunset Bay Resort', vehicle: 'car' }),
    L('hazard', pt([-93.635, 46.160]), { name: 'Open water', note: 'Spring hole, stay 100 yards away', by_name: 'Kim' }),
    L('hazard', poly([[-93.700, 46.193], [-93.692, 46.196], [-93.688, 46.190], [-93.696, 46.187], [-93.700, 46.193]]), { name: 'Thin ice by the inlet', by_name: 'Sunset Bay Resort', official: true }),
    L('area', poly([[-93.664, 46.180], [-93.652, 46.183], [-93.648, 46.190], [-93.660, 46.193], [-93.668, 46.187], [-93.664, 46.180]]), { name: 'Fish house village', by_name: 'Sunset Bay Resort', official: true }),
    L('label', pt([-93.628, 46.190]), { name: 'Walleye Flats', by_name: 'Dave', by_trusted: true }),
    L('label', pt([-93.682, 46.148]), { name: 'Resort access', by_name: 'Sunset Bay Resort', official: true }),
  ];
}

/* ---------- setup ---------- */
export function init(m, sb, userFn, options = {}) {
  map = m; supabase = sb; getUser = userFn; opts = options;
  demo = new URLSearchParams(location.search).get('demo') === 'markup';
  if (!map.getStyle().glyphs) map.setGlyphs(location.origin + import.meta.env.BASE_URL + 'fonts/{fontstack}/{range}.pbf');
  addIcons();
  // Under the "me" dot, above the lakes.
  addLayers(map.getLayer('me-acc') ? 'me-acc' : undefined);
  if (demo) {
    items = demoList = demoItems(); show();
    if (!options.skipDemoFly) map.jumpTo({ center: [-93.662, 46.172], zoom: 13.2 });
  }
  let t; map.on('moveend', () => { clearTimeout(t); t = setTimeout(() => load(), 250); });
  load();
  supabase.auth.onAuthStateChange(() => reload());
}
export const isDemo = () => demo;
