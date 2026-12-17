import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: fileURLToPath(new URL('../dist/landing/', import.meta.url)),
    emptyOutDir: false,
    lib: {
      entry: fileURLToPath(new URL('./ticket/index.tsx', import.meta.url)),
      formats: ['iife'],
      name: 'TeyaTicket',
      fileName: () => 'ticket.js',
    },
  },
});
