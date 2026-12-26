import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, MailOpen, MoreHorizontal, Plus, Repeat, Trash2, Upload } from 'lucide-react'
import { columns, occurrences, parseIcs, toIcs } from './core/calendar'
import type { Options } from './core/options'
import { fmtDateTime } from './core/store'
import { FOLDERS, uid, type CalendarEvent, type Role, type Rule } from './core/types'
import { dayKey, download, Menu, Modal, store, time, toInput, useStore } from './ui'

const HOUR = 48
const DAY = 86_400_000
type Shape = Options['calendarView']
const dayOf = (d: Date, n = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const cs = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleDateString('cs-CZ', o)

export function Calendar() {
  const s = useStore(), view = s.opt('calendarView'), sunday = s.opt('sunday'), [at, setAt] = useState(() => dayOf(new Date())), file = useRef<HTMLInputElement>(null)
  const back = (d: Date) => (d.getDay() + (sunday ? 0 : 6)) % 7
  const first = view === 'month' ? new Date(at.getFullYear(), at.getMonth(), 1) : view === 'week' ? dayOf(at, -back(at)) : at
  const days = Array.from({ length: { month: 42, week: 7, day: 1 }[view] }, (_, i) => dayOf(first, i - (view === 'month' ? back(first) : 0)))
  const go = (n: number) => setAt(view === 'month' ? new Date(at.getFullYear(), at.getMonth() + n, 1) : dayOf(at, n * days.length))
  const load = async (f?: File) => {
    if (!f) return
    const { events, skipped } = parseIcs(await f.text())
    if (events.length) s.importEvents(events)
    s.toast(events.length || skipped ? `Načteno událostí: ${events.length}${skipped ? `. Vynecháno kvůli složitému opakování: ${skipped}` : ''}` : 'V souboru nejsou žádné události.')
  }
  const last = days[days.length - 1], events = occurrences(s.data.events, +days[0], +dayOf(last, 1))
  const title = view === 'month' ? cs(at, { month: 'long', year: 'numeric' }) : view === 'day' ? cs(at, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    : `${cs(first, { day: 'numeric', ...(first.getMonth() !== last.getMonth() && { month: 'long' }), ...(first.getFullYear() !== last.getFullYear() && { year: 'numeric' }) })} – ${cs(last, { day: 'numeric', month: 'long', year: 'numeric' })}`
  const unit = { month: ['Předchozí měsíc', 'Další měsíc'], week: ['Předchozí týden', 'Další týden'], day: ['Předchozí den', 'Další den'] }[view]
  const show = (v: Shape, d = at) => { setAt(d); s.setOpt('calendarView', v) }
  return <section className="page calendar"><header><h1>{title}</h1>
    <button className="icon" title={unit[0]} aria-label={unit[0]} onClick={() => go(-1)}><ChevronLeft size={18} /></button>
    <button className="btn small" onClick={() => setAt(dayOf(new Date()))}>Dnes</button>
    <button className="icon" title={unit[1]} aria-label={unit[1]} onClick={() => go(1)}><ChevronRight size={18} /></button>
    <div className="views" role="group" aria-label="Zobrazení">{([['month', 'Měsíc'], ['week', 'Týden'], ['day', 'Den']] as [Shape, string][]).map(([v, t]) => <button key={v} aria-pressed={view === v} className={view === v ? 'on' : ''}
      onClick={() => { const now = dayOf(new Date()); show(v, view === 'month' && v !== 'month' && now.getMonth() === at.getMonth() && now.getFullYear() === at.getFullYear() ? now : at) }}>{t}</button>)}</div>
    <Menu title="Import a export" className="icon" items={[{ label: 'Importovat kalendář (.ics)…', icon: <Upload size={14} />, run: () => file.current?.click() }, { label: 'Exportovat kalendář (.ics)', icon: <Download size={14} />, disabled: !s.data.events.length, run: () => download('MailPoint kalendář.ics', toIcs(s.data.events), 'text/calendar') }]}><MoreHorizontal size={18} /></Menu>
    <input ref={file} type="file" accept=".ics,text/calendar" hidden onChange={e => { void load(e.target.files?.[0]); e.target.value = '' }} />
    <button className="btn primary" onClick={() => s.newEvent(view === 'month' ? undefined : +at)}><Plus size={14} />Událost</button></header>
    {view === 'month' ? <Month days={days} month={at.getMonth()} events={events} open={d => show('day', d)} /> : <Hours key={view} days={days} events={events} open={d => show('day', d)} />}</section>
}
const on = (e: CalendarEvent, d: Date) => e.start < +dayOf(d, 1) && (e.end > +d || e.start >= +d)
/** U opakování se otevírá původní událost, ne jednotlivý výskyt. */
const EventButton = ({ e, d, style, className = '', grab }: { e: CalendarEvent; d?: Date; style?: React.CSSProperties; className?: string; grab?: (x: React.PointerEvent<HTMLButtonElement>) => void }) => {
  const s = useStore()
  return <button className={`event ${className}`} style={{ borderColor: e.color, ...style }} title={`${e.title}${e.allDay ? '' : `, ${time(e.start)}–${time(e.end)}`}`} onPointerDown={grab} onClick={x => { x.stopPropagation(); if (x.currentTarget.dataset.moved) { delete x.currentTarget.dataset.moved; return } s.set({ event: s.data.events.find(y => y.id === e.id) }) }}>
    {!e.allDay && (!d || e.start >= +d) && <span>{time(e.start)}</span>} {e.repeat && <Repeat size={10} />} {e.title}</button>
}
function Month({ days, month, events, open }: { days: Date[]; month: number; events: CalendarEvent[]; open: (d: Date) => void }) {
  const s = useStore(), box = useRef<HTMLDivElement>(null), [fit, setFit] = useState(3)
  useLayoutEffect(() => {
    // Kolik událostí se do políčka vejde podle skutečné výšky; zbytek nahradí odkaz na den.
    const measure = () => { const cell = box.current!.querySelector('.day')!, row = box.current!.querySelector('.event')?.clientHeight ?? 21; setFit(Math.max(1, Math.floor((cell.clientHeight - 32) / (row + 3)))) }
    const o = new ResizeObserver(measure); o.observe(box.current!); measure(); return () => o.disconnect()
  }, [])
  return <><div className="week">{days.slice(0, 7).map(d => <span key={+d}>{cs(d, { weekday: 'short' })}</span>)}</div>
    <div className="month" ref={box}>{days.map(d => {
      const list = events.filter(e => on(e, d)), shown = list.length > fit ? Math.max(fit - 1, 0) : list.length
      return <div key={+d} className={`day${d.getMonth() !== month ? ' other' : ''}${dayKey(+d) === dayKey(Date.now()) ? ' today' : ''}`} onDoubleClick={() => s.newEvent(+d)}>
        <button className="num" title="Přidat událost" aria-label={`Přidat událost ${d.toLocaleDateString('cs-CZ')}`} onClick={() => s.newEvent(+d)}>{d.getDate()}</button>
        {list.slice(0, shown).map(e => <EventButton key={`${e.id}${e.start}`} e={e} d={d} />)}
        {shown < list.length && <button className="rest" onClick={() => open(d)}>{shown ? `a další (${list.length - shown})` : `Události (${list.length})`}</button>}</div>
    })}</div></>
}
/** Přetažení události na jiný čas nebo den, po čtvrthodinách. */
function move(e: CalendarEvent, days: number, down: React.PointerEvent<HTMLButtonElement>) {
  if (down.button || e.repeat) return
  const el = down.currentTarget, col = el.parentElement!, all = [...col.parentElement!.querySelectorAll('.hcol')], at = all.indexOf(col), w = col.getBoundingClientRect().width, x = down.clientX, y = down.clientY
  let day = 0, step = 0, on = false
  const start = () => { const t = new Date(e.start); return +new Date(t.getFullYear(), t.getMonth(), t.getDate() + day, t.getHours(), t.getMinutes() + step * 15) }
  const drag = (p: PointerEvent) => {
    if (!on && Math.hypot(p.clientX - x, p.clientY - y) < 5) return
    if (!on) { on = true; el.dataset.moved = '1'; el.setPointerCapture(down.pointerId); el.classList.add('dragging') }
    day = Math.min(days - 1 - at, Math.max(-at, Math.round((p.clientX - x) / w))); step = Math.round((p.clientY - y) / (HOUR / 4))
    el.style.transform = `translate(${day * w}px,${step * HOUR / 4}px)`
    const label = el.querySelector('span'); if (label) label.textContent = time(start())
  }
  const end = (p: PointerEvent) => {
    removeEventListener('pointermove', drag); removeEventListener('pointerup', end); removeEventListener('pointercancel', end)
    el.classList.remove('dragging'); el.style.transform = ''
    const label = el.querySelector('span'); if (label) label.textContent = time(e.start)
    setTimeout(() => { delete el.dataset.moved })
    if (on && p.type === 'pointerup' && (day || step)) { const t = start(); store.saveEvent({ ...e, start: t, end: t + e.end - e.start }); store.toast(`Přesunuto na ${fmtDateTime(t)}`) }
  }
  addEventListener('pointermove', drag); addEventListener('pointerup', end); addEventListener('pointercancel', end)
}
/** Týden a den po hodinách. */
function Hours({ days, events, open }: { days: Date[]; events: CalendarEvent[]; open: (d: Date) => void }) {
  const s = useStore(), box = useRef<HTMLDivElement>(null), [now, setNow] = useState(Date.now())
  useEffect(() => { box.current!.scrollTop = 7 * HOUR; const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t) }, [])
  const long = (e: CalendarEvent) => e.allDay || e.end - e.start >= DAY, pos = (t: number, d: Date) => { if (t <= +d) return 0; if (t >= +dayOf(d, 1)) return 24 * HOUR; const x = new Date(t); return (x.getHours() + x.getMinutes() / 60) * HOUR }
  const cols = { gridTemplateColumns: `52px repeat(${days.length},minmax(0,1fr))` }, today = dayKey(now)
  return <div className="hours" ref={box}>
    <div className="hhead" style={cols}><span />{days.map(d => <div key={+d} className={dayKey(+d) === today ? 'today' : ''}>
      {days.length > 1 && <button className="hday" title="Zobrazit den" onClick={() => open(d)}>{cs(d, { weekday: 'short' })} <b>{d.getDate()}</b></button>}
      {events.filter(e => long(e) && on(e, d)).map(e => <EventButton key={`${e.id}${e.start}`} e={e} d={d} />)}</div>)}</div>
    <div className="hgrid" style={{ ...cols, height: 24 * HOUR }}>
      <div className="axis">{Array.from({ length: 23 }, (_, h) => <span key={h} style={{ top: (h + 1) * HOUR }}>{h + 1}:00</span>)}</div>
      {days.map(d => <div key={+d} className="hcol" title="Kliknutím přidáš událost" onClick={e => { const half = Math.floor((e.clientY - e.currentTarget.getBoundingClientRect().top) / e.currentTarget.getBoundingClientRect().height * 48); s.newEvent(+new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, half * 30), undefined, true) }}>
        {columns(events.filter(e => !long(e) && on(e, d))).map(({ e, col, cols }) => { const top = pos(e.start, d), height = Math.max(pos(e.end, d) - top, HOUR / 2) - 2; return <EventButton key={`${e.id}${e.start}`} e={e} d={d} grab={x => move(e, days.length, x)} className={height < 36 ? 'timed short' : 'timed'} style={{ top, height, left: `calc(${100 * col / cols}% + 2px)`, width: `calc(${100 / cols}% - 4px)` }} /> })}
        {dayKey(+d) === today && <i className="now" style={{ top: pos(now, d) }} />}</div>)}
    </div></div>
}

