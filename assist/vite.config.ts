import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The service worker (public/sw.js) is hand-written: it shows the "it's live" notifications and keeps the app
// shell for a quick start. No plugin needed.
export default defineConfig({
  plugins: [react()],
  server: { port: 5174 },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
} as never);
