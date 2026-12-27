/* The Android and iPhone apps (Capacitor) run this same web code. This file holds the few places where
   the store apps behave differently from the website. On the website it does nothing: every plugin is
   loaded with a dynamic import, so none of it is downloaded by browsers.

   In the apps it:
   - picks up new web code from the live site without a store release (live updates, see docs/mobile-apps.md),
   - uses native push (Firebase on Android, Apple Push on iPhone) for "Notify me" alerts,
   - uses the native GPS, so iPhone asks for location once instead of twice,
   - opens the right lake when someone taps an alert or an IceBuddy link. */

const cap = typeof window !== 'undefined' ? window.Capacitor : null;
export const isNative = !!cap?.isNativePlatform?.();
export const platform = isNative ? cap.getPlatform() : 'web';
/** The public website. Share links and sign-in emails point here, never at the app's internal address. */
export const SITE = 'https://icebuddy.onrender.com/';

/* ---------- live updates ---------- */
// Store builds carry the web code from the day they were built. On every start and every return to the
// app, compare it with the live site's app-update.json and download only the files that changed. The new
// version starts the next time the app is closed or put in the background, never in the middle of use.
// A version that fails to start rolls back by itself (notifyAppReady below).
async function checkForUpdate(Updater, App, Http) {
  try {
    const [here, live, info] = await Promise.all([
      fetch('app-version.json', { cache: 'no-store' }).then(r => r.json()).catch(() => ({})),
      // The phone's own HTTP, not the page's fetch: the app's pages run on a local address, and a browser fetch
      // from there to the website would need cross-site permission headers that the website doesn't send.
      Http.get({ url: SITE + 'app-update.json', headers: { 'Cache-Control': 'no-cache' } }).then(r =>
        r.status === 200 ? (typeof r.data === 'string' ? JSON.parse(r.data) : r.data) : null),
      App.getInfo(),
    ]);
    if (!live?.version || !Array.isArray(live.files) || live.version === here.version) return;
    // Web code that needs a newer native shell (a new plugin, say) waits for the store update instead.
    if (Number(info.build) < Number(live.minNativeBuild || 1)) return;
    const [{ bundles }, cur] = await Promise.all([Updater.list(), Updater.current()]);
    let b = bundles.find(x => x.version === live.version && x.status === 'success');
    if (!b) b = await Updater.download({ version: live.version, url: SITE + 'app-update.json', manifest: live.files });
    await Updater.next({ id: b.id });
    // Remove older downloads so they don't pile up on the phone.
    for (const x of bundles) if (x.id !== b.id && x.id !== cur?.bundle?.id && x.status === 'success') Updater.delete({ id: x.id }).catch(() => {});
  } catch (e) {
    console.warn('app update check', e);
  }
}

/* ---------- GPS ---------- */
// main.js and gps.js use the browser's navigator.geolocation. In the apps, point those calls at the native
// GPS plugin so the phone shows its normal location prompt once.
function useNativeGps(Geolocation) {
  const g = navigator.geolocation;
  if (!g) return;
  const toPos = p => ({ timestamp: p.timestamp, coords: { ...p.coords } });
  const toErr = e => {
    const m = String(e?.message || e || '').toLowerCase();
    const code = /denied|permission|not authorized|disabled/.test(m) ? 1 : /timeout|timed out/.test(m) ? 3 : 2;
    return { code, message: e?.message || String(e), PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 };
  };
  const opts = o => ({ enableHighAccuracy: !!o?.enableHighAccuracy, timeout: o?.timeout ?? 30000, maximumAge: o?.maximumAge ?? 0 });
  const watches = new Map();
  let next = 1;
  try {
    g.getCurrentPosition = (ok, err, o) => { Geolocation.getCurrentPosition(opts(o)).then(p => ok(toPos(p)), e => err?.(toErr(e))); };
    g.watchPosition = (ok, err, o) => {
      const id = next++;
      watches.set(id, Geolocation.watchPosition(opts(o), (p, e) => { if (e) err?.(toErr(e)); else if (p) ok(toPos(p)); }));
      return id;
    };
    g.clearWatch = id => {
      const w = watches.get(id);
      watches.delete(id);
      w?.then(cb => Geolocation.clearWatch({ id: cb })).catch(() => {});
    };
  } catch (e) {
    console.warn('native GPS not used', e);
  }
  // main.js asks the browser whether location is allowed before it asks for a fix. Inside the Android
  // app the web view answers "denied" even when the app may ask, which stopped GPS reports. Answer from
  // the phone's real app permission instead.
  const perms = navigator.permissions;
  if (perms?.query) {
    const query = perms.query.bind(perms);
    try {
      perms.query = d => d?.name !== 'geolocation' ? query(d) : Geolocation.checkPermissions()
        .then(p => ({ state: p.location === 'granted' || p.coarseLocation === 'granted' ? 'granted' : p.location === 'denied' ? 'denied' : 'prompt' }))
        .catch(() => ({ state: 'prompt' }));
    } catch (e) { }
  }
}

