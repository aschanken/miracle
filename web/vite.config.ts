import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const hub = process.env.MIRACLE_URL ?? 'http://127.0.0.1:7440'
export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022' },
  server: {
    port: 7441,
    proxy: { '/api': { target: hub, changeOrigin: true }, '/a/': hub, '/plugins/': hub, '/mcp': hub },
  },
})
