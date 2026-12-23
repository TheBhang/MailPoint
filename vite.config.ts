import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  // macOS 11 a novější (Intel Macy), WebView2 na Windows
  build: { target: ['safari14', 'chrome105'] },
  test: { include: ['src/**/*.test.ts'] },
  server: { port: 5183, strictPort: true, proxy: { '/api': 'http://127.0.0.1:8787' }, watch: { ignored: ['**/src-tauri/**', '**/target/**'] } },
})
