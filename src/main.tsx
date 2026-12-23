import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { appBackend, webBackend, webSession } from './core/backend'
import { store } from './ui'
import './styles.css'

const inApp = '__TAURI_INTERNALS__' in window
if (inApp) {
  store.set({ welcome: 'wait' })
  void store.connect(appBackend)
  appBackend.onChange!(() => void store.sync(false))
  appBackend.onMailto!(url => store.mailto(url))
} else void webSession().then(s => s && (s.signedIn ? store.connect(webBackend) : store.set({ login: true })))
// Soubor puštěný mimo okno psaní nesmí nahradit aplikaci.
for (const type of ['dragover', 'drop']) addEventListener(type, e => { if ((e as DragEvent).dataTransfer?.types.includes('Files')) e.preventDefault() })

if (inApp && navigator.userAgent.includes('Mac OS X')) document.documentElement.classList.add('mac-app')
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