export function EventDialog({ event }: { event: CalendarEvent }) {
  const s = useStore(), [e, set] = useState(event)
  const close = () => s.set({ event: undefined }), bad = !(e.end > e.start)
  const date = (v: string, k: 'start' | 'end') => { const t = new Date(v).getTime(); if (!t) return; set(k === 'start' ? { ...e, start: t, end: t + Math.max(e.end - e.start, 0) } : { ...e, end: t }) }
  return <Modal title="Událost" close={close}>
    <label>Název<input value={e.title} onChange={x => set({ ...e, title: x.target.value })} /></label>
    <label className="inline"><input type="checkbox" checked={!!e.allDay} onChange={x => { const on = x.target.checked, a = new Date(e.start), z = new Date(Math.max(e.end - 1, e.start)); set(on ? { ...e, allDay: true, start: +new Date(a.getFullYear(), a.getMonth(), a.getDate()), end: +new Date(z.getFullYear(), z.getMonth(), z.getDate() + 1) } : { ...e, allDay: undefined, start: e.start + 9 * 3_600_000, end: e.start + 10 * 3_600_000 }) }} />Celý den</label>
    {e.allDay ? <><label>Začátek<input type="date" value={toInput(e.start).slice(0, 10)} onChange={x => date(`${x.target.value}T00:00`, 'start')} /></label>
      <label>Konec<input type="date" value={toInput(e.end - 1).slice(0, 10)} onChange={x => { const d = new Date(`${x.target.value}T00:00`); if (+d) set({ ...e, end: +new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1) }) }} /></label></>
      : <><label>Začátek<input type="datetime-local" value={toInput(e.start)} onChange={x => date(x.target.value, 'start')} /></label>
        <label>Konec<input type="datetime-local" value={toInput(e.end)} onChange={x => date(x.target.value, 'end')} /></label></>}
    <label>Opakovat<select value={e.repeat ?? ''} onChange={x => set({ ...e, repeat: (x.target.value || undefined) as CalendarEvent['repeat'], until: undefined })}><option value="">Neopakovat</option><option value="day">Každý den</option><option value="week">Každý týden</option><option value="month">Každý měsíc</option><option value="year">Každý rok</option></select></label>
    <label>Upozornit<select value={e.remind ?? ''} onChange={x => set({ ...e, remind: x.target.value === '' ? undefined : +x.target.value })}><option value="">Neupozorňovat</option>{[[0, 'Při začátku'], [5, '5 minut předem'], [15, '15 minut předem'], [60, 'Hodinu předem'], [1440, 'Den předem']].map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
    {bad && <p className="error">Konec musí být po začátku.</p>}
    <label>Barva<input type="color" value={e.color} onChange={x => set({ ...e, color: x.target.value })} /></label>
    <label>Poznámka<textarea rows={3} value={e.notes} onChange={x => set({ ...e, notes: x.target.value })} /></label>
    <footer>{s.data.events.some(x => x.id === e.id) && <button className="btn danger" onClick={() => { s.change({ events: s.data.events.filter(x => x.id !== e.id) }); close() }}>Smazat</button>}
      {e.messageId && <button className="btn" onClick={() => s.open(e.messageId!)}><MailOpen size={14} />Zpráva</button>}
      <button className="btn primary" disabled={bad || !e.title.trim()} onClick={() => s.saveEvent(e)}>Uložit</button></footer>
  </Modal>
}

