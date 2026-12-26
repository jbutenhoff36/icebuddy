// Writes public/licenses.txt: the license text of every open-source package and font shipped in the built app.
// Run `npm run licenses` after adding or upgrading a dependency, and commit the result.
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const nm = join(root, 'node_modules');

// Packages that end up in the browser bundle. Others in the tree are Node-only (ws, node-fetch) or types.
const PKGS = ['maplibre-gl', 'pmtiles', 'fflate', '@supabase/supabase-js', '@supabase/auth-js', '@supabase/functions-js',
  '@supabase/postgrest-js', '@supabase/realtime-js', '@supabase/storage-js', 'qrcode-generator'];
// Packages whose npm tarball has no LICENSE file: the text is kept in scripts/licenses/.
const LOCAL = { pmtiles: 'pmtiles.txt', 'qrcode-generator': 'qrcode-generator.txt' };

function licenseText(dir, name) {
  if (LOCAL[name]) return readFileSync(join(root, 'scripts/licenses', LOCAL[name]), 'utf8');
  const f = readdirSync(dir).find(n => /^(licen[cs]e|copying)(\.|$)/i.test(n));
  if (!f) throw new Error(`No license file for ${name}: add one to scripts/licenses/ and LOCAL`);
  return readFileSync(join(dir, f), 'utf8');
}

const parts = [
  'IceBuddy: third-party software notices',
  '',
  'IceBuddy includes the open-source software and fonts below. Each is used under its own license, reproduced in full.',
  'Data sources (Minnesota DNR, USGS, NWS) are credited at /credits.html.',
];
for (const name of PKGS) {
  const dir = join(nm, name);
  if (!existsSync(dir)) throw new Error(`${name} is not installed: run npm ci first`);
  const p = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  parts.push('', '='.repeat(78), `${name} ${p.version} (${p.license})`, p.homepage || '', '='.repeat(78), '', licenseText(dir, name).trim());
}
parts.push('', '='.repeat(78), 'Noto Sans (map label glyphs, public/fonts/) (OFL-1.1)', 'https://github.com/notofonts/latin-greek-cyrillic',
  '='.repeat(78), '', readFileSync(join(root, 'scripts/licenses/noto-sans-OFL.txt'), 'utf8').trim(), '');
for (const [name, home, file] of [['Inter', 'https://github.com/rsms/inter', 'inter-OFL.txt'],
  ['Bricolage Grotesque', 'https://github.com/ateliertriay/bricolage', 'bricolage-grotesque-OFL.txt']])
  parts.push('', '='.repeat(78), `${name} (app text, src/fonts/) (OFL-1.1)`, home, '='.repeat(78), '',
    readFileSync(join(root, 'scripts/licenses', file), 'utf8').trim(), '');

writeFileSync(join(root, 'public/licenses.txt'), parts.join('\n'));
console.log('Wrote public/licenses.txt');
