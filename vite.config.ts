import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 本地平面分区编辑台：纯前端，无后端、无在线地图。
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.{ts,tsx}', 'src/core/**/*.test.ts'],
  },
});
