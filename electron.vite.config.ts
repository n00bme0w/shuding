import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: 'src/main/index.ts', ocrWorker: 'src/main/ocr/worker.ts' }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: 'src/preload/index.ts', extension: 'src/extensions/runtime-preload.ts', knowledge: 'src/preload/knowledge.ts' },
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    plugins: [react()],
    build: { rollupOptions: { input: { index: 'src/renderer/index.html', knowledge: 'src/renderer/knowledge.html' } } }
  }
});
