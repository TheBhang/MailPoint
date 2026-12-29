import { eventKey, parseIcs, parseTasks, patchIcs, patchTask, taskKey, toIcs, toTask } from './calendar'
import { mergePeople, parseCard, patchCard, personKey, toVcf } from './contacts'
import { uid, type CalendarEvent, type Link, type MailData, type Person, type Remote, type Task } from './types'

type Item = CalendarEvent | Person | Task
type Call = <T>(method: string, params?: object) => Promise<T>
export interface Host { readonly data: MailData; change(p: Partial<MailData>): void; toast(text: string): void; confirm(title: string, text: string): Promise<boolean>
  /** Uživatel mohl synchronizaci během čekání vypnout; pak se už nesmí nic měnit ani mazat. */
  active?(id: string): boolean }
interface Changes { changed: { href: string; etag: string; data: string }[]; gone: string[]; total: number }
/** Tolik smazaných položek najednou už se potvrzuje, aby chyba na jedné straně nevymazala druhou. */
const MANY = 5

/** Rozdíl mezi kalendářem a kontakty na jednom místě; zbytek srovnávání je společný. */
const kinds = {
  events: {
    list: (d: MailData): Item[] => d.events, set: (l: Item[]) => ({ events: l as CalendarEvent[] }), key: (x: Item) => eventKey(x as CalendarEvent), ext: 'ics', what: 'událostí',
    parse: (t: string): Item[] => parseIcs(t).events, write: (raw: string | undefined, l: Item[]) => raw ? patchIcs(raw, l as CalendarEvent[]) : toIcs(l as CalendarEvent[]),
    name: (x: Item) => (x as CalendarEvent).title,
  },
  people: {
    list: (d: MailData): Item[] => d.people ?? [], set: (l: Item[]) => ({ people: l as Person[] }), key: (x: Item) => personKey(x as Person), ext: 'vcf', what: 'kontaktů',
    parse: (t: string): Item[] => { const p = parseCard(t); return p ? [p] : [] }, write: (raw: string | undefined, l: Item[]) => raw ? patchCard(raw, l[0] as Person) : toVcf(l as Person[]),
    name: (x: Item) => (x as Person).name,
  },
  tasks: {
    list: (d: MailData): Item[] => d.tasks, set: (l: Item[]) => ({ tasks: l as Task[] }), key: (x: Item) => taskKey(x as Task), ext: 'ics', what: 'úkolů',
    parse: (t: string): Item[] => parseTasks(t), write: (raw: string | undefined, l: Item[]) => raw ? patchTask(raw, l as Task[]) : toTask(l as Task[]),
    name: (x: Item) => (x as Task).title,
  },
}
const linkId = (r: Remote, href: string) => `${r.id}|${href}`

/** Srovná jeden kalendář nebo adresář. Nejdřív převezme změny ze serveru, pak pošle místní. */
export async function syncRemote(h: Host, call: Call, r: Remote) {
  const k = kinds[r.kind], links = () => (h.data.links ?? []).filter(l => l.remote === r.id), at = { id: r.dav, href: r.href, kind: r.kind }
  const known = Object.fromEntries(links().map(l => [l.href, l.etag]))
  const c = await call<Changes>('dav.changes', { ...at, known })
  if (h.active?.(r.id) === false) return
  if (c.gone.length > MANY && c.gone.length * 2 > Object.keys(known).length && !await h.confirm('Smazat i v MailPointu?', `Na serveru zmizelo ${c.gone.length} ${k.what} z „${r.name}“. Pokud jsi je nesmazal(a), zvol Zrušit a zkontroluj účet.`)) throw new Error(`${r.name}: čeká na potvrzení smazání`)
  if (h.active?.(r.id) === false) return
  take(h, r, c)
  if (r.writable) await give(h, call, r)
}

