/* Quick tips: a small card with a few tips for the part of the app you just opened, shown the first
   time you open it. "Seen" is kept on this device for each account (and for use while signed out),
   so each part's tips show once. Turn off tips hides them all; Show tips again (Your account) brings
   them back, and the Tips link at the bottom of the map shows the tips for what's open now. */

export const PAGES = {
  map: [
    ['Find your lake', 'Search by name, tap All lakes for the full list, or tap a lake on the map. Lakes and dots are colored by the ice people reported. Where reports vary a lot, only the dots are colored.'],
    ['Zoom in for details', 'Zoom in to see each report as a pin. Small, faded pins have newer reports close by. Red spots mark ice under 4 inches. A color never means the ice will hold you.'],
  ],
  lake: [
    ['This lake’s card', 'Once people report here, it shows the average ice, or the range where reports vary a lot, plus the thinnest and thickest. The average leans toward newer and confirmed reports.'],
    ['What you can do here', 'Report ice here, Mark up to draw roads and hazards, Notify me for alerts, Ice calc to estimate growth, and Share to send a link.'],
  ],
  pin: [
    ['Help others trust reports', 'Tap I saw this too when a report matches what you found, or Doesn’t match when it doesn’t. You can vote once your account is 3 days old. Use Flag a problem for anything fake, rude or unsafe.'],
  ],
  report: [
    ['Report ice', 'Enter the inches of ice you measured. Everything else is optional. No signal? The report saves on your phone and posts when you’re back online.'],
    ['Pick the spot', 'Tap Use my GPS when you’re on the ice, or Pick on the map and tap where you measured.'],
  ],
  markup: [
    ['Mark up the lake', 'Pick what to add: road, trail, ridge, bridge, hazard, area or label. Then tap points on the map and tap Next to name and save it.'],
    ['Keep it current', 'What you draw is private until you make it public, but hazards start public. Others can confirm public ones or suggest a change. Tap one to see when it was last checked. After 3 days it says it’s old.'],
  ],
  alerts: [
    ['Get alerts', 'Pick a lake, then when to hear about it: when the lake average, or any new report, is greater or less than the inches you pick.'],
  ],
  calc: [
    ['Ice calc', 'Check today’s ice and snow, then use the forecast, pick a weather preset or type each day’s temperature. It estimates thickness only, not strength.'],
  ],
};

const KEY = 'icebuddy.tipsSeen';
let who = () => null, card = null, page = null, at = 0, host = null;

function load() { try { const s = JSON.parse(localStorage.getItem(KEY) || '{}'); return s && typeof s === 'object' ? s : {}; } catch (e) { return {}; } }
function save(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* storage blocked: tips just show again */ } }
const me = () => who() || 'guest';
const entry = (s, id) => (s[id] ||= { seen: [], off: false });
/* Signed in, what you saw while signed out on this device counts too, so tips don't repeat after signing in. */
const mine = s => [s[me()], me() === 'guest' ? null : s.guest].filter(Boolean);

export function isOff() { return mine(load()).some(e => e.off); }
export function isSeen(p) { return mine(load()).some(e => e.off || e.seen.includes(p)); }
function markSeen(p) { const s = load(), e = entry(s, me()); if (!e.seen.includes(p)) e.seen.push(p); save(s); }
export function turnOff() { const s = load(); entry(s, me()).off = true; save(s); hide(false); }
/* Show tips again: forget what this account (and this device signed out) has seen. */
export function reset() { const s = load(); delete s[me()]; delete s.guest; save(s); }

export function init(getUserId) {
  who = getUserId;
  card = document.createElement('div');
  card.id = 'pageTip'; card.className = 'glass'; card.hidden = true;
  card.setAttribute('role', 'region'); card.setAttribute('aria-labelledby', 'pageTipTitle');
  card.innerHTML = '<button class="x" type="button" aria-label="Close tips">×</button><p class="tipstep" id="pageTipStep"></p>'
    + '<h3 id="pageTipTitle"></h3><p id="pageTipBody"></p>'
    + '<div class="btns"><button class="btn sm primary" id="pageTipNext" type="button">Got it</button><button class="link" id="pageTipOff" type="button">Turn off tips</button></div>';
  card.querySelector('.x').addEventListener('click', () => hide(true));
  card.querySelector('#pageTipNext').addEventListener('click', () => at < PAGES[page].length - 1 ? render(at + 1) : hide(true));
  card.querySelector('#pageTipOff').addEventListener('click', turnOff);
  card.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); hide(true); } });
}

function render(i) {
  const list = PAGES[page]; at = i;
  card.querySelector('#pageTipStep').textContent = list.length > 1 ? `Tip ${i + 1} of ${list.length}` : 'Tip';
  card.querySelector('#pageTipTitle').textContent = list[i][0];
  card.querySelector('#pageTipBody').textContent = list[i][1];
  card.querySelector('#pageTipNext').textContent = i < list.length - 1 ? 'Next' : 'Got it';
}

function open(p, where) {
  page = p; host = where || null;
  // Inside a dialog the card sits at its top, since the rest of the page can't be tapped while it's open.
  card.classList.toggle('inline', !!host);
  const parent = host || document.getElementById('app') || document.body;
  // On a phone's report form or calculator it goes under the heading, so it never covers a field.
  const h = host && host.querySelector('h2');
  if (h && h.parentNode !== host) h.parentNode.after(card); else if (host) parent.insertBefore(card, h || parent.firstChild); else parent.append(card);
  render(0); card.hidden = false;
  // Read the tip out without taking the keyboard away from what the person was doing.
  const live = document.getElementById('live');
  if (live && !(host && host.matches('dialog'))) setTimeout(() => { if (page === p) live.textContent = 'Tip: ' + PAGES[p][0].join('. '); }, 400);
}

/* The first time a part of the app opens, show its tips. A newer part replaces a card that's still up;
   tips you didn't close show again next time. */
export function show(p, where) {
  if (!card || !PAGES[p] || current() === p || isSeen(p)) return;
  open(p, where);
}
/* The Tips link: show the tips for what's open now, even if seen. */
export function replay(p, where) { if (card && PAGES[p]) open(p, where); }
export const current = () => (card && !card.hidden ? page : null);

/* Close the card. Closing it, or closing the part it's about, counts as seen. */
export function hide(seen = true) {
  if (!card || card.hidden) return;
  card.hidden = true;
  if (seen && page) markSeen(page);
  page = null; host = null;
}
export function left(p) { if (current() === p) hide(true); }
