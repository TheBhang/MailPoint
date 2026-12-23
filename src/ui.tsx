import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ChevronDown, X } from 'lucide-react'
import DOMPurify from 'dompurify'
import { Store } from './core/store'
import { colorsOf, derive, readAppearance, type Appearance, type Look } from './core/theme'

export const store = new Store(window.localStorage)
export const cleanHtml = (html: string) => DOMPurify.sanitize(html, { FORCE_BODY: true, ADD_TAGS: ['style'], FORBID_TAGS: ['form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'meta', 'base', 'link'] })
store.clean = cleanHtml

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
  const ref = useRef<HTMLDivElement>(null)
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
  return <>
    <div className="backdrop" onClick={e => { e.stopPropagation(); close() }} onContextMenu={e => { e.preventDefault(); e.stopPropagation(); close() }} />
    <div className="menu" role="menu" ref={ref} style={{ left: pos.x, top: pos.y }} onKeyDown={key} onClick={e => e.stopPropagation()}>
      {items.map((i, n) => <button key={n} role={i.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={i.checked} disabled={i.disabled}
        onClick={() => { close(); i.run() }}><span className="mi">{i.icon}</span>{i.label}{i.checked && <span className="check">✓</span>}</button>)}
    </div>
  </>
}

export function Split({ icon, label, run, items, primary, disabled, hint }: { hint?: string; icon: ReactNode; label: string; run: () => void; items?: Item[]; primary?: boolean; disabled?: boolean }) {
  return <div className={`split${primary ? ' primary' : ''}`}>
    <button onClick={run} title={label} aria-label={label} disabled={disabled}>{icon}<span>{label}</span>{hint && <kbd aria-hidden>{hint}</kbd>}</button>
    {items && <Menu items={items} title={`${label}: další možnosti`} className="arrow" disabled={disabled}><ChevronDown size={12} /></Menu>}
  </div>
}

export function Modal({ title, close, children, wide, clear }: { title: string; close: () => void; children: ReactNode; wide?: boolean; clear?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { (ref.current?.querySelector<HTMLElement>('[data-focus]') ?? ref.current?.querySelector<HTMLElement>('input,textarea'))?.focus() }, [])
  return <div className={`overlay${clear ? ' clear' : ''}`} onMouseDown={e => e.target === e.currentTarget && close()} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') close() }}>
    <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
      <header><h2>{title}</h2><button className="icon" onClick={close} aria-label="Zavřít"><X size={16} /></button></header>
      {children}
    </div>
  </div>
}

export function Avatar({ name, size = 30 }: { name: string; size?: number }) {
  const colors = ['#c8553d', '#4c78c9', '#3b8f68', '#8a62c4', '#b8772b', '#b8517d', '#2d8c95']
  const h = [...name].reduce((a, c) => (a * 31 + c.codePointAt(0)!) >>> 0, 7)
  return <span className="avatar" aria-hidden style={{ background: colors[h % colors.length], width: size, height: size, fontSize: size * 0.38 }}>
    {name.split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase()}</span>
}

export const toInput = (t: number) => { const d = new Date(t); return new Date(t - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) }
export const time = (t: number) => new Date(t).toLocaleTimeString('cs-CZ', { hour: 'numeric', minute: '2-digit' })
export const dayKey = (t: number) => new Date(t).toDateString()