function take(h: Host, r: Remote, c: Changes) {
  if (!c.changed.length && !c.gone.length) return
  const k = kinds[r.kind], items = new Map(k.list(h.data).map(x => [x.id, x])), links = new Map((h.data.links ?? []).map(l => [l.id, l])), lost: string[] = []
  const dirty = (id: string, base?: string) => { const x = items.get(id); return !!x && x.cal === r.id && base !== undefined && k.key(x) !== base }
  for (const href of c.gone) {
    const l = links.get(linkId(r, href)); links.delete(linkId(r, href))
    for (const [id, base] of Object.entries(l?.items ?? {})) {
      const x = items.get(id)
      if (!x || x.cal !== r.id) continue
      // Rozepsaná místní změna se nezahodí, položka zůstane jen v počítači.
      if (dirty(id, base)) items.set(id, { ...x, cal: undefined }); else items.delete(id)
    }
  }
  for (const { href, etag, data } of c.changed) {
    const old = links.get(linkId(r, href)), next: Link = { id: linkId(r, href), remote: r.id, href, etag, items: {} }, seen = new Set<string>()
    for (const fresh of k.parse(data)) {
      let x: Item = { ...fresh, cal: r.id }
      const twin = twinOf(items, r, fresh, old)
      if (twin) x = { ...x, id: twin.id }
      else if (items.has(x.id)) x = { ...x, id: `${x.id}|${uid().slice(0, 8)}` }
      const base = k.key(x), mine = items.get(x.id)
      if (r.kind === 'events') {
        const e = x as CalendarEvent, m = mine as CalendarEvent | undefined
        e.color = m?.color ?? r.color ?? e.color; if (m?.messageId) e.messageId = m.messageId
        // Hosté se na server neposílají, iCloud by jim poslal druhou pozvánku.
        if (m?.guests) Object.assign(e, { guests: m.guests, host: m.host, sent: m.sent })
      } else if (r.kind === 'tasks') { const from = (mine as Task | undefined)?.messageId; if (from) (x as Task).messageId = from }
      else if (mine && !old) x = { ...mergePeople([mine as Person], [{ ...fresh as Person }]).people[0], uid: fresh.uid, cal: r.id }
      if (old && mine && dirty(mine.id, old.items[mine.id]) && k.key(mine) !== k.key(x)) {
        lost.push(k.name(mine))
        // Moje verze zůstane vedle té ze serveru; u kontaktu by dva lidé měli stejnou adresu, tak se údaje spojí.
        if (r.kind !== 'people') { const id = uid(); items.set(id, { ...mine, id, uid: undefined, cal: undefined, title: `${k.name(mine)} (moje verze)` } as Item) }
        else x = { ...mergePeople([x as Person], [mine as Person]).people[0], cal: r.id }
      }
      items.set(x.id, x); next.items[x.id] = base; seen.add(x.id)
    }
    for (const id of Object.keys(old?.items ?? {})) if (!seen.has(id) && items.get(id)?.cal === r.id) items.delete(id)
    links.set(next.id, next)
  }
  h.change({ ...k.set([...items.values()]), links: [...links.values()] })
  if (lost.length) h.toast(`Změnilo i jiné zařízení: ${lost.slice(0, 3).join(', ')}. ${r.kind !== 'people' ? 'Tvoje verze zůstala jako kopie.' : 'Údaje jsou spojené.'}`)
}
/** Místní protějšek položky ze serveru: už propojený, nebo stejný a zatím nepropojený. */
function twinOf(items: Map<string, Item>, r: Remote, x: Item, old?: Link): Item | undefined {
  const l = [...items.values()]
  if (r.kind === 'events') {
    const e = x as CalendarEvent, same = (y: Item) => ((y as CalendarEvent).uid ?? y.id.replace(/^ics:/, '')) === e.uid && (y as CalendarEvent).at === e.at
    return Object.keys(old?.items ?? {}).map(id => items.get(id)).find(y => y && same(y)) ?? l.find(y => (!y.cal || y.cal === r.id) && same(y))
  }
  if (r.kind === 'tasks') return l.find(y => (!y.cal || y.cal === r.id) && (y.uid ?? y.id) === x.uid)
  const p = x as Person, linked = Object.keys(old?.items ?? {}).map(id => items.get(id)).find(Boolean)
  return linked ?? l.find(y => y.cal === r.id && y.uid && y.uid === p.uid) ?? l.find(y => !y.cal && ((y as Person).emails.length ? (y as Person).emails.some(e => p.emails.includes(e)) : (y as Person).name === p.name))
}

