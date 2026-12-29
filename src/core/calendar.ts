import type { CalendarEvent, Guest, Task } from './types'
import { uid } from './types'

const DAY = 86_400_000
const mid = (y: number, m: number, d: number, t: Date) => new Date(y, m, d, t.getHours(), t.getMinutes(), t.getSeconds())
/** Kolikátý den svého jména v měsíci to je; záporně od konce. */
const nthDay = (y: number, m: number, week: number, nth: number) => {
  const first = new Date(y, m, 1), count = new Date(y, m + 1, 0).getDate(), a = 1 + (week - first.getDay() + 7) % 7
  const d = nth > 0 ? a + (nth - 1) * 7 : a + (Math.floor((count - a) / 7) + nth + 1) * 7
  return d >= 1 && d <= count ? d : undefined
}
/** Začátky výskytů v n-tém opakování; 31. v kratším měsíci a 29. 2. v běžném roce se vynechají. */
function step(e: CalendarEvent, n: number): number[] {
  const t = new Date(e.start), k = n * (e.every ?? 1), y = t.getFullYear(), m = t.getMonth(), d = t.getDate()
  if (e.repeat === 'day') return [+mid(y, m, d + k, t)]
  if (e.repeat === 'week') {
    if (!e.days?.length) return [+mid(y, m, d + 7 * k, t)]
    const monday = d - (t.getDay() + 6) % 7
    return e.days.map(w => (w + 6) % 7).sort((a, b) => a - b).map(w => +mid(y, m, monday + w + 7 * k, t)).filter(x => x >= e.start)
  }
  const at = e.repeat === 'month' ? new Date(y, m + k, 1) : new Date(y + k, m, 1)
  if (e.nth) { const day = nthDay(at.getFullYear(), at.getMonth(), t.getDay(), e.nth); return day ? [+mid(at.getFullYear(), at.getMonth(), day, t)] : [] }
  const x = mid(at.getFullYear(), at.getMonth(), d, t)
  return x.getDate() === d ? [+x] : []
}
/** Výskyty událostí, které zasahují do daného období, i s opakováním. */
export function occurrences(events: CalendarEvent[], from: number, to: number): CalendarEvent[] {
  return events.flatMap(e => {
    const hits = (start: number, end: number) => start < to && (end > from || start >= from)
    if (!e.repeat) return hits(e.start, e.end) ? [e] : []
    const out: CalendarEvent[] = [], skip = new Set(e.skip), k = e.every ?? 1
    const [min, max] = { day: [0.95, 1.05], week: [6.95, 7.05], month: [27.9, 31.05], year: [364.9, 366.05] }[e.repeat].map(d => d * DAY * k)
    // Staré události se neprocházejí od začátku; první výskyt se odhadne. Daný počet se ale musí odpočítat.
    let left = e.count ?? Infinity
    for (let n = e.count ? 0 : Math.max(0, Math.floor((from - e.end) / max) - 1); left > 0 && e.start + n * min - 7 * DAY - (e.nth ? 31 * DAY : 0) < to; n++) {
      for (const start of step(e, n)) {
        if (left-- <= 0 || e.until && start > e.until) return out
        const end = e.allDay ? +new Date(new Date(start).getFullYear(), new Date(start).getMonth(), new Date(start).getDate() + Math.round((e.end - e.start) / DAY)) : start + e.end - e.start
        if (!skip.has(start) && hits(start, end)) out.push({ ...e, start, end })
      }
    }
    return out
  }).sort((a, b) => a.start - b.start)
}

