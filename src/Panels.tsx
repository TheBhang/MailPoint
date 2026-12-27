import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, MailOpen, MoreHorizontal, Plus, Repeat, Trash2, Upload, X } from 'lucide-react'
import { columns, occurrences, parseIcs, restart, toIcs } from './core/calendar'
import type { Options } from './core/options'
import { AddressInput } from './Compose'
import { bare } from './core/contacts'
import { fmtDateTime, splitList, validRecipients } from './core/store'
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
    s.toast(events.length || skipped ? `Načteno událostí: ${events.length}${skipped ? `. Vynecháno kvůli neobvyklému opakování: ${skipped}` : ''}` : 'V souboru nejsou žádné události.')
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
const EventButton = ({ e, d, style, className = '', grab, size }: { size?: (x: React.PointerEvent<HTMLElement>) => void; e: CalendarEvent; d?: Date; style?: React.CSSProperties; className?: string; grab?: (x: React.PointerEvent<HTMLButtonElement>) => void }) => {
  const s = useStore()
  return <button className={`event ${className}`} style={{ borderColor: e.color, ...style }} title={`${e.title}${e.allDay ? '' : `, ${time(e.start)}–${time(e.end)}`}${e.place ? `, ${e.place}` : ''}`} onPointerDown={grab} onClick={x => { x.stopPropagation(); if (x.currentTarget.dataset.moved) { delete x.currentTarget.dataset.moved; return } s.set({ event: s.data.events.find(y => y.id === e.id), occurrence: e.repeat ? e.start : undefined }) }}>
    <div className="in">{!e.allDay && (!d || e.start >= +d) && <span>{time(e.start)}</span>} {e.repeat && <Repeat size={10} />} {e.title}</div>{size && <i className="size" title="Změnit délku" onPointerDown={size} />}</button>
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
  if (down.button || store.readOnly(e) || e.guests) return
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
    if (on && p.type === 'pointerup' && (day || step)) { const t = start(); const to = { start: t, end: t + e.end - e.start }; if (e.repeat) store.saveOne(e.id, e.start, to); else store.saveEvent({ ...e, ...to }); store.toast(`${e.repeat ? 'Tento výskyt přesunut' : 'Přesunuto'} na ${fmtDateTime(t)}`) }
  }
  addEventListener('pointermove', drag); addEventListener('pointerup', end); addEventListener('pointercancel', end)
}
/** Tažení spodního okraje mění konec po čtvrthodinách. */
function stretch(e: CalendarEvent, down: React.PointerEvent<HTMLElement>) {
  if (down.button) return
  down.stopPropagation(); down.preventDefault()
  const el = down.currentTarget.parentElement as HTMLElement, y = down.clientY, height = el.style.height, tall = el.offsetHeight, top = new Date(e.start), left = 24 * 60 - top.getHours() * 60 - top.getMinutes()
  let end = e.end
  el.dataset.moved = '1'; el.classList.add('dragging')
  const label = el.querySelector('span'), text = label?.textContent
  const drag = (p: PointerEvent) => {
    const mins = Math.min(left, Math.max(15, Math.round(((e.end - e.start) / 60_000 + (p.clientY - y) / HOUR * 60) / 15) * 15))
    end = e.start + mins * 60_000; el.style.height = `${Math.max(14, tall + (end - e.end) / 3_600_000 * HOUR)}px`
    if (label) label.textContent = `${time(e.start)}–${time(end)}`
  }
  const stop = (p: PointerEvent) => {
    removeEventListener('pointermove', drag); removeEventListener('pointerup', stop); removeEventListener('pointercancel', stop)
    el.classList.remove('dragging'); el.style.height = height; if (label) label.textContent = text ?? ''
    setTimeout(() => { delete el.dataset.moved })
    if (p.type === 'pointerup' && end !== e.end) { if (e.repeat) store.saveOne(e.id, e.start, { start: e.start, end }); else store.saveEvent({ ...e, end }); store.toast(`Konec v ${time(end)}`) }
  }
  addEventListener('pointermove', drag); addEventListener('pointerup', stop); addEventListener('pointercancel', stop)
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
        {columns(events.filter(e => !long(e) && on(e, d))).map(({ e, col, cols }) => { const top = pos(e.start, d), height = Math.max(pos(e.end, d) - top, HOUR / 2) - 2; return <EventButton key={`${e.id}${e.start}`} e={e} d={d} grab={x => move(e, days.length, x)} size={!s.readOnly(e) && !e.guests && e.end <= +dayOf(d, 1) && e.start >= +d ? x => stretch(e, x) : undefined} className={height < 36 ? 'timed short' : 'timed'} style={{ top, height, left: `calc(${100 * col / cols}% + 2px)`, width: `calc(${100 / cols}% - 4px)` }} /> })}
        {dayKey(+d) === today && <i className="now" style={{ top: pos(now, d) }} />}</div>)}
    </div></div>
}

