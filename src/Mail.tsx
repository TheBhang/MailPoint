import { LOCALE } from './core/lang'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Archive, ArrowLeft, CalendarCheck, CalendarPlus, Check, CheckSquare, ChevronDown, ChevronLeft, ChevronRight, Clock, Download, FileText, Filter as FilterIcon, Flag, Folder as FolderIcon, FolderInput, FolderPlus, Forward, Hourglass, Inbox, Printer, UserPlus, ListChecks, Mail as MailIcon, MailOpen, MailX, MoreHorizontal, Paperclip, Pencil, Pin, Plus, RefreshCw, Reply, ReplyAll, Send, ShieldX, ListTree, Star, Tag, Trash2, X, Zap, Lock, ShieldAlert, ShieldCheck } from 'lucide-react'
import { summarize } from './core/assistant'
import { occurrences, parseInvite, type Answer } from './core/calendar'
import { bare } from './core/contacts'
import { ROWS } from './core/options'
import { fmtDateTime, parseView } from './core/store'
import { FOLDERS, uid, type Filter, type Folder, type Message, type Opened, type Role, type View } from './core/types'
import { canPreview, Preview } from './Preview'
import { keyMark, Avatar, cleanHtml, dayKey, isPhone, laterTimes, look, prefs, Menu, Modal, Popup, Split, store, time, toInput, useStore, WAIT, type Item } from './ui'

const icons: Record<Role, typeof Inbox> = { inbox: Inbox, sent: Send, drafts: FileText, archive: Archive, spam: ShieldX, trash: Trash2 }
const Dot = ({ color }: { color: string }) => <span className="dot" style={{ background: color }} />
const desk = () => !isPhone()
const roleIcon = (f: Folder) => icons[f as Role] ?? FolderIcon

export const snoozeItems = (ids: string[], custom: () => void): Item[] => [...laterTimes().map(([label, t]) => ({ label, run: () => store.snooze(ids, t, desk()) })), { label: 'Vlastní čas…', run: custom }]
const labelItems = (ids: string[]): Item[] => store.data.labels.map(l => ({
  label: l.name, icon: <Dot color={l.color} />, checked: ids.length > 0 && ids.every(id => store.message(id)?.labelIds.includes(l.id)), run: () => store.toggleLabel(l.id, ids),
}))
const quickItems = (ids: string[]): Item[] => {
  const m = ids.length === 1 ? store.message(ids[0]) : undefined
  return [
    { label: 'Je to spam', icon: <ShieldX size={14} />, run: () => store.move(ids, 'spam', desk()) },
    { label: 'Přečíst a archivovat', icon: <Archive size={14} />, run: () => { store.update(ids, () => ({ unread: false })); store.move(ids, 'archive', desk()) } },
    { label: 'Vytvořit úkol', icon: <CheckSquare size={14} />, disabled: !m, run: () => m && store.addTask(m.subject, undefined, m.id) },
    { label: 'Vytvořit událost', icon: <CalendarPlus size={14} />, disabled: !m, run: () => m && store.newEvent(Date.now(), m) },
    { label: 'Vytvořit pravidlo z odesílatele', icon: <ListChecks size={14} />, disabled: !m, run: () => {
      if (!m) return
      store.change({ rules: [...store.data.rules, { id: uid(), name: `Od: ${m.fromName}`, enabled: false, field: 'sender', contains: m.fromAddress, markRead: false, flag: false }] })
      store.set({ dialog: 'rules' })
    } },
  ]
}
/** Doplněk, zapíná se v nastavení. */
const fileItems = (ids: string[]): Item[] => store.opt('mailFiles') && store.live && store.backend?.saveMessage && ids.some(id => store.message(id)?.folder !== 'drafts') ? [{ label: 'Uložit jako soubor .eml', icon: <Download size={14} />, run: () => void store.exportMail(ids.filter(id => store.message(id)?.folder !== 'drafts')) }] : []
const markItems = (ids: string[]): Item[] => [
  { label: 'Příznak', icon: <Flag size={14} />, run: () => store.toggle(ids, 'flagged') },
  { label: 'Přečtené / nepřečtené', icon: <MailOpen size={14} />, run: () => store.toggle(ids, 'unread') },
]

function SnoozeDialog({ ids, close }: { ids: string[]; close: () => void }) {
  const [t, setT] = useState(toInput(Date.now() + 86_400_000))
  const when = new Date(t).getTime()
  return <Modal title="Odložit do" close={close}>
    <label>Datum a čas<input type="datetime-local" value={t} onChange={e => setT(e.target.value)} /></label>
    <footer><button className="btn primary" disabled={!(when > Date.now())} onClick={() => { close(); store.snooze(ids, when, desk()) }}>Odložit</button></footer>
  </Modal>
}

const replies = (m?: Message) => m ? store.templates.map(t => ({ title: t.title, text: store.fill(t, m) })) : []

