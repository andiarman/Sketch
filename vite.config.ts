import { defineConfig } from 'vite';

export default defineConfig({
  base: '/Sketch/',
  server: {
    port: 5173,
    host: true
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false
  }
});
