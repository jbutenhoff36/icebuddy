/* The first script on the page, kept tiny: it brings in the styles and shows the safety notice right away,
   then loads the app itself (the map alone is about 200 KB). Before this, a first visit on a slow phone
   connection showed nothing but a loading bar for several seconds. */
import 'maplibre-gl/dist/maplibre-gl.css';
import './fonts.css';
import './style.css';
import './a11y.css';
import './depth.css';
import './layout.css';
import { safetyCheck } from './safety.js';

safetyCheck();
import('./main.js').catch(e => {
  console.error(e);
  const t = document.querySelector('#ltxt');
  // main.js writes its own message for the problems it knows about (no lake data, no WebGL). This one is for the script itself.
  if (t && !t.dataset.set) t.textContent = 'IceBuddy did not finish loading. Check your connection and reload.';
});
