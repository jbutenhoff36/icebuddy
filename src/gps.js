/* GPS tracks for lake markup: record with the screen on, or import a GPX / KML file
   from another app (Strava, OsmAnd, Open GPX Tracker, Gaia and so on). */

const KEY = 'icebuddy.gpsRec';
const MAX_ACC = 25;        // ignore fixes worse than this many meters
const MIN_STEP = 5;        // don't add a point until you've moved this far (meters)

export function meters(a, b) {
  const R = 6371008, t = Math.PI / 180, dLat = (b[1] - a[1]) * t, dLon = (b[0] - a[0]) * t;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * t) * Math.cos(b[1] * t) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
export const lineMeters = p => { let m = 0; for (let i = 1; i < p.length; i++) m += meters(p[i - 1], p[i]); return m; };

/* Douglas-Peucker in local meters. Keeps the shape, drops the jitter. */
function simplifyTol(pts, tol) {
  if (pts.length < 3) return pts.slice();
  const lat0 = pts[0][1] * Math.PI / 180, kx = 111320 * Math.cos(lat0), ky = 110540;
  const P = pts.map(p => [p[0] * kx, p[1] * ky]);
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let far = -1, dmax = 0;
    const [ax, ay] = P[a], [bx, by] = P[b], dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = P[i];
      let t = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0; t = Math.max(0, Math.min(1, t));
      const ex = ax + t * dx - px, ey = ay + t * dy - py, d = ex * ex + ey * ey;
      if (d > dmax) { dmax = d; far = i; }
    }
    if (far > 0 && dmax > tol * tol) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
// Simplify to about 3 m, and loosen until it fits comfortably under the server's 5000-point limit.
export function simplify(pts, maxPts = 1500) {
  let tol = 3, out = simplifyTol(pts, tol);
  while (out.length > maxPts && tol < 200) { tol *= 1.6; out = simplifyTol(pts, tol); }
  return out;
}
// Lines cross themselves when you drive back the same way. The server only rejects truly broken
// shapes, so just drop repeated points that would make a zero-length segment.
export function clean(pts) {
  const out = [];
  for (const p of pts) if (!out.length || meters(out[out.length - 1], p) > 0.5) out.push([+p[0].toFixed(6), +p[1].toFixed(6)]);
  return out;
}

/* ---------- recording ---------- */
export function saved() {
  try { const r = JSON.parse(localStorage.getItem(KEY) || 'null'); return r && r.pts?.length > 1 ? r : null; } catch { return null; }
}
export function forget() { try { localStorage.removeItem(KEY); } catch { } }

export class Recorder {
  constructor(onUpdate, resume) {
    this.onUpdate = onUpdate;
    this.pts = resume?.pts || [];
    this.started = resume?.started || Date.now();
    this.acc = null; this.paused = false; this.watch = null; this.lock = null; this.error = null; this.lastFix = 0;
    this.vis = () => { if (document.visibilityState === 'visible' && this.watch != null) this.wake(); };
  }
  start() {
    if (!('geolocation' in navigator)) { this.error = 'This device has no GPS.'; this.onUpdate(this); return false; }
    this.watch = navigator.geolocation.watchPosition(p => this.fix(p), e => {
      this.error = e.code === 1 ? 'Location is turned off for IceBuddy. Turn it on in your browser or phone settings.' : 'Waiting for GPS…';
      this.onUpdate(this);
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
    this.wake();
    document.addEventListener('visibilitychange', this.vis);
    return true;
  }
  async wake() { try { this.lock = await navigator.wakeLock?.request('screen'); } catch { this.lock = null; } }
  fix(p) {
    this.error = null; this.acc = p.coords.accuracy; this.lastFix = Date.now();
    const pt = [p.coords.longitude, p.coords.latitude];
    this.here = pt;
    if (!this.paused && this.acc <= MAX_ACC) {
      const last = this.pts[this.pts.length - 1];
      if (!last || meters(last, pt) >= Math.max(MIN_STEP, this.acc / 2)) { this.pts.push(pt); this.keep(); }
    }
    this.onUpdate(this);
  }
  keep() { try { localStorage.setItem(KEY, JSON.stringify({ pts: this.pts, started: this.started })); } catch { } }
  pause(on) { this.paused = on; this.onUpdate(this); }
  stop() {
    if (this.watch != null) navigator.geolocation.clearWatch(this.watch);
    this.watch = null;
    document.removeEventListener('visibilitychange', this.vis);
    this.lock?.release?.().catch(() => {}); this.lock = null;
  }
  get meters() { return lineMeters(this.pts); }
}

/* ---------- GPX / KML import ---------- */
// Returns the longest track or route in the file, as [[lon, lat], ...]. Throws a plain-language error.
export async function readFile(file) {
  if (/\.kmz$/i.test(file.name)) throw new Error('That’s a KMZ (zipped) file. Export it as GPX or KML instead.');
  if (file.size > 15e6) throw new Error('That file is too big. Pick a single track.');
  const text = await file.text();
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Couldn’t read that file. Use a GPX or KML file.');
  const lines = [];
  const byTag = (root, tag) => Array.from(root.getElementsByTagNameNS('*', tag));
  // GPX: each track (its segments joined in order, so a paused recording stays one line) and each route.
  const gpxPts = (root, tag) => byTag(root, tag).map(n => [+n.getAttribute('lon'), +n.getAttribute('lat')]);
  for (const trk of byTag(doc, 'trk')) lines.push(gpxPts(trk, 'trkpt'));
  for (const rte of byTag(doc, 'rte')) lines.push(gpxPts(rte, 'rtept'));
  // KML: LineString coordinates, and gx:Track coords.
  for (const ls of byTag(doc, 'LineString')) {
    const c = byTag(ls, 'coordinates')[0]?.textContent || '';
    lines.push(c.trim().split(/\s+/).map(t => t.split(',').map(Number)).map(a => [a[0], a[1]]));
  }
  for (const tr of byTag(doc, 'Track')) lines.push(byTag(tr, 'coord').map(n => n.textContent.trim().split(/\s+/).map(Number)).map(a => [a[0], a[1]]));
  const ok = lines.map(l => l.filter(p => isFinite(p[0]) && isFinite(p[1]) && Math.abs(p[1]) <= 90 && Math.abs(p[0]) <= 180)).filter(l => l.length > 1);
  if (!ok.length) throw new Error('No track found in that file.');
  // A file can hold several tracks. Take the longest.
  ok.sort((a, b) => lineMeters(b) - lineMeters(a));
  return ok[0];
}
