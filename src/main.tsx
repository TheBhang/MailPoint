import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App, DraftWindow } from './App'
import { LANG } from './core/lang'
import { appBackend, on, quit, trayTexts, webBackend, webSession } from './core/backend'
import type { Dialog } from './core/store'
import { store } from './ui'
import './styles.css'

document.documentElement.lang = LANG
const inApp = '__TAURI_INTERNALS__' in window, draft = inApp ? new URLSearchParams(location.search).get('draft') : null
if (draft) {
  store.set({ welcome: 'wait' })
  store.connectDraft(appBackend, draft).catch(e => store.toast(`Koncept nejde otevřít: ${String(e.message ?? e)}`))
  on('state-changed', from => { if (from !== `draft-${draft}` && store.live) void store.syncState() })
  on('close-draft', id => { if (id === draft) void (store.live ? store.leave() : appBackend.closeDraft!()) })
} else if (inApp) {
  store.set({ welcome: 'wait' })
  if (LANG !== 'cs') trayTexts()
  void store.connect(appBackend)
  appBackend.onChange!(() => void store.sync(false))
  appBackend.onMailto!(url => store.mailto(url))
  on('state-changed', from => { if (from !== 'main') void store.syncState() })
  on('draft-closed', id => void store.draftClosed(id))
  on('open-page', page => store.set({ dialog: page as Dialog }))
  // Napoprvé je potřeba říct, že zavřením okna aplikace neskončila.
  on('hidden', () => { if (!localStorage.getItem('mailpoint.hidden')) { localStorage.setItem('mailpoint.hidden', '1'); appBackend.notify!('MailPoint běží dál', 'Hlídá poštu, najdeš ho u hodin. Změnit to jde v Nastavení → Obecné.') } })
  // Windows: okno se jen schová a aplikace skončí, až odejde rozepsaná pošta.
  on('closing', () => { const t = setInterval(() => { if (store.idle) { clearInterval(t); quit() } }, 300) })
} else void webSession().then(s => s && (s.signedIn ? store.connect(webBackend) : store.set({ login: true })))
// Soubor puštěný mimo okno psaní nesmí nahradit aplikaci.
for (const type of ['dragover', 'drop']) addEventListener(type, e => { if ((e as DragEvent).dataTransfer?.types.includes('Files')) e.preventDefault() })

if (inApp && !draft && navigator.userAgent.includes('Mac OS X')) document.documentElement.classList.add('mac-app')
createRoot(document.getElementById('root')!).render(<StrictMode>{draft ? <DraftWindow /> : <App />}</StrictMode>)