export function Toolbar() {
  // V kalendáři a úkolech lišta zůstane na místě, jen akce se zprávou nejdou použít.
  const s = useStore(), mail = s.ui.section === 'mail', ids = mail ? s.ui.selection : [], m = mail ? s.current : undefined, none = !ids.length
  const [snooze, setSnooze] = useState(false)
  const i = 15
  return <div className="toolbar" role="toolbar" aria-label="Akce">
    <Split primary icon={<Plus size={i} />} label="Nový" hint="N" run={() => s.newDraft()} items={[
      { label: 'Zpráva', icon: <MailIcon size={14} />, run: () => s.newDraft() },
      { label: 'Událost', icon: <CalendarPlus size={14} />, run: () => s.newEvent() },
      { label: 'Úkol', icon: <CheckSquare size={14} />, run: () => s.set({ section: 'tasks' }) }, { label: 'Kontakt', icon: <UserPlus size={14} />, run: () => s.editPerson() }]} />
    <Split icon={<RefreshCw size={i} className={s.ui.syncing ? 'spin' : ''} />} label="Obnovit" disabled={s.ui.syncing} run={() => s.refresh()} />
    <Split icon={<Reply size={i} />} label="Odpovědět" hint="R" disabled={!m} run={() => m && s.respond('reply', m)} items={[...replies(m).map(r => ({ label: `Šablona: ${r.title}`, run: () => m && s.respond('reply', m, r.text) })), { label: 'Upravit šablony…', run: () => s.set({ dialog: 'templates' }) }]} />
    <Split icon={<ReplyAll size={i} />} label="Odpovědět všem" hint="A" disabled={!m} run={() => m && s.respond('all', m)} />
    <Split icon={<Forward size={i} />} label="Přeposlat" hint="F" disabled={!m} run={() => m && s.respond('forward', m)} />
    <Split icon={<Flag size={i} />} label="Označit" disabled={none} run={() => s.toggle(ids, 'flagged')} items={[...markItems(ids), ...labelItems(ids)]} />
    <Split icon={<Pin size={i} />} label="Připnout" disabled={none} run={() => s.toggle(ids, 'pinned')} />
    <Split icon={<Archive size={i} />} label="Archivovat" hint="E" disabled={none} run={() => s.move(ids, 'archive')} />
    <Split icon={<FolderInput size={i} />} label="Přesunout" hint="M" disabled={none} run={() => s.set({ moving: ids })} />
    <Split icon={<Clock size={i} />} label="Odložit" disabled={none} run={() => setSnooze(true)} items={snoozeItems(ids, () => setSnooze(true))} />
    <Split icon={<Zap size={i} />} label="Rychlá akce" disabled={none} run={() => quickItems(ids)[1].run()} items={[...quickItems(ids), ...fileItems(ids)]} />
    <Split icon={<Trash2 size={i} />} label="Smazat" hint="Del" disabled={none} run={() => s.trash(ids)} />
    {snooze && <SnoozeDialog ids={ids} close={() => setSnooze(false)} />}
  </div>
}

/** Akce u zprávy pro motivy bez horní lišty. Pracují s celým výběrem. */
function Actions() {
  const s = useStore(), ids = s.ui.selection, m = s.current, [snooze, setSnooze] = useState(false), i = 17
  if (!ids.length) return null
  return <div className="actions" role="toolbar" aria-label="Akce se zprávou">
    {m && <button className="btn primary" onClick={() => s.respond('reply', m)}><Reply size={15} />Odpovědět</button>}
    {m && <button className="icon" title="Odpovědět všem" aria-label="Odpovědět všem" onClick={() => s.respond('all', m)}><ReplyAll size={i} /></button>}
    {m && <button className="icon" title="Přeposlat" aria-label="Přeposlat" onClick={() => s.respond('forward', m)}><Forward size={i} /></button>}
    <button className="icon" title="Archivovat" aria-label="Archivovat" onClick={() => s.move(ids, 'archive')}><Archive size={i} /></button>
    <button className="icon" title="Odložit" aria-label="Odložit" onClick={() => setSnooze(true)}><Clock size={i} /></button>
    <button className="icon" title="Přesunout do složky" aria-label="Přesunout do složky" onClick={() => s.set({ moving: ids })}><FolderInput size={i} /></button>
    <button className="icon" title="Smazat" aria-label="Smazat" onClick={() => s.trash(ids)}><Trash2 size={i} /></button>
    <Menu title="Další akce" className="icon" items={[...markItems(ids), { label: 'Připnout / odepnout', icon: <Pin size={14} />, run: () => s.toggle(ids, 'pinned') }, ...quickItems(ids), ...fileItems(ids), ...labelItems(ids)]}><MoreHorizontal size={i} /></Menu>
    {snooze && <SnoozeDialog ids={ids} close={() => setSnooze(false)} />}
  </div>
}
/** Soustředěný motiv: zpráva zabírá celé okno, listuje se odsud. */
function FocusBar() {
  const s = useStore(), list = s.visible, i = list.findIndex(m => m.id === s.ui.selection[0]), many = s.ui.selection.length > 1
  const go = (d: number) => s.select(list[i + d].id)
  return <div className="focusbar">
    <button className="btn" onClick={() => s.set({ selection: [] })}><ArrowLeft size={15} />{s.title()}</button>
    {!many && <><button className="icon" title="Předchozí zpráva (K)" aria-label="Předchozí zpráva" disabled={i < 1} onClick={() => go(-1)}><ChevronLeft size={18} /></button>
      <span className="dim">{i < 0 ? '' : `${i + 1} z ${list.length}`}</span>
      <button className="icon" title="Další zpráva (J)" aria-label="Další zpráva" disabled={i < 0 || i >= list.length - 1} onClick={() => go(1)}><ChevronRight size={18} /></button></>}
    <Actions />
  </div>
}

