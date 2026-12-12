import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The panel calls the storefront API on its own origin under /api (no CORS on the API). In development Vite
 * forwards /api to storefront-api; in production the host serves both behind one origin (hosting: deferred).
 */
export default defineConfig({
  plugins: [react()],
  server: {
    port: 8090,
    proxy: {
      '/api': {
        target: process.env.STOREFRONT_API_URL ?? 'http://localhost:3100',
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
});
