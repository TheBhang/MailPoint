import type { CalendarEvent } from './types'
import { uid } from './types'

const DAY = 86_400_000
const shift = (t: number, repeat: NonNullable<CalendarEvent['repeat']>, n: number) => {
  const d = new Date(t), day = d.getDate()
  if (repeat === 'day') d.setDate(day + n)
  if (repeat === 'week') d.setDate(day + 7 * n)
  if (repeat === 'month') d.setMonth(d.getMonth() + n)
  if (repeat === 'year') d.setFullYear(d.getFullYear() + n)
  // 31. v kratším měsíci a 29. 2. v běžném roce se vynechají.
  return (repeat === 'month' || repeat === 'year') && d.getDate() !== day ? undefined : d.getTime()
}
/** Výskyty událostí, které zasahují do daného období, i s opakováním. */
export function occurrences(events: CalendarEvent[], from: number, to: number): CalendarEvent[] {
  return events.flatMap(e => {
    const hits = (start: number, end: number) => start < to && (end > from || start >= from)
    if (!e.repeat) return hits(e.start, e.end) ? [e] : []
    const out: CalendarEvent[] = []
    const [min, max] = { day: [0.95, 1.05], week: [6.95, 7.05], month: [28, 31.05], year: [365, 366.05] }[e.repeat].map(d => d * DAY)
    // Staré události se neprocházejí od začátku; první výskyt se odhadne.
    for (let n = Math.max(0, Math.floor((from - e.end) / max)); e.start + n * min < to; n++) {
      const start = shift(e.start, e.repeat, n)
      if (start === undefined) continue
      if (start >= to || (e.until && start > e.until)) break
      const end = start + e.end - e.start
      if (hits(start, end)) out.push({ ...e, start, end })
    }
    return out
  }).sort((a, b) => a.start - b.start)
}

/** Načte události ze souboru .ics. Časy s názvem pásma bere jako místní. */
export function parseIcs(text: string): { events: CalendarEvent[]; skipped: number } {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)
  const events: CalendarEvent[] = []
  let cur: Record<string, { value: string; date: boolean }> | undefined, skipped = 0, nested = 0
  const time = (p?: { value: string }) => {
    const m = p?.value.match(/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/)
    if (!m) return
    const [y, mo, d, h, mi, s] = m.slice(1, 7).map(x => Number(x ?? 0))
    return m[7] ? Date.UTC(y, mo - 1, d, h, mi, s) : new Date(y, mo - 1, d, h, mi, s).getTime()
  }
  const clean = (s = '') => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1')
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = {}; nested = 0; continue }
    if (!cur) continue
    if (line === 'END:VEVENT') {
      const start = time(cur.DTSTART), rule = cur.RRULE?.value, freq = rule?.match(/FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)/)?.[1]
      const allDay = !!cur.DTSTART?.date
      const dur = cur.DURATION?.value.match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/)
      const span = dur ? ((+(dur[1] ?? 0) * 7 + +(dur[2] ?? 0)) * 24 + +(dur[3] ?? 0)) * 3_600_000 + +(dur[4] ?? 0) * 60_000 : allDay ? DAY : 0
      // Složitější opakování neumíme, proto událost raději nahlásit než ukázat špatně.
      const simple = !rule || (freq && !/INTERVAL=(?!1\b)|COUNT=|BYSETPOS|BYDAY=[^;]*,|BYDAY=-?\d/.test(rule) && !cur.EXDATE)
      if (start === undefined || cur['RECURRENCE-ID'] || !simple) skipped++
      else {
        const until = time({ value: rule?.match(/UNTIL=([^;]+)/)?.[1] ?? '' })
        events.push({
          id: cur.UID ? `ics:${cur.UID.value}` : uid(), title: clean(cur.SUMMARY?.value) || '(bez názvu)', start, end: Math.max(time(cur.DTEND) ?? start + span, start + (allDay ? DAY : 0)),
          notes: [clean(cur.LOCATION?.value), clean(cur.DESCRIPTION?.value)].filter(Boolean).join('\n'), color: '#4c8df6',
          ...(allDay && { allDay }), ...(freq && { repeat: ({ DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' } as const)[freq as 'DAILY'], until }),
        })
      }
      cur = undefined; continue
    }
    if (line.startsWith('BEGIN:')) nested++
    else if (line.startsWith('END:')) nested--
    else if (!nested) {
      const m = line.match(/^([A-Z-]+)((?:;[^:"]*(?:"[^"]*")?)*):(.*)$/)
      if (m) cur[m[1]] = { value: m[3], date: /VALUE=DATE(?!-)/.test(m[2]) }
    }
  }
  return { events, skipped }
}

/** Rozdělí překrývající se události vedle sebe. */
export function columns(events: CalendarEvent[]): { e: CalendarEvent; col: number; cols: number }[] {
  const out: { e: CalendarEvent; col: number; cols: number }[] = []
  let group: typeof out = [], ends: number[] = []
  const close = () => { group.forEach(x => { x.cols = ends.length }); out.push(...group); group = []; ends = [] }
  for (const e of [...events].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (group.length && ends.every(t => t <= e.start)) close()
    // Krátká událost se kreslí aspoň půlhodinová, tak ať přes ni nic neleží.
    const end = Math.max(e.end, e.start + 30 * 60_000), free = ends.findIndex(t => t <= e.start), col = free < 0 ? ends.length : free
    ends[col] = end
    group.push({ e, col, cols: 1 })
  }
  close()
  return out
}
export function toIcs(events: CalendarEvent[]) {
  const p = (n: number, l = 2) => String(n).padStart(l, '0'), esc = (s: string) => s.replace(/([\\,;])/g, '\\$1').replace(/\r?\n/g, '\\n')
  const day = (t: number) => { const d = new Date(t); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` }
  const local = (t: number) => { const d = new Date(t); return `${day(t)}T${p(d.getHours())}${p(d.getMinutes())}00` }
  const utc = (t: number) => new Date(t).toISOString().replace(/[-:]|\.\d+/g, '')
  const freq = { day: 'DAILY', week: 'WEEKLY', month: 'MONTHLY', year: 'YEARLY' }
  // Opakované události mají místní čas, aby se jim při změně času neposunula hodina.
  const when = (k: string, t: number, e: CalendarEvent) => e.allDay ? `${k};VALUE=DATE:${day(t)}` : `${k}:${e.repeat ? local(t) : utc(t)}`
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MailPoint//CS', ...events.flatMap(e => ['BEGIN:VEVENT', `UID:${esc(e.id.replace(/^ics:/, ''))}`, `DTSTAMP:${utc(Date.now())}`, `SUMMARY:${esc(e.title)}`, when('DTSTART', e.start, e), when('DTEND', e.end, e),
    ...(e.repeat ? [`RRULE:FREQ=${freq[e.repeat]}${e.until ? `;UNTIL=${e.allDay ? day(e.until) : local(e.until)}` : ''}`] : []), ...(e.notes ? [`DESCRIPTION:${esc(e.notes)}`] : []), 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n') + '\r\n'
}