export function Sidebar({ done }: { done: () => void }) {
  const s = useStore()
  const [chosen, setOpen] = useState<string[]>()
  const open = chosen?.some(x => s.account(x)) || chosen?.length === 0 ? chosen : [s.data.accounts[0]?.id]
  const [creating, setCreating] = useState<string>(), [over, setOver] = useState<string>()
  const go = (view: View) => { if (view !== s.ui.view) s.set({ view, selection: [], filter: 'all' }); done() }
  /** Zprávy jde přetáhnout do složky stejného účtu. */
  const drop = (view: View) => {
    const { kind, a, f } = parseView(view)
    if (kind !== 'folder' || f === 'drafts' || f === 'sent') return {}
    return {
      onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes('text/x-mailpoint')) { e.preventDefault(); setOver(view) } },
      onDragLeave: () => setOver(undefined),
      onDrop: (e: React.DragEvent) => {
        e.preventDefault(); setOver(undefined)
        const ids = s.ui.selection
        if (ids.some(id => s.message(id)?.accountId !== a)) s.toast('Přetáhnout jde jen do složky stejného účtu.')
        else s.move(ids, f, desk())
      },
    }
  }
  const row = (view: View, name: string, icon: React.ReactNode, depth = 1) => {
    const n = s.count(view), on = s.ui.section === 'mail' && s.ui.view === view
    return <button key={view} title={name} {...drop(view)} className={`side${on ? ' on' : ''}${over === view ? ' over' : ''}`} style={{ paddingLeft: 12 + depth * 18 }} aria-current={on} onClick={() => go(view)}>
      {icon}<span>{name}</span>{n > 0 && <b>{n}</b>}</button>
  }
  return <nav className="sidebar" aria-label="Složky">
    <h1>Pošta</h1>
    <button className="btn primary write" onClick={() => { s.newDraft(); done() }}><Pencil size={15} />Nová zpráva</button>
    <div className="group"><Star size={15} />Oblíbené</div>
    {row('all', 'Vše doručené', <Inbox size={15} />)}{row('unread', 'Nepřečtené', <MailIcon size={15} />)}
    {row('flagged', 'S příznakem', <Flag size={15} />)}{row('snoozed', 'Odložené', <Clock size={15} />)}
    {(!!s.data.watches?.length || s.ui.view === 'waiting') && row('waiting', 'Čeká na odpověď', <Hourglass size={15} />)}
    {s.data.accounts.map(a => {
      const on = open.includes(a.id)
      return <div key={a.id}>
        <button className="group acc" aria-expanded={on} onClick={() => setOpen(on ? open.filter(x => x !== a.id) : [...open, a.id])}>
          {on ? <ChevronDown size={13} /> : <ChevronRight size={13} />}<Dot color={a.color} />{a.name}</button>
        {on && (Object.keys(FOLDERS) as Role[]).map(f => { const I = icons[f]; return row(`folder:${a.id}:${f}`, FOLDERS[f], <I size={15} />) })}
        {on && s.data.folders?.filter(f => f.accountId === a.id && f.key.startsWith('x:')).map(f => row(`folder:${a.id}:${f.key}`, f.title, <FolderIcon size={15} />))}
        {on && s.live && <button className="side quiet" style={{ paddingLeft: 30 }} onClick={() => setCreating(a.id)}><FolderPlus size={15} /><span>Nová složka</span></button>}
      </div>
    })}
    <div className="group"><Tag size={15} />Štítky</div>
    {s.data.labels.map(l => row(`label:${l.id}`, l.name, <Dot color={l.color} />))}
    {creating && <NewFolder accountId={creating} close={() => setCreating(undefined)} />}
  </nav>
}

function NewFolder({ accountId, close }: { accountId: string; close: () => void }) {
  const [name, setName] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  return <Modal title="Nová složka" close={close}><form className="form" onSubmit={async e => {
    e.preventDefault(); setBusy(true); setError('')
    try { await store.createFolder(accountId, name); close() } catch (x) { setError(x instanceof Error ? x.message : String(x)); setBusy(false) }
  }}><label>Název<input value={name} onChange={e => setName(e.target.value)} /></label>{error && <p className="error" role="alert">{error}</p>}
    <footer><button className="btn primary" disabled={busy || !name.trim()}>Vytvořit</button></footer></form></Modal>
}

export function MoveDialog({ ids }: { ids: string[] }) {
  const s = useStore(), [q, setQ] = useState(''), close = () => s.set({ moving: undefined })
  const fold = (x: string) => x.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  const list = s.targets(ids).filter(t => fold(t.title).includes(fold(q)))
  const go = (key: string) => { close(); s.move(ids, key, desk()) }
  return <Modal title="Přesunout do složky" close={close}><form className="form" onSubmit={e => { e.preventDefault(); if (list[0]) go(list[0].key) }}>
    <input aria-label="Najít složku" placeholder="Najít složku" value={q} onChange={e => setQ(e.target.value)} /></form>
    <div className="targets">{list.map(t => { const I = roleIcon(t.key); return <button key={t.key} onClick={() => go(t.key)}><I size={15} />{t.title}</button> })}{!list.length && <p className="empty">Taková složka tu není.</p>}</div>
  </Modal>
}

function groupOf(m: Message) {
  if (m.pinned) return 'Připnuté'
  const t = m.returnedAt ?? m.date, now = new Date(), y = new Date(); y.setDate(now.getDate() - 1)
  if (dayKey(t) === dayKey(+now)) return 'Dnes'
  if (dayKey(t) === dayKey(+y)) return 'Včera'
  return +now - t < 7 * 86_400_000 ? 'Posledních 7 dní' : 'Starší'
}
function shortDate(m: Message) {
  const t = m.returnedAt ?? m.date
  if (dayKey(t) === dayKey(Date.now())) return time(t)
  const d = new Date(t)
  return Date.now() - t < 6 * 86_400_000 ? `${d.toLocaleDateString(LOCALE, { weekday: 'short' })} ${time(t)}` : d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) })
}