/* ---------- opening a lake from a notification or a link ---------- */
function openLink(url) {
  try {
    const u = new URL(url, SITE);
    const lake = u.searchParams.get('lake');
    if (!lake) return;
    const q = new URLSearchParams({ lake });
    if (u.searchParams.get('r')) q.set('r', u.searchParams.get('r'));
    // main.js opens ?lake= on load, so restart the page on that address.
    location.replace(location.pathname + '?' + q);
  } catch { }
}

/* ---------- Android's Back button ---------- */
// Without this, Back does nothing at all in the app. goBack closes the top thing that's open and says whether it did;
// with nothing open, Back leaves the app running and returns to the phone's home screen, like other map apps.
export async function onBack(goBack) {
  if (platform !== 'android') return;
  const { App } = await import('@capacitor/app');
  App.addListener('backButton', () => { if (!goBack()) App.minimizeApp().catch(() => {}); });
}

/* ---------- Android navigation buttons ---------- */
// Android draws its back, home and recents buttons over the bottom of the app. By default their color follows
// the phone's dark mode, not the app's, so a phone in dark mode drew white buttons on the light panel.
let navDark = null;
export async function navButtons(onDark) {
  if (platform !== 'android' || onDark === navDark) return;
  navDark = onDark;
  try {
    const { SystemBars } = await import('@capacitor/core');
    // "DARK" means light buttons for a dark background. The bar at the top keeps following the phone.
    await SystemBars.setStyle({ style: navDark ? 'DARK' : 'LIGHT', bar: 'NavigationBar' });
  } catch (e) {
    console.warn('navigation button color', e);
  }
}

/* ---------- start ---------- */
export async function start() {
  if (!isNative) return;
  const [{ CapacitorUpdater }, { App }, { Geolocation }, { SplashScreen }, { PushNotifications }, { CapacitorHttp }] = await Promise.all([
    import('@capgo/capacitor-updater'), import('@capacitor/app'), import('@capacitor/geolocation'),
    import('@capacitor/splash-screen'), import('@capacitor/push-notifications'), import('@capacitor/core'),
  ]);
  // Tell the updater this version started fine, before anything that could fail or wait on the network.
  CapacitorUpdater.notifyAppReady().catch(() => {});
  useNativeGps(Geolocation);
  SplashScreen.hide().catch(() => {});
  PushNotifications.addListener('pushNotificationActionPerformed', a => {
    const url = a?.notification?.data?.url;
    if (url) openLink(url);
  });
  // An https://icebuddy.onrender.com/?lake=... link opened on a phone with the app (once app links are set up).
  App.addListener('appUrlOpen', e => e?.url && openLink(e.url));
  checkForUpdate(CapacitorUpdater, App, CapacitorHttp);
  App.addListener('resume', () => checkForUpdate(CapacitorUpdater, App, CapacitorHttp));
}

/* ---------- "Notify me" on the apps ---------- */
// Same push_subscriptions table as Web Push. A native phone is stored with endpoint "fcm:<token>" (Android)
// or "apns:<token>" (iPhone) and empty keys; the notify-alerts function sends through Firebase or Apple.
export async function registerPush(supabase, userId) {
  const { PushNotifications } = await import('@capacitor/push-notifications');
  let perm = await PushNotifications.checkPermissions();
  if (perm.receive === 'prompt' || perm.receive === 'prompt-with-rationale') perm = await PushNotifications.requestPermissions();
  if (perm.receive !== 'granted') throw new Error('Notifications are turned off for IceBuddy. Turn them on in your phone’s Settings, under IceBuddy, then save the alert again.');
  const token = await new Promise((res, rej) => {
    const hs = [];
    const done = f => v => { hs.forEach(h => h.then(x => x.remove())); f(v); };
    hs.push(PushNotifications.addListener('registration', done(t => res(t.value))));
    hs.push(PushNotifications.addListener('registrationError', done(e => rej(new Error('Could not turn on notifications on this phone (' + (e?.error || 'unknown error') + ').')))));
    setTimeout(done(() => rej(new Error('Your phone didn’t finish turning on notifications. Check your connection and try again.'))), 20000);
    PushNotifications.register().catch(done(rej));
  });
  const endpoint = (platform === 'ios' ? 'apns:' : 'fcm:') + token;
  const { error } = await supabase.from('push_subscriptions').upsert({ endpoint, user_id: userId, p256dh: '', auth: '' });
  if (error) throw new Error('Could not register this phone for notifications: ' + error.message);
}
