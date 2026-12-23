import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  test: { include: ['src/**/*.test.ts'] },
  server: { port: 5183, strictPort: true, proxy: { '/api': 'http://127.0.0.1:8787' }, watch: { ignored: ['**/src-tauri/**', '**/target/**'] } },
})
