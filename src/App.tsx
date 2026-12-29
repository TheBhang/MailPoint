import { useEffect, useMemo, useRef, useState } from 'react'
import { CalendarDays, CheckSquare, CircleUser, Download, ListChecks, Mail, Menu as MenuIcon, MoreHorizontal, Palette, Plane, Plus, Search, Settings, Signature, Tag, Terminal, TriangleAlert, Users, X } from 'lucide-react'
import { Login, Unlock, Welcome } from './Accounts'
import { Compose } from './Compose'
import { Contacts, PersonDialog } from './Contacts'
import { MessageList, MoveDialog, Reader, Sidebar, Toolbar } from './Mail'
import { Calendar, EventDialog, Tasks } from './Panels'
import { awayNow } from './core/extra'
import { quietNow } from './core/options'
import { Commands, StatusBar } from './Look'
import { Settings as SettingsWindow } from './Settings'
import { Mark, isPhone, look, Menu, Modal, prefs, store, useStore } from './ui'

export function App() {
  const s = useStore(), { ui } = s
  const [drawer, setDrawer] = useState(false)
  const [width, setWidth] = useState(() => Number(localStorage.getItem('mailpoint.list')) || 310)
  const [height, setHeight] = useState(() => Number(localStorage.getItem('mailpoint.listHeight')) || 300)
  const style = look(), stacked = style === 'tech'
  const search = useRef<HTMLInputElement>(null), minutes = s.opt('syncMinutes'), zoom = s.opt('zoom')
  useSize()
  useEffect(() => { s.backend?.zoom?.(zoom) }, [zoom, s.backend])
  const background = s.opt('background'), live = s.live
  useEffect(() => { if (live) s.backend?.background?.(background) }, [background, live])
  useEffect(() => { localStorage.setItem('mailpoint.list', String(width)); localStorage.setItem('mailpoint.listHeight', String(height)) }, [width, height])
  useEffect(() => { const tick = () => { store.wake(); store.checkReminders(); store.checkWatches(); store.outbox() }; tick(); const t = setInterval(tick, 15_000); return () => clearInterval(t) }, [])
  useEffect(() => {
    const t = setInterval(() => void store.sync(), minutes * 60_000), online = () => void store.sync()
    let last = Date.now()
    const focus = () => { if (Date.now() - last > 30_000) { last = Date.now(); void store.sync() } }
    addEventListener('online', online); addEventListener('focus', focus)
    return () => { clearInterval(t); removeEventListener('online', online); removeEventListener('focus', focus) }
  }, [minutes])
  useEffect(() => {
    const on = () => prefs.get('notify', 'on') === 'on' && !quietNow({ quiet: store.opt('quiet'), quietFrom: store.opt('quietFrom'), quietTo: store.opt('quietTo') })
    store.announce = all => {
      const list = all.filter(m => !store.muted(m.accountId))
      if (!on() || document.hasFocus()) return
      if (list.length > 3) store.backend?.notify?.('MailPoint', `Nové zprávy: ${list.length}`)
      else list.forEach(m => store.backend?.notify?.(m.fromName, store.opt('notifySubject') ? m.subject || '(bez předmětu)' : 'Nová zpráva'))
    }
    store.remind = (title, text) => { store.toast(`${title} · ${text}`); if (on()) store.backend?.notify?.(title, text) }
  }, [])
  useEffect(() => { const look = () => void store.checkUpdate(); const a = setTimeout(look, 5000), t = setInterval(look, 3_600_000); return () => { clearTimeout(a); clearInterval(t) } }, [])
  const unread = s.live && s.opt('badge') ? s.count('unread') : 0
  useEffect(() => { s.backend?.badge?.(unread) }, [unread, s.backend])
  const compose = useMemo(() => <Compose key={ui.composeId} />, [ui.composeId])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement, cmd = e.metaKey || e.ctrlKey
      if (cmd && e.key === 'n') { e.preventDefault(); store.set({ section: 'mail' }); return store.newDraft() }
      if (cmd && e.key === 'f') { e.preventDefault(); return search.current?.select() }
      if (cmd && e.key === 'p') { e.preventDefault(); return store.current && (store.backend ? store.backend.print() : window.print()) }
      if (cmd && e.key === 'k') { e.preventDefault(); return store.set({ dialog: store.ui.dialog === 'commands' ? undefined : 'commands' }) }
      if (cmd && ['+', '=', '-', '0'].includes(e.key)) { e.preventDefault(); return store.setOpt('zoom', e.key === '0' ? 100 : Math.min(150, Math.max(80, store.opt('zoom') + (e.key === '-' ? -10 : 10)))) }
      if (cmd && e.key === ',') { e.preventDefault(); return store.set({ dialog: 'settings' }) }
      if (el.closest('input,textarea,select,[contenteditable],[role=dialog],[role=menu]')) return
      if ((e.metaKey || e.ctrlKey) && e.key === 'z') { e.preventDefault(); return store.undo() }
      if (e.metaKey || e.ctrlKey || e.altKey || store.ui.section !== 'mail' || !store.opt('hotkeys') && /^[a-z/]$/.test(e.key)) return
      const m = store.current, ids = store.ui.selection
      const run: Record<string, () => void> = {
        ArrowDown: () => store.step(1), ArrowUp: () => store.step(-1), j: () => store.step(1), k: () => store.step(-1), Escape: () => look() === 'focus' && store.set({ selection: [] }), '/': () => search.current?.focus(), n: () => store.newDraft(),
        r: () => m && store.respond('reply', m), a: () => m && store.respond('all', m), f: () => m && store.respond('forward', m),
        m: () => ids.length && store.set({ moving: ids }), e: () => ids.length && store.move(ids, 'archive', !isPhone()), Delete: () => store.trash(ids, !isPhone()), Backspace: () => store.trash(ids, !isPhone()),
      }
      if (run[e.key]) { e.preventDefault(); run[e.key]() }
    }
    addEventListener('keydown', key); return () => removeEventListener('keydown', key)
  }, [])
  const drag = (e: React.PointerEvent) => {
    const x = e.clientX, y = e.clientY, w = width, h = height, el = e.currentTarget
    el.setPointerCapture(e.pointerId)
    const move = (v: Event) => stacked ? setHeight(Math.min(innerHeight - 260, Math.max(110, h + (v as PointerEvent).clientY - y))) : setWidth(Math.min(560, Math.max(240, w + (v as PointerEvent).clientX - x)))
    el.addEventListener('pointermove', move)
    el.addEventListener('lostpointercapture', () => el.removeEventListener('pointermove', move), { once: true })
  }
  const tab = (id: typeof ui.section, label: string, icon: React.ReactNode) =>
    <button title={label} aria-label={label} aria-current={ui.section === id} className={ui.section === id ? 'on' : ''} onClick={() => { s.set({ section: id }); setDrawer(false) }}>{icon}</button>
  const locked = s.data.accounts.find(a => ui.locked?.includes(a.id) && !ui.later?.includes(a.id))
  if (ui.login) return <Login />
  if (ui.welcome) return ui.welcome === 'wait' ? <div className="login" data-tauri-drag-region /> : <Welcome />
  return <div className={`app${drawer ? ' drawer' : ''}${(style === 'focus' ? ui.selection.length : s.current) && ui.section === 'mail' ? ' reading' : ''}`}>
    <div className="top" data-tauri-drag-region>
      <button className="icon burger" aria-label="Složky" onClick={() => setDrawer(!drawer)}><MenuIcon size={20} /></button>
      <div className="brand"><Mark />MailPoint</div>
      <div className="search"><Search size={14} /><input ref={search} aria-label="Hledat" placeholder="Hledat (např. od:klára má:příloha)" value={ui.search}
        onChange={e => s.set({ search: e.target.value, section: 'mail' })} onKeyDown={e => { if (e.key === 'Escape') { s.set({ search: '' }); e.currentTarget.blur() } }} />
        {ui.search && <button className="icon" aria-label="Vymazat hledání" onClick={() => s.set({ search: '' })}><X size={14} /></button>}</div>
      {(ui.fresh || ui.updating) && <button className="demo" disabled={ui.updating} title="Co je nového a instalace" onClick={() => s.askUpdate()}><Download size={12} /> {ui.updating ? 'Stahuji novou verzi…' : `Nová verze ${ui.fresh!.version}`}</button>}
      {awayNow(s.away) && <button className="demo" title="Na nové zprávy odpovídá MailPoint. Kliknutím otevřeš nastavení." onClick={() => s.set({ dialog: 'extras' })}><Plane size={12} /> Nepřítomnost zapnutá</button>}
      {ui.problems.length > 0 ? <button className="demo bad" title={ui.problems.join('\n')} onClick={() => s.set({ dialog: 'accounts' })}><TriangleAlert size={12} /> Problém s poštou</button>
        : !s.live && <button className="demo" title="Zprávy jsou smyšlené a nic se neodesílá" onClick={() => s.set(s.backend ? { welcome: 'add', composeId: undefined } : { dialog: 'accounts' })}>Ukázka{s.backend && ' · Přidat účet'}</button>}
    </div>
    {(style === 'classic' || stacked) && <Toolbar />}
    <div className="body">
      <div className="left"><Sidebar done={() => { setDrawer(false); if (store.ui.section !== 'mail') store.set({ section: 'mail' }) }} />
        <div className="tabs">{tab('mail', 'Pošta', <Mail size={18} />)}{tab('calendar', 'Kalendář', <CalendarDays size={18} />)}{tab('tasks', 'Úkoly', <CheckSquare size={18} />)}{tab('contacts', 'Kontakty', <Users size={18} />)}
          <Menu title="Více" items={[
            { label: 'Účty', icon: <CircleUser size={14} />, run: () => s.set({ dialog: 'accounts' }) }, { label: 'Podpisy', icon: <Signature size={14} />, run: () => s.set({ dialog: 'signatures' }) },
            { label: 'Pravidla', icon: <ListChecks size={14} />, run: () => s.set({ dialog: 'rules' }) }, { label: 'Štítky', icon: <Tag size={14} />, run: () => s.set({ dialog: 'labels' }) },
            { label: 'Motiv a barvy', icon: <Palette size={14} />, run: () => s.set({ dialog: 'look' }) }, { label: 'Všechny příkazy', icon: <Terminal size={14} />, run: () => s.set({ dialog: 'commands' }) },
            { label: 'Nastavení', icon: <Settings size={14} />, run: () => s.set({ dialog: 'settings' }) }]}><MoreHorizontal size={18} /></Menu></div></div>
      {drawer && <div className="shade" onClick={() => setDrawer(false)} />}
      {ui.section === 'mail' ? <div className="panes"><div className="listwrap" style={stacked ? { height } : { width }}><MessageList /></div><div className="grip" onPointerDown={drag} /><Reader /></div>
        : ui.section === 'calendar' ? <Calendar /> : ui.section === 'contacts' ? <Contacts /> : <Tasks />}
    </div>
    {stacked && <StatusBar />}
    {ui.section === 'mail' && !ui.composeId && !s.current && <button className="fab" aria-label="Nová zpráva" onClick={() => s.newDraft()}><Plus size={24} /></button>}
    {compose}
    {ui.person && <PersonDialog key={ui.person.id} person={ui.person} />}
    {ui.event && <EventDialog key={ui.event.id} event={ui.event} />}
    {ui.dialog === 'commands' ? <Commands /> : ui.dialog && <SettingsWindow page={ui.dialog} />}{ui.moving && <MoveDialog ids={ui.moving} />}
    {locked && <Unlock key={locked.id} account={locked} />}
    <Overlays />
  </div>
}

