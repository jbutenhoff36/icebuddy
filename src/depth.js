/* Lake depth charts: Minnesota DNR contour lines (plus Ontario MNR and NOAA lines on border lakes and Lake Superior), off until the person turns them on.
   Tiles come from data/mn/contours.pmtiles (built by pipeline/build_contours.py) and only load
   while the layer is on and the map is zoomed in to a lake. */
import './depth.css';

const FONT = ['NotoSansMedium'];
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const store = {
  get: k => { try { return localStorage.getItem('icebuddy.' + k); } catch (e) { return null; } },
  set: (k, v) => { try { localStorage.setItem('icebuddy.' + k, v); } catch (e) {} },
};

let map, opts = {}, on = false, charted = null, btn;
const MINZ = 9;      // charts appear from here; until ALLZ only the 10, 20, 30 ft lines, so big lakes read at a glance
const ALLZ = 10.5;
const SAFETY = 'Depth charts show old government surveys of water depth, not ice. Not for navigation.';

function colors() {
  const sat = opts.getSatellite ? opts.getSatellite() : false;
  return { line: sat ? '#ffffff' : css('--ink'), text: sat ? '#ffffff' : css('--ink'), halo: sat ? 'rgba(0,0,0,.75)' : css('--panel-solid') };
}

function addLayers(before) {
  const c = colors();
  map.addSource('depth', { type: 'vector', url: 'pmtiles://' + new URL(opts.base + 'contours.pmtiles', location.href).href,
    attribution: 'Depth contours: Minnesota DNR, Ontario MNR, NOAA NCEI' });
  const vis = on ? 'visible' : 'none';
  map.addLayer({ id: 'depth-lines', type: 'line', source: 'depth', 'source-layer': 'contours', minzoom: MINZ,
    filter: ['any', ['==', ['get', 'major'], 1], ['>=', ['zoom'], ALLZ]],
    layout: { visibility: vis, 'line-join': 'round' },
    paint: {
      'line-color': c.line,
      'line-opacity': ['interpolate', ['linear'], ['zoom'], MINZ, 0, MINZ + 0.5, ['case', ['==', ['get', 'major'], 1], 0.62, 0.34]],
      'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.7, 11, ['case', ['==', ['get', 'major'], 1], 0.9, 0.5], 15, ['case', ['==', ['get', 'major'], 1], 1.8, 1]],
    } }, before);
  map.addLayer({ id: 'depth-labels', type: 'symbol', source: 'depth', 'source-layer': 'contours', minzoom: 12,
    // 10, 20, 30 ft lines get a label from zoom 12; every line is labeled once you are close in.
    filter: ['any', ['==', ['get', 'major'], 1], ['>=', ['zoom'], 14]],
    layout: { visibility: vis, 'symbol-placement': 'line', 'text-field': ['concat', ['to-string', ['get', 'ft']], ' ft'],
      'text-font': FONT, 'text-size': ['interpolate', ['linear'], ['zoom'], 12, 10, 15, 12.5], 'symbol-spacing': 260,
      'text-max-angle': 30, 'text-padding': 6, 'text-keep-upright': true },
    paint: { 'text-color': c.text, 'text-halo-color': c.halo, 'text-halo-width': 1.6 } }, before);
}

function credit(show) {
  const a = document.getElementById('attr');
  if (!a) return;
  let s = a.querySelector('.depthcredit');
  if (show && !s) { s = document.createElement('span'); s.className = 'depthcredit'; s.textContent = 'Depth: MN DNR, Ontario, NOAA; reference only · '; a.prepend(s); }
  if (!show && s) s.remove();
}

export function set(next, save = true) {
  on = !!next;
  if (save) store.set('depth', on ? 'on' : 'off');
  if (btn) { btn.setAttribute('aria-pressed', String(on)); btn.setAttribute('aria-label', on ? 'Hide lake depth charts' : 'Show lake depth charts'); }
  credit(on);
  if (!map || !map.getLayer('depth-lines')) return;
  for (const id of ['depth-lines', 'depth-labels']) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  if (on && save) {
    const z = map.getZoom();
    opts.toast(z < MINZ ? 'Depth charts on. Zoom in to a lake to see them. ' + SAFETY : SAFETY, z < MINZ ? 5000 : 4000);
  }
}
export const isOn = () => on;

/* Colors follow the light/dark theme and the satellite switch. */
export function restyle() {
  if (!map || !map.getLayer('depth-lines')) return;
  const c = colors();
  map.setPaintProperty('depth-lines', 'line-color', c.line);
  map.setPaintProperty('depth-labels', 'text-color', c.text);
  map.setPaintProperty('depth-labels', 'text-halo-color', c.halo);
}

/* For the lake panel: the year the DNR surveyed this lake, true if charted but undated, a short source
   description for other charts ("NOAA lake-bottom data"), or null. */
export function chartFor(id) {
  if (!charted) return undefined;          // list not loaded yet
  if (!(id in charted)) return null;
  return charted[id] || true;
}

export function init(m, options) {
  map = m; opts = options;
  if (!map.getStyle().glyphs) map.setGlyphs(location.origin + import.meta.env.BASE_URL + 'fonts/{fontstack}/{range}.pbf');
  addLayers(options.before);
  btn = document.getElementById('depthBtn');
  if (btn) btn.addEventListener('click', () => set(!on));
  set(store.get('depth') === 'on', false);
  fetch(options.base + 'depth_lakes.json').then(r => r.ok ? r.json() : null).then(d => { charted = d; options.onCharted && options.onCharted(); }).catch(() => {});
}

/* The ice-color blend is a canvas over the map, so it hides the contour lines on lakes with reports.
   main.js calls this after painting the blend: it redraws the visible contour lines of those lakes on
   the canvas, on top of the colors. Labels stay in the map and read through the lighter blend. */
export function drawOver(ctx, lakeIds) {
  if (!on || !map || !lakeIds.size || !map.getLayer('depth-lines')) return;
  const z = map.getZoom();
  if (z < MINZ) return;
  const fade = Math.min(1, (z - MINZ) / 0.5);
  const k = Math.max(0, Math.min(1, (z - 11) / 4));
  const width = major => (major ? 1.1 + 0.9 * k : 0.6 + 0.5 * k) * (z < 11 ? 0.85 : 1);
  const feats = map.queryRenderedFeatures({ layers: ['depth-lines'] });
  if (!feats.length) return;
  const c = colors();
  ctx.save();
  ctx.strokeStyle = c.line; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  for (const major of [0, 1]) {
    ctx.globalAlpha = fade * (major ? 0.9 : 0.6);
    ctx.lineWidth = width(major);
    ctx.beginPath();
    for (const f of feats) {
      const p = f.properties;
      if ((p.major ? 1 : 0) !== major || !lakeIds.has(p.lake)) continue;
      const g = f.geometry;
      const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
      for (const line of lines) line.forEach((pt, i) => { const s = map.project(pt); i ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y); });
    }
    ctx.stroke();
  }
  ctx.restore();
}
/* How much to lighten the ice-color blend so depth labels show through it. */
export const blendFactor = () => (on && map && map.getZoom() >= MINZ ? 0.55 : 1);
