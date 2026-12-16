import { defineConfig } from 'vite';

// base: './' keeps every asset URL relative, so the built dist/ works on
// GitHub Pages project sites (https://<user>.github.io/village-mission-3d/).
export default defineConfig({
  base: './',
  server: { host: '0.0.0.0', port: 5173 },
  preview: { host: '0.0.0.0', port: 4173 },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1400,
  },
});