async function give(h: Host, call: Call, r: Remote) {
  const k = kinds[r.kind], at = { id: r.dav, kind: r.kind }, mine = () => k.list(h.data).filter(x => x.cal === r.id), off = () => h.active?.(r.id) === false
  const put = (l: Link) => !off() && h.change({ links: [...(h.data.links ?? []).filter(x => x.id !== l.id), l] }), forget = (id: string) => !off() && h.change({ links: (h.data.links ?? []).filter(x => x.id !== id) })
  const links = (h.data.links ?? []).filter(l => l.remote === r.id && Object.keys(l.items).length), have = new Map(mine().map(x => [x.id, x]))
  const dead = links.filter(l => !Object.keys(l.items).some(id => have.has(id)))
  if (dead.length > MANY && !await h.confirm('Smazat i na serveru?', `V MailPointu chybí ${dead.length} ${k.what} z „${r.name}“. Smažou se i na serveru a v ostatních zařízeních.`)) throw new Error(`${r.name}: čeká na potvrzení smazání`)
  for (const l of dead) {
    if (off()) return
    const a = await call<{ conflict?: boolean }>('dav.delete', { ...at, href: l.href, etag: l.etag })
    // Mezitím to někdo změnil: položka se při příštím srovnání vrátí.
    if (a.conflict) put({ ...l, etag: '', items: {} }); else forget(l.id)
  }
  const taken = new Set(links.flatMap(l => Object.keys(l.items)))
  for (const l of links.filter(x => !dead.includes(x))) {
    if (off()) return
    const now = Object.keys(l.items).map(id => have.get(id)).filter((x): x is Item => !!x)
    // Nově upravený výskyt patří do souboru své řady.
    const own = now[0]?.uid; if (own) now.push(...mine().filter(x => (x as CalendarEvent).at !== undefined && x.uid === own && !taken.has(x.id) && !now.includes(x)))
    if (now.length === Object.keys(l.items).length && now.every(x => k.key(x) === l.items[x.id])) continue
    const raw = await call<{ etag: string; data: string } | null>('dav.get', { ...at, href: l.href })
    if (off()) return
    if (!raw || raw.etag && raw.etag !== l.etag) { put({ ...l, etag: '' }); continue }
    const a = await call<{ etag?: string; conflict?: boolean }>('dav.put', { ...at, href: l.href, etag: l.etag, data: k.write(raw.data, now) })
    put(a.conflict ? { ...l, etag: '' } : { ...l, etag: a.etag ?? '', items: Object.fromEntries(now.map(x => [x.id, k.key(x)])) })
  }
  const linked = new Set((h.data.links ?? []).filter(l => l.remote === r.id).flatMap(l => Object.keys(l.items)))
  // Upravené výskyty patří do stejného souboru jako jejich opakovaná událost.
  const groups = new Map<string, Item[]>()
  for (const x of mine().filter(x => !linked.has(x.id))) { const own = x.uid ?? (r.kind === 'people' ? x.id : x.id.replace(/^ics:/, '')); groups.set(own, [...groups.get(own) ?? [], x]) }
  for (const [own, l] of groups) {
    if (off()) return
    const name = /^[\w.@-]{1,120}$/.test(own) ? own : uid(), href = new URL(`${name}.${k.ext}`, r.href.endsWith('/') ? r.href : `${r.href}/`).href
    const a = await call<{ etag?: string; conflict?: boolean }>('dav.put', { ...at, href, data: k.write(undefined, l.map(x => ({ ...x, uid: own }))) })
    if (a.conflict) throw new Error(`${r.name}: „${k.name(l[0])}“ už na serveru je`)
    if (off()) return
    h.change(k.set(k.list(h.data).map(y => l.some(x => x.id === y.id) ? { ...y, uid: own } : y)))
    put({ id: linkId(r, href), remote: r.id, href, etag: a.etag ?? '', items: Object.fromEntries(l.map(x => [x.id, k.key(x)])) })
  }
}