type Line = { top: number; head: string } | { top: number; m: Message }
export function MessageList() {
  const s = useStore(), list = s.visible, ids = s.ui.selection, picked = new Set(ids), { kind, a, f } = parseView(s.ui.view)
  const [ctx, setCtx] = useState<{ x: number; y: number }>()
  const [snooze, setSnooze] = useState(false)
  const box = useRef<HTMLDivElement>(null), [scroll, setScroll] = useState({ top: 0, height: 900 })
  const style = look(), rowH = isPhone() ? 64 : ROWS[s.opt('density')][style], headH = { classic: 26, clean: 34, tech: 22, focus: 38 }[style], day = new Date().toDateString()
  // Kreslí se jen viditelné řádky, takže nevadí ani desítky tisíc zpráv.
  const { lines, total, tops } = useMemo(() => {
    const lines: Line[] = [], tops = new Map<string, number>()
    let top = 0, last = ''
    for (const m of list) {
      const g = groupOf(m)
      if (g !== last) { lines.push({ top, head: g }); top += headH; last = g }
      lines.push({ top, m }); tops.set(m.id, top); top += rowH
    }
    return { lines, total: top, tops }
  }, [list, rowH, headH, day])
  const shown = useMemo(() => {
    let lo = 0, hi = lines.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (lines[mid].top < scroll.top - 500) lo = mid + 1; else hi = mid }
    const out: Line[] = []
    for (let i = lo; i < lines.length && lines[i].top < scroll.top + scroll.height + 500; i++) out.push(lines[i])
    return out
  }, [lines, scroll])
  const measure = () => { const b = box.current; if (b?.clientHeight) setScroll(p => p.top === b.scrollTop && p.height === b.clientHeight ? p : { top: b.scrollTop, height: b.clientHeight }) }
  useLayoutEffect(() => { measure(); const o = new ResizeObserver(measure); o.observe(box.current!); return () => o.disconnect() }, [])
  useLayoutEffect(() => { box.current!.scrollTop = 0; measure() }, [s.ui.view, s.ui.search, s.ui.filter])
  useEffect(() => {
    const b = box.current, top = ids.length === 1 ? tops.get(ids[0]) : undefined
    if (!b || top === undefined) return
    if (top < b.scrollTop) b.scrollTop = top - headH
    else if (top + rowH > b.scrollTop + b.clientHeight) b.scrollTop = top + rowH - b.clientHeight
  }, [ids])
  const filters: [Filter, string][] = [['all', 'Vše'], ['unread', 'Nepřečtené'], ['flagged', 'S příznakem'], ['attachments', 'S přílohou']]
  const open = (m: Message, extend: boolean) => {
    if (!extend && m.folder === 'drafts') { if (s.ui.composeId !== m.id) { s.closeCompose(); s.set({ selection: [m.id] }); s.compose(m.id) } } else s.select(m.id, extend)
  }
  const range = (m: Message) => {
    const a = list.findIndex(x => picked.has(x.id)), b = list.indexOf(m)
    s.set({ selection: list.slice(Math.min(a < 0 ? b : a, b), Math.max(a, b) + 1).map(x => x.id) })
  }
  const context = (): Item[] => [
    { label: 'Připnout / odepnout', icon: <Pin size={14} />, run: () => s.toggle(ids, 'pinned') }, ...markItems(ids),
    ...(s.ui.view === 'snoozed' ? [{ label: 'Vrátit hned', icon: <Clock size={14} />, run: () => s.update(ids, () => ({ snoozedUntil: undefined })) }] : [{ label: 'Odložit…', icon: <Clock size={14} />, run: () => setSnooze(true) }]),
    { label: 'Archivovat', icon: <Archive size={14} />, run: () => s.move(ids, 'archive', desk()) },
    { label: 'Přesunout do složky…', icon: <FolderInput size={14} />, run: () => s.set({ moving: ids }) },
    ...(ids.every(id => s.message(id)?.folder === 'spam') ? [{ label: 'Není to spam', icon: <Inbox size={14} />, run: () => s.move(ids, 'inbox', desk()) }] : [{ label: 'Je to spam', icon: <ShieldX size={14} />, run: () => s.move(ids, 'spam', desk()) }]),
    { label: ids.every(id => s.message(id)?.folder === 'trash') ? 'Trvale smazat…' : 'Smazat', icon: <Trash2 size={14} />, run: () => s.trash(ids, desk()) },
    ...fileItems(ids), ...labelItems(ids),
  ]
  const older = !s.ui.search && s.ui.filter === 'all' ? s.olderSources : []
  return <section className="list" aria-label="Seznam zpráv">
    <header><h2>{s.ui.search.trim() && s.ui.everywhere ? 'Výsledky hledání' : s.title()} <small>({list.length})</small></h2>
      {kind === 'folder' && (f === 'trash' || f === 'spam') && list.length > 0 && !s.ui.search && <button className="icon" title={f === 'trash' ? 'Vysypat koš…' : 'Smazat vše…'} aria-label={f === 'trash' ? 'Vysypat koš' : 'Smazat vše'} onClick={() => s.emptyFolder(a, f)}><Trash2 size={16} /></button>}
      <button className="icon" title="Vybrat vše" aria-label="Vybrat vše" onClick={() => s.set({ selection: ids.length === list.length ? [] : list.map(m => m.id) })}><ListChecks size={16} /></button>
      <Menu title="Filtr" className={`icon${s.ui.filter !== 'all' ? ' active' : ''}`} items={filters.map(([f, label]) => ({ label, checked: s.ui.filter === f, run: () => s.set({ filter: f }) }))}><FilterIcon size={16} /></Menu>
    </header>
    {s.ui.search.trim() && <div className="scope">
      <button className={s.ui.everywhere ? 'on' : ''} aria-pressed={s.ui.everywhere} onClick={() => s.set({ everywhere: true })}>Všude</button>
      <button className={s.ui.everywhere ? '' : 'on'} aria-pressed={!s.ui.everywhere} onClick={() => s.set({ everywhere: false })}>{s.title()}</button>
      {s.live && <button className="server" disabled={s.ui.searching} onClick={() => void s.searchServer()}>{s.ui.searching ? 'Hledám…' : 'I na serveru'}</button>}</div>}
    <div className="rows" ref={box} onScroll={measure}>
      {!list.length && <p className="empty">{s.ui.search || s.ui.filter !== 'all' ? 'Nic neodpovídá hledání nebo filtru.' : s.ui.syncing ? 'Stahuji poštu…' : 'Tady nic není.'}</p>}
      <div style={{ height: total, position: 'relative' }}>{shown.map(l => {
        if ('head' in l) return <h3 key={`h${l.head}`} style={{ top: l.top, height: headH }}>{l.head}</h3>
        const m = l.m, on = picked.has(m.id)
        const outgoing = m.folder === 'sent' || m.folder === 'drafts'
        const who = outgoing ? m.to.split(/,\s*/).map(x => s.person(bare(x))?.name ?? x).join(', ') || 'Bez příjemce' : m.fromName
        return <div key={m.id} role="button" tabIndex={0} style={{ top: l.top, height: rowH }} className={`row${on ? ' on' : ''}${m.unread ? ' unread' : ''}`} aria-pressed={on} draggable={m.folder !== 'drafts'}
          onDragStart={e => { if (!on) s.set({ selection: [m.id] }); e.dataTransfer.setData('text/x-mailpoint', m.id); e.dataTransfer.effectAllowed = 'move' }}
          onClick={e => e.shiftKey ? range(m) : open(m, e.metaKey || e.ctrlKey)}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(m, false) } }}
          onContextMenu={e => { e.preventDefault(); if (!on) s.set({ selection: [m.id] }); setCtx({ x: e.clientX, y: e.clientY }) }}>
          {s.opt('avatars') && <Avatar name={who} />}
          <span className="mid"><span className="who">{who}</span><span className="subj">{m.subject || '(bez předmětu)'}</span>
            {(style !== 'classic' || s.opt('snippets')) && <span className="snip">{m.body.slice(0, 260).replace(/\s+/g, ' ')}</span>}</span>
          <span className="end"><time title={m.sendAt ? 'Kdy zpráva odejde' : undefined}>{m.sendAt ? `Odejde ${fmtDateTime(m.sendAt)}` : m.snoozedUntil ? fmtDateTime(m.snoozedUntil) : shortDate(m)}</time><span className="marks">
            {m.attachments.length > 0 && <Paperclip size={12} />}{m.flagged && <Flag size={12} className="flag" />}{m.pinned && <Pin size={12} />}
            {m.labelIds.map(l => <Tag key={l} size={12} style={{ color: s.label(l)?.color, fill: s.label(l)?.color }} />)}
            {s.data.accounts.length > 1 && <Dot color={s.account(m.accountId)?.color ?? '#888'} />}</span></span>
          {(style === 'clean' || style === 'focus') && <span className="quick" onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
            <button className="icon" tabIndex={-1} title="Archivovat" aria-label={`Archivovat: ${m.subject}`} onClick={() => s.move([m.id], 'archive', false)}><Archive size={16} /></button>
            <button className="icon" tabIndex={-1} title={m.unread ? 'Označit jako přečtené' : 'Označit jako nepřečtené'} aria-label={`Přečtené: ${m.subject}`} onClick={() => s.toggle([m.id], 'unread')}>{m.unread ? <MailOpen size={16} /> : <MailIcon size={16} />}</button>
            <button className="icon" tabIndex={-1} title="Smazat" aria-label={`Smazat: ${m.subject}`} onClick={() => s.trash([m.id], false)}><Trash2 size={16} /></button></span>}
        </div>
      })}</div>
      {older.length > 0 && <button className="btn older" disabled={s.ui.loadingOlder} onClick={() => void s.older()}>{s.ui.loadingOlder ? 'Stahuji…' : 'Načíst starší zprávy'}</button>}
    </div>
    {ctx && <Popup items={context()} pos={ctx} close={() => setCtx(undefined)} />}
    {snooze && <SnoozeDialog ids={ids} close={() => setSnooze(false)} />}
  </section>
}

