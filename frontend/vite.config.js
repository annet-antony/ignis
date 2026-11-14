import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The dev server proxies /api to the FastAPI backend, so phones on the same
// network can open http://<your-pc-ip>:5173 and everything just works.
export default defineConfig({
  plugins: [react()],
  // deck.gl + MapLibre are big but load lazily on the scientist page only.
  build: { chunkSizeWarningLimit: 2000 },
  server: {
    host: true,
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8000' },
  },
})
