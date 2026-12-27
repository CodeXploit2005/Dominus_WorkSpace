import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  build: {
    outDir: 'ui-ma-dist',
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: path.resolve(__dirname, 'src-ma/main.tsx'),
      name: 'FreePiMaUI',
      formats: ['iife'],
      fileName: () => 'ma-bundle.js',
    },
    rollupOptions: {
      output: {
        assetFileNames: (assetInfo) => {
          const nm = assetInfo.name || (assetInfo.names && assetInfo.names[0]) || '';
          if (nm.endsWith('.css')) return 'ma-bundle.css';
          return 'assets/[name][extname]';
        },
      },
    },
  },
});