/** Písma z Outlooku, která na Macu chybí, by prohlížeč nahradil patkovým. */
const FALLBACK = ['Calibri', 'Aptos', 'Segoe UI'].map(f => `@font-face{font-family:"${f}";src:local("${f}"),local("Helvetica Neue"),local("Arial")}@font-face{font-family:"${f}";font-weight:700;src:local("${f} Bold"),local("HelveticaNeue-Bold"),local("Helvetica Neue Bold"),local("Arial Bold"),local("Arial-BoldMT")}`).join('')
/** Dlouhý seznam příjemců se sbalí, ať nezabere půl okna. */
function People({ list }: { list: string }) {
  const all = list.split(/,\s*/), [open, setOpen] = useState(false)
  return <>{open || all.length <= 4 ? list : <>{all.slice(0, 3).join(', ')} <button className="more" onClick={() => setOpen(true)}>a další ({all.length - 3})</button></>}</>
}
/** Zpráva běží v izolovaném rámu bez skriptů. Vzdálené obrázky by odesílateli prozradily přečtení. */
export function HtmlMail({ html, images }: { html: string; images: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const doc = useMemo(() => {
    // U odkazu ukázat skutečnou adresu; text zprávy může tvrdit něco jiného.
    const box = document.createElement('template'); box.innerHTML = cleanHtml(html)
    box.content.querySelectorAll('a[href]').forEach(a => a.setAttribute('title', a.getAttribute('href')!.slice(0, 300)))
    const clean = box.innerHTML
    return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:${images ? ' https:' : ''}; style-src 'unsafe-inline'; font-src data:; form-action 'none'"><meta name="referrer" content="no-referrer"><base target="_blank"><style>${FALLBACK}html{overflow-y:hidden}body{margin:16px;font:14px/1.55 -apple-system,"Segoe UI",sans-serif;color:#1d1f23;background:#fff;overflow-wrap:anywhere}img{max-width:100%;height:auto}</style>${clean}`
  }, [html, images])
  const fit = () => { const f = frame.current, h = f?.contentDocument?.documentElement; if (f && h) { f.style.height = '0'; f.style.height = `${h.scrollHeight + 4 + (h.scrollWidth > h.clientWidth ? 16 : 0)}px` } }
  useEffect(() => { const t = [300, 1200, 4000].map(ms => setTimeout(fit, ms)); addEventListener('resize', fit); return () => { t.forEach(clearTimeout); removeEventListener('resize', fit) } }, [doc])
  return <iframe ref={frame} title="Obsah zprávy" className="html" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" srcDoc={doc} onLoad={fit} />
}

interface Unsub { kind: 'click' | 'mail' | 'web'; target: string; url: string | null }
/** Odhlášení odběru. Nic neodejde bez potvrzení. */
function leave(m: Message, u: Unsub) {
  const text = { click: `MailPoint pošle na ${u.target} žádost o odhlášení.`, mail: `Z adresy ${store.account(m.accountId)?.address} odejde na ${u.target} zpráva s žádostí o odhlášení.`, web: `V prohlížeči se otevře stránka ${u.target}, kde odhlášení dokončíš.` }[u.kind]
  store.set({ ask: { title: 'Odhlásit odběr?', text: `${text} Udělej to jen u odesílatele, kterého znáš.`, label: u.kind === 'web' ? 'Otevřít stránku' : 'Odhlásit', run: () => {
    if (u.kind === 'web') return void window.open(u.url!, '_blank', 'noopener')
    store.backend!.call('mail.unsubscribeNow', { id: m.id }).then(() => { store.markOff(m.fromAddress); store.toast('Žádost o odhlášení odešla. Může trvat pár dní, než zprávy přestanou chodit.') }, e => store.toast(`Odhlášení se nepovedlo: ${e.message ?? e}`))
  } } })
}
/** Kdo zprávu podepsal a jestli byla šifrovaná. */
function Secure({ m, o }: { m: Message; o: Opened }) {
  const s = useStore(), good = o.signed === 'good', who = o.name || o.address
  const text = o.signed === 'good' ? o.kind === 'smime' ? `Podepsáno: ${who}. Certifikát vydal ${o.issuer || '–'}, MailPoint vydavatele neověřuje.` : `Podepsáno: ${who}, klíč ${keyMark(o.mark)}.`
    : o.signed === 'bad' ? 'Podpis nesedí. Zpráva se mohla cestou změnit.' : o.signed === 'other' ? `Zprávu podepsal někdo jiný než odesílatel: ${o.address || who}.` : o.signed === 'unknown' ? 'Podepsáno klíčem, který MailPoint nezná.' : ''
  return <p className={`remote secure ${o.error || o.signed === 'bad' || o.signed === 'other' ? 'bad' : good ? 'good' : ''}`} role="status">{o.error || !text && !o.encrypted ? <ShieldAlert size={15} /> : o.encrypted ? <Lock size={15} /> : good ? <ShieldCheck size={15} /> : <ShieldAlert size={15} />}
    <span>{o.error ?? [o.encrypted && 'Zašifrovaná zpráva.', text || o.encrypted && 'Bez podpisu, odesílatele nejde ověřit.'].filter(Boolean).join(' ')}</span>
    {o.offer && <button className="btn small" onClick={() => s.set({ ask: { title: 'Použít nový klíč?', text: `${m.fromAddress} má jiný klíč než dřív. Nejdřív si to s odesílatelem ověř jinak než emailem, třeba po telefonu.`, label: 'Použít nový klíč', run: () => void s.addKey(o.offer!).catch(e => s.toast(String(e.message ?? e))) } })}>Použít nový klíč</button>}</p>
}
export function Reader() {
  const s = useStore(), raw = s.current, m = raw && s.readable(raw)
  const [summary, setSummary] = useState<string>()
  const [snooze, setSnooze] = useState(false), [images, setImages] = useState<string>(), [peek, setPeek] = useState<{ id: string; i: number }>()
  const [full, setFull] = useState<{ id: string; text: string; html?: string | null; note?: string | null; error?: string }>()
  const [safe, setSafe] = useState<{ id: string; o: Opened }>()
  // Rozepsané zprávy jsou jen v aplikaci, na serveru by se hledaly marně.
  const id = m?.id, draft = m?.folder === 'drafts'
  useEffect(() => {
    if (!id || draft || !store.live) return
    let on = true
    store.backend!.call<{ text: string; html: string | null; note: string | null }>('mail.body', { id }).then(async b => {
      if (!on) return
      setFull({ id, ...b }); setSafe(undefined)
      const x = store.message(id), o = x && await store.openMail(x, b.text)
      if (on && o) setSafe({ id, o })
    }, e => on && setFull({ id, text: '', error: String(e.message ?? e) }))
    return () => { on = false }
  }, [id, draft])
  const [unsub, setUnsub] = useState<Unsub & { id: string }>(), ready = full?.id === id && !!full?.html && m?.folder !== 'sent' && m?.folder !== 'spam' && m?.folder !== 'trash'
  useEffect(() => {
    if (!id || !ready || !store.live) return
    let on = true
    store.backend!.call<Unsub | null>('mail.unsubscribe', { id }).then(u => on && u && setUnsub({ ...u, id }), () => {})
    return () => { on = false }
  }, [id, ready])
  const style = look()
  if (!m) return <main className="reader blank">{style === 'focus' && s.ui.selection.length > 1 && <FocusBar />}{style === 'clean' && <Actions />}<MailIcon size={42} strokeWidth={1} /><p>{s.ui.selection.length > 1 ? `Vybráno zpráv: ${s.ui.selection.length}` : 'Vyber zprávu ze seznamu.'}</p></main>
  const ids = [m.id], sec = s.opened.get(m.id) ?? (safe?.id === m.id ? safe.o : undefined), loaded = full?.id !== m.id ? undefined : sec?.text !== undefined ? { ...full, text: sec.text, html: sec.html } : full, html = s.live && !s.opt('plain') ? draft ? m.html : loaded?.html : undefined
  const download = (i: number) => s.live ? void s.backend!.saveAttachment(m.id, m.attachments[i].index ?? i, m.opened).then(f => s.toast(`Uloženo do Stažených: ${f.name}`, undefined, f.path && s.backend?.reveal ? { label: 'Ukázat', run: () => s.backend!.reveal!(f.path!) } : undefined), e => s.toast(String(e.message ?? e))) : s.toast('Ukázková příloha nemá obsah.')
  const thread = m.thread ? s.data.messages.filter(x => x.thread === m.thread && x.accountId === m.accountId && x.folder !== 'trash').sort((a, b) => a.date - b.date) : []
  const trusted = prefs.get('trusted').split('\n'), show = images === m.id || !sec?.encrypted && (s.opt('images') === 'always' || trusted.includes(m.fromAddress.toLowerCase())) && m.folder !== 'spam'
  const watch = s.watchOf(m), invite = m.attachments.findIndex(a => /\.ics$/i.test(a.name)), gone = s.data.options?.find(o => o.id === `off:${m.fromAddress.toLowerCase()}`)?.value as number | undefined
  const serverDraft = m.folder.startsWith('x:') && s.folderTitle(m.accountId, m.folder) === 'Koncepty na serveru'
  return <main className="reader" aria-label="Zpráva">
    {style === 'focus' && <FocusBar />}{style === 'clean' && <Actions />}
    <div className="phonebar">
      <button className="icon" aria-label="Zpět na seznam" onClick={() => s.set({ selection: [] })}><ArrowLeft size={20} /></button><span />
      <button className="icon" aria-label="Archivovat" onClick={() => s.move(ids, 'archive', false)}><Archive size={19} /></button>
      <button className="icon" aria-label="Odložit" onClick={() => setSnooze(true)}><Clock size={19} /></button>
      <button className="icon" aria-label="Smazat" onClick={() => s.trash(ids, false)}><Trash2 size={19} /></button>
      <Menu title="Další akce" className="icon" items={[...markItems(ids), { label: 'Připnout / odepnout', icon: <Pin size={14} />, run: () => s.toggle(ids, 'pinned') }, ...quickItems(ids).slice(1)]}><Zap size={19} /></Menu>
    </div>
    <div className="title"><h2>{m.subject || '(bez předmětu)'}</h2>
      {(loaded?.text || m.body).length > 280 && <button className="btn small" onClick={() => setSummary(summary === m.id ? undefined : m.id)} aria-expanded={summary === m.id}><ListTree size={14} />Shrnout</button>}
      {!gone && unsub?.id === m.id && <button className="btn small" title="Přestat dostávat zprávy od tohoto odesílatele" onClick={() => leave(m, unsub)}><MailX size={14} />Odhlásit odběr</button>}
      {m.folder === 'sent' && !watch && <Menu title="Připomenout, když nepřijde odpověď" className="btn small" items={WAIT.map(([d, t]) => ({ label: `Připomenout ${t}`, run: () => s.watch(m, d) }))}><Hourglass size={14} />Hlídat odpověď</Menu>}
      <span className="chips"><span className="chip">{s.folderTitle(m.accountId, m.folder)}</span>
        {m.labelIds.map(id => { const l = s.label(id); return l && <span className="chip" key={id} style={{ background: l.color, color: '#14161a' }}>{l.name}<button aria-label={`Odebrat štítek ${l.name}`} onClick={() => s.toggleLabel(id, ids)}><X size={12} /></button></span> })}
        <Menu title="Přidat štítek" className="icon" items={labelItems(ids)}><Tag size={15} /></Menu></span>
    </div>
    <div className="from"><Avatar name={m.fromName} size={42} /><div><strong>{m.fromName}</strong> {m.fromName !== m.fromAddress && <span className="dim">{m.fromAddress}</span>}
      {gone && <span className="dim off">Odhlášeno {new Date(gone).toLocaleDateString(LOCALE)}</span>}<br /><span className="dim">komu</span> {m.to ? <People key={`${m.id}t`} list={m.to} /> : '–'}{m.cc && <><span className="dim">, kopie</span> <People key={`${m.id}c`} list={m.cc} /></>}</div>
      <div className="when"><time>{fmtDateTime(m.date)}</time><span>
        <button className="icon" title="Odpovědět" aria-label="Odpovědět na zprávu" onClick={() => s.respond('reply', m)}><Reply size={16} /></button>
        {m.folder !== 'sent' && !draft && !s.person(m.fromAddress) && <button className="icon noprint" title="Uložit odesílatele do kontaktů" aria-label="Uložit odesílatele do kontaktů" onClick={() => s.editPerson({ name: m.fromName === m.fromAddress ? '' : m.fromName, emails: [m.fromAddress.toLowerCase()] })}><UserPlus size={16} /></button>}
        <button className="icon" title="Přeposlat" aria-label="Přeposlat zprávu" onClick={() => s.respond('forward', m)}><Forward size={16} /></button>
        <button className="icon noprint" title="Vytisknout" aria-label="Vytisknout zprávu" onClick={() => s.backend ? s.backend.print() : window.print()}><Printer size={16} /></button></span></div>
    </div>
    {thread.length > 1 && <details className="thread"><summary>{`Konverzace, zpráv: ${thread.length}`}</summary>
      {thread.map(x => <button key={x.id} className={x.id === m.id ? 'on' : ''} onClick={() => s.select(x.id)}><strong>{x.fromName}</strong><span>{x.body.replace(/\s+/g, ' ').slice(0, 120)}</span><time>{fmtDateTime(x.date)}</time></button>)}</details>}
    {m.attachments.length > 0 && <div className="files">{m.attachments.map((a, i) => s.live && canPreview(a.name) ? <span className="file" key={i}><button title="Zobrazit" onClick={() => setPeek({ id: m.id, i })}><FileText size={14} />{a.name} <span className="dim">({a.size})</span></button><button title="Uložit do Stažených" aria-label={`Uložit ${a.name}`} onClick={() => download(i)}><Download size={14} /></button></span>
      : <button key={i} title="Uložit do Stažených" onClick={() => download(i)}><FileText size={14} />{a.name} <span className="dim">({a.size})</span></button>)}</div>}
    <div className="scroll">
      {summary === m.id && <div className="summary"><h3><ListTree size={14} />Hlavní body</h3><ul>{summarize({ ...m, body: loaded?.text || m.body }).map(x => <li key={x}>{x}</li>)}</ul><p className="dim">Věty jsou vybrané přímo ze zprávy.</p></div>}
      {sec && <Secure m={m} o={sec} />}
      {(loaded?.error || loaded?.note) && <p className="error">{loaded.error ?? loaded.note}</p>}
      {watch && <p className="remote watch"><Hourglass size={14} />{watch.due ? `Do ${new Date(watch.until).toLocaleDateString(LOCALE)} nepřišla odpověď.` : `Čekáš na odpověď. Připomenutí přijde ${new Date(watch.until).toLocaleDateString(LOCALE)}.`}
        <button className="btn small" onClick={() => s.respond('reply', m, 'Dobrý den,\n\njen se připomínám se zprávou níže. Budu rád za odpověď.')}>Napsat připomenutí</button><button className="btn small" onClick={() => s.unwatch(watch.id)}>Už nehlídat</button></p>}
      {invite >= 0 && (s.live ? <InviteBox key={m.id} m={m} index={m.attachments[invite].index ?? invite} ready={!!loaded} /> : <p className="remote"><CalendarPlus size={14} />Zpráva obsahuje pozvánku.</p>)}
      {serverDraft && <p className="remote">Tohle je rozepsaná zpráva z jiného programu.<button className="btn small" onClick={() => s.newDraft({ accountId: m.accountId, to: m.to, cc: m.cc, subject: m.subject, body: loaded?.text ?? m.body })}>Pokračovat v psaní</button></p>}
      {html ? <>{!show && /(src|background)\s*=\s*["']?\s*(https?:)?\/\/|url\(\s*["']?(https?:)?\/\//i.test(html) && <p className="remote">Obrázky z internetu jsou skryté.<button className="btn small" onClick={() => setImages(m.id)}>Zobrazit</button>
        {m.folder !== 'spam' && !sec?.encrypted && <button className="btn small" onClick={() => prefs.set('trusted', [...trusted, m.fromAddress.toLowerCase()].filter(Boolean).join('\n'))}>Vždy od odesílatele</button>}</p>}
        <HtmlMail html={html} images={show} /></> : <article style={s.opt('readSize') === 14 ? undefined : { fontSize: s.opt('readSize') }}>{loaded?.text || m.body || (loaded || draft || !s.live ? <span className="dim">Zpráva nemá žádný text.</span> : '')}</article>}
      {m.folder !== 'sent' && !draft && s.opt('chips') && unsub?.id !== m.id && invite < 0 && !/^(no-?reply|do-?not-?reply|neodpovidat|newsletter|mailer-daemon)/i.test(m.fromAddress) && <div className="replies">{replies(m).map(r => <button className="btn small" key={r.title} onClick={() => s.respond('reply', m, r.text)}>{r.title}</button>)}</div>}
    </div>
    {peek?.id === m.id && m.attachments[peek.i] && <Preview m={m} index={peek.i} go={i => setPeek({ id: m.id, i })} save={download} close={() => setPeek(undefined)} />}
    {snooze && <SnoozeDialog ids={ids} close={() => setSnooze(false)} />}
  </main>
}

const ANSWERS: [Answer, string, string][] = [['ACCEPTED', 'Přijmout', 'přijal(a) pozvánku'], ['TENTATIVE', 'Možná', 'možná přijde'], ['DECLINED', 'Odmítnout', 'odmítl(a) pozvánku']]
/** Pozvánka ve zprávě: kdy a kde, a odpověď pořadateli. */
function InviteBox({ m, index, ready }: { m: Message; index: number; ready: boolean }) {
  const s = useStore(), [text, setText] = useState<string>(), [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!ready) return
    let on = true
    s.backend!.call<{ data: string }>('mail.attachment', { id: m.id, index, open: m.opened }).then(f => on && setText(new TextDecoder().decode(Uint8Array.from(atob(f.data), c => c.charCodeAt(0)))), () => {})
    return () => { on = false }
  }, [ready])
  const i = useMemo(() => text === undefined ? undefined : parseInvite(text), [text])
  if (!i || !text) return null
  const show = { label: 'Kalendář', run: () => s.set({ section: 'calendar' }) }, e = i.event, me = s.invited(m, i), answer = s.answerOf(i.uid), mine = m.folder === 'sent' || i.organizer?.address === me?.address.toLowerCase()
  if (i.method === 'REPLY') { queueMicrotask(() => s.guestAnswered(m, i)); const p = i.people[0], a = ANSWERS.find(x => x[0] === p?.status); return p && a ? <p className="remote"><CalendarCheck size={14} /><span><strong>{p.name}</strong> {a[2]}: {i.title}</span></p> : null }
  const reply = (a: Answer) => { setBusy(true); s.answerInvite(m, text, a).then(t => s.toast(t, undefined, a === 'DECLINED' ? undefined : show), x => s.toast(String(x.message ?? x))).finally(() => setBusy(false)) }
  const when = e && (e.allDay ? new Date(e.start).toLocaleDateString(LOCALE) : `${fmtDateTime(e.start)} – ${new Date(e.end).toDateString() === new Date(e.start).toDateString() ? new Date(e.end).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' }) : fmtDateTime(e.end)}`)
  const have = s.data.events.some(x => x.uid === i.uid || x.id === `ics:${i.uid}`), clash = e && !e.allDay && i.method !== 'CANCEL' ? occurrences(s.data.events, e.start, e.end).find(x => !x.allDay && x.uid !== i.uid && x.end > e.start && x.start < e.end) : undefined
  return <div className="remote invite"><CalendarPlus size={18} /><div className="grow"><strong>{i.title}</strong>
    <div className="dim">{i.method === 'CANCEL' ? 'Schůzka je zrušená.' : [when ?? 'Neobvyklé opakování, do kalendáře se nevejde.', e?.repeat && 'opakuje se', e?.place].filter(Boolean).join(' · ')}</div>
    {clash && <div className="dim">Ve stejnou dobu máš: {clash.title}</div>}
    <div className="line">{i.method === 'CANCEL' ? have && <button className="btn small" onClick={() => s.toast(s.importInvite(text))}>Odebrat z kalendáře</button>
      : i.method === 'REQUEST' && i.organizer && !mine ? ANSWERS.map(([a, t]) => <button key={a} className={`btn small${answer === a ? ' on' : ''}`} aria-pressed={answer === a} disabled={busy} title={`${t} a odpovědět na ${i.organizer!.address}`} onClick={() => reply(a)}>{answer === a && <Check size={14} />}{t}</button>) : null}
      {i.method !== 'CANCEL' && e && !have && <button className="btn small" title="Pořadatel nedostane odpověď" onClick={() => s.toast(s.importInvite(text), undefined, show)}>Jen přidat do kalendáře</button>}</div></div></div>
}
