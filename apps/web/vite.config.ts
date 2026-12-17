import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const rawPort = process.env.TOOLKIT_PORT?.trim();
const apiPort = rawPort && /^\d+$/.test(rawPort) ? rawPort : '4310';
const apiTarget = `http://127.0.0.1:${apiPort}`;

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: false,
      },
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: false,
      },
    },
  },
});
