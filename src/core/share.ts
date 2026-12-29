import { mergePeople } from './contacts'
import type { CalendarEvent, Label, MailData, Message, Person, Rule, Signature, Task } from './types'

/** Hodnota s časem poslední změny; null je smazaná položka. */
type Row = [number, unknown]
/** Společný stav všech počítačů: skupina → položka → hodnota. */
export type Cloud = Record<string, Record<string, Row>>
/** Co si o synchronizaci pamatuje tento počítač. */
export interface Share {
  doc: Cloud; heads: string[]; dirty?: boolean
  /** Ke které místní zprávě se naposledy zapsaly štítky. Bez toho by zpráva, která tu zatím není, vypadala jako odštítkovaná. */
  at: Record<string, string>
  /** Adresy účtů podle místního čísla, i těch už odebraných. */
  accounts: Record<string, string>
}
export const emptyShare = (): Share => ({ doc: {}, heads: [], at: {}, accounts: {} })
type Data = MailData
type Any = Record<string, unknown> & { id: string }

const LISTS = ['labels', 'rules', 'events', 'tasks', 'signatures', 'templates', 'options', 'people'] as const
/** Volby, které dávají smysl jen na jednom počítači. */
const LOCAL = new Set(['zoom', 'background', 'newCalendar', 'newBook', 'newTasks', 'davTasks', 'away', 'crypt', 'cryptSign', 'calendarView'])
const YEAR = 400 * 86_400_000
/** Zápis nezávislý na pořadí klíčů. */
export const canon = (x: unknown): string => Array.isArray(x) ? `[${x.map(canon).join()}]` : x && typeof x === 'object'
  ? `{${Object.entries(x).filter(e => e[1] !== undefined).sort((a, b) => a[0] < b[0] ? -1 : 1).map(([k, v]) => `${JSON.stringify(k)}:${canon(v)}`).join()}}` : JSON.stringify(x) ?? 'null'

/** Čísla účtů a zpráv jsou na každém počítači jiná. Ven jdou adresy a Message-ID s předponou. */
class Names {
  private address: Map<string, string>; private account: Map<string, string>
  private byId = new Map<string, string>(); byKey = new Map<string, Message>()
  constructor(d: Data, share: Share) {
    this.address = new Map([...Object.entries(share.accounts), ...d.accounts.map(a => [a.id, a.address.toLowerCase()] as [string, string])])
    this.account = new Map(d.accounts.map(a => [a.address.toLowerCase(), a.id]))
    for (const m of d.messages) {
      const mail = m.mid && this.address.get(m.accountId)
      if (!mail || m.folder === 'drafts') continue
      const key = `m:${mail}|${m.mid}`, other = this.byKey.get(key)
      this.byId.set(m.id, key)
      // Zpráva poslaná sobě je v doručené i odeslané poště, štítky patří k té doručené.
      if (!other || other.folder === 'sent' && m.folder !== 'sent' || (other.folder === 'sent') === (m.folder === 'sent') && m.id < other.id) this.byKey.set(key, m)
    }
  }
  outAccount(id: string) { const a = this.address.get(id); return a ? `a:${a}` : id }
  inAccount(x: string) { return x.startsWith('a:') ? this.account.get(x.slice(2)) ?? x : x }
  /** Bez protějšku vrátí undefined. */
  outMessage(id: string) { return id.startsWith('m:') ? id : this.byId.get(id) }
  inMessage(x: string) { return x.startsWith('m:') ? this.byKey.get(x)?.id ?? x : x }
}
const mapOption = (id: string, account: (x: string) => string) => id.replace(/^(sign:(?:new|reply):|mute:)(.+)$/, (_, head, x) => head + account(x))

