import { useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, MailOpen, Plus, Repeat, Trash2, Upload } from 'lucide-react'
import { occurrences, parseIcs } from './core/calendar'
import { fmtDateTime } from './core/store'
import { FOLDERS, uid, type CalendarEvent, type Role, type Rule } from './core/types'
import { dayKey, Modal, time, toInput, useStore } from './ui'

export function Calendar() {
  const s = useStore()
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1) })
  const shift = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1))
  const sunday = s.opt('sunday'), lead = (month.getDay() + (sunday ? 0 : 6)) % 7, names = ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne']
  const days = Array.from({ length: 42 }, (_, i) => new Date(month.getFullYear(), month.getMonth(), 1 - lead + i))
  const file = useRef<HTMLInputElement>(null)
  const load = async (f?: File) => {
    if (!f) return
    const { events, skipped } = parseIcs(await f.text())
    if (events.length) s.importEvents(events)
    s.toast(events.length || skipped ? `Načteno událostí: ${events.length}${skipped ? `. Vynecháno kvůli složitému opakování: ${skipped}` : ''}` : 'V souboru nejsou žádné události.')
  }
  const all = occurrences(s.data.events, +days[0], +days[41] + 90_000_000)
  const endOf = (d: Date) => +new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)
  return <section className="page"><header><h1>{month.toLocaleDateString('cs-CZ', { month: 'long', year: 'numeric' })}</h1>
    <button className="icon" aria-label="Předchozí měsíc" onClick={() => shift(-1)}><ChevronLeft size={18} /></button>
    <button className="btn small" onClick={() => { const d = new Date(); setMonth(new Date(d.getFullYear(), d.getMonth(), 1)) }}>Dnes</button>
    <button className="icon" aria-label="Další měsíc" onClick={() => shift(1)}><ChevronRight size={18} /></button>
    <button className="btn" title="Načíst kalendář ze souboru .ics" onClick={() => file.current?.click()}><Upload size={14} />Importovat</button><input ref={file} type="file" accept=".ics,text/calendar" hidden onChange={e => { void load(e.target.files?.[0]); e.target.value = '' }} />
    <button className="btn primary" onClick={() => s.newEvent()}><Plus size={14} />Událost</button></header>
    <div className="week">{(sunday ? ['Ne', ...names.slice(0, 6)] : names).map(d => <span key={d}>{d}</span>)}</div>
    <div className="month">{days.map(d => <div key={+d} className={`day${d.getMonth() !== month.getMonth() ? ' other' : ''}${dayKey(+d) === dayKey(Date.now()) ? ' today' : ''}`}>
      <button className="num" aria-label={`Přidat událost ${d.toLocaleDateString('cs-CZ')}`} onClick={() => s.newEvent(+d)}>{d.getDate()}</button>
      {all.filter(e => e.start < endOf(d) && (e.end > +d || e.start >= +d)).map(e => <button key={`${e.id}${e.start}`} className="event" style={{ borderColor: e.color }} title={e.title} onClick={() => s.set({ event: s.data.events.find(x => x.id === e.id) })}>{!e.allDay && <span>{time(e.start)}</span>} {e.repeat && <Repeat size={10} />} {e.title}</button>)}
    </div>)}</div></section>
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
