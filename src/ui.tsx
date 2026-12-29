import { LOCALE } from './core/lang'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, X } from 'lucide-react'
import DOMPurify from 'dompurify'
import { Store } from './core/store'
import { colorsOf, derive, readAppearance, type Appearance, type Look } from './core/theme'

export const store = new Store(window.localStorage)
export const cleanHtml = (html: string) => DOMPurify.sanitize(html, { FORCE_BODY: true, ADD_TAGS: ['style'], FORBID_TAGS: ['form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'meta', 'base', 'link'] })
store.clean = cleanHtml
store.hold = true
store.swap = (html, sign, only) => {
  const d = new DOMParser().parseFromString(html, 'text/html'), old = d.querySelector('.mp-signature')
  const flat = (x: string) => { const e = new DOMParser().parseFromString(x, 'text/html').body; return `${e.textContent?.replace(/\s+/g, ' ').trim()}|${e.querySelectorAll('img').length}` }
  if (old && only !== undefined && flat(old.outerHTML) !== flat(only)) return html
  const next = sign ? new DOMParser().parseFromString(sign, 'text/html').body.firstElementChild : null
  if (old) { if (next) old.replaceWith(next); else old.remove() } else if (next) d.body.append(...(only === undefined || !only ? [Object.assign(d.createElement('div'), { innerHTML: '<br>' }), next] : []))
  return d.body.innerHTML
}
/** Přílohy konceptů přežijí zavření aplikace, jinak by nešlo odeslat později. */
const files = () => new Promise<IDBObjectStore>((ok, no) => {
  const r = indexedDB.open('mailpoint', 1)
  r.onupgradeneeded = () => { r.result.createObjectStore('files') }
  r.onsuccess = () => { const t = r.result.transaction('files', 'readwrite'); t.oncomplete = t.onabort = () => r.result.close(); ok(t.objectStore('files')) }
  r.onerror = () => no(r.error)
})
const done = <T,>(r: IDBRequest<T>) => new Promise<T>((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error) })
store.vault = {
  put: async (id, list) => { const f = await files(); if (list.length) await done(f.put(list, id)); else await done(f.delete(id)) },
  all: async () => { const f = await files(), [keys, values] = await Promise.all([done(f.getAllKeys()), done(f.getAll())]); return keys.map((k, i) => [String(k), values[i]]) },
}

/** Nastavení tohoto počítače. */
export const prefs = {
  get: (k: 'notify' | 'trusted', d = '') => localStorage.getItem(`mailpoint.${k}`) ?? d,
  set: (k: 'notify' | 'trusted', v: string) => { localStorage.setItem(`mailpoint.${k}`, v); store.set({}) },
}
const small = window.matchMedia('(max-width: 760px)'), night = window.matchMedia('(prefers-color-scheme: dark)')
let appearance = readAppearance(localStorage.getItem('mailpoint.look'), localStorage.getItem('mailpoint.theme'))
export const isDark = (mode: string) => mode === 'auto' ? night.matches : mode === 'dark'
function paint() {
  const root = document.documentElement, c = colorsOf(appearance), dark = isDark(c.mode)
  root.dataset.look = look(); root.style.colorScheme = dark ? 'dark' : 'light'
  for (const [k, v] of Object.entries(derive(c, dark))) root.style.setProperty(`--${k}`, v)
}
/** V úzkém okně platí vždy mobilní rozložení, motiv tam mění jen barvy. */
export const look = (): Look => small.matches ? 'classic' : appearance.look
export const getAppearance = () => appearance
export function setAppearance(a: Appearance) {
  appearance = a; localStorage.setItem('mailpoint.look', JSON.stringify(a)); paint(); store.set({})
}
for (const m of [small, night]) m.addEventListener('change', () => { paint(); store.set({}) })
paint()

export const useStore = () => { useSyncExternalStore(store.subscribe, store.snapshot); return store }
export const isPhone = () => window.matchMedia('(max-width: 760px)').matches

export interface Item { label: string; icon?: ReactNode; run: () => void; checked?: boolean; disabled?: boolean }

export function Menu({ items, children, className = '', title, disabled }: { items: Item[]; children: ReactNode; className?: string; title: string; disabled?: boolean }) {
  const [pos, setPos] = useState<{ x: number; y: number }>()
  const button = useRef<HTMLButtonElement>(null)
  const close = () => { setPos(undefined); button.current?.focus() }
  return <>
    <button ref={button} className={className} title={title} aria-label={title} aria-haspopup="menu" aria-expanded={!!pos} disabled={disabled}
      onClick={() => { const r = button.current!.getBoundingClientRect(); setPos({ x: r.left, y: r.bottom + 4 }) }}>{children}</button>
    {pos && <Popup items={items} pos={pos} close={close} />}
  </>
}

export function Popup({ items, pos, close }: { items: Item[]; pos: { x: number; y: number }; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null), icons = items.some(i => i.icon)
  useEffect(() => {
    const el = ref.current!
    const r = el.getBoundingClientRect()
    el.style.left = `${Math.max(8, Math.min(pos.x, innerWidth - r.width - 8))}px`
    el.style.top = `${Math.max(8, Math.min(pos.y, innerHeight - r.height - 8))}px`
    el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [pos])
  const key = (e: React.KeyboardEvent) => {
    e.stopPropagation()
    if (e.key === 'Escape') close()
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const all = [...ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    const i = all.indexOf(document.activeElement as HTMLButtonElement)
    all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
  }
  return createPortal(<>
    <div className="backdrop" onClick={e => { e.stopPropagation(); close() }} onContextMenu={e => { e.preventDefault(); e.stopPropagation(); close() }} />
    <div className="menu" role="menu" ref={ref} style={{ left: pos.x, top: pos.y }} onKeyDown={key} onClick={e => e.stopPropagation()}>
      {items.map((i, n) => <button key={n} role={i.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={i.checked} disabled={i.disabled}
        onClick={() => { close(); i.run() }}>{icons && <span className="mi">{i.icon}</span>}{i.label}{i.checked && <span className="check">✓</span>}</button>)}
    </div>
  </>, document.body)
}

export function Split({ icon, label, run, items, primary, disabled, hint }: { hint?: string; icon: ReactNode; label: string; run: () => void; items?: Item[]; primary?: boolean; disabled?: boolean }) {
  return <div className={`split${primary ? ' primary' : ''}`}>
    <button onClick={run} title={label} aria-label={label} disabled={disabled}>{icon}<span>{label}</span>{hint && <kbd aria-hidden>{hint}</kbd>}</button>
    {items && <Menu items={items} title={`${label}: další možnosti`} className="arrow" disabled={disabled}><ChevronDown size={12} /></Menu>}
  </div>
}

export function Modal({ title, close, children, wide }: { title: string; close: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { (ref.current?.querySelector<HTMLElement>('[data-focus]') ?? ref.current?.querySelector<HTMLElement>('input,textarea'))?.focus() }, [])
  return createPortal(<div className="overlay" onMouseDown={e => e.target === e.currentTarget && close()} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') close() }}>
    <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
      <header><h2>{title}</h2><button className="icon" onClick={close} aria-label="Zavřít"><X size={16} /></button></header>
      {children}
    </div>
  </div>, document.body)
}

/** Obvyklé časy pro odložení i pozdější odeslání. */
export function laterTimes(): [string, number][] {
  const at = (days: number, h: number) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d.getTime() }
  return [['Za hodinu', Date.now() + 3_600_000], ...(new Date().getHours() < 18 ? [['Dnes večer (18:00)', at(0, 18)] as [string, number]] : []), ['Zítra ráno (8:00)', at(1, 8)], ['V pondělí (8:00)', at(((8 - new Date().getDay()) % 7) || 7, 8)]]
}

export function Avatar({ name, size = 30 }: { name: string; size?: number }) {
  const colors = ['#c8553d', '#4c78c9', '#3b8f68', '#8a62c4', '#b8772b', '#b8517d', '#2d8c95']
  const h = [...name].reduce((a, c) => (a * 31 + c.codePointAt(0)!) >>> 0, 7)
  return <span className="avatar" aria-hidden style={{ background: colors[h % colors.length], width: size, height: size, fontSize: size * 0.38 }}>
    {(name.replace(/(^|\s)(?:\p{L}{2,5}\.|et|Ph\.D\.,?)(?=\s|$)/gu, ' ').trim() || name).split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase()}</span>
}

export const toInput = (t: number) => { const d = new Date(t); return new Date(t - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) }
export const time = (t: number) => new Date(t).toLocaleTimeString(LOCALE, { hour: 'numeric', minute: '2-digit' })
export const dayKey = (t: number) => new Date(t).toDateString()
export const WAIT: [number, string][] = [[1, 'za den'], [3, 'za 3 dny'], [7, 'za týden'], [14, 'za 2 týdny']]
/** Uloží text do Stažených, v prohlížeči ho stáhne. */
export function download(name: string, text: string, type: string) {
  const b = store.backend
  if (b?.saveText) return void b.saveText(name, text).then(f => store.toast(`Uloženo do Stažených: ${f.name}`, undefined, f.path ? { label: 'Ukázat', run: () => b.reveal?.(f.path!) } : undefined), e => store.toast(String(e.message ?? e)))
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
}

/** Znak MailPointu v barvě okolního textu. */
export const Mark = ({ size = 20 }) => <svg width={size} height={size} viewBox="202 202 620 620" aria-hidden="true"><path d="M366 302H658A130 130 0 0 1 788 432V592A130 130 0 0 1 658 722H366A130 130 0 0 1 236 592V432A130 130 0 0 1 366 302ZM262 354 512 550 762 354" fill="none" stroke="currentColor" strokeWidth="58" strokeLinejoin="round" strokeLinecap="round" /></svg>

/** Konec otisku klíče po čtveřicích, podle něj se klíče porovnávají. */
export const keyMark = (mark = '') => mark.slice(-16).match(/.{4}/g)?.join(' ') ?? ''
