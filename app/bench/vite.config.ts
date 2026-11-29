// Benchmark page: npx vite bench --config bench/vite.config.ts (see bench/run.cjs)
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
export default defineConfig({
  root: __dirname,
  plugins: [react(), { name: 'mock-auth', enforce: 'pre', resolveId(src) { if (/auth\/AuthProvider$/.test(src)) return path.join(__dirname, 'auth-mock.tsx'); return null; } }],
});
