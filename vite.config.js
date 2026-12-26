import { defineConfig } from 'vite';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Short build tag sent with error reports: Render's commit id, or the build date.
const build = (process.env.RENDER_GIT_COMMIT || '').slice(0, 7) || new Date().toISOString().slice(0, 10);

// The service worker saves the app's own files when it installs, so the app opens without signal after one visit.
// Their names change with every build, so the list is written into dist/sw.js here.
function offlineFiles() {
  let out = 'dist';
  return {
    name: 'offline-files', apply: 'build',
    configResolved(c) { out = join(c.root, c.build.outDir); },
    closeBundle() {
      const files = readdirSync(join(out, 'assets')).filter(f => /\.(js|css|woff2)$/.test(f)).sort().map(f => 'assets/' + f);
      const sw = readFileSync(join(out, 'sw.js'), 'utf8'), mark = '/*FILES*/[]';
      if (!sw.includes(mark)) throw new Error('public/sw.js: the ' + mark + ' marker is missing');
      writeFileSync(join(out, 'sw.js'), sw.replace(mark, JSON.stringify(files)));
    },
  };
}

export default defineConfig({
  define: { __APP_BUILD__: JSON.stringify(build) },
  // Render serves the site at the root of its address (icebuddy.onrender.com). Set BASE_PATH to host it under a subfolder.
  base: process.env.BASE_PATH || '/',
  plugins: [offlineFiles()],
  build: {
    target: 'es2022', chunkSizeWarningLimit: 1500,
    // The map and database libraries rarely change, so they get files of their own: an app update then downloads
    // only the small part that did change, on the website and in the phone apps. Vite's own loader helper stays out of them,
    // or the first script would have to wait for the whole map library before it could show anything.
    rollupOptions: { output: { manualChunks: id => /preload-helper|commonjsHelpers/.test(id) ? 'boot' : /node_modules\/(maplibre-gl|pmtiles|fflate)\/.*\.js$/.test(id) ? 'map' : id.includes('node_modules/@supabase/') ? 'data' : undefined } },
  },
});
