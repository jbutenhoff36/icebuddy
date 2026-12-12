import { defineConfig } from 'vite';

// Short build tag sent with error reports: Render's commit id, or the build date.
const build = (process.env.RENDER_GIT_COMMIT || '').slice(0, 7) || new Date().toISOString().slice(0, 10);

export default defineConfig({
  define: { __APP_BUILD__: JSON.stringify(build) },
  // Render serves the site at the root of its address (icebuddy.onrender.com). Set BASE_PATH to host it under a subfolder.
  base: process.env.BASE_PATH || '/',
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});
