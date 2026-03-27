import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));

// GitHub Pages 若部署在子路径，请将 base 改为 '/你的仓库名/'
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        map: resolve(__dirname, 'map.html'),
        methodology: resolve(__dirname, 'methodology.html'),
        contact: resolve(__dirname, 'contact.html'),
      },
    },
  },
});