export function Tasks() {
  const s = useStore(), [title, setTitle] = useState(''), [due, setDue] = useState('')
  const list = [...s.data.tasks].sort((a, b) => Number(a.done) - Number(b.done) || (a.due ?? Infinity) - (b.due ?? Infinity) || 0)
  return <section className="page"><header><h1>Úkoly</h1></header>
    <form className="addtask" onSubmit={e => { e.preventDefault(); if (!title.trim()) return; s.addTask(title.trim(), due ? new Date(due).getTime() : undefined); setTitle(''); setDue('') }}>
      <input aria-label="Nový úkol" placeholder="Nový úkol" value={title} onChange={e => setTitle(e.target.value)} /><input aria-label="Termín" type="datetime-local" value={due} onChange={e => setDue(e.target.value)} />
      <button className="btn primary" disabled={!title.trim()}><Plus size={14} />Přidat</button></form>
    <ul className="tasks">{list.map(t => <li key={t.id} className={t.done ? 'done' : ''}>
      <label><input type="checkbox" checked={t.done} onChange={() => s.change({ tasks: s.data.tasks.map(x => x.id === t.id ? { ...x, done: !x.done } : x) })} /><span>{t.title}</span></label>
      {t.due && <time className={!t.done && t.due < Date.now() ? 'late' : ''}>{fmtDateTime(t.due)}</time>}
      {t.messageId && <button className="icon" aria-label="Otevřít zprávu" title="Otevřít zprávu" onClick={() => s.open(t.messageId!)}><MailOpen size={16} /></button>}
      <button className="icon" aria-label={`Smazat úkol ${t.title}`} onClick={() => s.change({ tasks: s.data.tasks.filter(x => x.id !== t.id) })}><Trash2 size={16} /></button></li>)}</ul>
    {!list.length && <p className="empty">Žádné úkoly.</p>}</section>
}