const STATUS: Record<string, string> = { ACCEPTED: 'přijde', DECLINED: 'nepřijde', TENTATIVE: 'možná' }
export function EventDialog({ event }: { event: CalendarEvent }) {
  // U opakování jde upravit jeden výskyt, nebo celou řadu. Jeden výskyt je běžnější.
  const s = useStore(), at = event.repeat ? s.ui.occurrence : undefined, [one, setOne] = useState(at !== undefined && !s.readOnly(event))
  const only = (): CalendarEvent => ({ ...event, start: at!, end: event.allDay ? +dayOf(new Date(at!), Math.round((event.end - event.start) / DAY)) : at! + event.end - event.start, repeat: undefined })
  const [e, set] = useState(() => one ? only() : event), [guests, setGuests] = useState((event.guests ?? []).map(g => g.address).join(', ')), [busy, setBusy] = useState(false)
  const wrong = splitList(guests).length > 0 && !validRecipients(guests), meeting = !one && s.live, had = !!event.guests?.length
  const post = (work: Promise<unknown>, what: string) => { setBusy(true); work.catch(x => s.toast(`${what} ${x instanceof Error ? x.message : x}`)).finally(() => setBusy(false)) }
  const save = () => {
    const next = { ...e, title: e.title.trim(), place: e.place?.trim() || undefined }
    if (one) return post(s.saveOneWithGuests(event, at!, next), 'Změna neodešla, termín zůstal, jak byl.')
    const list = meeting ? [...new Set(splitList(guests).map(x => bare(x)))].map(address => event.guests?.find(g => g.address === address) ?? { address, name: s.person(address)?.name ?? s.book.find(c => c.address === address)?.name }) : []
    if (!list.length && !had) return s.saveEvent(next)
    post(s.saveWithGuests({ ...next, guests: list, host: e.host ?? s.sender() }), 'Pozvánka neodešla, událost není uložená.')
  }
  const cancel = () => had ? post(s.cancelWithGuests(event), 'Zrušení neodešlo, událost zůstala.') : s.removeEvent(event)
  const close = () => s.set({ event: undefined }), bad = !(e.end > e.start), locked = s.readOnly(event), cals = s.places('events')
  const date = (v: string, k: 'start' | 'end') => { const t = new Date(v).getTime(); if (!t) return; set(k === 'start' ? restart(e, t, t + Math.max(e.end - e.start, 0)) : { ...e, end: t }) }
  return <Modal title="Událost" close={close}>
    {at !== undefined && !locked && <div className="views scope" role="group" aria-label="Co upravit">{([[true, `Jen ${new Date(at).toLocaleDateString('cs-CZ')}`], [false, 'Celá řada']] as [boolean, string][]).map(([v, t]) => <button type="button" key={t} aria-pressed={one === v} className={one === v ? 'on' : ''} onClick={() => { setOne(v); set(v ? only() : event) }}>{t}</button>)}</div>}
    {locked && <p className="dim">Tenhle kalendář je jen pro čtení.</p>}
    <label>Název<input value={e.title} onChange={x => set({ ...e, title: x.target.value })} /></label>
    <label>Místo<input value={e.place ?? ''} onChange={x => set({ ...e, place: x.target.value })} /></label>
    <label className="inline"><input type="checkbox" checked={!!e.allDay} onChange={x => { const on = x.target.checked, a = new Date(e.start), z = new Date(Math.max(e.end - 1, e.start)); set(on ? { ...restart(e, +new Date(a.getFullYear(), a.getMonth(), a.getDate()), +new Date(z.getFullYear(), z.getMonth(), z.getDate() + 1)), allDay: true } : { ...restart(e, e.start + 9 * 3_600_000, e.start + 10 * 3_600_000), allDay: undefined }) }} />Celý den</label>
    {e.allDay ? <><label>Začátek<input type="date" value={toInput(e.start).slice(0, 10)} onChange={x => date(`${x.target.value}T00:00`, 'start')} /></label>
      <label>Konec<input type="date" value={toInput(e.end - 1).slice(0, 10)} onChange={x => { const d = new Date(`${x.target.value}T00:00`); if (+d) set({ ...e, end: +new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1) }) }} /></label></>
      : <><label>Začátek<input type="datetime-local" value={toInput(e.start)} onChange={x => date(x.target.value, 'start')} /></label>
        <label>Konec<input type="datetime-local" value={toInput(e.end)} onChange={x => date(x.target.value, 'end')} /></label></>}
    {!one && e.at === undefined && <label>Opakovat<select value={e.repeat ?? ''} onChange={x => set({ ...e, repeat: (x.target.value || undefined) as CalendarEvent['repeat'], until: undefined, every: undefined, days: undefined, nth: undefined, count: undefined, skip: undefined })}><option value="">Neopakovat</option><option value="day">Každý den</option><option value="week">Každý týden</option><option value="month">Každý měsíc</option><option value="year">Každý rok</option></select></label>}
    {e.repeat && <>
      <label>{{ day: 'Po dnech', week: 'Po týdnech', month: 'Po měsících', year: 'Po letech' }[e.repeat]}<input type="number" min={1} max={99} value={e.every ?? 1} onChange={x => { const n = Math.min(99, Math.floor(+x.target.value)); set({ ...e, every: n > 1 ? n : undefined }) }} /></label>
      {e.repeat === 'week' && <div className="wdays" role="group" aria-label="Dny v týdnu">{[1, 2, 3, 4, 5, 6, 0].map(d => { const first = new Date(e.start).getDay(), days = e.days ?? [first], on = days.includes(d); return <button type="button" key={d} aria-pressed={on} className={on ? 'on' : ''} disabled={d === first && on} onClick={() => { const next = on ? days.filter(x => x !== d) : [...days, d]; set({ ...e, days: next.length > 1 ? next : undefined }) }}>{['ne', 'po', 'út', 'st', 'čt', 'pá', 'so'][d]}</button> })}</div>}
      {e.repeat === 'month' && <label>V měsíci<select value={e.nth ?? 0} onChange={x => set({ ...e, nth: +x.target.value || undefined })}><option value={0}>{new Date(e.start).getDate()}. den</option><option value={Math.ceil(new Date(e.start).getDate() / 7)}>{Math.ceil(new Date(e.start).getDate() / 7)}. {cs(new Date(e.start), { weekday: 'long' })}</option>{(e.nth === -1 || new Date(e.start + 7 * DAY).getMonth() !== new Date(e.start).getMonth()) && <option value={-1}>poslední {cs(new Date(e.start), { weekday: 'long' })}</option>}</select></label>}
      <label>Opakovat do<input type="date" value={e.until ? toInput(e.until).slice(0, 10) : ''} onChange={x => { const d = new Date(`${x.target.value}T23:59:59`); set({ ...e, until: +d || undefined, count: undefined }) }} /></label>
      {e.count && <p className="dim">Opakuje se {e.count}×.</p>}</>}
    <label>Upozornit<select value={e.remind ?? ''} onChange={x => set({ ...e, remind: x.target.value === '' ? undefined : +x.target.value })}><option value="">Neupozorňovat</option>{[[0, 'Při začátku'], [5, '5 minut předem'], [15, '15 minut předem'], [60, 'Hodinu předem'], [1440, 'Den předem'], ...(![0, 5, 15, 60, 1440].includes(e.remind ?? 0) ? [[e.remind!, `${e.remind} minut předem`]] : [])].map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
    {meeting && <><AddressInput label="Pozvat" value={guests} put={setGuests} invalid={wrong} />
      {had && <div className="guests">{event.guests!.map(g => <span className="dim" key={g.address}>{g.name || g.address}: {STATUS[g.status ?? ''] ?? 'neodpověděl(a)'}</span>)}</div>}
      {guests.trim() && s.data.accounts.length > 1 && <label>Pozvat z<select value={e.host ?? s.sender()} disabled={had} onChange={x => set({ ...e, host: x.target.value })}>{s.data.accounts.map(a => <option key={a.id} value={a.id}>{a.address}</option>)}</select></label>}</>}
    {(cals.length > 0 || e.cal) && !locked && !one && <label>Kalendář<select value={e.cal ?? ''} onChange={x => { const tone = (id?: string) => cals.find(r => r.id === id)?.color, cal = x.target.value || undefined; set({ ...e, cal, ...([s.opt('eventColor'), tone(e.cal)].includes(e.color) && { color: tone(cal) ?? s.opt('eventColor') }) }) }}>{cals.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}<option value="">Jen v tomto počítači</option></select></label>}
    {bad && <p className="error">Konec musí být po začátku.</p>}
    <label>Barva<input type="color" value={e.color} onChange={x => set({ ...e, color: x.target.value })} /></label>
    <label>Poznámka<textarea rows={3} value={e.notes} onChange={x => set({ ...e, notes: x.target.value })} /></label>
    <footer>{s.data.events.some(x => x.id === e.id) && <Fragment>{!locked && (one ? <button className="btn danger" disabled={busy} onClick={() => post(s.skipOneWithGuests(event, at!), 'Zrušení neodešlo, termín zůstal.')}>{had ? 'Zrušit termín' : 'Smazat výskyt'}</button> : <button className="btn danger" disabled={busy} onClick={cancel}>{had ? 'Zrušit schůzku' : 'Smazat'}</button>)}</Fragment>}
      {e.messageId && <button className="btn" onClick={() => s.open(e.messageId!)}><MailOpen size={14} />Zpráva</button>}
      <button className="btn primary" disabled={bad || locked || busy || meeting && wrong || !e.title.trim()} onClick={save}>{busy ? 'Posílám…' : one ? had ? 'Uložit a poslat' : 'Uložit' : meeting && (guests.trim() || had) ? 'Uložit a poslat' : 'Uložit'}</button></footer>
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

const FIELDS = <><option value="sender">odesílatel</option><option value="to">příjemce</option><option value="subject">předmět</option><option value="body">text</option></>
export function Rules() {
  const s = useStore()
  const put = (id: string, p: Partial<Rule>) => s.change({ rules: s.data.rules.map(r => r.id === id ? { ...r, ...p } : r) })
  return <>
    <p className="dim">Pravidla se použijí na každou nově přijatou zprávu, když je MailPoint spuštěný.</p>
    {s.data.rules.map(r => <fieldset key={r.id}>
      <div className="line"><input type="checkbox" aria-label="Zapnuto" checked={r.enabled} onChange={e => put(r.id, { enabled: e.target.checked })} /><input aria-label="Název pravidla" value={r.name} onChange={e => put(r.id, { name: e.target.value })} />
        <button className="icon" aria-label={`Smazat pravidlo ${r.name}`} onClick={() => s.change({ rules: s.data.rules.filter(x => x.id !== r.id) })}><Trash2 size={16} /></button></div>
      <div className="line">Když <select aria-label="Pole" value={r.field} onChange={e => put(r.id, { field: e.target.value as Rule['field'] })}>{FIELDS}</select> obsahuje <input aria-label="Hledaný text" placeholder="Více možností odděl středníkem" value={r.contains} onChange={e => put(r.id, { contains: e.target.value })} />{r.not === undefined && <button className="btn small" onClick={() => put(r.id, { not: '', notField: 'subject' })}><Plus size={14} />Výjimka</button>}</div>
      {r.not !== undefined && <div className="line">Kromě, když <select aria-label="Pole výjimky" value={r.notField ?? 'subject'} onChange={e => put(r.id, { notField: e.target.value as Rule['field'] })}>{FIELDS}</select> obsahuje <input aria-label="Text výjimky" value={r.not} onChange={e => put(r.id, { not: e.target.value })} /><button className="icon" title="Odebrat výjimku" aria-label="Odebrat výjimku" onClick={() => put(r.id, { not: undefined, notField: undefined })}><X size={15} /></button></div>}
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
