import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const page = (name: string) => fileURLToPath(new URL(name, import.meta.url));

export default defineConfig({
  base: './',
  plugins: [react()],
  worker: { format: 'es' },
  server: { port: 5183, strictPort: true },
  preview: { port: 5184, strictPort: true },
  build: {
    target: 'es2022',
    rollupOptions: { input: { main: page('index.html'), verify: page('verify.html') } },
  },
  test: { environment: 'node', include: ['tests/**/*.test.ts'], testTimeout: 120_000 },
});