/** Místní položka tak, jak ji uvidí ostatní počítače. Undefined znamená, že se nesdílí. */
function out(kind: string, x: Any, n: Names, doc: Cloud): [string, unknown] | undefined {
  if (kind === 'events' || kind === 'people' || kind === 'tasks') { if (x.cal) return }
  const v: Any = { ...x }
  if (kind === 'options') {
    if (LOCAL.has(x.id)) return
    if (x.id.startsWith('inv:')) { const m = n.outMessage(x.id.slice(4)); if (!m) return; v.id = `inv:${m}` } else v.id = mapOption(x.id, a => n.outAccount(a))
    if (x.id === 'defaultAccount' && typeof x.value === 'string') v.value = n.outAccount(x.value)
  }
  // Zpráva mohla mezitím zmizet; odkaz se kvůli tomu ostatním nemění.
  if (v.messageId) v.messageId = n.outMessage(String(v.messageId)) ?? (doc[kind]?.[v.id]?.[1] as Any | null)?.messageId
  if (v.host) v.host = n.outAccount(String(v.host))
  if (kind === 'rules' && typeof v.moveTo === 'string' && v.moveTo.includes('|')) { const [a, ...f] = v.moveTo.split('|'); v.moveTo = [n.outAccount(a), ...f].join('|') }
  return [v.id, v]
}
function back(kind: string, x: Any, n: Names): Any {
  const v: Any = { ...x }
  if (kind === 'options') {
    v.id = v.id.startsWith('inv:') ? `inv:${n.inMessage(v.id.slice(4))}` : mapOption(v.id, a => n.inAccount(a))
    if (v.id === 'defaultAccount' && typeof v.value === 'string') v.value = n.inAccount(v.value)
  }
  if (v.messageId) v.messageId = n.inMessage(String(v.messageId))
  if (v.host) v.host = n.inAccount(String(v.host))
  if (kind === 'rules' && typeof v.moveTo === 'string' && v.moveTo.startsWith('a:')) { const [a, ...f] = v.moveTo.split('|'); v.moveTo = [n.inAccount(a), ...f].join('|') }
  return v
}
const metaOf = (m: Message) => ({ ...(m.labelIds.length && { labelIds: m.labelIds }), ...(m.pinned && { pinned: true }), ...(m.snoozedUntil && { snoozedUntil: m.snoozedUntil }), ...(m.returnedAt && { returnedAt: m.returnedAt }) })

/** Zapíše do společného stavu, co se tady od minula změnilo. */
export function collect(d: Data, share: Share, now = Date.now()): Share {
  const s: Share = { ...share, doc: Object.fromEntries(Object.entries(share.doc).map(([k, rows]) => [k, { ...rows }])), accounts: { ...share.accounts, ...Object.fromEntries(d.accounts.map(a => [a.id, a.address.toLowerCase()])) } }, n = new Names(d, s)
  const put = (kind: string, id: string, v: unknown) => {
    const rows = s.doc[kind] ??= {}, old = rows[id]
    // Hodiny počítačů se můžou lišit; změna musí být vždy novější než to, co mění.
    rows[id] = [Math.max(now, (old?.[0] ?? 0) + (now ? 1 : 0)), v]; s.dirty = true
  }
  for (const kind of LISTS) {
    const seen = new Set<string>()
    for (const x of (d[kind] ?? []) as unknown as Any[]) {
      const o = out(kind, x, n, s.doc)
      if (!o) continue
      seen.add(o[0])
      if (canon(s.doc[kind]?.[o[0]]?.[1] ?? null) !== canon(o[1])) put(kind, o[0], o[1])
    }
    for (const [id, [, v]] of Object.entries(s.doc[kind] ?? {})) {
      if (v === null || seen.has(id)) continue
      if (id.startsWith('inv:m:') && !n.byKey.has(id.slice(4))) continue
      put(kind, id, null)
    }
  }
  for (const [key, m] of n.byKey) {
    const v = metaOf(m), old = s.doc.meta?.[key], mine = Object.keys(v).length ? v : null
    // Zpráva se tu teprve objevila: platí to, co už o ní vědí ostatní počítače.
    if (old?.[1] && s.at[key] !== m.id) continue
    if (canon(old?.[1] ?? null) !== canon(mine)) put('meta', key, mine)
  }
  return s
}

/** Spojí dva stavy. U každé položky vyhraje novější změna, na pořadí ani opakování nezáleží. */
export function join(a: Cloud, b: Cloud): Cloud {
  const r: Cloud = { ...a }
  for (const [kind, rows] of Object.entries(b)) {
    const mine = { ...r[kind] }
    for (const [id, row] of Object.entries(rows)) {
      const m = mine[id]
      if (!m || row[0] > m[0] || row[0] === m[0] && canon(row[1]) > canon(m[1])) mine[id] = row
    }
    r[kind] = mine
  }
  return r
}
/** Zapomene hodně staré smazané položky. */
export const prune = (c: Cloud, now = Date.now()): Cloud => Object.fromEntries(Object.entries(c).map(([k, rows]) => [k, Object.fromEntries(Object.entries(rows).filter(([, [t, v]]) => v !== null || t > now - YEAR))]))