export function Rules() {
  const s = useStore()
  const put = (id: string, p: Partial<Rule>) => s.change({ rules: s.data.rules.map(r => r.id === id ? { ...r, ...p } : r) })
  return <>
    <p className="dim">Pravidla se použijí na každou nově přijatou zprávu, když je MailPoint spuštěný.</p>
    {s.data.rules.map(r => <fieldset key={r.id}>
      <div className="line"><input type="checkbox" aria-label="Zapnuto" checked={r.enabled} onChange={e => put(r.id, { enabled: e.target.checked })} /><input aria-label="Název pravidla" value={r.name} onChange={e => put(r.id, { name: e.target.value })} />
        <button className="icon" aria-label={`Smazat pravidlo ${r.name}`} onClick={() => s.change({ rules: s.data.rules.filter(x => x.id !== r.id) })}><Trash2 size={16} /></button></div>
      <div className="line">Když <select aria-label="Pole" value={r.field} onChange={e => put(r.id, { field: e.target.value as Rule['field'] })}><option value="sender">odesílatel</option><option value="subject">předmět</option><option value="body">text</option></select> obsahuje <input aria-label="Hledaný text" value={r.contains} onChange={e => put(r.id, { contains: e.target.value })} /></div>
      <div className="line">Pak <select aria-label="Štítek" value={r.labelId ?? ''} onChange={e => put(r.id, { labelId: e.target.value || undefined })}><option value="">Bez štítku</option>{s.data.labels.map(l => <option key={l.id} value={l.id}>Štítek: {l.name}</option>)}</select>
        <select aria-label="Přesun" value={r.moveTo ?? ''} onChange={e => put(r.id, { moveTo: e.target.value || undefined })}><option value="">Nepřesouvat</option>{(['archive', 'spam', 'trash'] as Role[]).map(f => <option key={f} value={f}>Přesunout: {FOLDERS[f]}</option>)}{s.data.folders?.filter(f => f.key.startsWith('x:')).map(f => <option key={f.accountId + f.key} value={`${f.accountId}|${f.key}`}>{s.account(f.accountId)?.name}: {f.title}</option>)}</select>
        <label className="inline"><input type="checkbox" checked={r.markRead} onChange={e => put(r.id, { markRead: e.target.checked })} />Jako přečtené</label><label className="inline"><input type="checkbox" checked={r.flag} onChange={e => put(r.id, { flag: e.target.checked })} />S příznakem</label></div>
    </fieldset>)}
    <footer><button className={`btn${s.data.rules.length ? '' : ' primary'}`} onClick={() => s.change({ rules: [...s.data.rules, { id: uid(), name: 'Nové pravidlo', enabled: true, field: 'sender', contains: '', markRead: false, flag: false }] })}><Plus size={14} />Přidat pravidlo</button>
      {s.data.rules.length > 0 && <button className="btn primary" onClick={() => s.applyRulesToInbox()}>Použít na doručené</button>}</footer>
  </>
}

export function Labels() {
  const s = useStore()
  return <>
    {s.data.labels.map(l => <div className="line" key={l.id}><input type="color" aria-label={`Barva ${l.name}`} value={l.color} onChange={e => s.change({ labels: s.data.labels.map(x => x.id === l.id ? { ...x, color: e.target.value } : x) })} />
      <input aria-label="Název štítku" value={l.name} onChange={e => s.change({ labels: s.data.labels.map(x => x.id === l.id ? { ...x, name: e.target.value } : x) })} />
      <button className="icon" aria-label={`Smazat štítek ${l.name}`} onClick={() => s.deleteLabel(l.id)}><Trash2 size={16} /></button></div>)}
    <footer><button className="btn" onClick={() => s.change({ labels: [...s.data.labels, { id: uid(), name: 'Nový štítek', color: '#2bb3a3' }] })}><Plus size={14} />Přidat štítek</button></footer>
  </>
}