// Čtení .ics
/** Vlastnost bez parametrů, její parametry a hodnota. */
interface Prop { name: string; params: string; value: string; line: string }
interface Block { kind: string; props: Prop[]; inner: Block[] }
export const unfold = (text: string) => text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/).filter(Boolean)
const prop = (line: string): Prop | undefined => { const m = line.match(/^([\w-]+)((?:;[^:"]*(?:"[^"]*"[^:";]*)*)*):(.*)$/s); return m ? { name: m[1].toUpperCase(), params: m[2], value: m[3], line } : undefined }
function blocks(text: string): Block {
  const root: Block = { kind: '', props: [], inner: [] }, stack = [root]
  for (const line of unfold(text)) {
    const p = prop(line), top = stack[stack.length - 1]
    if (!p) continue
    if (p.name === 'BEGIN') { const b = { kind: p.value.trim().toUpperCase(), props: [], inner: [] }; top.inner.push(b); stack.push(b) }
    else if (p.name === 'END') { if (stack.length > 1) stack.pop() } else top.props.push(p)
  }
  return root
}
const all = (b: Block, kind: string): Block[] => b.inner.flatMap(x => x.kind === kind ? [x] : all(x, kind))
const get = (b: Block, name: string) => b.props.find(p => p.name === name)
const clean = (s = '') => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1')
const param = (p: Prop | undefined, name: string) => p?.params.match(new RegExp(`;${name}=(?:"([^"]*)"|([^;:]*))`, 'i'))?.slice(1).find(x => x !== undefined)

/** Outlook píše vlastní názvy pásem. */
const ZONES: Record<string, string> = { 'Central Europe Standard Time': 'Europe/Prague', 'Central European Standard Time': 'Europe/Warsaw', 'W. Europe Standard Time': 'Europe/Berlin', 'Romance Standard Time': 'Europe/Paris', 'GMT Standard Time': 'Europe/London', 'E. Europe Standard Time': 'Europe/Bucharest', 'FLE Standard Time': 'Europe/Kiev', 'Eastern Standard Time': 'America/New_York', 'Central Standard Time': 'America/Chicago', 'Pacific Standard Time': 'America/Los_Angeles', UTC: 'UTC' }
const formats = new Map<string, Intl.DateTimeFormat | null>()
function offset(t: number, tz: string): number | undefined {
  if (!formats.has(tz)) { try { formats.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })) } catch { formats.set(tz, null) } }
  const f = formats.get(tz)
  if (!f) return
  const v = Object.fromEntries(f.formatToParts(t).map(p => [p.type, Number(p.value)]))
  return Date.UTC(v.year, v.month - 1, v.day, v.hour % 24, v.minute, v.second) - t
}
/** Čas v daném pásmu; neznámé pásmo a čas bez pásma se bere jako místní. */
function time(value: string | undefined, tzid?: string): number | undefined {
  const m = value?.trim().match(/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/)
  if (!m) return
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(x => Number(x ?? 0)), utc = Date.UTC(y, mo - 1, d, h, mi, s)
  if (m[7]) return utc
  const tz = tzid && m[4] !== undefined ? ZONES[tzid] ?? tzid.match(/([A-Z][\w+-]*\/[\w/+-]+)$/)?.[1] ?? tzid : undefined, off = tz ? offset(utc, tz) : undefined
  if (tz && off !== undefined) { const t = utc - off; return utc - offset(t, tz)! }
  return +new Date(y, mo - 1, d, h, mi, s)
}
const when = (p?: Prop) => time(p?.value, param(p, 'TZID'))
const WEEK = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
const FREQ = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' } as const
type Repeat = Pick<CalendarEvent, 'repeat' | 'every' | 'days' | 'nth' | 'count' | 'until'>
/** Opakování, které neumíme přesně, se vrátí jako undefined, aby se událost neukázala ve špatný den. */
function rule(text: string, start: number, allDay: boolean, tzid?: string): Repeat | undefined {
  const r: Record<string, string> = Object.fromEntries(text.split(';').filter(Boolean).map(x => x.toUpperCase().split('='))), t = new Date(start), freq = (FREQ as Record<string, CalendarEvent['repeat']>)[r.FREQ]
  if (!freq || Object.keys(r).some(k => !['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'WKST', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'BYSETPOS'].includes(k))) return
  const out: Repeat = { repeat: freq }, every = Number(r.INTERVAL ?? 1), by = r.BYDAY?.split(',')
  if (every > 1) out.every = every
  if (r.COUNT) out.count = Number(r.COUNT)
  if (r.UNTIL) { const u = time(r.UNTIL, tzid); out.until = u !== undefined && !allDay && !r.UNTIL.includes('T') ? u + DAY - 1000 : u }
  if (r.BYMONTHDAY && (r.BYMONTHDAY !== String(t.getDate()) || freq === 'week' || freq === 'day')) return
  if (r.BYMONTH && (r.BYMONTH !== String(t.getMonth() + 1) || freq !== 'year')) return
  if (r.BYSETPOS && (by?.length !== 1 || freq === 'week' || freq === 'day')) return
  if (by) {
    if (freq === 'day' || freq === 'week') {
      const days = by.map(x => WEEK.indexOf(x))
      if (days.includes(-1) || freq === 'day' && every > 1) return
      out.repeat = 'week'
      if (days.length > 1 || days[0] !== t.getDay()) out.days = days
    } else {
      const m = by.length === 1 && by[0].match(/^([+-]?\d+)?(\w\w)$/), nth = m ? Number(m[1] ?? r.BYSETPOS) : NaN
      if (!m || !nth || Math.abs(nth) > 5 || WEEK.indexOf(m[2]) !== t.getDay() || freq === 'year' && !r.BYMONTH || nthDay(t.getFullYear(), t.getMonth(), t.getDay(), nth) !== t.getDate()) return
      out.nth = nth
    }
  }
  return out
}
function span(s?: string) {
  const m = s?.match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/)
  return m ? (m[1] === '-' ? -1 : 1) * (((+(m[2] ?? 0) * 7 + +(m[3] ?? 0)) * 24 + +(m[4] ?? 0)) * 3_600_000 + +(m[5] ?? 0) * 60_000 + +(m[6] ?? 0) * 1000) : undefined
}
function readEvent(b: Block): CalendarEvent | undefined {
  const at = get(b, 'DTSTART'), start = when(at), text = get(b, 'RRULE')?.value
  if (start === undefined || b.props.filter(p => p.name === 'RRULE').length > 1 || get(b, 'RDATE')) return
  const allDay = /^\d{8}$/.test(at!.value.trim()), rep = text ? rule(text, start, allDay, param(at, 'TZID')) : {}
  if (!rep) return
  const id = get(b, 'UID')?.value.trim(), rid = when(get(b, 'RECURRENCE-ID'))
  const skip = b.props.filter(p => p.name === 'EXDATE').flatMap(p => p.value.split(',').map(v => time(v, param(p, 'TZID')))).filter((x): x is number => x !== undefined)
  const alarm = b.inner.filter(x => x.kind === 'VALARM').map(x => get(x, 'TRIGGER')).find(p => p && param(p, 'RELATED')?.toUpperCase() !== 'END'), before = span(alarm?.value)
  const place = clean(get(b, 'LOCATION')?.value).trim(), end = when(get(b, 'DTEND')) ?? start + (span(get(b, 'DURATION')?.value) ?? (allDay ? DAY : 0))
  return {
    id: id ? `ics:${id}${rid === undefined ? '' : `#${rid}`}` : uid(), title: clean(get(b, 'SUMMARY')?.value) || '(bez názvu)', start, end: Math.max(end, start + (allDay ? DAY : 0)),
    notes: clean(get(b, 'DESCRIPTION')?.value), color: '#4c8df6', ...(place && { place }), ...(allDay && { allDay }), ...rep, ...(skip.length && { skip }),
    ...(id && { uid: id }), ...(rid !== undefined && { at: rid }), ...(before !== undefined && before <= 0 && { remind: Math.round(-before / 60_000) }),
  }
}
/** Načte události ze souboru .ics. Upravené výskyty opakované události jsou samostatné události. */
export function parseIcs(text: string): { events: CalendarEvent[]; skipped: number } {
  const list = all(blocks(text), 'VEVENT'), events = list.map(readEvent).filter((e): e is CalendarEvent => !!e)
  for (const e of events) if (e.at !== undefined) { const base = events.find(x => x.uid === e.uid && x.at === undefined); if (base?.repeat && !base.skip?.includes(e.at)) base.skip = [...base.skip ?? [], e.at] }
  // Zrušený výskyt nebo celá událost se jen vynechá.
  const live = events.filter(e => !list.some(b => /CANCELLED/i.test(get(b, 'STATUS')?.value ?? '') && get(b, 'UID')?.value.trim() === e.uid && when(get(b, 'RECURRENCE-ID')) === e.at) || !e.uid || /^METHOD:CANCEL/im.test(text))
  return { events: live, skipped: list.length - events.length }
}

/** Nový začátek celé řady. Dny v týdnu, pořadí v měsíci i vynechané výskyty se posunou s ním. */
export function restart(e: CalendarEvent, start: number, end: number): CalendarEvent {
  const a = new Date(e.start), b = new Date(start), days = Math.round((+new Date(b.getFullYear(), b.getMonth(), b.getDate()) - +new Date(a.getFullYear(), a.getMonth(), a.getDate())) / DAY), mins = b.getHours() * 60 + b.getMinutes() - a.getHours() * 60 - a.getMinutes()
  const shift = (t: number) => { const d = new Date(t); return +new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, d.getHours(), d.getMinutes() + mins, d.getSeconds()) }
  return { ...e, start, end, ...(e.skip && { skip: e.skip.map(shift) }), ...(e.days && { days: e.days.map(d => (d + days % 7 + 7) % 7) }), ...(e.nth && { nth: e.nth < 0 && b.getDate() + 7 > new Date(b.getFullYear(), b.getMonth() + 1, 0).getDate() ? -1 : Math.ceil(b.getDate() / 7) }) }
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

// Zápis .ics
const p2 = (n: number, l = 2) => String(n).padStart(l, '0'), esc = (s: string) => s.replace(/([\\,;])/g, '\\$1').replace(/\r?\n/g, '\\n')
const day = (t: number) => { const d = new Date(t); return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}` }
const local = (t: number) => { const d = new Date(t); return `${day(t)}T${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}` }
const utc = (t: number) => new Date(t).toISOString().replace(/[-:]|\.\d+/g, '')
/** Řádek smí mít nejvýš 75 bajtů. */
export function fold(lines: string[]) {
  const enc = new TextEncoder()
  return lines.map(l => { let out = '', n = 0; for (const c of l) { const w = enc.encode(c).length; if (n + w > 73) { out += '\r\n '; n = 1 } out += c; n += w } return out }).join('\r\n') + '\r\n'
}
/** Popis místního pásma. Umí jen evropské střídání času, jinde vrátí undefined. */
function zone(): { id: string; lines: string[] } | undefined {
  const id = Intl.DateTimeFormat().resolvedOptions().timeZone, y = 2026, sunday = (m: number) => 31 - new Date(Date.UTC(y, m, 31)).getUTCDay()
  const off = (t: number) => -new Date(t).getTimezoneOffset(), a = Date.UTC(y, 2, sunday(2), 1), b = Date.UTC(y, 9, sunday(9), 1), std = off(a - 1), dst = off(a)
  if (!id?.includes('/') || dst !== std + 60 || off(b - 1) !== dst || off(b) !== std) return
  const o = (m: number) => `${m < 0 ? '-' : '+'}${p2(Math.floor(Math.abs(m) / 60))}${p2(Math.abs(m) % 60)}`, h = (m: number) => p2(Math.floor((60 + m) / 60))
  return { id, lines: ['BEGIN:VTIMEZONE', `TZID:${id}`, 'BEGIN:DAYLIGHT', `TZOFFSETFROM:${o(std)}`, `TZOFFSETTO:${o(dst)}`, `DTSTART:19810329T${h(std)}0000`, 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
    'BEGIN:STANDARD', `TZOFFSETFROM:${o(dst)}`, `TZOFFSETTO:${o(std)}`, `DTSTART:19961027T${h(dst)}0000`, 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD', 'END:VTIMEZONE'] }
}
const NAMES = { day: 'DAILY', week: 'WEEKLY', month: 'MONTHLY', year: 'YEARLY' }
const uidOf = (e: CalendarEvent) => e.uid ?? e.id.replace(/^ics:/, '')
/** Opakované události mají místní čas s pásmem, aby se jim při změně času neposunula hodina. */
const stamp = (name: string, t: number, e: CalendarEvent, repeats = !!e.repeat) => { const z = repeats && !e.allDay ? zone() : undefined; return e.allDay ? `${name};VALUE=DATE:${day(t)}` : repeats ? `${name}${z ? `;TZID=${z.id}` : ''}:${local(t)}` : `${name}:${utc(t)}` }
const times = (e: CalendarEvent) => [stamp('DTSTART', e.start, e), stamp('DTEND', e.end, e)]
const repeats = (e: CalendarEvent) => e.repeat ? [`RRULE:FREQ=${NAMES[e.repeat]}${e.every ? `;INTERVAL=${e.every}` : ''}${e.days?.length ? `;BYDAY=${e.days.map(d => WEEK[d]).join(',')}` : ''}${e.nth ? `;${e.repeat === 'year' ? `BYMONTH=${new Date(e.start).getMonth() + 1};` : ''}BYDAY=${e.nth}${WEEK[new Date(e.start).getDay()]}` : ''}${e.count ? `;COUNT=${e.count}` : ''}${e.until ? `;UNTIL=${e.allDay ? day(e.until) : zone() ? utc(e.until) : local(e.until)}` : ''}`] : []
const gaps = (e: CalendarEvent, not: number[] = []) => (e.skip ?? []).filter(t => !not.includes(t)).map(t => stamp('EXDATE', t, e))
const alarm = (e: CalendarEvent) => e.remind === undefined ? [] : ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(e.title)}`, `TRIGGER:-PT${e.remind}M`, 'END:VALARM']
const parts: Record<string, (e: CalendarEvent) => string[]> = { SUMMARY: e => [`SUMMARY:${esc(e.title)}`], LOCATION: e => e.place ? [`LOCATION:${esc(e.place)}`] : [], DESCRIPTION: e => e.notes ? [`DESCRIPTION:${esc(e.notes)}`] : [], RRULE: repeats }
const full = (e: CalendarEvent, others: CalendarEvent[]) => ['BEGIN:VEVENT', `UID:${esc(uidOf(e))}`, `DTSTAMP:${utc(Date.now())}`, ...(e.at !== undefined ? [stamp('RECURRENCE-ID', e.at, e, true)] : []), ...parts.SUMMARY(e), ...times(e), ...repeats(e),
  ...gaps(e, others.filter(o => o.at !== undefined && uidOf(o) === uidOf(e)).map(o => o.at!)), ...parts.LOCATION(e), ...parts.DESCRIPTION(e), ...alarm(e), 'END:VEVENT']
export function toIcs(events: CalendarEvent[]) {
  const z = events.some(e => (e.repeat || e.at !== undefined) && !e.allDay) ? zone() : undefined
  return fold(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MailPoint//CS', ...z?.lines ?? [], ...events.flatMap(e => full(e, events)), 'END:VCALENDAR'])
}
/** Údaje, které se se serverem porovnávají. */
export const eventKey = (e: CalendarEvent) => JSON.stringify([e.title, e.start, e.end, e.notes, e.place ?? '', !!e.allDay, e.repeat ?? '', e.every ?? 1, e.days ?? [], e.nth ?? 0, e.count ?? 0, e.until ?? 0, e.skip ?? [], e.remind ?? -1])
/** Přepíše v původním zápisu jen to, co se změnilo. Účastníci, přílohy a další cizí údaje zůstanou. */
export function patchIcs(raw: string, events: CalendarEvent[]): string {
  const out: string[] = [], lines = unfold(raw), read = parseIcs(raw).events, overrides = events.filter(e => e.at !== undefined).map(e => e.at!)
  const z = zone(), has = lines.some(l => l.toUpperCase().startsWith('TZID:') && l.slice(5).trim() === z?.id), done = new Set<CalendarEvent>()
  for (let i = 0; i < lines.length; i++) {
    if (!/^BEGIN:VEVENT\s*$/i.test(lines[i])) { out.push(lines[i]); continue }
    let j = i; while (j < lines.length && !/^END:VEVENT\s*$/i.test(lines[j])) j++
    const block = lines.slice(i, j + 1); i = j
    const b = all(blocks(block.join('\r\n')), 'VEVENT')[0], rid = when(get(b, 'RECURRENCE-ID')), id = get(b, 'UID')?.value.trim()
    const same = (e: CalendarEvent) => e.at === rid && (e.uid ?? uidOf(e)) === id, e = events.find(same), old = read.find(same)
    // Co neumíme přečíst, zůstane beze změny.
    if (!old) { if (e) done.add(e); out.push(...block); continue }
    if (!e) continue
    done.add(e)
    // Smazaný upravený výskyt musí na serveru dostat výjimku, jinak by se vrátil původní.
    const before = gaps(old, read.filter(x => x.at !== undefined && x.uid === old.uid).map(x => x.at!)), after = gaps(e, overrides), holes = e.at === undefined && before.join() !== after.join()
    if (eventKey(e) === eventKey(old) && !holes) { out.push(...block); continue }
    const drop = new Set(['DTSTAMP', 'LAST-MODIFIED', 'SEQUENCE']), add = [`DTSTAMP:${utc(Date.now())}`, `LAST-MODIFIED:${utc(Date.now())}`, `SEQUENCE:${Number(get(b, 'SEQUENCE')?.value ?? 0) + 1}`]
    for (const [name, f] of Object.entries(parts)) if (f(e).join() !== f(old).join()) { drop.add(name); add.push(...f(e)) }
    const moved = e.start !== old.start || e.end !== old.end || !!e.allDay !== !!old.allDay || !!e.repeat !== !!old.repeat
    if (moved) { for (const n of ['DTSTART', 'DTEND', 'DURATION']) drop.add(n); add.push(...times(e)) }
    if (moved || holes) { drop.add('EXDATE'); add.push(...after) }
    const bell = e.remind !== old.remind
    let depth = 0, kind = ''
    for (const line of block.slice(1, -1)) {
      const p = prop(line)
      if (p?.name === 'BEGIN') { depth++; if (depth === 1) kind = p.value.trim().toUpperCase() }
      const keep = depth ? !(bell && kind === 'VALARM') : !drop.has(p?.name ?? '')
      if (p?.name === 'END') depth--
      if (keep) add.push(line)
    }
    out.push('BEGIN:VEVENT', ...add, ...(bell ? alarm(e) : []), 'END:VEVENT')
  }
  const fresh = events.filter(e => !done.has(e)).flatMap(e => full(e, events)), end = out.findIndex(l => /^END:VCALENDAR/i.test(l))
  out.splice(end < 0 ? out.length : end, 0, ...fresh)
  if (z && !has && out.some(l => l.includes(`;TZID=${z.id}:`))) out.splice(out.findIndex(l => /^BEGIN:V(EVENT|TIMEZONE)/i.test(l)), 0, ...z.lines)
  return fold(out)
}

// Úkoly (VTODO)
export const taskKey = (t: Task) => JSON.stringify([t.title, t.due ?? 0, t.done])
/** Opakované úkoly se vynechají, jejich splnění by se na server nezapsalo správně. */
function readTask(b: Block): Task | undefined {
  const id = get(b, 'UID')?.value.trim(), due = get(b, 'DUE'), status = get(b, 'STATUS')?.value.trim().toUpperCase()
  if (!id || get(b, 'RRULE') || get(b, 'RDATE') || get(b, 'RECURRENCE-ID') || status === 'CANCELLED') return
  let at = when(due)
  // Termín bez hodiny platí do konce dne.
  if (at !== undefined && /^\d{8}$/.test(due!.value.trim())) { const d = new Date(at); at = +new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59) }
  return { id: `ics:${id}`, uid: id, title: clean(get(b, 'SUMMARY')?.value).trim() || '(bez názvu)', done: status === 'COMPLETED' || !status && !!get(b, 'COMPLETED'), ...(at !== undefined && { due: at }) }
}
export const parseTasks = (text: string) => all(blocks(text), 'VTODO').map(readTask).filter((t): t is Task => !!t)
const taskState = (t: Task) => t.done ? ['STATUS:COMPLETED', `COMPLETED:${utc(Date.now())}`, 'PERCENT-COMPLETE:100'] : ['STATUS:NEEDS-ACTION']
export const toTask = (l: Task[]) => fold(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MailPoint//CS', ...l.flatMap(t => ['BEGIN:VTODO', `UID:${esc(t.uid ?? t.id.replace(/^ics:/, ''))}`, `DTSTAMP:${utc(Date.now())}`, `SUMMARY:${esc(t.title)}`, ...(t.due ? [`DUE:${utc(t.due)}`] : []), ...taskState(t), 'END:VTODO']), 'END:VCALENDAR'])
/** Přepíše jen název, termín a splnění; poznámky, priorita a podúkoly zůstanou. */
export function patchTask(raw: string, l: Task[]): string {
  const out: string[] = [], lines = unfold(raw)
  for (let i = 0; i < lines.length; i++) {
    if (!/^BEGIN:VTODO\s*$/i.test(lines[i])) { out.push(lines[i]); continue }
    let j = i; while (j < lines.length && !/^END:VTODO\s*$/i.test(lines[j])) j++
    const block = lines.slice(i, j + 1), b = all(blocks(block.join('\r\n')), 'VTODO')[0], old = readTask(b), t = old && l.find(x => (x.uid ?? x.id.replace(/^ics:/, '')) === old.uid); i = j
    if (!old || t && taskKey(t) === taskKey(old)) { out.push(...block); continue }
    if (!t) continue
    const drop = new Set(['DTSTAMP', 'LAST-MODIFIED', 'SEQUENCE']), add = [`DTSTAMP:${utc(Date.now())}`, `LAST-MODIFIED:${utc(Date.now())}`, `SEQUENCE:${Number(get(b, 'SEQUENCE')?.value ?? 0) + 1}`]
    if (t.title !== old.title) { drop.add('SUMMARY'); add.push(`SUMMARY:${esc(t.title)}`) }
    // Začátek musí být stejného druhu jako termín a před ním.
    if (t.due !== old.due) { for (const n of ['DUE', 'DURATION', 'DTSTART']) drop.add(n); if (t.due) add.push(`DUE:${utc(t.due)}`) }
    if (t.done !== old.done) { for (const n of ['STATUS', 'COMPLETED', 'PERCENT-COMPLETE']) drop.add(n); add.push(...taskState(t)) }
    let depth = 0
    for (const line of block.slice(1, -1)) { const p = prop(line); if (p?.name === 'BEGIN') depth++; if (depth || !drop.has(p?.name ?? '')) add.push(line); if (p?.name === 'END') depth-- }
    out.push('BEGIN:VTODO', ...add, 'END:VTODO')
  }
  return fold(out)
}

// Pozvánky
export type Answer = 'ACCEPTED' | 'TENTATIVE' | 'DECLINED'
export interface Invite { method: 'REQUEST' | 'CANCEL' | 'REPLY' | 'PUBLISH'; event?: CalendarEvent; uid: string; title: string; organizer?: { name: string; address: string }; people: { name: string; address: string; status: string }[] }
const person = (p: Prop) => { const address = p.value.trim().replace(/^mailto:/i, '').toLowerCase(); return { address, name: param(p, 'CN') || address, status: param(p, 'PARTSTAT')?.toUpperCase() ?? 'NEEDS-ACTION' } }
export function parseInvite(text: string): Invite | undefined {
  const root = blocks(text), b = all(root, 'VEVENT')[0], cal = all(root, 'VCALENDAR')[0]
  if (!b) return
  const org = get(b, 'ORGANIZER'), method = get(cal ?? b, 'METHOD')?.value.trim().toUpperCase() ?? 'PUBLISH', cancelled = /CANCELLED/i.test(get(b, 'STATUS')?.value ?? '')
  return { method: cancelled ? 'CANCEL' : ['REQUEST', 'CANCEL', 'REPLY'].includes(method) ? method as Invite['method'] : 'PUBLISH', event: readEvent(b), uid: get(b, 'UID')?.value.trim() ?? '', title: clean(get(b, 'SUMMARY')?.value) || '(bez názvu)', organizer: org && person(org), people: b.props.filter(p => p.name === 'ATTENDEE').map(person) }
}
/** Odpověď pro pořadatele podle iTIP. */
export function replyIcs(text: string, me: { address: string; name: string }, answer: Answer): string {
  const root = blocks(text), b = all(root, 'VEVENT')[0], lines = unfold(text), zones: string[] = []
  for (let i = 0, on = false; i < lines.length; i++) { if (/^BEGIN:VTIMEZONE/i.test(lines[i])) on = true; if (on) zones.push(lines[i]); if (/^END:VTIMEZONE/i.test(lines[i])) on = false }
  const keep = b.props.filter(p => ['UID', 'SEQUENCE', 'RECURRENCE-ID', 'DTSTART', 'DTEND', 'DURATION', 'SUMMARY', 'ORGANIZER'].includes(p.name)).map(p => p.line)
  return fold(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MailPoint//CS', 'METHOD:REPLY', ...zones, 'BEGIN:VEVENT', ...keep, `DTSTAMP:${utc(Date.now())}`, `ATTENDEE;PARTSTAT=${answer};CN="${me.name.replace(/["\r\n]/g, '')}":mailto:${me.address}`, 'END:VEVENT', 'END:VCALENDAR'])
}
/** Pozvánka, její změna nebo zrušení pro hosty. */
export function inviteIcs(e: CalendarEvent, me: { address: string; name: string }, guests: Guest[], method: 'REQUEST' | 'CANCEL', others: CalendarEvent[] = []): string {
  const name = (n: string) => `CN="${n.replace(/["\r\n]/g, '')}"`, z = (e.repeat || e.at !== undefined) && !e.allDay ? zone() : undefined
  const body = full({ ...e, remind: undefined }, e.at === undefined ? others : []).slice(1, -1)
  return fold(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MailPoint//CS', `METHOD:${method}`, ...z?.lines ?? [], 'BEGIN:VEVENT', ...body, `SEQUENCE:${e.sent ?? 0}`, `STATUS:${method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`, `ORGANIZER;${name(me.name)}:mailto:${me.address}`,
    ...guests.map(g => `ATTENDEE;ROLE=REQ-PARTICIPANT;RSVP=TRUE;PARTSTAT=${g.status ?? 'NEEDS-ACTION'};${name(g.name || g.address)}:mailto:${g.address}`), 'END:VEVENT', 'END:VCALENDAR'])
}