/** Promítne společný stav do místních dat. Bez změny vrátí `change` prázdné. */
export function apply(d: Data, share: Share): { change: Partial<Data>; share: Share } {
  const n = new Names(d, share), change: Record<string, unknown> = {}
  for (const kind of LISTS) {
    const rows = share.doc[kind]
    if (!rows) continue
    const list = (d[kind] ?? []) as unknown as Any[], have = new Set<string>(), all = new Set(list.map(x => x.id)); let touched = false
    const next = list.flatMap(x => {
      const o = out(kind, x, n, share.doc), row = o && rows[o[0]]
      if (!row) return [x]
      have.add(o[0])
      if (row[1] === null) { touched = true; return [] }
      const v = back(kind, row[1] as Any, n)
      if (canon(v) === canon(x)) return [x]
      touched = true; return [v]
    })
    for (const [id, [, v]] of Object.entries(rows)) {
      if (v === null || have.has(id) || id.startsWith('inv:m:') && !n.byKey.has(id.slice(4))) continue
      const x = back(kind, v as Any, n)
      // Stejná položka tu už je v připojeném kalendáři.
      if (all.has(x.id)) continue
      touched = true; next.push(x)
    }
    if (touched) change[kind] = next
  }
  const at: Record<string, string> = {}, meta = new Map<string, ReturnType<typeof metaOf>>()
  for (const [key, [, v]] of Object.entries(share.doc.meta ?? {})) {
    const m = n.byKey.get(key)
    if (!m) { if (v && share.at[key]) at[key] = share.at[key]; continue }
    at[key] = m.id
    if (canon(v ?? {}) !== canon(metaOf(m))) meta.set(m.id, (v ?? {}) as ReturnType<typeof metaOf>)
  }
  if (meta.size) change.messages = d.messages.map(m => { const x = meta.get(m.id) as Partial<Message> | undefined; return x ? { ...m, labelIds: x.labelIds ?? [], pinned: !!x.pinned, snoozedUntil: x.snoozedUntil, returnedAt: x.returnedAt } : m })
  return { change: change as Partial<Data>, share: { ...share, at } }
}

/** První zapnutí. Bez dat ve schránce se vezmou zdejší, jinak se obojí spojí a při rozporu platí ta ze schránky. */
export function first(d: Data, doc: Cloud, now = Date.now()): { change: Partial<Data>; share: Share } {
  if (!Object.keys(doc).length) return { change: {}, share: collect(d, emptyShare(), now) }
  const change = meet(d, doc), share = collect({ ...d, ...change }, emptyShare(), 0), all = join(share.doc, doc)
  // Kontakt doplněný o zdejší údaje je novější než ten ve schránce.
  for (const p of change.people ?? []) if (!p.cal && doc.people?.[p.id]?.[1]) all.people[p.id] = [Math.max(now, doc.people[p.id][0] + 1), p]
  return { change, share: { ...share, doc: all, dirty: canon(all) !== canon(doc) } }
}
/** Stejné věci s jiným číslem se nezdvojí. */
function meet(d: Data, doc: Cloud): Partial<Data> {
  const theirs = <T>(kind: string) => Object.values(doc[kind] ?? {}).flatMap(([, v]) => v ? [v as T] : [])
  const name = (l: Label) => l.name.trim().toLowerCase(), swap = new Map<string, string>()
  for (const l of d.labels) { const t = theirs<Label>('labels').find(x => name(x) === name(l)); if (t && t.id !== l.id) swap.set(l.id, t.id) }
  const label = (id: string) => swap.get(id) ?? id
  for (const x of d.signatures ?? []) { const t = theirs<Signature>('signatures').find(y => y.name === x.name && y.html === x.html); if (t && t.id !== x.id) swap.set(x.id, t.id) }
  const fresh = <T extends { id: string }>(kind: string, list: T[] | undefined, key: (x: T) => string) => { const ids = new Map(theirs<T>(kind).map(x => [key(x), x.id])); return list?.filter(x => { const id = ids.get(key(x)); return !id || id === x.id }) }
  const people = d.people?.filter(p => p.cal), loose = d.people?.filter(p => !p.cal) ?? [], known = theirs<Person>('people')
  // Údaje, které má navíc tento počítač, se do společného kontaktu doplní.
  const merged = mergePeople(known, loose).people, before = new Map(known.map(p => [p.id, canon(p)]))
  return {
    labels: d.labels.filter(l => !swap.has(l.id)),
    rules: fresh<Rule>('rules', d.rules.map(r => ({ ...r, labelId: r.labelId && label(r.labelId) })), r => canon({ ...r, id: 0, enabled: 0 })) ?? [],
    events: d.events.filter(e => e.cal).concat(fresh<CalendarEvent>('events', d.events.filter(e => !e.cal), e => canon([e.title, e.start, e.end, e.at])) ?? []),
    tasks: d.tasks.filter(t => t.cal).concat(fresh<Task>('tasks', d.tasks.filter(t => !t.cal), t => canon([t.title, t.due, t.done])) ?? []),
    signatures: fresh('signatures', d.signatures, x => canon([x.name, x.html])), templates: fresh('templates', d.templates, x => canon([x.title, x.text])),
    ...(d.options && { options: d.options.map(o => o.id.startsWith('sign:') ? { ...o, value: swap.get(String(o.value)) ?? o.value } : o) }),
    ...(d.people && { people: [...people!, ...merged.filter(p => before.get(p.id) !== canon(p))] }),
    messages: d.messages.map(m => m.labelIds.some(l => swap.has(l)) ? { ...m, labelIds: [...new Set(m.labelIds.map(label))] } : m),
  }
}
