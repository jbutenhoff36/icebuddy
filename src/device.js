/* Things kept on this phone (IndexedDB): lake outlines, so they aren't downloaded again on every visit, and ice
   reports written without signal, which wait here until they can post. Every call is safe when storage is blocked. */
let opening = null;
function db() {
  return opening ||= new Promise((res, rej) => {
    const q = indexedDB.open('icebuddy', 1);
    q.onupgradeneeded = () => { q.result.createObjectStore('outlines'); q.result.createObjectStore('queue', { keyPath: 'id' }); };
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
    q.onblocked = () => rej(new Error('storage busy'));
  });
}
async function run(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), out = fn(t.objectStore(store));
    t.oncomplete = () => res(Array.isArray(out) ? out.map(r => r.result) : out?.result);
    t.onerror = t.onabort = () => rej(t.error);
  });
}

/* ---------- lake outlines ---------- */
const KEEP = 14 * 864e5;   // outlines change only when the lakes are rebuilt, so two weeks is plenty fresh
export async function savedOutlines(ids) {
  try {
    const got = await run('outlines', 'readonly', s => ids.map(id => s.get(id)));
    return new Map(ids.map((id, i) => [id, got[i]]).filter(([, v]) => v && Date.now() - v.at < KEEP).map(([id, v]) => [id, v.g]));
  } catch (e) { return new Map(); }
}
export function saveOutlines(list) {
  return run('outlines', 'readwrite', s => { for (const [id, g] of list) s.put({ at: Date.now(), g }, id); }).catch(() => {});
}

/* ---------- reports waiting for signal ---------- */
export const queue = {
  add: item => run('queue', 'readwrite', s => s.put(item)),          // throws when storage is blocked, so the app can say so
  all: () => run('queue', 'readonly', s => s.getAll()).then(l => l.sort((a, b) => a.at - b.at)).catch(() => []),
  drop: id => run('queue', 'readwrite', s => s.delete(id)).catch(() => {}),
};
/* A UUID made on the phone. The report keeps it, so sending the same report twice can't post it twice. */
export const newId = () => crypto.randomUUID ? crypto.randomUUID()
  : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (+c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> +c / 4).toString(16));
