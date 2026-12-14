import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@shared': fileURLToPath(new URL('../src/shared', import.meta.url)),
    },
  },
  build: {
    outDir: fileURLToPath(new URL('../skills/pr-xray/app/web', import.meta.url)),
    emptyOutDir: true,
    // One JS file, so `--static` can inline the whole UI into a single HTML file. Names without content
    // hashes: the build is committed (the skill runs it), so a rebuild changes files instead of adding new ones.
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
        entryFileNames: 'assets/[name].js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
    chunkSizeWarningLimit: 1000,
  },
  server: { proxy: { '/api': `http://127.0.0.1:${process.env.PORT ?? 4317}` } },
})
