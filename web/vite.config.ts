import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// `vite build --mode pages` makes the public, server-free build (data from public/data, see pipeline/export_static.py).
export default defineConfig(({ mode }) => ({
  base: mode === 'pages' ? './' : '/',
  plugins: [react()],
  server: { port: 5180, proxy: { '/api': 'http://127.0.0.1:8010' } },
}))
