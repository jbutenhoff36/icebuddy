// Runs after `vite build`. Writes two small files into dist/ so the store apps can pick up web changes
// without a store release (see docs/mobile-apps.md):
//   dist/app-version.json  the version of this build. It ships inside the app too, so the app knows what it runs.
//   dist/app-update.json   every file of the build with its SHA-256 and its address on the live site.
// The apps read app-update.json from the live site and download only the files whose hash changed.
// The website itself never reads either file.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const dist = join(root, 'dist');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const cfg = pkg.icebuddyApp || {};
const site = (process.env.APP_SITE_URL || cfg.site || 'https://icebuddy.onrender.com/').replace(/\/?$/, '/');
const minNativeBuild = Number(cfg.minNativeBuild || 1);
const SKIP = new Set(['app-update.json', 'app-version.json', 'ota-builtin-hashes.json']);

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}
const sha = buf => createHash('sha256').update(buf).digest('hex');
const url = rel => site + rel.split('/').map(encodeURIComponent).join('/');

const files = walk(dist)
  .map(p => relative(dist, p).split(sep).join('/'))
  .filter(rel => !SKIP.has(rel))
  .sort()
  .map(rel => ({ file_name: rel, file_hash: sha(readFileSync(join(dist, rel))), download_url: url(rel) }));

// The version is a fingerprint of every file, so an unchanged build keeps the same version. It starts with "web-" so
// the updater never reads it as a store version number (a fingerprint like "0a1b..." would look lower than 1.0).
const version = 'web-' + sha(files.map(f => f.file_name + ' ' + f.file_hash).join('\n')).slice(0, 12);
const versionJson = JSON.stringify({ version, minNativeBuild }) + '\n';
writeFileSync(join(dist, 'app-version.json'), versionJson);
files.push({ file_name: 'app-version.json', file_hash: sha(versionJson), download_url: url('app-version.json') });

writeFileSync(join(dist, 'app-update.json'), JSON.stringify({ version, minNativeBuild, files }) + '\n');
const mb = files.reduce((s, f) => s + statSync(join(dist, f.file_name)).size, 0) / 1e6;
console.log(`app update manifest: version ${version}, ${files.length} files, ${mb.toFixed(1)} MB, needs native build ${minNativeBuild}+`);
