import { engine, reply } from './lang'
import { invoke as raw } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
const invoke = <T>(name: string, args?: Record<string, unknown>): Promise<T> => raw<T>(name, args).catch(e => { throw typeof e === 'string' ? engine(e) : e })

export interface Fresh { version: string; notes?: string }
export interface Backend {
  kind: 'app' | 'web'
  call<T = unknown>(method: string, params?: object): Promise<T>
  /** Vrátí název souboru a případně cestu, kterou jde ukázat ve složce. */
  saveAttachment(id: string, index: number, open?: boolean): Promise<{ name: string; path?: string }>
  /** Uloží celou zprávu jako soubor .eml. */
  saveMessage?(id: string): Promise<{ name: string; path?: string }>
  /** Server hlásí změnu v doručené poště. */
  onChange?(f: () => void): void
  /** Kliknutí na emailovou adresu v systému nebo ve zprávě. */
  onMailto?(f: (url: string) => void): void
  /** Uloží textový soubor do Stažených. */
  saveText?(name: string, text: string): Promise<{ name: string; path?: string }>
  zoom?(percent: number): void
  notify?(title: string, body: string): void
  badge?(count: number): void
  reveal?(path: string): void
  print(): void
  /** Novější verze aplikace, její instalace a nové spuštění. */
  newVersion?(): Promise<Fresh | null>
  update?(): Promise<void>
  /** Běh po zavření okna a spuštění se systémem; bez hodnoty jen zjistí stav. */
  background?(on: boolean): void
  autostart?(on?: boolean): Promise<boolean>
  /** Samostatná okna psaní. */
  openDraft?(id: string): Promise<void>
  closeDraft?(): void
  setTitle?(title: string): void
  /** Ukáže hlavní okno, případně s otevřenou stránkou nastavení. */
  showMain?(page?: string): void
}
export class SignedOut extends Error {}

export const appBackend: Backend = {
  kind: 'app',
  call: async (method, params = {}) => reply(await invoke('call', { method, params }) as never),
  saveAttachment: (id, index, open) => invoke('save_attachment', { id, index, open }),
  saveMessage: id => invoke('save_message', { id }),
  saveText: (name, text) => invoke('save_text', { name, text }),
  zoom: percent => void invoke('zoom', { percent }).catch(() => {}),
  onChange: f => void listen('mail-changed', f),
  onMailto: f => void listen<string>('mailto', e => f(e.payload)).then(() => invoke<string[]>('pending_mailto')).then(l => l.forEach(f)),
  notify: (title, body) => void invoke('notify', { title, body }).catch(() => {}),
  badge: count => void invoke('badge', { count }).catch(() => {}),
  reveal: path => void invoke('reveal', { path }).catch(() => {}),
  print: () => void invoke('print_page').catch(() => {}),
  newVersion: () => invoke('update_check'),
  update: () => invoke('update_install'),
  background: on => void invoke('set_background', { on }).catch(() => {}),
  autostart: on => invoke('autostart', { on: on ?? null }),
  openDraft: id => invoke('open_draft', { id }),
  closeDraft: () => void invoke('close_draft'),
  setTitle: title => void invoke('set_title', { title }).catch(() => {}),
  showMain: page => void invoke('show_main', { page: page ?? null }).catch(() => {}),
}
/** Zprávy mezi okny aplikace. Dostanou je všechna okna, adresát si je pozná podle obsahu. */
export const on = (name: 'state-changed' | 'close-draft' | 'draft-closed' | 'open-page' | 'closing' | 'hidden', f: (x: string) => void) => void listen<string>(name, e => f(e.payload))
/** Nabídka ikony u hodin je v aplikaci česky, jiný jazyk se jí pošle. */
export const trayTexts = () => void invoke('tray_texts', { open: 'Otevřít MailPoint', start: 'Nová zpráva', quit: 'Ukončit' }).catch(() => {})
export const quit = () => void invoke('quit_hidden')

async function post(path: string, body: object) {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-mailpoint': '1' }, body: JSON.stringify(body) })
    .catch(() => { throw new Error('Server neodpovídá') })
  const v = await r.json().catch(() => ({ error: `Chyba serveru ${r.status}` }))
  if (r.status === 401 && path === '/api/call') throw new SignedOut('Přihlášení vypršelo')
  if (v.error) throw new Error(engine(v.error))
  return v
}
function saveFile(f: { name: string; data: string }) {
  const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(f.data), c => c.charCodeAt(0))], { type: 'application/octet-stream' }))
  const a = document.createElement('a'); a.href = url; a.download = f.name; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return { name: f.name }
}
/** Jen pro vývoj a zkoušení rozhraní v prohlížeči proti testovací poště. */
export const webBackend: Backend & { login(password: string): Promise<void> } = {
  kind: 'web',
  call: async (method, params = {}) => (await post('/api/call', { method, params })).result,
  saveAttachment: async (id, index, open) => {
    return saveFile((await post('/api/call', { method: 'mail.attachment', params: { id, index, open } })).result)
  },
  saveMessage: async id => saveFile((await post('/api/call', { method: 'mail.export', params: { id } })).result),
  print: () => window.print(),
  login: password => post('/api/login', { password }),
}
export const webSession = () => fetch('/api/session').then(r => r.json()).then(v => v.server === 'mailpoint' ? v as { signedIn: boolean } : null).catch(() => null)
