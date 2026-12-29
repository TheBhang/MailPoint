import { defineConfig } from 'vitest/config'
import pkg from './package.json'
import en from './lang/en.json'
import { translate } from './lang/strings.js'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [translate(en), react()],
  clearScreen: false,
  define: { __VERSION__: JSON.stringify(pkg.version) },
  // macOS 11 a novější (Intel Macy), WebView2 na Windows
  build: { target: ['safari14', 'chrome105'] },
  test: { include: ['src/**/*.test.ts', 'lang/*.test.ts'] },
  server: { port: 5183, strictPort: true, proxy: { '/api': 'http://127.0.0.1:8787' }, watch: { ignored: ['**/src-tauri/**', '**/target/**'] } },
})