function Overlays() {
  const s = useStore(), { ui } = s
  return <>
    {ui.ask && <Modal title={ui.ask.title} close={() => { ui.ask!.cancel?.(); s.set({ ask: undefined }) }}><p className="asktext">{ui.ask.text}</p>
      <footer><button className="btn" data-focus onClick={() => { ui.ask!.cancel?.(); s.set({ ask: undefined }) }}>Zrušit</button><button className={`btn ${ui.ask.calm ? 'primary' : 'danger'}`} onClick={() => { const run = ui.ask!.run; s.set({ ask: undefined }); run() }}>{ui.ask.label}</button></footer></Modal>}
    <div className="toastbox" aria-live="polite">{ui.toast && <div className="toast">{ui.toast}{ui.undo && <button onClick={() => s.undo()}>Zpět</button>}{ui.action && <button onClick={() => ui.action!.run()}>{ui.action.label}</button>}</div>}</div>
  </>
}
const useSize = () => { const size = store.opt('controls'); useEffect(() => { document.documentElement.dataset.size = size }, [size]) }

/** Samostatné okno psaní: jen jedna zpráva, žádná pošta. */
export function DraftWindow() {
  const s = useStore(), m = s.message(s.solo), zoom = s.opt('zoom'), title = m?.subject || 'Nová zpráva'
  useSize()
  useEffect(() => { s.backend?.zoom?.(zoom) }, [zoom, s.backend])
  useEffect(() => { if (m) s.backend?.setTitle?.(title) }, [title, !!m])
  // Koncept mohl zahodit někdo v hlavním okně.
  useEffect(() => { if (s.live && s.ui.composeId && !m) s.backend?.closeDraft?.() }, [!!m, s.live, s.ui.composeId])
  return <div className="solo"><Compose key={s.ui.composeId} /><Overlays /></div>
}
