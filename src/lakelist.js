/* Which lakes the pickers list, in what order, and what a search finds. No page code in here. */

/* The main lakes, biggest first: they lead every full list and carry a "Main lake" mark. The rule: at least 3,000 acres in the
   DNR's lake data and either a DNR depth survey of the lake or at least 10,000 acres. That leaves out rivers and big, shallow
   marshes nobody fishes, and Lake Superior is left out by hand because its open water can't be counted on to freeze. */
const MAIN = new Map([
  ['39000200','Lake of the Woods'], ['04003500','Red Lake'], ['48000200','Mille Lacs'], ['11020300','Leech Lake'], ['11014700','Lake Winnibigoshish'],
  ['69069400','Rainy Lake'], ['69037800','Lake Vermilion'], ['16063300','Saganaga Lake'], ['69084500','Kabetogama Lake'], ['04003000','Cass Lake'],
  ['27013300','Lake Minnetonka'], ['56024200','Otter Tail Lake'], ['38064500','Basswood Lake'], ['69022400','Lac la Croix'],
  ['69069300','Namakan Lake'], ['69084100','Pelican Lake'], ['11030500','Gull Lake'], ['31081300','Bowstring Lake'], ['18030800','Pelican Lake'],
  ['61013000','Lake Minnewaska'], ['69037200','Island Lake Reservoir'], ['18031000','Whitefish Lake'], ['56038300','Dead Lake'],
  ['69049800','Trout Lake'], ['69011800','Burntside Lake'], ['69000300','Birch Lake'], ['04013000','Bemidji-Stump Lake'], ['31053200','Pokegama Lake'],
  ['77021500','Osakis Lake'], ['56074700','Lida Lake'], ['18037200','North Long Lake'], ['06015200','Big Stone Lake'], ['01006200','Big Sandy Lake'],
  ['21008300','Lake Miltona'], ['78002500','Lake Traverse'], ['56023900','West Battle Lake'], ['34007900','Green Lake'], ['11020100','Woman Lake'],
  ['56014100','Rush Lake'], ['11041300','Ten Mile Lake'], ['69061700','Sand Point Lake'], ['11041500','Pike Bay'], ['56013000','Big Pine Lake'],
  ['38052900','Snowbank Lake'], ['69037500','Whiteface Reservoir'], ['56038500','Star Lake'], ['21012300','Lake Ida'], ['31081200','Ball Club Lake'],
  ['16034800','Brule Lake'], ['31071900','Deer Lake'], ['56078600','Pelican Lake'], ['61007800','Reno Lake'], ['03019500','Height of Land Lake'],
  ['26000200','Pelican Lake'], ['56076000','Lizzie Lake'], ['03057600','Big Cormorant Lake'], ['04004900','Big Lake'], ['51004600','Lake Shetek'],
  ['11014300','Boy Lake'], ['69000400','White Iron Lake'], ['86025200','Clearwater Lake'], ['03010200','Shell Lake'], ['31091300','Island Lake'],
  ['73020000','Lake Koronis'], ['13006900','Rush Lake'], ['10005900','Lake Waconia'], ['03038100','Detroit Lake'],
].map(([id], i) => ['mn:' + id, i]));
export const isMain = l => MAIN.has(l.id);

/* Names people use that the DNR's list doesn't have: it draws both Red Lakes as one. */
const ALSO = { 'mn:04003500': 'Upper Red Lake Lower Red Lake' };

const plain = s => s.normalize('NFD').replace(/[\u0300-\u036f.'’]/g, '').toLowerCase();
/* "Lake Ida" files under I, the way people look for it. Lake of the Woods stays under L. */
export const sortName = l => l.name.replace(/^Lake (?!of\b)/i, '');
const byName = new Intl.Collator('en', { sensitivity: 'base', numeric: true }).compare;
export const letterOf = l => { const c = plain(sortName(l))[0] || '#'; return /[a-z]/.test(c) ? c.toUpperCase() : '0 to 9'; };

/* Every named lake for the full list: order is "main" (main lakes, then A to Z), "az" or "big". Returns { main, rest }. */
export function allLakes(lakes, order = 'main', county = '') {
  const named = [...lakes].filter(l => l.name && (!county || l.county === county));
  const main = order === 'main' ? named.filter(isMain).sort((a, b) => MAIN.get(a.id) - MAIN.get(b.id)) : [];
  const rest = order === 'main' ? named.filter(l => !isMain(l)) : named;
  if (order === 'big') return { main, rest: rest.sort((a, b) => b.acres - a.acres) };
  const keyed = rest.map(l => [sortName(l), l]).sort((a, b) => byName(a[0], b[0]) || b[1].acres - a[1].acres);
  return { main, rest: keyed.map(x => x[1]) };
}
export const counties = lakes => [...new Set([...lakes].filter(l => l.name && l.county).map(l => l.county))].sort(byName);

/* Every lake that fits what was typed, best first: names that start with it, names with it inside, then name and county
   together ("mud otter tail") or a county alone. Bigger lakes come first within each, and lakes with no name go last. */
export function searchLakes(lakes, text) {
  const q = plain(text).replace(/[^a-z0-9]+/g, ' ').trim();
  if (!q) return [];
  const words = q.split(' ').filter((w, i, a) => !(w === 'county' && a.length > 1)), out = [];
  for (const l of lakes) {
    const name = plain(l.name + (ALSO[l.id] ? ' ' + ALSO[l.id] : '')).replace(/[^a-z0-9]+/g, ' '), county = plain(l.county), i = name.indexOf(q);
    let rank = i === 0 ? 0 : i > 0 ? 1 : -1;
    if (rank < 0) {
      const parts = (name + ' ' + county).split(' ');
      if (county.startsWith(words.join(' ')) || (words.length > 1 && l.name && words.every(w => parts.some(p => p.startsWith(w))))) rank = 2;
    }
    if (rank >= 0) out.push([l.name ? rank : 3, -l.acres, l]);
  }
  return out.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
}

/* Long lists arrive a screen or two at a time, so opening one never makes a phone build thousands of rows. More come as the
   end scrolls near, and the "Show more" button does the same for a keyboard or a screen reader. rows is a list of functions
   that each make one row; start is how many to show at once. onCount hears how many are showing. */
export function fillList(ul, rows, { start = 60, step = 60, more, onCount } = {}) {
  ul._seen?.disconnect();
  let at = 0, btn = null;
  const add = n => {
    const from = at, part = document.createDocumentFragment();
    for (const end = Math.min(rows.length, at + n); at < end; at++) part.append(rows[at]());
    const first = part.firstChild;
    if (btn) btn.before(part); else ul.append(part);
    if (at >= rows.length) { btn?.remove(); btn = null; ul._seen?.disconnect(); }
    onCount?.(at);
    return from < at ? first : null;
  };
  add(start);
  if (at < rows.length) {
    btn = more(() => add(step), rows.length - at);
    ul.append(btn);
    ul._seen = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting) && btn && document.activeElement !== btn.querySelector('button')) { add(step); if (btn) { ul._seen.unobserve(btn); ul._seen.observe(btn); } } }, { root: ul, rootMargin: '600px' });
    ul._seen.observe(btn);
  }
  return { more: () => add(step) };
}
