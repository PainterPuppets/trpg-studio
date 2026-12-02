import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const api = process.env.PORT ?? '8787'
export default defineConfig({
  plugins: [react()],
  server: { port: Number(process.env.WEB_PORT ?? 5173), proxy: { '/api': `http://localhost:${api}` } },
})
